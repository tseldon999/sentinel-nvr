"""Everything one Sentinel server gives Home Assistant: polling, the live event stream and per-camera controls."""
from __future__ import annotations

import asyncio
import logging
import time
from datetime import datetime, timedelta
from typing import Any

from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed
from homeassistant.util import dt as dt_util

from .api import SentinelApi, SentinelAuthError, SentinelError
from .const import CAPS_INTERVAL, DOMAIN, EVENT_FIRED, STATS_INTERVAL, STATUS_INTERVAL

_LOGGER = logging.getLogger(__name__)


class SentinelHub:
    def __init__(self, hass: HomeAssistant, entry, api: SentinelApi) -> None:
        self.hass = hass
        self.entry = entry
        self.entry_id = entry.entry_id
        self.api = api
        self.info: dict[str, Any] = {}
        self.cameras: dict[str, dict] = {}
        # event id -> event, for detections still going on
        self.active: dict[str, dict] = {}
        self.last_event: dict[str, dict] = {}
        self.stream_connected = False
        self._task: asyncio.Task | None = None
        self.status = DataUpdateCoordinator(hass, _LOGGER, config_entry=entry, name=f"{DOMAIN} status", update_method=self._status,
                                            update_interval=timedelta(seconds=STATUS_INTERVAL))
        self.stats = DataUpdateCoordinator(hass, _LOGGER, config_entry=entry, name=f"{DOMAIN} stats", update_method=self._stats,
                                           update_interval=timedelta(seconds=STATS_INTERVAL))
        self.caps: dict[str, DataUpdateCoordinator] = {}

    # ------------------------------------------------------------------ setup
    async def async_setup(self) -> None:
        self.info = await self.api.get("api/integration")
        self.cameras = {c["id"]: c for c in self.info["cameras"]}
        await self.status.async_config_entry_first_refresh()
        await self.stats.async_config_entry_first_refresh()
        if self.info.get("reolink_backend") == "direct":
            coords = {cid: DataUpdateCoordinator(self.hass, _LOGGER, config_entry=self.entry, name=f"{DOMAIN} {cid} controls",
                                                 update_method=self._caps_updater(cid), update_interval=timedelta(seconds=CAPS_INTERVAL))
                      for cid, c in self.cameras.items() if c.get("reolink")}
            # all cameras at once, so one that doesn't answer doesn't hold up the others (or Home Assistant's start)
            await asyncio.gather(*(c.async_refresh() for c in coords.values()))
            # a camera that can't answer now just gets no controls this time
            self.caps.update({cid: c for cid, c in coords.items() if c.last_update_success})
        self._task = self.hass.async_create_background_task(self._listen(), f"{DOMAIN} event stream")

    async def async_unload(self) -> None:
        if self._task:
            self._task.cancel()

    # ------------------------------------------------------------------ polling
    async def _status(self) -> dict:
        try:
            st = await self.api.get("api/status")
        except SentinelAuthError as e:
            from homeassistant.exceptions import ConfigEntryAuthFailed
            raise ConfigEntryAuthFailed(str(e)) from e
        except SentinelError as e:
            raise UpdateFailed(str(e)) from e
        st["by_id"] = {c["id"]: c for c in st.get("cameras", [])}
        try:
            st["mute"] = await self.api.get("api/notifications", params={"limit": 1})
        except SentinelError:
            st["mute"] = {}
        return st

    async def _stats(self) -> dict:
        midnight = dt_util.start_of_local_day()
        try:
            return await self.api.get("api/events/stats", params={"after": midnight.timestamp()})
        except SentinelError as e:
            raise UpdateFailed(str(e)) from e

    def _caps_updater(self, cid: str):
        async def update() -> dict:
            try:
                r = await self.api.get(f"api/cameras/{cid}/reolink/capabilities", timeout=60)
            except SentinelError as e:
                raise UpdateFailed(str(e)) from e
            r["by_id"] = {c["id"]: c for c in r.get("capabilities", [])}
            return r
        return update

    async def set_capability(self, cid: str, cap_id: str, value: Any) -> None:
        r = await self.api.post(f"api/cameras/{cid}/reolink/capabilities", {"id": cap_id, "value": value}, timeout=60)
        r["by_id"] = {c["id"]: c for c in r.get("capabilities", [])}
        if cid in self.caps:
            self.caps[cid].async_set_updated_data(r)

    # ------------------------------------------------------------------ live events
    def signal(self, what: str, cam: str | None = None) -> str:
        return f"{DOMAIN}_{self.entry_id}_{what}" + (f"_{cam}" if cam else "")

    async def _listen(self) -> None:
        delay = 2
        while True:
            try:
                async for msg in self.api.events():
                    if not self.stream_connected:
                        self.stream_connected = True
                        self.active.clear()
                        for ev in await self.api.get("api/events", params={"limit": 50, "after": time.time() - 3600}):
                            if ev.get("active"):
                                self.active[ev["id"]] = ev
                        async_dispatcher_send(self.hass, self.signal("active"))
                    delay = 2
                    self._handle(msg)
            except asyncio.CancelledError:
                raise
            except SentinelAuthError:
                _LOGGER.error("Sentinel refused the token; reconfigure the integration")
                self.stream_connected = False
                return
            except Exception as e:  # noqa: BLE001 - reconnect on any drop
                _LOGGER.debug("event stream dropped: %s", e)
            if self.stream_connected:
                self.stream_connected = False
                async_dispatcher_send(self.hass, self.signal("active"))
            await asyncio.sleep(delay)
            delay = min(60, delay * 2)

    @callback
    def _handle(self, msg: dict) -> None:
        t = msg.get("type", "")
        if t.startswith("event_") and isinstance(msg.get("event"), dict):
            kind, ev = t[6:], msg["event"]
            cam = ev.get("camera")
            if kind == "end":
                self.active.pop(ev["id"], None)
            else:
                self.active[ev["id"]] = ev
            if kind == "new":
                self.last_event[cam] = ev
                self.hass.bus.async_fire(EVENT_FIRED, {
                    "camera": cam, "camera_name": (self.cameras.get(cam) or {}).get("name", cam), "id": ev.get("id"),
                    "label": ev.get("label"), "sub_label": ev.get("sub_label"), "score": ev.get("score"),
                    "zones": ev.get("zones") or [], "start": ev.get("start")})
                async_dispatcher_send(self.hass, self.signal("detection", cam), ev)
            else:  # a better picture, new zones or the end: snapshots of this event refresh
                async_dispatcher_send(self.hass, self.signal("event_changed", cam), ev)
            async_dispatcher_send(self.hass, self.signal("active"))
        elif t == "reolink_event" and msg.get("kind") == "visitor" and msg.get("state"):
            async_dispatcher_send(self.hass, self.signal("doorbell", msg.get("camera")), msg)
        elif t == "notice_mute":
            self.hass.async_create_task(self.status.async_request_refresh())

    def active_labels(self, cam: str) -> set[str]:
        return {e.get("label") for e in self.active.values() if e.get("camera") == cam}

    def has_doorbell(self, cam: str) -> bool:
        c = self.caps.get(cam)
        return bool(c and c.data and any(x.get("group") == "Doorbell" for x in c.data.get("capabilities", [])))

    @staticmethod
    def ts(t: float | None) -> datetime | None:
        return dt_util.utc_from_timestamp(t) if t else None
