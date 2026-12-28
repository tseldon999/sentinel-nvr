"""Shared entity bits: one device per camera, plus the Sentinel server itself."""
from __future__ import annotations

from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.entity import Entity

from .const import DOMAIN
from .hub import SentinelHub


def server_device(hub: SentinelHub) -> DeviceInfo:
    return DeviceInfo(identifiers={(DOMAIN, hub.entry_id)}, name="Sentinel", manufacturer="Sentinel NVR",
                      model="Network video recorder", sw_version=hub.info.get("version"), configuration_url=hub.api.url)


def camera_device(hub: SentinelHub, cam: str) -> DeviceInfo:
    c = hub.cameras.get(cam, {})
    return DeviceInfo(identifiers={(DOMAIN, f"{hub.entry_id}_{cam}")}, name=c.get("name", cam), manufacturer="Sentinel NVR",
                      model="Reolink camera" if c.get("reolink") else "Camera",
                      configuration_url=f"{hub.api.url}/#/camera/{cam}")
    # No via_device here: recent Home Assistant refuses it while adding entities ("deprecated `via_device`
    # parameter; use `via_device_id`"). __init__ links each camera to the Sentinel device by id instead.


class SentinelEntity(Entity):
    _attr_has_entity_name = True

    def __init__(self, hub: SentinelHub, cam: str | None, key: str) -> None:
        self.hub = hub
        self.cam = cam
        self._attr_unique_id = f"{hub.entry_id}_{cam or 'server'}_{key}"
        self._attr_device_info = camera_device(hub, cam) if cam else server_device(hub)
