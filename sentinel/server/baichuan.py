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


def shutdown(timeout: float = 4):
    """Log out of every device before Sentinel exits. Without this each restart leaves a login session open on
    the NVR until it expires (an hour); a few restarts fill its session table and even its own web page can't
    log in."""
    if not _hosts:
        return

    async def bye():
        for h in list(_hosts.values()):
            try:
                await asyncio.wait_for(h.logout(), 2)
            except Exception:  # noqa: BLE001
                pass
        _hosts.clear()
    try:
        run(bye(), timeout=timeout)
    except Exception:  # noqa: BLE001
        pass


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
    # _bc_only: the HTTP API was refused, so let reolink_aio work over Baichuan alone.
    nvr = (t["host"], int(t.get("port") or 80), bool(t.get("https")), bc_port, int(t.get("channel") or 0), bool(t.get("_bc_only")))
    if direct:
        d = (direct, 80, False, bc_port, 0, True)
        return {"control": d, "talk": d}
    # No separate camera IP: the target may already be the camera itself (channel 0 on a camera, not an NVR).
    return {"control": nvr, "talk": nvr}


def creds(t: dict, ep: tuple) -> tuple[str, str]:
    """Username/password for an endpoint. A camera reached on its own IP has its own login, which is often not
    the NVR's: use direct_username/direct_password when set."""
    if t.get("direct") and ep[0] == t["direct"].strip():
        from .config import _expand_env
        return (_expand_env(t.get("direct_username") or "") or t["username"],
                _expand_env(t.get("direct_password") or "") or t["password"])
    return t["username"], t["password"]


_bad_login: dict[tuple, float] = {}
_scan_failed: dict[tuple, tuple[float, str]] = {}
SCAN_RETRY = 300
LOCKOUT_WAIT = 600  # Reolink cameras lock the account for a while after ~5 wrong passwords in a row


async def _host(ep: tuple, user: str, pw: str, full: bool = True) -> "Host":
    if not AVAILABLE:
        raise RuntimeError("Baichuan support needs the reolink_aio package (pip install reolink_aio)")
    host, port, https, bc_port, _ch, direct = ep
    key = (host, port, bc_port, user)
    bad = _bad_login.get((key, pw))
    if bad and time.time() - bad < LOCKOUT_WAIT:
        raise RuntimeError(f"the camera rejected the username or password a moment ago (user \"{user}\"). Not trying again "
                           f"for {int(LOCKOUT_WAIT - (time.time() - bad))} s so the camera doesn't lock the account")
    lock = _host_locks.setdefault(key, asyncio.Lock())
    async with lock:
        h = _hosts.get(key)
        if h is not None and getattr(h, "_sentinel_pw", pw) != pw:  # password changed in settings
            _hosts.pop(key, None); _ready.pop(key, None)
            try:
                await h.logout()
            except Exception:  # noqa: BLE001
                pass
        h = _hosts.get(key)
        if h is None:
            # A camera on its own IP: start on Baichuan only (like camera.ui), reolink_aio switches to HTTP by
            # itself if the camera has it turned on. Through an NVR: HTTP + Baichuan.
            h = Host(host, user, pw, port=None if direct else port, use_https=None if direct else https,
                     bc_port=bc_port, bc_only=direct, timeout=15)
            h._sentinel_pw = pw
            _hosts[key] = h
        if not full:  # talk only needs a logged-in Baichuan session, not the full capability scan
            try:
                await h.baichuan.login()
            except Exception as e:
                _hosts.pop(key, None)
                _ready.pop(key, None)
                try:
                    await h.logout()  # don't leave a session open on the device: NVRs only allow a few
                except Exception:  # noqa: BLE001
                    pass
                if _is_cred_error(e):
                    _bad_login[(key, pw)] = time.time()
                raise
            return h
        if time.time() - _ready.get(key, 0) > 600:  # (re)read capabilities every 10 minutes
            failed = _scan_failed.get(key)
            if failed and time.time() - failed[0] < SCAN_RETRY:
                # Every camera on an NVR shares this scan: retrying it per camera every few seconds means a login
                # storm on the NVR (and reolink_aio refuses back-to-back logins anyway).
                raise RuntimeError(f"{failed[1]} (retrying in {int(SCAN_RETRY - (time.time() - failed[0]))} s)")
            try:
                await h.get_host_data()
            except Exception as e:
                _scan_failed[key] = (time.time(), err_text(e))
                if _is_cred_error(e):
                    _bad_login[(key, pw)] = time.time()
                _hosts.pop(key, None)
                _ready.pop(key, None)
                try:
                    await h.logout()
                except Exception:
                    pass
                raise
            _ready[key] = time.time()
            _scan_failed.pop(key, None)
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
        await h.set_status_led(ch, value if isinstance(value, bool) else str(value) in ("On", "on", "1", "true", "True"))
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


