"""In-memory + on-disk log for Settings → Logs.

Every log record from Sentinel's loggers lands in a ring buffer (the last 5000 lines, for the live view) and in
<storage>/logs/sentinel.log, rotated daily and kept for 7 days (for searching further back and for downloads).
"""
from __future__ import annotations

import collections
import glob
import logging
import logging.handlers
import os
import threading
import time

LEVELS = {"DEBUG": 10, "INFO": 20, "WARNING": 30, "ERROR": 40, "CRITICAL": 50}
_buf: collections.deque = collections.deque(maxlen=5000)
_lock = threading.Lock()
_seq = 0
_dir: str | None = None


def source_of(name: str) -> str:
    if name == "sentinel":
        return "system"
    if name.startswith("sentinel."):
        return name.split(".", 1)[1]
    return name.split(".")[0]


class BufferHandler(logging.Handler):
    def emit(self, rec: logging.LogRecord) -> None:
        global _seq
        try:
            msg = rec.getMessage()
            if rec.exc_info and rec.exc_info[0]:
                msg += " | " + logging.Formatter().formatException(rec.exc_info).splitlines()[-1]
            level = "ERROR" if rec.levelno >= 40 else rec.levelname
            with _lock:
                _seq += 1
                _buf.append({"id": _seq, "ts": rec.created, "level": level, "source": source_of(rec.name), "msg": msg[:2000]})
        except Exception:  # noqa: BLE001 - logging must never raise
            pass


def install(storage_path: str, level: int = logging.INFO) -> None:
    """Attach the buffer and the rotating file to the root logger. Call once, after basicConfig."""
    global _dir
    root = logging.getLogger()
    bh = BufferHandler(level=logging.DEBUG)
    root.addHandler(bh)
    _dir = os.path.join(storage_path, "logs")
    try:
        os.makedirs(_dir, exist_ok=True)
        fh = logging.handlers.TimedRotatingFileHandler(os.path.join(_dir, "sentinel.log"), when="midnight", backupCount=7, encoding="utf-8")
        fh.setFormatter(logging.Formatter("%(asctime)s %(levelname)-7s %(name)s: %(message)s"))
        fh.setLevel(level)
        root.addHandler(fh)
    except OSError as e:
        logging.getLogger("sentinel").warning("Log file not available: %s", e)


def query(level: str | None = None, source: str | None = None, q: str | None = None, since: float | None = None,
          after_id: int | None = None, limit: int = 500) -> dict:
    """Newest first. level is a minimum ("WARNING" shows warnings and errors); an exact level with "=" prefix."""
    with _lock:
        rows = list(_buf)
    exact = level.startswith("=") if level else False
    lv = LEVELS.get((level or "").lstrip("=").upper(), 0)
    ql = (q or "").lower()
    out, counts, sources = [], {"WARNING": 0, "ERROR": 0}, collections.Counter()
    for r in reversed(rows):
        if since and r["ts"] < since:
            break
        sources[r["source"]] += 1
        if r["level"] in counts:
            counts[r["level"]] += 1
        if after_id and r["id"] <= after_id:
            continue
        rl = LEVELS.get(r["level"], 20)
        if lv and (rl != lv if exact else rl < lv):
            continue
        if source and r["source"] != source:
            continue
        if ql and ql not in r["msg"].lower() and ql not in r["source"]:
            continue
        if len(out) < limit:
            out.append(r)
    return {"lines": out, "counts": counts, "sources": sorted(sources), "last_id": rows[-1]["id"] if rows else 0,
            "oldest": rows[0]["ts"] if rows else time.time()}


def files() -> list[str]:
    """Log files on disk, oldest first."""
    if not _dir:
        return []
    fs = glob.glob(os.path.join(_dir, "sentinel.log*"))
    return sorted(fs, key=os.path.getmtime)
