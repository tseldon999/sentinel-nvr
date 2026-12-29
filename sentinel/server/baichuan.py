"""Reolink devices: the one shared connection per NVR / camera, and Reolink's own protocol ("Baichuan", TCP 9000).

- Connections: one reolink_aio Host per device (the library behind Home Assistant's Reolink integration), used for
  everything: HTTP API commands (reolink.Session), controls, PTZ, chimes, talk and push events. See "connections".
- Push events: the device pushes motion, AI detections, doorbell presses and setting changes over Baichuan, so
  Sentinel doesn't have to poll the NVR's fragile web server.
- Two-way talk over Baichuan, straight to a camera or through an NVR whose hardware passes it on.
  The protocol follows neolink: TalkAbility (cmd 10), TalkConfig (201), audio blocks (202), TalkReset (11).
  Audio is IMA ADPCM in DVI-4 blocks, usually 16 kHz mono.

reolink_aio is asyncio-based; everything here runs on one private event loop thread so it can be called from
the server's async endpoints (await run_async(...)) and from plain threads (run(...)). Never call run() from
that loop itself.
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


def shutdown(timeout: float = 6):
    """Stop push events and log out of every device before Sentinel exits. Without this each restart leaves a
    login session open on the NVR until it expires (an hour); a few restarts fill its session table and even its
    own web page can't log in."""
    if not _hosts:
        return

    async def bye():
        await asyncio.gather(*[_drop(k) for k in list(_hosts)], return_exceptions=True)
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
# ONE reolink_aio Host per Reolink device (NVR or camera on its own IP), shared by everything in Sentinel:
# HTTP API reads and writes (reolink.Session), controls, PTZ, talk, chimes and push events. Reolink NVRs only have
# a few login sessions and a web server that handles about one request at a time; before 2.18.0 Sentinel opened
# three separate logins to the same NVR (its own HTTP client, PTZ's HTTP client and reolink_aio), with three sets
# of retries. reolink_aio sends HTTP requests one at a time, at most 35 commands per request, blacklists commands
# that hang the firmware and falls back to Baichuan when the web API refuses a command.
_hosts: dict[tuple, "Host"] = {}
_scanned: dict[tuple, float] = {}
_host_locks: dict[tuple, asyncio.Lock] = {}
_status: dict[tuple, dict] = {}
_subscribed: set[tuple] = set()
_changed: dict[tuple, float] = {}   # (host, channel) -> when the device last pushed a change for it
_events: dict[tuple, dict] = {}     # (host, channel) -> latest motion / AI / doorbell state from push events
_listeners: list = []               # fn(host, channel, kind, state) for doorbell presses and AI events
RESCAN_EVERY = 6 * 3600             # full capability scan; between scans the device pushes its changes


def endpoints(t: dict) -> dict:
    """Where controls and talk go for a Reolink target from reolink.target_for():
    {"control": (host, http_port, https, bc_port, channel, direct), "talk": same}."""
    bc_port = int(t.get("bc_port") or 9000)
    direct = (t.get("direct") or "").strip()
    # _bc_only: the HTTP API was refused, so let reolink_aio work over Baichuan alone.
    nvr = (t["host"], int(t.get("port") or 80), bool(t.get("https")), bc_port, int(t.get("channel") or 0), bool(t.get("_bc_only")))
    if direct:
        d = (direct, 80, False, bc_port, 0, True)
        return {"control": d, "talk": d}
    # Talk goes through the NVR too: RLN8/16-410 hardware H3MB18, N2MB02, N3MB01, N6MB01, N7MB01, RLN36 and RLN12W
    # pass it to cameras on their PoE ports; older boards don't (check_talk says so).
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


def _key(ep: tuple, user: str) -> tuple:
    # One per device and login. A Baichuan-only connection (HTTP API off or broken) is kept apart: it scans the
    # device over Baichuan, which a normal connection whose HTTP API is dead can't.
    return (ep[0], user, bool(ep[5]))


def _st(key: tuple, **kw) -> dict:
    s = _status.setdefault(key, {"host": key[0], "user": key[1], "baichuan_only": key[2], "state": "starting",
                                 "error": "", "since": time.time()})
    if "state" in kw and kw["state"] != s.get("state"):
        s["since"] = time.time()
    s.update(kw)
    return s


