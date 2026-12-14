"""Event entities: every detection per camera (person, car, ...), and doorbell presses."""
from __future__ import annotations

from homeassistant.components.event import EventDeviceClass, EventEntity
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .entity import SentinelEntity
from .hub import SentinelHub


async def async_setup_entry(hass: HomeAssistant, entry, add: AddEntitiesCallback) -> None:
    hub: SentinelHub = entry.runtime_data
    ents: list = []
    for cid, c in hub.cameras.items():
        ents.append(Detection(hub, cid, list(dict.fromkeys([*(c.get("labels") or []), "other"]))))
        if hub.has_doorbell(cid):
            ents.append(Ring(hub, cid))
    add(ents)


class Detection(SentinelEntity, EventEntity):
    _attr_translation_key = "detection"
    _attr_icon = "mdi:cctv"

    def __init__(self, hub, cam, labels):
        super().__init__(hub, cam, "detection")
        self._attr_event_types = labels

    async def async_added_to_hass(self) -> None:
        self.async_on_remove(async_dispatcher_connect(self.hass, self.hub.signal("detection", self.cam), self._new))

    @callback
    def _new(self, ev) -> None:
        label = ev.get("label") if ev.get("label") in self.event_types else "other"
        self._trigger_event(label, {"event_id": ev.get("id"), "label": ev.get("label"), "sub_label": ev.get("sub_label"),
                                    "zones": ev.get("zones") or [], "score": ev.get("score"),
                                    "snapshot": f"/api/sentinel_proxy/{self.hub.entry_id}/api/events/{ev.get('id')}/snap.jpg"})
        self.async_write_ha_state()


class Ring(SentinelEntity, EventEntity):
    _attr_translation_key = "doorbell"
    _attr_device_class = EventDeviceClass.DOORBELL
    _attr_event_types = ["ring"]

    def __init__(self, hub, cam):
        super().__init__(hub, cam, "doorbell")

    async def async_added_to_hass(self) -> None:
        self.async_on_remove(async_dispatcher_connect(self.hass, self.hub.signal("doorbell", self.cam), self._ring))

    @callback
    def _ring(self, msg) -> None:
        self._trigger_event("ring")
        self.async_write_ha_state()
