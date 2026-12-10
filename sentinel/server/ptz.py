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
from urllib.parse import urlsplit

import httpx

from .config import _expand_env

log = logging.getLogger("sentinel.ptz")


def creds_from_url(url: str) -> tuple[str | None, str | None, str | None]:
    try:
        p = urlsplit(_expand_env(url or ""))
        return p.hostname, p.username, p.password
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
        return ReolinkPTZ(host, user, pw, int(p.get("port") or 80), p.get("https", False), int(p.get("channel", 0)))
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
        self.token, self.token_exp = None, 0.0
        self.lock = threading.Lock()

    def _login(self):
        r = httpx.post(f"{self.base}?cmd=Login", json=[{"cmd": "Login", "param": {
            "User": {"Version": "0", "userName": self.user, "password": self.pw}}}], timeout=5, verify=False)
        data = r.json()[0]
        if data.get("code") != 0:
            raise RuntimeError(f"Reolink login failed: {data.get('error', data)}")
        tok = data["value"]["Token"]
        self.token, self.token_exp = tok["name"], time.time() + int(tok.get("leaseTime", 3600)) - 60

    def _cmd(self, cmd: str, param: dict):
        with self.lock:
            if not self.token or time.time() > self.token_exp:
                self._login()
            r = httpx.post(f"{self.base}?cmd={cmd}&token={self.token}", json=[{"cmd": cmd, "param": param}],
                           timeout=5, verify=False)
        data = r.json()[0]
        if data.get("code") != 0:
            if "token" in str(data).lower():
                self.token = None
            raise RuntimeError(f"Reolink {cmd} failed: {data.get('error', data)}")
        return data.get("value", {})

    def move(self, pan, tilt, zoom, speed):
        s = max(1, min(64, int(speed * 64)))
        if zoom:
            op = "ZoomInc" if zoom > 0 else "ZoomDec"
        elif pan and tilt:
            op = ("Left" if pan < 0 else "Right") + ("Up" if tilt > 0 else "Down")
        elif pan:
            op = "Left" if pan < 0 else "Right"
        elif tilt:
            op = "Up" if tilt > 0 else "Down"
        else:
            return self.stop()
        self._cmd("PtzCtrl", {"channel": self.channel, "op": op, "speed": s})

    def stop(self):
        self._cmd("PtzCtrl", {"channel": self.channel, "op": "Stop"})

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
