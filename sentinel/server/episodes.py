"""Episodes: one story instead of many clips.

Events that follow each other closely, on any camera, are one episode: someone walks up the driveway (Driveway),
rings (Front Door) and leaves (Driveway again). Episodes are worked out from the events table when asked for,
so nothing extra is stored apart from the written summary (cached per set of events).

How events are joined:
- An event joins an episode when it starts within `episode_gap` seconds of the last moment anything in that episode
  was still being seen, and what it saw can belong to the same story (people, vehicles and packages go together;
  animals only with animals). Several episodes can be open at once, so a cat in the garden and a car in the street
  at the same time stay two stories.
- An episode stops taking new events after `episode_max` seconds (default 30 minutes).
- Grouping always starts from a quiet moment before the time asked about, so an event ends up in the same episode
  whether you open the day list or the episode itself.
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


# What can be one story: a person getting out of a car and leaving a package is one; a dog in the garden isn't.
_FAMILY = {"person": "visit", "face": "visit", "car": "visit", "truck": "visit", "bus": "visit", "motorcycle": "visit",
           "bicycle": "visit", "package": "visit", "license_plate": "visit",
           "dog": "animal", "cat": "animal", "bird": "animal", "horse": "animal", "sheep": "animal", "cow": "animal",
           "bear": "animal", "deer": "animal", "fox": "animal", "raccoon": "animal", "squirrel": "animal", "rabbit": "animal"}


def family(label: str) -> str:
    return _FAMILY.get(label or "", "other")


STILL_FOR = 15  # seconds of a package or parked car worth keeping


def seen_until(e: dict, now: float) -> float:
    """When the event stopped being news. A package left on the step or a parked car is still "seen" for as long as it
    sits there; for episodes only its arrival counts, or it would hold the story open and fill the edit with a still."""
    end = e.get("end") or now
    if e.get("stationary") or e.get("label") == "package":
        end = min(end, e["start"] + STILL_FOR)
    return end


def group_events(evs: list[dict], gap: float, max_len: float, now: float) -> list[list[dict]]:
    """Events (any order) -> episodes, each a time-ordered list. Pure, so it can be tested on made-up timelines."""
    open_: list[dict] = []          # {"events", "start", "last", "fams"}
    done: list[list[dict]] = []
    for e in sorted(evs, key=lambda e: (e["start"], e["id"])):
        e_end = seen_until(e, now)
        fam = family(e["label"])
        still = []
        for ep in open_:  # episodes that have gone quiet for longer than the gap can't take anything more
            (still if e["start"] <= ep["last"] + gap else done).append(ep if e["start"] <= ep["last"] + gap else ep["events"])
        open_ = still
        best = None
        for ep in open_:
            if e["start"] - ep["start"] >= max_len:
                continue
            if fam not in ep["fams"] and not (fam == "other" or "other" in ep["fams"]):
                continue
            if e["camera"] in ep["cams"]:  # same camera: certainly the same story
                best = ep
                break
            if best is None or ep["last"] > best["last"]:
                best = ep  # otherwise the one with the most recent activity
        if best is None:
            best = {"events": [], "start": e["start"], "last": e_end, "fams": set(), "cams": set()}
            open_.append(best)
        best["events"].append(e)
        best["last"] = max(best["last"], e_end)
        best["fams"].add(fam)
        best["cams"].add(e["camera"])
    done.extend(ep["events"] for ep in open_)
    return sorted(done, key=lambda g: (g[0]["start"], g[0]["id"]))


def make_cuts(g: list[dict], pre: float, post: float, now: float) -> list[dict]:
    """The edit: at every moment show the camera that most recently started seeing something, and go back to a camera
    that is still seeing something when the newer one stops. So "walks up (Driveway) → rings (Front Door) → leaves
    (Driveway)" plays in that order even when the Driveway camera saw them the whole time."""
    per: dict[str, list[list]] = {}
    for e in sorted(g, key=lambda e: e["start"]):
        a, b = e["start"] - pre, seen_until(e, now) + post
        iv = per.setdefault(e["camera"], [])
        if iv and a <= iv[-1][1]:
            iv[-1][1] = max(iv[-1][1], b)
            iv[-1][3].add(e["label"])
        else:
            iv.append([a, b, e["id"], {e["label"]}])
    ivs = [(c, *x) for c, xs in per.items() for x in xs]  # (camera, start, end, event_id, labels)
    pts = sorted({t for iv in ivs for t in (iv[1], iv[2])})
    cuts: list[dict] = []
    for a, b in zip(pts, pts[1:]):
        live = [iv for iv in ivs if iv[1] <= a and iv[2] >= b]
        if not live:
            continue  # nothing seen here: skip ahead to the next thing
        cam, s0, _e0, eid, labels = max(live, key=lambda iv: (iv[1], iv[0]))
        if cuts and cuts[-1]["camera"] == cam and abs(cuts[-1]["end"] - a) < 0.01:
            cuts[-1]["end"] = b
            cuts[-1]["labels"] = sorted(set(cuts[-1]["labels"]) | labels)
        else:
            cuts.append({"camera": cam, "start": a, "end": b, "event_id": eid, "labels": sorted(labels)})
    # Fold away flashes shorter than 2 s into the shot before them, then join what that makes adjacent.
    out: list[dict] = []
    for c in cuts:
        if out and c["end"] - c["start"] < 2 and abs(out[-1]["end"] - c["start"]) < 0.01:
            out[-1]["end"] = c["end"]
            continue
        if out and out[-1]["camera"] == c["camera"] and abs(out[-1]["end"] - c["start"]) < 0.01:
            out[-1]["end"] = c["end"]
            out[-1]["labels"] = sorted(set(out[-1]["labels"]) | set(c["labels"]))
            continue
        out.append(dict(c))
    return [c for c in out if c["end"] - c["start"] >= 1][:60]


