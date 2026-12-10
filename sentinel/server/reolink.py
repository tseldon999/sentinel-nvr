"""Reolink camera features over the camera's (or NVR's) HTTP API: siren, floodlight, IR, status LED, day/night,
HDR, auto-tracking, the camera's own push/recording/email/FTP switches, privacy mask, speaker volume,
PTZ presets / patrols / guard position, calibration and reboot.

Command names and payloads follow reolink_aio (the library behind Home Assistant's Reolink integration).
Every feature is discovered per camera: a control is only offered when the camera answers its Get command
(or its ability flag says it has it), so a camera without a floodlight never shows a floodlight switch.
"""
from __future__ import annotations

import copy
import logging
import re
import threading
import time
from urllib.parse import urlsplit

import httpx

from .config import _expand_env
from .ptz import creds_from_url

log = logging.getLogger("sentinel.reolink")

FLOOD_MODES = {0: "Off", 1: "Night, on motion", 2: "Always on at night", 3: "Schedule", 4: "Adaptive (auto)", 5: "Adaptive"}
LED_STATES = {"On": "On", "Off": "Off", "KeepOn": "Always on", "KeepOff": "Always off", "Always": "Always"}


class ReolinkError(RuntimeError):
    pass


class Session:
    """One logged-in, kept-alive HTTP session per device (an NVR's channels share one)."""
    _all: dict[tuple, "Session"] = {}
    _all_lock = threading.Lock()

    @classmethod
    def get(cls, host: str, port: int, https: bool, user: str, pw: str) -> "Session":
        key = (host, port, https, user)
        with cls._all_lock:
            s = cls._all.get(key)
            if not s or s.pw != pw:
                s = cls._all[key] = Session(host, port, https, user, pw)
            return s

    def __init__(self, host, port, https, user, pw):
        self.base = f"{'https' if https else 'http'}://{host}:{port}/cgi-bin/api.cgi"
        self.user, self.pw = user, pw
        self.token, self.exp = None, 0.0
        self.lock = threading.Lock()
        self.http = httpx.Client(timeout=8, verify=False, limits=httpx.Limits(max_connections=4))

    def _token(self) -> str:
        with self.lock:
            if not self.token or time.time() > self.exp:
                r = self.http.post(f"{self.base}?cmd=Login", json=[{"cmd": "Login", "param": {
                    "User": {"Version": "0", "userName": self.user, "password": self.pw}}}])
                d = r.json()[0]
                if d.get("code") != 0:
                    raise ReolinkError(f"Login failed: {(d.get('error') or {}).get('detail', d)}")
                t = d["value"]["Token"]
                self.token, self.exp = t["name"], time.time() + int(t.get("leaseTime", 3600)) - 60
            return self.token

    def batch(self, cmds: list[dict], retry: bool = True) -> list[dict]:
        """Send several commands in one request. Returns one result per command: {"code", "value"|"error"}."""
        if not cmds:
            return []
        body = [{"action": 0, **c} for c in cmds]
        r = self.http.post(f"{self.base}?cmd={cmds[0]['cmd']}&token={self._token()}", json=body)
        try:
            out = r.json()
        except ValueError:
            raise ReolinkError(f"Camera answered HTTP {r.status_code}")
        if isinstance(out, dict):
            out = [out]
        if retry and any(str((o.get("error") or {}).get("detail", "")).lower().find("login") >= 0 or
                         (o.get("error") or {}).get("rspCode") == -6 for o in out):
            with self.lock:
                self.token = None
            return self.batch(cmds, False)
        return out

    def one(self, cmd: str, param: dict | None = None) -> dict:
        res = self.batch([{"cmd": cmd, "param": param or {}}])[0]
        if res.get("code") != 0:
            err = res.get("error") or {}
            raise ReolinkError(f"{cmd}: {err.get('detail') or err or 'failed'}")
        return res.get("value") or {}