def mark(ep: tuple, user: str, ok: bool, error: str = "", degraded: bool = False):
    """Record how the last request to a device went (shown on the Reolink plugin page)."""
    key = _key(ep, user)
    if ok:
        _st(key, state="ok", error="", last_ok=time.time())
    else:
        _st(key, state="degraded" if degraded else "down", error=error[:300], last_error=time.time())


async def _host(ep: tuple, user: str, pw: str, full: bool = True, login: bool = True) -> "Host":
    """The shared Host for a device, logged in over Baichuan (login=True) and with its capabilities read
    (full=True; done once, then every RESCAN_EVERY or after a failure)."""
    if not AVAILABLE:
        raise RuntimeError("Reolink support needs the reolink_aio package (pip install reolink_aio)")
    host, port, https, bc_port, _ch, direct = ep
    key = _key(ep, user)
    bad = _bad_login.get((key, pw))
    if bad and time.time() - bad < LOCKOUT_WAIT:
        _st(key, state="auth", error=f"Username or password rejected (user \"{user}\")")
        raise RuntimeError(f"the camera rejected the username or password a moment ago (user \"{user}\"). Not trying again "
                           f"for {int(LOCKOUT_WAIT - (time.time() - bad))} s so the camera doesn't lock the account")
    lock = _host_locks.setdefault(key, asyncio.Lock())
    async with lock:
        h = _hosts.get(key)
        if h is not None and getattr(h, "_sentinel_pw", pw) != pw:  # password changed in settings
            await _drop(key)
            h = None
        if h is None:
            # A camera on its own IP: start on Baichuan only (like camera.ui), reolink_aio switches to HTTP by
            # itself if the camera has it turned on. Through an NVR: HTTP + Baichuan.
            h = Host(host, user, pw, port=None if direct else port, use_https=None if direct else https,
                     bc_port=bc_port, bc_only=direct, timeout=15)
            h._sentinel_pw = pw
            _hosts[key] = h
            _st(key, state="starting")
        if login and not h.baichuan._logged_in:
            try:
                await h.baichuan.login()
            except Exception as e:
                if _is_cred_error(e):
                    _bad_login[(key, pw)] = time.time()
                    _st(key, state="auth", error=err_text(e))
                else:
                    _st(key, state="down", error=err_text(e))
                if "not allowing another attempt" not in str(e):
                    await _drop(key)  # don't leave a half-open session on the device: NVRs only allow a few
                raise
        if not full or time.time() - _scanned.get(key, 0) < RESCAN_EVERY:
            return h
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
                _st(key, state="auth", error=err_text(e))
            else:
                _st(key, state="degraded" if h.baichuan._logged_in else "down", error=f"Capability scan failed: {err_text(e)}")
            raise
        _scanned[key] = time.time()
        _scan_failed.pop(key, None)
        try:
            _st(key, state="ok", error="", name=h.nvr_name, model=h.model, firmware=h.sw_version, is_nvr=h.is_nvr,
                channels=[{"channel": c, "name": h.camera_name(c), "online": h.camera_online(c), "model": h.camera_model(c)}
                          for c in h.channels])
        except Exception:  # noqa: BLE001 - only for the status page
            _st(key, state="ok", error="")
        await _subscribe(key, h)
        return h


async def _drop(key: tuple):
    h = _hosts.pop(key, None)
    _scanned.pop(key, None)
    _subscribed.discard(key)
    if h is None:
        return
    try:
        h.baichuan.unregister_callback("sentinel")
        await h.baichuan.unsubscribe_events()
    except Exception:  # noqa: BLE001
        pass
    try:
        await asyncio.wait_for(h.logout(), 4)
    except Exception:  # noqa: BLE001
        pass


# ---------------------------------------------------------------------------------------------- push events
async def _subscribe(key: tuple, h):
    """Ask the device to push its events and changes over the Baichuan connection (cmd 31): motion, AI
    detections, doorbell presses, light/siren/IR/PTZ changes, cameras going on/offline, for every channel."""
    if key in _subscribed:
        return
    try:
        for ch in h.channels:
            h.baichuan.register_callback("sentinel", lambda k=key, c=ch: _on_push(k, c), None, ch)
            h.baichuan.register_callback("sentinel", lambda k=key, c=ch, hh=h: _on_alarm(k, c, hh), 33, ch)
        await h.baichuan.subscribe_events()
        _subscribed.add(key)
        _st(key, subscribed=True)
        log.info("Reolink %s: subscribed to push events (%d channels)", key[0], len(h.channels))
    except Exception as e:  # noqa: BLE001
        _st(key, subscribed=False)
        log.info("Reolink %s: push events unavailable (%s); controls still work", key[0], err_text(e))


