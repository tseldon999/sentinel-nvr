"""IoU object tracker with stationary detection, zones and loitering."""
from __future__ import annotations

import itertools
import time
from collections import deque
from dataclasses import dataclass, field

from .config import ZoneConfig

_ids = itertools.count(1)


def iou(a, b) -> float:
    ix1, iy1, ix2, iy2 = max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, ix2 - ix1) * max(0.0, iy2 - iy1)
    if inter <= 0:
        return 0.0
    ua = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / ua if ua > 0 else 0.0


def point_in_poly(x: float, y: float, poly: list[list[float]]) -> bool:
    inside, n = False, len(poly)
    j = n - 1
    for i in range(n):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi + 1e-12) + xi:
            inside = not inside
        j = i
    return inside


@dataclass
class Track:
    label: str
    box: tuple[float, float, float, float]
    score: float
    first_seen: float
    last_seen: float
    id: int = field(default_factory=lambda: next(_ids))
    scores: deque = field(default_factory=lambda: deque(maxlen=10))
    hits: int = 0
    anchor: tuple | None = None
    anchor_since: float = 0.0
    stationary: bool = False
    last_moved: float = 0.0
    confirmed: bool = False
    event_id: str | None = None
    event_ended: bool = False
    zones: set = field(default_factory=set)          # zones currently in
    zones_ever: list = field(default_factory=list)   # all zones entered (ordered)
    zone_enter: dict = field(default_factory=dict)
    loitering: set = field(default_factory=set)
    best_score: float = 0.0
    best_time: float = 0.0
    sub_label: str | None = None
    recog_attempts: int = 0

    @property
    def median_score(self) -> float:
        s = sorted(self.scores)
        return s[len(s) // 2] if s else 0.0

    @property
    def anchor_point(self) -> tuple[float, float]:
        """Bottom-centre of the box: where the object touches the ground."""
        return ((self.box[0] + self.box[2]) / 2, self.box[3])


class Tracker:
    def __init__(self, tracking_cfg: dict, thresholds: dict[str, float], default_threshold: float,
                 label_lost: dict[str, float] | None = None):
        self.cfg = tracking_cfg
        self.label_lost = label_lost or {}  # labels checked less often (packages) need longer before "gone"
        self.thresholds = thresholds
        self.default_threshold = default_threshold
        self.tracks: dict[int, Track] = {}

    def threshold(self, label: str) -> float:
        return float(self.thresholds.get(label, self.default_threshold))

    def update(self, detections, zones: dict[str, ZoneConfig], now: float | None = None):
        """Returns (new_confirmed, removed) track lists."""
        now = now or time.time()
        unmatched = set(range(len(detections)))
        pairs = []
        for tid, t in self.tracks.items():
            for i, (label, score, box) in enumerate(detections):
                if label == t.label:
                    v = iou(t.box, box)
                    if v > 0.25:
                        pairs.append((v, tid, i))
        pairs.sort(reverse=True)
        used_tracks = set()
        for v, tid, i in pairs:
            if tid in used_tracks or i not in unmatched:
                continue
            used_tracks.add(tid)
            unmatched.discard(i)
            self._apply(self.tracks[tid], detections[i], now)
        for i in unmatched:
            label, score, box = detections[i]
            t = Track(label=label, box=box, score=score, first_seen=now, last_seen=now, last_moved=now,
                      anchor=box, anchor_since=now)
            t.scores.append(score)
            t.hits = 1
            self.tracks[t.id] = t

        newly_confirmed, removed = [], []
        for tid, t in list(self.tracks.items()):
            lost_after = self.label_lost.get(t.label) or (self.cfg["stationary_lost_after"] if t.stationary else self.cfg["lost_after"])
            if now - t.last_seen > lost_after:
                removed.append(self.tracks.pop(tid))
                continue
            if not t.confirmed and t.hits >= self.cfg["min_hits"] and t.median_score >= self.threshold(t.label):
                t.confirmed = True
                newly_confirmed.append(t)
            self._update_zones(t, zones, now)
        return newly_confirmed, removed

    def _apply(self, t: Track, det, now: float) -> None:
        _, score, box = det
        t.box, t.score, t.last_seen = box, score, now
        t.scores.append(score)
        t.hits += 1
        if t.anchor is None or iou(t.anchor, box) < 0.6:
            t.anchor, t.anchor_since, t.last_moved = box, now, now
            if t.stationary:
                t.stationary = False
        elif not t.stationary and now - t.anchor_since > self.cfg["stationary_after"]:
            t.stationary = True

    def _update_zones(self, t: Track, zones: dict[str, ZoneConfig], now: float) -> None:
        x, y = t.anchor_point
        current = set()
        for name, z in zones.items():
            if z.objects and t.label not in z.objects:
                continue
            if len(z.points) >= 3 and point_in_poly(x, y, z.points):
                current.add(name)
                if name not in t.zone_enter:
                    t.zone_enter[name] = now
                if name not in t.zones_ever:
                    t.zones_ever.append(name)
                if z.loiter_seconds and now - t.zone_enter[name] >= z.loiter_seconds:
                    t.loitering.add(name)
        for name in list(t.zone_enter):
            if name not in current:
                t.zone_enter.pop(name, None)
                t.loitering.discard(name)
        t.zones = current