def _is_cred_error(e: BaseException) -> bool:
    return type(e).__name__ in ("CredentialsInvalidError", "LoginAccountDeviceError") or "401" in str(e) or "Invalid credentials" in str(e)


def err_text(e: BaseException) -> str:
    name = type(e).__name__
    if name == "LoginAccountDeviceError":
        return ("the camera is set up as an 'account device' in the Reolink app, which blocks local logins. "
                "Switch it back to a local device (Reolink: Introduction to Local Device and Account Device)")
    if _is_cred_error(e):
        return ("the camera rejected the username or password. A camera on its own IP has its own login, often different "
                "from the NVR's: fill in Camera username/password for direct connection")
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
        run(_set(ep, *creds(t, ep), feature, value), timeout=20)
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
        a = await run_async(_ability(ep, *creds(t, ep)), timeout=15)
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
        return await run_async(_open(talk_target(t), *creds(t, talk_target(t))), timeout=15)
    except Exception as e:
        raise RuntimeError(err_text(e)) from e


async def talk_pcm(s: TalkSession, pcm: bytes, flush=False):
    await run_async(s.send_pcm(pcm, flush), timeout=30)


async def close_talk(s: TalkSession):
    await run_async(s.close(), timeout=40)


# ---------------------------------------------------------------------------------------------- PTZ + state
# For cameras whose HTTP API is turned off (new Reolink firmware ships that way): presets and moves over Baichuan,
# as neolink does. 18 = PtzControl, 19 = PtzPreset set/goto, 190 = PtzPreset list.
PTZ_CONTROL, PTZ_PRESET, GET_PTZ_PRESET = 18, 19, 190


async def _xml_cmd(ep, user, pw, cmd: int, inner: str = "") -> str:
    h = await _host(ep, user, pw, full=False)
    ch = ep[4]
    body = f'<?xml version="1.0" encoding="UTF-8" ?>\n<body>\n{inner}\n</body>\n' if inner else ""
    return await h.baichuan.send(cmd, extension=_EXT.format(ch=ch), body=body, ch_id=ch + 1, retry=1)


def _preset_xml(ch, pid, command, name=None):
    n = f"<name>{_esc(name)}</name>\n" if name is not None else ""
    return (f'<PtzPreset version="1.1">\n<channelId>{ch}</channelId>\n<presetList>\n<preset>\n<id>{int(pid)}</id>\n'
            f"{n}<command>{command}</command>\n</preset>\n</presetList>\n</PtzPreset>")


def _esc(s: str) -> str:
    return str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")[:31]


def parse_presets(xml: str) -> list[dict]:
    out = []
    for m in re.finditer(r"<preset>(.*?)</preset>", xml or "", re.S):
        pid, name = _x(m.group(1), "id"), _x(m.group(1), "name")
        if pid is not None and (name or "").strip():
            out.append({"id": int(pid), "name": name})
    return out


def _call(t, coro_fn, *args, timeout=20):
    ep = endpoints(t)["control"]
    try:
        return run(coro_fn(ep, *creds(t, ep), *args), timeout=timeout)
    except Exception as e:
        raise RuntimeError(f"Reolink protocol: {err_text(e)}") from e


async def _presets(ep, user, pw):
    return parse_presets(await _xml_cmd(ep, user, pw, GET_PTZ_PRESET))


async def _preset(ep, user, pw, pid, command, name):
    await _xml_cmd(ep, user, pw, PTZ_PRESET, _preset_xml(ep[4], pid, command, name))


async def _move(ep, user, pw, command, speed):
    await _xml_cmd(ep, user, pw, PTZ_CONTROL,
                   f'<PtzControl version="1.1">\n<channelId>{ep[4]}</channelId>\n<speed>{int(speed)}</speed>\n'
                   f"<command>{command}</command>\n</PtzControl>")


def presets(t) -> list[dict]:
    return _call(t, _presets)


def preset_set(t, pid: int, name: str):
    _call(t, _preset, pid, "setPos", name)


def preset_goto(t, pid: int):
    _call(t, _preset, pid, "toPos", None)


def ptz_move(t, command: str, speed: int = 32):
    """command: left, right, up, down, leftUp, leftDown, rightUp, rightDown, zoomInc, zoomDec, stop"""
    _call(t, _move, command, speed, timeout=8)


