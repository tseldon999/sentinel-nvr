"""Buttons from the cameras' capabilities: PTZ moves and calibration, guard position, quick replies, restart, ..."""
from __future__ import annotations

from homeassistant.components.button import ButtonDeviceClass, ButtonEntity
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .capability import CapabilityEntity, cap_entities


async def async_setup_entry(hass: HomeAssistant, entry, add: AddEntitiesCallback) -> None:
    add(cap_entities(entry.runtime_data, "button"))


class CapButton(CapabilityEntity, ButtonEntity):
    def __init__(self, hub, cam, cap):
        super().__init__(hub, cam, cap)
        if "reboot" in cap["id"] or "restart" in cap["id"]:
            self._attr_device_class = ButtonDeviceClass.RESTART

    async def async_press(self) -> None:
        await self._set(None)
