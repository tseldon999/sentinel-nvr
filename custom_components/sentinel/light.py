"""Lights from the cameras' capabilities: floodlights (with brightness), status lights."""
from __future__ import annotations

from typing import Any

from homeassistant.components.light import ATTR_BRIGHTNESS, ColorMode, LightEntity
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .capability import CapabilityEntity, cap_entities


async def async_setup_entry(hass: HomeAssistant, entry, add: AddEntitiesCallback) -> None:
    add(cap_entities(entry.runtime_data, "light"))


class CapLight(CapabilityEntity, LightEntity):
    def __init__(self, hub, cam, cap):
        super().__init__(hub, cam, cap)
        dim = cap.get("brightness") is not None
        self._attr_color_mode = ColorMode.BRIGHTNESS if dim else ColorMode.ONOFF
        self._attr_supported_color_modes = {self._attr_color_mode}

    @property
    def is_on(self) -> bool:
        return self.cap.get("state") == "on"

    @property
    def brightness(self) -> int | None:
        b = self.cap.get("brightness")
        return round(b * 255 / 100) if b is not None else None

    async def async_turn_on(self, **kw: Any) -> None:
        if ATTR_BRIGHTNESS in kw and self._attr_color_mode == ColorMode.BRIGHTNESS:
            await self._set({"on": True, "brightness": max(1, round(kw[ATTR_BRIGHTNESS] * 100 / 255))})
        else:
            await self._set({"on": True})

    async def async_turn_off(self, **kw: Any) -> None:
        await self._set({"on": False})