def _on_push(key: tuple, ch: int):
    _changed[(key[0], ch)] = time.time()
    _st(key, last_push=time.time())


def _on_alarm(key: tuple, ch: int, h):
    try:
        ai = {t: bool(h.ai_detected(ch, t)) for t in h.ai_supported_types(ch)}
    except Exception:  # noqa: BLE001
        ai = {}
    now = {"motion": bool(h.motion_detected(ch)), "visitor": bool(h.visitor_detected(ch)), "ai": ai, "at": time.time()}
    prev = _events.get((key[0], ch)) or {"motion": False, "visitor": False, "ai": {}}
    _events[(key[0], ch)] = now
    changes = []
    if now["visitor"] and not prev.get("visitor"):
        changes.append(("visitor", True))
    for t, on in ai.items():
        if on and not prev["ai"].get(t):
            changes.append((t, True))
    for kind, state in changes:
        for fn in list(_listeners):
            # Listeners write to the database and send pushes: keep them off the Baichuan event loop.
            threading.Thread(target=_safe_call, args=(fn, key[0], ch, kind, state), daemon=True).start()


def _safe_call(fn, *a):
    try:
        fn(*a)
    except Exception as e:  # noqa: BLE001
        log.warning("Reolink event listener failed: %s", e)


def add_listener(fn):
    """fn(host, channel, kind, state): kind is "visitor" (doorbell pressed) or an AI type (people, vehicle,
    dog_cat, face, package...). Called when it starts."""
    _listeners.append(fn)


def changed_since(host: str, ch: int, since: float) -> bool:
    """Whether the device pushed a change for this channel after `since` (so cached state is out of date)."""
    return _changed.get((host, ch), 0) > since


def pushing(host: str) -> bool:
    """Whether Sentinel is subscribed to this device's push events."""
    return any(k[0] == host for k in _subscribed)


def events(host: str, ch: int) -> dict | None:
    return _events.get((host, ch))


def connect(t: dict, timeout: float = 90) -> None:
    """Open the shared connection for a target now: log in, read capabilities, subscribe to events."""
    ep = endpoints(t)["control"]
    run(_host(ep, *creds(t, ep)), timeout=timeout)


def devices() -> list[dict]:
    """Every Reolink connection Sentinel holds, for the Reolink plugin page."""
    out = []
    for key, s in _status.items():
        d = dict(s)
        d["connected"] = key in _hosts
        d["events"] = key in _subscribed
        h = _hosts.get(key)
        if h is not None:
            try:
                d["events_active"] = bool(h.baichuan.events_active)
            except Exception:  # noqa: BLE001
                pass
        out.append(d)
    return sorted(out, key=lambda d: (d["host"], d["baichuan_only"]))


# ---------------------------------------------------------------------------------------------- HTTP API
async def _http(ep, user, pw, cmds: list[dict]) -> list[dict]:
    """Commands to the device's HTTP API over the shared Host (one request at a time, reolink_aio's retries)."""
    h = await _host(ep, user, pw, full=False, login=False)
    body = [{"action": 0, **c} for c in cmds]
    return await h.send(body, {"cmd": cmds[0]["cmd"]}, expected_response_type="json")


async def _snap(ep, user, pw, channel: int) -> bytes:
    import secrets
    h = await _host(ep, user, pw, full=False, login=False)
    return await h.send([{"cmd": "Snap", "action": 0, "param": {"channel": channel}}],
                        {"cmd": "Snap", "channel": channel, "rs": secrets.token_hex(4)}, expected_response_type="image/jpeg")


async def _http_login(ep, user, pw):
    h = await _host(ep, user, pw, full=False, login=False)
    await h.login()


def http(ep: tuple, user: str, pw: str, cmds: list[dict], timeout: float = 45) -> list[dict]:
    return run(_http(ep, user, pw, cmds), timeout=timeout)


