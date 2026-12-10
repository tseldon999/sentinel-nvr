"""Two-way audio helpers.

- probe_backchannel(): asks a camera over RTSP whether it accepts audio back (ONVIF "backchannel"), the only
  way go2rtc (and so Sentinel) can talk to a camera. Reolink only offers this on doorbells and some newer models.
- play_clip(): sends a recorded audio clip to a camera through go2rtc. The phone app uses this for
  hold-to-talk, which works without HTTPS because the browser microphone isn't involved.
"""
from __future__ import annotations

import hashlib
import logging
import re
import socket
from urllib.parse import unquote, urlsplit

import httpx

log = logging.getLogger("sentinel.talk")


def _digest(user, pw, method, uri, realm, nonce):
    ha1 = hashlib.md5(f"{user}:{realm}:{pw}".encode()).hexdigest()
    ha2 = hashlib.md5(f"{method}:{uri}".encode()).hexdigest()
    resp = hashlib.md5(f"{ha1}:{nonce}:{ha2}".encode()).hexdigest()
    return f'Digest username="{user}", realm="{realm}", nonce="{nonce}", uri="{uri}", response="{resp}"'


def _describe(host, port, uri, headers, timeout=6) -> tuple[int, dict, str]:
    with socket.create_connection((host, port), timeout=timeout) as s:
        req = f"DESCRIBE {uri} RTSP/1.0\r\nCSeq: 1\r\n" + "".join(f"{k}: {v}\r\n" for k, v in headers.items()) + "\r\n"
        s.sendall(req.encode())
        data = b""
        while b"\r\n\r\n" not in data:
            chunk = s.recv(4096)
            if not chunk:
                break
            data += chunk
        head, _, body = data.partition(b"\r\n\r\n")
        lines = head.decode(errors="replace").split("\r\n")
        code = int(lines[0].split()[1]) if lines and len(lines[0].split()) > 1 else 0
        hdrs = {}
        for ln in lines[1:]:
            k, _, v = ln.partition(":")
            hdrs.setdefault(k.strip().lower(), []).append(v.strip())
        need = int((hdrs.get("content-length") or ["0"])[0])
        while len(body) < need:
            chunk = s.recv(4096)
            if not chunk:
                break
            body += chunk
        return code, hdrs, body.decode(errors="replace")


def probe_backchannel(url: str) -> dict:
    """{"supported": bool, "codec": "PCMU"|..., "detail": str}."""
    u = urlsplit(url)
    if u.scheme not in ("rtsp", "rtsps"):
        return {"supported": False, "detail": "Only RTSP cameras can do two-way audio"}
    host, port = u.hostname, u.port or 554
    user, pw = unquote(u.username or ""), unquote(u.password or "")
    uri = f"rtsp://{host}:{port}{u.path or '/'}" + (f"?{u.query}" if u.query else "")
    hdr = {"Require": "www.onvif.org/ver20/backchannel", "Accept": "application/sdp", "User-Agent": "Sentinel"}
    try:
        code, h, body = _describe(host, port, uri, hdr)
        if code == 401 and user:
            auth = " ".join(h.get("www-authenticate", []))
            realm = (re.search(r'realm="([^"]*)"', auth) or [None, ""])[1]
            nonce = (re.search(r'nonce="([^"]*)"', auth) or [None, ""])[1]
            if "digest" in auth.lower():
                hdr["Authorization"] = _digest(user, pw, "DESCRIBE", uri, realm, nonce)
            else:
                import base64
                hdr["Authorization"] = "Basic " + base64.b64encode(f"{user}:{pw}".encode()).decode()
            code, h, body = _describe(host, port, uri, hdr)
    except OSError as e:
        return {"supported": False, "detail": f"Couldn't reach the camera's RTSP port: {e}"}
    if code == 401:
        return {"supported": False, "detail": "The camera rejected the login"}
    if code == 551:
        return {"supported": False, "detail": "The camera doesn't support two-way audio over RTSP (it refused the backchannel)"}
    if code != 200:
        return {"supported": False, "detail": f"The camera answered RTSP {code}"}
    # Find an audio track marked sendonly: that's the camera *receiving* audio from us.
    blocks = re.split(r"\r?\nm=", "\n" + body)
    for b in blocks:
        if b.startswith("audio") and re.search(r"a=sendonly", b):
            m = re.search(r"a=rtpmap:\d+ ([A-Za-z0-9\-]+)/(\d+)", b)
            codec = m.group(1).upper() if m else None
            if not codec:
                pt = b.split()[3] if len(b.split()) > 3 else ""
                codec = {"0": "PCMU", "8": "PCMA"}.get(pt, "PCMU")
            return {"supported": True, "codec": codec, "rate": int(m.group(2)) if m else 8000,
                    "detail": f"The camera accepts audio back ({codec})"}
    return {"supported": False, "detail": "The camera doesn't offer two-way audio over RTSP. Reolink only allows it on doorbells "
                                          "and some newer models; their other cameras talk only through the Reolink app."}


def play_clip(go2rtc_api: str, stream: str, path: str, codec: str | None = None) -> None:
    """Play an audio file to a camera through go2rtc's backchannel."""
    acodec = {"PCMA": "pcma", "PCMU": "pcmu", "OPUS": "opus", "MPEG4-GENERIC": "aac", "L16": "pcm"}.get((codec or "").upper(), "pcmu")
    src = f"ffmpeg:{path}#audio={acodec}#input=file"
    r = httpx.post(f"{go2rtc_api}/api/streams", params={"dst": stream, "src": src}, timeout=15)
    if r.status_code >= 400:
        t = r.text.strip()
        if "consumer" in t or "producer" in t:
            raise RuntimeError("The camera didn't accept audio. It may not support two-way audio over RTSP, or its stream is offline. "
                               "Use 'Check this camera' in its settings.")
        raise RuntimeError(f"go2rtc couldn't play to the camera: {t or r.status_code}")
