"""Per-camera workers: 24/7 segment recorder + detection/tracking/event pipeline."""
from __future__ import annotations

import csv
import io
import logging
import collections
import os
import re as _re
import random
import shutil
import signal
import string
import subprocess
import threading
import time
from datetime import datetime, timezone
from typing import TYPE_CHECKING
from urllib.parse import urlsplit, urlunsplit

import cv2
import numpy as np

from .config import ANIMALS, VEHICLES, CameraConfig
from .detector import MotionDetector
from .tracker import Track, Tracker
from .util import die_with_parent

if TYPE_CHECKING:
    from .main import App

log = logging.getLogger("sentinel.camera")

LABEL_COLORS = {"person": (80, 140, 255), "car": (255, 180, 60), "truck": (255, 180, 60),
                "motorcycle": (255, 180, 60), "bicycle": (255, 200, 120), "package": (90, 220, 160),
                "dog": (230, 120, 220), "cat": (230, 120, 220), "bird": (230, 120, 220)}


def label_color_bgr(label: str) -> tuple[int, int, int]:
    r, g, b = LABEL_COLORS.get(label, (200, 200, 200))
    return (b, g, r)


def _is_rtsp(url: str) -> bool:
    return url.lower().startswith(("rtsp://", "rtsps://"))


VAAPI = ["-hwaccel", "vaapi", "-hwaccel_device", "/dev/dri/renderD128"]


def hw_args(cam: CameraConfig, ffcfg: dict) -> list[str]:
    """Decode arguments: the camera's own, else the global ones, else the Intel GPU when one is passed in."""
    if cam.hwaccel_args is not None:
        return list(cam.hwaccel_args)
    if ffcfg.get("hwaccel_args"):
        return list(ffcfg["hwaccel_args"])
    if str(ffcfg.get("hw_decode", "auto")).lower() == "auto" and os.path.exists(VAAPI[3]):
        return list(VAAPI)
    return []


def _input_args(cam: CameraConfig, ffcfg: dict, url: str, hw: bool) -> list[str]:
    args = list(cam.input_args)
    if _is_rtsp(url) and not cam.input_args:
        args += ["-rtsp_transport", ffcfg.get("rtsp_transport", "tcp"), "-timeout", "10000000"]
    if hw:
        args += hw_args(cam, ffcfg)
    return args + ["-i", url]


def source_args(app, cam: CameraConfig, which: str, hw: bool) -> list[str]:
    """Input args for a camera stream, via the go2rtc restream when it is up (one camera connection per stream)."""
    g = getattr(app, "go2rtc", None)
    direct = cam.record_url if which == "main" else cam.detect_url
    if g and g.healthy and app.cfg.go2rtc.get("restream", True) and cam.id not in getattr(g, "refused", ()):
        args = ["-rtsp_transport", "tcp", "-timeout", "10000000"]
        if hw:
            args += hw_args(cam, app.cfg.ffmpeg)
        return args + ["-i", g.rtsp(cam.id if which == "main" else f"{cam.id}_sub")]
    return _input_args(cam, app.cfg.ffmpeg, direct, hw)


def _redact(url: str) -> str:
    url = _re.sub(r"(?i)([?&]password=)[^&]*", r"\1***", url)  # Reolink FLV / snapshot URLs carry it in the query
    try:
        p = urlsplit(url)
        if p.password:
            return urlunsplit(p._replace(netloc=f"{p.username}:***@{p.hostname}" + (f":{p.port}" if p.port else "")))
    except ValueError:
        pass
    return url


def _kill(proc: subprocess.Popen | None) -> None:
    if proc and proc.poll() is None:
        try:
            proc.send_signal(signal.SIGTERM)
            proc.wait(5)
        except Exception:  # noqa: BLE001
            proc.kill()


