"""Reolink plugin, Home Assistant backend.

Instead of talking to the Reolink NVR / cameras itself, Sentinel can drive them through Home Assistant's Reolink
integration: floodlights, sirens, infrared, status LEDs and PTZ presets become calls to HA's REST API. Only one
program then talks to the NVR's web service (Reolink NVRs struggle with several), and logins live in one place.

Each camera is matched to its Home Assistant *device* (the Reolink integration makes one per camera, named like the
camera; a chime hangs off its doorbell). Everything that device offers becomes that camera's controls, so a doorbell
gets its doorbell light, quick replies and chime while a PTZ camera gets its PTZ, guard and tracking controls.
Entity ids don't have to follow the camera's name (HA keeps ids like camera1_* or e1_zoom_* after renames).
If HA can't group by device, matching falls back to entity names. A camera can be pinned to a device in settings.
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

    _TPL = ("{% set ns = namespace(o=[]) %}{% for e in integration_entities('reolink') %}{% set d = device_id(e) %}"
            "{% set ns.o = ns.o + [{'e': e, 'd': d, 'n': (device_attr(d, 'name_by_user') or device_attr(d, 'name')) if d else none,"
            " 'm': device_attr(d, 'model') if d else none, 'v': device_attr(d, 'via_device_id') if d else none}] %}"
            "{% endfor %}{{ ns.o | tojson }}")

    def reolink_devices(self, max_age: float = 120) -> dict | None:
        """{device_id: {name, model, via, entities: [entity_id]}} for HA's Reolink integration, or None if HA
        can't tell (template API refused). Asked rarely: the device list hardly ever changes."""
        with self.lock:
            cached = getattr(self, "_devs", None)
            if cached is not None and time.time() - self._devs_at < max_age:
                return cached
        try:
            r = self.http.post("/api/template", json={"template": self._TPL})
            r.raise_for_status()
            rows = __import__("json").loads(r.text)
        except Exception as e:  # noqa: BLE001
            log.info("Home Assistant device lookup failed (%s); matching entities by name", e)
            rows = None
        devs = None
        if rows is not None:
            devs = {}
            for x in rows:
                if not x.get("d"):
                    continue
                d = devs.setdefault(x["d"], {"id": x["d"], "name": x.get("n") or "", "model": x.get("m") or "", "via": x.get("v"), "entities": []})
                d["entities"].append(x["e"])
        with self.lock:
            self._devs, self._devs_at = devs, time.time()
        return devs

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


# ---------------------------------------------------------------------------------------------- devices
def find_device(devs: dict, cam_id: str, cam_name: str, pinned: str | None = None) -> dict | None:
    """The HA device for a camera: pinned (device id or name) first, else the device named like the camera."""
    if not devs:
        return None
    if pinned:
        for d in devs.values():
            if pinned in (d["id"], d["name"]) or slug(pinned) == slug(d["name"]):
                return d
    names = {n for n in (slug(cam_name), slug(cam_id)) if n}
    hits = [d for d in devs.values() if slug(d["name"]) in names]
    return max(hits, key=lambda d: len(d["entities"])) if hits else None


def device_entities(devs: dict, dev: dict) -> list[tuple[str, dict | None]]:
    """(entity_id, sub-device or None) for a camera device and the devices hanging off it (a doorbell's chime)."""
    out = [(e, None) for e in dev["entities"]]
    for d in devs.values():
        if d.get("via") == dev["id"] and d["id"] != dev["id"]:
            out += [(e, d) for e in d["entities"]]
    return out


# role -> (domain, regex on the object id); used to find the entities behind Sentinel's own buttons
ROLE_RX = {
    "floodlight": ("light", r"floodlight(_\d+)?$"),
    "siren": ("siren", r".*"),
    "ir": ("switch", r"infra_?red"),
    "status_led": ("light", r"status_led(_\d+)?$"),
    "preset": ("select", r"ptz_preset(_\d+)?$"),
}


def roles_from(eids: list[str], states_by_id: dict) -> dict[str, str]:
    found: dict[str, tuple] = {}
    for eid in eids:
        dom, obj = eid.split(".", 1)
        for role, (d, rx) in ROLE_RX.items():
            if dom == d and re.search(rx, obj):
                score = (_avail(states_by_id.get(eid)), not re.search(r"_\d+$", obj))
                if role not in found or score > found[role][0]:
                    found[role] = (score, eid)
    return {r: v[1] for r, v in found.items()}


