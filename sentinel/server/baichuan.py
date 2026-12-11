"""Reolink's own protocol ("Baichuan", TCP port 9000), the way camera.ui's Reolink plugin and the Reolink app talk.

Two jobs:
- Controls (floodlight, siren, IR, status LED) through reolink_aio, the library behind Home Assistant's Reolink
  integration. It uses Baichuan where the HTTP API falls short, and works both through the NVR (by channel) and
  straight to a camera's own IP.
- Two-way talk, which only works straight to a camera (Reolink NVRs don't pass talk through to their cameras).
  The protocol follows neolink: TalkAbility (cmd 10), TalkConfig (201), audio blocks (202), TalkReset (11).
  Audio is IMA ADPCM in DVI-4 blocks, usually 16 kHz mono.

reolink_aio is asyncio-based; everything here runs on one private event loop thread so it can be called from
the server's async endpoints (await run_async(...)) and from plain threads (run(...)).
"""
from __future__ import annotations

import asyncio
import logging
import re
import struct
import threading
import time

log = logging.getLogger("sentinel.baichuan")

try:  # optional dependency: without it Sentinel falls back to the plain HTTP API
    from reolink_aio.api import Host  # type: ignore
    AVAILABLE = True
except Exception:  # pragma: no cover - depends on the install
    Host = None
    AVAILABLE = False

_loop: asyncio.AbstractEventLoop | None = None
_loop_lock = threading.Lock()


def _get_loop() -> asyncio.AbstractEventLoop:
    global _loop
    with _loop_lock:
        if _loop is None:
            _loop = asyncio.new_event_loop()
            threading.Thread(target=_loop.run_forever, name="baichuan", daemon=True).start()
        return _loop


def run(coro, timeout: float = 30):
    """Run a coroutine on the Baichuan loop from a plain thread."""
    return asyncio.run_coroutine_threadsafe(coro, _get_loop()).result(timeout)


async def run_async(coro, timeout: float = 30):
    """Run a coroutine on the Baichuan loop from another event loop."""
    return await asyncio.wait_for(asyncio.wrap_future(asyncio.run_coroutine_threadsafe(coro, _get_loop())), timeout)


# ---------------------------------------------------------------------------------------------- connections
_hosts: dict[tuple, "Host"] = {}
_ready: dict[tuple, float] = {}
_host_locks: dict[tuple, asyncio.Lock] = {}


def endpoints(t: dict) -> dict:
    """Where controls and talk go for a Reolink target from reolink.target_for():
    {"control": (host, http_port, https, bc_port, channel, direct), "talk": same-or-None}."""
    bc_port = int(t.get("bc_port") or 9000)
    direct = (t.get("direct") or "").strip()
    nvr = (t["host"], int(t.get("port") or 80), bool(t.get("https")), bc_port, int(t.get("channel") or 0), False)
    if direct:
        d = (direct, 80, False, bc_port, 0, True)
        return {"control": d, "talk": d}
    # No separate camera IP: the target may already be the camera itself (channel 0 on a camera, not an NVR).
    return {"control": nvr, "talk": nvr}


async def _host(ep: tuple, user: str, pw: str, full: bool = True) -> "Host":
    if not AVAILABLE:
        raise RuntimeError("Baichuan support needs the reolink_aio package (pip install reolink_aio)")
    host, port, https, bc_port, _ch, direct = ep
    key = (host, port, bc_port, user)
    lock = _host_locks.setdefault(key, asyncio.Lock())
    async with lock:
        h = _hosts.get(key)
        if h is None:
            # A camera on its own IP: start on Baichuan only (like camera.ui), reolink_aio switches to HTTP by
            # itself if the camera has it turned on. Through an NVR: HTTP + Baichuan.
            h = Host(host, user, pw, port=None if direct else port, use_https=None if direct else https,
                     bc_port=bc_port, bc_only=direct, timeout=15)
            _hosts[key] = h
        if not full:  # talk only needs a logged-in Baichuan session, not the full capability scan
            try:
                await h.baichuan.login()
            except Exception:
                _hosts.pop(key, None)
                _ready.pop(key, None)
                raise
            return h
        if time.time() - _ready.get(key, 0) > 600:  # (re)read capabilities every 10 minutes
            try:
                await h.get_host_data()
            except Exception:
                _hosts.pop(key, None)
                _ready.pop(key, None)
                try:
                    await h.logout()
                except Exception:
                    pass
                raise
            _ready[key] = time.time()
        return h


