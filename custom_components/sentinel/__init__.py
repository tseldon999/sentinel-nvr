"""Sentinel NVR for Home Assistant: cameras, detections, doorbell, controls and recordings from a Sentinel server."""
from __future__ import annotations

import json
import logging
from pathlib import Path

from aiohttp import web
from homeassistant.components.http import HomeAssistantView
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ConfigEntryAuthFailed, ConfigEntryNotReady
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.typing import ConfigType

from .api import SentinelApi, SentinelAuthError, SentinelError
from .const import CONF_TOKEN, CONF_URL, CONF_VERIFY_SSL, DOMAIN
from .hub import SentinelHub

_LOGGER = logging.getLogger(__name__)
PLATFORMS = [Platform.CAMERA, Platform.IMAGE, Platform.BINARY_SENSOR, Platform.SENSOR, Platform.SWITCH, Platform.EVENT, Platform.SELECT,
             Platform.NUMBER, Platform.BUTTON, Platform.LIGHT, Platform.SIREN]

type SentinelConfigEntry = ConfigEntry[SentinelHub]
CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)
CARD_URL = "/sentinel_static"


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Serve the Sentinel dashboard cards and load them on every dashboard, and register the card's websocket API."""
    from homeassistant.components.frontend import add_extra_js_url
    from homeassistant.components.http import StaticPathConfig
    from . import websocket
    here = Path(__file__).parent
    version = json.loads(await hass.async_add_executor_job((here / "manifest.json").read_text))["version"]
    await hass.http.async_register_static_paths([StaticPathConfig(CARD_URL, str(here / "frontend"), False)])
    add_extra_js_url(hass, f"{CARD_URL}/sentinel-camera-card.js?v={version}")
    websocket.async_register(hass)
    return True


async def async_setup_entry(hass: HomeAssistant, entry: SentinelConfigEntry) -> bool:
    api = SentinelApi(async_get_clientsession(hass, verify_ssl=entry.data.get(CONF_VERIFY_SSL, False)),
                      entry.data[CONF_URL], entry.data.get(CONF_TOKEN), entry.data.get(CONF_VERIFY_SSL, False))
    hub = SentinelHub(hass, entry, api)
    try:
        await hub.async_setup()
    except SentinelAuthError as e:
        raise ConfigEntryAuthFailed(str(e)) from e
    except SentinelError as e:
        raise ConfigEntryNotReady(str(e)) from e
    entry.runtime_data = hub
    from homeassistant.helpers import device_registry as dr
    from .entity import server_device
    reg = dr.async_get(hass)
    server = reg.async_get_or_create(config_entry_id=entry.entry_id, **server_device(hub))
    # Camera devices hang under the Sentinel device. Linked by device id, which every Home Assistant version takes,
    # rather than DeviceInfo's via_device, which recent versions reject.
    from .entity import camera_device
    for cid in hub.cameras:
        dev = reg.async_get_or_create(config_entry_id=entry.entry_id, **camera_device(hub, cid))
        if dev.via_device_id != server.id:
            reg.async_update_device(dev.id, via_device_id=server.id)
    hass.data.setdefault(DOMAIN, {})[entry.entry_id] = hub
    if not hass.data[DOMAIN].get("_view"):
        hass.http.register_view(SentinelProxyView(hass))
        hass.data[DOMAIN]["_view"] = True
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    entry.async_on_unload(entry.add_update_listener(_reload))
    return True


async def _reload(hass: HomeAssistant, entry: SentinelConfigEntry) -> None:
    await hass.config_entries.async_reload(entry.entry_id)


async def async_unload_entry(hass: HomeAssistant, entry: SentinelConfigEntry) -> bool:
    ok = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    if ok:
        await entry.runtime_data.async_unload()
        hass.data[DOMAIN].pop(entry.entry_id, None)
    return ok


class SentinelProxyView(HomeAssistantView):
    """Recordings, clips and pictures from Sentinel, served through Home Assistant so the browser and media players
    never need Sentinel's address, token or certificate. Links are signed by Home Assistant (media source)."""

    url = "/api/sentinel_proxy/{entry_id}/{path:.+}"
    name = "api:sentinel_proxy"
    requires_auth = True
    ALLOWED = ("api/events/", "api/cameras/", "api/recordings/")

    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass

    async def get(self, request: web.Request, entry_id: str, path: str) -> web.StreamResponse:
        hub: SentinelHub | None = self.hass.data.get(DOMAIN, {}).get(entry_id)
        if hub is None or not path.startswith(self.ALLOWED) or ".." in path:
            return web.Response(status=404)
        if not path.endswith((".mp4", ".jpg")):
            return web.Response(status=403)
        headers = dict(hub.api.headers)
        if "Range" in request.headers:
            headers["Range"] = request.headers["Range"]
        params = {k: v for k, v in request.query.items() if k not in ("authSig",)}
        upstream = await hub.api.session.get(f"{hub.api.url}/{path}", params=params, headers=headers, ssl=hub.api.ssl)
        resp = web.StreamResponse(status=upstream.status)
        for h in ("Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "Content-Disposition"):
            if h in upstream.headers:
                resp.headers[h] = upstream.headers[h]
        await resp.prepare(request)
        try:
            async for chunk in upstream.content.iter_chunked(64 * 1024):
                await resp.write(chunk)
        finally:
            upstream.release()
        return resp