def _ver(d: dict | None, key: str) -> int:
    v = (d or {}).get(key)
    return int((v or {}).get("ver", 0) or 0) if isinstance(v, dict) else 0


def target_for(cam_cfg) -> dict | None:
    """Where to send Reolink API calls for a camera: an explicit `reolink:` block, the Reolink PTZ settings,
    or the camera's own address taken from its stream URL (channel from Preview_NN in the path)."""
    rc = dict(getattr(cam_cfg, "reolink", None) or {})
    if rc.get("enabled") is False:
        return None
    rc = {k: v for k, v in rc.items() if k != "enabled" and v not in (None, "")}
    p = cam_cfg.ptz or {}
    host, user, pw = creds_from_url(cam_cfg.record_url)
    path = urlsplit(_expand_env(cam_cfg.record_url or "")).path
    m = re.search(r"Preview_(\d+)_", path)
    ch_from_url = int(m.group(1)) - 1 if m else 0
    if p.get("type") == "reolink":
        base = {"host": p.get("host") or host, "port": p.get("port") or 80, "https": p.get("https", False),
                "channel": p.get("channel", ch_from_url)}
    else:
        if not rc and not (m or "bcs" in path):  # not a Reolink-style stream and nothing configured
            return None
        base = {"host": host, "port": 80, "https": False, "channel": ch_from_url}
    base.update(rc)
    base["username"] = _expand_env(rc.get("username") or p.get("username") or user or "")
    base["password"] = _expand_env(rc.get("password") or p.get("password") or pw or "")
    base["port"], base["channel"] = int(base["port"]), int(base["channel"])
    return base if base.get("host") else None


