"""Reolink plugin, Home Assistant backend.

Instead of talking to the Reolink NVR / cameras itself, Sentinel can drive them through Home Assistant's Reolink
integration: floodlights, sirens, infrared, status LEDs and PTZ presets become calls to HA's REST API. Only one
program then talks to the NVR's web service (Reolink NVRs struggle with several), and logins live in one place.

Each camera is matched to its HA entities by name (camera "Backyard" -> light.backyard_floodlight,
siren.backyard, select.backyard_ptz_preset, ...). Any role can be pinned to a specific entity in the plugin
settings.
"""
from __future__ import annotations

import logging
import re
import threading
import time

import httpx

log = logging.getLogger("sentinel.hass")

# role -> (domain, object_id suffix after the camera's name)
ROLES = {
    "floodlight": ("light", "_floodlight"),
    "siren": ("siren", ""),
    "ir": ("switch", "_infra_red_lights_in_night_mode"),
    "status_led": ("light", "_status_led"),
    "preset": ("select", "_ptz_preset"),
}
ROLE_LABELS = {"floodlight": "Floodlight", "siren": "Siren", "ir": "Infrared at night", "status_led": "Status light",
               "preset": "PTZ presets"}


def slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", (s or "").lower()).strip("_")


class HA:
    def __init__(self, url: str, token: str):
        self.url = url.rstrip("/")
        self.http = httpx.Client(base_url=self.url, timeout=8, verify=False,
                                 headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"})
        self._states: list[dict] = []
        self._at = 0.0
        self.lock = threading.Lock()

    def check(self) -> dict:
        r = self.http.get("/api/config")
        if r.status_code == 401:
            raise RuntimeError("Home Assistant refused the token (401). Create a long-lived access token on your HA profile page.")
        r.raise_for_status()
        c = r.json()
        return {"version": c.get("version"), "name": c.get("location_name")}

    def states(self, max_age: float = 3) -> list[dict]:
        with self.lock:
            if time.time() - self._at > max_age:
                r = self.http.get("/api/states")
                if r.status_code == 401:
                    raise RuntimeError("Home Assistant refused the token (401)")
                r.raise_for_status()
                self._states, self._at = r.json(), time.time()
            return self._states

    def state(self, entity_id: str) -> dict | None:
        return next((s for s in self.states() if s.get("entity_id") == entity_id), None)

    def call(self, domain: str, service: str, data: dict):
        r = self.http.post(f"/api/services/{domain}/{service}", json=data)
        if r.status_code >= 400:
            raise RuntimeError(f"Home Assistant {domain}.{service} failed: HTTP {r.status_code} {r.text[:160]}")
        with self.lock:
            self._at = 0  # re-read states next time so the change shows


# ---------------------------------------------------------------------------------------------- matching
def candidates(states: list[dict], role: str) -> list[dict]:
    domain, suffix = ROLES[role]
    out = []
    for s in states:
        eid = s.get("entity_id", "")
        if not eid.startswith(domain + "."):
            continue
        if suffix and not re.search(re.escape(suffix) + r"(_\d+)?$", eid):
            continue
        out.append(s)
    return out


def match(cam_id: str, cam_name: str, states: list[dict], pinned: dict | None = None) -> dict[str, str]:
    """role -> entity_id for one camera. Pinned entries win; '' pins a role to 'none'."""
    pinned = pinned or {}
    names = [n for n in dict.fromkeys([slug(cam_name), slug(cam_id)]) if n]
    found: dict[str, str] = {}
    for role, (domain, suffix) in ROLES.items():
        if role in pinned:
            if pinned[role]:
                found[role] = pinned[role]
            continue
        best = None
        for s in candidates(states, role):
            obj = s["entity_id"].split(".", 1)[1]
            for n in names:
                if re.fullmatch(rf"{re.escape(n)}{re.escape(suffix)}(_\d+)?", obj):
                    score = (s.get("state") not in ("unavailable", "unknown"), not re.search(r"_\d+$", obj))
                    if best is None or score > best[0]:
                        best = (score, s["entity_id"])
        if best:
            found[role] = best[1]
    return found


# ---------------------------------------------------------------------------------------------- plugin
_client: tuple[tuple, HA] | None = None


def settings(app) -> dict:
    return dict((app.cfg.effective_section("plugins") or {}).get("reolink") or {})


def client(app) -> HA | None:
    """The HA client when the Reolink plugin is set to go through Home Assistant, else None."""
    global _client
    p = settings(app)
    if p.get("enabled") is False or p.get("backend") != "home_assistant" or not p.get("ha_url") or not p.get("ha_token"):
        return None
    from .config import _expand_env  # the token can live in sentinel.env as {HA_TOKEN}
    key = (_expand_env(p["ha_url"]), _expand_env(p["ha_token"]))
    if not _client or _client[0] != key:
        _client = (key, HA(*key))
    return _client[1]


def reset():
    global _client
    _client = None
    _probe.update(at=0, ok=None)


_probe: dict = {"at": 0.0, "ok": None, "version": None, "busy": False}


def api_status(app) -> dict | None:
    """Whether the Home Assistant API (used by the Reolink plugin) answers. Checked in the background at most once a
    minute, so callers never wait on the network. None when the plugin isn't set to go through Home Assistant."""
    ha = client(app)
    if not ha:
        return None
    if time.time() - _probe["at"] > 60 and not _probe["busy"]:
        _probe["busy"] = True

        def run():
            try:
                info = ha.check()
                _probe.update(ok=True, version=info.get("version"))
            except Exception:  # noqa: BLE001
                _probe.update(ok=False)
            finally:
                _probe.update(at=time.time(), busy=False)
        threading.Thread(target=run, name="ha-probe", daemon=True).start()
    return {"ok": _probe["ok"], "version": _probe["version"]}


def entities_for(app, cam) -> dict[str, str]:
    ha = client(app)
    if not ha:
        return {}
    pinned = (settings(app).get("map") or {}).get(cam.id) or {}
    return match(cam.id, cam.name, ha.states(max_age=30), pinned)


def _avail(s: dict | None) -> bool:
    return bool(s) and s.get("state") not in ("unavailable", "unknown")


def state(app, cam) -> dict:
    """The camera's controls in the same shape as reolink.ReolinkCamera.state(), read from Home Assistant."""
    ha = client(app)
    ents = entities_for(app, cam)
    f: dict = {}
    down = []
    for role, eid in ents.items():
        s = ha.state(eid)
        if not s:
            continue
        if not _avail(s):
            down.append(ROLE_LABELS[role])
        a = s.get("attributes") or {}
        if role == "floodlight":
            b = a.get("brightness")
            f["floodlight"] = {"on": s["state"] == "on", "brightness": round(b * 100 / 255) if b is not None else None}
        elif role == "siren":
            f["siren"] = {}
        elif role == "ir":
            f["ir"] = {"value": "Auto" if s["state"] == "on" else "Off", "options": ["Auto", "Off"]}
        elif role == "status_led":
            f["status_led"] = {"value": "On" if s["state"] == "on" else "Off", "options": ["On", "Off"]}
        elif role == "preset":
            f["ptz"] = {"presets": [{"id": i, "name": o} for i, o in enumerate(a.get("options") or [])]}
    note = None
    if down:
        note = (f"Home Assistant reports {', '.join(down).lower()} as unavailable right now: it can't reach the "
                "camera or NVR either.")
    return {"features": f, "channel": None, "host": "Home Assistant", "updated": time.time(), "via": "home_assistant",
            "note": note, "entities": ents}


def _need(app, cam, role: str) -> tuple[HA, str]:
    ha = client(app)
    eid = entities_for(app, cam).get(role)
    if not eid:
        raise RuntimeError(f"No Home Assistant entity for this camera's {ROLE_LABELS[role].lower()}. "
                           "Pick one in Settings → Plugins → Reolink.")
    s = ha.state(eid)
    if not _avail(s):
        raise RuntimeError(f"Home Assistant reports {eid} as unavailable: it can't reach the camera or NVR right now.")
    return ha, eid


def set_feature(app, cam, feature: str, value) -> None:
    if feature == "floodlight":
        ha, eid = _need(app, cam, "floodlight")
        v = value if isinstance(value, dict) else {"on": bool(value)}
        if v.get("on") is False:
            ha.call("light", "turn_off", {"entity_id": eid})
        else:
            data = {"entity_id": eid}
            if v.get("brightness") is not None:
                data["brightness_pct"] = max(1, min(100, int(v["brightness"])))
            ha.call("light", "turn_on", data)
    elif feature == "siren":
        ha, eid = _need(app, cam, "siren")
        v = value if isinstance(value, dict) else {"action": "play"}
        if v.get("action") == "off":
            ha.call("siren", "turn_off", {"entity_id": eid})
        else:
            data = {"entity_id": eid}
            if v.get("action") != "on":
                data["duration"] = max(1, min(30, int(v.get("seconds") or v.get("times") or 3)))
            ha.call("siren", "turn_on", data)
    elif feature == "ir":
        ha, eid = _need(app, cam, "ir")
        ha.call("switch", "turn_off" if str(value).lower() == "off" else "turn_on", {"entity_id": eid})
    elif feature == "status_led":
        ha, eid = _need(app, cam, "status_led")
        ha.call("light", "turn_off" if str(value).lower() == "off" else "turn_on", {"entity_id": eid})
    else:
        raise RuntimeError(f"{feature.replace('_', ' ').capitalize()} isn't available through Home Assistant yet. "
                           "Switch the Reolink plugin to direct control to use it.")


PTZ_DIRS = ("left", "right", "up", "down", "zoom_in", "zoom_out", "stop")


def ptz_buttons(app, cam) -> dict[str, str]:
    """direction -> button entity (HA's Reolink integration has button.<camera>_ptz_left/right/up/down/stop/zoom_*)."""
    ha = client(app)
    if not ha:
        return {}
    names = [n for n in dict.fromkeys([slug(cam.name), slug(cam.id)]) if n]
    found: dict[str, tuple] = {}
    for s in ha.states(max_age=30):
        eid = s.get("entity_id", "")
        if not eid.startswith("button."):
            continue
        obj = eid.split(".", 1)[1]
        for n in names:
            m = re.fullmatch(rf"{re.escape(n)}_ptz_({'|'.join(PTZ_DIRS)})(_\d+)?", obj)
            if m:
                score = (s.get("state") != "unavailable", not m.group(2))
                if m.group(1) not in found or score > found[m.group(1)][0]:
                    found[m.group(1)] = (score, eid)
    return {k: v[1] for k, v in found.items()}


def ptz_move(app, cam, pan: float, tilt: float, zoom: float) -> None:
    b = ptz_buttons(app, cam)
    if not b:
        raise RuntimeError("Home Assistant has no PTZ buttons for this camera")
    if abs(zoom) > max(abs(pan), abs(tilt)):
        d = "zoom_in" if zoom > 0 else "zoom_out"
    elif abs(pan) >= abs(tilt):
        d = "right" if pan > 0 else "left"
    else:
        d = "up" if tilt > 0 else "down"
    if d not in b:
        raise RuntimeError(f"Home Assistant has no PTZ {d.replace('_', ' ')} button for this camera")
    client(app).call("button", "press", {"entity_id": b[d]})


def ptz_stop(app, cam) -> None:
    b = ptz_buttons(app, cam)
    if "stop" in b:
        client(app).call("button", "press", {"entity_id": b["stop"]})


def presets(app, cam) -> list[dict]:
    ha, eid = _need(app, cam, "preset")
    opts = (ha.state(eid).get("attributes") or {}).get("options") or []
    return [{"id": str(i), "name": o} for i, o in enumerate(opts)]


def goto_preset(app, cam, preset) -> None:
    ha, eid = _need(app, cam, "preset")
    opts = (ha.state(eid).get("attributes") or {}).get("options") or []
    name = str(preset)
    if name.isdigit() and int(name) < len(opts) and name not in opts:
        name = opts[int(name)]
    if name not in opts:
        raise RuntimeError(f"Home Assistant has no preset “{preset}” for this camera")
    ha.call("select", "select_option", {"entity_id": eid, "option": name})
