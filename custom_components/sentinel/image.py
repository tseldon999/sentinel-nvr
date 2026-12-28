"""Per camera: a live Snapshot (the current frame), the picture of its latest detection, plus one per object type it tracks ("Last person",
"Last car" ...), like Frigate's. They follow Sentinel's live event stream, and an event's picture is refreshed while
it goes on, because Sentinel keeps swapping in a better frame."""
from __future__ import annotations

import time
from datetime import timedelta
from typing import Any

from homeassistant.components.image import ImageEntity
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.event import async_track_time_interval

from .api import SentinelError
from .entity import SentinelEntity
from .hub import SentinelHub

ICONS = {"person": "mdi:walk", "car": "mdi:car", "truck": "mdi:truck", "motorcycle": "mdi:motorbike",
         "bicycle": "mdi:bicycle", "dog": "mdi:dog", "cat": "mdi:cat", "bird": "mdi:bird",
         "package": "mdi:package-variant-closed", "face": "mdi:face-recognition", "plate": "mdi:card-text-outline"}
REFRESH_EVERY = 3  # seconds: at most this often while an event's picture is being improved
LIVE_BUSY = 10      # Snapshot: seconds between frames while there's motion or a detection
LIVE_QUIET = 60     # ... and when nothing is happening (each new frame is a state change in Home Assistant)


async def async_setup_entry(hass: HomeAssistant, entry, add: AddEntitiesCallback) -> None:
    hub: SentinelHub = entry.runtime_data
    ents: list[SentinelSnapshot] = []
    for cid, cam in hub.cameras.items():
        ents.append(SentinelLiveSnapshot(hass, hub, cid))
        ents.append(SentinelSnapshot(hass, hub, cid, None))
        ents += [SentinelSnapshot(hass, hub, cid, label) for label in cam.get("labels") or []]
    add(ents)


class SentinelSnapshot(SentinelEntity, ImageEntity):
    _attr_content_type = "image/jpeg"

    def __init__(self, hass: HomeAssistant, hub: SentinelHub, cam: str, label: str | None) -> None:
        SentinelEntity.__init__(self, hub, cam, f"snapshot_{label}" if label else "snapshot")
        ImageEntity.__init__(self, hass, verify_ssl=False)
        self.label = label
        self._attr_name = f"Last {label.replace('_', ' ')}" if label else "Last event"
        self._attr_icon = ICONS.get(label or "", "mdi:image-search" if label is None else "mdi:eye")
        self._event: dict[str, Any] | None = None
        self._version = 0
        self._last_write = 0.0

    # ------------------------------------------------------------------ state
    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        ev = self._event or {}
        return {"event_id": ev.get("id"), "label": ev.get("label"), "sub_label": ev.get("sub_label"),
                "score": ev.get("score"), "zones": ev.get("zones") or [], "camera": self.cam,
                "start": self.hub.ts(ev.get("start")), "active": bool(ev.get("id") in self.hub.active)}

    def _wants(self, ev: dict) -> bool:
        return ev.get("camera") == self.cam and (self.label is None or ev.get("label") == self.label)

    def _show(self, ev: dict) -> None:
        self._event = ev
        self._version += 1
        self._attr_image_last_updated = self.hub.ts(time.time())
        self._cached_image = None
        self._last_write = time.time()
        self.async_write_ha_state()

    # ------------------------------------------------------------------ updates
    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        self.async_on_remove(async_dispatcher_connect(self.hass, self.hub.signal("detection", self.cam), self._on_new))
        self.async_on_remove(async_dispatcher_connect(self.hass, self.hub.signal("event_changed", self.cam), self._on_change))
        params: dict[str, Any] = {"camera": self.cam, "limit": 1}
        if self.label:
            params["label"] = self.label
        try:
            evs = await self.hub.api.get("api/events", params=params)
        except SentinelError:
            evs = []
        if evs and self._event is None:
            self._event = evs[0]
            self._attr_image_last_updated = self.hub.ts(evs[0].get("start"))
            self.async_write_ha_state()

    @callback
    def _on_new(self, ev: dict) -> None:
        if self._wants(ev):
            self._show(ev)

    @callback
    def _on_change(self, ev: dict) -> None:
        """A better picture for the event being shown, or it ended: refresh, but not on every frame."""
        if not self._event or ev.get("id") != self._event.get("id"):
            return
        ended = ev.get("end") is not None or ev.get("id") not in self.hub.active
        if ended or time.time() - self._last_write >= REFRESH_EVERY:
            self._show({**self._event, **ev})

    async def async_image(self) -> bytes | None:
        ev = self._event
        if not ev:
            return None
        for kind in ("snap", "thumb"):
            try:
                return await self.hub.api.get(f"api/events/{ev['id']}/{kind}.jpg", raw=True,
                                              params={"v": self._version})
            except SentinelError:
                continue
        return None


class SentinelLiveSnapshot(SentinelEntity, ImageEntity):
    """The camera's current frame as an image entity, refreshed every 10 s while something is happening and once
    a minute otherwise. Same picture as the camera entity's still."""

    _attr_content_type = "image/jpeg"
    _attr_name = "Snapshot"
    _attr_icon = "mdi:camera"

    def __init__(self, hass: HomeAssistant, hub: SentinelHub, cam: str) -> None:
        SentinelEntity.__init__(self, hub, cam, "live_snapshot")
        ImageEntity.__init__(self, hass, verify_ssl=False)
        self._last = 0.0

    @property
    def _st(self) -> dict:
        return ((self.hub.status.data or {}).get("by_id") or {}).get(self.cam) or {}

    @property
    def available(self) -> bool:
        return self.hub.status.last_update_success and self._st.get("status") == "online"

    def _busy(self) -> bool:
        return bool(self._st.get("motion")) or bool(self.hub.active_labels(self.cam))

    @callback
    def _bump(self, *_: Any) -> None:
        self._last = time.time()
        self._attr_image_last_updated = self.hub.ts(self._last)
        self._cached_image = None
        self.async_write_ha_state()

    @callback
    def _tick(self, *_: Any) -> None:
        if self.available and time.time() - self._last >= (LIVE_BUSY if self._busy() else LIVE_QUIET) - 1:
            self._bump()

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        self.async_on_remove(async_track_time_interval(self.hass, self._tick, timedelta(seconds=LIVE_BUSY)))
        # a new detection: show it straight away rather than up to a minute later
        self.async_on_remove(async_dispatcher_connect(self.hass, self.hub.signal("detection", self.cam), self._bump))
        self.async_on_remove(self.hub.status.async_add_listener(self.async_write_ha_state))
        self._bump()

    async def async_image(self) -> bytes | None:
        try:
            return await self.hub.api.get(f"api/cameras/{self.cam}/latest.jpg", raw=True)
        except SentinelError:
            return None