class ReolinkCamera:
    """Feature discovery + state + setters for one camera (or one NVR channel)."""

    def __init__(self, t: dict):
        self.t = t
        self.ch = t["channel"]
        self.s = Session.get(t["host"], t["port"], t.get("https", False), t["username"], t["password"])
        self.raw: dict = {}
        self.ability: dict = {}
        self.chn: dict = {}
        self.probed = 0.0

    # ------------------------------------------------------------------ reading
    GETS = ["GetWhiteLed", "GetIrLights", "GetPowerLed", "GetIsp", "GetAiCfg", "GetAudioCfg", "GetMask",
            "GetPushV20", "GetRecV20", "GetEmailV20", "GetFtpV20", "GetAudioAlarmV20",
            "GetPush", "GetRec", "GetEmail", "GetFtp", "GetAudioAlarm",
            "GetPtzPreset", "GetPtzPatrol", "GetPtzGuard"]

    def refresh(self) -> dict:
        if not self.ability:
            ab = self.s.one("GetAbility", {"User": {"userName": self.t["username"]}}).get("Ability", {})
            chs = ab.get("abilityChn") or [{}]
            self.ability, self.chn = ab, (chs[self.ch] if self.ch < len(chs) else {})
        res = self.s.batch([{"cmd": c, "param": {"channel": self.ch}} for c in self.GETS])
        self.raw = {c: (r.get("value") or {}) for c, r in zip(self.GETS, res) if r.get("code") == 0}
        self.probed = time.time()
        return self.state()

    def _sched(self, name: str) -> tuple[str, dict] | None:
        """(command, settings) for Push/Rec/Email/Ftp/AudioAlarm, preferring the V20 API."""
        key = "Audio" if name == "AudioAlarm" else name
        for cmd, v20 in ((f"Get{name}V20", True), (f"Get{name}", False)):
            v = self.raw.get(cmd)
            if v and isinstance(v.get(key), dict):
                return ("V20" if v20 else "V1"), v[key]
        return None

    def state(self) -> dict:
        r, chn = self.raw, self.chn
        f: dict = {}
        wl = (r.get("GetWhiteLed") or {}).get("WhiteLed")
        if wl and (_ver(chn, "floodLight") or _ver(chn, "supportFLswitch") or "state" in wl):
            f["floodlight"] = {"on": bool(wl.get("state")), "brightness": wl.get("bright"), "mode": wl.get("mode"),
                               "modes": FLOOD_MODES}
        ir = (r.get("GetIrLights") or {}).get("IrLights")
        if ir:
            f["ir"] = {"value": ir.get("state", "Auto"), "options": ["Auto", "On", "Off"] if _ver(chn, "supportIrOn") else ["Auto", "Off"]}
        pl = (r.get("GetPowerLed") or {}).get("PowerLed")
        if pl:
            key = "eDoorbellLightState" if "eDoorbellLightState" in pl and "state" not in pl else "state"
            val = pl.get(key)
            opts = ["On", "Off"] if val in ("On", "Off") else list(LED_STATES)
            f["status_led"] = {"value": val, "options": opts, "key": key}
        isp = (r.get("GetIsp") or {}).get("Isp")
        if isp:
            if "dayNight" in isp:
                f["daynight"] = {"value": isp["dayNight"], "options": ["Auto", "Color", "Black&White"]}
            if "hdr" in isp:
                f["hdr"] = {"value": isp["hdr"], "options": {0: "Off", 1: "Auto", 2: "On"}}
        ai = r.get("GetAiCfg") or {}
        if ai and ("bSmartTrack" in ai or "aiTrack" in ai):
            f["auto_track"] = {"on": (ai.get("bSmartTrack") if "bSmartTrack" in ai else ai.get("aiTrack")) == 1}
        au = (r.get("GetAudioCfg") or {}).get("AudioCfg")
        if au and "volume" in au:
            f["volume"] = {"value": au.get("volume")}
            if "talkAndReplyVolume" in au:
                f["talk_volume"] = {"value": au.get("talkAndReplyVolume")}
        mask = (r.get("GetMask") or {}).get("Mask")
        if mask and "enable" in mask:
            f["privacy_mask"] = {"on": bool(mask["enable"])}
        if _ver(chn, "alarmAudio") or _ver(chn, "supportAudioAlarm") or "GetAudioAlarmV20" in r or "GetAudioAlarm" in r:
            f["siren"] = {}
            sa = self._sched("AudioAlarm")
            if sa:
                on = sa[1].get("enable", sa[1].get("schedule", {}).get("enable"))
                f["siren_on_alarm"] = {"on": bool(on)}
        for name, key in (("Push", "push"), ("Rec", "recording"), ("Email", "email"), ("Ftp", "ftp")):
            sc = self._sched(name)
            if sc:
                v1 = sc[1]
                on = v1.get("scheduleEnable", v1.get("enable") if sc[0] == "V20" else (v1.get("schedule") or {}).get("enable"))
                if on is not None:
                    f[key] = {"on": bool(on)}
        ptz = {}
        pp = (r.get("GetPtzPreset") or {}).get("PtzPreset")
        if pp is not None or _ver(chn, "ptzPreset"):
            ptz["presets"] = [{"id": p["id"], "name": p.get("name") or f"Preset {p['id']}"} for p in (pp or []) if p.get("enable")]
        pa = (r.get("GetPtzPatrol") or {}).get("PtzPatrol")
        if pa is not None or _ver(chn, "ptzPatrol"):
            ptz["patrols"] = [{"id": p["id"], "name": p.get("name") or f"Patrol {p['id'] + 1}", "running": bool(p.get("running")),
                               "presets": [{"id": x["id"], "dwell": x.get("dwellTime", 10), "speed": x.get("speed", 32)}
                                           for x in p.get("preset", []) if x.get("id") is not None and x.get("id") >= 0]}
                              for p in (pa or []) if p.get("enable") or p.get("preset")]
        g = (r.get("GetPtzGuard") or {}).get("PtzGuard")
        if g:
            ptz["guard"] = {"enabled": bool(g.get("benable")), "set": bool(g.get("bexistPos")), "timeout": g.get("timeout", 60)}
        if _ver(chn, "supportPtzCalibration") or _ver(chn, "supportPtzCheck"):
            ptz["calibrate"] = True
        if ptz:
            f["ptz"] = ptz
        f["reboot"] = {}
        return {"features": f, "channel": self.ch, "host": self.t["host"], "updated": self.probed}

    # ------------------------------------------------------------------ writing
    def _set(self, cmd: str, param: dict):
        self.s.one(cmd, param)

    def _sched_set(self, name: str, on: bool):
        key = "Audio" if name == "AudioAlarm" else name
        sc = self._sched(name)
        v = 1 if on else 0
        if sc and sc[0] == "V20":
            if name == "AudioAlarm":
                return self._set("SetAudioAlarmV20", {"Audio": {"enable": v, "schedule": {"channel": self.ch}}})
            if name == "Rec":
                params = copy.deepcopy(sc[1]); params["scheduleEnable"] = v
                self._set("SetRecV20", {"Rec": params})
                self.raw["GetRecV20"] = {"Rec": params}
                return
            return self._set(f"Set{name}V20", {key: {"scheduleEnable": v, "schedule": {"channel": self.ch}}})
        if name == "Rec" and sc:
            params = copy.deepcopy(sc[1]); params.setdefault("schedule", {})["enable"] = v
            return self._set("SetRec", {"Rec": params})
        return self._set(f"Set{name}", {key: {"schedule": {"enable": v, "channel": self.ch}}})

    def set(self, feature: str, value) -> None:  # noqa: C901 - one branch per feature
        ch = self.ch
        if feature == "floodlight":
            v = value if isinstance(value, dict) else {"on": bool(value)}
            p = {"channel": ch}
            if "on" in v:
                p["state"] = 1 if v["on"] else 0
            if v.get("brightness") is not None:
                p["bright"] = max(0, min(100, int(v["brightness"])))
            if v.get("mode") is not None:
                p["mode"] = int(v["mode"])
            self._set("SetWhiteLed", {"WhiteLed": p})
        elif feature == "ir":
            self._set("SetIrLights", {"IrLights": {"channel": ch, "state": str(value)}})
        elif feature == "status_led":
            key = (self.state()["features"].get("status_led") or {}).get("key", "state")
            self._set("SetPowerLed", {"PowerLed": {"channel": ch, key: str(value)}})
        elif feature in ("daynight", "hdr"):
            isp = copy.deepcopy((self.raw.get("GetIsp") or {}).get("Isp") or {"channel": ch})
            isp["dayNight" if feature == "daynight" else "hdr"] = value if feature == "daynight" else int(value)
            self._set("SetIsp", {"Isp": isp})
            self.raw.setdefault("GetIsp", {})["Isp"] = isp  # so a following change doesn't undo this one
        elif feature == "auto_track":
            ai = self.raw.get("GetAiCfg") or {}
            key = "bSmartTrack" if "bSmartTrack" in ai else "aiTrack"
            self._set("SetAiCfg", {"channel": ch, key: 1 if value else 0})
        elif feature in ("volume", "talk_volume"):
            key = "volume" if feature == "volume" else "talkAndReplyVolume"
            self._set("SetAudioCfg", {"AudioCfg": {"channel": ch, key: max(0, min(100, int(value)))}})
        elif feature == "privacy_mask":
            self._set("SetMask", {"Mask": {"channel": ch, "enable": 1 if value else 0}})
        elif feature == "siren":
            # {"action": "play", "seconds": 5} | {"action": "on"} | {"action": "off"}
            v = value if isinstance(value, dict) else {"action": "play"}
            if v.get("action") == "off":
                p = {"channel": ch, "alarm_mode": "manul", "manual_switch": 0}
            elif v.get("action") == "on":
                p = {"channel": ch, "alarm_mode": "manul", "manual_switch": 1}
            else:
                p = {"channel": ch, "alarm_mode": "times", "times": max(1, min(10, int(v.get("times") or 1)))}
            self._set("AudioAlarmPlay", p)
        elif feature == "siren_on_alarm":
            self._sched_set("AudioAlarm", bool(value))
        elif feature in ("push", "recording", "email", "ftp"):
            self._sched_set({"push": "Push", "recording": "Rec", "email": "Email", "ftp": "Ftp"}[feature], bool(value))
        elif feature == "reboot":
            self._set("Reboot", {})
        else:
            raise ReolinkError(f"Unknown feature {feature}")

    # ------------------------------------------------------------------ PTZ extras
    def preset_save(self, pid: int | None, name: str) -> int:
        used = {p["id"] for p in self.state()["features"].get("ptz", {}).get("presets", [])}
        if pid is None:
            pid = next(i for i in range(1, 65) if i not in used)
        self._set("SetPtzPreset", {"PtzPreset": {"channel": self.ch, "enable": 1, "id": int(pid), "name": (name or f"Preset {pid}")[:31]}})
        return pid

    def preset_rename(self, pid: int, name: str):
        self._set("SetPtzPreset", {"PtzPreset": {"channel": self.ch, "enable": 1, "id": int(pid), "name": name[:31]}})
        # Note: on most Reolinks, SetPtzPreset with an existing id also re-saves the current position.

    def preset_delete(self, pid: int):
        self._set("SetPtzPreset", {"PtzPreset": {"channel": self.ch, "enable": 0, "id": int(pid), "name": ""}})

    def preset_goto(self, pid: int, speed: int = 32):
        self._set("PtzCtrl", {"channel": self.ch, "op": "ToPos", "id": int(pid), "speed": int(speed)})

    def patrol(self, pid: int, run: bool):
        self._set("PtzCtrl", {"channel": self.ch, "op": "StartPatrol" if run else "StopPatrol", "id": int(pid)})

    def patrol_save(self, pid: int, name: str, presets: list[dict]):
        pts = [{"id": int(p["id"]), "dwellTime": max(1, min(60, int(p.get("dwell", 10)))), "speed": max(1, min(64, int(p.get("speed", 32))))}
               for p in presets][:16]
        self._set("SetPtzPatrol", {"PtzPatrol": {"channel": self.ch, "enable": 1 if pts else 0, "id": int(pid),
                                                  "running": 0, "name": (name or f"Patrol {pid + 1}")[:31], "preset": pts}})

    def guard(self, action: str, timeout: int | None = None):
        p: dict = {"channel": self.ch}
        if action == "set":
            p.update(cmdStr="setPos", bSaveCurrentPos=1, benable=1)
        elif action == "goto":
            p.update(cmdStr="toPos")
        elif action in ("enable", "disable"):
            p.update(cmdStr="setPos", benable=1 if action == "enable" else 0)
        if timeout is not None:
            p["timeout"] = int(timeout)
        self._set("SetPtzGuard", {"PtzGuard": p})

    def calibrate(self):
        self._set("PtzCheck", {"channel": self.ch})


class Registry:
    """Per-camera ReolinkCamera objects, created lazily; state cached for a few seconds."""

    def __init__(self):
        self.cams: dict[str, ReolinkCamera] = {}
        self.sig: dict[str, tuple] = {}
        self.lock = threading.Lock()

    def get(self, cam_id: str, cam_cfg) -> ReolinkCamera | None:
        t = target_for(cam_cfg)
        if not t:
            return None
        sig = tuple(sorted(t.items()))
        with self.lock:
            if self.sig.get(cam_id) != sig:
                self.cams[cam_id] = ReolinkCamera(t)
                self.sig[cam_id] = sig
            return self.cams[cam_id]

    def state(self, cam_id: str, cam_cfg, max_age: float = 4) -> dict | None:
        rc = self.get(cam_id, cam_cfg)
        if not rc:
            return None
        if time.time() - rc.probed > max_age:
            rc.refresh()
        return rc.state()
