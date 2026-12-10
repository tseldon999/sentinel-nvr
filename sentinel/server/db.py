"""SQLite storage for recordings index and events."""
from __future__ import annotations

import json
import sqlite3
import threading
from typing import Any

SCHEMA = """
CREATE TABLE IF NOT EXISTS recordings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    camera TEXT NOT NULL,
    start REAL NOT NULL,
    end REAL NOT NULL,
    path TEXT NOT NULL,
    size INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_rec_cam_start ON recordings(camera, start);
CREATE INDEX IF NOT EXISTS idx_rec_start ON recordings(start);

CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY,
    camera TEXT NOT NULL,
    label TEXT NOT NULL,
    sub_label TEXT,
    score REAL NOT NULL DEFAULT 0,
    start REAL NOT NULL,
    end REAL,
    zones TEXT NOT NULL DEFAULT '[]',
    loitering INTEGER NOT NULL DEFAULT 0,
    stationary INTEGER NOT NULL DEFAULT 0,
    box TEXT,
    favorite INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_ev_start ON events(start DESC);
CREATE INDEX IF NOT EXISTS idx_ev_cam_start ON events(camera, start DESC);
CREATE INDEX IF NOT EXISTS idx_ev_label ON events(label);
"""


class DB:
    def __init__(self, path: str):
        self.conn = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self.conn.row_factory = sqlite3.Row
        self.lock = threading.RLock()
        with self.lock:
            self.conn.execute("PRAGMA journal_mode=WAL")
            self.conn.execute("PRAGMA synchronous=NORMAL")
            self.conn.executescript(SCHEMA)

    def execute(self, sql: str, params: tuple | list = ()) -> sqlite3.Cursor:
        with self.lock:
            return self.conn.execute(sql, params)

    def query(self, sql: str, params: tuple | list = ()) -> list[dict[str, Any]]:
        with self.lock:
            return [dict(r) for r in self.conn.execute(sql, params).fetchall()]

    # ------------------------------------------------------------------ recordings
    def add_recording(self, camera: str, start: float, end: float, path: str, size: int) -> None:
        self.execute("INSERT INTO recordings(camera,start,end,path,size) VALUES (?,?,?,?,?)",
                     (camera, start, end, path, size))

    def recordings(self, camera: str, start: float, end: float) -> list[dict]:
        return self.query("SELECT id,start,end FROM recordings WHERE camera=? AND end>? AND start<? ORDER BY start",
                          (camera, start, end))

    # ------------------------------------------------------------------ events
    @staticmethod
    def _event_row(r: dict) -> dict:
        r["zones"] = json.loads(r["zones"] or "[]")
        r["box"] = json.loads(r["box"]) if r.get("box") else None
        r["loitering"] = bool(r["loitering"])
        r["stationary"] = bool(r["stationary"])
        r["favorite"] = bool(r["favorite"])
        return r

    def upsert_event(self, ev: dict) -> None:
        self.execute(
            """INSERT INTO events(id,camera,label,sub_label,score,start,end,zones,loitering,stationary,box)
               VALUES (:id,:camera,:label,:sub_label,:score,:start,:end,:zones,:loitering,:stationary,:box)
               ON CONFLICT(id) DO UPDATE SET sub_label=excluded.sub_label, score=excluded.score,
               end=excluded.end, zones=excluded.zones, loitering=excluded.loitering,
               stationary=excluded.stationary, box=excluded.box""",
            {**ev, "zones": json.dumps(ev.get("zones", [])), "box": json.dumps(ev.get("box")),
             "loitering": int(ev.get("loitering", False)), "stationary": int(ev.get("stationary", False))})

    def event(self, event_id: str) -> dict | None:
        rows = self.query("SELECT * FROM events WHERE id=?", (event_id,))
        return self._event_row(rows[0]) if rows else None

    def events(self, camera: str | None = None, label: str | None = None, zone: str | None = None,
               sub_label: str | None = None, after: float | None = None, before: float | None = None,
               favorite: bool | None = None, limit: int = 100) -> list[dict]:
        sql, params = "SELECT * FROM events WHERE 1=1", []
        if camera:
            cams = camera.split(",")
            sql += f" AND camera IN ({','.join('?' * len(cams))})"
            params += cams
        if label:
            labels = label.split(",")
            sql += f" AND label IN ({','.join('?' * len(labels))})"
            params += labels
        if zone:
            sql += " AND zones LIKE ?"
            params.append(f'%"{zone}"%')
        if sub_label:
            sql += " AND sub_label LIKE ?"
            params.append(f"%{sub_label}%")
        if after is not None:
            sql += " AND start>=?"
            params.append(after)
        if before is not None:
            sql += " AND start<?"
            params.append(before)
        if favorite:
            sql += " AND favorite=1"
        sql += " ORDER BY start DESC LIMIT ?"
        params.append(limit)
        return [self._event_row(r) for r in self.query(sql, params)]