async def _set(ep, user, pw, feature, value):
    h = await _host(ep, user, pw)
    ch = ep[4]
    if feature == "floodlight":
        v = value if isinstance(value, dict) else {"on": bool(value)}
        await h.set_whiteled(ch, state=v.get("on"), brightness=v.get("brightness"), mode=v.get("mode"))
    elif feature == "ir":
        await h.set_ir_lights(ch, str(value).lower() not in ("off", "0", "false"))
    elif feature == "status_led":
        await h.set_status_led(ch, value if isinstance(value, bool) else str(value))
    elif feature == "doorbell_light":
        await h.set_status_led(ch, str(value), doorbell=True)
    elif feature == "siren":
        v = value if isinstance(value, dict) else {"action": "play"}
        if v.get("action") == "off":
            await h.set_siren(ch, False, None)
        elif v.get("action") == "on":
            await h.set_siren(ch, True, None)
        else:
            await h.set_siren(ch, True, max(1, min(10, int(v.get("times") or 1))))
    else:
        raise KeyError(feature)


BC_FEATURES = {"floodlight", "ir", "status_led", "doorbell_light", "siren"}
_down: dict[tuple, float] = {}  # endpoint → time it last failed to connect (skip it for a while)


def err_text(e: BaseException) -> str:
    s = str(e).strip()
    if isinstance(e, (TimeoutError, asyncio.TimeoutError)) or not s:
        return "no answer (is port 9000 reachable, and the camera online?)" if not s else s
    return re.sub(r"^Baichuan host [^:]+: ", "", s)


def set_feature(t: dict, feature: str, value) -> None:
    """Change a control over reolink_aio (HTTP or Baichuan, whichever the device accepts). Raises on failure."""
    ep = endpoints(t)["control"]
    if time.time() - _down.get(ep, 0) < 300 and t.get("protocol") != "baichuan":
        raise RuntimeError("skipped: it didn't answer a moment ago")
    try:
        run(_set(ep, t["username"], t["password"], feature, value), timeout=20)
    except KeyError:
        raise
    except Exception as e:
        if not getattr(e, "rspCode", None):  # couldn't connect/log in, rather than the camera refusing the command
            _down[ep] = time.time()
        raise RuntimeError(err_text(e)) from e
    _down.pop(ep, None)


# ---------------------------------------------------------------------------------------------- talk
TALK_ABILITY, TALK_RESET, TALK_CONFIG, TALK_DATA = 10, 11, 201, 202

_EXT = '<?xml version="1.0" encoding="UTF-8" ?>\n<Extension version="1.1">\n<channelId>{ch}</channelId>\n</Extension>\n'
_EXT_BIN = ('<?xml version="1.0" encoding="UTF-8" ?>\n<Extension version="1.1">\n<binaryData>1</binaryData>\n'
            '<channelId>{ch}</channelId>\n</Extension>\n')


def _x(xml: str, tag: str, default=None):
    m = re.search(rf"<{tag}>([^<]*)</{tag}>", xml or "")
    return m.group(1).strip() if m else default


def parse_ability(xml: str) -> dict | None:
    """TalkAbility xml → the first offered config, or None if the camera can't talk."""
    if "<audioConfig" not in (xml or ""):
        return None
    cfg = xml[xml.index("<audioConfig"):]
    return {
        "duplex": _x(xml, "duplex", "FDX"),
        "mode": _x(xml, "audioStreamMode", "followVideoStream"),
        "type": _x(cfg, "audioType", "adpcm"),
        "rate": int(_x(cfg, "sampleRate", "16000")),
        "precision": int(_x(cfg, "samplePrecision", "16")),
        "length": int(_x(cfg, "lengthPerEncoder", "1024")),
        "track": _x(cfg, "soundTrack", "mono"),
    }


