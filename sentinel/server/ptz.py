"""PTZ control: Reolink HTTP API and generic ONVIF (raw SOAP, no extra dependencies)."""
from __future__ import annotations

import base64
import hashlib
import logging
import os
import re
import threading
import time
from datetime import datetime, timezone
from urllib.parse import unquote, urlsplit

import httpx

from .config import _expand_env

log = logging.getLogger("sentinel.ptz")


class HttpBroken(RuntimeError):
    """The device's web server answers but its API doesn't (HTTP 5xx or not JSON): use Reolink's protocol instead."""


def _json(r):
    if r.status_code >= 500:
        raise HttpBroken(f"Camera answered HTTP {r.status_code}")
    try:
        return r.json()
    except ValueError:
        raise HttpBroken(f"Camera answered HTTP {r.status_code} without its API") from None


def creds_from_url(url: str) -> tuple[str | None, str | None, str | None]:
    try:
        p = urlsplit(_expand_env(url or ""))
        # Stream URLs carry the login percent-encoded (# → %23, & → %26 …); cameras want the real characters.
        return p.hostname, unquote(p.username) if p.username else None, unquote(p.password) if p.password else None
    except ValueError:
        return None, None, None


def make_ptz(cam_cfg) -> "PTZ | None":
    p = cam_cfg.ptz or {}
    if not p or p.get("type", "none") == "none":
        return None
    host, user, pw = creds_from_url(cam_cfg.record_url)
    host = p.get("host") or host
    user = _expand_env(p.get("username") or user or "")
    pw = _expand_env(p.get("password") or pw or "")
    if p["type"] == "reolink":
        r = ReolinkPTZ(host, user, pw, int(p.get("port") or 80), p.get("https", False), int(p.get("channel", 0)))
        rl = getattr(cam_cfg, "reolink", None) or {}
        r.t["bc_port"] = p.get("bc_port") or rl.get("bc_port") or 9000
        r.t["direct"] = rl.get("direct") or ""
        return r
    return OnvifPTZ(host, int(p.get("port") or 8000), user, pw)


class PTZ:
    def move(self, pan: float, tilt: float, zoom: float, speed: float) -> None: ...
    def stop(self) -> None: ...
    def presets(self) -> list[dict]: return []
    def goto(self, preset: str) -> None: ...

    def nudge(self, pan: float, tilt: float, zoom: float, speed: float, ms: int) -> None:
        """A small, precise step: move, wait here (not in the browser), stop.
        Timing on the server means network/browser latency can't stretch the step."""
        self.move(pan, tilt, zoom, speed)
        try:
            time.sleep(max(30, min(2000, ms)) / 1000)
        finally:
            self.stop()


