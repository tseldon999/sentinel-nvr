"""MQTT bridge with Home Assistant discovery.

Per camera it creates (all grouped under one HA device per camera):
  binary_sensor  motion, one occupancy sensor per tracked object, per-zone occupancy + loitering
  sensor         live count per object
  image          last event thumbnail (MQTT image entity)
  switch         detection on/off, recording on/off
Events are also published as JSON to <prefix>/events for automations.
"""
from __future__ import annotations

import json
import logging
import threading
from typing import Callable

log = logging.getLogger("sentinel.mqtt")


class MqttBridge:
    def __init__(self, cfg: dict, cameras: dict, on_command: Callable[[str, str, bool], None]):
        import paho.mqtt.client as mqtt

        self.cfg = cfg
        self.cameras = cameras
        self.prefix = cfg["topic_prefix"].rstrip("/")
        self.disc = cfg["discovery_prefix"].rstrip("/")
        self.on_command = on_command
        self._state: dict[str, str] = {}
        self._lock = threading.Lock()
        self.connected = False
        self.client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=cfg.get("client_id", "sentinel"))
        if cfg.get("username"):
            self.client.username_pw_set(cfg["username"], cfg.get("password"))
        self.client.will_set(f"{self.prefix}/available", "offline", retain=True)
        self.client.on_connect = self._on_connect
        self.client.on_disconnect = self._on_disconnect
        self.client.on_message = self._on_message
        self.client.reconnect_delay_set(1, 30)
        self.client.connect_async(cfg["host"], int(cfg["port"]), keepalive=30)
        self.client.loop_start()

    # ------------------------------------------------------------------ connection
    def _on_connect(self, client, userdata, flags, reason_code, properties=None):
        self.connected = not reason_code.is_failure if hasattr(reason_code, "is_failure") else True
        log.info("MQTT connected (%s)", reason_code)
        client.publish(f"{self.prefix}/available", "online", retain=True)
        client.subscribe(f"{self.prefix}/+/+/set")
        client.subscribe(f"{self.disc}/status")
        self.publish_discovery()
        with self._lock:
            for topic, payload in self._state.items():
                client.publish(topic, payload, retain=True)

    def _on_disconnect(self, *args, **kwargs):
        self.connected = False
        log.warning("MQTT disconnected")

    def _on_message(self, client, userdata, msg):
        if msg.topic == f"{self.disc}/status":
            if msg.payload == b"online":  # HA restarted: re-announce
                self.publish_discovery()
            return
        parts = msg.topic.split("/")
        if len(parts) == 4 and parts[3] == "set":
            cam, what = parts[1], parts[2]
            self.on_command(cam, what, msg.payload.decode().upper() == "ON")

    def stop(self):
        try:
            self.client.publish(f"{self.prefix}/available", "offline", retain=True).wait_for_publish(2)
        except Exception:  # noqa: BLE001
            pass
        self.client.loop_stop()
        self.client.disconnect()

    # ------------------------------------------------------------------ discovery
    def _device(self, cam) -> dict:
        return {"identifiers": [f"sentinel_{cam.id}"], "name": cam.name, "manufacturer": "Sentinel NVR",
                "model": "Camera"}

    def _disc(self, component: str, cam, key: str, name: str, extra: dict) -> None:
        uid = f"sentinel_{cam.id}_{key}"
        payload = {"name": name, "unique_id": uid, "object_id": f"{cam.id}_{key}",
                   "availability_topic": f"{self.prefix}/available", "device": self._device(cam), **extra}
        self.client.publish(f"{self.disc}/{component}/{uid}/config", json.dumps(payload), retain=True)

    def publish_discovery(self) -> None:
        for cam in self.cameras.values():
            t = f"{self.prefix}/{cam.id}"
            self._disc("binary_sensor", cam, "motion", "Motion",
                       {"state_topic": f"{t}/motion", "device_class": "motion"})
            for label in cam.objects:
                self._disc("binary_sensor", cam, f"{label}_occupancy", f"{label.title()} detected",
                           {"state_topic": f"{t}/{label}", "value_template": "{{ 'ON' if value|int > 0 else 'OFF' }}",
                            "device_class": "occupancy", "icon": _icon(label)})
                self._disc("sensor", cam, f"{label}_count", f"{label.title()} count",
                           {"state_topic": f"{t}/{label}", "state_class": "measurement", "icon": _icon(label)})
            for zone in cam.zones.values():
                zt = f"{t}/zone/{zone.name}"
                self._disc("binary_sensor", cam, f"zone_{zone.name}", f"{zone.name.replace('_', ' ').title()} occupied",
                           {"state_topic": f"{zt}/occupied", "device_class": "occupancy"})
                if zone.loiter_seconds:
                    self._disc("binary_sensor", cam, f"zone_{zone.name}_loitering",
                               f"{zone.name.replace('_', ' ').title()} loitering",
                               {"state_topic": f"{zt}/loitering", "device_class": "problem", "icon": "mdi:account-clock"})
            self._disc("image", cam, "last_event", "Last event",
                       {"image_topic": f"{t}/thumbnail", "content_type": "image/jpeg"})
            self._disc("sensor", cam, "last_event_label", "Last event",
                       {"state_topic": f"{t}/last_event", "value_template": "{{ value_json.label }}",
                        "json_attributes_topic": f"{t}/last_event", "icon": "mdi:cctv"})
            for what, icon in (("detect", "mdi:motion-sensor"), ("record", "mdi:record-rec")):
                self._disc("switch", cam, what, f"{what.title()}ion" if what == "detect" else "Recording",
                           {"state_topic": f"{t}/{what}/state", "command_topic": f"{t}/{what}/set", "icon": icon})

    # ------------------------------------------------------------------ state
    def state(self, topic: str, payload, retain: bool = True) -> None:
        full = f"{self.prefix}/{topic}"
        if not isinstance(payload, (bytes, bytearray)):
            payload = str(payload)
            with self._lock:
                if self._state.get(full) == payload:
                    return
                self._state[full] = payload
        self.client.publish(full, payload, retain=retain)

    def event(self, kind: str, event: dict) -> None:
        msg = json.dumps({"type": kind, "event": event})
        self.client.publish(f"{self.prefix}/events", msg)
        if kind == "new":
            self.state(f"{event['camera']}/last_event", json.dumps(
                {k: event.get(k) for k in ("id", "label", "sub_label", "score", "zones", "start")}))


def _icon(label: str) -> str:
    return {"person": "mdi:walk", "car": "mdi:car", "truck": "mdi:truck", "motorcycle": "mdi:motorbike",
            "bicycle": "mdi:bicycle", "dog": "mdi:dog", "cat": "mdi:cat", "bird": "mdi:bird",
            "package": "mdi:package-variant-closed"}.get(label, "mdi:eye")