def config_xml(ch: int, a: dict) -> str:
    return ('<?xml version="1.0" encoding="UTF-8" ?>\n<body>\n<TalkConfig version="1.1">\n'
            f"<channelId>{ch}</channelId>\n<duplex>{a['duplex']}</duplex>\n"
            f"<audioStreamMode>{a['mode']}</audioStreamMode>\n<audioConfig>\n"
            f"<audioType>{a['type']}</audioType>\n<sampleRate>{a['rate']}</sampleRate>\n"
            f"<samplePrecision>{a['precision']}</samplePrecision>\n<lengthPerEncoder>{a['length']}</lengthPerEncoder>\n"
            f"<soundTrack>{a['track']}</soundTrack>\n</audioConfig>\n</TalkConfig>\n</body>\n")


# --- IMA ADPCM (DVI-4 blocks: int16 first sample, uint8 step index, 0 pad, then 4-bit codes, low nibble first)
_STEPS = [7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88,
          97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658,
          724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660,
          4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818,
          18500, 20350, 22385, 24623, 27086, 29794, 32767]
_IDX = [-1, -1, -1, -1, 2, 4, 6, 8]


class AdpcmEncoder:
    """Turns 16-bit mono PCM into DVI-4 ADPCM blocks of `data_bytes` (+4 header) bytes. Keeps the step index
    between blocks so the sound stays smooth."""

    def __init__(self, data_bytes: int):
        self.data_bytes = data_bytes
        self.samples = data_bytes * 2 + 1  # one sample lives in the header
        self.index = 0
        self.pending = b""

    def _block(self, pcm: list[int]) -> bytes:
        pred, index = pcm[0], self.index
        out = bytearray(struct.pack("<hBB", pred, index, 0))
        nib = []
        for s in pcm[1:]:
            step = _STEPS[index]
            diff = s - pred
            code = 0
            if diff < 0:
                code, diff = 8, -diff
            delta = step >> 3
            if diff >= step:
                code |= 4; diff -= step; delta += step
            step >>= 1
            if diff >= step:
                code |= 2; diff -= step; delta += step
            step >>= 1
            if diff >= step:
                code |= 1; delta += step
            pred = max(-32768, min(32767, pred - delta if code & 8 else pred + delta))
            index = max(0, min(88, index + _IDX[code & 7]))
            nib.append(code)
        for i in range(0, len(nib), 2):
            out.append(nib[i] | ((nib[i + 1] if i + 1 < len(nib) else 0) << 4))
        self.index = index
        return bytes(out)

    def feed(self, pcm_bytes: bytes, flush: bool = False) -> list[bytes]:
        """PCM s16le in, finished ADPCM blocks out. With flush, the last partial block is padded with silence."""
        buf = self.pending + pcm_bytes
        need = self.samples * 2
        if flush and buf and len(buf) % need:
            buf += b"\0" * (need - len(buf) % need)
        blocks = []
        while len(buf) >= need:
            chunk, buf = buf[:need], buf[need:]
            blocks.append(self._block(list(struct.unpack(f"<{self.samples}h", chunk))))
        self.pending = buf
        return blocks