def snap(ep: tuple, user: str, pw: str, channel: int, timeout: float = 20) -> bytes:
    return run(_snap(ep, user, pw, channel), timeout=timeout)


def http_login(ep: tuple, user: str, pw: str, timeout: float = 30) -> None:
    run(_http_login(ep, user, pw), timeout=timeout)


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


async def _reboot(ep, user, pw):
    h = await _host(ep, user, pw, full=True)
    if getattr(h, "is_nvr", False) or len(getattr(h, "channels", []) or []) > 1:
        raise RuntimeError(f"{h.nvr_name or ep[0]} is an NVR; not rebooting it (that would take every camera on it down)")
    await h.baichuan.reboot()
    await _drop(_key(ep, user))  # the device is going away: open a fresh connection when it's back


def reboot(t: dict) -> None:
    """Reboot a single Reolink camera over Baichuan (works when its web server is hung). Raises for an NVR."""
    ep = endpoints(t)["control"]
    run(_reboot(ep, *creds(t, ep)), timeout=60)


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
    mark(ep, creds(t, ep)[0], True)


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

    def __init__(self, h, ch: int, ability: dict, variant: dict | None = None):
        self.h, self.ch, self.a = h, ch, ability
        self.enc = AdpcmEncoder(ability["length"] // 2)
        self.mess_id = None
        self.until = 0.0  # when the camera will have played everything sent so far
        self.closed = False
        # How the audio is framed. Cameras differ (firmware with full AES wants the audio encrypted too); the talk
        # test tries each and the working one is remembered per camera (_talk_variant).
        self.v = {"enc": False, "ch0": False, "per_msg": 1, **(variant or {})}
        self.trace: list[str] | None = None
        self.frames = 0
        self.queue: list[bytes] = []

    @property
    def ch_id(self) -> int:
        return self.ch if self.v["ch0"] else self.ch + 1

    async def start(self):
        bc = self.h.baichuan
        body = config_xml(self.ch, self.a)
        try:
            r = await bc.send(TALK_CONFIG, extension=_EXT.format(ch=self.ch), body=body, ch_id=self.ch_id, retry=1)
        except Exception as e:
            if "422" not in str(e):
                raise
            # Someone else is talking, or an earlier session never ended: reset and retry like the Reolink app.
            self._t(f"config refused ({e}); resetting")
            await self.reset()
            r = await bc.send(TALK_CONFIG, extension=_EXT.format(ch=self.ch), body=body, ch_id=self.ch_id, retry=1)
        self._t(f"config accepted{': ' + r[:160] if r else ''}")
        self.mess_id = (bc._mess_id + 1) % 16777216

    def _t(self, msg: str):
        if self.trace is not None and len(self.trace) < 60:
            self.trace.append(msg)

    async def reset(self):
        try:
            await self.h.baichuan.send(TALK_RESET, extension=_EXT.format(ch=self.ch), ch_id=self.ch_id, retry=1)
        except Exception as e:
            log.debug("talk reset: %s", e)

    async def send_pcm(self, pcm: bytes, flush: bool = False):
        rate = self.a["rate"]
        self.queue += [media_frame(b) for b in self.enc.feed(pcm, flush)]
        n = self.v["per_msg"]
        while len(self.queue) >= n or (flush and self.queue):
            chunk, self.queue = self.queue[:n], self.queue[n:]
            now = time.monotonic()
            # Don't run more than ~0.5 s ahead of the camera, or it drops audio.
            if self.until - now > 0.5:
                await asyncio.sleep(self.until - now - 0.4)
            payload = b"".join(chunk)
            bc = self.h.baichuan
            ext = _EXT_BIN.format(ch=self.ch)
            if self.v["enc"]:
                ext = ext.replace("<binaryData>1</binaryData>", f"<binaryData>1</binaryData>\n<encryptLen>{len(payload)}</encryptLen>")
                payload = bc._aes_encrypt(payload)
            t0 = time.monotonic()
            r = await bc.send(TALK_DATA, extension=ext, payload=payload, ch_id=self.ch_id, mess_id=self.mess_id, retry=1)
            self.frames += len(chunk)
            if self.frames <= 3 * n or self.frames % 40 == 0:
                self._t(f"audio {self.frames} blocks sent, camera answered in {int((time.monotonic() - t0) * 1000)} ms{': ' + r[:120] if r else ' (200 OK)'}")
            self.until = max(self.until, time.monotonic()) + len(chunk) * self.enc.samples / rate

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


_talk_variant: dict[str, dict] = {}  # host:channel -> framing that worked in a talk test


async def _open(ep, user, pw, variant: dict | None = None, trace: list | None = None) -> TalkSession:
    a = await _ability(ep, user, pw)
    if not a:
        raise RuntimeError("The camera says it can't do two-way talk")
    if a["type"] != "adpcm":
        raise RuntimeError(f"The camera wants {a['type']} audio for talk; Sentinel only sends ADPCM")
    if trace is not None:
        trace.append(f"ability: {a}")
    s = TalkSession(await _host(ep, user, pw, full=False), ep[4], a, variant or _talk_variant.get(f"{ep[0]}:{ep[4]}"))
    s.trace = trace
    await s.start()
    return s


def _tone(rate: int, seconds: float = 1.6) -> bytes:
    """A friendly two-note chime as 16-bit PCM, for the talk test."""
    import math
    out = bytearray()
    n = int(rate * seconds)
    for i in range(n):
        t = i / rate
        f = 660 if t < seconds / 2 else 880
        env = min(1.0, t * 20, (seconds - t) * 20) * (0.9 if t < seconds / 2 else 1.0)
        out += struct.pack("<h", int(14000 * env * math.sin(2 * math.pi * f * t)))
    return bytes(out)


VARIANTS = {
    "a": {"enc": False, "ch0": False, "per_msg": 1},
    "b": {"enc": True, "ch0": False, "per_msg": 1},
    "c": {"enc": False, "ch0": False, "per_msg": 4},
    "d": {"enc": True, "ch0": False, "per_msg": 4},
    "e": {"enc": False, "ch0": True, "per_msg": 1},
}


async def _test(ep, user, pw, variant: dict, trace: list):
    s = await _open(ep, user, pw, variant, trace)
    try:
        pcm = _tone(s.a["rate"])
        step = s.a["rate"] // 10 * 2  # 0.1 s at a time, like a microphone
        for i in range(0, len(pcm), step):
            await s.send_pcm(pcm[i:i + step])
    finally:
        await s.close()
    trace.append(f"done: {s.frames} blocks ({s.frames * s.enc.samples / s.a['rate']:.1f} s of audio)")


async def talk_test(t: dict, name: str) -> dict:
    """Play a short chime on the camera with one way of framing the audio. Returns what the camera answered."""
    ep = talk_target(t)
    v = VARIANTS[name]
    trace: list[str] = [f"target {ep[0]} channel {ep[4]} ({'camera' if ep[5] else 'through NVR'}), variant {name} {v}"]
    try:
        await run_async(_test(ep, *creds(t, ep), v, trace), timeout=40)
        ok = True
    except Exception as e:  # noqa: BLE001
        trace.append(f"failed: {err_text(e) if not isinstance(e, asyncio.TimeoutError) else 'timed out'}")
        ok = False
    return {"ok": ok, "trace": trace}


def remember_variant(t: dict, name: str):
    ep = talk_target(t)
    _talk_variant[f"{ep[0]}:{ep[4]}"] = VARIANTS[name]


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
            msg = ("The NVR says this channel can't do two-way talk. Either the camera has no speaker, or the NVR's "
                   "hardware doesn't pass talk to cameras on its PoE ports (RLN8/16-410 boards H3MB02 and H3MB16 "
                   "don't; H3MB18, N2MB02, N3MB01, N6MB01 and N7MB01 do, on current firmware). If the camera also has "
                   "its own IP on your network, put that IP in Camera IP for direct connection.")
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


# ---------------------------------------------------------------------------------------------- capabilities
# Every control a camera (or NVR channel) has, asked from the device itself through reolink_aio: the capability
# scan (get_host_data) says what each channel supports, get_states reads the current values. The list of controls
# and how to read/change each one is reolink_caps.CAPS (the same calls Home Assistant's Reolink integration makes).
CAPS_REFRESH = 30          # at most one state read per device this often, shared by all its channels
_states_at: dict[tuple, float] = {}
_states_locks: dict[tuple, asyncio.Lock] = {}

GROUPS = [
    ("PTZ", r"ptz|guard|gaurd|zoom|auto_track|focus|calibrat|patrol"),
    ("Doorbell", r"quick_reply|doorbell|visitor|hardwired_chime|buzzer|hub_.*ringtone"),
    ("Lights", r"floodlight|status_led|ir_|infra|spotlight|led"),
    ("Sound", r"siren|volume|record_audio|noise|cry"),
    ("Detection", r"sensitiv|motion|pir|_delay|ai_|tamper|person_type|vehicle_type|animal_type"),
    ("Image", r"day_night|hdr|exposure|flicker|binning|image_|privacy"),
    ("Recording & alerts", r"record|email|ftp|push|frame_rate|bit_rate|encoding|post_rec"),
    ("Device", r"reboot|battery|wifi|work_mode|firmware"),
]
_OPTION_WORDS = {"auto": "Auto", "off": "Off", "on": "On"}


def _arity(fn) -> int:
    import inspect
    try:
        return len(inspect.signature(fn).parameters)
    except (TypeError, ValueError):
        return 0


def _cl(fn, base: list, *extra):
    """Call a capability lambda with as many of (api, channel, sub_channel) as it takes, then the extra args."""
    n = _arity(fn) - len(extra)
    return fn(*base[:max(0, n)], *extra)


async def _maybe(x):
    return await x if asyncio.iscoroutine(x) or isinstance(x, asyncio.Future) else x


def _cap_group(c: dict) -> str:
    k = c["key"]
    if c["platform"] == "sensor":
        return "Status"
    for g, rx in GROUPS:
        if re.search(rx, k):
            return g
    return "Other"


def _caps_for(h, ch: int, own_device: bool) -> list[tuple[str, dict, list, str | None]]:
    """(id, cap, call base, sub-device name) for every capability this channel has."""
    from .reolink_caps import CAPS
    out, seen = [], set()
    for c in CAPS:
        bases = []
        if c["kind"] == "channel":
            bases = [([h, ch, None], f"{c['platform']}.{c['key']}", None)]
        elif c["kind"] == "host" and own_device:
            bases = [([h], f"host.{c['platform']}.{c['key']}", None)]
        elif c["kind"] == "chime":
            for chime in (h.chime_list or []):
                if getattr(chime, "channel", None) == ch:
                    bases.append(([chime], f"chime{chime.dev_id}.{c['platform']}.{c['key']}", getattr(chime, "name", None) or "Chime"))
        for base, cid, sub in bases:
            if cid in seen:
                continue
            try:
                ok = _cl(c["supported"], base) if "supported" in c else True
            except Exception:  # noqa: BLE001 - a capability the library can't evaluate for this device
                ok = False
            if ok:
                seen.add(cid)
                out.append((cid, c, base, sub))
    return out


def _describe(h, ch: int, own_device: bool) -> list[dict]:
    items = []
    for cid, c, base, sub in _caps_for(h, ch, own_device):
        plat = c["platform"]
        from .hass import _nice
        it = {"id": cid, "domain": plat, "name": _nice(c["label"]), "group": "Chime" if sub else _cap_group(c), "sub": sub,
              "available": True, "advanced": c.get("entity_registry_enabled_default") is False,
              "category": c.get("entity_category")}
        try:
            if plat == "light":
                it["state"] = "on" if _cl(c["is_on_fn"], base) else "off"
                if "get_brightness_fn" in c:
                    b = _cl(c["get_brightness_fn"], base)
                    it["brightness"] = b
            elif plat == "siren":
                try:
                    it["state"] = "on" if h.baichuan.siren_state(ch) else "off"
                except Exception:  # noqa: BLE001
                    it["state"] = "off"
            elif plat == "button":
                it["state"] = "unknown"
            elif "value" in c:
                v = _cl(c["value"], base)
                if plat == "switch":
                    it["state"] = "on" if v else "off"
                else:
                    it["state"] = v if v is None or isinstance(v, (int, float, str, bool)) else str(v)
            else:
                it["state"] = None
            if plat == "select":
                opts = c.get("get_options")
                opts = _cl(opts, base) if callable(opts) else (opts or [])
                it["options"] = [str(o) for o in opts]
                st = c.get("states") or {}
                it["labels"] = {o: st.get(o) or st.get(str(o).lower()) or _OPTION_WORDS.get(str(o).lower()) or str(o).replace("_", " ").capitalize()
                                for o in it["options"]}
            elif plat == "number":
                lo = _cl(c["get_min_value"], base) if "get_min_value" in c else c.get("native_min_value", 0)
                hi = _cl(c["get_max_value"], base) if "get_max_value" in c else c.get("native_max_value", 100)
                it.update(min=lo, max=hi, step=c.get("native_step", 1), unit=c.get("native_unit_of_measurement"))
            elif plat == "sensor":
                it["unit"] = c.get("native_unit_of_measurement")
        except Exception as e:  # noqa: BLE001 - the device didn't report this value
            it["available"], it["state"] = False, None
            it["error"] = str(e)[:120]
        items.append(it)
    order = ["Lights", "Sound", "Doorbell", "Chime", "PTZ", "Image", "Detection", "Recording & alerts", "Device", "Other", "Status"]
    items.sort(key=lambda x: (order.index(x["group"]) if x["group"] in order else 99, x["advanced"], x["name"].lower()))
    return items


async def _caps(ep, user, pw, fresh: bool) -> dict:
    h = await _host(ep, user, pw)
    key = _key(ep, user)
    lock = _states_locks.setdefault(key, asyncio.Lock())
    async with lock:
        if fresh or time.time() - _states_at.get(key, 0) > CAPS_REFRESH:
            try:
                await h.get_states()
            except Exception as e:  # noqa: BLE001 - keep what we know; say why the values may be old
                log.info("Reolink %s: reading states failed: %s", ep[0], err_text(e))
            _states_at[key] = time.time()
    ch = ep[4]
    own = bool(ep[5]) or not h.is_nvr
    presets = {}
    try:
        presets = h.ptz_presets(ch) if h.supported(ch, "ptz_presets") else {}
    except Exception:  # noqa: BLE001
        pass
    return {"capabilities": _describe(h, ch, own), "presets": [{"id": v, "name": k} for k, v in presets.items()],
            "device": {"name": h.camera_name(ch), "model": h.camera_model(ch), "channel": None if own else ch,
                       "host": ep[0], "nvr": None if own else h.nvr_name}}


def capabilities(t: dict, fresh: bool = False) -> dict:
    ep = endpoints(t)["control"]
    try:
        return run(_caps(ep, *creds(t, ep), fresh), timeout=45)
    except Exception as e:
        raise RuntimeError(err_text(e)) from e


async def _cap_set(ep, user, pw, cid: str, value):
    h = await _host(ep, user, pw)
    ch = ep[4]
    own = bool(ep[5]) or not h.is_nvr
    found = next(((c, base) for i, c, base, _ in _caps_for(h, ch, own) if i == cid), None)
    if not found:
        raise RuntimeError(f"this camera doesn't have {cid}")
    c, base = found
    plat = c["platform"]
    on = value in (True, "on", 1, "1", "true")
    if plat == "button":
        await _maybe(_cl(c["method"], base))
    elif plat == "switch":
        await _maybe(_cl(c["method"], base, on))
    elif plat == "select":
        await _maybe(_cl(c["method"], base, str(value)))
    elif plat == "number":
        v = float(value)
        await _maybe(_cl(c["method"], base, int(v) if v.is_integer() else v))
    elif plat == "light":
        v = value if isinstance(value, dict) else {"on": on}
        bright = v.get("brightness")
        state = v.get("on", True) if bright is None else True
        await _maybe(_cl(c["turn_on_off_fn"], base, bool(state), None if bright is None else max(0, min(100, int(bright)))))
    elif plat == "siren":
        target = None if c["kind"] == "host" else ch
        if isinstance(value, dict) and value.get("duration"):
            await h.set_siren(target, True, int(value["duration"]))
        else:
            await h.set_siren(target, on, None)
    else:
        raise RuntimeError(f"{c['label']} can only be read")


def capability_set(t: dict, cid: str, value) -> None:
    ep = endpoints(t)["control"]
    try:
        run(_cap_set(ep, *creds(t, ep), cid, value), timeout=25)
    except Exception as e:
        raise RuntimeError(err_text(e)) from e
