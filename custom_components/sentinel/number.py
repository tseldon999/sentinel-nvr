"""Numbers from the cameras' capabilities: volumes, sensitivities, brightness, zoom, times, ..."""
from __future__ import annotations

from homeassistant.components.number import NumberEntity, NumberMode
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .capability import CapabilityEntity, cap_entities


async def async_setup_entry(hass: HomeAssistant, entry, add: AddEntitiesCallback) -> None:
    add(cap_entities(entry.runtime_data, "number"))


class CapNumber(CapabilityEntity, NumberEntity):
    _attr_mode = NumberMode.SLIDER

    @property
    def native_min_value(self) -> float:
        return float(self.cap.get("min") or 0)

    @property
    def native_max_value(self) -> float:
        return float(self.cap.get("max") if self.cap.get("max") is not None else 100)

    @property
    def native_step(self) -> float:
        return float(self.cap.get("step") or 1)

    @property
    def native_unit_of_measurement(self) -> str | None:
        return self.cap.get("unit")

    @property
    def native_value(self) -> float | None:
        try:
            return float(self.cap.get("state"))
        except (TypeError, ValueError):
            return None

    async def async_set_native_value(self, value: float) -> None:
        await self._set(int(value) if float(value).is_integer() else value)
