"""Selects from the cameras' capabilities: day/night, floodlight mode, PTZ presets, chime ringtones, ..."""
from __future__ import annotations

from homeassistant.components.select import SelectEntity
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .capability import CapabilityEntity, cap_entities


async def async_setup_entry(hass: HomeAssistant, entry, add: AddEntitiesCallback) -> None:
    add(cap_entities(entry.runtime_data, "select"))


class CapSelect(CapabilityEntity, SelectEntity):
    """Options show with the camera's own labels; the camera gets its own value back."""

    def _labels(self) -> dict[str, str]:
        opts = [str(o) for o in self.cap.get("options") or []]
        lab = self.cap.get("labels") or {}
        out, seen = {}, set()
        for o in opts:
            t = str(lab.get(o) or o.replace("_", " ").capitalize())
            if t in seen:
                t = f"{t} ({o})"
            seen.add(t)
            out[o] = t
        return out

    @property
    def options(self) -> list[str]:
        return list(self._labels().values())

    @property
    def current_option(self) -> str | None:
        return self._labels().get(str(self.cap.get("state")))

    async def async_select_option(self, option: str) -> None:
        value = next((k for k, v in self._labels().items() if v == option), option)
        await self._set(value)