# ============================================================================ recorder
class Recorder:
    """Runs ffmpeg in segment mode (stream copy, no re-encode) and indexes finished segments."""

    def __init__(self, app: "App", cam: CameraConfig):
        self.app, self.cam = app, cam
        self.root = os.path.join(app.storage, "recordings", cam.id)
        self.incoming = os.path.join(self.root, "_incoming")
        os.makedirs(self.incoming, exist_ok=True)
        self.proc: subprocess.Popen | None = None
        self.enabled = cam.record
        self.running = True
        self.last_segment = time.time()
        self.restarts = 0
        self.status = "starting"
        self.last_error = ""
        self.thread = threading.Thread(target=self._run, name=f"rec-{cam.id}", daemon=True)

    def start(self):
        self._recover_incoming()
        self.thread.start()

    def stop(self):
        self.running = False
        _kill(self.proc)

    def set_enabled(self, enabled: bool):
        self.enabled = enabled
        if not enabled:
            _kill(self.proc)

    def _cmd(self, list_path: str) -> list[str]:
        seg = str(self.app.cfg.storage["segment_seconds"])
        cmd = [self.app.cfg.ffmpeg.get("path", "ffmpeg"), "-hide_banner", "-loglevel", "error", "-nostdin",
               "-fflags", "+genpts+discardcorrupt"]
        cmd += source_args(self.app, self.cam, "main", hw=False)
        cmd += ["-map", "0:v:0", "-c:v", "copy"]
        if self.cam.record_audio:
            cmd += ["-map", "0:a:0?", "-c:a", "aac", "-b:a", "64k"]
        else:
            cmd += ["-an"]
        cmd += ["-f", "segment", "-segment_time", seg, "-segment_format", "mp4",
                "-segment_format_options", "movflags=+faststart", "-reset_timestamps", "1", "-strftime", "1",
                "-segment_list", list_path, "-segment_list_type", "csv",
                os.path.join(self.incoming, "%Y%m%d%H%M%S.mp4")]
        return cmd

    def _run(self):
        backoff = 2
        while self.running:
            if not self.enabled:
                self.status = "disabled"
                time.sleep(1)
                continue
            list_path = os.path.join(self.incoming, f"list-{int(time.time())}.csv")
            open(list_path, "w").close()
            env = {**os.environ, "TZ": "UTC"}
            log.info("[%s] recorder starting: %s", self.cam.id, _redact(self.cam.record_url))
            started = time.time()
            self.last_segment = started
            try:
                self.proc = subprocess.Popen(self._cmd(list_path), stdout=subprocess.DEVNULL,
                                             stderr=subprocess.PIPE, env=env, preexec_fn=die_with_parent)
            except FileNotFoundError:
                self.status, self.last_error = "error", "ffmpeg not found"
                time.sleep(10)
                continue
            threading.Thread(target=self._stderr, args=(self.proc,), daemon=True).start()
            self.status = "recording"
            offset, base = 0, None
            stall = max(60, self.app.cfg.storage["segment_seconds"] * 4)
            while self.running and self.proc.poll() is None:
                time.sleep(1)
                offset, base = self._read_list(list_path, offset, base)
                if time.time() - self.last_segment > stall:
                    log.warning("[%s] recorder stalled, restarting", self.cam.id)
                    self.last_error = "stalled"
                    _kill(self.proc)
            _kill(self.proc)
            self._read_list(list_path, offset, base)
            try:
                os.remove(list_path)
            except OSError:
                pass
            self._recover_incoming()
            if not self.running:
                break
            self.restarts += 1
            self.status = "reconnecting"
            backoff = 2 if time.time() - started > 60 else min(backoff * 2, 30)
            time.sleep(backoff)

    def _stderr(self, proc: subprocess.Popen):
        for line in proc.stderr:
            msg = line.decode(errors="replace").strip()
            if msg:
                self.last_error = _redact(msg)[:300]
                log.debug("[%s] ffmpeg: %s", self.cam.id, self.last_error)

    def _read_list(self, path: str, offset: int, base: float | None):
        try:
            with open(path) as f:
                f.seek(offset)
                data = f.read()
        except OSError:
            return offset, base
        if not data or "\n" not in data:
            return offset, base
        complete = data[:data.rfind("\n") + 1]
        for row in csv.reader(io.StringIO(complete)):
            if len(row) < 3:
                continue
            name, s, e = os.path.basename(row[0]), float(row[1]), float(row[2])
            file_ts = _parse_seg_name(name)
            if file_ts is None:
                continue
            if base is None:
                base = file_ts - s
            start = base + s
            if abs(start - file_ts) > 5:  # clock drift / timestamp jump: trust the wall clock
                base = file_ts - s
                start = file_ts
            dur = e - s
            seg = float(self.app.cfg.storage["segment_seconds"])
            if not 0 < dur <= seg * 3:  # cameras (Reolink!) emit timestamp jumps; measure the file instead
                dur = _probe_duration(os.path.join(self.incoming, name)) or seg
                dur = min(dur, seg * 3)
                base = None  # re-anchor the next segment on its wall-clock file name
            end = min(start + max(0.1, dur), time.time() + 1)
            self._index(os.path.join(self.incoming, name), start, end)
        return offset + len(complete), base

    def _index(self, src: str, start: float, end: float):
        if not os.path.exists(src):
            return
        dt = datetime.fromtimestamp(start, timezone.utc)
        dst_dir = os.path.join(self.root, dt.strftime("%Y-%m-%d"), dt.strftime("%H"))
        os.makedirs(dst_dir, exist_ok=True)
        dst = os.path.join(dst_dir, f"{dt.strftime('%M.%S')}.{int((start % 1) * 1000):03d}.mp4")
        shutil.move(src, dst)
        self.app.db.add_recording(self.cam.id, start, end, dst, os.path.getsize(dst))
        self.last_segment = time.time()

    def _recover_incoming(self):
        """Index segments left behind by a crash (duration via ffprobe)."""
        for name in sorted(os.listdir(self.incoming)):
            p = os.path.join(self.incoming, name)
            if name.endswith(".csv"):
                if not (self.proc and self.proc.poll() is None):
                    os.remove(p)
                continue
            if not name.endswith(".mp4") or (self.proc and self.proc.poll() is None):
                continue
            ts = _parse_seg_name(name)
            dur = _probe_duration(p)
            if ts is None or not dur:
                os.remove(p)
                continue
            self._index(p, ts, ts + dur)


