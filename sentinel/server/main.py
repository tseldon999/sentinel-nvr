"""Sentinel NVR - application entry point and HTTP API."""
from __future__ import annotations

import asyncio
import base64
import json
import re
import logging
import os
import secrets
import shutil
import subprocess
import sys
import tempfile
import zipfile
import io
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from urllib.parse import parse_qsl, quote, unquote, urlsplit, urlunsplit

import cv2
import numpy as np
from fastapi import FastAPI, HTTPException, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from starlette.background import BackgroundTask

from .camera import Camera
from .config import DEFAULTS, Config, ZoneConfig, _expand_env, slugify
from .db import DB

log = logging.getLogger("sentinel")
WEB_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "web")


class App:
    def __init__(self, cfg: Config):
        self.cfg = cfg
        self.storage = cfg.storage["path"]
        for sub in ("recordings", "previews", "events", "faces"):
            os.makedirs(os.path.join(self.storage, sub), exist_ok=True)
        self.db = DB(os.path.join(self.storage, "sentinel.db"))
        self.active_events: dict[str, dict] = {}
        self.recog_pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="recog")
        self.subscribers: set[asyncio.Queue] = set()
        self.loop: asyncio.AbstractEventLoop | None = None
        self.storage_stats: dict = {}
        self.started = time.time()

        self.detector = None
        try:
            from .detector import YoloDetector
            d = cfg.detector
            self.detector = YoloDetector(d["model"], d["input_size"], d["providers"], d["threads"],
                                         d.get("labels"), d["nms"], device=d.get("device", "auto"))
        except Exception as e:  # noqa: BLE001
            log.error("Object detector unavailable (%s). Recording continues without detection.", e)
            self.detector_error = str(e)

        self.package_detector = None
        pk = cfg.packages
        main_has_package = bool(self.detector and "package" in self.detector.labels)
        if pk.get("enabled") and not main_has_package:
            if os.path.exists(pk["model"]):
                try:
                    from .detector import YoloDetector
                    self.package_detector = YoloDetector(
                        pk["model"], cfg.detector["input_size"], cfg.detector["providers"], cfg.detector["threads"],
                        label_map={p: "package" for p in pk.get("prompts") or []} | {"package": "package"},
                        device=cfg.detector.get("device", "auto"))
                    # anything the open-vocabulary model reports is a package, whatever prompt matched
                    self.package_detector.labels = ["package"] * len(self.package_detector.labels)
                    self.package_detector._label_idx = np.zeros(len(self.package_detector.labels), dtype=int)
                    self.package_detector._label_names = ["package"]
                except Exception as e:  # noqa: BLE001
                    log.error("Package detector unavailable: %s", e)
            else:
                log.info("Package model not found at %s - run tools/get_models.sh to build it", pk["model"])

        self.faces = self.plates = None
        if cfg.faces.get("enabled"):
            try:
                from .recognition import FaceRecognizer
                self.faces = FaceRecognizer(cfg.faces, os.path.join(self.storage, "faces"))
            except Exception as e:  # noqa: BLE001
                log.error("Face recognition disabled: %s", e)
        if cfg.plates.get("enabled"):
            try:
                from .recognition import PlateReader
                self.plates = PlateReader(cfg.plates)
            except Exception as e:  # noqa: BLE001
                log.error("Plate recognition disabled: %s", e)

        self.mqtt = None
        if cfg.mqtt.get("enabled"):
            try:
                from .mqtt import MqttBridge
                self.mqtt = MqttBridge(cfg.mqtt, cfg.cameras, self._mqtt_command)
                self.mqtt.on_reolink = self._mqtt_reolink
            except Exception as e:  # noqa: BLE001
                log.error("MQTT disabled: %s", e)

        from .auth import Auth
        from .go2rtc import Go2RTC
        from .ai import AI
        from .push import Push
        self.auth = Auth(self.db, cfg)
        self.go2rtc = Go2RTC(cfg, self.storage) if cfg.go2rtc.get("enabled", True) else None
        self.ai = AI(self)
        from .episodes import Episodes
        self.episodes = Episodes(self)
        self.push = Push(self)
        from .notices import Notices
        self.notices = Notices(self)
        self.ptz_cache: dict = {}
        self.talk_codec: dict = {}
        from .reolink import Registry
        self.reolink = Registry()
        self.stopping = False

        self.cameras = {cid: Camera(self, c) for cid, c in cfg.cameras.items() if c.enabled}
        # close out events left open by a previous crash
        self.db.execute("UPDATE events SET end=start+1 WHERE end IS NULL")

    def start(self):
        if self.go2rtc:
            self.go2rtc.start()
        for cam in self.cameras.values():
            cam.start()
        threading.Thread(target=self._maintenance, name="maintenance", daemon=True).start()
        self.notices.startup(sentinel_version())
        from . import updater
        updater.watch(self)
        threading.Thread(target=self._reolink_connect, name="reolink-connect", daemon=True).start()
        if self.mqtt and self.cfg.effective_section("mqtt").get("reolink_controls"):
            threading.Thread(target=self._reolink_mqtt_loop, name="reolink-mqtt", daemon=True).start()
        elif self.mqtt:
            # Mirroring is off: take the duplicate Reolink controls it created back out of Home Assistant.
            def clear():
                time.sleep(10)
                try:
                    self.mqtt.reolink_clear()
                except Exception as e:  # noqa: BLE001
                    log.debug("clearing mirrored Reolink controls: %s", e)
            threading.Thread(target=clear, daemon=True).start()

    def stop(self):
        self.stopping = True
        for cam in self.cameras.values():
            cam.stop()
        if self.go2rtc:
            self.go2rtc.stop()
        for eid in list(self.active_events):
            self.end_event(eid, time.time())
        if self.mqtt:
            self.mqtt.stop()
        # Hand the NVR/camera login sessions back, or each restart leaves some open for an hour.
        try:
            from . import baichuan
            from .reolink import Session
            Session.logout_all()
            baichuan.shutdown()
        except Exception:  # noqa: BLE001
            pass

    # ------------------------------------------------------------------ live reconfiguration
    def apply_camera(self, cam_id: str):
        """Restart one camera's workers after its config changed (others keep running), and its zoom lens."""
        kids = {k for k, c in self.cfg.cameras.items() if c.parent == cam_id}
        kids |= {k for k, cam in self.cameras.items() if getattr(cam.cfg, "parent", None) == cam_id}
        for k in sorted(kids - {cam_id}):
            self._apply_one(k)
        self._apply_one(cam_id)

    def _apply_one(self, cam_id: str):
        old = self.cameras.pop(cam_id, None)
        if old:
            old.stop()
        self.ptz_cache.pop(cam_id, None)
        if self.go2rtc:
            if not self.go2rtc.update_camera(cam_id):
                time.sleep(1.5)  # full restart: give go2rtc a moment before the camera reconnects
        c = self.cfg.cameras.get(cam_id)
        if c and c.enabled:
            cam = Camera(self, c)
            self.cameras[cam_id] = cam
            cam.start()
        if self.mqtt:
            self.mqtt.cameras = self.cfg.cameras
            self.mqtt.publish_discovery()

    def restart(self, delay: float = 0.8):
        """Re-exec the whole process (used after global settings change)."""
        def go():
            time.sleep(delay)
            try:
                self.stop()
            finally:
                os.execv(sys.executable, [sys.executable, "-m", "server.main"])
        threading.Thread(target=go, daemon=True).start()

    def system_stats(self) -> dict:
        """Host and process figures for the System page. CPU % is measured between calls; a sample is kept
        every 15 s for the last hour so the page can draw history right away."""
        import socket
        out = {"cpus": os.cpu_count(), "hostname": socket.gethostname()}
        now_ = time.time()
        try:
            out["load"] = [float(x) for x in open("/proc/loadavg").read().split()[:3]]
            mem = {l.split(":")[0]: int(l.split()[1]) for l in open("/proc/meminfo")}
            out["mem_total"] = mem["MemTotal"] * 1024
            out["mem_used"] = (mem["MemTotal"] - mem.get("MemAvailable", mem["MemFree"])) * 1024
            out["host_uptime"] = float(open("/proc/uptime").read().split()[0])
            cpu = [int(x) for x in open("/proc/stat").readline().split()[1:]]
            idle, total = cpu[3] + (cpu[4] if len(cpu) > 4 else 0), sum(cpu[:8])
            me = open("/proc/self/stat").read().rsplit(")", 1)[1].split()
            mine = int(me[11]) + int(me[12]) + int(me[13]) + int(me[14])  # utime stime cutime cstime (ticks)
            out["rss"] = int(open("/proc/self/statm").read().split()[1]) * os.sysconf("SC_PAGE_SIZE")
            prev = getattr(self, "_cpu_prev", None)
            self._cpu_prev = (idle, total, mine, now_)
            if prev and total > prev[1]:
                out["cpu_pct"] = round(100 * (1 - (idle - prev[0]) / (total - prev[1])), 1)
                hz = os.sysconf("SC_CLK_TCK")
                out["proc_cpu_pct"] = round(100 * (mine - prev[2]) / hz / max(0.001, now_ - prev[3]) / (os.cpu_count() or 1), 1)
        except (OSError, KeyError, ValueError, IndexError):
            pass
        temps = []
        try:
            for z in os.listdir("/sys/class/thermal"):
                if z.startswith("thermal_zone"):
                    try:
                        temps.append(int(open(f"/sys/class/thermal/{z}/temp").read()) / 1000)
                    except (OSError, ValueError):
                        pass
        except OSError:
            pass
        if temps:
            out["temp_c"] = round(max(temps), 1)
        hist = getattr(self, "_sys_hist", None)
        if hist is None:
            hist = self._sys_hist = []
        if "cpu_pct" in out and (not hist or now_ - hist[-1][0] >= 15):
            det = self.detector.stats.get("inference_ms", 0) if self.detector else 0
            hist.append([round(now_), out["cpu_pct"], round(100 * out["mem_used"] / out["mem_total"], 1), round(det, 1)])
            del hist[:-240]
        return out

    def _mqtt_command(self, cam_id: str, what: str, on: bool):
        cam = self.cameras.get(cam_id)
        if not cam:
            return
        if what == "detect":
            cam.set_detect(on)
        elif what == "record":
            cam.set_record(on)

    # ------------------------------------------------------------------ Reolink <-> Home Assistant
    def _reolink_targets(self) -> list[tuple[str, dict]]:
        """(camera id, Reolink target) for every enabled camera that's a Reolink device or NVR channel."""
        from .reolink import target_for
        out = []
        for cam_id, cam in list(self.cfg.cameras.items()):
            if not cam.enabled:
                continue
            try:
                t = target_for(cam)
            except Exception:  # noqa: BLE001
                t = None
            if t and t.get("username"):
                out.append((cam_id, t))
        return out

    def _reolink_connect(self):
        """Open the one shared connection per Reolink NVR / camera at startup (not on the first button press), so
        the NVR's capability scan happens once in the background and its push events (doorbell presses, AI
        detections, setting changes) flow from the start. Checked again every 5 minutes; cheap when connected."""
        from . import baichuan, hass
        if not baichuan.AVAILABLE:
            return
        baichuan.add_listener(self._reolink_event)
        time.sleep(5)
        while not self.stopping:
            pl = hass.settings(self)
            if pl.get("enabled") is not False and not hass.client(self):
                done = set()
                for cam_id, t in self._reolink_targets():
                    ep = baichuan.endpoints(t)["control"]
                    key = (ep[0], baichuan.creds(t, ep)[0], ep[5])
                    if key in done:
                        continue
                    done.add(key)
                    try:
                        baichuan.connect(t)
                    except Exception as e:  # noqa: BLE001
                        log.info("Reolink %s: couldn't open the shared connection: %s", ep[0], baichuan.err_text(e))
            for _ in range(300):
                if self.stopping:
                    return
                time.sleep(1)

    _bell_at: dict = {}

    def _reolink_event(self, host: str, ch: int, kind: str, state: bool):
        """A push event from a Reolink device: doorbell presses become a notification (and phone push); AI
        detections go to open pages so live views can react (Sentinel's own detector still makes the events)."""
        from . import baichuan
        cams = []
        for cam_id, t in self._reolink_targets():
            ep = baichuan.endpoints(t)["control"]
            if ep[0] == host and ep[4] == ch:
                cams.append(cam_id)
        for cam_id in cams:
            self.broadcast({"type": "reolink_event", "camera": cam_id, "kind": kind, "state": state, "ts": time.time()})
            if kind == "visitor" and state and time.time() - self._bell_at.get(cam_id, 0) > 15:
                self._bell_at[cam_id] = time.time()
                cam = self.cfg.cameras.get(cam_id)
                name = getattr(cam, "name", None) or cam_id
                log.info("Doorbell pressed: %s", name)
                self.notices.add("doorbell", f"{name}: doorbell", "Someone pressed the doorbell", camera=cam_id)
                if self.mqtt:
                    try:
                        self.mqtt.client.publish(f"{self.mqtt.prefix}/{cam_id}/doorbell", "pressed")
                    except Exception:  # noqa: BLE001
                        pass

    def _reolink_mqtt_loop(self):
        """Keep Home Assistant's Reolink switches/selects in step with the cameras (they can change from the Reolink app)."""
        announced: dict[str, tuple] = {}
        time.sleep(15)
        from . import hass
        while not self.stopping:
            if hass.client(self):  # the Reolink plugin goes through Home Assistant: HA already has these controls
                time.sleep(60)
                continue
            for cam_id, cam in list(self.cfg.cameras.items()):
                if not self.mqtt or not cam.enabled:
                    continue
                try:
                    st = self.reolink.state(cam_id, cam, max_age=20)
                except Exception as e:  # noqa: BLE001
                    log.debug("Reolink state for %s: %s", cam_id, e)
                    continue
                if not st:
                    continue
                f = st["features"]
                sig = tuple(sorted(f))
                if announced.get(cam_id) != sig:
                    self.mqtt.reolink_discovery(cam, f)
                    announced[cam_id] = sig
                self.mqtt.reolink_state(cam_id, f)
                for _ in range(10):  # spread the cameras out instead of asking the NVR about all of them at once
                    if self.stopping:
                        return
                    time.sleep(1)
            for _ in range(300):  # every 5 minutes, not every 30 seconds
                if self.stopping:
                    return
                time.sleep(1)

    def _mqtt_reolink(self, cam_id: str, feature: str, payload: str):
        cam = self.cfg.cameras.get(cam_id)
        if not cam:
            return
        def go():
            try:
                rc = self.reolink.get(cam_id, cam)
                if not rc:
                    return
                if not rc.probed:
                    rc.refresh()
                on = payload.strip().upper() in ("ON", "1", "TRUE", "PRESS")
                if feature == "siren":
                    rc.set("siren", {"action": "play", "times": 1})
                elif feature == "siren_hold":
                    rc.set("siren", {"action": "on" if on else "off"})
                elif feature in ("ir", "daynight", "status_led"):
                    rc.set(feature, payload.strip())
                elif feature == "floodlight":
                    rc.set("floodlight", {"on": on})
                else:
                    rc.set(feature, on)
                if self.mqtt and feature not in ("siren", "siren_hold"):
                    self.mqtt.reolink_state(cam_id, rc.refresh()["features"])
            except Exception as e:  # noqa: BLE001
                log.warning("Home Assistant → %s %s failed: %s", cam_id, feature, e)
        threading.Thread(target=go, daemon=True).start()

    # ------------------------------------------------------------------ events
    def event_dir(self, cam_id: str) -> str:
        d = os.path.join(self.storage, "events", cam_id)
        os.makedirs(d, exist_ok=True)
        return d

    def start_event(self, ev: dict):
        self.active_events[ev["id"]] = ev
        self.db.upsert_event(ev)
        self.notify_event("new", ev)

    def update_event(self, ev: dict):
        self.db.upsert_event(ev)
        self.notify_event("update", ev)

    def end_event(self, event_id: str, end: float):
        ev = self.active_events.pop(event_id, None)
        if ev is None:
            return
        ev["end"] = max(end, ev["start"] + 1)
        self.db.upsert_event(ev)
        self.notify_event("end", ev)
        self.ai.enqueue(ev)

    def notify_event(self, kind: str, ev: dict):
        if self.mqtt:
            self.mqtt.event(kind, ev)
        if not self.notices.muted():
            self.push.on_event(kind, ev)
        self.notices.on_event(kind, ev)
        self.broadcast({"type": f"event_{kind}", "event": ev})

    def broadcast(self, msg: dict):
        if not self.loop:
            return
        data = json.dumps(msg)
        for q in list(self.subscribers):
            self.loop.call_soon_threadsafe(_put_nowait, q, data)

    # ------------------------------------------------------------------ snapshots
    def fetch_snapshot(self, cam) -> np.ndarray | None:
        """Hi-res still from the camera's main stream, through go2rtc (RTSP: no load on an NVR's web server, which
        on Reolink NVRs falls over when it's asked for snapshots and streams). The camera's snapshot URL is only
        the fallback when go2rtc isn't running. None if neither answers."""
        import httpx
        g = self.go2rtc
        if g and g.healthy:
            try:
                r = httpx.get(f"{g.api}/api/frame.jpeg", params={"src": cam.id}, timeout=8)
                if r.status_code == 200 and r.content:
                    img = cv2.imdecode(np.frombuffer(r.content, np.uint8), cv2.IMREAD_COLOR)
                    if img is not None:
                        return img
            except Exception as e:  # noqa: BLE001
                log.debug("[%s] go2rtc frame failed: %s", cam.id, e)
            return None
        if not cam.snapshot_url:
            return None
        import httpx
        try:
            p = urlsplit(cam.snapshot_url)
            url = urlunsplit(p._replace(netloc=p.hostname + (f":{p.port}" if p.port else "")))
            auths = [None]
            if p.username:
                u, pw = unquote(p.username), unquote(p.password or "")
                auths = [httpx.DigestAuth(u, pw), httpx.BasicAuth(u, pw)]
            for auth in auths:
                r = httpx.get(url, auth=auth, timeout=5, verify=False)
                if r.status_code == 200:
                    img = cv2.imdecode(np.frombuffer(r.content, np.uint8), cv2.IMREAD_COLOR)
                    if img is not None:
                        return img
        except Exception as e:  # noqa: BLE001
            log.debug("[%s] snapshot fetch failed: %s", cam.id, e)
        return None

    # ------------------------------------------------------------------ retention
    def _maintenance(self):
        while True:
            try:
                self._retention()
            except Exception:  # noqa: BLE001
                log.exception("maintenance failed")
            time.sleep(60)

    def _delete_recordings(self, rows: list[dict]):
        for r in rows:
            try:
                os.remove(r["path"])
            except FileNotFoundError:
                pass
        ids = [r["id"] for r in rows]
        for i in range(0, len(ids), 500):
            chunk = ids[i:i + 500]
            self.db.execute(f"DELETE FROM recordings WHERE id IN ({','.join('?' * len(chunk))})", chunk)

    def _storage_figures(self):
        """Disk use and recordings per camera, for the System page, the dashboards and Recordings."""
        usage = shutil.disk_usage(self.storage)
        per_cam = {r["camera"]: {"bytes": r["b"] or 0, "oldest": r["o"]} for r in self.db.query(
            "SELECT camera, SUM(size) b, MIN(start) o FROM recordings GROUP BY camera")}
        self.storage_stats = {"total": usage.total, "used": usage.used, "free": usage.free, "cameras": per_cam}

    def _step(self, name: str, fn):
        """Run one part of the minute's housekeeping; a failure is logged (once per distinct error) and the rest still runs.
        Before 2.26 one bad entry (a stray file in the recordings folder, a missing folder) stopped the whole pass,
        so the storage figures were never filled in and every camera showed dashes."""
        try:
            fn()
        except Exception as e:  # noqa: BLE001
            key = f"{name}: {e}"
            seen = self.__dict__.setdefault("_step_errors", set())
            if key not in seen:
                seen.add(key)
                log.warning("housekeeping (%s) failed: %s", name, e, exc_info=True)

    def _retention(self):
        st = self.cfg.storage
        now = time.time()
        self._step("storage figures", self._storage_figures)  # first, so a failure below can't leave them empty

        def by_age():
            for cid, cam in self.cfg.cameras.items():
                days = cam.retain_days if cam.retain_days is not None else st["retain_days"]
                if not days:  # 0 = no age limit; only free space decides
                    continue
                rows = self.db.query("SELECT id,path FROM recordings WHERE camera=? AND end<?", (cid, now - days * 86400))
                if rows:
                    self._delete_recordings(rows)
                    log.info("[%s] retention removed %d segments", cid, len(rows))

        def disk_pressure():  # drop the oldest hour across all cameras until there is room again
            for _ in range(48):
                free_gb = shutil.disk_usage(self.storage).free / 1e9
                if free_gb >= st["min_free_gb"]:
                    break
                oldest = self.db.query("SELECT MIN(start) AS s FROM recordings")[0]["s"]
                if oldest is None:
                    break
                rows = self.db.query("SELECT id,path FROM recordings WHERE start<?", (oldest + 3600,))
                log.warning("Low disk (%.1f GB free): removing %d oldest segments", free_gb, len(rows))
                self._delete_recordings(rows)

        def old_events():
            if not st["event_retain_days"]:  # 0 = keep events forever
                return
            cutoff = now - st["event_retain_days"] * 86400
            old = self.db.query("SELECT id,camera FROM events WHERE start<? AND favorite=0", (cutoff,))
            for ev in old:
                self.delete_event_files(ev["camera"], ev["id"])
            self.db.execute("DELETE FROM events WHERE start<? AND favorite=0", (cutoff,))

        def tidy_folders():  # empty folders, and previews older than recordings are kept; skips anything that isn't a folder
            days = st["retain_days"]
            keep_from = datetime.fromtimestamp(now - days * 86400, timezone.utc).strftime("%Y-%m-%d") if days else ""
            today = datetime.fromtimestamp(now, timezone.utc).strftime("%Y-%m-%d")
            for kind in ("recordings", "previews"):
                base = os.path.join(self.storage, kind)
                if not os.path.isdir(base):
                    continue
                for cam in os.listdir(base):
                    cdir = os.path.join(base, cam)
                    if not os.path.isdir(cdir):
                        continue
                    for day in os.listdir(cdir):
                        ddir = os.path.join(cdir, day)
                        if not os.path.isdir(ddir):
                            continue
                        try:
                            # previews go with their footage: past the age limit, or once that day's recordings are gone
                            if kind == "previews" and (day < keep_from or (day < today and not os.path.isdir(
                                    os.path.join(self.storage, "recordings", cam, day)))):
                                shutil.rmtree(ddir, ignore_errors=True)
                                continue
                            for hour in os.listdir(ddir):
                                hdir = os.path.join(ddir, hour)
                                if os.path.isdir(hdir) and not os.listdir(hdir):
                                    os.rmdir(hdir)
                            if not os.listdir(ddir):
                                os.rmdir(ddir)
                        except OSError as e:
                            log.debug("tidy %s: %s", ddir, e)

        self._step("removing old recordings", by_age)
        self._step("freeing disk space", disk_pressure)
        self._step("removing old events", old_events)
        self._step("tidying folders", tidy_folders)
        self._step("storage figures", self._storage_figures)  # again, after anything was removed

    def delete_event_files(self, cam_id: str, event_id: str):
        for suffix in ("thumb", "snap"):
            try:
                os.remove(os.path.join(self.storage, "events", cam_id, f"{event_id}-{suffix}.jpg"))
            except FileNotFoundError:
                pass


