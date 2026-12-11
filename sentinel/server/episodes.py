"""Episodes: one story instead of many clips.

Events that follow each other closely, on any camera, are one episode: someone walks up the driveway (Driveway),
rings (Front Door) and leaves (Driveway again). Episodes are worked out from the events table when asked for,
so nothing extra is stored apart from the written summary (cached per set of events).
"""
from __future__ import annotations

import hashlib
import json
import logging
import time

log = logging.getLogger("sentinel.episodes")

SUMMARY_PROMPT = """These are detections from home security cameras, in time order, that belong to one episode:
{lines}

Write a JSON object with:
"title": at most 7 words, what happened (e.g. "Courier drops off a package"),
"summary": 1-3 plain sentences telling the story across the cameras, in past tense, no speculation beyond the notes,
"level": "info", "notable" or "alert" (alert only for something that looks like a threat).
Only the JSON."""


def _nice(s: str) -> str:
    return (s or "").replace("_", " ")


class Episodes:
    def __init__(self, app):
        self.app, self.db = app, app.db
        self.db.execute("CREATE TABLE IF NOT EXISTS episode_summaries (key TEXT PRIMARY KEY, title TEXT, summary TEXT, level TEXT, created REAL)")

    @property
    def gap(self) -> float:
        return float((self.app.cfg.server or {}).get("episode_gap", 45))

    def list(self, after: float | None = None, before: float | None = None, camera: str | None = None, limit: int = 50) -> list[dict]:
        before = before or time.time() + 60
        after = after or before - 86400
        evs = self.db.events(after=after - 600, before=before, limit=5000)
        evs = sorted((e for e in evs if e["start"] >= after - self.gap), key=lambda e: e["start"])
        groups: list[list[dict]] = []
        end = -1.0
        max_len = float((self.app.cfg.server or {}).get("episode_max", 900))
        for e in evs:
            e_end = e.get("end") or time.time()
            if groups and e["start"] <= end + self.gap and e["start"] - groups[-1][0]["start"] < max_len:
                groups[-1].append(e)
                end = max(end, e_end)
            else:
                groups.append([e])
                end = e_end
        eps = [self._episode(g) for g in groups]
        if camera:
            eps = [x for x in eps if camera in x["cameras"]]
        eps.sort(key=lambda x: x["start"], reverse=True)
        return eps[:limit]

    def get(self, ep_id: str) -> dict | None:
        ev = self.db.event(ep_id)
        if not ev:
            return None
        for ep in self.list(after=ev["start"] - 3600, before=ev["start"] + 3600, limit=500):
            if any(e["id"] == ep_id for e in ep["events"]):
                return ep
        return None

    def _key(self, g: list[dict]) -> str:
        return hashlib.sha1(",".join(sorted(e["id"] for e in g)).encode()).hexdigest()[:20]

    def _episode(self, g: list[dict]) -> dict:
        cams = []
        for e in g:
            if e["camera"] not in cams:
                cams.append(e["camera"])
        start = min(e["start"] for e in g)
        ongoing = any(not e.get("end") for e in g)
        end = max((e.get("end") or time.time()) for e in g)
        key = self._key(g)
        row = self.db.query("SELECT title, summary, level FROM episode_summaries WHERE key=?", (key,))
        title, summary, level = (row[0]["title"], row[0]["summary"], row[0]["level"]) if row else (self._auto_title(g, cams), None, None)
        return {
            "id": g[0]["id"], "key": key, "start": start, "end": end, "ongoing": ongoing, "duration": end - start,
            "cameras": cams, "camera_names": [self._cam(c) for c in cams], "labels": sorted({e["label"] for e in g}),
            "people": sorted({e["sub_label"] for e in g if e.get("sub_label") and e["label"] == "person"}),
            "title": title, "summary": summary or self._auto_summary(g), "summary_ai": bool(row), "level": level or "info",
            "cuts": self._cuts(g),
            "events": [{"id": e["id"], "camera": e["camera"], "label": e["label"], "sub_label": e.get("sub_label"),
                        "start": e["start"], "end": e.get("end"), "description": e.get("description"), "zones": e.get("zones") or []} for e in g],
        }

    def _cuts(self, g: list[dict]) -> list[dict]:
        """The edit: one stretch of recording per camera, cut over to the next camera when it starts seeing something."""
        st = self.app.cfg.storage or {}
        pre, post = float(st.get("pre_capture", 5)), float(st.get("post_capture", 5))
        per: dict[str, list[list]] = {}
        for e in sorted(g, key=lambda e: e["start"]):
            a, b = e["start"] - pre, (e.get("end") or time.time()) + post
            iv = per.setdefault(e["camera"], [])
            if iv and a <= iv[-1][1]:
                iv[-1][1] = max(iv[-1][1], b)
                iv[-1][3].add(e["label"])
            else:
                iv.append([a, b, e["id"], {e["label"]}])
        ivs = sorted(((c, *x) for c, xs in per.items() for x in xs), key=lambda x: x[1])
        cuts = []
        for i, (cam, a, b, eid, labels) in enumerate(ivs):
            if cuts and a < cuts[-1]["end"]:  # starts during the previous cut: begin where that one ended
                a = cuts[-1]["end"]
            if i + 1 < len(ivs) and ivs[i + 1][0] != cam and ivs[i + 1][1] < b:
                b = max(a + 3, ivs[i + 1][1] + 1)  # cut over to the next camera (keep at least 3 s)
            if b - a < 2:
                continue
            cuts.append({"camera": cam, "start": a, "end": b, "event_id": eid, "labels": sorted(labels)})
        return cuts[:60]

    def _cam(self, cid: str) -> str:
        c = self.app.cfg.cameras.get(cid)
        return c.name if c else cid

    def _who(self, g: list[dict]) -> str:
        people = sorted({e["sub_label"] for e in g if e.get("sub_label") and e["label"] == "person"})
        if people:
            return " and ".join(people)
        labels = [e["label"] for e in g]
        for l in ("person", "car", "truck", "package", "dog", "cat"):
            if l in labels:
                return {"person": "Someone", "car": "A car", "truck": "A truck", "package": "A package", "dog": "A dog", "cat": "A cat"}[l]
        return _nice(labels[0]).capitalize()

    def _auto_title(self, g: list[dict], cams: list[str]) -> str:
        names = [self._cam(c) for c in cams]
        where = names[0] if len(names) == 1 else f"{names[0]} → {names[-1]}" if len(names) == 2 else f"{names[0]} → {len(names) - 1} more"
        if any(e["label"] == "package" for e in g):
            return f"Package at {names[0]}"
        return f"{self._who(g)} at {where}"

    def _auto_summary(self, g: list[dict]) -> str:
        if len(g) == 1 and g[0].get("description"):
            return g[0]["description"]
        steps = []
        for e in g:
            what = e.get("sub_label") if e["label"] == "person" and e.get("sub_label") else _nice(e["label"])
            steps.append(f"{what} on {self._cam(e['camera'])} at {time.strftime('%-I:%M:%S %p', time.localtime(e['start']))}")
        return "; ".join(steps[:6]) + (f"; and {len(steps) - 6} more" if len(steps) > 6 else "") + "."

    def summarize(self, ep_id: str) -> dict | None:
        """Write the AI title and summary for an episode (needs AI with a describe or query model)."""
        ep = self.get(ep_id)
        if not ep:
            return None
        ai = self.app.ai
        t = ai.task("query") or ai.task("describe")
        if not t:
            raise RuntimeError("Turn on AI (Settings → AI) to write episode summaries")
        lines = []
        for e in ep["events"]:
            who = f" ({e['sub_label']})" if e.get("sub_label") else ""
            z = f", zones {', '.join(e['zones'])}" if e.get("zones") else ""
            d = f": {e['description']}" if e.get("description") else ""
            lines.append(f"- {time.strftime('%H:%M:%S', time.localtime(e['start']))} {self._cam(e['camera'])}: {e['label']}{who}{z}{d}")
        provider, model = t
        raw = provider.chat(model, SUMMARY_PROMPT.format(lines="\n".join(lines)), None, json_mode=True)
        try:
            j = json.loads(raw[raw.index("{"):raw.rindex("}") + 1])
        except ValueError:
            j = {"title": ep["title"], "summary": raw.strip()[:600], "level": "info"}
        title = str(j.get("title") or ep["title"])[:80]
        summary = str(j.get("summary") or "")[:800]
        level = j.get("level") if j.get("level") in ("info", "notable", "alert") else "info"
        self.db.execute("INSERT OR REPLACE INTO episode_summaries(key,title,summary,level,created) VALUES (?,?,?,?,?)",
                        (ep["key"], title, summary, level, time.time()))
        return {**ep, "title": title, "summary": summary, "level": level, "summary_ai": True}
