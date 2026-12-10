"""AI: event descriptions (vision), embeddings and natural-language search.

Providers are chosen per task so you can mix, e.g. describe with local Ollama, parse queries with Claude:
  ollama | openai (and any OpenAI-compatible server: LM Studio, vLLM, OpenRouter, LocalAI) | anthropic | gemini
"""
from __future__ import annotations

import base64
import json
import logging
import queue
import re
import threading
import time
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import httpx
import numpy as np

from .config import _expand_env

log = logging.getLogger("sentinel.ai")

DESCRIBE_PROMPT = (
    "You are describing a frame from a home security camera named '{camera}'. The detected object is a {label}"
    "{who}. In one or two plain sentences, describe what is happening: who or what is visible (clothing, colours, "
    "vehicle type and colour, animals), what they are doing, and anything carried or delivered. No speculation "
    "about identity, no preamble.")

QUERY_PROMPT = """Convert a search over home security camera events into JSON filters.
Current local time: {now} ({tz}).
Cameras (id: name): {cameras}
Object labels: {labels}
Return ONLY a JSON object with keys:
  "cameras": list of camera ids or [],
  "labels": list of labels or [],
  "after": ISO-8601 local datetime or null,
  "before": ISO-8601 local datetime or null,
  "who": a person name or licence plate mentioned, or null,
  "text": the remaining visual description to match (colours, clothing, actions, vehicle types), or "".
Interpret relative times ("last night" = yesterday 18:00 to today 06:00, "this morning", "yesterday") using the current time.
Query: {query}"""


class Provider:
    def __init__(self, kind: str, conf: dict):
        self.kind = kind
        self.conf = {k: _expand_env(v) for k, v in (conf or {}).items()}
        self.client = httpx.Client(timeout=90)

    # ------------------------------------------------------------------ chat / vision
    def chat(self, model: str, prompt: str, image: bytes | None = None, json_mode: bool = False) -> str:
        b64 = base64.b64encode(image).decode() if image else None
        k = self.kind
        if k == "ollama":
            msg = {"role": "user", "content": prompt}
            if b64:
                msg["images"] = [b64]
            body = {"model": model, "messages": [msg], "stream": False, "options": {"temperature": 0.2}}
            if json_mode:
                body["format"] = "json"
            r = self._post(f"{self.conf.get('url', 'http://localhost:11434').rstrip('/')}/api/chat", body)
            return r["message"]["content"]
        if k == "openai":
            content = [{"type": "text", "text": prompt}]
            if b64:
                content.append({"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{b64}"}})
            body = {"model": model, "messages": [{"role": "user", "content": content}], "temperature": 0.2}
            if json_mode:
                body["response_format"] = {"type": "json_object"}
            r = self._post(f"{self.conf.get('url', 'https://api.openai.com/v1').rstrip('/')}/chat/completions", body,
                           {"Authorization": f"Bearer {self.conf.get('api_key', '')}"})
            return r["choices"][0]["message"]["content"]
        if k == "anthropic":
            content = []
            if b64:
                content.append({"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": b64}})
            content.append({"type": "text", "text": prompt})
            r = self._post(f"{self.conf.get('url', 'https://api.anthropic.com').rstrip('/')}/v1/messages",
                           {"model": model, "max_tokens": 400, "messages": [{"role": "user", "content": content}]},
                           {"x-api-key": self.conf.get("api_key", ""), "anthropic-version": "2023-06-01"})
            return "".join(b.get("text", "") for b in r["content"])
        if k == "gemini":
            parts = [{"text": prompt}]
            if b64:
                parts.insert(0, {"inline_data": {"mime_type": "image/jpeg", "data": b64}})
            body = {"contents": [{"parts": parts}]}
            if json_mode:
                body["generationConfig"] = {"responseMimeType": "application/json"}
            r = self._post(f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
                           body, {"x-goog-api-key": self.conf.get("api_key", "")})
            return "".join(p.get("text", "") for p in r["candidates"][0]["content"]["parts"])
        raise ValueError(f"unknown provider {k}")

    # ------------------------------------------------------------------ embeddings
    def embed(self, model: str, texts: list[str]) -> list[list[float]]:
        k = self.kind
        if k == "ollama":
            r = self._post(f"{self.conf.get('url', 'http://localhost:11434').rstrip('/')}/api/embed",
                           {"model": model, "input": texts})
            return r["embeddings"]
        if k == "openai":
            r = self._post(f"{self.conf.get('url', 'https://api.openai.com/v1').rstrip('/')}/embeddings",
                           {"model": model, "input": texts}, {"Authorization": f"Bearer {self.conf.get('api_key', '')}"})
            return [d["embedding"] for d in r["data"]]
        if k == "gemini":
            out = []
            for t in texts:
                r = self._post(f"https://generativelanguage.googleapis.com/v1beta/models/{model}:embedContent",
                               {"content": {"parts": [{"text": t}]}}, {"x-goog-api-key": self.conf.get("api_key", "")})
                out.append(r["embedding"]["values"])
            return out
        raise ValueError(f"{k} has no embeddings API - pick ollama, openai or gemini for embeddings")

    def _post(self, url: str, body: dict, headers: dict | None = None) -> dict:
        r = self.client.post(url, json=body, headers=headers or {})
        if r.status_code >= 400:
            raise RuntimeError(f"{self.kind} {r.status_code}: {r.text[:300]}")
        return r.json()