def _put_nowait(q: asyncio.Queue, data: str):
    try:
        q.put_nowait(data)
    except asyncio.QueueFull:
        pass


# ============================================================================ HTTP
cfg = Config()
app_state: App | None = None


@asynccontextmanager
async def lifespan(_: FastAPI):
    global app_state
    app_state = App(cfg)
    app_state.loop = asyncio.get_running_loop()
    app_state.start()
    yield
    app_state.stop()


api = FastAPI(title="Sentinel NVR", lifespan=lifespan, docs_url="/api/docs", openapi_url="/api/openapi.json")


PUBLIC = ("/api/auth/login", "/api/auth/status")


import re as _re  # noqa: E402

# Which permission each API call needs: (method or "*", path regex, permission, camera from the path?).
# The first match wins. Anything not listed only needs a signed-in user.
_RULES = [
    ("*", r"^/api/users", "users"),
    ("*", r"^/api/(settings|test-stream|discover|system/restart|system/streams|system/update|plugins|backup|logs|ai/backfill|ai/test)", "settings"),
    ("*", r"^/api/cameras/(?P<cam>[^/]+)/(detect|record|zones)$", "settings"),
    ("GET", r"^/api/cameras/(?P<cam>[^/]+)/reolink/debug$", "settings"),
    ("*", r"^/api/cameras/(?P<cam>[^/]+)/(ptz|ptz/presets|reolink/ptz)$", "ptz"),
    ("POST", r"^/api/cameras/(?P<cam>[^/]+)/(reolink|reolink/entity|reolink/capabilities|chimes/\d+)$", "controls"),
    ("*", r"^/api/cameras/(?P<cam>[^/]+)/talk", "talk"),
    ("GET", r"^/api/cameras/(?P<cam>[^/]+)/export\.mp4$", "export"),
    ("GET", r"^/api/cameras/(?P<cam>[^/]+)/(recordings|timeline|days)$", "recordings"),
    ("GET", r"^/api/cameras/(?P<cam>[^/]+)/", "live"),
    ("DELETE", r"^/api/events/", "delete"),
    ("POST", r"^/api/recordings/delete$", "delete"),
    ("GET", r"^/api/events/(?P<ev>[^/]+)/clip\.mp4$", "export"),
    ("*", r"^/api/(events|episodes|recordings|search)", "recordings"),
    ("GET", r"^/api/faces", "recordings"),
    ("*", r"^/api/faces", "faces"),
]
_RULES = [(m, _re.compile(rx), perm) for m, rx, perm in _RULES]


def needs(method: str, path: str) -> tuple[str | None, dict]:
    for m, rx, perm in _RULES:
        if m in ("*", method):
            hit = rx.match(path)
            if hit:
                return perm, hit.groupdict()
    return None, {}


def ip_of(conn) -> str:
    """Client address of a request or websocket, through a trusted proxy if there is one."""
    from .auth import client_ip
    return client_ip(conn.client, conn.headers, (app_state.cfg.server.get("trusted_proxies") if app_state else None))


def user_of(request) -> dict | None:
    return getattr(request.state, "user", None)


def allowed_cams(request) -> set | None:
    """None = every camera."""
    u = user_of(request)
    if not u or u.get("owner") or u.get("role") == "admin":
        return None
    ok = set(u["cameras"] or [])
    # A camera's zoom lens comes with it
    return ok | {k for k, c in A().cfg.cameras.items() if c.parent in ok}


@api.middleware("http")
async def auth_mw(request: Request, call_next):
    from .auth import can
    path = request.url.path
    if path.startswith("/api/") and path not in PUBLIC and app_state is not None:
        signable = (path.startswith("/api/events/") and path.endswith(("/thumb.jpg", "/snap.jpg", "/clip.mp4"))) or \
            (path.startswith("/api/cameras/") and path.endswith("/export.mp4"))
        if signable and app_state.auth.signed_ok(path, request.query_params):
            return await call_next(request)
        user = app_state.auth.identify(request.headers, request.cookies, request.query_params, ip_of(request))
        if user is None:
            return JSONResponse({"error": "unauthorized"}, status_code=401)
        request.state.user = user
        perm, g = needs(request.method, path)
        cam = g.get("cam")
        if not cam and g.get("ev"):
            ev = app_state.db.event(g["ev"])
            cam = ev["camera"] if ev else None
        if not cam and path.startswith("/api/events/") and path.count("/") >= 3:
            ev = app_state.db.event(path.split("/")[3])
            cam = ev["camera"] if ev else None
        if not cam and path.startswith("/api/recordings/"):
            rec = app_state.db.query("SELECT camera FROM recordings WHERE id=?", (path.split("/")[3].split(".")[0],))
            cam = rec[0]["camera"] if rec else None
        if perm and not can(user, perm, cam):
            from .auth import PERMS
            what = PERMS.get(perm, perm)
            return JSONResponse({"error": "forbidden", "detail": f"Your account isn't allowed to: {what.lower()}"
                                 + (" on this camera" if cam and perm in user["perms"] else "")}, status_code=403)
    return await call_next(request)


@api.middleware("http")
async def security_headers(request: Request, call_next):
    resp = await call_next(request)
    resp.headers.setdefault("X-Content-Type-Options", "nosniff")
    # Pages can carry ?token= (the phone app's sign-in link); never send it on to other sites.
    resp.headers.setdefault("Referrer-Policy", "same-origin")
    return resp


def A() -> App:
    assert app_state is not None
    return app_state


def cam_or_404(cam_id: str):
    cam = A().cameras.get(cam_id)
    if not cam:
        raise HTTPException(404, "camera not found")
    return cam


# ------------------------------------------------------------------ config / status
def sentinel_version() -> str:
    try:
        return open(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "VERSION")).read().strip()
    except OSError:
        return "dev"


def _is_reolink(c) -> bool:
    from .reolink import target_for
    try:
        return target_for(c) is not None
    except Exception:  # noqa: BLE001
        return False


def _ha_device(c) -> bool:
    """In Home Assistant mode a camera has controls when HA has a Reolink device for it (even if Sentinel itself
    doesn't know the camera is a Reolink)."""
    from . import hass
    ha = hass.client(A())
    if not ha:
        return False
    try:
        devs = ha.reolink_devices()
        return bool(devs and hass.find_device(devs, c.id, c.name, ((hass.settings(A()).get("map") or {}).get(c.id) or {}).get("device")))
    except Exception:  # noqa: BLE001
        return False


@api.get("/api/config")
def get_config(request: Request):
    a = A()
    labels = set()
    cams = []
    ok = allowed_cams(request)
    for cid, c in a.cfg.cameras.items():
        if ok is not None and cid not in ok:
            continue
        labels.update(c.objects)
        cams.append({"id": cid, "name": c.name, "group": c.group, "objects": c.objects,
                     "parent": c.parent, "lens": c.lens, "lenses": c.lenses,
                     "ptz": bool(c.ptz and c.ptz.get("type", "none") != "none"), "talk": c.talk != "off", "talk_mode": c.talk, "width": c.detect_width,
                     "reolink": _is_reolink(c) or _ha_device(c),
                     "height": c.detect_height, "enabled": c.enabled,
                     "zones": [{"name": z.name, "points": z.points, "objects": z.objects,
                                "loiter_seconds": z.loiter_seconds} for z in c.zones.values()]})
    return {"cameras": cams, "labels": sorted(labels), "pre_capture": a.cfg.storage["pre_capture"],
            "https_port": int(a.cfg.server.get("https_port") or 0),
            "post_capture": a.cfg.storage["post_capture"], "faces": a.faces is not None,
            "plates": a.plates is not None, "mqtt": a.mqtt is not None,
            "detector": a.detector is not None,
            "packages": bool(a.package_detector or (a.detector and "package" in a.detector.labels)), "go2rtc": bool(a.go2rtc and a.go2rtc.healthy),
            "ai": {"enabled": a.ai.enabled, "describe": bool(a.ai.task("describe")), "embed": bool(a.ai.task("embed")),
                   "query": bool(a.ai.task("query"))},
            "me": _me(request)}


def _me(request) -> dict:
    from .auth import public_user
    u = user_of(request) or A().auth.owner()
    return public_user(u)


@api.get("/api/status")
def get_status(request: Request):
    a = A()
    ok = allowed_cams(request)
    det = a.detector.stats if a.detector else {"error": getattr(a, "detector_error", "not loaded")}
    det = {**det, "packages": (a.package_detector.stats if a.package_detector else
                               ("built into main model" if a.detector and "package" in a.detector.labels else "off"))}
    return {"version": sentinel_version(), "uptime": time.time() - a.started, "cameras": [c.info() for cid, c in a.cameras.items() if ok is None or cid in ok],
            "detector": det, "storage": a.storage_stats,
            "mqtt": {"enabled": a.mqtt is not None, "connected": bool(a.mqtt and a.mqtt.connected)},
            "faces": a.faces is not None, "plates": a.plates is not None,
            "active_events": len(a.active_events), "system": a.system_stats(),
            "go2rtc": {"available": bool(a.go2rtc and a.go2rtc.available), "healthy": bool(a.go2rtc and a.go2rtc.healthy)},
            "ai": a.ai.stats, "push": a.push.stats, "ha": ha_status()}