async def _state(ep, user, pw):
    ch = ep[4]
    f: dict = {}
    try:
        h = await _host(ep, user, pw)
    except Exception as e:  # noqa: BLE001 - the capability scan can fail on odd firmware; presets may still work
        if "retrying in" not in str(e):  # logged once per failure, not once per camera per poll
            log.info("Reolink protocol capability scan on %s failed: %s", ep[0], err_text(e))
        h = None
        await _host(ep, user, pw, full=False)  # raises if we can't even log in
    if h is None:
        pass
    elif h.supported(ch, "floodLight"):
        f["floodlight"] = {"on": bool(h.whiteled_state(ch)), "brightness": h.whiteled_brightness(ch), "mode": h.whiteled_mode(ch)}
    if h and h.supported(ch, "ir_lights"):
        f["ir"] = {"value": "Auto" if h.ir_enabled(ch) else "Off", "options": ["Auto", "Off"]}
    if h and h.supported(ch, "status_led"):
        f["status_led"] = {"value": "On" if h.status_led_enabled(ch) else "Off", "options": ["On", "Off"], "key": "state"}
    if h and (h.supported(ch, "siren_play") or h.supported(ch, "siren")):
        f["siren"] = {}
    try:
        ps = parse_presets(await _xml_cmd(ep, user, pw, GET_PTZ_PRESET))
        if ps or (h and h.supported(ch, "ptz_presets")) or not h:
            f["ptz"] = {"presets": ps, "limited": True}
    except Exception as e:  # noqa: BLE001
        log.debug("presets over Baichuan: %s", e)
    return f


def state(t) -> dict:
    return _call(t, _state, timeout=40)


# ---------------------------------------------------------------------------------------------- chimes
CHIME_EVENTS = {"visitor": "Doorbell pressed", "people": "Person", "md": "Motion", "other": "Motion", "vehicle": "Vehicle",
                "package": "Package", "dog_cat": "Animal", "face": "Face"}


def _chime_dict(c) -> dict:
    return {"id": c.dev_id, "name": c.name, "online": c.connect_state == 2, "state": c.connect_state,
            "volume": c.volume, "led": c.led_state, "version": c.sw_version, "silent": c.silent_time or 0,
            "tones": [{"event": e, "label": CHIME_EVENTS.get(e, e.replace("_", " ").title()), "tone": c.tone(e)} for e in c.chime_event_types]}


async def _chimes(ep, user, pw, refresh=True):
    h = await _host(ep, user, pw)
    ch = ep[4]
    if refresh:
        try:
            await h.get_state("GetDingDongList")
        except Exception as e:  # noqa: BLE001
            log.debug("GetDingDongList: %s", e)
        for cmd in ("GetDingDongCfg", "DingDongOpt"):
            try:
                await h.get_state(cmd)
            except Exception as e:  # noqa: BLE001
                log.debug("%s: %s", cmd, e)
    mine = [c for c in h.chime_list if c.channel in (ch, None) or ep[5]]
    try:
        bell = bool(h.is_doorbell(ch))
    except Exception:  # noqa: BLE001
        bell = None
    return {"chimes": [_chime_dict(c) for c in mine], "doorbell": bell}


def chimes(t) -> dict:
    return _call(t, _chimes, timeout=40)


async def _chime_set(ep, user, pw, chime_id: int, v: dict):
    h = await _host(ep, user, pw)
    c = h.chime(chime_id) if hasattr(h, "chime") else next((x for x in h.chime_list if x.dev_id == chime_id), None)
    if c is None:
        await _chimes(ep, user, pw)
        c = next((x for x in h.chime_list if x.dev_id == chime_id), None)
    if c is None:
        raise RuntimeError(f"chime {chime_id} not found")
    if "volume" in v or "led" in v:
        await c.set_option(volume=int(v["volume"]) if "volume" in v else None, led=bool(v["led"]) if "led" in v else None)
    if "tone" in v:
        await c.set_tone(str(v["event"]), int(v["tone"]))
    if "silent" in v:  # minutes; 0 = ring again
        await c.set_silent_time(int(float(v["silent"]) * 60))
        c.silent_time = int(float(v["silent"]) * 60)
    if "ring" in v:
        await c.play(int(v["ring"]))
    return _chime_dict(c)


def chime_set(t, chime_id: int, v: dict) -> dict:
    return _call(t, _chime_set, int(chime_id), dict(v), timeout=30)
