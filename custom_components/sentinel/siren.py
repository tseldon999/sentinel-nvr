"""Sirens from the cameras' capabilities."""
from __future__ import annotations

from typing import Any

from homeassistant.components.siren import ATTR_DURATION, SirenEntity, SirenEntityFeature
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .capability import CapabilityEntity, cap_entities


async def async_setup_entry(hass: HomeAssistant, entry, add: AddEntitiesCallback) -> None:
    add(cap_entities(entry.runtime_data, "siren"))


class CapSiren(CapabilityEntity, SirenEntity):
    _attr_supported_features = SirenEntityFeature.TURN_ON | SirenEntityFeature.TURN_OFF | SirenEntityFeature.DURATION

    @property
    def is_on(self) -> bool:
        return self.cap.get("state") == "on"

    async def async_turn_on(self, **kw: Any) -> None:
        await self._set({"duration": int(kw[ATTR_DURATION])} if kw.get(ATTR_DURATION) else True)

    async def async_turn_off(self, **kw: Any) -> None:
        await self._set(False)
