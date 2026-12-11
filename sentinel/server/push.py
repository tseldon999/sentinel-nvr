"""Push notifications to the Sentinel companion app via the Expo push service (FCM on Android, APNs on iOS)."""
from __future__ import annotations

import json
import logging
import queue
import threading
import time

import httpx

log = logging.getLogger("sentinel.push")
EXPO_URL = "https://exp.host/--/api/v2/push/send"


class Push:
    def __init__(self, app):
        self.app, self.db = app, app.db
        self.cfg = app.cfg.push
        self.db.execute("""CREATE TABLE IF NOT EXISTS devices (
            token TEXT PRIMARY KEY, name TEXT, platform TEXT, created REAL, last_seen REAL,
            filters TEXT NOT NULL DEFAULT '{}', enabled INTEGER NOT NULL DEFAULT 1)""")
        self.q: queue.Queue = queue.Queue(maxsize=1000)
        self.last_sent: dict[tuple, float] = {}
        self.stats = {"sent": 0, "errors": 0, "last_error": ""}
        self.client = httpx.Client(timeout=10)
        threading.Thread(target=self._worker, name="push", daemon=True).start()

    # ------------------------------------------------------------------ devices
    def register(self, token: str, name: str, platform: str):
        now = time.time()
        self.db.execute("""INSERT INTO devices(token,name,platform,created,last_seen) VALUES (?,?,?,?,?)
                           ON CONFLICT(token) DO UPDATE SET name=excluded.name, last_seen=excluded.last_seen""",
                        (token, name, platform, now, now))

    def devices(self) -> list[dict]:
        rows = self.db.query("SELECT * FROM devices ORDER BY created")
        for r in rows:
            r["filters"] = json.loads(r["filters"] or "{}")
            r["enabled"] = bool(r["enabled"])
        return rows

    def update(self, token: str, filters: dict | None = None, enabled: bool | None = None, name: str | None = None):
        if filters is not None:
            self.db.execute("UPDATE devices SET filters=? WHERE token=?", (json.dumps(filters), token))
        if enabled is not None:
            self.db.execute("UPDATE devices SET enabled=? WHERE token=?", (int(enabled), token))
        if name:
            self.db.execute("UPDATE devices SET name=? WHERE token=?", (name, token))

    def remove(self, token: str):
        self.db.execute("DELETE FROM devices WHERE token=?", (token,))

    # ------------------------------------------------------------------ sending
    def on_event(self, kind: str, ev: dict):
        if not self.cfg.get("enabled", True):
            return
        if kind in ("new", "loitering", "package_removed"):
            try:
                self.q.put_nowait((kind, dict(ev)))
            except queue.Full:
                pass

    def on_notice(self, n: dict):
        """System notices (camera offline/online, storage, detector, updates) for phones that want them."""
        if not self.cfg.get("enabled", True):
            return
        try:
            self.q.put_nowait(("notice", dict(n)))
        except queue.Full:
            pass

    def _send_notice(self, n: dict):
        devs = [d for d in self.devices() if d["enabled"] and d["filters"].get("system", True) is not False]
        if not devs:
            return
        msgs = [{"to": d["token"], "title": n["title"], "body": n["body"], "sound": "default", "priority": "high",
                 "channelId": "system", "data": {"notice_id": n["id"], "kind": n["kind"], "camera": n.get("camera")}} for d in devs]
        self._post(msgs)

    def _post(self, msgs: list[dict]):
        headers = {"Accept": "application/json", "Content-Type": "application/json"}
        if self.cfg.get("expo_access_token"):
            headers["Authorization"] = f"Bearer {self.cfg['expo_access_token']}"
        for i in range(0, len(msgs), 100):
            r = self.client.post(EXPO_URL, json=msgs[i:i + 100], headers=headers)
            data = r.json().get("data", [])
            for msg, res in zip(msgs[i:i + 100], data):
                if res.get("status") == "error":
                    if (res.get("details") or {}).get("error") == "DeviceNotRegistered":
                        self.remove(msg["to"])
                    self.stats["last_error"] = res.get("message", "")[:300]
                    self.stats["errors"] += 1
                else:
                    self.stats["sent"] += 1

    def _matches(self, dev: dict, kind: str, ev: dict) -> bool:
        f = dev["filters"]
        if f.get("cameras") and ev["camera"] not in f["cameras"]:
            return False
        if f.get("labels") and ev["label"] not in f["labels"]:
            return False
        if f.get("zones_only") and not ev.get("zones"):
            return False
        if kind == "loitering" and f.get("loitering") is False:
            return False
        if kind == "package_removed" and f.get("package_removed") is False:
            return False
        quiet = f.get("quiet")  # {"from": "22:00", "to": "07:00", "allow": ["person"]}
        if quiet and quiet.get("from") and quiet.get("to"):
            now = time.strftime("%H:%M", time.localtime())
            a, b = quiet["from"], quiet["to"]
            inside = (a <= now < b) if a < b else (now >= a or now < b)
            if inside and ev["label"] not in (quiet.get("allow") or []):
                return False
        return True

    def _worker(self):
        while True:
            kind, ev = self.q.get()
            try:
                if kind == "notice":
                    self._send_notice(ev)
                else:
                    self._send(kind, ev)
            except Exception as e:  # noqa: BLE001
                self.stats["errors"] += 1
                self.stats["last_error"] = str(e)[:300]
                log.warning("push failed: %s", e)

    def _send(self, kind: str, ev: dict):
        cooldown = float(self.cfg.get("cooldown", 30))
        key = (ev["camera"], ev["label"], kind)
        now = time.time()
        if now - self.last_sent.get(key, 0) < cooldown:
            return
        devs = [d for d in self.devices() if d["enabled"] and self._matches(d, kind, ev)]
        if not devs:
            return
        self.last_sent[key] = now
        cam = self.app.cfg.cameras.get(ev["camera"])
        cam_name = cam.name if cam else ev["camera"]
        what = (ev.get("sub_label") or ev["label"]).replace("_", " ").title()
        title = (f"{what} loitering" if kind == "loitering" else "Package picked up" if kind == "package_removed"
                 else f"{what} detected")
        zones = ", ".join(z.replace("_", " ").title() for z in ev.get("zones") or [])
        body = f"{cam_name}{' · ' + zones if zones else ''} · {time.strftime('%-I:%M %p', time.localtime(ev.get('removed_at') or ev['start']))}"
        base = (self.cfg.get("public_url") or "").rstrip("/")
        msgs = []
        for d in devs:
            m = {"to": d["token"], "title": title, "body": body, "sound": "default", "priority": "high",
                 "channelId": "events", "categoryId": "event", "mutableContent": True,
                 "data": {"event_id": ev["id"], "camera": ev["camera"], "label": ev["label"]}}
            if base:
                m["data"]["image"] = f"{base}/api/events/{ev['id']}/thumb.jpg"
            msgs.append(m)
        self._post(msgs)

    def test(self, token: str):
        self.client.post(EXPO_URL, json=[{"to": token, "title": "Sentinel", "body": "Test notification ✔",
                                          "sound": "default", "priority": "high", "channelId": "events"}])
