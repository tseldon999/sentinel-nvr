"""MQTT bridge with Home Assistant discovery.

Per camera it creates (all grouped under one HA device per camera):
  binary_sensor  motion, one occupancy sensor per tracked object, per-zone occupancy + loitering
  sensor         live count per object
  image          last event thumbnail (MQTT image entity)
  switch         detection on/off, recording on/off
  Reolink extras (only what each camera has): floodlight / auto-tracking / privacy mask / status light switches,
                 siren button, IR and day/night selects
Events are also published as JSON to <prefix>/events for automations.
"""
from __future__ import annotations

import json
import logging
import threading
from typing import Callable

log = logging.getLogger("sentinel.mqtt")


class MqttBridge:
    on_reolink: Callable[[str, str, str], None] | None = None  # (camera, feature, payload)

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
        self.ha_online: bool | None = None  # Home Assistant's own birth/will on <discovery>/status; None until it says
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
        self.ha_online = None
        log.warning("MQTT disconnected")

    def _on_message(self, client, userdata, msg):
        if msg.topic == f"{self.disc}/status":
            self.ha_online = msg.payload == b"online"
            if msg.payload == b"online":  # HA restarted: re-announce
                self.publish_discovery()
            return
        parts = msg.topic.split("/")
        if len(parts) == 4 and parts[3] == "set":
            cam, what = parts[1], parts[2]
            if what.startswith("rl_"):
                if self.on_reolink:
                    self.on_reolink(cam, what[3:], msg.payload.decode())
                return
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

    # ------------------------------------------------------------------ Reolink extras
    REOLINK_SWITCHES = {"floodlight": ("Floodlight", "mdi:light-flood-down"), "auto_track": ("Auto-tracking", "mdi:radar"),
                        "privacy_mask": ("Privacy mask", "mdi:eye-off"), "siren_on_alarm": ("Siren on alarm", "mdi:alarm-light-outline"),
                        "push": ("Reolink app notifications", "mdi:bell"), "recording": ("Record to SD card", "mdi:sd")}
    REOLINK_SELECTS = {"ir": ("Infrared", "mdi:led-variant-on"), "daynight": ("Day / night", "mdi:theme-light-dark"),
                       "status_led": ("Status light", "mdi:led-on")}

    def reolink_clear(self) -> None:
        """Remove the mirrored Reolink controls from Home Assistant (empty retained discovery = delete)."""
        for cam in self.cameras.values():
            for comp, keys in (("switch", [f"rl_{k}" for k in self.REOLINK_SWITCHES] + ["rl_siren_hold"]),
                               ("select", [f"rl_{k}" for k in self.REOLINK_SELECTS]), ("button", ["rl_siren"])):
                for key in keys:
                    self.client.publish(f"{self.disc}/{comp}/sentinel_{cam.id}_{key}/config", "", retain=True)

    def reolink_discovery(self, cam, features: dict) -> None:
        t = f"{self.prefix}/{cam.id}"
        for key, (name, icon) in self.REOLINK_SWITCHES.items():
            if key in features:
                self._disc("switch", cam, f"rl_{key}", name, {"state_topic": f"{t}/rl_{key}/state",
                                                              "command_topic": f"{t}/rl_{key}/set", "icon": icon})
        for key, (name, icon) in self.REOLINK_SELECTS.items():
            if key in features:
                self._disc("select", cam, f"rl_{key}", name, {"state_topic": f"{t}/rl_{key}/state", "command_topic": f"{t}/rl_{key}/set",
                                                              "options": list(features[key]["options"]), "icon": icon})
        if "siren" in features:
            self._disc("button", cam, "rl_siren", "Sound siren", {"command_topic": f"{t}/rl_siren/set", "icon": "mdi:alarm-light",
                                                                  "payload_press": "PRESS"})
            self._disc("switch", cam, "rl_siren_hold", "Siren", {"command_topic": f"{t}/rl_siren_hold/set",
                                                                 "optimistic": True, "icon": "mdi:alarm-light"})

    def reolink_state(self, cam_id: str, features: dict) -> None:
        for key in self.REOLINK_SWITCHES:
            if key in features:
                self.state(f"{cam_id}/rl_{key}/state", "ON" if features[key].get("on") else "OFF")
        for key in self.REOLINK_SELECTS:
            if key in features and features[key].get("value") is not None:
                self.state(f"{cam_id}/rl_{key}/state", features[key]["value"])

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
