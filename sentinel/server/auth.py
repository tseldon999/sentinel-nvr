"""Authentication: login sessions (cookie), API tokens (Bearer / ?token=) and legacy HTTP basic auth."""
from __future__ import annotations

import base64
import hashlib
import ipaddress
import logging
import secrets
import threading
import time
from urllib.parse import parse_qsl, urlencode

from .db import DB

SESSION_COOKIE = "sentinel_session"
SESSION_DAYS = 30

# What a user may do. The admin account (the one in Settings → Account) can do everything, including managing users.
PERMS = {
    "live": "Watch live video",
    "recordings": "Watch recordings, detections and episodes",
    "export": "Download clips",
    "ptz": "Move PTZ cameras and use presets",
    "talk": "Two-way talk",
    "controls": "Lights, siren, chime and other camera controls",
    "faces": "Name and remove faces",
    "delete": "Delete detections and recordings",
    "settings": "Change settings (cameras, detection, recording…)",
    "users": "Manage users",
}
ROLES = {
    "admin": list(PERMS),
    "member": ["live", "recordings", "export", "ptz", "talk", "controls", "faces"],
    "viewer": ["live", "recordings"],
    "live": ["live"],
}
OWNER = {"id": 0, "username": None, "role": "admin", "perms": set(PERMS), "cameras": None, "owner": True}


def hash_password(pw: str) -> str:
    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", pw.encode(), salt.encode(), 200_000)
    return f"pbkdf2$200000${salt}${dk.hex()}"


def verify_password(pw: str, stored: str) -> bool:
    try:
        _, it, salt, h = stored.split("$")
        dk = hashlib.pbkdf2_hmac("sha256", pw.encode(), salt.encode(), int(it))
        return secrets.compare_digest(dk.hex(), h)
    except (ValueError, AttributeError):
        return False


log = logging.getLogger("sentinel.auth")


class Throttle:
    """Failed sign-ins per client address. The first few misses are free; after that the address has to wait,
    30 s doubling each further miss up to 15 minutes. A success clears it, and misses older than the window are forgotten.
    Covers the login form and HTTP basic auth, so a password can't be guessed at internet speed."""
    FREE, WINDOW, MAX_WAIT = 5, 900, 900

    def __init__(self):
        self._f: dict[str, list] = {}  # ip -> [misses, first miss, blocked until]
        self._lock = threading.Lock()

    def wait(self, ip: str) -> int:
        """Seconds this address must still wait (0 = may try)."""
        with self._lock:
            e = self._f.get(ip)
            return max(0, int(e[2] - time.time()) + 1) if e and e[2] > time.time() else 0

    def fail(self, ip: str, who: str = "") -> None:
        now = time.time()
        with self._lock:
            if len(self._f) > 5000:  # forget stale addresses
                self._f = {k: v for k, v in self._f.items() if now - v[1] < self.WINDOW or v[2] > now}
            e = self._f.get(ip)
            if not e or (now - e[1] > self.WINDOW and e[2] <= now):
                e = self._f[ip] = [0, now, 0.0]
            e[0] += 1
            if e[0] >= self.FREE:
                e[2] = now + min(self.MAX_WAIT, 30 * 2 ** (e[0] - self.FREE))
            n, until = e[0], e[2]
        log.warning("Failed sign-in from %s%s (%d in a row)%s", ip, f" as {who!r}" if who else "", n,
                    f"; blocked for {int(until - now)} s" if until > now else "")

    def ok(self, ip: str) -> None:
        with self._lock:
            self._f.pop(ip, None)


