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
        self.conf_path = os.path.join(storage, "go2rtc.yaml")
        self.proc: subprocess.Popen | None = None
        self.running = False
        self.healthy = False
        self.restarts = 0
        self.available = os.path.exists(self.path) and os.access(self.path, os.X_OK)

    @property
    def api(self) -> str:
        return f"http://127.0.0.1:{self.g['api_port']}"

    def rtsp(self, stream: str) -> str:
        return f"rtsp://127.0.0.1:{self.g['rtsp_port']}/{stream}"

    # ------------------------------------------------------------------ config
    def build_config(self) -> dict:
        streams = {}
        for cid, c in self.cfg.cameras.items():
            if not c.enabled:
                continue
            main = [_tag(c.live_url or c.record_url, "#backchannel=0")]
            if c.talk == "rtsp":
                main.append(c.talk_url or c.record_url)  # source go2rtc negotiates the RTSP backchannel on
            elif c.talk == "exec" and c.talk_exec:
                main.append(f"exec:{c.talk_exec}#backchannel=1")
            main.append(f"ffmpeg:{cid}#audio=opus")  # browser-friendly audio for WebRTC
            streams[cid] = main
            streams[f"{cid}_sub"] = [_tag(c.detect_url, "#backchannel=0")]
        conf = {
            "api": {"listen": f"127.0.0.1:{self.g['api_port']}", "origin": "*"},
            "rtsp": {"listen": f"127.0.0.1:{self.g['rtsp_port']}"},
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
        """Rewrite the config and restart go2rtc (after camera changes)."""
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()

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
            with open(self.conf_path, "w") as f:
                yaml.safe_dump(self.build_config(), f, sort_keys=False)
            os.chmod(self.conf_path, 0o600)
            self.proc = subprocess.Popen([self.path, "-config", self.conf_path], stdout=subprocess.DEVNULL,
                                         stderr=subprocess.PIPE, preexec_fn=die_with_parent)
            threading.Thread(target=self._log, args=(self.proc,), daemon=True).start()
            threading.Thread(target=self._health, args=(self.proc,), daemon=True).start()
            self.proc.wait()
            self.healthy = False
            if self.running:
                self.restarts += 1
                time.sleep(2)

    def _log(self, proc):
        for line in proc.stderr:
            msg = line.decode(errors="replace").strip()
            if msg:
                log.info("%s", msg[:300])

    def _health(self, proc):
        import httpx
        while proc.poll() is None:
            try:
                self.healthy = httpx.get(self.api + "/api", timeout=2).status_code == 200
            except httpx.HTTPError:
                self.healthy = False
            time.sleep(5 if self.healthy else 0.2)


def _tag(url: str, tag: str) -> str:
    if not url or not url.lower().startswith("rtsp") or "#" in url:
        return url
    return url + tag
