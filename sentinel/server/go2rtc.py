"""Supervises a bundled go2rtc process for low-latency live view (WebRTC / MSE), restreaming and two-way talk.

Each camera gets two go2rtc streams:
  <id>      main stream (+ a talk source when two-way audio is configured)
  <id>_sub  detect/sub stream
When restreaming is on, Sentinel's recorder and detector read from go2rtc (rtsp://127.0.0.1:8554/<id>) so each
camera only gets one connection per stream - Reolink cameras in particular dislike many parallel RTSP clients.
"""
from __future__ import annotations

import logging
import os
import shutil
import subprocess
import threading
import time

import yaml

from .config import _expand_env
from .util import die_with_parent

log = logging.getLogger("sentinel.go2rtc")


class Go2RTC:
    def __init__(self, cfg, storage: str):
        self.cfg = cfg
        self.g = cfg.go2rtc
        self.path = self.g.get("path") or shutil.which("go2rtc") or "/opt/sentinel/bin/go2rtc"
        self.storage = storage
        self.conf_path = os.path.join(storage, "go2rtc.yaml")
        self.proc: subprocess.Popen | None = None
        self.running = False
        self.healthy = False
        self.restarts = 0
        self.refused: set[str] = set()  # cameras whose streams go2rtc wouldn't take: they use their camera directly
        self._bad_since = 0.0
        self.available = os.path.exists(self.path) and os.access(self.path, os.X_OK)

    @property
    def api(self) -> str:
        return f"http://127.0.0.1:{self.g['api_port']}"

    @property
    def shared(self) -> bool:
        """Restreams offered on the network (password protected), e.g. for Home Assistant's camera entities."""
        return bool(self.g.get("share_rtsp"))

    def rtsp_password(self) -> str:
        p = os.path.join(self.storage, ".rtsp_password")
        try:
            return open(p).read().strip()
        except OSError:
            import secrets
            pw = secrets.token_urlsafe(18)
            fd = os.open(p, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "w") as f:
                f.write(pw)
            return pw

    def _auth(self) -> str:
        return f"sentinel:{self.rtsp_password()}@" if self.shared else ""

    def rtsp(self, stream: str) -> str:
        return f"rtsp://{self._auth()}127.0.0.1:{self.g['rtsp_port']}/{stream}"

    def shared_rtsp(self, stream: str, host: str) -> str | None:
        """The restream address another machine on the LAN can open, or None when sharing is off."""
        return f"rtsp://{self._auth()}{host}:{self.g['rtsp_port']}/{stream}" if self.shared else None

    # ------------------------------------------------------------------ config
    def build_config(self) -> dict:
        streams = {}
        for cid, c in self.cfg.cameras.items():
            if not c.enabled:
                continue
            flv = reolink_flv(c, self.storage)
            main = []
            if flv and flv["main"]:
                main.append(f"ffmpeg:{flv['main']}#video=copy#audio=copy")  # most reliable for Reolink (H.264 <= 5MP)
            main.append(_tag(c.live_url or c.record_url, "#backchannel=0"))  # RTSP (and fallback if FLV fails)
            if c.talk == "rtsp":
                # A separate RTSP connection used only for two-way audio; go2rtc opens it while you talk.
                main.append(c.talk_url or _sub_variant(c.record_url))
            elif c.talk == "exec" and c.talk_exec:
                main.append(f"exec:{c.talk_exec}#backchannel=1")
            main.append(f"ffmpeg:{cid}#audio=opus")  # browser-friendly audio for WebRTC
            streams[cid] = main
            sub = []
            if flv and flv["sub"]:
                sub.append(f"ffmpeg:{flv['sub']}#video=copy")
            sub.append(_tag(c.detect_url, "#backchannel=0"))
            streams[f"{cid}_sub"] = sub
        conf = {
            "api": {"listen": f"127.0.0.1:{self.g['api_port']}", "origin": "*"},
            "rtsp": ({"listen": f":{self.g['rtsp_port']}", "username": "sentinel", "password": self.rtsp_password()}
                     if self.shared else {"listen": f"127.0.0.1:{self.g['rtsp_port']}"}),
            "webrtc": {"listen": f":{self.g['webrtc_port']}"},
            "log": {"level": "warn"},
            "streams": streams,
        }
        if self.g.get("candidates"):
            conf["webrtc"]["candidates"] = list(self.g["candidates"])
        return _expand_env(conf)

    # ------------------------------------------------------------------ process
    def start(self):
        if not self.available:
            log.warning("go2rtc binary not found at %s: live view falls back to snapshots, talk disabled", self.path)
            return
        subprocess.run(["pkill", "-f", self.conf_path], capture_output=True)  # stale instance from a crash
        time.sleep(0.3)
        self.running = True
        threading.Thread(target=self._run, name="go2rtc", daemon=True).start()
        for _ in range(50):  # wait up to 5s so cameras can use the restream immediately
            if self.healthy:
                break
            time.sleep(0.1)

    def reload(self):
        """Rewrite the config and restart go2rtc. Drops every camera's streams: prefer update_camera()."""
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()

    def update_camera(self, cid: str) -> bool:
        """Swap one camera's streams in the running go2rtc through its API, leaving every other camera's streams
        (and the NVR sessions behind them) alone. Streams of cameras that no longer exist are removed too.
        Falls back to a full reload if go2rtc isn't up or the API refuses."""
        import httpx
        if not (self.proc and self.proc.poll() is None and self.healthy):
            self.reload()
            return False
        try:
            conf = self.build_config()
            want = conf["streams"]
            with open(self.conf_path, "w") as f:  # so a later restart starts from the same streams
                yaml.safe_dump(conf, f, sort_keys=False)
            os.chmod(self.conf_path, 0o600)
            failed = []
            with httpx.Client(base_url=self.api, timeout=5) as h:
                have = h.get("/api/streams").json() or {}
                for name in have:
                    if name not in want:
                        h.delete("/api/streams", params={"src": name})
                for name in (cid, f"{cid}_sub"):
                    if name in have:
                        h.delete("/api/streams", params={"src": name})
                    if name in want:
                        params = [("name", name)] + [("src", s) for s in want[name] if s]
                        r = h.put("/api/streams", params=params)
                        if r.status_code >= 400:  # go2rtc's other way of adding a stream
                            r = h.patch("/api/streams", params=params)
                        if r.status_code >= 400:
                            failed.append(f"{name}: HTTP {r.status_code} {r.text.strip()[:200] or '(no reason given)'}")
            if failed:
                # Never restart go2rtc for this: a restart drops every camera's streams, and twice a restarted go2rtc
                # didn't come back (every camera offline until Sentinel restarted). This camera uses its streams
                # directly until go2rtc next restarts; the others carry on.
                self.refused.add(cid)
                log.warning("go2rtc wouldn't take %s's streams (%s); it connects to the camera directly until go2rtc "
                            "restarts, the other cameras are unaffected", cid, "; ".join(failed))
            else:
                self.refused.discard(cid)
                log.info("updated streams for %s without restarting the others", cid)
            return True
        except Exception as e:  # noqa: BLE001 - go2rtc's API didn't answer: the health check restarts it if it stays down
            self.refused.add(cid)
            log.warning("couldn't reach go2rtc to update %s's streams (%s); it connects to the camera directly for now", cid, e)
            return True

    def stop(self):
        self.running = False
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(5)
            except subprocess.TimeoutExpired:
                self.proc.kill()

    def _run(self):
        while self.running:
            try:
                with open(self.conf_path, "w") as f:
                    yaml.safe_dump(self.build_config(), f, sort_keys=False)
                os.chmod(self.conf_path, 0o600)
                self._clear_port()
                # go2rtc writes its log to stdout: keep both, so the reason it fails shows in Sentinel's log
                self.proc = subprocess.Popen([self.path, "-config", self.conf_path], stdout=subprocess.PIPE,
                                             stderr=subprocess.PIPE, preexec_fn=die_with_parent)
                self.refused.clear()  # a fresh go2rtc has every camera's streams from its config
                started = time.time()
                for pipe in (self.proc.stdout, self.proc.stderr):
                    threading.Thread(target=self._log, args=(pipe,), daemon=True).start()
                threading.Thread(target=self._health, args=(self.proc,), daemon=True).start()
                code = self.proc.wait()
                self.healthy = False
                if self.running and time.time() - started < 15:
                    log.warning("go2rtc stopped %.0f s after starting (exit code %s); starting it again", time.time() - started, code)
            except Exception:  # noqa: BLE001 - this loop must never die, or live view and every restream stay down
                self.healthy = False
                log.exception("couldn't start go2rtc; trying again")
            if self.running:
                self.restarts += 1
                time.sleep(2)

    def _clear_port(self):
        """An old go2rtc still holding the ports makes the new one start without its API (it doesn't exit, it just
        can't be used): stop any leftover instance of ours and wait for the API port to be free."""
        import socket
        subprocess.run(["pkill", "-f", self.conf_path], capture_output=True)
        for _ in range(50):
            with socket.socket() as s:
                s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                try:
                    s.bind(("127.0.0.1", int(self.g["api_port"])))
                    return
                except OSError:
                    time.sleep(0.1)
        log.warning("go2rtc's port %s is still in use; starting it anyway", self.g["api_port"])

    def _log(self, pipe):
        for line in pipe:
            msg = line.decode(errors="replace").strip()
            if not msg:
                continue
            # go2rtc lines look like "17:21:30.119 WRN [rtsp] …": keep its level.
            parts = msg.split(" ", 2)
            lvl = {"TRC": 10, "DBG": 10, "INF": 20, "WRN": 30, "ERR": 40, "FTL": 50}.get(parts[1] if len(parts) > 2 else "", 20)
            log.log(lvl, "%s", (parts[2] if len(parts) > 2 and lvl else msg)[:300])

    def _health(self, proc):
        import httpx
        while proc.poll() is None:
            try:
                self.healthy = httpx.get(self.api + "/api", timeout=2).status_code == 200
            except httpx.HTTPError:
                self.healthy = False
            if self.healthy:
                self._bad_since = 0.0
            else:
                self._bad_since = self._bad_since or time.time()
                if time.time() - self._bad_since > 60:
                    # running but not answering for a minute: restart it rather than leave every camera without it
                    log.warning("go2rtc hasn't answered for a minute; restarting it")
                    self._bad_since = 0.0
                    proc.terminate()
                    return
            time.sleep(5 if self.healthy else 0.5)