# What a capability is grouped under in the camera's control panel. First match wins.
GROUPS = [
    ("PTZ", r"ptz|guard|zoom|auto_track|focus|calibrat|preset|patrol"),
    ("Doorbell", r"quick_reply|doorbell|visitor"),
    ("Lights", r"floodlight|status_led|_led|infra_?red|spotlight"),
    ("Sound", r"siren|volume|ringtone|button_sound|record_audio|speak|chime"),
    ("Detection", r"sensitivity|motion|person|vehicle|pet|animal|package|face|crossline|intrusion|loitering|ai_"),
    ("Image", r"day_night|hdr|fluent|clear|privacy|exposure|brightness|contrast|saturation|sharpness|hue|rotat|mirror|flip|image"),
    ("Recording & alerts", r"record|email|ftp|push|notif|alarm"),
    ("Device", r"firmware|reboot|restart|wifi|signal|battery|storage|sd_card|hdd|ptz_|cpu|temperature"),
]
GROUP_ORDER = ["Lights", "Sound", "Doorbell", "Chime", "PTZ", "Image", "Detection", "Recording & alerts", "Device", "Other", "Status"]
CONTROL_DOMAINS = {"switch", "light", "select", "number", "button", "siren"}
READ_DOMAINS = {"binary_sensor", "sensor"}


def _group(dom: str, obj: str, sub: dict | None) -> str:
    if sub is not None:
        return "Chime" if "chime" in (sub.get("model") or sub.get("name") or "").lower() else sub.get("name") or "Other"
    if dom in READ_DOMAINS:
        return "Status"
    for g, rx in GROUPS:
        if re.search(rx, obj):
            return g
    return "Other"


def _short_name(s: dict, dev: dict, sub: dict | None) -> str:
    n = (s.get("attributes") or {}).get("friendly_name") or s["entity_id"].split(".", 1)[1].replace("_", " ")
    for pre in filter(None, [(sub or {}).get("name"), dev.get("name")]):
        if n.lower().startswith(pre.lower() + " "):
            n = n[len(pre) + 1:]
            break
    return n[:1].upper() + n[1:]


def _nice(n: str) -> str:
    for a, b in RENAME:
        n = re.sub(a, b, n, flags=re.I)
    return n[:1].upper() + n[1:]


# HA's entity names, made friendlier
RENAME = [(r"^infra ?red lights in night mode$", "Infrared at night"), (r"^ptz (?=\w)", ""), (r"^status led$", "Status light"),
          (r"^doorbell led$", "Button light"), (r"^led$", "Light"), (r"^day night mode$", "Day / night"),
          (r"^day night state$", "Day or night now"), (r"^floodlight turn on brightness$", "Floodlight brightness"),
          (r"^auto quick reply", "Auto reply"), (r"^play quick reply message$", "Play a quick reply"),
          (r"^doorbell button sound$", "Sound when pressed"), (r" on event$", " on detection"), (r"^fluent$", "Fluent stream"),
          (r"^floodlight turn on brightness$", "Floodlight brightness"), (r"^speak volume$", "Talk volume"),
          (r"^guard set current position$", "Set guard position"), (r"^gaurd", "Guard"), (r"sensititvity", "sensitivity"),
          (r"^auto quick reply message$", "Auto reply message"), (r"^play quick reply message$", "Play a quick reply")]


def capability(s: dict, dev: dict, sub: dict | None) -> dict | None:
    eid = s["entity_id"]
    dom, obj = eid.split(".", 1)
    if dom not in CONTROL_DOMAINS | READ_DOMAINS:
        return None
    a = s.get("attributes") or {}
    name = _short_name(s, dev, sub)
    # group on the name without the camera's own name, so "Porch PTZ Floodlight" is a light, not PTZ
    c = {"id": eid, "domain": dom, "name": _nice(name), "group": _group(dom, slug(name), sub),
         "state": s.get("state"), "available": _avail(s), "sub": (sub or {}).get("name")}
    if dom == "select":
        c["options"] = a.get("options") or []
    elif dom == "number":
        c.update(min=a.get("min", 0), max=a.get("max", 100), step=a.get("step", 1), unit=a.get("unit_of_measurement"))
    elif dom == "light":
        modes = a.get("supported_color_modes") or []
        if any(m != "onoff" for m in modes) or a.get("brightness") is not None:
            b = a.get("brightness")
            c["brightness"] = round(b * 100 / 255) if b is not None else None
    elif dom == "sensor":
        c["unit"] = a.get("unit_of_measurement")
    elif dom == "binary_sensor":
        c["device_class"] = a.get("device_class")
    return c