def _parse_seg_name(name: str) -> float | None:
    try:
        return datetime.strptime(name[:14], "%Y%m%d%H%M%S").replace(tzinfo=timezone.utc).timestamp()
    except ValueError:
        return None


def _probe_duration(path: str) -> float | None:
    try:
        out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path],
                             capture_output=True, text=True, timeout=15).stdout.strip()
        return float(out)
    except (ValueError, subprocess.SubprocessError):
        return None


# ============================================================================ camera
class Camera:
    def __init__(self, app: "App", cam: CameraConfig):
        self.app, self.cfg = app, cam
        self.id = cam.id
        self.recorder = Recorder(app, cam)
        self.detect_enabled = cam.detect_enabled
        self.running = True
        self.w, self.h = cam.detect_width, cam.detect_height
        self.frame: np.ndarray | None = None
        self.frame_time = 0.0
        self.frame_id = 0
        self.proc: subprocess.Popen | None = None
        pk = app.cfg.packages
        thresholds = dict(cam.thresholds)
        if getattr(app, "package_detector", None):
            thresholds.setdefault("package", float(pk.get("threshold", 0.25)))  # open-vocabulary scores run lower
        self.tracker = Tracker(app.cfg.tracking, thresholds, app.cfg.detector["threshold"],
                               {"package": float(pk.get("gone_after", 45))})
        self.last_pkg = 0.0
        self.motion = MotionDetector(self.w, self.h, cam.motion_threshold, cam.motion_mask)
        self.motion_active = False
        self.last_motion = 0.0
        self.objects: list[dict] = []  # current tracked objects for overlays / API
        self.stats = {"camera_fps": 0.0, "process_fps": 0.0, "detect_fps": 0.0, "reconnects": 0}
        self.status = "starting"
        self.last_preview = 0.0
        self.last_thumb_update: dict[int, float] = {}
        self.lock = threading.Lock()

    # ------------------------------------------------------------------ lifecycle
    def start(self):
        self.recorder.start()
        threading.Thread(target=self._reader, name=f"read-{self.id}", daemon=True).start()
        threading.Thread(target=self._processor, name=f"proc-{self.id}", daemon=True).start()
        self._publish_switches()

    def stop(self):
        self.running = False
        self.recorder.stop()
        _kill(self.proc)

    def set_detect(self, enabled: bool):
        self.detect_enabled = enabled
        self._publish_switches()

    def set_record(self, enabled: bool):
        self.recorder.set_enabled(enabled)
        self._publish_switches()

    def _publish_switches(self):
        if self.app.mqtt:
            self.app.mqtt.state(f"{self.id}/detect/state", "ON" if self.detect_enabled else "OFF")
            self.app.mqtt.state(f"{self.id}/record/state", "ON" if self.recorder.enabled else "OFF")

    # ------------------------------------------------------------------ frame reader
    def _reader(self):
        frame_size = self.w * self.h * 3
        backoff = 2
        hw_fails = 0
        self.no_hw = False
        while self.running:
            cmd = [self.app.cfg.ffmpeg.get("path", "ffmpeg"), "-hide_banner", "-loglevel", "error", "-nostdin"]
            cmd += source_args(self.app, self.cfg, "sub", hw=not self.no_hw)
            cmd += ["-an", "-vf", f"fps={self.cfg.detect_fps},scale={self.w}:{self.h}",
                    "-f", "rawvideo", "-pix_fmt", "bgr24", "pipe:1"]
            started = time.time()
            try:
                self.proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                             bufsize=frame_size * 2, preexec_fn=die_with_parent)
            except FileNotFoundError:
                self.status = "error"
                time.sleep(10)
                continue
            # Keep ffmpeg's last error lines: they're the only explanation when the stream keeps dropping.
            errs: collections.deque = collections.deque(maxlen=6)
            proc = self.proc
            threading.Thread(target=lambda: [errs.append(l.decode(errors="replace").strip()) for l in iter(proc.stderr.readline, b"") if l.strip()],
                             daemon=True).start()
            frames_this_run = 0
            count, t0 = 0, time.time()
            while self.running:
                buf = self.proc.stdout.read(frame_size)
                if not buf or len(buf) < frame_size:
                    break
                frame = np.frombuffer(buf, np.uint8).reshape(self.h, self.w, 3)
                with self.lock:
                    self.frame, self.frame_time = frame, time.time()
                    self.frame_id += 1
                self.status = "online"
                count += 1
                frames_this_run += 1
                if time.time() - t0 >= 5:
                    self.stats["camera_fps"] = round(count / (time.time() - t0), 1)
                    count, t0 = 0, time.time()
            _kill(self.proc)
            if not self.running:
                break
            self.status = "offline"
            self.stats["camera_fps"] = 0.0
            self.stats["reconnects"] += 1
            why = next((e for e in reversed(errs) if e), "")
            self.stats["detect_error"] = why[:200]
            uses_hw = not self.no_hw and bool(hw_args(self.cfg, self.app.cfg.ffmpeg))
            # Only blame the GPU when ffmpeg says so. Streams from the NVR drop all the time ("Invalid data found
            # when processing input", or no message at all) and that used to switch every camera to CPU decoding.
            hw_error = _re.search(r"vaapi|hwaccel|hw_frames|hwupload|hwdownload|va_|libva|vaInitialize|hardware|"
                                  r"Failed setup for format|Impossible to convert between", why, _re.I)
            if uses_hw and hw_error:
                hw_fails += 1
                if hw_fails >= 2:
                    # Hardware decoding keeps failing on this stream: decode it on the CPU instead (the sub stream is
                    # small, so the cost is low) rather than losing detection.
                    self.no_hw = True
                    self.no_hw_until = time.time() + 3600  # try the GPU again in an hour
                    log.warning("[%s] hardware decoding keeps failing (%s); decoding the detection stream on the CPU for an hour",
                                self.id, why or "no error text")
            elif frames_this_run >= 25:
                hw_fails = 0
            if self.no_hw and time.time() > getattr(self, "no_hw_until", 0):
                self.no_hw, hw_fails = False, 0
            backoff = 2 if time.time() - started > 60 else min(backoff * 2, 30)
            log.warning("[%s] detect stream lost, retrying in %ss%s", self.id, backoff, f" ({why[:160]})" if why else "")
            self._watchdog(why)
            time.sleep(backoff)

    def _watchdog(self, why: str) -> None:
        """A Reolink camera that has sent no video for a while gets rebooted over Reolink's own protocol, which still
        answers when the camera's web server and streams have hung (its web API returns 502). At most once an hour,
        and never a whole NVR: baichuan.reboot refuses a device with several channels."""
        if getattr(self.cfg, "parent", None):
            return  # the zoom lens of a TrackMix: the same device, already watched (and rebooted) by its parent
        try:
            pc = (self.app.cfg.effective_section("plugins") or {}).get("reolink") or {}
        except Exception:  # noqa: BLE001
            pc = {}
        ra = pc.get("reboot_after")
        after = float(5 if ra in (None, "") else ra) * 60  # empty box = default; 0 = never
        if not pc.get("auto_reboot", True) or after <= 0:
            return
        now = time.time()
        if not hasattr(self, "_watch_from"):
            self._watch_from, self._last_reboot = now, float("-inf")
        if now - max(self.frame_time, self._watch_from, self._last_reboot) < after or now - self._last_reboot < 3600:
            return
        try:
            from .reolink import target_for
            t = target_for(self.cfg)
        except Exception:  # noqa: BLE001
            t = None
        if not t or not t.get("username"):
            return
        # Several cameras without video at once is Sentinel's problem (e.g. its restream down), not this camera's:
        # rebooting cameras then only adds to the outage.
        others = [c for c in self.app.cameras.values() if c is not self and not getattr(c.cfg, "parent", None)]
        dark = sum(1 for c in others if now - max(c.frame_time, getattr(c, "_watch_from", 0)) >= after)
        if len(others) >= 2 and dark >= max(2, len(others) // 2):
            if now - getattr(self, "_systemic_logged", 0) > 3600:
                self._systemic_logged = now
                log.warning("[%s] no video, but %d other cameras have none either: not rebooting it (the problem is on "
                            "Sentinel's side)", self.id, dark)
            return
        self._last_reboot = now
        mins = int((now - max(self.frame_time, self._watch_from)) // 60)

        def go():
            from . import baichuan
            try:
                baichuan.reboot(t)
                log.warning("[%s] no video for %d min (%s): rebooted the camera; it should be back in a minute or two",
                            self.id, mins, (why or "no error text")[:120])
            except Exception as e:  # noqa: BLE001
                log.warning("[%s] no video for %d min, but couldn't reboot the camera: %s", self.id, mins, e)
        threading.Thread(target=go, name=f"reboot-{self.id}", daemon=True).start()

    def latest(self) -> tuple[np.ndarray | None, float]:
        with self.lock:
            return self.frame, self.frame_time

    # ------------------------------------------------------------------ processing
    def _processor(self):
        last_id, last_full = 0, 0.0
        interval = 1.0 / max(1, self.cfg.detect_fps)
        n_proc = n_det = 0
        t_stats = time.time()
        det_cfg = self.app.cfg.detector
        wanted = set(self.cfg.objects)
        while self.running:
            with self.lock:
                frame, fid, ftime = self.frame, self.frame_id, self.frame_time
            if frame is None or fid == last_id:
                if frame is not None and time.time() - ftime > 20 and self.proc:
                    _kill(self.proc)  # watchdog: stream froze without EOF
                time.sleep(interval / 2)
                continue
            last_id = fid
            now = ftime
            n_proc += 1

            ratio = self.motion.update(frame)
            moving = ratio >= self.cfg.motion_threshold
            if moving:
                self.last_motion = now
            motion_on = now - self.last_motion < 10
            if motion_on != self.motion_active:
                self.motion_active = motion_on
                if self.app.mqtt:
                    self.app.mqtt.state(f"{self.id}/motion", "ON" if motion_on else "OFF")

            active = any(not t.stationary for t in self.tracker.tracks.values())
            detections = []
            # Every frame while something is being followed; while there's only motion (wind in trees, shadows,
            # rain) a couple of times a second, which still catches anyone walking in; otherwise every 5 s.
            idle_gap = float(det_cfg.get("idle_motion_interval", 0.5) or 0)
            run = self.detect_enabled and self.app.detector and (
                active or (moving and now - last_full >= idle_gap) or now - last_full > 5)
            if run:
                n_det += 1
                last_full = now
                try:
                    raw = self.app.detector.detect(frame, det_cfg["min_score"], wanted)
                except Exception as e:  # noqa: BLE001
                    # Once with the traceback, then a line a minute: a broken detector used to write a traceback
                    # for every frame of every camera (12,000 an hour).
                    self._det_errs = getattr(self, "_det_errs", 0) + 1
                    if now - getattr(self, "_det_err_logged", 0) >= 60:
                        msg = str(e).strip().splitlines()[-1][:200] if str(e).strip() else type(e).__name__
                        if not getattr(self, "_det_err_logged", 0):
                            log.exception("[%s] detection failed: %s", self.id, msg)
                        else:
                            log.warning("[%s] detection failed %d times in the last minute: %s", self.id, self._det_errs, msg)
                        self._det_err_logged, self._det_errs = now, 0
                    raw = []
                for label, score, box in raw:
                    area = (box[2] - box[0]) * (box[3] - box[1])
                    if area >= self.cfg.min_area and score >= float(self.cfg.thresholds.get(label, 0)) * 0.7:
                        detections.append((label, score, box))
            # Packages: a dedicated open-vocabulary model, on a timer (packages don't move, so motion can't gate it)
            run_pkg = False
            pkd = getattr(self.app, "package_detector", None)
            if pkd and self.detect_enabled and "package" in wanted:
                pk = self.app.cfg.packages
                every = float(pk.get("motion_interval", 5) if motion_on else pk.get("interval", 30))
                # A parcel is left while there's motion and is plainly visible once it stops, so also look once,
                # a few seconds after the motion ends, instead of checking every few seconds all day.
                settle = float(pk.get("after_motion", 3) or 0)
                just_settled = bool(settle) and self.last_motion > self.last_pkg and now - self.last_motion >= settle
                if now - self.last_pkg >= every or just_settled:
                    run_pkg, self.last_pkg = True, now
                    try:
                        for label, score, box in pkd.detect(frame, float(pk.get("min_score", 0.15))):
                            area = (box[2] - box[0]) * (box[3] - box[1])
                            if self.cfg.min_area <= area <= 0.35:  # a "package" filling a third of the frame is a wall
                                detections.append(("package", score, box))
                    except Exception as e:  # noqa: BLE001
                        log.exception("[%s] package detection failed: %s", self.id, e)
            if run or run_pkg or not self.detect_enabled:
                _, removed = self.tracker.update(detections, self.cfg.zones, now)
                self._handle_events(frame, now, removed)
                self._publish_state()

            if now - self.last_preview >= 10:
                self.last_preview = now
                self._save_preview(frame, now)

            if time.time() - t_stats >= 5:
                el = time.time() - t_stats
                self.stats["process_fps"] = round(n_proc / el, 1)
                self.stats["detect_fps"] = round(n_det / el, 1)
                n_proc = n_det = 0
                t_stats = time.time()

            spent = time.time() - now
            if spent < interval * 0.5:
                time.sleep(interval * 0.25)

    # ------------------------------------------------------------------ events
    def _handle_events(self, frame: np.ndarray, now: float, removed: list[Track]):
        tcfg = self.app.cfg.tracking
        objs = []
        for t in self.tracker.tracks.values():
            if not t.confirmed:
                continue
            objs.append({"id": t.id, "label": t.label, "sub_label": t.sub_label, "score": round(t.score, 2),
                         "box": [round(v, 4) for v in t.box], "stationary": t.stationary,
                         "zones": sorted(t.zones), "loitering": sorted(t.loitering), "event_id": t.event_id})
            in_required = not self.cfg.required_zones or bool(set(t.zones_ever) & set(self.cfg.required_zones))
            if t.event_id is None or (t.event_ended and not t.stationary):
                if in_required and not t.stationary:
                    self._start_event(t, frame, now)
                elif in_required and t.event_id is None and t.label == "package":
                    self._start_event(t, frame, now)  # packages arrive and immediately sit still
                continue
            if t.event_ended:
                continue
            changed = False
            if t.score > t.best_score * 1.05 and now - self.last_thumb_update.get(t.id, 0) > 2:
                t.best_score = t.score
                self.last_thumb_update[t.id] = now
                self._save_images(t, frame)
                self._recognise(t, frame)
                changed = True
            ev = self.app.active_events.get(t.event_id)
            if ev is None:
                continue
            zones = list(t.zones_ever)
            loiter = bool(t.loitering)
            if zones != ev["zones"] or loiter != ev["loitering"] or changed:
                if loiter and not ev["loitering"]:
                    self.app.notify_event("loitering", {**ev, "loitering": True})
                ev.update(zones=zones, loitering=loiter or ev["loitering"], score=round(max(ev["score"], t.score), 3),
                          box=list(t.box))
                self.app.update_event(ev)
            if t.stationary or now - ev["start"] > tcfg["max_event_seconds"]:
                ev["stationary"] = t.stationary
                self._end_event(t, now)
        for t in removed:
            if t.event_id and not t.event_ended:
                self._end_event(t, t.last_seen)
            if (t.label == "package" and t.confirmed and t.event_id and t.last_seen - t.first_seen >= 30
                    and self.app.cfg.packages.get("notify_removed", True)):
                ev = self.app.db.event(t.event_id)
                if ev:  # a package that sat here for a while is gone: someone picked it up
                    self.app.notify_event("package_removed", {**ev, "removed_at": now})
            self.last_thumb_update.pop(t.id, None)
        self.objects = objs

    def _start_event(self, t: Track, frame: np.ndarray, now: float):
        rid = "".join(random.choices(string.ascii_lowercase + string.digits, k=6))
        t.event_id = f"{now:.3f}-{rid}"
        t.event_ended = False
        t.best_score = t.score
        t.sub_label = None
        t.recog_attempts = 0
        ev = {"id": t.event_id, "camera": self.id, "label": t.label, "sub_label": None,
              "score": round(t.score, 3), "start": t.first_seen if t.first_seen > now - 10 else now, "end": None,
              "zones": list(t.zones_ever), "loitering": bool(t.loitering), "stationary": False, "box": list(t.box)}
        self._save_images(t, frame)
        self.app.start_event(ev)
        self.last_thumb_update[t.id] = now
        self._recognise(t, frame)

    def _end_event(self, t: Track, end: float):
        t.event_ended = True
        self.app.end_event(t.event_id, end)

    def _hires_later(self, event_id: str, box: tuple, label: str):
        """Swap the event's picture (from the small detection stream) for a full-resolution still from the
        camera, in the background. Keeps the small one if the camera doesn't answer within a few seconds."""
        if not self.app.cfg.effective_section("storage").get("hires_snapshots"):
            return
        if getattr(self, "_hires_busy", False) or getattr(self, "_hires_off_until", 0) > time.time():
            return
        if time.time() - getattr(self, "_hires_at", 0) < 15:  # at most one full-resolution grab per camera every 15 s
            return
        self._hires_at = time.time()
        self._hires_busy = True

        def job():
            try:
                img = self.app.fetch_snapshot(self.cfg)
                if img is None:
                    self._hires_off_until = time.time() + 300  # camera has no hi-res still: don't ask every event
                    return
                h, w = img.shape[:2]
                if w <= 960:
                    return
                x1, y1, x2, y2 = box
                cv2.rectangle(img, (int(x1 * w), int(y1 * h)), (int(x2 * w), int(y2 * h)), label_color_bgr(label), max(2, w // 640))
                d = self.app.event_dir(self.id)
                tmp = os.path.join(d, f".{event_id}-snap.jpg")
                cv2.imwrite(tmp, img, [cv2.IMWRITE_JPEG_QUALITY, 88])
                os.replace(tmp, os.path.join(d, f"{event_id}-snap.jpg"))
            except Exception as e:  # noqa: BLE001
                log.debug("[%s] hi-res snapshot failed: %s", self.id, e)
            finally:
                self._hires_busy = False
        self.app.recog_pool.submit(job)

    def _save_images(self, t: Track, frame: np.ndarray):
        d = self.app.event_dir(self.id)
        h, w = frame.shape[:2]
        x1, y1, x2, y2 = t.box
        bw, bh = (x2 - x1) * w, (y2 - y1) * h
        side = max(bw, bh) * 1.4 + 40
        cx, cy = (x1 + x2) / 2 * w, (y1 + y2) / 2 * h
        cw, ch = side * 4 / 3, side
        cw, ch = min(cw, w), min(ch, h)
        sx = int(min(max(0, cx - cw / 2), w - cw))
        sy = int(min(max(0, cy - ch / 2), h - ch))
        crop = frame[sy:sy + int(ch), sx:sx + int(cw)]
        if crop.size:
            thumb = cv2.resize(crop, (320, 240), interpolation=cv2.INTER_AREA)
            cv2.imwrite(os.path.join(d, f"{t.event_id}-thumb.jpg"), thumb, [cv2.IMWRITE_JPEG_QUALITY, 85])
        snap = frame.copy()
        color = label_color_bgr(t.label)
        p1, p2 = (int(x1 * w), int(y1 * h)), (int(x2 * w), int(y2 * h))
        cv2.rectangle(snap, p1, p2, color, 2)
        cv2.imwrite(os.path.join(d, f"{t.event_id}-snap.jpg"), snap, [cv2.IMWRITE_JPEG_QUALITY, 88])
        self._hires_later(t.event_id, tuple(t.box), t.label)
        if self.app.mqtt:
            with open(os.path.join(d, f"{t.event_id}-thumb.jpg"), "rb") as f:
                self.app.mqtt.state(f"{self.id}/thumbnail", f.read())

    def _recognise(self, t: Track, frame: np.ndarray):
        app = self.app
        if t.sub_label or t.recog_attempts >= 3:
            return
        is_person = t.label == "person" and app.faces and self.cfg.faces
        is_vehicle = t.label in VEHICLES and app.plates and self.cfg.plates
        if not (is_person or is_vehicle):
            return
        t.recog_attempts += 1
        box, event_id, track = tuple(t.box), t.event_id, t

        def job():
            # Full resolution helps faces and plates, but each grab opens the main stream: only when it's switched on.
            img = app.fetch_snapshot(self.cfg) if app.cfg.effective_section("storage").get("hires_snapshots") else None
            src = img if img is not None else frame
            h, w = src.shape[:2]
            x1, y1, x2, y2 = box
            pw, ph = (x2 - x1) * 0.15, (y2 - y1) * 0.1
            crop = src[int(max(0, y1 - ph) * h):int(min(1, y2 + ph) * h), int(max(0, x1 - pw) * w):int(min(1, x2 + pw) * w)]
            if crop.size == 0:
                return
            name = None
            try:
                if is_person:
                    upper = crop[:max(1, int(crop.shape[0] * 0.6))]
                    name, _ = app.faces.identify(upper, event_id)
                else:
                    plate, known = app.plates.read(crop)
                    name = known or plate
            except Exception as e:  # noqa: BLE001
                log.warning("[%s] recognition failed: %s", self.id, e)
            if name and track.event_id == event_id:
                track.sub_label = name
                ev = app.active_events.get(event_id) or app.db.event(event_id)
                if ev:
                    ev["sub_label"] = name
                    app.update_event(ev)

        app.recog_pool.submit(job)

    # ------------------------------------------------------------------ state publishing
    def _publish_state(self):
        mq = self.app.mqtt
        counts = {label: 0 for label in self.cfg.objects}
        zone_occ = {z: 0 for z in self.cfg.zones}
        zone_loiter = {z: False for z in self.cfg.zones}
        for t in self.tracker.tracks.values():
            if not t.confirmed:
                continue
            counts[t.label] = counts.get(t.label, 0) + 1
            for z in t.zones:
                zone_occ[z] = zone_occ.get(z, 0) + 1
            for z in t.loitering:
                zone_loiter[z] = True
        self.counts = counts
        if not mq:
            return
        for label, n in counts.items():
            mq.state(f"{self.id}/{label}", n)
        for z, n in zone_occ.items():
            mq.state(f"{self.id}/zone/{z}/occupied", "ON" if n else "OFF")
            mq.state(f"{self.id}/zone/{z}/loitering", "ON" if zone_loiter.get(z) else "OFF")

    def _save_preview(self, frame: np.ndarray, ts: float):
        dt = datetime.fromtimestamp(ts, timezone.utc)
        d = os.path.join(self.app.storage, "previews", self.id, dt.strftime("%Y-%m-%d"), dt.strftime("%H"))
        os.makedirs(d, exist_ok=True)
        small = cv2.resize(frame, (320, int(320 * self.h / self.w)), interpolation=cv2.INTER_AREA)
        cv2.imwrite(os.path.join(d, f"{int(ts)}.jpg"), small, [cv2.IMWRITE_JPEG_QUALITY, 70])

    # ------------------------------------------------------------------ rendering
    def render(self, boxes: bool = False, height: int | None = None) -> bytes | None:
        frame, _ = self.latest()
        if frame is None:
            return None
        img = frame
        if boxes:
            img = frame.copy()
            for o in self.objects:
                x1, y1, x2, y2 = o["box"]
                c = label_color_bgr(o["label"])
                p1, p2 = (int(x1 * self.w), int(y1 * self.h)), (int(x2 * self.w), int(y2 * self.h))
                cv2.rectangle(img, p1, p2, c, 2)
                text = f"{o['sub_label'] or o['label']} {int(o['score'] * 100)}%"
                cv2.putText(img, text, (p1[0] + 3, max(12, p1[1] - 5)), cv2.FONT_HERSHEY_SIMPLEX, 0.45, c, 1,
                            cv2.LINE_AA)
            for z in self.cfg.zones.values():
                pts = np.array([[x * self.w, y * self.h] for x, y in z.points], dtype=np.int32)
                cv2.polylines(img, [pts], True, (255, 255, 255), 1, cv2.LINE_AA)
        if height and height < img.shape[0]:
            img = cv2.resize(img, (int(img.shape[1] * height / img.shape[0]), height), interpolation=cv2.INTER_AREA)
        ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 80])
        return buf.tobytes() if ok else None

    def info(self) -> dict:
        return {"id": self.id, "name": self.cfg.name, "status": self.status, "recorder": self.recorder.status,
                "recording": self.recorder.enabled, "detect": self.detect_enabled,
                "record_error": self.recorder.last_error if self.recorder.status != "recording" else "",
                "restarts": self.recorder.restarts, "motion": self.motion_active,
                "width": self.w, "height": self.h, "objects": self.objects,
                "parent": getattr(self.cfg, "parent", None), "lens": getattr(self.cfg, "lens", ""), **self.stats}


def kind_of(label: str) -> str:
    if label == "person":
        return "person"
    if label in VEHICLES or label == "bicycle":
        return "vehicle"
    if label in ANIMALS:
        return "animal"
    return label
