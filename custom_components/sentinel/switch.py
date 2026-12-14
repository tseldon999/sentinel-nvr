"""Switches: detection and recording per camera, phone alerts for the server, and the cameras' own switches."""
from __future__ import annotations

from typing import Any

from homeassistant.components.switch import SwitchEntity
from homeassistant.const import EntityCategory
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .capability import CapabilityEntity, cap_entities
from .entity import SentinelEntity
from .hub import SentinelHub


async def async_setup_entry(hass: HomeAssistant, entry, add: AddEntitiesCallback) -> None:
    hub: SentinelHub = entry.runtime_data
    ents: list = [PhoneAlerts(hub)]
    for cid in hub.cameras:
        ents += [CamToggle(hub, cid, "detect", "detect", "mdi:motion-sensor"), CamToggle(hub, cid, "record", "recording", "mdi:record-rec")]
    ents += cap_entities(hub, "switch")
    add(ents)


class CamToggle(SentinelEntity, CoordinatorEntity, SwitchEntity):
    _attr_entity_category = EntityCategory.CONFIG

    def __init__(self, hub, cam, path, field, icon):
        SentinelEntity.__init__(self, hub, cam, path)
        CoordinatorEntity.__init__(self, hub.status)
        self.path, self.field = path, field
        self._attr_translation_key = path
        self._attr_icon = icon

    @property
    def is_on(self) -> bool:
        return bool(((self.coordinator.data or {}).get("by_id", {}).get(self.cam) or {}).get(self.field))

    async def _set(self, on: bool) -> None:
        await self.hub.api.post(f"api/cameras/{self.cam}/{self.path}", {"enabled": on})
        await self.coordinator.async_request_refresh()

    async def async_turn_on(self, **kw: Any) -> None:
        await self._set(True)

    async def async_turn_off(self, **kw: Any) -> None:
        await self._set(False)


class PhoneAlerts(SentinelEntity, CoordinatorEntity, SwitchEntity):
    """Sentinel's phone push alerts. Off = muted until turned back on."""
    _attr_translation_key = "phone_alerts"
    _attr_icon = "mdi:cellphone-message"

    def __init__(self, hub):
        SentinelEntity.__init__(self, hub, None, "phone_alerts")
        CoordinatorEntity.__init__(self, hub.status)

    @property
    def is_on(self) -> bool:
        import time
        until = ((self.coordinator.data or {}).get("mute") or {}).get("muted_until") or 0
        return until <= time.time()

    async def async_turn_on(self, **kw: Any) -> None:
        await self.hub.api.post("api/notifications/mute", {"minutes": 0})
        await self.coordinator.async_request_refresh()

    async def async_turn_off(self, **kw: Any) -> None:
        await self.hub.api.post("api/notifications/mute", {"minutes": -1})
        await self.coordinator.async_request_refresh()


class CapSwitch(CapabilityEntity, SwitchEntity):
    @property
    def is_on(self) -> bool:
        return self.cap.get("state") == "on"

    async def async_turn_on(self, **kw: Any) -> None:
        await self._set(True)

    async def async_turn_off(self, **kw: Any) -> None:
        await self._set(False)
