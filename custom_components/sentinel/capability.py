"""Every control a camera reports to Sentinel (lights, siren, doorbell, chime, PTZ, image, detection, ...), as Home
Assistant entities. Sentinel reads and changes them on the camera itself, so Home Assistant's own Reolink integration
isn't needed."""
from __future__ import annotations

from typing import Any

from homeassistant.const import EntityCategory
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .entity import SentinelEntity
from .hub import SentinelHub

CONFIG_GROUPS = {"Image", "Detection", "Recording & alerts", "Device", "Other"}
ICONS = {"Lights": "mdi:lightbulb", "Sound": "mdi:volume-high", "Doorbell": "mdi:doorbell", "Chime": "mdi:bell-ring",
         "PTZ": "mdi:pan", "Image": "mdi:image-filter-hdr", "Detection": "mdi:motion-sensor", "Recording & alerts": "mdi:record-rec",
         "Device": "mdi:cog", "Status": "mdi:information-outline"}
# what the camera's PTZ pad (camera page) already does; as entities they're still handy for automations
PTZ_MOVES = ("ptz_left", "ptz_right", "ptz_up", "ptz_down", "ptz_stop", "ptz_zoom_in", "ptz_zoom_out")


class CapabilityEntity(SentinelEntity, CoordinatorEntity):
    def __init__(self, hub: SentinelHub, cam: str, cap: dict) -> None:
        SentinelEntity.__init__(self, hub, cam, f"cap_{cap['id']}")
        CoordinatorEntity.__init__(self, hub.caps[cam])
        self.cap_id = cap["id"]
        self._attr_name = f"{cap['sub']} {cap['name'][:1].lower()}{cap['name'][1:]}" if cap.get("sub") and cap.get("group") != "Chime" else (
            f"Chime {cap['name'][:1].lower()}{cap['name'][1:]}" if cap.get("group") == "Chime" else cap["name"])
        self._attr_icon = ICONS.get(cap.get("group"), None)
        if cap["domain"] in ("sensor", "binary_sensor"):
            self._attr_entity_category = EntityCategory.DIAGNOSTIC
        elif cap.get("group") in CONFIG_GROUPS:
            self._attr_entity_category = EntityCategory.CONFIG
        if cap.get("advanced") or any(cap["id"].split(".")[-1].startswith(m) for m in PTZ_MOVES):
            self._attr_entity_registry_enabled_default = False

    @property
    def cap(self) -> dict:
        return ((self.coordinator.data or {}).get("by_id") or {}).get(self.cap_id) or {}

    @property
    def available(self) -> bool:
        return super().available and bool(self.cap) and self.cap.get("available", True)

    async def _set(self, value: Any) -> None:
        await self.hub.set_capability(self.cam, self.cap_id, value)


def cap_entities(hub: SentinelHub, platform: str) -> list:
    """Entities of one platform for every camera's capabilities."""
    from . import button, light, number, select, sensor, siren, switch  # noqa: F401 - classes live with their platforms
    classes = {"switch": "CapSwitch", "select": "CapSelect", "number": "CapNumber", "button": "CapButton",
               "light": "CapLight", "siren": "CapSiren", "sensor": "CapSensor"}
    if platform not in classes:
        return []
    mod = {"switch": switch, "select": select, "number": number, "button": button, "light": light, "siren": siren, "sensor": sensor}[platform]
    cls = getattr(mod, classes[platform])
    out = []
    for cid, coord in hub.caps.items():
        for cap in (coord.data or {}).get("capabilities", []):
            if cap["domain"] == platform:
                out.append(cls(hub, cid, cap))
    return out
