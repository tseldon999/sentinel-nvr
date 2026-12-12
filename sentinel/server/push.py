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
        for col in ("base_url TEXT NOT NULL DEFAULT ''", "user_id INTEGER NOT NULL DEFAULT 0"):  # 2.10, 2.11
            try:
                self.db.execute(f"ALTER TABLE devices ADD COLUMN {col}")
            except Exception:  # noqa: BLE001 - already there
                pass
        self.q: queue.Queue = queue.Queue(maxsize=1000)
        self.last_sent: dict[tuple, float] = {}
        self.stats = {"sent": 0, "errors": 0, "last_error": ""}
        self.client = httpx.Client(timeout=10)
        threading.Thread(target=self._worker, name="push", daemon=True).start()

    # ------------------------------------------------------------------ devices
    def register(self, token: str, name: str, platform: str, base_url: str = "", user_id: int = 0):
        now = time.time()
        self.db.execute("""INSERT INTO devices(token,name,platform,created,last_seen,base_url,user_id) VALUES (?,?,?,?,?,?,?)
                           ON CONFLICT(token) DO UPDATE SET name=excluded.name, last_seen=excluded.last_seen, user_id=excluded.user_id,
                           base_url=CASE WHEN excluded.base_url != '' THEN excluded.base_url ELSE devices.base_url END""",
                        (token, name, platform, now, now, base_url, user_id))

    def snooze(self, token: str, camera: str, minutes: float):
        for d in self.devices():
            if d["token"] == token:
                f = d["filters"]
                sn = {k: v for k, v in (f.get("snooze") or {}).items() if v > time.time()}
                sn[camera] = time.time() + max(1.0, min(minutes, 24 * 60)) * 60
                f["snooze"] = sn
                self.update(token, filters=f)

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

    def camera_rule(self, ev: dict) -> dict:
        """The camera's own notification rules (camera settings → Phone notifications)."""
        cam = self.app.cfg.cameras.get(ev["camera"])
        return dict(getattr(cam, "notify", None) or {})

    def rule_allows(self, rule: dict, kind: str, ev: dict) -> bool:
        if rule.get("enabled") is False:
            return False
        if rule.get("labels") and ev["label"] not in rule["labels"]:
            return False
        if rule.get("zones") and not set(rule["zones"]) & set(ev.get("zones") or []):
            return False
        people = rule.get("people", "any")  # any | known | unknown (faces); only applies to people
        if ev["label"] == "person" and people != "any":
            known = bool(ev.get("sub_label"))
            if (people == "known") != known:
                return False
        if kind == "loitering" and rule.get("loitering") is False:
            return False
        if kind == "package_removed" and rule.get("package_removed") is False:
            return False
        q = rule.get("quiet") or {}
        if q.get("from") and q.get("to"):
            now = time.strftime("%H:%M", time.localtime())
            a, b = q["from"], q["to"]
            if (a <= now < b) if a < b else (now >= a or now < b):
                return False
        return True

    def _matches(self, dev: dict, kind: str, ev: dict) -> bool:
        from .auth import can
        if dev.get("user_id"):  # a user's phone only hears about cameras that user may see
            u = self.app.auth.user(dev["user_id"])
            if not (can(u, "live", ev["camera"]) or can(u, "recordings", ev["camera"])):
                return False
        f = dev["filters"]
        if (f.get("snooze") or {}).get(ev["camera"], 0) > time.time():
            return False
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
        rule = self.camera_rule(ev)
        if not self.rule_allows(rule, kind, ev):
            return
        cooldown = float(rule.get("cooldown") or self.cfg.get("cooldown", 30))
        key = (ev["camera"], ev["label"], kind)
        now = time.time()
        if now - self.last_sent.get(key, 0) < cooldown:
            return
        devs = [d for d in self.devices() if d["enabled"] and self._matches(d, kind, ev)]
        if not devs:
            return
        self.last_sent[key] = now
        if rule.get("describe") and kind == "new" and (self.app.cfg.ai or {}).get("enabled"):
            # Wait a few seconds for the AI description so the notification can say what happened.
            threading.Thread(target=self._send_later, args=(kind, ev, rule, devs), daemon=True).start()
            return
        self._deliver(kind, ev, rule, devs)

    def _send_later(self, kind, ev, rule, devs):
        until = time.time() + float(rule.get("describe_wait", 8))
        while time.time() < until:
            cur = self.app.db.event(ev["id"]) or {}
            if cur.get("description"):
                ev = {**ev, "description": cur["description"], "sub_label": cur.get("sub_label") or ev.get("sub_label")}
                break
            time.sleep(0.7)
        try:
            self._deliver(kind, ev, rule, devs)
        except Exception as e:  # noqa: BLE001
            log.warning("push failed: %s", e)

    def message(self, kind: str, ev: dict, rule: dict) -> tuple[str, str]:
        cam = self.app.cfg.cameras.get(ev["camera"])
        cam_name = cam.name if cam else ev["camera"]
        who = ev.get("sub_label")
        what = (who or ev["label"]).replace("_", " ")
        what = what if who else what.title()
        if kind == "loitering":
            title = f"{what} loitering at {cam_name}"
        elif kind == "package_removed":
            title = f"Package picked up at {cam_name}"
        elif ev["label"] == "package":
            title = f"Package delivered at {cam_name}"
        else:
            title = f"{what} at {cam_name}"
        bits = []
        if ev.get("description") and rule.get("describe", False):
            bits.append(str(ev["description"]).strip()[:180])
        zones = ", ".join(z.replace("_", " ").title() for z in ev.get("zones") or [])
        bits.append(" · ".join(x for x in (zones, time.strftime("%-I:%M %p", time.localtime(ev.get("removed_at") or ev["start"]))) if x))
        return title, "\n".join(bits)

    def _deliver(self, kind: str, ev: dict, rule: dict, devs: list[dict]):
        title, body = self.message(kind, ev, rule)
        prio = rule.get("priority", "high")  # normal | high | urgent
        public = (self.cfg.get("public_url") or "").rstrip("/")
        msgs = []
        for d in devs:
            m = {"to": d["token"], "title": title, "body": body, "sound": "default" if prio != "silent" else None,
                 "priority": "normal" if prio in ("normal", "silent") else "high",
                 "channelId": {"urgent": "urgent", "normal": "events-quiet", "silent": "events-quiet"}.get(prio, "events"),
                 "categoryId": "event", "mutableContent": True, "ttl": 3600,
                 "interruptionLevel": "time-sensitive" if prio == "urgent" else "active",
                 "data": {"event_id": ev["id"], "camera": ev["camera"], "label": ev["label"], "url": f"sentinel://event/{ev['id']}"}}
            base = public or (d.get("base_url") or "").rstrip("/")
            if base and rule.get("snapshot", True):
                img = base + self.app.auth.sign(f"/api/events/{ev['id']}/snap.jpg", 3 * 86400)
                m["richContent"] = {"image": img}
                m["data"]["image"] = img
            if m["sound"] is None:
                del m["sound"]
            msgs.append(m)
        self._post(msgs)

    def test(self, token: str):
        msg = {"to": token, "title": "Sentinel", "body": "Test notification ✔", "sound": "default", "priority": "high",
               "channelId": "events", "categoryId": "event", "data": {}}
        # Show a picture too when there's a recent event, so you can check pictures reach the phone.
        dev = next((d for d in self.devices() if d["token"] == token), {})
        base = (self.cfg.get("public_url") or "").rstrip("/") or (dev.get("base_url") or "").rstrip("/")
        recent = self.app.db.query("SELECT id, camera FROM events ORDER BY start DESC LIMIT 1")
        if base and recent:
            img = base + self.app.auth.sign(f"/api/events/{recent[0]['id']}/snap.jpg", 3600)
            msg["richContent"] = {"image": img}
            msg["data"] = {"image": img, "camera": recent[0]["camera"]}
            msg["body"] = "Test notification ✔ with the latest snapshot"
        self._post([msg])