def client_ip(scope_client, headers, trusted: list | None = None) -> str:
    """The caller's address. Behind a reverse proxy or tunnel on a trusted address (server.trusted_proxies, default
    this machine only), use the address the proxy reports, so one attacker can't get every remote user blocked."""
    peer = scope_client.host if scope_client else "unknown"
    nets = []
    for t in (trusted if trusted is not None else ["127.0.0.1/32", "::1/128"]):
        try:
            nets.append(ipaddress.ip_network(str(t), strict=False))
        except ValueError:
            pass
    try:
        is_trusted = any(ipaddress.ip_address(peer) in n for n in nets)
    except ValueError:
        is_trusted = False
    if is_trusted:
        fwd = headers.get("cf-connecting-ip") or headers.get("x-real-ip") or \
            (headers.get("x-forwarded-for") or "").split(",")[-1].strip()
        if fwd:
            return fwd
    return peer


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class Auth:
    def __init__(self, db: DB, cfg):
        self.db, self.cfg = db, cfg
        self.throttle = Throttle()
        db.execute("""CREATE TABLE IF NOT EXISTS tokens (
            id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, kind TEXT NOT NULL,
            hash TEXT NOT NULL UNIQUE, prefix TEXT NOT NULL, created REAL NOT NULL,
            last_used REAL, expires REAL)""")
        try:  # 2.11: tokens belong to a user (NULL = the admin account)
            db.execute("ALTER TABLE tokens ADD COLUMN user_id INTEGER")
        except Exception:  # noqa: BLE001 - already there
            pass
        db.execute("""CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE COLLATE NOCASE, pw TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'member', perms TEXT NOT NULL DEFAULT '[]', cameras TEXT,
            created REAL NOT NULL, last_login REAL, disabled INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '')""")

    @property
    def enabled(self) -> bool:
        return bool(self.cfg.auth.get("username") and self.cfg.auth.get("password"))

    # ------------------------------------------------------------ users
    def owner(self) -> dict:
        return {**OWNER, "username": str(self.cfg.auth.get("username") or "admin")}

    def _user(self, row: dict) -> dict:
        import json
        perms = set(ROLES.get(row["role"]) or json.loads(row["perms"] or "[]"))
        if row["role"] == "admin":
            perms = set(PERMS)
        cams = json.loads(row["cameras"]) if row.get("cameras") else None
        return {"id": row["id"], "username": row["username"], "role": row["role"], "perms": perms,
                "cameras": set(cams) if cams is not None else None, "owner": False, "disabled": bool(row["disabled"]),
                "created": row["created"], "last_login": row["last_login"], "note": row.get("note") or ""}

    def user(self, uid: int | None) -> dict | None:
        if not uid:
            return self.owner()
        rows = self.db.query("SELECT * FROM users WHERE id=?", (uid,))
        if not rows or rows[0]["disabled"]:
            return None
        return self._user(rows[0])

    def users(self) -> list[dict]:
        return [self._user(r) for r in self.db.query("SELECT * FROM users ORDER BY username COLLATE NOCASE")]

    def save_user(self, uid: int | None, username: str, role: str, perms: list[str], cameras: list[str] | None,
                  password: str | None = None, disabled: bool = False, note: str = "") -> int:
        import json
        username = username.strip()
        if not username or len(username) > 40:
            raise ValueError("Enter a username (up to 40 characters)")
        if username.lower() == str(self.cfg.auth.get("username") or "").lower():
            raise ValueError("That's the admin account's username")
        if role not in ROLES and role != "custom":
            raise ValueError("Unknown role")
        perms = [p for p in perms if p in PERMS] if role == "custom" else []
        cams = json.dumps(sorted(cameras)) if cameras is not None else None
        if uid:
            self.db.execute("UPDATE users SET username=?, role=?, perms=?, cameras=?, disabled=?, note=? WHERE id=?",
                            (username, role, json.dumps(perms), cams, int(disabled), note[:200], uid))
            if password:
                self.set_password(uid, password)
            if disabled:  # sign them out everywhere
                self.db.execute("DELETE FROM tokens WHERE user_id=?", (uid,))
            return uid
        if not password or len(password) < 6:
            raise ValueError("Give the new user a password of at least 6 characters")
        self.db.execute("INSERT INTO users(username,pw,role,perms,cameras,created,disabled,note) VALUES (?,?,?,?,?,?,?,?)",
                        (username, hash_password(password), role, json.dumps(perms), cams, time.time(), int(disabled), note[:200]))
        return self.db.query("SELECT id FROM users WHERE username=?", (username,))[0]["id"]

    def set_password(self, uid: int, password: str):
        if len(password) < 6:
            raise ValueError("Use at least 6 characters")
        self.db.execute("UPDATE users SET pw=? WHERE id=?", (hash_password(password), uid))

    def delete_user(self, uid: int):
        self.db.execute("DELETE FROM tokens WHERE user_id=?", (uid,))
        self.db.execute("DELETE FROM users WHERE id=?", (uid,))

    def check_password(self, username: str, password: str) -> dict | None:
        """The user these credentials belong to, or None."""
        u, p = str(self.cfg.auth.get("username") or ""), str(self.cfg.auth.get("password") or "")
        if u and p and secrets.compare_digest(username.lower(), u.lower()) and secrets.compare_digest(password, p):
            return self.owner()
        rows = self.db.query("SELECT * FROM users WHERE lower(username)=lower(?) AND disabled=0", (username,))
        if rows and verify_password(password, rows[0]["pw"]):
            self.db.execute("UPDATE users SET last_login=? WHERE id=?", (time.time(), rows[0]["id"]))
            return self._user(rows[0])
        return None

    def create(self, name: str, kind: str = "api", days: float | None = None, user_id: int | None = None) -> str:
        token = ("cui_" if kind == "api" else "ses_") + secrets.token_urlsafe(32)
        self.db.execute("INSERT INTO tokens(name,kind,hash,prefix,created,expires,user_id) VALUES (?,?,?,?,?,?,?)",
                        (name, kind, _hash(token), token[:9], time.time(),
                         time.time() + days * 86400 if days else None, user_id or None))
        return token

    def validate(self, token: str | None) -> dict | None:
        if not token:
            return None
        rows = self.db.query("SELECT id,name,kind,expires,last_used,user_id FROM tokens WHERE hash=?", (_hash(token),))
        if not rows:
            return None
        row = rows[0]
        now = time.time()
        if row["expires"] and row["expires"] < now:
            self.db.execute("DELETE FROM tokens WHERE id=?", (row["id"],))
            return None
        if not row["last_used"] or now - row["last_used"] > 60:
            self.db.execute("UPDATE tokens SET last_used=? WHERE id=?", (now, row["id"]))
        return row

    def revoke(self, token_id: int) -> None:
        self.db.execute("DELETE FROM tokens WHERE id=?", (token_id,))

    def revoke_token(self, token: str) -> None:
        self.db.execute("DELETE FROM tokens WHERE hash=?", (_hash(token),))

    def list(self, kind: str, user_id: int | None = None) -> list[dict]:
        if user_id:
            return self.db.query("SELECT id,name,prefix,created,last_used,expires FROM tokens WHERE kind=? AND user_id=? "
                                 "ORDER BY created DESC", (kind, user_id))
        return self.db.query("SELECT id,name,prefix,created,last_used,expires FROM tokens WHERE kind=? AND user_id IS NULL "
                             "ORDER BY created DESC", (kind,))

    def token_owner(self, token_id: int) -> int | None:
        r = self.db.query("SELECT user_id FROM tokens WHERE id=?", (token_id,))
        return (r[0]["user_id"] or 0) if r else None

    # ------------------------------------------------------------ signed links
    def _secret(self) -> bytes:
        if not getattr(self, "_sec", None):
            row = self.db.query("SELECT hash FROM tokens WHERE kind='link_secret' LIMIT 1")
            if row:
                self._sec = row[0]["hash"].encode()
            else:
                sec = secrets.token_hex(32)
                self.db.execute("INSERT INTO tokens(name,kind,hash,prefix,created) VALUES ('link signing','link_secret',?,'-',?)", (sec, time.time()))
                self._sec = sec.encode()
        return self._sec

    def _link_sig(self, path: str, params, exp) -> str:
        """Covers the path and every parameter, so a link to part of a recording can't be edited to show another part."""
        import hmac
        rest = urlencode(sorted((str(k), str(v)) for k, v in params if k not in ("exp", "sig")))
        msg = f"{path}?{rest}|{exp}" if rest else f"{path}|{exp}"
        return hmac.new(self._secret(), msg.encode(), hashlib.sha256).hexdigest()[:32]

    def sign(self, path: str, ttl: int = 86400) -> str:
        """path[?query] → the same with exp=…&sig=… added, valid for ttl seconds, for exactly that path and query.
        Doesn't check who may see what it opens: that's up to the caller."""
        path, _, q = path.partition("?")
        params = [(k, v) for k, v in parse_qsl(q, keep_blank_values=True) if k not in ("exp", "sig")]
        exp = int(time.time() + ttl)
        return f"{path}?{urlencode([*params, ('exp', exp), ('sig', self._link_sig(path, params, exp))])}"

    def signed_ok(self, path: str, query) -> bool:
        import hmac
        sig, exp = query.get("sig"), query.get("exp")
        if not sig or not exp or not str(exp).isdigit() or int(exp) < time.time():
            return False
        params = query.multi_items() if hasattr(query, "multi_items") else query.items()  # repeated ones count too
        return hmac.compare_digest(self._link_sig(path, params, exp).encode(), str(sig).encode())

    def identify(self, headers, cookies, query, ip: str = "unknown") -> dict | None:
        """Who's asking: a user dict, or None if not signed in. ip is used to throttle wrong basic-auth passwords."""
        if not self.enabled:
            return self.owner()
        h = headers.get("authorization", "")
        row = None
        if h.lower().startswith("bearer "):
            row = self.validate(h[7:].strip())
        elif h.lower().startswith("basic "):
            if self.throttle.wait(ip):
                return None
            try:
                u, _, p = base64.b64decode(h[6:]).decode().partition(":")
            except Exception:  # noqa: BLE001
                return None
            who = self.check_password(u, p)
            if who:
                self.throttle.ok(ip)
            else:
                self.throttle.fail(ip, u)
            return who
        row = row or self.validate(cookies.get(SESSION_COOKIE)) or self.validate(query.get("token"))
        return self.user(row["user_id"]) if row else None

    def request_ok(self, headers, cookies, query, path: str | None = None, ip: str = "unknown") -> bool:
        if not self.enabled:
            return True
        if path and self.signed_ok(path, query):
            return True
        return self.identify(headers, cookies, query, ip) is not None


def can(user: dict | None, perm: str, camera: str | None = None) -> bool:
    if not user:
        return False
    if user.get("owner") or user.get("role") == "admin":
        return True
    if perm and perm not in user["perms"]:
        return False
    return camera is None or user["cameras"] is None or camera in user["cameras"]


def public_user(u: dict) -> dict:
    return {"id": u["id"], "username": u["username"], "role": u["role"], "perms": sorted(u["perms"]),
            "cameras": sorted(u["cameras"]) if u.get("cameras") is not None else None, "owner": bool(u.get("owner")),
            "admin": bool(u.get("owner") or u.get("role") == "admin"), "disabled": bool(u.get("disabled")),
            "created": u.get("created"), "last_login": u.get("last_login"), "note": u.get("note", "")}
