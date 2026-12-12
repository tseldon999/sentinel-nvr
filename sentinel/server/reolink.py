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
from urllib.parse import unquote, urlsplit

import httpx

from .config import _expand_env
from .ptz import HttpBroken as _PtzHttpBroken, creds_from_url

log = logging.getLogger("sentinel.reolink")

CHIME_TONES = {0: "Citybird", 1: "Original tune", 2: "Piano key", 3: "Loop", 4: "Attraction", 5: "Hop hop",
               6: "Good day", 7: "Operetta", 8: "Moonlight", 9: "Way back home"}
FLOOD_MODES = {0: "Off", 1: "Night, on motion", 2: "Always on at night", 3: "Schedule", 4: "Adaptive (auto)", 5: "Adaptive"}
LED_STATES = {"On": "On", "Off": "Off", "KeepOn": "Always on", "KeepOff": "Always off", "Always": "Always"}


class ReolinkError(RuntimeError):
    pass


class HttpBroken(ReolinkError, _PtzHttpBroken):
    """The device's web server answers, but its API behind it doesn't (HTTP 5xx, or not JSON). Seen on Reolink NVRs
    whose internal API service has died: the web page loads, logins fail with 'network error', the API returns 502.
    Treated like a closed HTTP port: use Reolink's own protocol (port 9000) instead."""