# ============================================================================ Reolink
class ReolinkPTZ(PTZ):
    def __init__(self, host, user, pw, port=80, https=False, channel=0):
        self.base = f"{'https' if https else 'http'}://{host}:{port}/cgi-bin/api.cgi"
        self.user, self.pw, self.channel = user, pw, channel
        self.t = {"host": host, "port": port, "https": https, "channel": channel, "username": user, "password": pw, "_bc_only": True}
        self.bc = False  # HTTP API off: send moves over Reolink's own protocol (port 9000)
        self.token, self.token_exp = None, 0.0
        self.lock = threading.Lock()  # guards the token only - never held during a PTZ request
        # One kept-alive client: no TCP/TLS setup per command, and a stop can go out while a move is in flight.
        self.http = httpx.Client(timeout=5, verify=False, limits=httpx.Limits(max_connections=4, max_keepalive_connections=4))

    def _login(self):
        r = self.http.post(f"{self.base}?cmd=Login", json=[{"cmd": "Login", "param": {
            "User": {"Version": "0", "userName": self.user, "password": self.pw}}}])
        data = _json(r)[0]
        if data.get("code") != 0:
            raise RuntimeError(f"Reolink login failed: {data.get('error', data)}")
        tok = data["value"]["Token"]
        self.token, self.token_exp = tok["name"], time.time() + int(tok.get("leaseTime", 3600)) - 60

    def _bc_cmd(self, cmd: str, param: dict):
        from . import baichuan
        op = param.get("op", "")
        if cmd == "PtzCtrl" and op == "ToPos":
            return baichuan.preset_goto(self.t, int(param["id"]))
        if cmd == "PtzCtrl":
            name = op[0].lower() + op[1:] if op else "stop"
            return baichuan.ptz_move(self.t, name, int(param.get("speed") or 32))
        if cmd == "GetPtzPreset":
            return {"PtzPreset": [dict(p, enable=1) for p in baichuan.presets(self.t)]}
        raise RuntimeError(f"{cmd} needs the camera's HTTP API, which is off")

    def _cmd(self, cmd: str, param: dict, retry: bool = True):
        if self.bc:
            return self._bc_cmd(cmd, param)
        try:
            return self._http_cmd(cmd, param, retry)
        except (httpx.ConnectError, httpx.ConnectTimeout, HttpBroken):
            from . import baichuan
            if not baichuan.AVAILABLE:
                raise
            log.info("Reolink PTZ %s: HTTP refused, using Reolink's protocol", self.t["host"])
            self.bc = True
            return self._bc_cmd(cmd, param)

    def _token(self) -> str:
        if self.bc:
            return ""
        with self.lock:
            if not self.token or time.time() > self.token_exp:
                try:
                    self._login()
                except (httpx.ConnectError, httpx.ConnectTimeout, HttpBroken):
                    from . import baichuan
                    if not baichuan.AVAILABLE:
                        raise
                    log.info("Reolink PTZ %s: HTTP refused, using Reolink's protocol", self.t["host"])
                    self.bc = True
                    return ""
            return self.token

    def _http_cmd(self, cmd: str, param: dict, retry: bool = True):
        tok = self._token()
        if self.bc:
            return self._bc_cmd(cmd, param)
        r = self.http.post(f"{self.base}?cmd={cmd}&token={tok}", json=[{"cmd": cmd, "param": param}])
        data = _json(r)[0]
        if data.get("code") != 0:
            if "token" in str(data).lower() or "login" in str(data).lower():
                with self.lock:
                    self.token = None
                if retry:
                    return self._http_cmd(cmd, param, False)
            raise RuntimeError(f"Reolink {cmd} failed: {data.get('error', data)}")
        return data.get("value", {})

    @staticmethod
    def _op(pan, tilt, zoom):
        if zoom:
            return "ZoomInc" if zoom > 0 else "ZoomDec"
        if pan and tilt:
            return ("Left" if pan < 0 else "Right") + ("Up" if tilt > 0 else "Down")
        if pan:
            return "Left" if pan < 0 else "Right"
        if tilt:
            return "Up" if tilt > 0 else "Down"
        return None

    def move(self, pan, tilt, zoom, speed):
        op = self._op(pan, tilt, zoom)
        if not op:
            return self.stop()
        self._cmd("PtzCtrl", {"channel": self.channel, "op": op, "speed": max(1, min(64, round(speed * 64)))})

    def stop(self):
        self._cmd("PtzCtrl", {"channel": self.channel, "op": "Stop"})

    def nudge(self, pan, tilt, zoom, speed, ms):
        """Start moving, and send Stop exactly `ms` after the move went out - without waiting for the
        camera to answer the move (Reolinks often take 0.3-1 s to reply, which used to stretch every step)."""
        op = self._op(pan, tilt, zoom)
        if not op:
            return
        self._token()  # log in first so neither request waits on it
        done = {}

        def send_move():
            try:
                self._cmd("PtzCtrl", {"channel": self.channel, "op": op, "speed": max(1, min(64, round(speed * 64)))})
            except Exception as e:  # noqa: BLE001
                done["err"] = e
            done["at"] = time.monotonic()
        t = threading.Thread(target=send_move, daemon=True)
        t0 = time.monotonic()
        t.start()
        time.sleep(max(0.03, min(2.0, ms / 1000) - (time.monotonic() - t0)))
        stop_at = time.monotonic()
        try:
            self.stop()
        finally:
            t.join(6)
            # If the camera only got round to the move after our stop, stop it again.
            if done.get("at", 0) > stop_at:
                self.stop()
        if "err" in done:
            raise done["err"]

    def presets(self):
        v = self._cmd("GetPtzPreset", {"channel": self.channel})
        return [{"id": str(p["id"]), "name": p.get("name") or f"Preset {p['id']}"}
                for p in v.get("PtzPreset", []) if p.get("enable")]

    def goto(self, preset):
        self._cmd("PtzCtrl", {"channel": self.channel, "op": "ToPos", "id": int(preset), "speed": 32})


# ============================================================================ ONVIF
NS = {"s": "http://www.w3.org/2003/05/soap-envelope", "tt": "http://www.onvif.org/ver10/schema",
      "tds": "http://www.onvif.org/ver10/device/wsdl", "trt": "http://www.onvif.org/ver10/media/wsdl",
      "tptz": "http://www.onvif.org/ver20/ptz/wsdl"}


