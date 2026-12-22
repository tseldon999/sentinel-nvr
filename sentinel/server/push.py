"""Push notifications to the Sentinel companion app.

Android phones register their own Firebase (FCM) address ("fcm:<token>") and Sentinel sends to Firebase directly,
signed with the Firebase service-account key uploaded under Settings -> Notifications. Phones registered with an
Expo push token (older app builds, iOS) still go through Expo's push service.
"""
from __future__ import annotations

import base64
import json
import logging
import os
import queue
import threading
import time

import httpx

from .config import CONFIG_PATH

log = logging.getLogger("sentinel.push")
EXPO_URL = "https://exp.host/--/api/v2/push/send"
EXPO_PREFIXES = ("ExponentPushToken[", "ExpoPushToken[")
FCM_PREFIX = "fcm:"
FCM_KEY_FILE = os.path.join(os.path.dirname(CONFIG_PATH), "fcm-service-account.json")
FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging"


def check_service_account(sa: dict) -> None:
    """Raise ValueError unless this looks like a Firebase service-account key (not google-services.json)."""
    if not isinstance(sa, dict):
        raise ValueError("That isn't a JSON object")
    if "project_info" in sa and "client" in sa:
        raise ValueError("That's google-services.json (it goes in the app build). Upload the service-account private key from "
                         "Firebase → Project settings → Service accounts → Generate new private key")
    if sa.get("type") != "service_account":
        raise ValueError("That isn't a service-account key (its \"type\" should be \"service_account\")")
    for k in ("project_id", "private_key", "client_email"):
        if not sa.get(k):
            raise ValueError(f"The key file is missing \"{k}\"")


class FCM:
    """Firebase Cloud Messaging HTTP v1, authorised with a service-account key (OAuth2 JWT bearer, RS256)."""

    def __init__(self, client: httpx.Client, path: str = FCM_KEY_FILE):
        self.client, self.path = client, path
        self._sa, self._mtime, self._tok, self._exp = None, None, None, 0.0
        self._lock = threading.Lock()

    def account(self) -> dict | None:
        try:
            m = os.path.getmtime(self.path)
        except OSError:
            self._sa = self._mtime = None
            return None
        if m != self._mtime:
            try:
                with open(self.path) as f:
                    sa = json.load(f)
                check_service_account(sa)
                self._sa, self._tok = sa, None
            except (OSError, ValueError) as e:
                log.warning("Firebase key %s unusable: %s", self.path, e)
                self._sa = None
            self._mtime = m
        return self._sa

    def status(self) -> dict:
        sa = self.account()
        return {"configured": bool(sa), "project_id": (sa or {}).get("project_id"), "client_email": (sa or {}).get("client_email")}

    def _access_token(self) -> str:
        from cryptography.hazmat.primitives import hashes, serialization
        from cryptography.hazmat.primitives.asymmetric import padding
        sa = self.account()
        if not sa:
            raise RuntimeError("No Firebase key yet: upload it under Settings → Notifications → Firebase")
        with self._lock:
            if self._tok and time.time() < self._exp - 120:
                return self._tok
            now = int(time.time())
            uri = sa.get("token_uri") or "https://oauth2.googleapis.com/token"
            b64 = lambda b: base64.urlsafe_b64encode(b).rstrip(b"=")  # noqa: E731
            enc = lambda o: b64(json.dumps(o, separators=(",", ":")).encode())  # noqa: E731
            signing = enc({"alg": "RS256", "typ": "JWT"}) + b"." + enc(
                {"iss": sa["client_email"], "scope": FCM_SCOPE, "aud": uri, "iat": now, "exp": now + 3600})
            key = serialization.load_pem_private_key(sa["private_key"].encode(), password=None)
            jwt = (signing + b"." + b64(key.sign(signing, padding.PKCS1v15(), hashes.SHA256()))).decode()
            r = self.client.post(uri, data={"grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer", "assertion": jwt})
            if r.status_code != 200:
                raise RuntimeError(f"Google refused the Firebase key ({r.status_code}): {r.text[:200]}")
            j = r.json()
            self._tok, self._exp = j["access_token"], now + int(j.get("expires_in", 3600))
            return self._tok

    @staticmethod
    def build(token: str, m: dict) -> dict:
        """An Expo-style message (to/title/body/data/channelId/richContent...) as an FCM v1 message for expo-notifications.
        The app's own data goes in data.body as JSON, which is where expo-notifications reads it from. With a picture the
        message carries a notification part too, as Android only shows pictures from that."""
        channel = m.get("channelId") or "events"
        data = {"title": m.get("title") or "", "message": m.get("body") or "", "channelId": channel,
                "body": json.dumps(m.get("data") or {}, separators=(",", ":"))}
        if m.get("categoryId"):
            data["categoryId"] = m["categoryId"]
        msg = {"token": token, "data": data,
               "android": {"priority": "HIGH" if m.get("priority", "high") == "high" else "NORMAL", "ttl": f"{int(m.get('ttl') or 3600)}s"}}
        img = (m.get("richContent") or {}).get("image")
        if img:
            msg["notification"] = {"title": data["title"], "body": data["message"], "image": img}
            an = {"channel_id": channel, "image": img}
            if m.get("sound"):
                an["sound"] = "default"
            msg["android"]["notification"] = an
        return {"message": msg}

    def send(self, token: str, m: dict) -> tuple[bool, str, bool]:
        """-> (sent, error, phone gone). The phone is gone when Firebase says the address no longer exists."""
        sa = self.account()
        url = f"https://fcm.googleapis.com/v1/projects/{(sa or {}).get('project_id')}/messages:send"
        try:
            r = self.client.post(url, json=self.build(token, m), headers={"Authorization": f"Bearer {self._access_token()}"})
        except Exception as e:  # noqa: BLE001
            return False, str(e)[:300], False
        if r.status_code == 200:
            return True, "", False
        try:
            err = r.json().get("error") or {}
        except ValueError:
            err = {}
        codes = {d.get("errorCode") for d in err.get("details") or [] if isinstance(d, dict)}
        gone = r.status_code == 404 or "UNREGISTERED" in codes
        return False, f"Firebase {r.status_code}: {err.get('message') or r.text[:200]}", gone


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
        self.fcm = FCM(self.client)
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

    def _post(self, msgs: list[dict]) -> list[str]:
        """Send to every phone, Firebase or Expo by how it registered. Returns the errors (also kept in stats)."""
        errors: list[str] = []
        for m in [m for m in msgs if m["to"].startswith(FCM_PREFIX)]:
            ok, err, gone = self.fcm.send(m["to"][len(FCM_PREFIX):], m)
            if ok:
                self.stats["sent"] += 1
                continue
            self.stats["errors"] += 1
            self.stats["last_error"] = err
            errors.append(err)
            if gone:
                log.info("Removing a phone Firebase no longer knows about")
                self.remove(m["to"])
        msgs = [m for m in msgs if m["to"].startswith(EXPO_PREFIXES)]
        if msgs:
            errors += self._post_expo(msgs)
        return errors

    def _post_expo(self, msgs: list[dict]) -> list[str]:
        errors: list[str] = []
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
                    errors.append(self.stats["last_error"])
                else:
                    self.stats["sent"] += 1
        return errors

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
        if ev["camera"] in (f.get("muted") or []):  # "Mute <camera> on this phone"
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
        errors = self._post([msg])
        if errors:
            raise RuntimeError(errors[0])
