"""Sensors: detections today and the last detection per camera, the server's storage, CPU and detector, and the
cameras' own read-outs (day/night, Wi-Fi signal, ...)."""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from homeassistant.components.sensor import SensorDeviceClass, SensorEntity, SensorEntityDescription, SensorStateClass
from homeassistant.const import PERCENTAGE, EntityCategory, UnitOfInformation, UnitOfTime
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .capability import CapabilityEntity, cap_entities
from .entity import SentinelEntity
from .hub import SentinelHub


@dataclass(frozen=True, kw_only=True)
class ServerSensor(SensorEntityDescription):
    value: Callable[[dict], Any]


GB = 1024 ** 3
SERVER = [
    ServerSensor(key="storage_free", translation_key="storage_free", native_unit_of_measurement=UnitOfInformation.GIGABYTES,
                 device_class=SensorDeviceClass.DATA_SIZE, state_class=SensorStateClass.MEASUREMENT, suggested_display_precision=0,
                 value=lambda s: round((s.get("storage") or {}).get("free", 0) / GB, 1)),
    ServerSensor(key="storage_used", translation_key="storage_used", native_unit_of_measurement=PERCENTAGE, icon="mdi:harddisk",
                 state_class=SensorStateClass.MEASUREMENT, suggested_display_precision=0,
                 value=lambda s: round(100 * (s.get("storage") or {}).get("used", 0) / max(1, (s.get("storage") or {}).get("total", 1)), 1)),
    ServerSensor(key="cpu", translation_key="cpu", native_unit_of_measurement=PERCENTAGE, icon="mdi:cpu-64-bit",
                 state_class=SensorStateClass.MEASUREMENT, entity_category=EntityCategory.DIAGNOSTIC,
                 value=lambda s: (s.get("system") or {}).get("cpu_pct")),
    ServerSensor(key="memory", translation_key="memory", native_unit_of_measurement=PERCENTAGE, icon="mdi:memory",
                 state_class=SensorStateClass.MEASUREMENT, entity_category=EntityCategory.DIAGNOSTIC, suggested_display_precision=0,
                 value=lambda s: round(100 * (s.get("system") or {}).get("mem_used", 0) / max(1, (s.get("system") or {}).get("mem_total", 1)), 1)),
    ServerSensor(key="detector_ms", translation_key="detector_ms", native_unit_of_measurement=UnitOfTime.MILLISECONDS, icon="mdi:speedometer",
                 state_class=SensorStateClass.MEASUREMENT, entity_category=EntityCategory.DIAGNOSTIC, suggested_display_precision=0,
                 value=lambda s: (s.get("detector") or {}).get("inference_ms")),
    ServerSensor(key="active_events", translation_key="active_events", icon="mdi:motion-sensor", state_class=SensorStateClass.MEASUREMENT,
                 value=lambda s: s.get("active_events")),
    ServerSensor(key="version", translation_key="version", icon="mdi:information-outline", entity_category=EntityCategory.DIAGNOSTIC,
                 value=lambda s: s.get("version")),
]


async def async_setup_entry(hass: HomeAssistant, entry, add: AddEntitiesCallback) -> None:
    hub: SentinelHub = entry.runtime_data
    ents: list = [Server(hub, d) for d in SERVER] + [TodayTotal(hub)]
    for cid in hub.cameras:
        ents += [Today(hub, cid), LastDetection(hub, cid)]
    ents += cap_entities(hub, "sensor")
    add(ents)


class Server(SentinelEntity, CoordinatorEntity, SensorEntity):
    entity_description: ServerSensor

    def __init__(self, hub, desc):
        SentinelEntity.__init__(self, hub, None, desc.key)
        CoordinatorEntity.__init__(self, hub.status)
        self.entity_description = desc

    @property
    def native_value(self):
        try:
            return self.entity_description.value(self.coordinator.data or {})
        except Exception:  # noqa: BLE001
            return None


class TodayTotal(SentinelEntity, CoordinatorEntity, SensorEntity):
    _attr_translation_key = "detections_today"
    _attr_icon = "mdi:counter"
    _attr_state_class = SensorStateClass.TOTAL

    def __init__(self, hub):
        SentinelEntity.__init__(self, hub, None, "detections_today")
        CoordinatorEntity.__init__(self, hub.stats)

    @property
    def native_value(self):
        return (self.coordinator.data or {}).get("total")

    @property
    def extra_state_attributes(self):
        return (self.coordinator.data or {}).get("by_label") or {}


class Today(SentinelEntity, CoordinatorEntity, SensorEntity):
    _attr_translation_key = "detections_today"
    _attr_icon = "mdi:counter"
    _attr_state_class = SensorStateClass.TOTAL

    def __init__(self, hub, cam):
        SentinelEntity.__init__(self, hub, cam, "detections_today")
        CoordinatorEntity.__init__(self, hub.stats)

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        self.async_on_remove(async_dispatcher_connect(self.hass, self.hub.signal("detection", self.cam), self._new))

    @callback
    def _new(self, ev) -> None:  # count it now; the next poll brings the exact figures
        d = self.coordinator.data or {}
        cams = d.setdefault("by_camera", {}).setdefault(self.cam, {})
        cams[ev.get("label")] = cams.get(ev.get("label"), 0) + 1
        self.async_write_ha_state()

    @property
    def native_value(self):
        return sum(((self.coordinator.data or {}).get("by_camera") or {}).get(self.cam, {}).values())

    @property
    def extra_state_attributes(self):
        return ((self.coordinator.data or {}).get("by_camera") or {}).get(self.cam, {})


class LastDetection(SentinelEntity, SensorEntity):
    """The object in the camera's latest detection, with who/what, zones, time and a link to its picture."""
    _attr_translation_key = "last_detection"
    _attr_icon = "mdi:eye"

    def __init__(self, hub, cam):
        super().__init__(hub, cam, "last_detection")
        self._ev: dict | None = None

    async def async_added_to_hass(self) -> None:
        self.async_on_remove(async_dispatcher_connect(self.hass, self.hub.signal("detection", self.cam), self._new))
        try:
            evs = await self.hub.api.get("api/events", params={"camera": self.cam, "limit": 1})
            self._ev = evs[0] if evs else None
        except Exception:  # noqa: BLE001
            pass

    @callback
    def _new(self, ev) -> None:
        self._ev = ev
        self.async_write_ha_state()

    @property
    def native_value(self):
        if not self._ev:
            return None
        return (self._ev.get("sub_label") or self._ev.get("label") or "").replace("_", " ").capitalize() or None

    @property
    def extra_state_attributes(self):
        e = self._ev or {}
        if not e:
            return {}
        return {"event_id": e.get("id"), "label": e.get("label"), "sub_label": e.get("sub_label"), "zones": e.get("zones") or [],
                "score": e.get("score"), "time": self.hub.ts(e.get("start")),
                "snapshot": f"/api/sentinel_proxy/{self.hub.entry_id}/api/events/{e.get('id')}/snap.jpg"}


class CapSensor(CapabilityEntity, SensorEntity):
    @property
    def native_value(self):
        v = self.cap.get("state")
        return v if not isinstance(v, str) else v.replace("_", " ").capitalize()

    @property
    def native_unit_of_measurement(self):
        return self.cap.get("unit")