def ha_status() -> dict:
    """Is Home Assistant connected? Through MQTT (the broker is up and HA hasn't said it's offline) or through its API
    (the Reolink plugin's Home Assistant mode). The dock shows an icon while either works."""
    a = A()
    from . import hass
    via = []
    m = a.mqtt
    if m is not None and m.connected and m.ha_online is not False:
        via.append("mqtt")
    api_st = hass.api_status(a)
    if api_st and api_st.get("ok"):
        via.append("api")
    from .config import _expand_env
    url = (a.cfg.effective_section("mqtt") or {}).get("ha_url") or hass.settings(a).get("ha_url") or ""
    url = _expand_env(str(url)).strip().rstrip("/")
    return {"connected": bool(via), "via": via, "version": (api_st or {}).get("version"),
            "url": url if url.startswith(("http://", "https://")) else None,
            "mqtt": None if m is None else {"connected": bool(m.connected), "ha_online": m.ha_online}}


@api.get("/api/ha/status")
def get_ha_status():
    return ha_status()


@api.get("/api/system/overview")
def system_overview():
    """Extra figures for the System page: history, retention, recent detections, plugin state."""
    a = A()
    a.system_stats()
    day = time.time() - 86400
    ev = a.db.query("SELECT camera, COUNT(*) n FROM events WHERE start>? GROUP BY camera", (day,))
    from . import hass
    pl = hass.settings(a)
    return {"history": getattr(a, "_sys_hist", []), "retain_days": a.cfg.storage.get("retain_days"),
            "event_retain_days": a.cfg.storage.get("event_retain_days"), "min_free_gb": a.cfg.storage.get("min_free_gb"),
            "events_24h": {r["camera"]: r["n"] for r in ev},
            "reolink": {"enabled": bool(pl.get("enabled", True)), "backend": pl.get("backend", "direct")},
            "python": sys.version.split()[0]}


@api.get("/api/plugins/reolink/devices")
async def reolink_devices():
    """Sentinel's shared connections to Reolink NVRs / cameras: state, last error, push events, channels, and
    which Sentinel cameras use each one."""
    from . import baichuan
    if not baichuan.AVAILABLE:
        return {"available": False, "devices": []}
    devs = baichuan.devices()
    for d in devs:
        d["cameras"] = []
    for cam_id, t in A()._reolink_targets():
        ep = baichuan.endpoints(t)["control"]
        for d in devs:
            if d["host"] == ep[0] and d["baichuan_only"] == bool(ep[5]):
                cam = A().cfg.cameras.get(cam_id)
                d["cameras"].append({"id": cam_id, "name": getattr(cam, "name", cam_id), "channel": ep[4],
                                     "events": baichuan.events(ep[0], ep[4])})
    return {"available": True, "devices": devs}


@api.post("/api/plugins/reolink/ha-test")
async def reolink_ha_test(request: Request):
    """Check a Home Assistant address + token and match each camera to its Reolink entities.
    Body: {ha_url, ha_token} (token may be the masked value: then the saved one is used)."""
    from . import hass
    from .config import _expand_env
    b = await request.json()
    saved = hass.settings(A())
    url = _expand_env(str(b.get("ha_url") or saved.get("ha_url") or "")).strip()
    tok = str(b.get("ha_token") or "")
    if not tok or tok == MASK:
        tok = saved.get("ha_token") or ""
    tok = _expand_env(tok)
    if not url or not tok:
        raise HTTPException(400, "Enter the Home Assistant address and a long-lived access token")

    def run():
        ha = hass.HA(url, tok)
        info = ha.check()
        states = ha.states(max_age=0)
        pinned_all = (saved.get("map") or {}) if b.get("map") is None else (b.get("map") or {})
        cams = []
        devs = ha.reolink_devices(max_age=0)
        by_id = {x["entity_id"]: x for x in states}
        for c in A().cfg.cameras.values():
            pin = pinned_all.get(c.id) or {}
            dev = hass.find_device(devs, c.id, c.name, pin.get("device")) if devs else None
            if dev:
                ents_all = hass.device_entities(devs, dev)
                caps = [x for e, sub in ents_all if e in by_id for x in [hass.capability(by_id[e], dev, sub)] if x]
                ents = hass.roles_from([e for e, sub in ents_all if sub is None], by_id)
            else:
                caps, ents = [], hass.match(c.id, c.name, states, {})
            groups: dict = {}
            for x in caps:
                g = groups.setdefault(x["group"], {"n": 0, "down": 0})
                g["n"] += 1
                g["down"] += 0 if x["available"] else 1
            cams.append({"id": c.id, "name": c.name, "pinned": pin.get("device"),
                         "device": {k: dev[k] for k in ("id", "name", "model")} if dev else None,
                         "subs": sorted({x["sub"] for x in caps if x["sub"]}),
                         "count": len(caps), "unavailable": sum(1 for x in caps if not x["available"]),
                         "groups": [{"name": k, **v} for k, v in sorted(groups.items(), key=lambda kv: hass.GROUP_ORDER.index(kv[0]) if kv[0] in hass.GROUP_ORDER else 99)],
                         "roles": {r: {"entity": ents.get(r), "state": (by_id.get(ents.get(r)) or {}).get("state")} for r in hass.ROLES}})
        options = {r: sorted(s["entity_id"] for s in hass.candidates(states, r)) for r in hass.ROLES}
        devices = sorted(({"id": d["id"], "name": d["name"], "model": d["model"], "count": len(d["entities"])} for d in (devs or {}).values()),
                         key=lambda d: d["name"].lower())
        return {"ok": True, "ha": info, "cameras": cams, "options": options, "labels": hass.ROLE_LABELS,
                "devices": devices, "grouped": devs is not None}
    try:
        return await asyncio.to_thread(run)
    except __import__("httpx").HTTPError as e:
        raise HTTPException(502, f"Couldn't reach Home Assistant at {url}: {e}")
    except Exception as e:  # noqa: BLE001
        raise HTTPException(502, str(e))


@api.get("/api/system/streams")
def system_streams():
    """What go2rtc is doing with each camera stream: which source is connected, how much it has received and who
    is watching. Addresses only, never logins. For working out why a stream drops."""
    import httpx
    from urllib.parse import urlsplit
    g = A().go2rtc
    if not (g and g.proc and g.proc.poll() is None):
        return {"running": False, "streams": {}}

    def where(u: str) -> str:
        u = (u or "").split("#")[0]
        if u.startswith("ffmpeg:"):
            u = u[7:]
        try:
            p = urlsplit(u)
            return f"{p.scheme}://{p.hostname or ''}{':' + str(p.port) if p.port else ''}{p.path}"
        except ValueError:
            return u.split(":")[0]
    try:
        raw = httpx.get(f"{g.api}/api/streams", timeout=5).json() or {}
    except Exception as e:  # noqa: BLE001
        return {"running": True, "error": str(e), "streams": {}}
    out = {}
    for name, s in raw.items():
        s = s or {}
        prods = []
        for p in s.get("producers") or []:
            prods.append({"source": where(p.get("url") or p.get("source") or ""),
                          "connected": bool(p.get("medias") or p.get("receivers") or p.get("bytes_recv")),
                          "bytes": p.get("bytes_recv") or sum((r.get("bytes") or 0) for r in (p.get("receivers") or [])),
                          "error": str(p.get("error") or "")[:200]})
        out[name] = {"producers": prods, "consumers": len(s.get("consumers") or [])}
    return {"running": True, "streams": out}


@api.post("/api/cameras/{cam_id}/detect")
async def set_detect(cam_id: str, request: Request):
    body = await request.json()
    cam_or_404(cam_id).set_detect(bool(body.get("enabled")))
    return {"ok": True}


@api.post("/api/cameras/{cam_id}/record")
async def set_record(cam_id: str, request: Request):
    body = await request.json()
    cam_or_404(cam_id).set_record(bool(body.get("enabled")))
    return {"ok": True}


@api.put("/api/cameras/{cam_id}/zones")
async def put_zones(cam_id: str, request: Request):
    cam = cam_or_404(cam_id)
    body = await request.json()
    zones = {}
    for z in body.get("zones", []):
        name = slugify(z.get("name", ""))
        pts = z.get("points", [])
        if not name or len(pts) < 3:
            raise HTTPException(400, f"zone '{name}' needs a name and at least 3 points")
        zones[name] = ZoneConfig(name=name, points=[[float(x), float(y)] for x, y in pts],
                                 objects=list(z.get("objects", [])), loiter_seconds=float(z.get("loiter_seconds", 0)))
    A().cfg.save_zones(cam_id, zones)
    cam.cfg.zones = zones
    if A().mqtt:
        A().mqtt.publish_discovery()
    return {"ok": True}


# ------------------------------------------------------------------ live
@api.get("/api/cameras/{cam_id}/latest.jpg")
def latest_jpg(cam_id: str, boxes: int = 0, h: int | None = None):
    jpg = cam_or_404(cam_id).render(bool(boxes), h)
    if jpg is None:
        raise HTTPException(503, "no frame yet")
    return Response(jpg, media_type="image/jpeg", headers={"Cache-Control": "no-store"})


@api.get("/api/cameras/{cam_id}/live.mjpeg")
async def live_mjpeg(cam_id: str, request: Request, boxes: int = 0, h: int | None = None):
    cam = cam_or_404(cam_id)
    interval = 1 / max(1, cam.cfg.detect_fps)

    async def gen():
        last = -1
        while not await request.is_disconnected():
            if cam.frame_id != last:
                last = cam.frame_id
                jpg = await asyncio.to_thread(cam.render, bool(boxes), h)
                if jpg:
                    yield b"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: " + str(len(jpg)).encode() + \
                          b"\r\n\r\n" + jpg + b"\r\n"
            await asyncio.sleep(interval)

    return StreamingResponse(gen(), media_type="multipart/x-mixed-replace; boundary=frame",
                             headers={"Cache-Control": "no-store"})


@api.get("/api/cameras/{cam_id}/live.mp4")
async def live_mp4(cam_id: str, request: Request):
    """Full-quality live view: main stream remuxed (no transcode) to fragmented MP4."""
    cam = cam_or_404(cam_id)
    from .camera import _input_args
    cmd = [A().cfg.ffmpeg.get("path", "ffmpeg"), "-hide_banner", "-loglevel", "error", "-nostdin",
           "-fflags", "nobuffer", "-flags", "low_delay"]
    cmd += _input_args(cam.cfg, A().cfg.ffmpeg, cam.cfg.record_url, hw=False)
    cmd += ["-map", "0:v:0", "-c:v", "copy", "-an", "-f", "mp4",
            "-movflags", "frag_keyframe+empty_moov+default_base_moof", "pipe:1"]
    proc = await asyncio.create_subprocess_exec(*cmd, stdout=asyncio.subprocess.PIPE,
                                                stderr=asyncio.subprocess.DEVNULL)

    async def gen():
        try:
            while not await request.is_disconnected():
                chunk = await proc.stdout.read(65536)
                if not chunk:
                    break
                yield chunk
        finally:
            if proc.returncode is None:
                proc.kill()
                await proc.wait()

    return StreamingResponse(gen(), media_type="video/mp4", headers={"Cache-Control": "no-store"})


# ------------------------------------------------------------------ recordings / timeline
@api.get("/api/cameras/{cam_id}/recordings")
def recordings(cam_id: str, start: float, end: float):
    cam_or_404(cam_id)
    return A().db.recordings(cam_id, start, end)


@api.get("/api/cameras/{cam_id}/days")
def camera_days(cam_id: str, start: float, end: float, tz: float = 0):
    """Per local day in [start, end): seconds recorded and number of detections, for the calendar.
    tz = the browser's UTC offset in minutes (JS getTimezoneOffset); days are numbered from the epoch in local time."""
    cam_or_404(cam_id)
    db, off = A().db, -tz * 60
    rec = db.query("SELECT CAST((start + ?) / 86400 AS INTEGER) AS d, SUM(MIN(end, ?) - MAX(start, ?)) AS secs FROM recordings "
                   "WHERE camera=? AND start<? AND end>? GROUP BY d", (off, end, start, cam_id, end, start))
    ev = db.query("SELECT CAST((start + ?) / 86400 AS INTEGER) AS d, COUNT(*) AS n FROM events "
                  "WHERE camera=? AND start>=? AND start<? GROUP BY d", (off, cam_id, start, end))
    first = db.query("SELECT MIN(start) AS t FROM recordings WHERE camera=?", (cam_id,))
    return {"recordings": {str(r["d"]): round(r["secs"] or 0) for r in rec},
            "events": {str(r["d"]): r["n"] for r in ev},
            "oldest": (first[0]["t"] if first else None)}


@api.get("/api/cameras/{cam_id}/timeline")
def timeline(cam_id: str, start: float, end: float):
    cam_or_404(cam_id)
    db = A().db
    segs = db.recordings(cam_id, start, end)
    ranges: list[list[float]] = []
    for s in segs:
        if ranges and s["start"] - ranges[-1][1] < 2.5:
            ranges[-1][1] = max(ranges[-1][1], s["end"])
        else:
            ranges.append([s["start"], s["end"]])
    events = []
    for cid in _with_lenses(cam_id):  # a dual-lens camera's timeline holds both lenses' events
        evs = db.query("SELECT id,camera,label,sub_label,start,end,score,zones,loitering FROM events "
                       "WHERE camera=? AND start<? AND COALESCE(end, ?)>? ORDER BY start",
                       (cid, end, time.time(), start))
        for e in evs:
            e["zones"] = json.loads(e["zones"])
            e["loitering"] = bool(e["loitering"])
            _lens_of(e)
        events += evs
    events.sort(key=lambda e: e["start"])
    return {"ranges": ranges, "events": events}


def _with_lenses(cam_id: str) -> list[str]:
    """A camera and its zoom lens (TrackMix), whose events are shown as the camera's."""
    c = A().cfg.cameras.get(cam_id)
    return [cam_id] + list(getattr(c, "lenses", []) or []) if c else [cam_id]


def _lens_of(e: dict) -> dict:
    """Marks an event of a dual-lens camera with the lens that saw it ("wide" / "tele")."""
    c = A().cfg.cameras.get(e.get("camera") or "")
    if c and c.lens:
        e["lens"] = c.lens
    return e


# ------------------------------------------------------------------ Home Assistant integration
@api.get("/api/integration")
def integration_info(request: Request):
    """What the Home Assistant integration needs to build its entities: cameras, their restream addresses and
    capabilities, and which features are on."""
    a = A()
    ok = allowed_cams(request)
    host = (request.headers.get("host") or "").split(":")[0] or "127.0.0.1"
    g = a.go2rtc
    cams = []
    for cid, c in a.cameras.items():
        if ok is not None and cid not in ok:
            continue
        cfg = c.cfg
        cams.append({"id": cid, "name": cfg.name, "group": cfg.group,
                     "rtsp": g.shared_rtsp(cid, host) if g and g.available else None,
                     "rtsp_sub": g.shared_rtsp(f"{cid}_sub", host) if g and g.available else None,
                     "ptz": (cfg.ptz or {}).get("type", "none") != "none", "talk": cfg.talk != "off",
                     "reolink": _is_reolink(cfg), "labels": list(cfg.objects or []),
                     "zones": list((cfg.zones or {}).keys())})
    from . import hass
    return {"version": sentinel_version(), "cameras": cams, "rtsp_shared": bool(g and g.shared),
            "reolink_backend": hass.settings(a).get("backend", "direct") if hass.settings(a).get("enabled", True) else "off",
            "faces": a.faces is not None, "plates": a.plates is not None, "ai": bool(a.cfg.ai.get("enabled"))}


_SIGNABLE = _re.compile(r"/api/(?:events/(?P<ev>[^/%]+)/(?:clip\.mp4|(?P<pic>thumb\.jpg|snap\.jpg))|cameras/(?P<cam>[^/%]+)/export\.mp4)")