class AI:
    def __init__(self, app):
        self.app = app
        self.cfg = app.cfg.ai
        self.db = app.db
        self.q: queue.Queue = queue.Queue(maxsize=500)
        self.stats = {"described": 0, "errors": 0, "last_error": ""}
        self._init_db()
        self.providers = {name: Provider(name, conf) for name, conf in (self.cfg.get("providers") or {}).items()}
        if self.enabled:
            threading.Thread(target=self._worker, name="ai", daemon=True).start()

    @property
    def enabled(self) -> bool:
        return bool(self.cfg.get("enabled"))

    def task(self, name: str) -> tuple[Provider, str] | None:
        t = self.cfg.get(name) or {}
        p = t.get("provider")
        if not self.enabled or not p or p == "none" or p not in self.providers:
            return None
        return self.providers[p], t.get("model", "")

    def _init_db(self):
        cols = {r["name"] for r in self.db.query("PRAGMA table_info(events)")}
        if "description" not in cols:
            self.db.execute("ALTER TABLE events ADD COLUMN description TEXT")
        self.db.execute("CREATE TABLE IF NOT EXISTS event_vectors (event_id TEXT PRIMARY KEY, vec BLOB NOT NULL)")
        try:
            self.db.execute("CREATE VIRTUAL TABLE IF NOT EXISTS events_fts USING fts5("
                            "id UNINDEXED, description, label, sub_label, camera)")
            self.fts = True
        except Exception:  # noqa: BLE001
            self.fts = False

    # ------------------------------------------------------------------ describing
    def enqueue(self, ev: dict):
        labels = (self.cfg.get("describe") or {}).get("labels") or []
        if self.task("describe") and (not labels or ev["label"] in labels):
            try:
                self.q.put_nowait(ev["id"])
            except queue.Full:
                pass

    def _worker(self):
        while True:
            eid = self.q.get()
            try:
                self.describe(eid)
            except Exception as e:  # noqa: BLE001
                self.stats["errors"] += 1
                self.stats["last_error"] = str(e)[:300]
                log.warning("describe %s failed: %s", eid, e)
                time.sleep(2)

    def describe(self, event_id: str) -> str | None:
        t = self.task("describe")
        ev = self.db.event(event_id)
        if not t or not ev:
            return None
        import os
        snap = os.path.join(self.app.storage, "events", ev["camera"], f"{event_id}-snap.jpg")
        if not os.path.exists(snap):
            return None
        provider, model = t
        cam = self.app.cfg.cameras.get(ev["camera"])
        prompt = (self.cfg.get("describe") or {}).get("prompt") or DESCRIBE_PROMPT
        prompt = prompt.format(camera=cam.name if cam else ev["camera"], label=ev["label"],
                               who=f" (identified as {ev['sub_label']})" if ev.get("sub_label") else "")
        with open(snap, "rb") as f:
            text = provider.chat(model, prompt, f.read()).strip()
        self.db.execute("UPDATE events SET description=? WHERE id=?", (text, event_id))
        self.index(event_id)
        self.stats["described"] += 1
        self.app.broadcast({"type": "event_update", "event": {**ev, "description": text}})
        return text

    def index(self, event_id: str):
        ev = self.db.event(event_id)
        if not ev:
            return
        if self.fts:
            self.db.execute("DELETE FROM events_fts WHERE id=?", (event_id,))
            self.db.execute("INSERT INTO events_fts(id,description,label,sub_label,camera) VALUES (?,?,?,?,?)",
                            (event_id, ev.get("description") or "", ev["label"], ev.get("sub_label") or "", ev["camera"]))
        e = self.task("embed")
        if e and ev.get("description"):
            provider, model = e
            vec = np.asarray(provider.embed(model, [self._doc(ev)])[0], dtype=np.float32)
            vec /= (np.linalg.norm(vec) or 1)
            self.db.execute("INSERT OR REPLACE INTO event_vectors(event_id,vec) VALUES (?,?)", (event_id, vec.tobytes()))

    def _doc(self, ev: dict) -> str:
        cam = self.app.cfg.cameras.get(ev["camera"])
        return f"{ev['label']} {ev.get('sub_label') or ''} at {cam.name if cam else ev['camera']}: {ev.get('description') or ''}"

    def backfill(self, hours: float = 24) -> int:
        rows = self.db.query("SELECT id FROM events WHERE description IS NULL AND start>? AND end IS NOT NULL "
                             "ORDER BY start DESC LIMIT 400", (time.time() - hours * 3600,))
        for r in rows:
            try:
                self.q.put_nowait(r["id"])
            except queue.Full:
                break
        return len(rows)

    # ------------------------------------------------------------------ search
    def parse(self, query: str, tz: str) -> dict:
        cams = {cid: c.name for cid, c in self.app.cfg.cameras.items()}
        labels = sorted({l for c in self.app.cfg.cameras.values() for l in c.objects})
        t = self.task("query")
        if t:
            try:
                zone = ZoneInfo(tz)
            except Exception:  # noqa: BLE001
                zone = ZoneInfo("UTC")
            prompt = QUERY_PROMPT.format(now=datetime.now(zone).strftime("%A %Y-%m-%d %H:%M"), tz=tz,
                                         cameras=", ".join(f"{k}: {v}" for k, v in cams.items()),
                                         labels=", ".join(labels), query=query)
            try:
                raw = t[0].chat(t[1], prompt, json_mode=True)
                m = re.search(r"\{.*\}", raw, re.S)
                f = json.loads(m.group(0) if m else raw)
                for key in ("after", "before"):
                    if f.get(key):
                        dt = datetime.fromisoformat(str(f[key]).replace("Z", "+00:00"))
                        if dt.tzinfo is None:
                            dt = dt.replace(tzinfo=zone)
                        f[key] = dt.timestamp()
                f["cameras"] = [c for c in f.get("cameras") or [] if c in cams]
                f["labels"] = [l for l in f.get("labels") or [] if l in labels]
                f["parsed_by"] = "ai"
                return f
            except Exception as e:  # noqa: BLE001
                log.warning("query parse failed, falling back to keywords: %s", e)
        return self._keyword_parse(query, cams, labels, tz)

    def _keyword_parse(self, query: str, cams: dict, labels: list[str], tz: str) -> dict:
        q = query.lower()
        f = {"cameras": [cid for cid, n in cams.items() if n.lower() in q or cid in q],
             "labels": [l for l in labels if re.search(rf"\b{re.escape(l)}s?\b", q)],
             "after": None, "before": None, "who": None, "parsed_by": "keywords"}
        try:
            zone = ZoneInfo(tz)
        except Exception:  # noqa: BLE001
            zone = ZoneInfo("UTC")
        today = datetime.now(zone).replace(hour=0, minute=0, second=0, microsecond=0)
        if "yesterday" in q:
            f["after"], f["before"] = (today - timedelta(days=1)).timestamp(), today.timestamp()
        elif "last night" in q:
            f["after"], f["before"] = (today - timedelta(hours=6)).timestamp(), (today + timedelta(hours=6)).timestamp()
        elif "today" in q:
            f["after"] = today.timestamp()
        words = [w for w in re.findall(r"[a-z0-9]+", q) if w not in
                 {"the", "a", "an", "in", "at", "on", "of", "show", "me", "find", "any", "with", "and", "today",
                  "yesterday", "last", "night"} and w not in f["labels"]]
        f["text"] = " ".join(words)
        return f

    def search(self, query: str, tz: str = "UTC", limit: int = 60) -> dict:
        f = self.parse(query, tz)
        sql, params = "SELECT * FROM events WHERE 1=1", []
        if f.get("cameras"):
            sql += f" AND camera IN ({','.join('?' * len(f['cameras']))})"
            params += f["cameras"]
        if f.get("labels"):
            sql += f" AND label IN ({','.join('?' * len(f['labels']))})"
            params += f["labels"]
        if f.get("after"):
            sql += " AND start>=?"
            params.append(f["after"])
        if f.get("before"):
            sql += " AND start<?"
            params.append(f["before"])
        if f.get("who"):
            sql += " AND sub_label LIKE ?"
            params.append(f"%{f['who']}%")
        sql += " ORDER BY start DESC LIMIT 3000"
        rows = [self.db._event_row(r) for r in self.db.query(sql, params)]
        text = (f.get("text") or "").strip()
        method = "recent"
        if text and rows:
            scores = None
            e = self.task("embed")
            if e:
                try:
                    qv = np.asarray(e[0].embed(e[1], [text])[0], dtype=np.float32)
                    qv /= (np.linalg.norm(qv) or 1)
                    ids = [r["id"] for r in rows]
                    vecs = {}
                    for i in range(0, len(ids), 500):
                        chunk = ids[i:i + 500]
                        for v in self.db.query(f"SELECT event_id, vec FROM event_vectors WHERE event_id IN "
                                               f"({','.join('?' * len(chunk))})", chunk):
                            vecs[v["event_id"]] = np.frombuffer(v["vec"], dtype=np.float32)
                    if vecs:
                        scores = {i: float(np.dot(v, qv)) for i, v in vecs.items() if v.shape == qv.shape}
                        method = "semantic"
                except Exception as ex:  # noqa: BLE001
                    log.warning("embedding search failed: %s", ex)
            if scores is None and self.fts:
                terms = " OR ".join(f'"{w}"' for w in re.findall(r"\w+", text))
                if terms:
                    hits = self.db.query("SELECT id, bm25(events_fts) AS s FROM events_fts WHERE events_fts MATCH ? "
                                         "LIMIT 2000", (terms,))
                    scores = {h["id"]: -h["s"] for h in hits}
                    method = "keyword"
            if scores is None:
                words = text.lower().split()
                scores = {r["id"]: sum(w in (r.get("description") or "").lower() for w in words) for r in rows}
                method = "keyword"
            if method == "semantic" and scores:
                cutoff = max(0.15, max(scores.values()) - 0.18)  # relative: embedding models differ in scale
            else:
                cutoff = 1e-9
            rows = [r for r in rows if scores.get(r["id"], 0) >= cutoff]
            for r in rows:
                r["score"] = round(scores[r["id"]], 3)
            rows.sort(key=lambda r: r["score"], reverse=True)
        return {"filters": f, "method": method, "results": rows[:limit]}
