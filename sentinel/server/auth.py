"""Authentication: login sessions (cookie), API tokens (Bearer / ?token=) and legacy HTTP basic auth."""
from __future__ import annotations

import base64
import hashlib
import secrets
import time

from .db import DB

SESSION_COOKIE = "sentinel_session"
SESSION_DAYS = 30


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class Auth:
    def __init__(self, db: DB, cfg):
        self.db, self.cfg = db, cfg
        db.execute("""CREATE TABLE IF NOT EXISTS tokens (
            id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, kind TEXT NOT NULL,
            hash TEXT NOT NULL UNIQUE, prefix TEXT NOT NULL, created REAL NOT NULL,
            last_used REAL, expires REAL)""")

    @property
    def enabled(self) -> bool:
        return bool(self.cfg.auth.get("username") and self.cfg.auth.get("password"))

    def check_password(self, username: str, password: str) -> bool:
        u, p = str(self.cfg.auth.get("username") or ""), str(self.cfg.auth.get("password") or "")
        return bool(u and p) and secrets.compare_digest(username, u) and secrets.compare_digest(password, p)

    def create(self, name: str, kind: str = "api", days: float | None = None) -> str:
        token = ("cui_" if kind == "api" else "ses_") + secrets.token_urlsafe(32)
        self.db.execute("INSERT INTO tokens(name,kind,hash,prefix,created,expires) VALUES (?,?,?,?,?,?)",
                        (name, kind, _hash(token), token[:9], time.time(),
                         time.time() + days * 86400 if days else None))
        return token

    def validate(self, token: str | None) -> dict | None:
        if not token:
            return None
        rows = self.db.query("SELECT id,name,kind,expires,last_used FROM tokens WHERE hash=?", (_hash(token),))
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

    def list(self, kind: str) -> list[dict]:
        return self.db.query("SELECT id,name,prefix,created,last_used,expires FROM tokens WHERE kind=? "
                             "ORDER BY created DESC", (kind,))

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

    def sign(self, path: str, ttl: int = 86400) -> str:
        """path → path?exp=…&sig=… valid for ttl seconds, for exactly that path."""
        import hmac
        exp = int(time.time() + ttl)
        sig = hmac.new(self._secret(), f"{path}|{exp}".encode(), hashlib.sha256).hexdigest()[:32]
        return f"{path}{'&' if '?' in path else '?'}exp={exp}&sig={sig}"

    def signed_ok(self, path: str, query) -> bool:
        import hmac
        sig, exp = query.get("sig"), query.get("exp")
        if not sig or not exp or not str(exp).isdigit() or int(exp) < time.time():
            return False
        want = hmac.new(self._secret(), f"{path}|{exp}".encode(), hashlib.sha256).hexdigest()[:32]
        return hmac.compare_digest(want, str(sig))

    def request_ok(self, headers, cookies, query, path: str | None = None) -> bool:
        if not self.enabled:
            return True
        if path and self.signed_ok(path, query):
            return True
        h = headers.get("authorization", "")
        if h.lower().startswith("bearer ") and self.validate(h[7:].strip()):
            return True
        if h.lower().startswith("basic "):
            try:
                u, _, p = base64.b64decode(h[6:]).decode().partition(":")
                if self.check_password(u, p):
                    return True
            except Exception:  # noqa: BLE001
                pass
        if self.validate(cookies.get(SESSION_COOKIE)):
            return True
        return bool(self.validate(query.get("token")))