def _sub_variant(url: str) -> str:
    """Reolink talk works on the light sub stream: Preview_NN_main -> Preview_NN_sub."""
    return url.replace("_main", "_sub") if url and "Preview_" in url else url


def _reolink_codecs(t: dict, cache_path: str) -> dict:
    """Main-stream codec and size for a Reolink camera/NVR channel (asked once, then cached)."""
    import json
    key = f"{t['host']}:{t['port']}:{t['channel']}"
    try:
        cache = json.load(open(cache_path))
    except (OSError, ValueError):
        cache = {}
    if key in cache:
        return cache[key]
    info = {}
    try:
        from .reolink import Session
        s = Session.get(t["host"], t["port"], t.get("https", False), t["username"], t["password"])
        enc = s.one("GetEnc", {"channel": t["channel"]}).get("Enc", {}).get("mainStream", {})
        w, _, hgt = str(enc.get("size", "")).partition("*")
        info = {"codec": (enc.get("vType") or "").lower(), "width": int(w or 0), "height": int(hgt or 0)}
        cache[key] = info
        os.makedirs(os.path.dirname(cache_path), exist_ok=True)
        json.dump(cache, open(cache_path, "w"))
    except Exception as e:  # noqa: BLE001 - unknown: stay on RTSP for the main stream
        log.info("Reolink %s: couldn't read stream codec (%s); main stream stays on RTSP", key, e)
    return info