def _json(r):
    if r.status_code >= 500:
        raise HttpBroken(f"Camera answered HTTP {r.status_code}")
    try:
        return r.json()
    except ValueError:
        raise HttpBroken(f"Camera answered HTTP {r.status_code} without its API") from None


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
                if s:
                    s.logout()  # password changed: give the old session back first
                s = cls._all[key] = Session(host, port, https, user, pw)
            return s

    def __init__(self, host, port, https, user, pw):
        self.host, self.port, self.https = host, port, https
        self.base = f"{'https' if https else 'http'}://{host}:{port}/cgi-bin/api.cgi"
        self.user, self.pw = user, pw
        self.token, self.exp = None, 0.0
        self.lock = threading.Lock()
        self.http = httpx.Client(timeout=8, verify=False, limits=httpx.Limits(max_connections=4))

    def _post(self, url_tail: str, body):
        try:
            return self.http.post(f"{self.base}{url_tail}", json=body)
        except httpx.ConnectError:
            # Newer Reolink firmware turns HTTP off and leaves only HTTPS on 443: switch over once.
            if self.https or self.port != 80:
                raise
            self.https, self.port = True, 443
            self.base = f"https://{self.host}:443/cgi-bin/api.cgi"
            log.info("Reolink %s: HTTP refused, using HTTPS", self.host)
            return self.http.post(f"{self.base}{url_tail}", json=body)

    BAD_LOGIN_WAIT = 600  # a rejected login isn't retried for this long: Reolink locks the account after a few

    def _token(self) -> str:
        with self.lock:
            if not self.token or time.time() > self.exp:
                if time.time() < getattr(self, "bad_until", 0):
                    raise ReolinkError(f"Login failed: {self.bad_detail} (not retrying for {int(self.bad_until - time.time())} s "
                                       "so the device doesn't lock the account; change the password in settings to retry now)")
                r = self._post("?cmd=Login", [{"cmd": "Login", "param": {
                    "User": {"Version": "0", "userName": self.user, "password": self.pw}}}])
                d = _json(r)[0]
                if d.get("code") != 0:
                    detail = str((d.get("error") or {}).get("detail", d))
                    if re.search(r"password|user|login|locked", detail, re.I):
                        self.bad_until, self.bad_detail = time.time() + self.BAD_LOGIN_WAIT, detail
                        log.warning("Reolink %s: login rejected for user \"%s\" (%s). Not retrying for %d min",
                                    self.host, self.user, detail, self.BAD_LOGIN_WAIT // 60)
                    raise ReolinkError(f"Login failed: {detail}")
                t = d["value"]["Token"]
                self.token, self.exp = t["name"], time.time() + int(t.get("leaseTime", 3600)) - 60
            return self.token

    def batch(self, cmds: list[dict], retry: bool = True) -> list[dict]:
        """Send several commands in one request. Returns one result per command: {"code", "value"|"error"}."""
        if not cmds:
            return []
        body = [{"action": 0, **c} for c in cmds]
        r = self._post(f"?cmd={cmds[0]['cmd']}&token={self._token()}", body)
        out = _json(r)
        if isinstance(out, dict):
            out = [out]
        if retry and any(str((o.get("error") or {}).get("detail", "")).lower().find("login") >= 0 or
                         (o.get("error") or {}).get("rspCode") == -6 for o in out):
            with self.lock:
                self.token = None
            return self.batch(cmds, False)
        return out

    def logout(self):
        """Give the session back to the device (NVRs only allow a handful at once)."""
        with self.lock:
            tok, self.token = self.token, None
        if tok:
            try:
                self.http.post(f"{self.base}?cmd=Logout&token={tok}", json=[{"cmd": "Logout", "action": 0, "param": {}}], timeout=2)
            except Exception:  # noqa: BLE001
                pass

    @classmethod
    def logout_all(cls):
        for s in list(cls._all.values()):
            s.logout()

    def snap(self, channel: int, timeout: float = 4) -> bytes:
        """A full-resolution JPEG from the camera / NVR channel, over the logged-in session (HTTP or HTTPS)."""
        import secrets
        def get():
            return self.http.get(self.base, params={"cmd": "Snap", "channel": channel, "rs": secrets.token_hex(4),
                                                    "token": self._token()}, timeout=timeout)
        r = get()
        if r.headers.get("content-type", "").startswith("image"):
            return r.content
        try:
            err = (r.json()[0].get("error") or {})
        except (ValueError, IndexError, AttributeError, KeyError):
            raise ReolinkError(f"Snap: camera answered HTTP {r.status_code}")
        if err.get("rspCode") == -6 or "login" in str(err.get("detail", "")).lower():
            with self.lock:
                self.token = None
            r = get()
            if r.headers.get("content-type", "").startswith("image"):
                return r.content
        raise ReolinkError(f"Snap: {err.get('detail') or err or 'failed'}")

    def one(self, cmd: str, param: dict | None = None) -> dict:
        res = self.batch([{"cmd": cmd, "param": param or {}}])[0]
        if res.get("code") != 0:
            err = res.get("error") or {}
            raise ReolinkError(f"{cmd}: {err.get('detail') or err or 'failed'}")
        return res.get("value") or {}


def _ver(d: dict | None, key: str) -> int:
    v = (d or {}).get(key)
    return int((v or {}).get("ver", 0) or 0) if isinstance(v, dict) else 0


def snapshot(cam_cfg) -> bytes | None:
    """Full-resolution JPEG for a Reolink camera / NVR channel, or None if it isn't a Reolink device."""
    t = target_for(cam_cfg)
    if not t or not t.get("username"):
        return None
    s = Session.get(t["host"], int(t["port"]), bool(t.get("https")), t["username"], t["password"] or "")
    return s.snap(int(t.get("channel") or 0))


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
        self.answers: dict = {}
        self.bc_mode = False  # True when the HTTP API is off and we're using Reolink's own protocol
        self.bc_features: dict = {}
        self.http_error = ""

    # ------------------------------------------------------------------ reading
    GETS = ["GetWhiteLed", "GetIrLights", "GetPowerLed", "GetIsp", "GetAiCfg", "GetAudioCfg", "GetMask",
            "GetPushV20", "GetRecV20", "GetEmailV20", "GetFtpV20", "GetAudioAlarmV20",
            "GetPush", "GetRec", "GetEmail", "GetFtp", "GetAudioAlarm",
            "GetPtzPreset", "GetPtzPatrol", "GetPtzGuard",
            "GetAutoFocus", "GetZoomFocus", "GetAudioFileList", "GetAutoReply", "GetDingDongList"]
    ACTION = {"GetZoomFocus": 1}  # action 1 also returns the value ranges

    def refresh(self) -> dict:
        try:
            out = self._refresh_http()
            self.bc_mode = False
            self.t.pop("_bc_only", None)
            return out
        except (httpx.ConnectError, httpx.ConnectTimeout, HttpBroken) as e:
            # HTTP API off or blocked (newer Reolink firmware ships with it off), or its API service has died (HTTP
            # 502). Use Reolink's own protocol on port 9000 instead, like the Reolink app and camera.ui. Fewer
            # controls, but lights, siren and presets work.
            from . import baichuan
            self.http_error = (f"{self.t['host']}:{self.s.port} isn't working ({e})" if isinstance(e, HttpBroken)
                               else f"{self.t['host']}:{self.s.port} refused ({e.__class__.__name__})")
            if isinstance(e, HttpBroken):
                log.warning("Reolink %s: web API broken (%s); using Reolink's protocol instead", self.t["host"], e)
            if not baichuan.AVAILABLE:
                raise RuntimeError(f"The camera's HTTP API at {self.http_error}. Turn on HTTP or HTTPS in the Reolink app "
                                   "(Settings → Network → Advanced → Server settings) or update Sentinel for Reolink-protocol support.") from e
            self.t["_bc_only"] = True
            try:
                self.bc_features = baichuan.state(self.t)
            except Exception as be:  # noqa: BLE001
                raise RuntimeError(f"The camera's HTTP API at {self.http_error}, and Reolink's protocol on port "
                                   f"{self.t.get('bc_port') or 9000} didn't work either: {be}. Turn on HTTP in the Reolink app "
                                   "(Settings → Network → Advanced → Server settings) or check the address.") from be
            self.bc_mode = True
            self.probed = time.time()
            return self.state()

    def _refresh_http(self) -> dict:
        if not self.ability:
            ab = self.s.one("GetAbility", {"User": {"userName": self.t["username"]}}).get("Ability", {})
            chs = ab.get("abilityChn") or [{}]
            self.ability, self.chn = ab, (chs[self.ch] if self.ch < len(chs) else {})
        res = self._gets(self.GETS)
        self.answers = {c: r for c, r in zip(self.GETS, res)}
        self.raw = {c: (r.get("value") or {}) for c, r in zip(self.GETS, res) if r.get("code") == 0}
        for c, r in zip(self.GETS, res):
            if c == "GetZoomFocus" and r.get("code") == 0 and r.get("range"):
                self.raw["GetZoomFocusRange"] = r["range"]
        # Each paired chime's own settings (volume, LED)
        chimes = ((self.raw.get("GetDingDongList") or {}).get("DingDongList") or {}).get("pairedlist") or []
        if chimes:
            opt = self.s.batch([{"cmd": "DingDongOpt", "param": {"DingDong": {"channel": self.ch, "id": c["deviceId"], "option": 2}}} for c in chimes])
            self.raw["chimes"] = {c["deviceId"]: (o.get("value") or {}).get("DingDong", {}) for c, o in zip(chimes, opt) if o.get("code") == 0}
        self.probed = time.time()
        return self.state()

    def _gets(self, cmds: list[str]) -> list[dict]:
        """Read commands in one request; if the device's web service chokes on that (seen: an NVR answering HTTP 502
        to a 25-command batch while single commands work), read them in small groups, then one at a time,
        remembering any single command it can't answer so it isn't asked again."""
        skip = getattr(self, "_skip_cmds", set())
        want = [c for c in cmds if c not in skip]
        mk = lambda c: {"cmd": c, "action": self.ACTION.get(c, 0), "param": {"channel": self.ch}}  # noqa: E731
        got: dict[str, dict] = {}
        chunk = getattr(self, "_chunk", len(want) or 1)
        try:
            for i in range(0, len(want), chunk):
                part = want[i:i + chunk]
                for c, r in zip(part, self.s.batch([mk(c) for c in part])):
                    got[c] = r
        except HttpBroken:
            if chunk == 1:
                raise
            self._chunk = 5 if chunk > 5 else 1
            log.info("Reolink %s ch%s: web API fails on %d commands at once; reading %d at a time",
                     self.t["host"], self.ch, chunk, self._chunk)
            for c in want:
                if c in got:
                    continue
                try:
                    got[c] = self.s.batch([mk(c)])[0]
                except HttpBroken:
                    skip.add(c)
                    got[c] = {"cmd": c, "code": 1, "error": {"detail": "the device's web API fails on this command"}}
            self._skip_cmds = skip
            if len(skip) == len(want):
                raise HttpBroken("Camera answered HTTP 502 to every command")
        return [got.get(c, {"cmd": c, "code": 1, "error": {"detail": "skipped: the device's web API fails on it"}}) for c in cmds]

    def debug(self) -> dict:
        """What the camera answered to each command, for the Details view."""
        self.refresh()
        out = {}
        for c, r in self.answers.items():
            if r.get("code") == 0:
                out[c] = "ok"
            else:
                e = r.get("error") or {}
                out[c] = f"{e.get('detail') or 'error'} ({e.get('rspCode', r.get('code'))})"
        out["_ability"] = {k: v for k, v in self.chn.items() if isinstance(v, dict) and v.get("ver")}
        return out

    def _sched(self, name: str) -> tuple[str, dict] | None:
        """(command, settings) for Push/Rec/Email/Ftp/AudioAlarm, preferring the V20 API."""
        key = "Audio" if name == "AudioAlarm" else name
        for cmd, v20 in ((f"Get{name}V20", True), (f"Get{name}", False)):
            v = self.raw.get(cmd)
            if v and isinstance(v.get(key), dict):
                return ("V20" if v20 else "V1"), v[key]
        return None

    def state(self) -> dict:
        if getattr(self, "bc_mode", False):
            f = dict(self.bc_features or {})
            return {"features": f, "channel": self.ch, "host": self.t["host"], "updated": self.probed, "via": "baichuan",
                    "note": f"HTTP API off ({self.http_error}); using Reolink's protocol, so only some controls are available."}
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
            if "state" in pl:
                val = pl.get("state")
                f["status_led"] = {"value": val, "options": ["On", "Off"] if val in ("On", "Off") else list(LED_STATES), "key": "state"}
            if "eDoorbellLightState" in pl:
                # The doorbell button's ring light
                f["doorbell_light"] = {"value": pl["eDoorbellLightState"], "key": "eDoorbellLightState",
                                       "options": ["KeepOff", "Off", "On", "KeepOn"],
                                       "labels": {"KeepOff": "Off", "Off": "Auto", "On": "On at night", "KeepOn": "Always on", "Always": "Always on"}}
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
        if au and "talkAndReplyVolume" in au:
            f["talk_volume"] = {"value": au.get("talkAndReplyVolume")}
        if au and "visitorVolume" in au:
            f["ring_volume"] = {"value": au.get("visitorVolume")}
        if au and "visitorLoudspeaker" in au:
            f["button_sound"] = {"on": bool(au.get("visitorLoudspeaker"))}
        af = (r.get("GetAutoFocus") or {}).get("AutoFocus")
        if af is not None and "disable" in af:
            f["autofocus"] = {"on": af.get("disable") == 0}
        zf = (r.get("GetZoomFocus") or {}).get("ZoomFocus")
        if zf and isinstance(zf.get("focus"), dict):
            rng = ((r.get("GetZoomFocusRange") or {}).get("ZoomFocus") or {}).get("focus", {}).get("pos", {})
            f["focus"] = {"value": zf["focus"].get("pos"), "min": rng.get("min", 0), "max": rng.get("max", 256)}
        files = (r.get("GetAudioFileList") or {}).get("AudioFileList")
        ar = (r.get("GetAutoReply") or {}).get("AutoReply")
        if files is not None or ar is not None:
            f["quick_reply"] = {"files": [{"id": x.get("id"), "name": x.get("fileName") or f"Message {x.get('id')}"} for x in (files or [])],
                                "auto": {"on": bool((ar or {}).get("enable")) and (ar or {}).get("fileId", -1) >= 0,
                                         "file_id": (ar or {}).get("fileId", -1), "timeout": (ar or {}).get("timeout", 10)}}
        dl = ((r.get("GetDingDongList") or {}).get("DingDongList") or {}).get("pairedlist")
        if dl:
            cs = r.get("chimes") or {}
            f["chimes"] = [{"id": c["deviceId"], "name": (cs.get(c["deviceId"]) or {}).get("name") or c.get("deviceName") or f"Chime {c['deviceId']}",
                            "online": c.get("netState", 2) in (1, 2), "volume": (cs.get(c["deviceId"]) or {}).get("volLevel"),
                            "led": (cs.get(c["deviceId"]) or {}).get("ledState") == 1} for c in dl]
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
        if "chimes" in f:
            f["chime_tones"] = CHIME_TONES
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
        # Lights and siren: Reolink's own protocol first (what the Reolink app and camera.ui use); some
        # NVR/camera firmware accepts the HTTP command but ignores it. Plain HTTP stays as the fallback.
        from . import baichuan
        if feature in baichuan.BC_FEATURES and baichuan.AVAILABLE and self.t.get("protocol", "auto") != "http":
            try:
                baichuan.set_feature(self.t, feature, value)
                self.last_via = "baichuan"
                return
            except Exception as e:  # noqa: BLE001
                log.info("Baichuan %s on %s failed (%s); trying the HTTP API", feature, self.t.get("direct") or self.t["host"], e)
                if self.t.get("protocol") == "baichuan" or self.bc_mode:
                    raise RuntimeError(f"Reolink protocol: {e}") from e
        self.last_via = "http"
        self._bc_unsupported("This control")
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
            self._set("SetPowerLed", {"PowerLed": {"channel": ch, "state": str(value)}})
        elif feature == "doorbell_light":
            self._set("SetPowerLed", {"PowerLed": {"channel": ch, "eDoorbellLightState": str(value)}})
        elif feature in ("ring_volume", "button_sound"):
            p = {"channel": ch}
            if feature == "ring_volume":
                p["visitorVolume"] = max(0, min(100, int(value)))
            else:
                p["visitorLoudspeaker"] = 1 if value else 0
            self._set("SetAudioCfg", {"AudioCfg": p})
        elif feature == "autofocus":
            self._set("SetAutoFocus", {"AutoFocus": {"channel": ch, "disable": 0 if value else 1}})
        elif feature == "refocus":
            # Re-engaging autofocus makes the camera focus again from scratch.
            self._set("SetAutoFocus", {"AutoFocus": {"channel": ch, "disable": 1}})
            time.sleep(0.4)
            self._set("SetAutoFocus", {"AutoFocus": {"channel": ch, "disable": 0}})
        elif feature == "focus":
            self._set("StartZoomFocus", {"ZoomFocus": {"channel": ch, "op": "FocusPos", "pos": int(value)}})
        elif feature == "focus_step":
            self._set("PtzCtrl", {"channel": ch, "op": "FocusInc" if int(value) > 0 else "FocusDec", "speed": 32})
            time.sleep(0.25)
            self._set("PtzCtrl", {"channel": ch, "op": "Stop"})
        elif feature == "auto_reply":
            v = value if isinstance(value, dict) else {"on": bool(value)}
            cur = (self.raw.get("GetAutoReply") or {}).get("AutoReply") or {}
            fid = int(v.get("file_id", cur.get("fileId", -1)))
            p = {"channel": ch, "enable": 1 if v.get("on", True) and fid >= 0 else 0}
            if fid >= 0:
                p["fileId"] = fid
            if v.get("timeout") is not None:
                p["timeout"] = int(v["timeout"])
            self._set("SetAutoReply", {"AutoReply": p})
        elif feature == "quick_reply_play":
            self._set("QuickReplyPlay", {"id": int(value), "channel": ch})
        elif feature == "chime":
            # {"id", "volume"?: 0-4, "led"?: bool}  |  {"id", "ring": tone 0-9}
            v = dict(value)
            cur = (self.raw.get("chimes") or {}).get(v["id"]) or {}
            if "ring" in v:
                self._set("DingDongOpt", {"DingDong": {"channel": ch, "id": v["id"], "option": 4, "musicId": int(v["ring"])}})
            else:
                self._set("DingDongOpt", {"DingDong": {"channel": ch, "id": v["id"], "option": 3, "name": cur.get("name", ""),
                                                        "volLevel": int(v.get("volume", cur.get("volLevel", 2))),
                                                        "ledState": 1 if v.get("led", cur.get("ledState", 1) == 1) else 0}})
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
        if getattr(self, "bc_mode", False):
            from . import baichuan
            baichuan.preset_set(self.t, int(pid), (name or f"Preset {pid}")[:31])
            return pid
        self._set("SetPtzPreset", {"PtzPreset": {"channel": self.ch, "enable": 1, "id": int(pid), "name": (name or f"Preset {pid}")[:31]}})
        return pid

    def preset_rename(self, pid: int, name: str):
        self._bc_unsupported("Renaming presets")
        self._set("SetPtzPreset", {"PtzPreset": {"channel": self.ch, "enable": 1, "id": int(pid), "name": name[:31]}})
        # Note: on most Reolinks, SetPtzPreset with an existing id also re-saves the current position.

    def _bc_unsupported(self, what: str):
        if getattr(self, "bc_mode", False):
            raise RuntimeError(f"{what} needs the camera's HTTP API, which is off. Turn on HTTP in the Reolink app "
                               "(Settings → Network → Advanced → Server settings).")

    def preset_delete(self, pid: int):
        self._bc_unsupported("Deleting presets")
        self._set("SetPtzPreset", {"PtzPreset": {"channel": self.ch, "enable": 0, "id": int(pid), "name": ""}})

    def preset_goto(self, pid: int, speed: int = 32):
        if getattr(self, "bc_mode", False):
            from . import baichuan
            return baichuan.preset_goto(self.t, int(pid))
        self._set("PtzCtrl", {"channel": self.ch, "op": "ToPos", "id": int(pid), "speed": int(speed)})

    def patrol(self, pid: int, run: bool):
        self._bc_unsupported("Patrols")
        self._set("PtzCtrl", {"channel": self.ch, "op": "StartPatrol" if run else "StopPatrol", "id": int(pid)})

    def patrol_save(self, pid: int, name: str, presets: list[dict]):
        self._bc_unsupported("Patrols")
        pts = [{"id": int(p["id"]), "dwellTime": max(1, min(60, int(p.get("dwell", 10)))), "speed": max(1, min(64, int(p.get("speed", 32))))}
               for p in presets][:16]
        self._set("SetPtzPatrol", {"PtzPatrol": {"channel": self.ch, "enable": 1 if pts else 0, "id": int(pid),
                                                  "running": 0, "name": (name or f"Patrol {pid + 1}")[:31], "preset": pts}})

    def guard(self, action: str, timeout: int | None = None):
        self._bc_unsupported("The guard position")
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
        self._bc_unsupported("Calibration")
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