class OnvifPTZ(PTZ):
    def __init__(self, host, port, user, pw):
        self.device = f"http://{host}:{port}/onvif/device_service"
        self.user, self.pw = user, pw
        self.ptz_url = self.media_url = self.profile = None
        self.lock = threading.Lock()

    def _security(self) -> str:
        nonce = os.urandom(16)
        created = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
        digest = base64.b64encode(hashlib.sha1(nonce + created.encode() + self.pw.encode()).digest()).decode()
        return (
            '<Security s:mustUnderstand="1" xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd">'
            f"<UsernameToken><Username>{self.user}</Username>"
            '<Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest">'
            f"{digest}</Password>"
            '<Nonce EncodingType="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary">'
            f"{base64.b64encode(nonce).decode()}</Nonce>"
            f'<Created xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">{created}</Created>'
            "</UsernameToken></Security>")

    def _soap(self, url: str, body: str) -> str:
        env = (f'<s:Envelope xmlns:s="{NS["s"]}" xmlns:tt="{NS["tt"]}" xmlns:tds="{NS["tds"]}" '
               f'xmlns:trt="{NS["trt"]}" xmlns:tptz="{NS["tptz"]}"><s:Header>{self._security()}</s:Header>'
               f"<s:Body>{body}</s:Body></s:Envelope>")
        r = httpx.post(url, content=env, headers={"Content-Type": "application/soap+xml; charset=utf-8"}, timeout=6)
        if r.status_code >= 400:
            raise RuntimeError(f"ONVIF error {r.status_code}: {re.sub('<[^>]+>', ' ', r.text)[:200].strip()}")
        return r.text

    def _init(self):
        if self.profile:
            return
        caps = self._soap(self.device, "<tds:GetCapabilities><tds:Category>All</tds:Category></tds:GetCapabilities>")
        self.media_url = _xaddr(caps, "Media") or self.device
        self.ptz_url = _xaddr(caps, "PTZ") or self.device
        profiles = self._soap(self.media_url, "<trt:GetProfiles/>")
        m = re.search(r'Profiles[^>]*token="([^"]+)"', profiles)
        if not m:
            raise RuntimeError("ONVIF: camera reported no media profiles")
        self.profile = m.group(1)

    def move(self, pan, tilt, zoom, speed):
        with self.lock:
            self._init()
            s = max(0.05, min(1.0, speed))
            vel = (f'<tt:PanTilt x="{pan * s:.2f}" y="{tilt * s:.2f}"/>' if (pan or tilt) else "") + \
                  (f'<tt:Zoom x="{zoom * s:.2f}"/>' if zoom else "")
            self._soap(self.ptz_url, f"<tptz:ContinuousMove><tptz:ProfileToken>{self.profile}</tptz:ProfileToken>"
                                     f"<tptz:Velocity>{vel}</tptz:Velocity></tptz:ContinuousMove>")

    def stop(self):
        with self.lock:
            self._init()
            self._soap(self.ptz_url, f"<tptz:Stop><tptz:ProfileToken>{self.profile}</tptz:ProfileToken>"
                                     "<tptz:PanTilt>true</tptz:PanTilt><tptz:Zoom>true</tptz:Zoom></tptz:Stop>")

    def presets(self):
        with self.lock:
            self._init()
            xml = self._soap(self.ptz_url, f"<tptz:GetPresets><tptz:ProfileToken>{self.profile}</tptz:ProfileToken></tptz:GetPresets>")
        out = []
        for m in re.finditer(r'Preset[^>]*token="([^"]+)"[^>]*>(.*?)</[\w:]*Preset>', xml, re.S):
            name = re.search(r"<[\w:]*Name>([^<]*)<", m.group(2))
            out.append({"id": m.group(1), "name": name.group(1) if name else m.group(1)})
        return out

    def goto(self, preset):
        with self.lock:
            self._init()
            self._soap(self.ptz_url, f"<tptz:GotoPreset><tptz:ProfileToken>{self.profile}</tptz:ProfileToken>"
                                     f"<tptz:PresetToken>{preset}</tptz:PresetToken></tptz:GotoPreset>")


def _xaddr(xml: str, section: str) -> str | None:
    m = re.search(rf"<[\w:]*{section}>.*?<[\w:]*XAddr>([^<]+)<", xml, re.S)
    return m.group(1).strip() if m else None
