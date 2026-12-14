"""Per camera: online, motion, and one 'detected' sensor per object Sentinel tracks (on while a detection lasts).
Plus the doorbell button for doorbells."""
from __future__ import annotations

from homeassistant.components.binary_sensor import BinarySensorDeviceClass, BinarySensorEntity
from homeassistant.const import EntityCategory
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .entity import SentinelEntity
from .hub import SentinelHub
from .capability import cap_entities

ICONS = {"person": "mdi:walk", "car": "mdi:car", "truck": "mdi:truck", "motorcycle": "mdi:motorbike", "bicycle": "mdi:bicycle",
         "dog": "mdi:dog", "cat": "mdi:cat", "bird": "mdi:bird", "package": "mdi:package-variant-closed", "face": "mdi:face-recognition"}


async def async_setup_entry(hass: HomeAssistant, entry, add: AddEntitiesCallback) -> None:
    hub: SentinelHub = entry.runtime_data
    ents: list = []
    for cid, c in hub.cameras.items():
        ents += [Online(hub, cid), Motion(hub, cid)]
        ents += [Detected(hub, cid, label) for label in (c.get("labels") or ["person", "car", "dog", "cat"])]
        if hub.has_doorbell(cid):
            ents.append(Doorbell(hub, cid))
    ents += cap_entities(hub, "binary_sensor")
    add(ents)


class _Status(SentinelEntity, CoordinatorEntity, BinarySensorEntity):
    def __init__(self, hub, cam, key):
        SentinelEntity.__init__(self, hub, cam, key)
        CoordinatorEntity.__init__(self, hub.status)

    @property
    def st(self) -> dict:
        return (self.coordinator.data or {}).get("by_id", {}).get(self.cam) or {}


class Online(_Status):
    _attr_device_class = BinarySensorDeviceClass.CONNECTIVITY
    _attr_entity_category = EntityCategory.DIAGNOSTIC
    _attr_translation_key = "online"

    def __init__(self, hub, cam):
        super().__init__(hub, cam, "online")

    @property
    def is_on(self) -> bool:
        return self.st.get("status") == "online"

    @property
    def available(self) -> bool:
        return self.coordinator.last_update_success


class Motion(_Status):
    _attr_device_class = BinarySensorDeviceClass.MOTION

    def __init__(self, hub, cam):
        super().__init__(hub, cam, "motion")

    @property
    def is_on(self) -> bool:
        return bool(self.st.get("motion")) or bool(self.hub.active_labels(self.cam))


class Detected(SentinelEntity, BinarySensorEntity):
    """On while Sentinel has an ongoing detection of this object on this camera."""
    _attr_device_class = BinarySensorDeviceClass.OCCUPANCY

    def __init__(self, hub, cam, label):
        super().__init__(hub, cam, f"detected_{label}")
        self.label = label
        self._attr_name = f"{label.replace('_', ' ').capitalize()} detected"
        self._attr_icon = ICONS.get(label, "mdi:eye")

    async def async_added_to_hass(self) -> None:
        self.async_on_remove(async_dispatcher_connect(self.hass, self.hub.signal("active"), self.async_write_ha_state))

    @property
    def available(self) -> bool:
        return self.hub.stream_connected

    @property
    def is_on(self) -> bool:
        return self.label in self.hub.active_labels(self.cam)

    @property
    def extra_state_attributes(self) -> dict:
        evs = [e for e in self.hub.active.values() if e.get("camera") == self.cam and e.get("label") == self.label]
        if not evs:
            return {}
        e = max(evs, key=lambda x: x.get("start") or 0)
        return {"event_id": e.get("id"), "sub_label": e.get("sub_label"), "zones": e.get("zones") or [], "score": e.get("score")}


class Doorbell(SentinelEntity, BinarySensorEntity):
    """On for a few seconds when someone presses the doorbell."""
    _attr_translation_key = "doorbell"
    _attr_icon = "mdi:doorbell"

    def __init__(self, hub, cam):
        super().__init__(hub, cam, "doorbell_pressed")
        self._on = False
        self._off = None

    async def async_added_to_hass(self) -> None:
        self.async_on_remove(async_dispatcher_connect(self.hass, self.hub.signal("doorbell", self.cam), self._ring))

    @callback
    def _ring(self, msg) -> None:
        self._on = True
        self.async_write_ha_state()
        if self._off:
            self._off()
        from homeassistant.helpers.event import async_call_later

        def off(_now):
            self._on = False
            self.async_write_ha_state()
        self._off = async_call_later(self.hass, 10, off)

    @property
    def is_on(self) -> bool:
        return self._on