def reolink_flv(c, storage: str) -> dict | None:
    """HTTP-FLV URLs for a Reolink camera or NVR channel (more reliable than Reolink's RTSP).
    stream_type: auto (sub always FLV, main FLV when H.264 <= 5MP), flv (both), rtsp (off)."""
    from urllib.parse import quote
    mode = (getattr(c, "stream_type", None) or "auto").lower()
    if mode != "flv":
        # Automatic = RTSP. Seen on a real Reolink NVR: whenever Sentinel pulled the detection streams over
        # HTTP-FLV, the NVR's web server fell over (HTTP 502, its own web login failing) until Sentinel stopped;
        # on RTSP all channels ran steadily. FLV stays available per camera ("HTTP-FLV").
        return None
    try:
        from .reolink import target_for
        t = target_for(c)
    except Exception:  # noqa: BLE001
        t = None
    if not t or "Preview_" not in (c.record_url or "") + (c.detect_url or ""):
        return None
    scheme = "https" if t.get("https") else "http"
    port = "" if (t["port"] == 80 and scheme == "http") or (t["port"] == 443 and scheme == "https") else f":{t['port']}"
    base = (f"{scheme}://{t['host']}{port}/flv?port=1935&app=bcs&user={quote(t['username'], safe='')}"
            f"&password={quote(t['password'], safe='')}&stream=channel{t['channel']}_")
    if not _port_open(t["host"], t["port"]):
        # The NVR's web port is closed or hung: FLV can't work, and listing it first makes go2rtc keep failing on it
        # instead of using RTSP. Checked again whenever go2rtc's config is rebuilt.
        log.warning("Reolink %s: web port %s isn't answering, using RTSP only for %s", t["host"], t["port"], getattr(c, "name", ""))
        return None
    why = _api_broken(t)
    if why:
        # The port answers but the web server behind it doesn't work (seen: HTTP 502 on every request, the NVR's own
        # web login failing). FLV goes through that same server and would stall, so use RTSP only.
        log.warning("Reolink %s: web API isn't working (%s), using RTSP only for %s", t["host"], why, getattr(c, "name", ""))
        return None
    # Automatic: detection (sub) stream over FLV, main stream over RTSP. Seen on a real NVR: with both streams
    # of every channel on RTSP the NVR runs out of RTSP sessions and every detection stream fails; with both on
    # FLV its web server can't keep up and everything drops every few minutes. Split, it was steady.
    return {"main": base + "main.bcs", "sub": base + "ext.bcs"}


