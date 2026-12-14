"""One camera entity per Sentinel camera: pictures from Sentinel, live video from its restream when shared."""
from __future__ import annotations

from homeassistant.components.camera import Camera, CameraEntityFeature
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .api import SentinelError
from .entity import camera_device
from .hub import SentinelHub


async def async_setup_entry(hass: HomeAssistant, entry, add: AddEntitiesCallback) -> None:
    hub: SentinelHub = entry.runtime_data
    add(SentinelCamera(hub, cid) for cid in hub.cameras)


class SentinelCamera(CoordinatorEntity, Camera):
    _attr_has_entity_name = True
    _attr_name = None  # the device's name

    def __init__(self, hub: SentinelHub, cam: str) -> None:
        CoordinatorEntity.__init__(self, hub.status)
        Camera.__init__(self)
        self.hub, self.cam = hub, cam
        self._attr_unique_id = f"{hub.entry_id}_{cam}_camera"
        self._attr_device_info = camera_device(hub, cam)
        self._rtsp = hub.cameras[cam].get("rtsp")
        if self._rtsp:
            self._attr_supported_features = CameraEntityFeature.STREAM

    @property
    def available(self) -> bool:
        st = (self.coordinator.data or {}).get("by_id", {}).get(self.cam)
        return super().available and bool(st) and st.get("status") == "online"

    @property
    def is_recording(self) -> bool:
        st = (self.coordinator.data or {}).get("by_id", {}).get(self.cam) or {}
        return st.get("recorder") == "recording"

    @property
    def motion_detection_enabled(self) -> bool:
        st = (self.coordinator.data or {}).get("by_id", {}).get(self.cam) or {}
        return bool(st.get("detect"))

    @property
    def extra_state_attributes(self) -> dict:
        st = (self.coordinator.data or {}).get("by_id", {}).get(self.cam) or {}
        return {"sentinel_id": self.cam, "width": st.get("width"), "height": st.get("height")}

    async def stream_source(self) -> str | None:
        return self._rtsp

    async def async_camera_image(self, width: int | None = None, height: int | None = None) -> bytes | None:
        params = {"h": height} if height else None
        try:
            return await self.hub.api.get(f"api/cameras/{self.cam}/latest.jpg", params=params, raw=True)
        except SentinelError:
            return None

    async def async_enable_motion_detection(self) -> None:
        await self.hub.api.post(f"api/cameras/{self.cam}/detect", {"enabled": True})
        await self.coordinator.async_request_refresh()

    async def async_disable_motion_detection(self) -> None:
        await self.hub.api.post(f"api/cameras/{self.cam}/detect", {"enabled": False})
        await self.coordinator.async_request_refresh()
