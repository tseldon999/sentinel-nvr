"""Configuration loading for Sentinel NVR.

The main config lives in /etc/sentinel/config.yml. Zones edited from the web UI are
stored separately in zones.yml next to it, so the UI never rewrites (and loses the
comments in) the hand-written config.
"""
from __future__ import annotations

import copy
import logging
import os
import re
import shutil
import threading
from dataclasses import dataclass, field
from typing import Any

import yaml

log = logging.getLogger("sentinel.config")

CONFIG_PATH = os.environ.get("SENTINEL_CONFIG", "/etc/sentinel/config.yml")

DEFAULT_OBJECTS = ["person", "car", "truck", "bus", "motorcycle", "bicycle", "dog", "cat", "bird", "package"]
VEHICLES = {"car", "truck", "motorcycle", "bus"}
ANIMALS = {"dog", "cat", "bird", "horse", "sheep", "cow", "bear", "deer"}

_env_re = re.compile(r"\{([A-Z0-9_]+)\}")


def _expand_env(value: Any) -> Any:
    """Allow {SENTINEL_CAM_PASSWORD}-style placeholders so secrets can live in an env file."""
    if isinstance(value, str):
        return _env_re.sub(lambda m: os.environ.get(m.group(1), m.group(0)), value)
    if isinstance(value, list):
        return [_expand_env(v) for v in value]
    if isinstance(value, dict):
        return {k: _expand_env(v) for k, v in value.items()}
    return value