_port_cache: dict[tuple, tuple[float, bool]] = {}


def _port_open(host: str, port: int, timeout: float = 1.5) -> bool:
    """Whether something accepts TCP connections on host:port (cached for a minute: every channel of an NVR asks)."""
    import socket
    key = (host, int(port))
    hit = _port_cache.get(key)
    if hit and time.time() - hit[0] < 60:
        return hit[1]
    try:
        with socket.create_connection(key, timeout=timeout):
            ok = True
    except OSError:
        ok = False
    _port_cache[key] = (time.time(), ok)
    return ok


_api_cache: dict[tuple, tuple[float, str]] = {}


def _api_broken(t: dict) -> str:
    """'' if the Reolink HTTP API logs in, else why not (cached a minute: every channel of an NVR asks)."""
    from .reolink import Session
    key = (t["host"], int(t["port"]), t.get("username"))
    hit = _api_cache.get(key)
    if hit and time.time() - hit[0] < 60:
        return hit[1]
    why = ""
    try:
        Session.get(t["host"], int(t["port"]), bool(t.get("https")), t["username"], t["password"] or "")._token()
    except Exception as e:  # noqa: BLE001
        why = str(e)[:120] or e.__class__.__name__
    _api_cache[key] = (time.time(), why)
    return why


def _tag(url: str, tag: str) -> str:
    if not url or not url.lower().startswith("rtsp") or "#" in url:
        return url
    return url + tag