def camera_model(app, cam) -> dict:
    """Everything HA knows for one camera: its device, Sentinel's roles and every capability."""
    ha = client(app)
    states = ha.states(max_age=3)
    by_id = {s["entity_id"]: s for s in states}
    pin = (settings(app).get("map") or {}).get(cam.id) or {}
    devs = ha.reolink_devices()
    dev = find_device(devs, cam.id, cam.name, pin.get("device")) if devs else None
    if dev:
        ents = device_entities(devs, dev)
        main = [e for e, sub in ents if sub is None]
        roles = roles_from(main, by_id)
        caps = [c for e, sub in ents if e in by_id for c in [capability(by_id[e], dev, sub)] if c]
    else:  # no device grouping: entities named after the camera
        roles = match(cam.id, cam.name, states, {})
        names = [n for n in dict.fromkeys([slug(cam.name), slug(cam.id)]) if n]
        dev = {"id": None, "name": cam.name, "model": ""}
        caps = [c for s in states for c in [capability(s, dev, None)] if c
                and any(re.fullmatch(rf"{re.escape(n)}(_.+)?", s["entity_id"].split(".", 1)[1]) for n in names)]
    for r, e in pin.items():  # roles pinned by hand (older settings)
        if r in ROLES:
            if e:
                roles[r] = e
            else:
                roles.pop(r, None)
    caps.sort(key=lambda c: (GROUP_ORDER.index(c["group"]) if c["group"] in GROUP_ORDER else len(GROUP_ORDER) - 2, c["name"].lower()))
    return {"device": {k: dev.get(k) for k in ("id", "name", "model")} if dev.get("id") else None,
            "roles": roles, "capabilities": caps}


def control(app, cam, entity_id: str, value=None) -> None:
    """Change one of this camera's capabilities. Only entities that belong to the camera are accepted."""
    ha = client(app)
    caps = {c["id"]: c for c in camera_model(app, cam)["capabilities"]}
    c = caps.get(entity_id)
    if not c:
        raise RuntimeError(f"{entity_id} isn't one of {cam.name}'s controls")
    if not c["available"]:
        raise RuntimeError(f"Home Assistant reports {c['name'].lower()} as unavailable: it can't reach the camera or NVR right now.")
    dom = c["domain"]
    data = {"entity_id": entity_id}
    if dom == "button":
        ha.call("button", "press", data)
    elif dom == "select":
        if str(value) not in c["options"]:
            raise RuntimeError(f"“{value}” isn't an option for {c['name'].lower()}")
        ha.call("select", "select_option", {**data, "option": str(value)})
    elif dom == "number":
        v = max(float(c["min"]), min(float(c["max"]), float(value)))
        ha.call("number", "set_value", {**data, "value": v})
    elif dom == "siren" and isinstance(value, dict):
        ha.call("siren", "turn_on", {**data, **({"duration": int(value["duration"])} if value.get("duration") else {})})
    elif dom in ("switch", "siren"):
        ha.call(dom, "turn_on" if value in (True, "on", 1, "1", "true") else "turn_off", data)
    elif dom == "light":
        v = value if isinstance(value, dict) else {"on": value in (True, "on", 1, "1", "true")}
        if v.get("on") is False:
            ha.call("light", "turn_off", data)
        else:
            if v.get("brightness") is not None:
                data["brightness_pct"] = max(1, min(100, int(v["brightness"])))
            ha.call("light", "turn_on", data)
    else:
        raise RuntimeError(f"{c['name']} can only be read, not changed")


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
    if not client(app):
        return {}
    return camera_model(app, cam)["roles"]


def _avail(s: dict | None) -> bool:
    # "unknown" is normal for buttons and for selects without a current choice; only "unavailable" means HA lost it
    return bool(s) and s.get("state") != "unavailable"


def state(app, cam) -> dict:
    """The camera's controls in the same shape as reolink.ReolinkCamera.state(), read from Home Assistant."""
    ha = client(app)
    model = camera_model(app, cam)
    ents = model["roles"]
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
    if model["capabilities"] and all(not c["available"] for c in model["capabilities"] if c["domain"] in CONTROL_DOMAINS):
        note = "Home Assistant reports this camera's controls as unavailable right now: it can't reach the camera or NVR either."
    return {"features": f, "channel": None, "host": "Home Assistant", "updated": time.time(), "via": "home_assistant",
            "note": note, "entities": ents, "device": model["device"], "capabilities": model["capabilities"]}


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
    found: dict[str, tuple] = {}
    for c in camera_model(app, cam)["capabilities"]:
        if c["domain"] != "button" or c["sub"]:
            continue
        m = re.search(rf"_ptz_({'|'.join(PTZ_DIRS)})(_\d+)?$", c["id"])
        if m:
            score = (c["available"], not m.group(2))
            if m.group(1) not in found or score > found[m.group(1)][0]:
                found[m.group(1)] = (score, c["id"])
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
