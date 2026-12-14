"""Websocket commands for the Sentinel camera card: timeline data and playable recordings, with signed links
through Home Assistant's proxy so the browser never talks to Sentinel directly."""
from __future__ import annotations

from datetime import timedelta
from typing import Any

import voluptuous as vol
from homeassistant.components import websocket_api
from homeassistant.components.http.auth import async_sign_path
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import entity_registry as er

from .api import SentinelError
from .const import DOMAIN, PROXY_URL
from .hub import SentinelHub

LINK_TTL = timedelta(hours=6)


@callback
def async_register(hass: HomeAssistant) -> None:
    websocket_api.async_register_command(hass, ws_camera)
    websocket_api.async_register_command(hass, ws_timeline)
    websocket_api.async_register_command(hass, ws_segments)
    websocket_api.async_register_command(hass, ws_export)


def _resolve(hass: HomeAssistant, entity_id: str) -> tuple[SentinelHub, str]:
    ent = er.async_get(hass).async_get(entity_id)
    if not ent or ent.platform != DOMAIN or not ent.config_entry_id:
        raise ValueError(f"{entity_id} isn't a Sentinel camera")
    hub: SentinelHub | None = hass.data.get(DOMAIN, {}).get(ent.config_entry_id)
    if hub is None:
        raise ValueError("Sentinel isn't loaded")
    cam = ent.unique_id.removeprefix(f"{hub.entry_id}_").removesuffix("_camera")
    if cam not in hub.cameras:
        raise ValueError(f"Sentinel has no camera {cam}")
    return hub, cam


def _sign(hass: HomeAssistant, hub: SentinelHub, path: str) -> str:
    return async_sign_path(hass, PROXY_URL.format(entry_id=hub.entry_id, path=path), LINK_TTL)


async def _run(hass, connection, msg, fn) -> None:
    try:
        hub, cam = _resolve(hass, msg["entity_id"])
        connection.send_result(msg["id"], await fn(hub, cam))
    except ValueError as e:
        connection.send_error(msg["id"], "not_found", str(e))
    except SentinelError as e:
        connection.send_error(msg["id"], "sentinel_error", str(e))


@websocket_api.websocket_command({vol.Required("type"): "sentinel/camera", vol.Required("entity_id"): str})
@websocket_api.async_response
async def ws_camera(hass: HomeAssistant, connection, msg: dict[str, Any]) -> None:
    """What the card needs to know about a camera: its Sentinel id and name, and whether it records."""
    async def fn(hub: SentinelHub, cam: str) -> dict:
        c = hub.cameras[cam]
        return {"camera": cam, "name": c.get("name") or cam, "record": c.get("record", True),
                "labels": c.get("labels") or []}
    await _run(hass, connection, msg, fn)


@websocket_api.websocket_command({vol.Required("type"): "sentinel/timeline", vol.Required("entity_id"): str,
                                  vol.Required("start"): vol.Coerce(float), vol.Required("end"): vol.Coerce(float)})
@websocket_api.async_response
async def ws_timeline(hass: HomeAssistant, connection, msg: dict[str, Any]) -> None:
    """Recorded ranges and detections between start and end, each detection with a signed thumbnail link."""
    async def fn(hub: SentinelHub, cam: str) -> dict:
        d = await hub.api.get(f"api/cameras/{cam}/timeline", params={"start": msg["start"], "end": msg["end"]})
        for e in d.get("events", []):
            e["thumb"] = _sign(hass, hub, f"api/events/{e['id']}/thumb.jpg")
        return d
    await _run(hass, connection, msg, fn)


@websocket_api.websocket_command({vol.Required("type"): "sentinel/segments", vol.Required("entity_id"): str,
                                  vol.Required("start"): vol.Coerce(float), vol.Required("end"): vol.Coerce(float)})
@websocket_api.async_response
async def ws_segments(hass: HomeAssistant, connection, msg: dict[str, Any]) -> None:
    """Recording files between start and end, each with a signed link the card's video player can play."""
    async def fn(hub: SentinelHub, cam: str) -> list:
        segs = await hub.api.get(f"api/cameras/{cam}/recordings", params={"start": msg["start"], "end": msg["end"]})
        return [{"id": s["id"], "start": s["start"], "end": s["end"], "url": _sign(hass, hub, f"api/recordings/{s['id']}.mp4")}
                for s in segs]
    await _run(hass, connection, msg, fn)


@websocket_api.websocket_command({vol.Required("type"): "sentinel/export", vol.Required("entity_id"): str,
                                  vol.Required("start"): vol.Coerce(int), vol.Required("end"): vol.Coerce(int)})
@websocket_api.async_response
async def ws_export(hass: HomeAssistant, connection, msg: dict[str, Any]) -> None:
    """A signed link to one MP4 of the recording between start and end (for downloading a clip)."""
    async def fn(hub: SentinelHub, cam: str) -> dict:
        target = PROXY_URL.format(entry_id=hub.entry_id, path=f"api/cameras/{cam}/export.mp4") + f"?start={msg['start']}&end={msg['end']}"
        return {"url": async_sign_path(hass, target, LINK_TTL)}
    await _run(hass, connection, msg, fn)