def _merge(base: dict, override: dict) -> dict:
    out = copy.deepcopy(base)
    for k, v in (override or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _merge(out[k], v)
        else:
            out[k] = v
    return out


def slugify(text: str) -> str:
    return re.sub(r"[^a-z0-9_]+", "_", text.lower()).strip("_")


DEFAULTS = {
    "server": {"host": "0.0.0.0", "port": 5080, "https_port": 5443, "tls_cert": None, "tls_key": None,
               # Reverse proxies / tunnels whose X-Forwarded-For / CF-Connecting-IP is believed (for sign-in throttling).
               "trusted_proxies": ["127.0.0.1/32", "::1/128"]},
    "auth": {"username": None, "password": None},
    "storage": {"path": "/var/lib/sentinel", "retain_days": 0, "event_retain_days": 30,
                # retain_days 0 = no age limit: record until the disk is down to min_free_gb, then the oldest goes first.
                "min_free_gb": 50, "segment_seconds": 10, "pre_capture": 5, "post_capture": 5,
                # Swap event pictures for a full-resolution frame from the main stream. Off by default: on a
                # Reolink NVR every grab opens a channel's 4K stream, and frequent grabs can overwhelm it.
                "hires_snapshots": False},
    # hw_decode auto: with no hwaccel_args set, decode the detection stream on the Intel GPU when one is passed in
    "ffmpeg": {"hwaccel_args": [], "hw_decode": "auto", "rtsp_transport": "tcp", "path": "ffmpeg"},
    "detector": {"model": "/opt/sentinel/models/yolo11n.onnx", "input_size": 640,
                 "providers": ["CPUExecutionProvider"], "threads": 0, "min_score": 0.45,
                 # auto = the Intel GPU through OpenVINO when one is passed in, else the CPU; or "gpu" / "cpu"
                 "device": "auto",
                 # while there is motion but nothing is being tracked (trees, shadows, rain), check at most this often
                 "idle_motion_interval": 0.5,
                 "threshold": 0.62, "nms": 0.45, "labels": None},
    "tracking": {"stationary_after": 15, "lost_after": 3, "stationary_lost_after": 60,
                 "max_event_seconds": 600, "min_hits": 2},
    "packages": {"enabled": True, "model": "/opt/sentinel/models/packages-world.onnx",
                 "prompts": ["package", "cardboard box", "parcel", "mailer bag", "shipping envelope"],
                 "interval": 30, "motion_interval": 5, "after_motion": 3, "min_score": 0.15, "threshold": 0.25,
                 "gone_after": 45, "notify_removed": True},
    "faces": {"enabled": False,
              "detector_model": "/opt/sentinel/models/face_detection_yunet_2023mar.onnx",
              "recognizer_model": "/opt/sentinel/models/face_recognition_sface_2021dec.onnx",
              "threshold": 0.40, "min_face_px": 40},
    "plates": {"enabled": False, "detector_model": "/opt/sentinel/models/plate_detector.onnx",
               "ocr_model": "cct-xs-v1-global-model", "min_score": 0.5, "known": {}},
    "go2rtc": {"enabled": True, "path": None, "api_port": 1984, "rtsp_port": 8554, "webrtc_port": 8555,
               "restream": True, "candidates": [], "share_rtsp": False},
    "ai": {"enabled": False,
           "describe": {"provider": "none", "model": "", "labels": ["person", "car", "truck", "package", "dog", "cat"],
                        "prompt": ""},
           "embed": {"provider": "none", "model": ""},
           "query": {"provider": "none", "model": ""},
           "providers": {"ollama": {"url": "http://localhost:11434"},
                         "openai": {"url": "https://api.openai.com/v1", "api_key": ""},
                         "anthropic": {"api_key": ""},
                         "gemini": {"api_key": ""}}},
    "push": {"enabled": True, "public_url": "", "cooldown": 30, "expo_access_token": ""},
    # Plugins. reolink.backend: "direct" (Sentinel talks to the NVR/cameras) or "home_assistant" (through HA's
    # Reolink integration). map: {camera_id: {role: entity_id}} pins entities the automatic matching gets wrong.
    "plugins": {"reolink": {"enabled": True, "backend": "direct", "ha_url": "", "ha_token": "", "map": {},
                            # reboot a Reolink camera (not an NVR) that has sent no video for this many minutes; 0 = never
                            "auto_reboot": True, "reboot_after": 5}},
    "mqtt": {"enabled": False, "host": "localhost", "port": 1883, "username": None, "password": None,
             "topic_prefix": "sentinel", "discovery_prefix": "homeassistant", "client_id": "sentinel",
             # Mirror each Reolink camera's controls into HA over MQTT. Off by default: it polls every camera's
             # settings from the NVR's web service, which Reolink NVRs can't keep up with, and HA's own Reolink
             # integration already provides these controls.
             "reolink_controls": False,
             # Where Home Assistant's web page is, for the dock's Home Assistant button. Optional: the Reolink
             # plugin's Home Assistant address is used when this is empty.
             "ha_url": ""},
    # MCP server for Claude and other AI apps, at /mcp (see mcp.py). timezone: how times without an offset are read,
    # e.g. "America/Chicago"; empty = this machine's.
    "mcp": {"enabled": True, "timezone": ""},
}


@dataclass
class ZoneConfig:
    name: str
    points: list[list[float]]           # normalised 0..1 polygon
    objects: list[str] = field(default_factory=list)  # empty = all camera objects
    loiter_seconds: float = 0           # 0 = loitering detection off


@dataclass
class CameraConfig:
    id: str
    name: str
    record_url: str
    detect_url: str
    record: bool = True
    record_audio: bool = False
    retain_days: float | None = None
    detect_enabled: bool = True
    detect_fps: int = 5
    detect_width: int = 640
    detect_height: int = 360
    objects: list[str] = field(default_factory=lambda: list(DEFAULT_OBJECTS))
    thresholds: dict[str, float] = field(default_factory=dict)
    min_area: float = 0.0005            # fraction of frame
    required_zones: list[str] = field(default_factory=list)
    zones: dict[str, ZoneConfig] = field(default_factory=dict)
    motion_threshold: float = 0.003     # fraction of pixels that must change
    motion_mask: list[list[list[float]]] = field(default_factory=list)
    snapshot_url: str | None = None     # optional hi-res HTTP snapshot for faces/plates
    faces: bool = True
    notify: dict = field(default_factory=dict)  # phone notification rules for this camera (see push.py)
    plates: bool = True
    input_args: list[str] = field(default_factory=list)
    hwaccel_args: list[str] | None = None
    enabled: bool = True
    group: str = "Default"
    live_url: str | None = None          # stream for live view (default: record_url)
    talk: str = "off"                    # off | rtsp (ONVIF/RTSP backchannel) | exec (custom command, e.g. neolink)
    talk_url: str | None = None
    talk_exec: str | None = None
    ptz: dict = field(default_factory=dict)  # {type: reolink|onvif, host, port, username, password, channel}
    reolink: dict = field(default_factory=dict)  # optional {host, port, https, channel, username, password, enabled}
    stream_type: str = "auto"  # Reolink: auto (= RTSP) | flv
    # Dual-lens cameras (TrackMix): the second lens runs as its own camera "<id>_zoom" (recording, detection, events,
    # Home Assistant) but the UI shows it under its parent, stacked below the main view, like the Reolink app.
    parent: str | None = None            # set on the zoom lens: the camera it belongs to
    lens: str = ""                       # "wide" on a dual-lens parent, "tele" on its zoom lens
    lenses: list[str] = field(default_factory=list)  # on the parent: its zoom lens's camera id


class Config:
    def __init__(self, path: str = CONFIG_PATH):
        self.path = path
        self.zones_path = os.path.join(os.path.dirname(os.path.abspath(path)), "zones.yml")
        self._lock = threading.Lock()
        self.load()

    # ------------------------------------------------------------------ loading
    def load(self) -> None:
        with open(self.path) as f:
            raw = yaml.safe_load(f) or {}
        self.raw_unexpanded = copy.deepcopy(raw)
        raw = _expand_env(raw)
        self.raw = raw

        cfg = _merge(DEFAULTS, {k: v for k, v in raw.items() if k != "cameras"})
        self.server = cfg["server"]
        self.auth = cfg["auth"]
        # A cleared number box in Settings is saved as null. For storage numbers that means "use the default", not
        # "nothing": housekeeping multiplies them (retain days, free space), and a null stopped it deleting anything.
        for k, dflt in DEFAULTS["storage"].items():
            if isinstance(dflt, (int, float)) and not isinstance(dflt, bool):
                v = cfg["storage"].get(k)
                try:
                    ok = v is not None and float(v) >= 0
                except (TypeError, ValueError):
                    ok = False
                if not ok:
                    if v is not None:
                        log.warning("storage.%s = %r isn't a number; using %s", k, v, dflt)
                    cfg["storage"][k] = dflt
        self.storage = cfg["storage"]
        self.ffmpeg = cfg["ffmpeg"]
        self.detector = cfg["detector"]
        self.tracking = cfg["tracking"]
        self.faces = cfg["faces"]
        self.packages = cfg["packages"]
        self.plates = cfg["plates"]
        self.mqtt = cfg["mqtt"]
        self.go2rtc = cfg["go2rtc"]
        self.ai = cfg["ai"]
        self.push = cfg["push"]
        self.mcp = cfg["mcp"]

        zone_overrides = {}
        if os.path.exists(self.zones_path):
            with open(self.zones_path) as f:
                zone_overrides = yaml.safe_load(f) or {}

        self.cameras: dict[str, CameraConfig] = {}
        for cam_id, c in (raw.get("cameras") or {}).items():
            cam_id = slugify(str(cam_id))
            detect = c.get("detect", {}) or {}
            zones_raw = dict(c.get("zones", {}) or {})
            if cam_id in zone_overrides:
                zones_raw = zone_overrides[cam_id] or {}
            zones = {}
            for zname, z in zones_raw.items():
                zones[slugify(zname)] = ZoneConfig(
                    name=slugify(zname), points=[[float(x), float(y)] for x, y in z.get("points", [])],
                    objects=list(z.get("objects", []) or []), loiter_seconds=float(z.get("loiter_seconds", 0) or 0))
            objects = c.get("objects", {}) or {}
            if isinstance(objects, list):
                objects = {"track": objects}
            record = c.get("record", {}) or {}
            if isinstance(record, bool):
                record = {"enabled": record}
            self.cameras[cam_id] = CameraConfig(
                id=cam_id,
                name=c.get("name", cam_id.replace("_", " ").title()),
                record_url=c.get("record_url") or c.get("url"),
                detect_url=c.get("detect_url") or c.get("record_url") or c.get("url"),
                record=record.get("enabled", True),
                record_audio=record.get("audio", False),
                retain_days=record.get("retain_days"),
                detect_enabled=detect.get("enabled", True),
                detect_fps=int(detect.get("fps", 5)),
                detect_width=int(detect.get("width", 640)),
                detect_height=int(detect.get("height", 360)),
                objects=list(objects.get("track", DEFAULT_OBJECTS)),
                thresholds=dict(objects.get("thresholds", {}) or {}),
                min_area=float(objects.get("min_area", 0.0005)),
                required_zones=[slugify(z) for z in c.get("required_zones", []) or []],
                zones=zones,
                motion_threshold=float((c.get("motion", {}) or {}).get("threshold", 0.003)),
                motion_mask=(c.get("motion", {}) or {}).get("mask", []) or [],
                snapshot_url=c.get("snapshot_url"),
                faces=c.get("faces", True),
                notify=dict(c.get("notify") or {}),
                plates=c.get("plates", True),
                input_args=list(c.get("input_args", []) or []),
                hwaccel_args=c.get("hwaccel_args"),
                enabled=c.get("enabled", True),
                group=str(c.get("group") or "Default"),
                live_url=c.get("live_url"),
                talk=str(c.get("talk") or "off"),
                talk_url=c.get("talk_url"),
                talk_exec=c.get("talk_exec"),
                reolink=dict(c.get("reolink") or {}),
                stream_type=str(c.get("stream_type") or "auto"),
                ptz=dict(c.get("ptz") or {}),
            )
            l2 = c.get("lens2") or {}
            if isinstance(l2, dict) and (l2.get("record_url") or l2.get("detect_url")):
                self._add_lens(cam_id, l2, zone_overrides)

    def _add_lens(self, cam_id: str, l2: dict, zone_overrides: dict) -> None:
        """The zoom lens of a dual-lens camera, as a linked camera that copies the parent's settings."""
        import dataclasses
        p = self.cameras[cam_id]
        zid = f"{cam_id}_zoom"
        det = l2.get("detect") or {}
        zones_raw = zone_overrides.get(zid) or {}
        zones = {slugify(n): ZoneConfig(name=slugify(n), points=[[float(x), float(y)] for x, y in z.get("points", [])],
                                        objects=list(z.get("objects", []) or []), loiter_seconds=float(z.get("loiter_seconds", 0) or 0))
                 for n, z in zones_raw.items()}
        self.cameras[zid] = dataclasses.replace(
            p, id=zid, name=str(l2.get("name") or f"{p.name} Zoom"),
            record_url=l2.get("record_url") or l2.get("detect_url"),
            detect_url=l2.get("detect_url") or l2.get("record_url"),
            detect_enabled=bool(l2.get("detect", {}).get("enabled", p.detect_enabled)) if isinstance(l2.get("detect"), dict) else p.detect_enabled,
            detect_width=int(det.get("width", 640)), detect_height=int(det.get("height", 360)),
            zones=zones, required_zones=[], motion_mask=[], live_url=None, snapshot_url=None,
            talk="off", talk_url=None, talk_exec=None,
            # Its streams are named by RTSP path (Preview_01_autotrack); "FLV" mode builds addresses from the channel
            # alone and would show the wide lens instead.
            stream_type="auto",
            objects=list(p.objects), thresholds=dict(p.thresholds), notify=dict(p.notify), ptz=dict(p.ptz),
            reolink=dict(p.reolink), input_args=list(p.input_args), parent=cam_id, lens="tele", lenses=[])
        p.lens, p.lenses = "wide", [zid]

    # ------------------------------------------------------------------ editing from the UI
    def effective_section(self, section: str) -> dict:
        return _merge(DEFAULTS.get(section, {}), (self.raw_unexpanded or {}).get(section) or {})

    def save_raw(self, raw: dict) -> None:
        """Write config.yml (keeping a .bak of the previous version) and reload."""
        with self._lock:
            if os.path.exists(self.path):
                shutil.copy2(self.path, self.path + ".bak")
            tmp = self.path + ".tmp"
            with open(tmp, "w") as f:
                f.write("# Sentinel NVR configuration. Edited from the web UI; previous version in config.yml.bak\n")
                yaml.safe_dump(raw, f, sort_keys=False, allow_unicode=True)
            os.replace(tmp, self.path)
        self.load()

    # ------------------------------------------------------------------ zones
    def save_zones(self, cam_id: str, zones: dict[str, ZoneConfig]) -> None:
        with self._lock:
            data = {}
            if os.path.exists(self.zones_path):
                with open(self.zones_path) as f:
                    data = yaml.safe_load(f) or {}
            data[cam_id] = {
                z.name: {"points": [[round(x, 4), round(y, 4)] for x, y in z.points],
                         "objects": z.objects, "loiter_seconds": z.loiter_seconds}
                for z in zones.values()
            }
            tmp = self.zones_path + ".tmp"
            with open(tmp, "w") as f:
                f.write("# Managed by the Sentinel web UI. Overrides zones in config.yml per camera.\n")
                yaml.safe_dump(data, f, sort_keys=False)
            os.replace(tmp, self.zones_path)
            self.cameras[cam_id].zones = zones
