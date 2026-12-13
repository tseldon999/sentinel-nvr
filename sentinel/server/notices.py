"""The notification centre: detections plus everything else worth knowing about.

Kinds: detection, package_removed, camera_offline, camera_online, storage, system, detector, doorbell (a Reolink
doorbell button press, pushed by the NVR).
Each notice is stored (newest 1000 / 30 days), sent live to open web pages and, for system kinds,
pushed to phones that want system alerts. "Mute" pauses toasts and phone pushes until a time.
"""
from __future__ import annotations

import logging
import shutil
import threading
import time

log = logging.getLogger("sentinel.notices")

SCHEMA = """
CREATE TABLE IF NOT EXISTS notices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts REAL NOT NULL,
    kind TEXT NOT NULL,
    level TEXT NOT NULL DEFAULT 'info',
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    camera TEXT,
    event_id TEXT,
    read INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_notices_ts ON notices(ts DESC);
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT);
"""
SYSTEM_KINDS = {"camera_offline", "camera_online", "storage", "system", "detector", "doorbell"}


FOREVER = 4102444800.0  # 2100-01-01: "muted until turned back on"


class Notices:
    def __init__(self, app):
        self.app = app
        self.db = app.db
        self.db.conn.executescript(SCHEMA)
        self.cam_state: dict[str, dict] = {}
        self.last_storage_warn = 0.0
        self.started = time.time()

    # ------------------------------------------------------------------ store
    def kv(self, k: str, default=None):
        r = self.db.query("SELECT v FROM kv WHERE k=?", (k,))
        return r[0]["v"] if r else default

    def set_kv(self, k: str, v) -> None:
        self.db.execute("INSERT INTO kv(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", (k, str(v)))

    @property
    def muted_until(self) -> float:
        try:
            return float(self.kv("muted_until", 0) or 0)
        except ValueError:
            return 0.0

    def muted(self) -> bool:
        return self.muted_until > time.time()

    def add(self, kind: str, title: str, body: str = "", camera: str | None = None, event_id: str | None = None,
            level: str = "info", ts: float | None = None) -> dict:
        ts = ts or time.time()
        nid = self.db.execute("INSERT INTO notices(ts, kind, level, title, body, camera, event_id) VALUES(?,?,?,?,?,?,?)",
                              (ts, kind, level, title, body, camera, event_id)).lastrowid
        n = {"id": nid, "ts": ts, "kind": kind, "level": level, "title": title, "body": body,
             "camera": camera, "event_id": event_id, "read": 0}
        self.app.broadcast({"type": "notice", "notice": n, "muted": self.muted()})
        if kind in SYSTEM_KINDS and not self.muted():
            try:
                self.app.push.on_notice(n)
            except Exception as e:  # noqa: BLE001
                log.debug("push notice failed: %s", e)
        return n

    def list(self, limit: int = 50, before: float | None = None, kinds: list[str] | None = None) -> dict:
        q, args = "SELECT * FROM notices", []
        where = []
        if before:
            where.append("ts < ?"); args.append(before)
        if kinds:
            where.append(f"kind IN ({','.join('?' * len(kinds))})"); args += kinds
        if where:
            q += " WHERE " + " AND ".join(where)
        q += " ORDER BY ts DESC LIMIT ?"
        args.append(max(1, min(500, limit)))
        unread = self.db.query("SELECT COUNT(*) AS n FROM notices WHERE read=0")[0]["n"]
        return {"items": self.db.query(q, args), "unread": unread, "muted_until": self.muted_until}

    def mark_read(self, ids: list[int] | None = None) -> None:
        if ids:
            self.db.execute(f"UPDATE notices SET read=1 WHERE id IN ({','.join('?' * len(ids))})", ids)
        else:
            self.db.execute("UPDATE notices SET read=1 WHERE read=0")

    def clear(self, ids: list[int] | None = None) -> None:
        if ids:
            self.db.execute(f"DELETE FROM notices WHERE id IN ({','.join('?' * len(ids))})", ids)
        else:
            self.db.execute("DELETE FROM notices")

    def mute(self, minutes: float) -> float:
        """Mute phone (push) alerts. minutes < 0 = until someone turns them back on."""
        until = FOREVER if minutes < 0 else time.time() + minutes * 60 if minutes > 0 else 0
        self.set_kv("muted_until", until)
        self.app.broadcast({"type": "notice_mute", "muted_until": until})
        return until

    # ------------------------------------------------------------------ sources
    def on_event(self, kind: str, ev: dict) -> None:
        cam = self.app.cfg.cameras.get(ev["camera"])
        name = cam.name if cam else ev["camera"]
        what = (ev.get("sub_label") or ev["label"]).replace("_", " ").title()
        if kind == "new":
            self.add("detection", name, f"{what} detected", ev["camera"], ev["id"], ts=ev["start"])
        elif kind == "loitering":
            self.add("detection", name, f"{what} loitering", ev["camera"], ev["id"], level="warn")
        elif kind == "package_removed":
            self.add("package_removed", name, "Package picked up", ev["camera"], ev["id"], level="warn")

    def startup(self, version: str) -> None:
        prev = self.kv("version")
        if prev and prev != version:
            self.add("system", "Sentinel updated", f"Now running {version} (was {prev})")
        else:
            self.add("system", "Sentinel started", f"Version {version}")
        self.set_kv("version", version)
        if getattr(self.app, "detector_error", None):
            self.add("detector", "Object detection is off", str(self.app.detector_error)[:200], level="error")
        threading.Thread(target=self._watch, name="notices-watch", daemon=True).start()

    def _watch(self) -> None:
        """Camera offline/online with a grace period, and storage running low."""
        grace = 45
        time.sleep(30)
        while not getattr(self.app, "stopping", False):
            try:
                self._check_cameras(grace)
                self._check_storage()
                self._trim()
            except Exception:  # noqa: BLE001
                log.exception("notice watcher")
            time.sleep(10)

    def _check_cameras(self, grace: float) -> None:
        now = time.time()
        seg = float(self.app.cfg.storage.get("segment_seconds", 10))
        for cid, cam in list(self.app.cameras.items()):
            if not cam.cfg.enabled:
                continue
            rec = cam.recorder
            recording_ok = rec.enabled and rec.status == "recording" and now - (rec.last_segment or 0) < seg * 3 + 20
            video_ok = now - (cam.frame_time or 0) < 30
            ok = video_ok or recording_ok
            st = self.cam_state.setdefault(cid, {"ok": True, "since": now, "announced": False})
            if ok == st["ok"]:
                if not ok and not st["announced"] and now - st["since"] >= grace:
                    why = "stopped recording" if rec.enabled else "isn't sending video"
                    self.add("camera_offline", "Camera offline", f"{cam.cfg.name} {why}", cid, level="warn")
                    st["announced"] = True
                continue
            if ok and st["announced"]:
                self.add("camera_online", "Camera online", f"{cam.cfg.name} is {'recording' if rec.enabled else 'streaming'} again", cid)
            st.update(ok=ok, since=now, announced=False)

    def _check_storage(self) -> None:
        if time.time() - self.last_storage_warn < 6 * 3600:
            return
        try:
            du = shutil.disk_usage(self.app.cfg.storage["path"])
        except OSError:
            return
        if du.free < max(du.total * 0.05, 5e9):
            self.last_storage_warn = time.time()
            self.add("storage", "Storage almost full", f"{du.free / 1e9:.0f} GB free of {du.total / 1e12:.1f} TB. "
                     "Old recordings are deleted first; lower retention to keep more room.", level="warn")

    def _trim(self) -> None:
        if int(time.time()) % 600 < 10:
            self.db.execute("DELETE FROM notices WHERE ts < ? OR id NOT IN (SELECT id FROM notices ORDER BY ts DESC LIMIT 1000)",
                            (time.time() - 30 * 86400,))