class Episodes:
    def __init__(self, app):
        self.app, self.db = app, app.db
        self.db.execute("CREATE TABLE IF NOT EXISTS episode_summaries (key TEXT PRIMARY KEY, title TEXT, summary TEXT, level TEXT, created REAL)")

    @property
    def gap(self) -> float:
        return float((self.app.cfg.server or {}).get("episode_gap", 45))

    @property
    def max_len(self) -> float:
        return float((self.app.cfg.server or {}).get("episode_max", 1800))

    def _groups(self, after: float, before: float) -> list[list[dict]]:
        """Episodes with at least one event starting in [after, before), grouped from a quiet moment before `after`."""
        now = time.time()
        look = self.max_len + self.gap
        evs = self.db.events(after=after - look - 3600, before=before + look, limit=20000)
        evs.sort(key=lambda e: (e["start"], e["id"]))
        # Start at the latest quiet moment before `after`: nothing being seen, and nothing starting within the gap.
        begin, busy_until = 0, float("-inf")
        for i, e in enumerate(evs):
            if e["start"] >= after:
                break
            if e["start"] > busy_until + self.gap:
                begin = i
            busy_until = max(busy_until, e.get("end") or now)
        groups = group_events(evs[begin:], self.gap, self.max_len, now)
        return [g for g in groups if any(after <= e["start"] < before for e in g)]

    def list(self, after: float | None = None, before: float | None = None, camera: str | None = None, limit: int = 50) -> list[dict]:
        before = before or time.time() + 60
        after = after or before - 86400
        eps = [self._episode(g) for g in self._groups(after, before)]
        if camera:
            eps = [x for x in eps if camera in x["cameras"]]
        eps.sort(key=lambda x: x["start"], reverse=True)
        return eps[:limit]

    def get(self, ep_id: str) -> dict | None:
        ev = self.db.event(ep_id)
        if not ev:
            return None
        for g in self._groups(ev["start"], ev["start"] + 0.001):
            if any(e["id"] == ep_id for e in g):
                return self._episode(g)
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
        st = self.app.cfg.storage or {}
        return make_cuts(g, float(st.get("pre_capture", 5)), float(st.get("post_capture", 5)), time.time())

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
        # A short count instead of a list of timestamps: "4 sightings: dog (3), person (1) · Backyard → Front Door"
        counts: dict[str, int] = {}
        cams: list[str] = []
        for e in g:
            what = e.get("sub_label") if e["label"] == "person" and e.get("sub_label") else _nice(e["label"])
            counts[what] = counts.get(what, 0) + 1
            if (c := self._cam(e["camera"])) not in cams:
                cams.append(c)
        if len(g) == 1:
            what = next(iter(counts))
            return f"{what[:1].upper()}{what[1:]} seen on {cams[0]} at {time.strftime('%-I:%M:%S %p', time.localtime(g[0]['start']))}."
        txt = f"{len(g)} sightings: " + ", ".join(f"{w} ({n})" for w, n in counts.items())
        return txt + (f" · {' → '.join(cams)}" if len(cams) > 1 else "")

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