def media_frame(block: bytes) -> bytes:
    """Wrap one ADPCM block the way the Reolink app does (BcMedia ADPCM, padded to 8 bytes)."""
    head = struct.pack("<IHHHH", 0x62773130, len(block) + 4, len(block) + 4, 0x0100, (len(block) - 4) // 2)
    pad = (-len(block)) % 8
    return head + block + b"\0" * pad


class TalkSession:
    """One push-to-talk conversation with a camera. Use from the Baichuan loop (see open_talk/feed/close)."""

    def __init__(self, h, ch: int, ability: dict):
        self.h, self.ch, self.a = h, ch, ability
        self.enc = AdpcmEncoder(ability["length"] // 2)
        self.mess_id = None
        self.until = 0.0  # when the camera will have played everything sent so far
        self.closed = False

    async def start(self):
        bc = self.h.baichuan
        body = config_xml(self.ch, self.a)
        try:
            await bc.send(TALK_CONFIG, extension=_EXT.format(ch=self.ch), body=body, ch_id=self.ch + 1, retry=1)
        except Exception as e:
            if "422" not in str(e):
                raise
            # Someone else is talking, or an earlier session never ended: reset and retry like the Reolink app.
            await self.reset()
            await bc.send(TALK_CONFIG, extension=_EXT.format(ch=self.ch), body=body, ch_id=self.ch + 1, retry=1)
        self.mess_id = (bc._mess_id + 1) % 16777216

    async def reset(self):
        try:
            await self.h.baichuan.send(TALK_RESET, extension=_EXT.format(ch=self.ch), ch_id=self.ch + 1, retry=1)
        except Exception as e:
            log.debug("talk reset: %s", e)

    async def send_pcm(self, pcm: bytes, flush: bool = False):
        rate = self.a["rate"]
        for block in self.enc.feed(pcm, flush):
            now = time.monotonic()
            # Don't run more than ~0.5 s ahead of the camera, or it drops audio.
            if self.until - now > 0.5:
                await asyncio.sleep(self.until - now - 0.4)
            await self.h.baichuan.send(TALK_DATA, extension=_EXT_BIN.format(ch=self.ch), payload=media_frame(block),
                                       ch_id=self.ch + 1, mess_id=self.mess_id, retry=1)
            self.until = max(self.until, time.monotonic()) + self.enc.samples / rate

    async def close(self):
        if self.closed:
            return
        self.closed = True
        try:
            await self.send_pcm(b"", flush=True)
            wait = self.until - time.monotonic()
            if wait > 0:
                await asyncio.sleep(wait + 0.1)
        finally:
            await self.reset()


async def _ability(ep, user, pw) -> dict | None:
    h = await _host(ep, user, pw, full=False)
    ch = ep[4]
    xml = await h.baichuan.send(TALK_ABILITY, extension=_EXT.format(ch=ch), ch_id=ch + 1, retry=1)
    return parse_ability(xml)


async def _open(ep, user, pw) -> TalkSession:
    a = await _ability(ep, user, pw)
    if not a:
        raise RuntimeError("The camera says it can't do two-way talk")
    if a["type"] != "adpcm":
        raise RuntimeError(f"The camera wants {a['type']} audio for talk; Sentinel only sends ADPCM")
    s = TalkSession(await _host(ep, user, pw, full=False), ep[4], a)
    await s.start()
    return s


def talk_target(t: dict) -> tuple:
    return endpoints(t)["talk"]


async def check_talk(t: dict) -> dict:
    """{"supported": bool, "detail": str, "rate": int} for the camera's talk endpoint."""
    ep = talk_target(t)
    try:
        a = await run_async(_ability(ep, t["username"], t["password"]), timeout=15)
    except Exception as e:
        where = f"the camera at {ep[0]}:{ep[3]}" if ep[5] else f"{ep[0]}:{ep[3]} (channel {ep[4] + 1})"
        return {"supported": False, "detail": f"Couldn't ask {where} about talk over Reolink's protocol: {err_text(e)}"}
    if not a:
        msg = "The camera says it can't do two-way talk."
        if not ep[5]:
            msg += (" Reolink NVRs don't pass talk through to their cameras. If this camera is on your network with "
                    "its own IP (WiFi), put that IP in Camera IP for direct connection.")
        return {"supported": False, "detail": msg}
    return {"supported": True, "detail": f"Talk over Reolink's protocol ({a['type']}, {a['rate']} Hz)", "rate": a["rate"]}


async def open_talk(t: dict) -> TalkSession:
    try:
        return await run_async(_open(talk_target(t), t["username"], t["password"]), timeout=15)
    except Exception as e:
        raise RuntimeError(err_text(e)) from e


async def talk_pcm(s: TalkSession, pcm: bytes, flush=False):
    await run_async(s.send_pcm(pcm, flush), timeout=30)


async def close_talk(s: TalkSession):
    await run_async(s.close(), timeout=40)