@api.post("/api/integration/sign")
async def integration_sign(request: Request):
    """Short-lived links for media Home Assistant plays in the browser (clips, exports, snapshots). A link opens without
    signing in, so it's only made for what the caller may open themselves."""
    from .auth import can
    b = await request.json()
    try:
        ttl = max(1, min(int(b.get("ttl") or 3600), 7 * 86400))
    except (TypeError, ValueError, OverflowError):
        raise HTTPException(400, "ttl must be a number of seconds")
    user = user_of(request)
    out = []
    for path in (b.get("paths") or [])[:200]:
        path = str(path)
        m = _SIGNABLE.fullmatch(path.partition("?")[0])
        if not m:
            raise HTTPException(400, "can't sign that")
        cam = m["cam"]
        if m["ev"]:
            ev = A().db.event(m["ev"])
            if not ev:
                raise HTTPException(404, "detection not found")
            cam = ev["camera"]
        if not can(user, "recordings" if m["pic"] else "export", cam):
            raise HTTPException(403, "Your account isn't allowed to open that")
        out.append(A().auth.sign(path, ttl))
    return {"urls": out}


@api.get("/api/recordings/summary")
def recordings_summary(request: Request, tz: float = 0, camera: str | None = None):
    """Every recorded day per camera: seconds, bytes, segments, detections. tz = JS getTimezoneOffset (minutes)."""
    ok = allowed_cams(request)
    off = -tz * 60
    db = A().db
    where, args = "", []
    if camera:
        where, args = "WHERE camera=?", [camera]
    rec = db.query(f"SELECT camera, CAST((start + ?) / 86400 AS INTEGER) d, SUM(end - start) secs, SUM(size) bytes, COUNT(*) n, "
                   f"MIN(start) first, MAX(end) last FROM recordings {where} GROUP BY camera, d", [off, *args])
    ev = db.query(f"SELECT camera, CAST((start + ?) / 86400 AS INTEGER) d, COUNT(*) n FROM events {where} GROUP BY camera, d", [off, *args])
    evs = {(r["camera"], r["d"]): r["n"] for r in ev}
    days = [{"camera": r["camera"], "day": r["d"], "seconds": round(r["secs"] or 0), "bytes": r["bytes"] or 0, "segments": r["n"],
             "first": r["first"], "last": r["last"], "events": evs.get((r["camera"], r["d"]), 0)}
            for r in rec if ok is None or r["camera"] in ok]
    days.sort(key=lambda x: (-x["day"], x["camera"]))
    st = A().storage_stats or {}
    return {"days": days, "disk": {k: st.get(k) for k in ("total", "used", "free")},
            "retain_days": A().cfg.storage.get("retain_days")}


@api.get("/api/recordings/hours")
def recordings_hours(request: Request, camera: str, start: float):
    """One local day of one camera, hour by hour, starting at `start` (local midnight)."""
    ok = allowed_cams(request)
    if ok is not None and camera not in ok:
        raise HTTPException(403)
    end = start + 86400 + 3600  # DST days can be 25 h
    db = A().db
    segs = db.query("SELECT start, end, size FROM recordings WHERE camera=? AND start>=? AND start<? ORDER BY start", (camera, start, end))
    evs = db.query("SELECT start FROM events WHERE camera=? AND start>=? AND start<?", (camera, start, end))
    hours = {}
    for x in segs:
        hh = int((x["start"] - start) // 3600)
        b = hours.setdefault(hh, {"hour": hh, "start": start + hh * 3600, "seconds": 0, "bytes": 0, "segments": 0, "events": 0, "first": x["start"], "last": x["end"]})
        b["seconds"] += x["end"] - x["start"]; b["bytes"] += x["size"] or 0; b["segments"] += 1; b["last"] = max(b["last"], x["end"])
    for e in evs:
        hh = int((e["start"] - start) // 3600)
        if hh in hours:
            hours[hh]["events"] += 1
    return {"hours": [hours[k] for k in sorted(hours)]}


@api.post("/api/recordings/delete")
async def recordings_delete(request: Request):
    """Delete recordings. {"ranges": [{"camera", "start", "end"}...], "events": bool}. Segments that overlap a range
    are deleted whole. With events=true the detections in those ranges go too (favourites are kept)."""
    b = await request.json()
    ok = allowed_cams(request)
    ranges = b.get("ranges") or []
    if not ranges or len(ranges) > 2000:
        raise HTTPException(400, "nothing to delete")
    a = A()

    def work():
        n = size = evn = 0
        for r in ranges:
            cam, s, e = str(r["camera"]), float(r["start"]), float(r["end"])
            if ok is not None and cam not in ok:
                continue
            rows = a.db.query("SELECT id, path, size FROM recordings WHERE camera=? AND start<? AND end>?", (cam, e, s))
            n += len(rows); size += sum(x["size"] or 0 for x in rows)
            a._delete_recordings(rows)
            if b.get("events"):
                evs = a.db.query("SELECT id FROM events WHERE camera=? AND start>=? AND start<? AND COALESCE(favorite,0)=0", (cam, s, e))
                for ev in evs:
                    a.delete_event_files(cam, ev["id"])
                a.db.execute("DELETE FROM events WHERE camera=? AND start>=? AND start<? AND COALESCE(favorite,0)=0", (cam, s, e))
                evn += len(evs)
        return n, size, evn

    n, size, evn = await asyncio.to_thread(work)
    u = user_of(request)
    log.info("%s deleted %d recording segments (%s)%s", (u or {}).get("username", "someone"), n, f"{size / 2**30:.1f} GB",
             f" and {evn} detections" if evn else "")
    try:
        await asyncio.to_thread(a._retention)  # refresh storage figures and tidy empty folders
    except Exception:  # noqa: BLE001
        pass
    return {"ok": True, "segments": n, "bytes": size, "events": evn}


@api.get("/api/recordings/{rec_id}.mp4")
def recording_file(rec_id: int):
    rows = A().db.query("SELECT path FROM recordings WHERE id=?", (rec_id,))
    if not rows or not os.path.exists(rows[0]["path"]):
        raise HTTPException(404)
    return FileResponse(rows[0]["path"], media_type="video/mp4",
                        headers={"Cache-Control": "private, max-age=86400"})


@api.get("/api/cameras/{cam_id}/preview")
def preview(cam_id: str, ts: float):
    cam_or_404(cam_id)
    for delta in (0, -10, 10, -20, 20, -30, 30, -60, 60):
        t = ts + delta
        dt = datetime.fromtimestamp(t, timezone.utc)
        d = os.path.join(A().storage, "previews", cam_id, dt.strftime("%Y-%m-%d"), dt.strftime("%H"))
        if not os.path.isdir(d):
            continue
        base = int(t) - int(t) % 10
        for cand in range(base - 9, base + 10):
            p = os.path.join(d, f"{cand}.jpg")
            if os.path.exists(p):
                return FileResponse(p, media_type="image/jpeg", headers={"Cache-Control": "max-age=86400"})
    raise HTTPException(404)


def _export(cam_id: str, start: float, end: float) -> str:
    segs = A().db.query("SELECT path,start,end FROM recordings WHERE camera=? AND end>? AND start<? ORDER BY start",
                        (cam_id, start, end))
    segs = [s for s in segs if os.path.exists(s["path"])]
    if not segs:
        raise HTTPException(404, "no recordings in range")
    fd, listfile = tempfile.mkstemp(suffix=".txt")
    with os.fdopen(fd, "w") as f:
        for s in segs:
            f.write(f"file '{s['path']}'\n")
    out = tempfile.mktemp(suffix=".mp4")
    offset = max(0.0, start - segs[0]["start"])
    cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-ss", f"{offset:.2f}", "-f", "concat", "-safe", "0",
           "-i", listfile, "-t", f"{end - start:.2f}", "-c", "copy", "-movflags", "+faststart", out]
    subprocess.run(cmd, timeout=300)
    os.remove(listfile)
    if not os.path.exists(out):
        raise HTTPException(500, "export failed")
    return out


def _download(path: str, name: str) -> FileResponse:
    return FileResponse(path, media_type="video/mp4", filename=name, background=BackgroundTask(os.remove, path))


@api.get("/api/cameras/{cam_id}/export.mp4")
async def export_range(cam_id: str, start: float, end: float):
    cam_or_404(cam_id)
    if end - start > 4 * 3600:
        raise HTTPException(400, "max 4 hours per export")
    path = await asyncio.to_thread(_export, cam_id, start, end)
    stamp = datetime.fromtimestamp(start).strftime("%Y%m%d-%H%M%S")
    return _download(path, f"{cam_id}-{stamp}.mp4")


# ------------------------------------------------------------------ events
@api.get("/api/events")
def list_events(request: Request, camera: str | None = None, label: str | None = None, zone: str | None = None,
                sub_label: str | None = None, after: float | None = None, before: float | None = None,
                favorite: bool | None = None, limit: int = 100):
    ok = allowed_cams(request)
    if ok is not None and camera and camera not in ok:
        return []
    n = min(limit, 500)
    if camera and len(_with_lenses(camera)) > 1:
        # one list for the camera, both lenses, newest first
        evs = sorted((e for cid in _with_lenses(camera) for e in A().db.events(cid, label, zone, sub_label, after, before, favorite, n)),
                     key=lambda e: e["start"], reverse=True)[:n]
    else:
        evs = A().db.events(camera, label, zone, sub_label, after, before, favorite, n * (1 if ok is None or camera else 4))
    if ok is not None:
        evs = [e for e in evs if e["camera"] in ok][:min(limit, 500)]
    for e in evs:
        e["active"] = e["id"] in A().active_events
        _lens_of(e)
    return evs


@api.get("/api/events/stats")
def event_stats(request: Request, after: float, before: float | None = None):
    """How many detections since `after` (the browser's local midnight), by label. For the top-bar counter."""
    ok = allowed_cams(request)
    sql, args = "SELECT camera, label, COUNT(*) n FROM events WHERE start>=?", [after]
    if before is not None:
        sql += " AND start<?"; args.append(before)
    by: dict[str, int] = {}
    cams: dict[str, dict[str, int]] = {}
    for r in A().db.query(sql + " GROUP BY camera, label", tuple(args)):
        if ok is None or r["camera"] in ok:
            by[r["label"]] = by.get(r["label"], 0) + r["n"]
            cams.setdefault(r["camera"], {})[r["label"]] = r["n"]
    return {"total": sum(by.values()), "by_label": by, "by_camera": cams}


@api.get("/api/events/{event_id}")
def get_event(event_id: str):
    ev = A().db.event(event_id)
    if not ev:
        raise HTTPException(404)
    return ev


@api.get("/api/episodes")
def list_episodes(request: Request, after: float | None = None, before: float | None = None, camera: str | None = None, limit: int = 50):
    eps = A().episodes.list(after, before, camera, max(1, min(limit, 200)))
    ok = allowed_cams(request)
    if ok is None:
        return eps
    out = []
    for ep in eps:
        evs = [e for e in ep["events"] if e["camera"] in ok]
        if evs:
            out.append({**ep, "events": evs, "cuts": [c for c in ep["cuts"] if c["camera"] in ok],
                        "cameras": [c for c in ep["cameras"] if c in ok],
                        "camera_names": [n for c, n in zip(ep["cameras"], ep["camera_names"]) if c in ok]})
    return out


@api.get("/api/episodes/{ep_id}")
def get_episode(ep_id: str):
    ep = A().episodes.get(ep_id)
    if not ep:
        raise HTTPException(404)
    return ep


@api.post("/api/episodes/{ep_id}/summarize")
async def summarize_episode(ep_id: str):
    try:
        ep = await asyncio.to_thread(A().episodes.summarize, ep_id)
    except RuntimeError as e:
        raise HTTPException(400, str(e))
    except Exception as e:  # noqa: BLE001
        raise HTTPException(502, f"AI: {e}")
    if not ep:
        raise HTTPException(404)
    return ep


@api.get("/api/events/{event_id}/{kind}.jpg")
def event_image(event_id: str, kind: str):
    ev = A().db.event(event_id)
    if not ev or kind not in ("thumb", "snap"):
        raise HTTPException(404)
    p = os.path.join(A().storage, "events", ev["camera"], f"{event_id}-{kind}.jpg")
    if not os.path.exists(p):
        raise HTTPException(404)
    cache = "no-store" if event_id in A().active_events else "private, max-age=86400"
    return FileResponse(p, media_type="image/jpeg", headers={"Cache-Control": cache})


@api.get("/api/events/{event_id}/clip.mp4")
async def event_clip(event_id: str):
    ev = A().db.event(event_id)
    if not ev:
        raise HTTPException(404)
    st = A().cfg.storage
    end = ev["end"] or time.time()
    path = await asyncio.to_thread(_export, ev["camera"], ev["start"] - st["pre_capture"], end + st["post_capture"])
    stamp = datetime.fromtimestamp(ev["start"]).strftime("%Y%m%d-%H%M%S")
    return _download(path, f"{ev['camera']}-{ev['label']}-{stamp}.mp4")


@api.post("/api/events/{event_id}/favorite")
async def favorite_event(event_id: str, request: Request):
    body = await request.json()
    A().db.execute("UPDATE events SET favorite=? WHERE id=?", (int(bool(body.get("favorite"))), event_id))
    return {"ok": True}


@api.delete("/api/events/{event_id}")
def delete_event(event_id: str):
    ev = A().db.event(event_id)
    if not ev:
        raise HTTPException(404)
    A().delete_event_files(ev["camera"], event_id)
    A().db.execute("DELETE FROM events WHERE id=?", (event_id,))
    return {"ok": True}


@api.get("/api/stream")
async def event_stream(request: Request):
    """Server-sent events: live event + status updates for the UI."""
    q: asyncio.Queue = asyncio.Queue(maxsize=200)
    A().subscribers.add(q)
    ok = allowed_cams(request)

    def visible(data: str) -> bool:
        if ok is None:
            return True
        try:
            m = json.loads(data)
        except ValueError:
            return True
        cam = (m.get("event") or {}).get("camera") or m.get("camera") or (m.get("notice") or {}).get("camera")
        return not cam or cam in ok

    async def gen():
        try:
            yield "retry: 3000\n\n"
            while not await request.is_disconnected():
                try:
                    data = await asyncio.wait_for(q.get(), timeout=15)
                    if not visible(data):
                        continue
                    yield f"data: {data}\n\n"
                except asyncio.TimeoutError:
                    yield ": ping\n\n"
        finally:
            A().subscribers.discard(q)

    return StreamingResponse(gen(), media_type="text/event-stream", headers={"Cache-Control": "no-store"})


# ------------------------------------------------------------------ notification centre
@api.get("/api/notifications")
def notifications(request: Request, limit: int = 50, before: float | None = None, kinds: str = ""):
    r = A().notices.list(limit, before, [k for k in kinds.split(",") if k] or None)
    ok = allowed_cams(request)
    u = user_of(request) or {}
    if ok is not None:
        r["items"] = [n for n in r["items"] if not n.get("camera") or n["camera"] in ok]
    if not (u.get("owner") or "settings" in u.get("perms", ())):  # storage/detector notices are for whoever looks after the system
        r["items"] = [n for n in r["items"] if n["kind"] not in ("storage", "detector", "system")]
    return r


@api.post("/api/notifications/read")
async def notifications_read(request: Request):
    """{"ids": [1, 2]} or {} for all."""
    b = await request.json() if (await request.body()) else {}
    A().notices.mark_read([int(i) for i in b.get("ids") or []] or None)
    return {"ok": True}


@api.delete("/api/notifications")
async def notifications_clear(request: Request):
    """Body {"ids": [...]} deletes some; no body deletes all."""
    b = await request.json() if (await request.body()) else {}
    A().notices.clear([int(i) for i in b.get("ids") or []] or None)
    return {"ok": True}


@api.post("/api/notifications/mute")
async def notifications_mute(request: Request):
    """{"minutes": 60} pauses pop-ups and phone pushes; 0 unmutes."""
    b = await request.json()
    return {"muted_until": A().notices.mute(float(b.get("minutes") or 0))}


# ------------------------------------------------------------------ faces
def faces_or_404():
    if not A().faces:
        raise HTTPException(404, "face recognition is disabled")
    return A().faces


@api.get("/api/faces")
def faces():
    f = faces_or_404()
    allu = sorted(os.listdir(f.unknown_dir), reverse=True)
    return {"people": f.people(), "unknown": allu[:100], "unknown_total": len(allu)}


@api.get("/api/faces/image/{name}/{file}")
def face_image(name: str, file: str):
    f = faces_or_404()
    p = os.path.join(f.dir, os.path.basename(name), os.path.basename(file))
    if not os.path.exists(p):
        raise HTTPException(404)
    return FileResponse(p, media_type="image/jpeg")


@api.post("/api/faces/{name}")
async def add_face(name: str, file: UploadFile):
    f = faces_or_404()
    name = slugify(name)
    if not name:
        raise HTTPException(400, "name required")
    ok = await asyncio.to_thread(f.add_image, name, await file.read())
    if not ok:
        raise HTTPException(400, "no face found in that image")
    return {"ok": True}


@api.post("/api/faces/unknown/{file}/assign")
async def assign_face(file: str, request: Request):
    f = faces_or_404()
    name = slugify((await request.json()).get("name", ""))
    if not name or not await asyncio.to_thread(f.assign_unknown, file, name):
        raise HTTPException(400)
    return {"ok": True}


@api.delete("/api/faces/{name}/{file}")
def delete_face(name: str, file: str):
    """Remove one photo of a person, or one unknown face (name "_unknown")."""
    f = faces_or_404()
    p = os.path.join(f.dir, os.path.basename(name), os.path.basename(file))
    if os.path.exists(p):
        os.remove(p)
        if name != "_unknown":
            d = os.path.dirname(p)
            if not os.listdir(d):
                os.rmdir(d)  # last photo gone: the person goes too
            f.reload()
    return {"ok": True}


@api.delete("/api/faces/{name}")
def delete_person(name: str):
    """Forget a person (all their photos). "_unknown" clears every unknown face."""
    import shutil
    f = faces_or_404()
    name = os.path.basename(name)
    d = os.path.join(f.dir, name)
    if name == "_unknown":
        for x in os.listdir(f.unknown_dir):
            try:
                os.remove(os.path.join(f.unknown_dir, x))
            except OSError:
                pass
        return {"ok": True}
    if not name or not os.path.isdir(d):
        raise HTTPException(404, "No such person")
    shutil.rmtree(d)
    f.reload()
    return {"ok": True}


@api.post("/api/faces/{name}/rename")
async def rename_person(name: str, request: Request):
    """{"name": "New name"} - merges into that person if they already exist."""
    import shutil
    f = faces_or_404()
    old = os.path.join(f.dir, os.path.basename(name))
    new_name = slugify((await request.json()).get("name", ""))
    if not os.path.isdir(old) or name == "_unknown":
        raise HTTPException(404, "No such person")
    if not new_name or new_name == "_unknown":
        raise HTTPException(400, "Enter a name")
    new = os.path.join(f.dir, new_name)
    if os.path.abspath(new) != os.path.abspath(old):
        if os.path.isdir(new):
            for x in os.listdir(old):
                dst = os.path.join(new, x)
                if os.path.exists(dst):
                    dst = os.path.join(new, f"{int(time.time() * 1000)}-{x}")
                shutil.move(os.path.join(old, x), dst)
            os.rmdir(old)
        else:
            os.rename(old, new)
    await asyncio.to_thread(f.reload)
    return {"ok": True, "name": new_name}


# ------------------------------------------------------------------ auth
from .auth import SESSION_COOKIE, SESSION_DAYS  # noqa: E402


@api.get("/api/auth/status")
def auth_status(request: Request):
    from .auth import public_user
    a = A()
    u = a.auth.identify(request.headers, request.cookies, request.query_params, ip_of(request))
    return {"auth_required": a.auth.enabled, "authenticated": u is not None,
            "username": u["username"] if u else None, "me": public_user(u) if u else None,
            "version": sentinel_version()}


@api.post("/api/auth/login")
async def login(request: Request):
    body = await request.json()
    a = A()
    if not a.auth.enabled:
        return {"ok": True, "token": None}
    ip = ip_of(request)
    wait = a.auth.throttle.wait(ip)
    if wait:
        raise HTTPException(429, f"Too many wrong passwords. Try again in {wait // 60} min {wait % 60} s.",
                            headers={"Retry-After": str(wait)})
    username = str(body.get("username", "")).strip()
    who = a.auth.check_password(username, str(body.get("password", "")))
    if not who:
        a.auth.throttle.fail(ip, username[:40])
        await asyncio.sleep(1)  # slow down guessing
        raise HTTPException(401, "Wrong username or password")
    a.auth.throttle.ok(ip)
    name = str(body.get("device") or request.headers.get("user-agent", "browser"))[:80]
    token = a.auth.create(name, "session", SESSION_DAYS, who["id"])
    resp = JSONResponse({"ok": True, "token": token})
    resp.set_cookie(SESSION_COOKIE, token, max_age=SESSION_DAYS * 86400, httponly=True, samesite="lax",
                    secure=request.url.scheme == "https")
    return resp


@api.post("/api/auth/logout")
def logout(request: Request):
    tok = request.cookies.get(SESSION_COOKIE)
    if tok:
        A().auth.revoke_token(tok)
    resp = JSONResponse({"ok": True})
    resp.delete_cookie(SESSION_COOKIE)
    return resp


@api.get("/api/auth/session")
def session_from_token(request: Request, next: str = "/"):
    """Turns a ?token= into a cookie session (the mobile app opens the web UI this way)."""
    tok = request.query_params.get("token")
    resp = RedirectResponse(next if next.startswith("/") else "/")
    if tok and A().auth.validate(tok):
        resp.set_cookie(SESSION_COOKIE, tok, max_age=SESSION_DAYS * 86400, httponly=True, samesite="lax",
                        secure=request.url.scheme == "https")
    return resp


@api.get("/api/auth/tokens")
def list_tokens(request: Request):
    uid = (user_of(request) or {}).get("id") or None
    return {"api": A().auth.list("api", uid), "sessions": A().auth.list("session", uid)}


@api.post("/api/auth/tokens")
async def create_token(request: Request):
    name = str((await request.json()).get("name") or "API token")[:80]
    return {"token": A().auth.create(name, "api", None, (user_of(request) or {}).get("id"))}


@api.delete("/api/auth/tokens/{token_id}")
def delete_token(request: Request, token_id: int):
    owner = A().auth.token_owner(token_id)
    me = (user_of(request) or {}).get("id") or 0
    if owner is None:
        raise HTTPException(404)
    if owner != me and not (user_of(request) or {}).get("owner"):
        raise HTTPException(403, "That isn't your token")
    A().auth.revoke(token_id)
    return {"ok": True}


# ------------------------------------------------------------------ users (admin)
@api.get("/api/users")
def list_users():
    from .auth import PERMS, ROLES, public_user
    a = A()
    return {"users": [public_user(u) for u in a.auth.users()], "owner": a.auth.owner()["username"],
            "perms": PERMS, "roles": ROLES}


async def _save_user(request: Request, uid: int | None):
    b = await request.json()
    cams = b.get("cameras")
    try:
        new = A().auth.save_user(uid, str(b.get("username") or ""), str(b.get("role") or "member"), list(b.get("perms") or []),
                                 [str(c) for c in cams] if isinstance(cams, list) else None, b.get("password") or None,
                                 bool(b.get("disabled")), str(b.get("note") or ""))
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:  # noqa: BLE001
        if "UNIQUE" in str(e):
            raise HTTPException(400, "There's already a user with that name")
        raise
    return {"ok": True, "id": new}


@api.post("/api/users")
async def create_user(request: Request):
    return await _save_user(request, None)


@api.put("/api/users/{uid}")
async def update_user(uid: int, request: Request):
    if not A().auth.db.query("SELECT id FROM users WHERE id=?", (uid,)):
        raise HTTPException(404)
    return await _save_user(request, uid)


@api.delete("/api/users/{uid}")
def delete_user(uid: int):
    A().auth.delete_user(uid)
    return {"ok": True}


@api.post("/api/me/password")
async def change_my_password(request: Request):
    """Any user changes their own password (the admin account uses Settings → Account)."""
    from .auth import verify_password
    u = user_of(request)
    b = await request.json()
    if not u or u.get("owner"):
        raise HTTPException(400, "The admin account's password is changed in Settings → Account")
    row = A().auth.db.query("SELECT pw FROM users WHERE id=?", (u["id"],))
    if not row or not verify_password(str(b.get("current") or ""), row[0]["pw"]):
        raise HTTPException(400, "Your current password isn't right")
    try:
        A().auth.set_password(u["id"], str(b.get("password") or ""))
    except ValueError as e:
        raise HTTPException(400, str(e))
    return {"ok": True}


# ------------------------------------------------------------------ live (go2rtc proxy: WebRTC / MSE signalling)
@api.websocket("/api/live/ws")
async def live_ws(ws: WebSocket, src: str):
    from .auth import can
    a = A()
    u = a.auth.identify(ws.headers, ws.cookies, ws.query_params, ip_of(ws))
    if not u:
        await ws.close(code=4401)
        return
    if not can(u, "live", src.split("_sub")[0]):
        await ws.close(code=4403)
        return
    if not a.go2rtc or not a.go2rtc.healthy or src.split("_sub")[0] not in a.cameras:
        await ws.close(code=4404)
        return
    import websockets
    await ws.accept()
    url = f"ws://127.0.0.1:{a.cfg.go2rtc['api_port']}/api/ws?src={src}"
    try:
        async with websockets.connect(url, max_size=None, open_timeout=5) as up:
            async def down():
                async for msg in up:
                    if isinstance(msg, bytes):
                        await ws.send_bytes(msg)
                    else:
                        await ws.send_text(msg)

            async def upward():
                while True:
                    m = await ws.receive()
                    if m["type"] == "websocket.disconnect":
                        break
                    if m.get("bytes") is not None:
                        await up.send(m["bytes"])
                    elif m.get("text") is not None:
                        await up.send(m["text"])

            tasks = [asyncio.create_task(down()), asyncio.create_task(upward())]
            await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for t in tasks:
                t.cancel()
    except (WebSocketDisconnect, OSError) as e:
        log.debug("live ws closed: %s", e)
    except Exception as e:  # noqa: BLE001
        log.debug("live ws error: %s", e)
    finally:
        try:
            await ws.close()
        except Exception:  # noqa: BLE001 - already closed by the client
            pass


# ------------------------------------------------------------------ PTZ
def ptz_for(cam_id: str):
    a = A()
    cam = cam_or_404(cam_id)
    if cam_id not in a.ptz_cache:
        from .ptz import make_ptz
        a.ptz_cache[cam_id] = make_ptz(cam.cfg)
    p = a.ptz_cache[cam_id]
    if not p:
        raise HTTPException(404, "PTZ is not configured for this camera")
    return p


@api.post("/api/cameras/{cam_id}/ptz")
async def ptz_cmd(cam_id: str, request: Request):
    """{"action": "move", "pan": -1..1, "tilt": -1..1, "zoom": -1..1, "speed": 0..1} | {"action": "stop"} |
    {"action": "nudge", ...move fields, "ms": 180} (move, then stop after ms, timed on the server) |
    {"action": "preset", "preset": "1"}"""
    b = await request.json()
    cfg = via_ha(cam_id)
    if cfg is not None:
        # Reolink plugin in Home Assistant mode: move with HA's PTZ buttons, nothing goes to the NVR directly.
        from . import hass
        act = b.get("action")
        try:
            if act in ("move", "nudge"):
                await asyncio.to_thread(hass.ptz_move, A(), cfg, float(b.get("pan", 0)), float(b.get("tilt", 0)), float(b.get("zoom", 0)))
                if act == "nudge":
                    ms = float(b.get("ms") or 150) * float((cfg.ptz or {}).get("step") or 1)
                    await asyncio.sleep(max(0.15, ms / 1000))
                    await asyncio.to_thread(hass.ptz_stop, A(), cfg)
            elif act == "stop":
                await asyncio.to_thread(hass.ptz_stop, A(), cfg)
            elif act == "preset":
                await asyncio.to_thread(hass.goto_preset, A(), cfg, b["preset"])
            else:
                raise HTTPException(400, "unknown action")
            return {"ok": True}
        except HTTPException:
            raise
        except Exception as e:  # noqa: BLE001
            raise HTTPException(502, str(e))
    p = ptz_for(cam_id)
    try:
        act = b.get("action")
        if act == "move":
            await asyncio.to_thread(p.move, float(b.get("pan", 0)), float(b.get("tilt", 0)), float(b.get("zoom", 0)),
                                    float(b.get("speed", 0.5)))
        elif act == "nudge":
            pc = cam_or_404(cam_id).cfg.ptz or {}
            ms = float(b.get("ms") or 100) * float(pc.get("step") or 1)  # ptz.step scales tap size per camera
            if pc.get("nudge_ms"):
                ms = float(pc["nudge_ms"]) * float(b.get("ms") or 100) / 100
            await asyncio.to_thread(p.nudge, float(b.get("pan", 0)), float(b.get("tilt", 0)), float(b.get("zoom", 0)),
                                    float(b.get("speed", 0.1)), int(ms))
        elif act == "stop":
            await asyncio.to_thread(p.stop)
        elif act == "preset":
            cfg = via_ha(cam_id)
            from . import hass
            if cfg is not None and hass.entities_for(A(), cfg).get("preset"):
                await asyncio.to_thread(hass.goto_preset, A(), cfg, b["preset"])
            else:
                await asyncio.to_thread(p.goto, str(b["preset"]))
        else:
            raise HTTPException(400, "unknown action")
    except HTTPException:
        raise
    except Exception as e:  # noqa: BLE001
        raise HTTPException(502, str(e))
    return {"ok": True}


# ------------------------------------------------------------------ Reolink camera features
def via_ha(cam_id: str):
    """The camera, when the Reolink plugin sends its controls through Home Assistant; else None."""
    from . import hass
    if not hass.client(A()):
        return None
    return cam_or_404(cam_id).cfg


def reolink_for(cam_id: str):
    from . import hass
    if hass.settings(A()).get("enabled") is False:
        raise HTTPException(404, "The Reolink plugin is turned off (Settings → Plugins → Reolink)")
    cam = cam_or_404(cam_id)
    rc = A().reolink.get(cam_id, cam.cfg)
    if not rc:
        raise HTTPException(404, "This camera isn't set up as a Reolink (add a reolink: block or use Reolink PTZ settings)")
    return rc


@api.get("/api/cameras/{cam_id}/reolink")
async def reolink_state(cam_id: str, fresh: int = 0):
    """What this Reolink camera (or NVR channel) supports, and the current state of each feature."""
    cfg = via_ha(cam_id)
    if cfg is not None:
        from . import hass
        try:
            return await asyncio.to_thread(hass.state, A(), cfg)
        except Exception as e:  # noqa: BLE001
            raise HTTPException(502, f"Couldn't reach Home Assistant: {e}")
    rc = reolink_for(cam_id)
    try:
        # The page polls; the NVR pushes its changes, so only re-read when it said something changed (or every 5 min).
        if fresh or rc.stale(300):
            return await asyncio.to_thread(rc.refresh)
        return rc.state()
    except Exception as e:  # noqa: BLE001
        raise HTTPException(502, f"Couldn't talk to the camera: {e}")


@api.get("/api/cameras/{cam_id}/reolink/debug")
async def reolink_debug(cam_id: str):
    """Per-command answers from the camera/NVR, to see why a control is missing or failing."""
    rc = reolink_for(cam_id)
    try:
        d = await asyncio.to_thread(rc.debug)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(502, f"Couldn't talk to the camera: {e}")
    return {"target": {k: v for k, v in rc.t.items() if k != "password"}, "answers": d}


@api.post("/api/cameras/{cam_id}/reolink")
async def reolink_set(cam_id: str, request: Request):
    """{"feature": "floodlight", "value": true | {"on", "brightness", "mode"}} - see server/reolink.py for features."""
    b = await request.json()
    cfg = via_ha(cam_id)
    if cfg is not None:
        from . import hass
        try:
            await asyncio.to_thread(hass.set_feature, A(), cfg, str(b["feature"]), b.get("value"))
            return await asyncio.to_thread(hass.state, A(), cfg)
        except KeyError:
            raise HTTPException(400, "feature is required")
        except Exception as e:  # noqa: BLE001
            raise HTTPException(502, str(e))
    rc = reolink_for(cam_id)
    try:
        await asyncio.to_thread(rc.set, str(b["feature"]), b.get("value"))
        if b["feature"] == "reboot":
            return {"ok": True}
        return await asyncio.to_thread(rc.refresh)
    except KeyError:
        raise HTTPException(400, "feature is required")
    except Exception as e:  # noqa: BLE001
        raise HTTPException(502, str(e))


def _quick(caps: list[dict], roles: dict | None = None) -> dict:
    """The big buttons on top of the controls: the floodlight and siren, when the camera has them."""
    roles = roles or {}
    ids = {c["id"] for c in caps}
    fl = roles.get("floodlight") or next((c["id"] for c in caps if c["domain"] == "light" and re.search(r"floodlight", c["id"]) and not c["sub"]), None)
    si = roles.get("siren") or next((c["id"] for c in caps if c["domain"] == "siren" and not c["sub"]), None)
    return {k: v for k, v in (("floodlight", fl), ("siren", si)) if v and v in ids}


def _caps_direct(cam_id: str, fresh: bool) -> dict:
    from . import baichuan
    from .reolink import target_for
    from . import hass
    if hass.settings(A()).get("enabled") is False:
        raise HTTPException(404, "The Reolink plugin is turned off (Settings → Plugins → Reolink)")
    t = target_for(cam_or_404(cam_id).cfg)
    if not t:
        raise HTTPException(404, "This camera isn't set up as a Reolink")
    if not baichuan.AVAILABLE:
        raise HTTPException(501, "Reolink support needs the reolink_aio package. Update Sentinel.")
    r = baichuan.capabilities(t, fresh)
    return {"via": "reolink", **r, "quick": _quick(r["capabilities"]), "note": None, "updated": time.time()}


@api.get("/api/cameras/{cam_id}/reolink/capabilities")
async def reolink_capabilities(cam_id: str, fresh: int = 0):
    """Every control this camera has, with its current value. Asked from the camera / NVR through reolink_aio
    (or from Home Assistant when the plugin is set to go through it)."""
    cfg = via_ha(cam_id)
    try:
        if cfg is not None:
            from . import hass
            st = await asyncio.to_thread(hass.state, A(), cfg)
            return {"via": "home_assistant", "capabilities": st["capabilities"], "device": st["device"], "note": st["note"],
                    "quick": _quick(st["capabilities"], st["entities"]), "updated": st["updated"]}
        return await asyncio.to_thread(_caps_direct, cam_id, bool(fresh))
    except HTTPException:
        raise
    except Exception as e:  # noqa: BLE001
        raise HTTPException(502, f"Couldn't read the camera's controls: {e}")


@api.post("/api/cameras/{cam_id}/reolink/capabilities")
async def reolink_capability_set(cam_id: str, request: Request):
    """Change one control. {"id": capability id from GET, "value": ...}"""
    b = await request.json()
    cid = str(b.get("id") or "")
    cfg = via_ha(cam_id)
    try:
        if cfg is not None:
            from . import hass
            await asyncio.to_thread(hass.control, A(), cfg, cid, b.get("value"))
            await asyncio.sleep(0.6)
        else:
            from . import baichuan
            from .reolink import target_for
            t = target_for(cam_or_404(cam_id).cfg)
            if not t:
                raise HTTPException(404, "This camera isn't set up as a Reolink")
            await asyncio.to_thread(baichuan.capability_set, t, cid, b.get("value"))
    except HTTPException:
        raise
    except Exception as e:  # noqa: BLE001
        raise HTTPException(502, str(e))
    return await reolink_capabilities(cam_id)


@api.post("/api/cameras/{cam_id}/reolink/entity")
async def reolink_entity(cam_id: str, request: Request):
    """Home Assistant mode: change one of the camera's own capabilities. {"entity_id", "value"}"""
    from . import hass
    cfg = via_ha(cam_id)
    if cfg is None:
        raise HTTPException(400, "Only when the Reolink plugin goes through Home Assistant")
    b = await request.json()
    try:
        await asyncio.to_thread(hass.control, A(), cfg, str(b.get("entity_id") or ""), b.get("value"))
        await asyncio.sleep(0.6)  # let HA pick up the camera's new state
        return await asyncio.to_thread(hass.state, A(), cfg)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(502, str(e))


@api.post("/api/cameras/{cam_id}/reolink/ptz")
async def reolink_ptz(cam_id: str, request: Request):
    """{"action": "preset_save", "id"?, "name"} | preset_rename {id, name} | preset_delete {id} | preset_goto {id} |
    patrol_start/patrol_stop {id} | patrol_save {id, name, presets:[{id, dwell, speed}]} |
    guard_set | guard_goto | guard_enable | guard_disable {timeout?} | calibrate"""
    b = await request.json()
    a = b.get("action", "")
    cfg = via_ha(cam_id)
    if cfg is not None:
        from . import hass
        if a != "preset_goto":
            raise HTTPException(400, "Through Home Assistant, presets can be used but not edited. Edit them in the Reolink app, "
                                     "or switch the Reolink plugin to direct control.")
        try:
            await asyncio.to_thread(hass.goto_preset, A(), cfg, b["id"])
            return await asyncio.to_thread(hass.state, A(), cfg)
        except Exception as e:  # noqa: BLE001
            raise HTTPException(502, str(e))
    rc = reolink_for(cam_id)
    try:
        if a == "preset_save":
            await asyncio.to_thread(rc.preset_save, b.get("id"), str(b.get("name") or ""))
        elif a == "preset_rename":
            await asyncio.to_thread(rc.preset_rename, int(b["id"]), str(b["name"]))
        elif a == "preset_delete":
            await asyncio.to_thread(rc.preset_delete, int(b["id"]))
        elif a == "preset_goto":
            await asyncio.to_thread(rc.preset_goto, int(b["id"]), int(b.get("speed") or 32))
        elif a in ("patrol_start", "patrol_stop"):
            await asyncio.to_thread(rc.patrol, int(b.get("id", 0)), a == "patrol_start")
        elif a == "patrol_save":
            await asyncio.to_thread(rc.patrol_save, int(b.get("id", 0)), str(b.get("name") or ""), list(b.get("presets") or []))
        elif a.startswith("guard_"):
            await asyncio.to_thread(rc.guard, a[6:], b.get("timeout"))
        elif a == "calibrate":
            await asyncio.to_thread(rc.calibrate)
        else:
            raise HTTPException(400, "unknown action")
        A().ptz_cache.pop(cam_id, None)
        return await asyncio.to_thread(rc.refresh)
    except HTTPException:
        raise
    except Exception as e:  # noqa: BLE001
        raise HTTPException(502, str(e))


# ------------------------------------------------------------------ two-way audio
@api.get("/api/cameras/{cam_id}/chimes")
async def camera_chimes(cam_id: str):
    """The doorbell's paired Reolink chimes with their settings (volume, light, ringtone per event, silent mode)."""
    if via_ha(cam_id) is not None:
        return {"chimes": [], "doorbell": False, "note": "The Reolink plugin goes through Home Assistant: manage the chime "
                "there (its ringtone and volume controls) or in the Reolink app."}
    from . import baichuan
    c = cam_or_404(cam_id).cfg
    from .reolink import target_for
    t = target_for(c)
    if not t:
        raise HTTPException(400, "Not a Reolink camera")
    if baichuan.AVAILABLE and time.time() - _CHIME_BC_FAIL.get(cam_id, (0, ""))[0] > 300:
        try:
            r = await asyncio.to_thread(baichuan.chimes, t)
            _CHIME_BC_FAIL.pop(cam_id, None)
            return {**r, "tones": CHIME_TONE_NAMES, "via": "reolink_aio"}
        except Exception as e:  # noqa: BLE001
            log.info("chimes over reolink_aio failed on %s: %s", cam_id, e)
            err = str(e)
            _CHIME_BC_FAIL[cam_id] = (time.time(), err)
    elif baichuan.AVAILABLE:
        err = _CHIME_BC_FAIL[cam_id][1]
    else:
        err = "reolink_aio not installed"
    # Fallback: what the plain HTTP API reports (volume, light, no per-event ringtones)
    rc = A().reolink.get(cam_id, c)
    st = await asyncio.to_thread(rc.refresh) if rc else {}
    ch = [dict(x, tones=[], version=None, silent=0) for x in (st.get("features", {}).get("chimes") or [])]
    return {"chimes": ch, "doorbell": bool(st.get("features", {}).get("doorbell_light") or st.get("features", {}).get("quick_reply")) or None,
            "tones": CHIME_TONE_NAMES, "via": "http", "note": err}


@api.post("/api/cameras/{cam_id}/chimes/{chime_id}")
async def camera_chime_set(cam_id: str, chime_id: int, request: Request):
    if via_ha(cam_id) is not None:
        raise HTTPException(400, "The Reolink plugin goes through Home Assistant: change the chime there or in the Reolink app")
    from . import baichuan
    from .reolink import target_for
    c = cam_or_404(cam_id).cfg
    t = target_for(c)
    if not t:
        raise HTTPException(400, "Not a Reolink camera")
    v = await request.json()
    try:
        if baichuan.AVAILABLE and cam_id not in _CHIME_BC_FAIL:
            return await asyncio.to_thread(baichuan.chime_set, t, chime_id, v)
        # HTTP fallback covers volume, light and test ring
        cam_r = A().reolink.get(cam_id, c)
        if "ring" in v:
            await asyncio.to_thread(cam_r.set, "chime", {"id": chime_id, "ring": v["ring"]})
        else:
            await asyncio.to_thread(cam_r.set, "chime", {"id": chime_id, **{k: v[k] for k in ("volume", "led") if k in v}})
        return {"ok": True}
    except Exception as e:  # noqa: BLE001
        raise HTTPException(502, str(e))


_CHIME_BC_FAIL: dict[str, tuple[float, str]] = {}
CHIME_TONE_NAMES = {-1: "Off", 0: "Citybird", 1: "Original tune", 2: "Piano key", 3: "Loop", 4: "Attraction", 5: "Hop hop",
                    6: "Good day", 7: "Operetta", 8: "Moonlight", 9: "Way back home"}


@api.get("/api/cameras/{cam_id}/talk/check")
async def talk_check(cam_id: str):
    """Ask the camera whether it accepts audio back (RTSP/ONVIF backchannel)."""
    from .config import _expand_env
    from .talk import probe_backchannel
    c = cam_or_404(cam_id).cfg
    if c.talk == "reolink":
        r = await _bc_check(cam_id, c)
        r.update(configured=c.talk, mode="reolink")
        return r
    url = _expand_env(c.talk_url or c.record_url or "")
    r = await asyncio.to_thread(probe_backchannel, url)
    r["configured"] = c.talk
    r["https_port"] = int(cfg.server.get("https_port") or 0)
    return r


def _bc_target(c):
    from .reolink import target_for
    t = target_for(c)
    if not t:
        raise HTTPException(400, "This camera isn't set up as a Reolink camera. Fill in Reolink controls in its settings.")
    return t


async def _bc_check(cam_id, c) -> dict:
    from . import baichuan
    if not baichuan.AVAILABLE:
        return {"supported": False, "detail": "Talk over Reolink's protocol needs the reolink_aio package. Update Sentinel to install it."}
    return await baichuan.check_talk(_bc_target(c))


async def _bc_clip(c, path: str):
    """Decode a recorded clip to PCM and send it over Reolink's protocol."""
    from . import baichuan
    s = await baichuan.open_talk(_bc_target(c))
    try:
        proc = await asyncio.create_subprocess_exec(
            "ffmpeg", "-v", "error", "-i", path, "-ac", "1", "-ar", str(s.a["rate"]), "-af", "volume=1.6", "-f", "s16le", "-",
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
        pcm, err = await proc.communicate()
        if proc.returncode or not pcm:
            raise RuntimeError(f"Couldn't read the recording: {err.decode(errors='replace')[-200:]}")
        await baichuan.talk_pcm(s, pcm)
    finally:
        await baichuan.close_talk(s)


@api.websocket("/api/cameras/{cam_id}/talk/ws")
async def talk_ws(ws: WebSocket, cam_id: str):
    """Live talk over Reolink's protocol: the browser sends 16-bit mono PCM at the rate given in the "ready"
    message, as binary messages, and closes (or sends "stop") when done."""
    from .auth import can
    a = A()
    if not can(a.auth.identify(ws.headers, ws.cookies, ws.query_params, ip_of(ws)), "talk", cam_id):
        await ws.close(code=4401)
        return
    cam = a.cameras.get(cam_id)
    if not cam or cam.cfg.talk != "reolink":
        await ws.close(code=4404)
        return
    from . import baichuan
    await ws.accept()
    try:
        s = await baichuan.open_talk(_bc_target(cam.cfg))
    except Exception as e:  # noqa: BLE001
        await ws.send_json({"type": "error", "value": str(getattr(e, "detail", e))})
        await ws.close()
        return
    await ws.send_json({"type": "ready", "rate": s.a["rate"]})
    try:
        while True:
            m = await ws.receive()
            if m["type"] == "websocket.disconnect" or m.get("text") == "stop":
                break
            if m.get("bytes"):
                await baichuan.talk_pcm(s, m["bytes"])
    except WebSocketDisconnect:
        pass
    except Exception as e:  # noqa: BLE001
        log.warning("talk on %s: %s", cam_id, e)
        try:
            await ws.send_json({"type": "error", "value": str(e)})
        except Exception:  # noqa: BLE001
            pass
    finally:
        try:
            await baichuan.close_talk(s)
        except Exception as e:  # noqa: BLE001
            log.debug("talk close: %s", e)
        try:
            await ws.close()
        except Exception:  # noqa: BLE001
            pass


@api.post("/api/cameras/{cam_id}/talk/test")
async def talk_test(cam_id: str, request: Request):
    """Play a short chime on the camera's speaker, framing the audio one of a few ways (variant a-e), and report
    what the camera answered. {"variant": "a", "remember": false}"""
    from . import baichuan
    cam = cam_or_404(cam_id)
    if cam.cfg.talk != "reolink":
        raise HTTPException(400, "Talk isn't set to Reolink protocol for this camera")
    b = await request.json()
    name = str(b.get("variant") or "a")
    if name not in baichuan.VARIANTS:
        raise HTTPException(400, "variant must be one of " + ", ".join(baichuan.VARIANTS))
    if b.get("remember"):
        baichuan.remember_variant(_bc_target(cam.cfg), name)
        A().cfg  # noqa: B018
        return {"ok": True, "remembered": name}
    r = await baichuan.talk_test(_bc_target(cam.cfg), name)
    log.info("talk test on %s, variant %s: %s", cam_id, name, " | ".join(r["trace"])[:900])
    return r


@api.post("/api/cameras/{cam_id}/talk/clip")
async def talk_clip(cam_id: str, request: Request):
    """Hold-to-talk from the phone app: the request body is a short recorded clip (any format ffmpeg reads)."""
    import tempfile
    from .config import _expand_env
    from .talk import play_clip, probe_backchannel
    a = A()
    c = cam_or_404(cam_id).cfg
    if c.talk == "off":
        raise HTTPException(400, "Two-way audio is off for this camera. Turn it on in the camera's settings under Two-way talk.")
    if c.talk != "reolink" and (not a.go2rtc or not a.go2rtc.healthy):
        raise HTTPException(503, "go2rtc isn't running")
    body = await request.body()
    if not body or len(body) > 8_000_000:
        raise HTTPException(400, "Send an audio clip up to 8 MB")
    if c.talk != "reolink" and cam_id not in a.talk_codec:
        a.talk_codec[cam_id] = (await asyncio.to_thread(probe_backchannel, _expand_env(c.talk_url or c.record_url or ""))).get("codec")
    suffix = {"audio/mp4": ".m4a", "audio/m4a": ".m4a", "audio/aac": ".aac", "audio/webm": ".webm", "audio/ogg": ".ogg",
              "audio/wav": ".wav", "audio/mpeg": ".mp3"}.get(request.headers.get("content-type", "").split(";")[0], ".m4a")
    d = os.path.join(tempfile.gettempdir(), "sentinel-talk")
    os.makedirs(d, exist_ok=True)
    path = os.path.join(d, f"{cam_id}-{int(time.time() * 1000)}{suffix}")
    with open(path, "wb") as f:
        f.write(body)
    try:
        if c.talk == "reolink":
            await _bc_clip(c, path)
        else:
            await asyncio.to_thread(play_clip, a.go2rtc.api, cam_id, path, a.talk_codec.get(cam_id))
    except HTTPException:
        raise
    except Exception as e:  # noqa: BLE001
        raise HTTPException(502, str(e))
    finally:
        async def _cleanup():
            await asyncio.sleep(120)
            try:
                os.remove(path)
            except OSError:
                pass
        asyncio.create_task(_cleanup())
    return {"ok": True}


@api.get("/api/cameras/{cam_id}/ptz/presets")
async def ptz_presets(cam_id: str):
    cfg = via_ha(cam_id)
    if cfg is not None:
        from . import hass
        if hass.entities_for(A(), cfg).get("preset"):
            try:
                return await asyncio.to_thread(hass.presets, A(), cfg)
            except Exception as e:  # noqa: BLE001
                raise HTTPException(502, str(e))
    try:
        return await asyncio.to_thread(ptz_for(cam_id).presets)
    except HTTPException:
        raise
    except Exception as e:  # noqa: BLE001
        raise HTTPException(502, str(e))


# ------------------------------------------------------------------ AI search
@api.post("/api/search")
async def ai_search(request: Request):
    b = await request.json()
    q = str(b.get("q", "")).strip()
    if not q:
        raise HTTPException(400, "query required")
    res = await asyncio.to_thread(A().ai.search, q, str(b.get("tz") or "UTC"), int(b.get("limit", 60)))
    ok = allowed_cams(request)
    if ok is not None:
        res["results"] = [e for e in res["results"] if e.get("camera") in ok]
    for e in res["results"]:
        e["active"] = e["id"] in A().active_events
    return res


@api.post("/api/events/{event_id}/describe")
async def describe_event(event_id: str):
    if not A().ai.task("describe"):
        raise HTTPException(400, "AI descriptions are not configured")
    try:
        return {"description": await asyncio.to_thread(A().ai.describe, event_id)}
    except Exception as e:  # noqa: BLE001
        raise HTTPException(502, str(e))


@api.post("/api/ai/backfill")
async def ai_backfill(request: Request):
    hours = float((await request.json()).get("hours", 24))
    return {"queued": A().ai.backfill(hours)}


@api.post("/api/ai/test")
async def ai_test(request: Request):
    """Test a provider config without saving: {"provider": "ollama", "model": "...", "conf": {...}, "kind": "chat|embed"}"""
    from .ai import Provider
    b = await request.json()
    try:
        p = Provider(b["provider"], b.get("conf") or {})
        if b.get("kind") == "embed":
            v = await asyncio.to_thread(p.embed, b["model"], ["a person walking a dog"])
            return {"ok": True, "result": f"{len(v[0])}-dimensional embedding"}
        out = await asyncio.to_thread(p.chat, b["model"], "Reply with the single word: ready")
        return {"ok": True, "result": out.strip()[:200]}
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "error": str(e)[:400]}


# ------------------------------------------------------------------ push devices (companion app)
@api.post("/api/push/register")
async def push_register(request: Request):
    b = await request.json()
    token = str(b.get("token", ""))
    from .push import EXPO_PREFIXES, FCM_PREFIX
    if not (token.startswith(EXPO_PREFIXES) or (token.startswith(FCM_PREFIX) and 20 < len(token) < 4096)):
        raise HTTPException(400, "expected an Expo push token or fcm:<Firebase token>")
    base = str(b.get("base_url") or "").strip()[:200]
    A().push.register(token, str(b.get("name") or "Phone")[:80], str(b.get("platform") or ""), base if base.startswith(("http://", "https://")) else "",
                      (user_of(request) or {}).get("id") or 0)
    return {"ok": True}


@api.post("/api/push/snooze")
async def push_snooze(request: Request):
    """From a notification's "Snooze 1 h" button: no pushes from that camera to that phone for a while."""
    b = await request.json()
    A().push.snooze(str(b["token"]), str(b["camera"]), float(b.get("minutes") or 60))
    return {"ok": True}


def _my_devices(request) -> list[dict]:
    """The admin sees every phone; other users only their own."""
    u = user_of(request) or {}
    devs = A().push.devices()
    return devs if (u.get("owner") or u.get("role") == "admin") else [d for d in devs if d.get("user_id") == u.get("id")]


def _my_device(request, token: str):
    if not any(d["token"] == token for d in _my_devices(request)):
        raise HTTPException(404, "Phone not found")


@api.get("/api/push/devices")
def push_devices(request: Request):
    return {"devices": _my_devices(request), "stats": A().push.stats, "fcm": A().push.fcm.status()}


@api.get("/api/settings/push/fcm")
def fcm_status():
    return A().push.fcm.status()


@api.put("/api/settings/push/fcm")
async def fcm_upload(request: Request):
    """The Firebase service-account key (JSON), used to send to Android phones. Kept next to config.yml, readable by root only."""
    from .push import FCM_KEY_FILE, check_service_account
    raw = await request.body()
    if len(raw) > 64 * 1024:
        raise HTTPException(400, "That file is too big to be a Firebase key")
    try:
        sa = json.loads(raw)
        check_service_account(sa)
    except ValueError as e:
        raise HTTPException(400, str(e) if not isinstance(e, json.JSONDecodeError) else "That file isn't JSON")
    tmp = FCM_KEY_FILE + ".tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(sa, f)
    os.replace(tmp, FCM_KEY_FILE)
    st = A().push.fcm.status()
    try:  # prove the key works: ask Google for an access token now, rather than at the first doorbell press
        await asyncio.to_thread(A().push.fcm._access_token)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(400, f"Saved, but Google didn't accept it: {e}")
    return {"ok": True, **st}


@api.delete("/api/settings/push/fcm")
def fcm_delete():
    from .push import FCM_KEY_FILE
    try:
        os.remove(FCM_KEY_FILE)
    except FileNotFoundError:
        pass
    return {"ok": True}


@api.put("/api/push/devices")
async def push_update(request: Request):
    b = await request.json()
    _my_device(request, b["token"])
    A().push.update(b["token"], b.get("filters"), b.get("enabled"), b.get("name"))
    return {"ok": True}


@api.post("/api/push/test")
async def push_test(request: Request):
    tok = (await request.json())["token"]
    _my_device(request, tok)
    try:
        await asyncio.to_thread(A().push.test, tok)
    except RuntimeError as e:
        raise HTTPException(502, f"The notification wasn't sent. {e}")
    return {"ok": True}


@api.delete("/api/push/devices")
async def push_delete(request: Request):
    tok = (await request.json())["token"]
    _my_device(request, tok)
    A().push.remove(tok)
    return {"ok": True}


# ------------------------------------------------------------------ settings
SECTIONS = [k for k in DEFAULTS]


MASK = "••••••••"
SECRET_KEYS = ("password", "direct_password", "api_key", "expo_access_token", "ha_token")


def _mask(d):
    if isinstance(d, dict):
        return {k: (MASK if k in SECRET_KEYS and v and not (isinstance(v, str) and v.startswith("{")) else _mask(v))
                for k, v in d.items()}
    if isinstance(d, list):
        return [_mask(x) for x in d]
    return d


def _unmask(new, old):
    """Keep stored secrets when the UI sends the mask back unchanged."""
    if isinstance(new, dict):
        old = old if isinstance(old, dict) else {}
        return {k: (old.get(k) if v == MASK else _unmask(v, old.get(k))) for k, v in new.items()}
    return new


@api.get("/api/settings")
def get_settings():
    c = A().cfg
    raw = c.raw_unexpanded or {}
    return {"sections": {s: _mask(c.effective_section(s)) for s in SECTIONS},
            "cameras": _mask(raw.get("cameras") or {}),
            "cameras": raw.get("cameras") or {}, "objects_available": _model_labels(),
            "providers": _providers()}


def _model_labels() -> list[str]:
    return list(A().detector.labels) if A().detector else []


def _providers() -> list[str]:
    try:
        import onnxruntime as ort
        return ort.get_available_providers()
    except Exception:  # noqa: BLE001
        return ["CPUExecutionProvider"]


def _check_server(b: dict) -> None:
    """Refuse server settings that would leave Sentinel unreachable or that aren't what they look like."""
    def port(v, name, zero_ok=False):
        try:
            n = int(v)
        except (TypeError, ValueError):
            raise HTTPException(400, f"{name} must be a number")
        if (zero_ok and n == 0) or 1 <= n <= 65535:
            return n
        raise HTTPException(400, f"{name} must be between 1 and 65535" + (" (or 0 for off)" if zero_ok else ""))
    p = port(b.get("port", 5080), "HTTP port")
    hp = port(b.get("https_port", 0) or 0, "HTTPS port", zero_ok=True)
    if hp and hp == p:
        raise HTTPException(400, "The HTTP and HTTPS ports must be different")
    tp = b.get("trusted_proxies") or []
    if isinstance(tp, str):
        tp = [x.strip() for x in tp.replace("\n", ",").split(",") if x.strip()]
        b["trusted_proxies"] = tp
    _, bad = proxy_nets(tp)
    if bad:
        raise HTTPException(400, "Not an IP address or range: " + ", ".join(bad))
    for k in ("tls_cert", "tls_key"):
        v = b.get(k)
        if v and not os.path.isfile(str(v)):
            raise HTTPException(400, f"{'Certificate' if k == 'tls_cert' else 'Key'} file not found: {v}")
    if bool(b.get("tls_cert")) != bool(b.get("tls_key")):
        raise HTTPException(400, "Give both a certificate and a key file, or neither (Sentinel then makes its own)")


@api.put("/api/settings/{section}")
async def put_settings(section: str, request: Request):
    if section not in SECTIONS:
        raise HTTPException(404, "unknown section")
    body = await request.json()
    if not isinstance(body, dict):
        raise HTTPException(400, "expected an object")
    if section == "server":
        _check_server(body)
    c = A().cfg
    raw = dict(c.raw_unexpanded or {})
    raw[section] = _unmask(body, c.effective_section(section))
    c.save_raw(raw)
    restart = section not in ("auth", "plugins")
    if section == "plugins":
        from . import hass
        hass.reset()
    if restart:
        A().restart()
    return {"ok": True, "restarting": restart}


@api.put("/api/settings/cameras/{cam_id}")
async def put_camera(cam_id: str, request: Request):
    body = await request.json()
    new_id = slugify(body.pop("id", None) or cam_id)
    if not new_id:
        raise HTTPException(400, "camera id required")
    if not (body.get("record_url") or body.get("url")):
        raise HTTPException(400, "a stream URL is required")
    c = A().cfg
    raw = dict(c.raw_unexpanded or {})
    cams = dict(raw.get("cameras") or {})
    old = cams.get(cam_id, {})
    body = _unmask(body, old)
    if "zones" in old and "zones" not in body:
        body["zones"] = old["zones"]
    if new_id != cam_id:
        cams.pop(cam_id, None)
        if cam_id in A().cameras:
            A().cameras.pop(cam_id).stop()
    cams[new_id] = {k: v for k, v in body.items() if v not in (None, "", [])}
    raw["cameras"] = cams
    c.save_raw(raw)
    await asyncio.to_thread(A().apply_camera, new_id)
    return {"ok": True, "id": new_id}


NOTIFY_KEYS = {"enabled", "labels", "zones", "people", "priority", "snapshot", "describe", "describe_wait", "quiet", "cooldown",
               "loitering", "package_removed"}


@api.put("/api/settings/cameras/{cam_id}/notify")
async def put_camera_notify(cam_id: str, request: Request):
    """Just this camera's phone-notification rules. Unlike saving the whole camera, the video keeps running."""
    body = await request.json()
    if not isinstance(body, dict):
        raise HTTPException(400, "expected an object")
    bad = set(body) - NOTIFY_KEYS
    if bad:
        raise HTTPException(400, "unknown notification options: " + ", ".join(sorted(bad)))
    q = body.get("quiet")
    if q:
        import re as _re
        if not all(_re.fullmatch(r"\d{2}:\d{2}", str(q.get(k) or "")) for k in ("from", "to")):
            raise HTTPException(400, "quiet hours need a from and to time, like 23:00")
    if "cooldown" in body and body["cooldown"] not in (None, ""):
        try:
            body["cooldown"] = max(0, min(3600, int(body["cooldown"])))
        except (TypeError, ValueError):
            raise HTTPException(400, "the wait between notifications must be a number of seconds")
    c = A().cfg
    raw = dict(c.raw_unexpanded or {})
    cams = dict(raw.get("cameras") or {})
    if cam_id not in cams:
        raise HTTPException(404, "camera not found")
    cam = dict(cams[cam_id])
    rule = {k: v for k, v in body.items() if v not in (None, "", [], {})}
    if rule:
        cam["notify"] = rule
    else:
        cam.pop("notify", None)
    cams[cam_id] = cam
    raw["cameras"] = cams
    await asyncio.to_thread(c.save_raw, raw)
    return {"ok": True, "notify": rule}


@api.delete("/api/settings/cameras/{cam_id}")
async def delete_camera(cam_id: str):
    c = A().cfg
    raw = dict(c.raw_unexpanded or {})
    cams = dict(raw.get("cameras") or {})
    if cam_id not in cams:
        raise HTTPException(404)
    cams.pop(cam_id)
    raw["cameras"] = cams
    c.save_raw(raw)
    await asyncio.to_thread(A().apply_camera, cam_id)
    return {"ok": True}


@api.post("/api/test-stream")
async def test_stream(request: Request):
    """Probe a stream URL: codec, resolution, fps and a snapshot (base64 JPEG)."""
    url = _expand_env((await request.json()).get("url", ""))
    if not url:
        raise HTTPException(400, "url required")
    pre = ["-rtsp_transport", "tcp"] if url.lower().startswith("rtsp") else []

    def hide(text: str) -> str:
        """Error text without the password (it can be in the URL's login part or a password= parameter)."""
        p = urlsplit(url)
        secrets_ = {unquote(p.password or ""), p.password or ""}
        for k, v in parse_qsl(p.query):
            if k.lower() in ("password", "pwd", "pass"):
                secrets_ |= {v, quote(v, safe="")}
        for s_ in sorted(filter(None, secrets_), key=len, reverse=True):
            text = text.replace(s_, "***")
        return text

    def still():
        """Snapshot URLs answer with a picture, or with the camera's own error, which ffprobe can't show."""
        import httpx
        p = urlsplit(url)
        auth = None
        if p.username:
            auth = httpx.DigestAuth(unquote(p.username), unquote(p.password or ""))
        bare = urlunsplit(p._replace(netloc=p.hostname + (f":{p.port}" if p.port else "")))
        try:
            r = httpx.get(bare, auth=auth, timeout=8, verify=False)
        except httpx.HTTPError as e:
            return {"ok": False, "error": hide(f"couldn't reach the camera: {e}")}
        ctype = r.headers.get("content-type", "")
        if ctype.startswith("image"):
            img = cv2.imdecode(np.frombuffer(r.content, np.uint8), cv2.IMREAD_COLOR)
            if img is None:
                return {"ok": False, "error": "the camera sent a picture Sentinel couldn't read"}
            h, w = img.shape[:2]
            small = cv2.resize(img, (480, max(2, int(h * 480 / w))))
            return {"ok": True, "codec": "jpeg", "width": w, "height": h, "fps": 0,
                    "snapshot": base64.b64encode(cv2.imencode(".jpg", small)[1].tobytes()).decode(), "browser_playable": True}
        if "video" in ctype or "flv" in ctype or "octet-stream" in ctype:
            return None  # a stream: let ffprobe look at it
        body = r.text.strip()
        try:
            j = r.json()
            err = (j[0] if isinstance(j, list) else j).get("error") or {}
            body = err.get("detail") or body
        except (ValueError, AttributeError, IndexError):
            pass
        hint = ""
        if _re.search(r"login|password|user", body, _re.I):
            hint = " Check the username and password in the URL (Reolink: letters, numbers and @$*~_-+=!?.,:;'()[] only)."
        elif r.status_code in (401, 403):
            hint = " The camera refused the login."
        return {"ok": False, "error": hide(f"the camera answered HTTP {r.status_code}: {body[:200]}.{hint}")}

    def run():
        if url.lower().startswith("http"):
            res = still()
            if res is not None:
                return res
        try:
            pr = subprocess.run(["ffprobe", "-v", "error", *pre, "-select_streams", "v:0", "-show_entries",
                                 "stream=codec_name,width,height,avg_frame_rate", "-of", "json", url],
                                capture_output=True, text=True, timeout=15)
            info = (json.loads(pr.stdout or "{}").get("streams") or [{}])[0]
            if not info:
                return {"ok": False, "error": hide((pr.stderr or "no video stream").strip()[-300:])}
            img = subprocess.run(["ffmpeg", "-v", "error", *pre, "-i", url, "-frames:v", "1", "-vf", "scale=480:-2",
                                  "-f", "image2", "-c:v", "mjpeg", "pipe:1"], capture_output=True, timeout=15).stdout
            num, _, den = (info.get("avg_frame_rate") or "0/1").partition("/")
            fps = round(float(num) / float(den or 1), 1) if float(den or 1) else 0
            return {"ok": True, "codec": info.get("codec_name"), "width": info.get("width"),
                    "height": info.get("height"), "fps": fps,
                    "snapshot": base64.b64encode(img).decode() if img else None,
                    "browser_playable": info.get("codec_name") == "h264"}
        except subprocess.TimeoutExpired:
            return {"ok": False, "error": "timed out connecting to the stream"}
    return await asyncio.to_thread(run)


def _known_camera_hosts() -> set[str]:
    """Hosts (and host/path, for NVR channels) of cameras already configured."""
    from urllib.parse import urlsplit
    from .config import _expand_env
    known = set()
    for c in A().cfg.cameras.values():
        for u in (c.record_url, c.detect_url):
            try:
                x = urlsplit(_expand_env(u or ""))
                known.add(x.hostname)
                known.add(f"{x.hostname}/{x.path.lstrip('/')}")
            except ValueError:
                pass
    return known


def _offer_lens(res: dict) -> dict:
    """A dual-lens camera (TrackMix) added before Sentinel knew about its zoom lens: offer to add the zoom lens to
    that same camera, so it shows stacked under it, instead of showing the row as already added."""
    from urllib.parse import urlsplit
    raw = (A().cfg.raw_unexpanded or {}).get("cameras") or {}
    for r in res.get("cameras") or []:
        l2 = (r.get("suggested") or {}).get("lens2")
        if not (r.get("missing_lens") and l2):
            continue
        n = int(r.get("channel") or 0) + 1
        for cid, c in raw.items():
            url = str(c.get("record_url") or c.get("url") or "")
            try:
                host = urlsplit(_expand_env(url)).hostname
            except ValueError:
                continue
            if host == r.get("ip") and (not r.get("nvr") or f"Preview_{n:02d}_" in url or f"Preview_{n:02d}" in url):
                r["suggested"] = {**_mask(c), "id": cid, "lens2": l2}
                r["already_added"], r["adds_lens"] = False, True
                r["note"] = f"Adds the zoom lens to {c.get('name') or cid}, stacked below its wide view."
                break
    return res


@api.post("/api/discover")
async def discover_cameras(request: Request):
    """Scan the LAN for cameras: {"username", "password", "subnets": ["192.168.1.0/24"], "sweep": true}"""
    from .discovery import discover
    b = await request.json()
    subnets = [s.strip() for s in (b.get("subnets") or []) if s.strip()] or None
    try:
        return _offer_lens(await asyncio.to_thread(discover, str(b.get("username") or "admin"), str(b.get("password") or ""),
                                                   subnets, bool(b.get("sweep", True)), _known_camera_hosts(), b.get("ports")))
    except ValueError as e:
        raise HTTPException(400, str(e))


@api.post("/api/discover/nvr")
async def discover_nvr(request: Request):
    """Every camera on a Reolink NVR / Home Hub: {"host": "192.168.1.20", "username", "password", "port"?, "https"?}"""
    from .discovery import import_nvr
    b = await request.json()
    try:
        return _offer_lens(await asyncio.to_thread(import_nvr, str(b.get("host") or ""), str(b.get("username") or "admin"),
                                                   str(b.get("password") or ""), int(b["port"]) if b.get("port") else None,
                                                   b.get("https"), _known_camera_hosts()))
    except ValueError as e:
        raise HTTPException(400, str(e))


def _reolink_hosts() -> set[str]:
    """Reolink devices Sentinel already records from (NVRs included), so a quick scan can re-read them even on
    another subnet."""
    from urllib.parse import urlsplit
    from .config import _expand_env
    hosts = set()
    for c in A().cfg.cameras.values():
        u = _expand_env(c.record_url or "")
        if "/Preview_" in u or "/h264Preview_" in u:
            try:
                if urlsplit(u).hostname:
                    hosts.add(urlsplit(u).hostname)
            except ValueError:
                pass
    return hosts


@api.post("/api/discover/quick")
async def discover_quick(request: Request):
    """The phone app's Add cameras: scan with the saved camera login (CAM_PASSWORD in sentinel.env), and re-read any
    Reolink NVR Sentinel already uses. {"host"?: "192.168.1.57", "username"?, "password"?} - host checks one address.
    Answers {"needs_password": true} when there's no saved password and none was given, or every login was refused."""
    from .discovery import discover, import_nvr
    try:
        b = await request.json()
    except Exception:  # noqa: BLE001 - empty body
        b = {}
    saved = bool(os.environ.get("CAM_PASSWORD"))
    user = str(b.get("username") or os.environ.get("CAM_USERNAME") or "admin")
    pw = str(b.get("password") or ("{CAM_PASSWORD}" if saved else ""))
    if not pw:
        return {"needs_password": True, "saved_password": False, "cameras": []}
    host = str(b.get("host") or "").strip()
    known = _known_camera_hosts()
    t0 = time.time()

    def run():
        if host:
            try:
                res = discover(user, pw, [f"{host}/32"], True, known)
                rows = [r for r in res["cameras"] if r.get("ip") == host]
            except ValueError as e:
                return [], str(e)
            if not rows or all(r.get("error") and not r.get("suggested") for r in rows):
                try:  # a Reolink NVR / Home Hub that answers neither ONVIF nor RTSP on its own address
                    rows = import_nvr(host, user, pw, None, None, known)["cameras"] or rows
                except ValueError as e:
                    if not rows:
                        return [], str(e)
            return rows, None
        rows = discover(user, pw, None, True, known)["cameras"]
        seen = {r.get("ip") for r in rows}
        for h in sorted(_reolink_hosts() - seen):
            try:
                rows += import_nvr(h, user, pw, None, None, known)["cameras"]
            except ValueError as e:
                rows.append({"ip": h, "brand": "Reolink", "error": str(e), "auth_failed": "login" in str(e).lower()})
        return rows, None

    rows, err = await asyncio.to_thread(run)
    rows = _offer_lens({"cameras": rows})["cameras"]
    refused = bool(rows) and all(r.get("auth_failed") for r in rows)
    if err and not rows:
        raise HTTPException(400, err)
    return {"cameras": rows, "needs_password": refused, "saved_password": saved and not b.get("password"),
            "username": user, "seconds": round(time.time() - t0, 1)}


@api.get("/api/system/connection")
def system_connection(request: Request):
    """How this request reached Sentinel: for checking a reverse proxy from the Network settings page."""
    s = A().cfg.server
    via = request.scope.get("sentinel_proxy")
    fwd = {k: request.headers[k] for k in ("x-forwarded-proto", "x-forwarded-for", "x-real-ip", "cf-connecting-ip", "x-forwarded-host")
           if k in request.headers}
    return {"scheme": request.url.scheme, "client": request.client.host if request.client else None,
            "via_proxy": via, "host": request.headers.get("host"), "forwarded_headers": fwd,
            "untrusted_forwarding": bool(fwd) and not via,
            "port": int(s.get("port") or 0), "https_port": int(s.get("https_port") or 0),
            "custom_cert": bool(s.get("tls_cert") and s.get("tls_key")), "trusted_proxies": s.get("trusted_proxies") or []}


@api.get("/api/app/update")
async def app_update(build: int = 0, force: bool = False):
    """For the Android app's "Check for updates": the newest build, without saying where it's published."""
    from . import updater
    r = await asyncio.to_thread(updater.app_release, force)
    out = {k: v for k, v in r.items() if not k.startswith("_")}
    out["available"] = bool(r.get("build") and build and r["build"] > build)
    return out


_apk_lock = asyncio.Lock()


@api.get("/api/app/apk")
async def app_apk(build: int):
    """The .apk for that build, fetched and kept by Sentinel, so the phone downloads it from here."""
    from fastapi.responses import FileResponse
    from . import updater
    async with _apk_lock:  # two phones updating at once share one download
        try:
            path = await asyncio.to_thread(updater.app_apk, A().cfg.storage["path"], build)
        except LookupError as e:
            raise HTTPException(404, str(e))
        except Exception as e:  # noqa: BLE001
            raise HTTPException(502, f"Couldn't fetch the app update: {e}")
    return FileResponse(path, media_type="application/vnd.android.package-archive", filename=os.path.basename(path))


@api.post("/api/system/restart")
def system_restart():
    A().restart()
    return {"ok": True}


# ------------------------------------------------------------------ updates
@api.get("/api/system/update")
async def update_info(refresh: bool = False):
    from . import updater
    info = await asyncio.to_thread(updater.check, refresh)
    ok, why = updater.can_install()
    return {**info, "can_install": ok, "cannot_install_reason": why, "status": updater.read_status(A().storage)}


@api.post("/api/system/update")
async def update_install():
    from . import updater
    try:
        return await asyncio.to_thread(updater.start_install, A().storage)
    except RuntimeError as e:
        raise HTTPException(400, str(e))


@api.get("/api/system/update/status")
def update_status():
    from . import updater
    return {**updater.read_status(A().storage), "current": sentinel_version(), "log": updater.log_tail(40)}


# ------------------------------------------------------------------ UI state (dashboards, theme, layouts)
def _ui_path(request=None) -> str:
    """Each user has their own dashboards and look; the admin account keeps ui.json."""
    uid = (user_of(request) or {}).get("id") if request is not None else None
    if uid:
        p = os.path.join(A().storage, f"ui-user{uid}.json")
        if not os.path.exists(p) and os.path.exists(os.path.join(A().storage, "ui.json")):
            try:  # start new users from the admin's dashboards and theme
                import shutil
                shutil.copy(os.path.join(A().storage, "ui.json"), p)
            except OSError:
                pass
        return p
    return os.path.join(A().storage, "ui.json")


@api.get("/api/logs")
def get_logs(level: str | None = None, source: str | None = None, q: str | None = None, since: float | None = None,
             after: int | None = None, limit: int = 500):
    from . import logbuf
    return logbuf.query(level, source, q, since, after, max(1, min(limit, 2000)))


@api.get("/api/logs/download")
def download_logs():
    from . import logbuf
    import io
    buf = io.BytesIO()
    for fn in logbuf.files():
        try:
            with open(fn, "rb") as f:
                buf.write(f.read())
        except OSError:
            pass
    if not buf.getbuffer().nbytes:  # no log file (e.g. storage not writable): the in-memory lines
        for r in reversed(logbuf.query(limit=5000)["lines"]):
            buf.write(f"{time.strftime('%Y-%m-%d %H:%M:%S', time.localtime(r['ts']))} {r['level']:<7} {r['source']}: {r['msg']}\n".encode())
    name = f"sentinel-logs-{time.strftime('%Y%m%d-%H%M')}.log"
    return Response(buf.getvalue(), media_type="text/plain; charset=utf-8", headers={"Content-Disposition": f'attachment; filename="{name}"'})


@api.get("/api/ui")
def get_ui(request: Request):
    try:
        with open(_ui_path(request)) as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


@api.put("/api/ui")
async def put_ui(request: Request):
    body = await request.json()
    path = _ui_path(request)
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        json.dump(body, f)
    os.replace(tmp, path)
    return {"ok": True}


# ------------------------------------------------------------------ backup / restore
@api.get("/api/backup")
def backup():
    a = A()
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for p, name in ((a.cfg.path, "config.yml"), (a.cfg.zones_path, "zones.yml"), (_ui_path(), "ui.json")):
            if os.path.exists(p):
                z.write(p, name)
        fdir = os.path.join(a.storage, "faces")
        for root, _, files in os.walk(fdir):
            for fn in files:
                if "_unknown" not in root:
                    full = os.path.join(root, fn)
                    z.write(full, os.path.join("faces", os.path.relpath(full, fdir)))
    stamp = datetime.now().strftime("%Y%m%d-%H%M")
    return Response(buf.getvalue(), media_type="application/zip",
                    headers={"Content-Disposition": f'attachment; filename="sentinel-backup-{stamp}.zip"'})


@api.post("/api/backup")
async def restore(file: UploadFile):
    a = A()
    data = await file.read()
    try:
        z = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile:
        raise HTTPException(400, "not a Sentinel backup zip")
    names = z.namelist()
    if "config.yml" not in names:
        raise HTTPException(400, "backup has no config.yml")
    for name in names:
        if ".." in name or name.startswith("/"):
            continue
        if name == "config.yml":
            dest = a.cfg.path
            if os.path.exists(dest):
                shutil.copy2(dest, dest + ".bak")
        elif name == "zones.yml":
            dest = a.cfg.zones_path
        elif name == "ui.json":
            dest = _ui_path()
        elif name.startswith("faces/"):
            dest = os.path.join(a.storage, name)
            os.makedirs(os.path.dirname(dest), exist_ok=True)
        else:
            continue
        with open(dest, "wb") as f:
            f.write(z.read(name))
    a.restart()
    return {"ok": True}


# ------------------------------------------------------------------ MCP server (Claude and other AI apps)
from . import mcp as _mcp  # noqa: E402
_mcp.install(api, A, ip_of, sentinel_version)


# ------------------------------------------------------------------ static web UI
@api.get("/")
def index():
    # Version-stamp the scripts and styles so a browser never keeps running last release's UI after an update.
    v = sentinel_version()
    html = open(os.path.join(WEB_DIR, "index.html")).read()
    for f in ("app.css", "js/core.js", "js/players.js", "js/views.js", "js/settings.js"):
        html = html.replace(f'"{f}"', f'"{f}?v={v}"')
    return Response(html, media_type="text/html", headers={"Cache-Control": "no-cache, must-revalidate"})


api.mount("/", StaticFiles(directory=WEB_DIR), name="web")


@api.exception_handler(HTTPException)
async def http_error(_: Request, exc: HTTPException):
    return JSONResponse({"error": exc.detail}, status_code=exc.status_code, headers=exc.headers)


# Outermost: a trusted reverse proxy's X-Forwarded-* headers are applied before anything else looks at the request.
from .proxy import ForwardedMiddleware, parse_nets as proxy_nets  # noqa: E402
api.add_middleware(ForwardedMiddleware, trusted=lambda: (app_state.cfg.server.get("trusted_proxies") if app_state else None)
                   or cfg.server.get("trusted_proxies") or [])


def run():
    import uvicorn
    logging.basicConfig(level=os.environ.get("SENTINEL_LOG", "INFO"),
                        format="%(asctime)s %(levelname)-7s %(name)s: %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)
    from . import logbuf
    logbuf.install(cfg.storage["path"], logging.getLogger().level)
    host, port = cfg.server["host"], int(cfg.server["port"])
    https_port = int(cfg.server.get("https_port") or 0)
    servers = [uvicorn.Server(uvicorn.Config(api, host=host, port=port, log_level="warning", timeout_graceful_shutdown=5,
                                             proxy_headers=False))]
    if https_port:
        # A second, HTTPS listener: browsers only allow the microphone (two-way talk) on secure pages.
        try:
            cert, key = cfg.server.get("tls_cert"), cfg.server.get("tls_key")
            if not (cert and key):
                from .tls import ensure_cert
                cert, key = ensure_cert(os.path.join(cfg.storage["path"], ".tls"))
            servers.append(uvicorn.Server(uvicorn.Config(api, host=host, port=https_port, log_level="warning", lifespan="off",
                                                         ssl_certfile=cert, ssl_keyfile=key, timeout_graceful_shutdown=5,
                                                         proxy_headers=False)))
            logging.getLogger("sentinel").info("HTTPS on port %d (two-way talk in the browser; point a reverse proxy here)", https_port)
        except Exception as e:  # noqa: BLE001
            logging.getLogger("sentinel").warning("HTTPS listener not started: %s", e)

    nets, bad = proxy_nets(cfg.server.get("trusted_proxies"))
    if bad:
        logging.getLogger("sentinel").warning("Ignoring trusted_proxies entries that aren't addresses: %s", ", ".join(bad))

    async def serve_all():
        await asyncio.gather(*(s.serve() for s in servers))
    asyncio.run(serve_all())


if __name__ == "__main__":
    run()
