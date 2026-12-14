#!/usr/bin/env python3
"""Build server/reolink_caps.py: the table of every Reolink camera capability, taken from Home Assistant's Reolink
integration (Apache-2.0), which describes each control as reolink_aio calls:

    supported(api, ch)  -> does this camera/channel have it (api.supported(ch, "floodLight"), ...)
    value(api, ch)      -> its current value
    method(api, ch, v)  -> change it

Sentinel uses these calls straight against the camera / NVR through reolink_aio. Home Assistant isn't involved at
run time; only this table is borrowed so Sentinel offers the same per-camera controls.

    git clone --depth 1 --filter=blob:none --sparse https://github.com/home-assistant/core.git /tmp/ha
    git -C /tmp/ha sparse-checkout set homeassistant/components/reolink
    python3 tools/gen_reolink_caps.py /tmp/ha/homeassistant/components/reolink > server/reolink_caps.py
"""
from __future__ import annotations

import ast
import json
import re
import subprocess
import sys
from pathlib import Path

PLATFORMS = ["light", "siren", "switch", "select", "number", "button", "sensor"]
# fields kept as code (callables or expressions over reolink_aio enums)
CODE = {"supported", "value", "method", "get_options", "is_on_fn", "turn_on_off_fn", "get_brightness_fn",
        "get_min_value", "get_max_value", "enabled_default"}
KEEP = CODE | {"key", "translation_key", "entity_category", "native_unit_of_measurement", "native_min_value",
               "native_max_value", "native_step", "device_class", "entity_registry_enabled_default", "ptz_cmd",
               "always_available", "name"}
UNITS = {"PERCENTAGE": "%", "UnitOfTime.SECONDS": "s", "UnitOfTime.MINUTES": "min", "UnitOfTime.HOURS": "h",
         "UnitOfTime.MILLISECONDS": "ms", "UnitOfDataRate.KILOBITS_PER_SECOND": "kbit/s", "UnitOfFrequency.HERTZ": "Hz",
         "UnitOfTemperature.CELSIUS": "°C", "UnitOfInformation.GIGABYTES": "GB", "UnitOfLength.METERS": "m",
         "UnitOfTemperature.KELVIN": "K", "DEGREE": "°", "SIGNAL_STRENGTH_DECIBELS_MILLIWATT": "dBm"}
HA_NAMES = re.compile(r"\b(EntityCategory|SensorDeviceClass|BinarySensorDeviceClass|NumberMode|SensorStateClass|"
                      r"SwitchDeviceClass|ButtonDeviceClass|NumberDeviceClass|SelectDeviceClass|\w+DeviceClass|UnitOf\w+|PERCENTAGE|DEGREE|SIGNAL_STRENGTH_\w+)\b")


def kind_of(cls: str) -> str | None:
    if any(x in cls for x in ("SmartAI", "Index", "Hdd")):
        return None  # need extra arguments Sentinel doesn't model (AI zones, HDD index)
    if "Chime" in cls:
        return "chime"
    if "Host" in cls:
        return "host"
    return "channel"


def ha_value(src: str):
    """An HA constant as a plain value ("EntityCategory.CONFIG" -> "config", units -> symbols)."""
    if src in UNITS:
        return UNITS[src]
    if "." in src:
        return src.rsplit(".", 1)[1].lower()
    return src.lower()


def main(comp: Path):
    strings = json.loads((comp / "strings.json").read_text())["entity"]
    common = {"[%key:common::state::auto%]": "Auto", "[%key:common::state::off%]": "Off", "[%key:common::state::on%]": "On",
              "[%key:common::state::home%]": "Home", "[%key:common::state::not_home%]": "Away"}

    def resolve(v, depth=0):
        """Follow "[%key:component::reolink::entity::select::X::state::Y%]" references to the real text."""
        if not isinstance(v, str) or not v.startswith("[%key:") or depth > 5:
            return v
        if v in common:
            return common[v]
        m = re.match(r"\[%key:component::reolink::entity::(\w+)::(\w+)::state::(\w+)%\]", v)
        if m:
            return resolve(((strings.get(m.group(1)) or {}).get(m.group(2)) or {}).get("state", {}).get(m.group(3)), depth + 1) or m.group(3).capitalize()
        return v.rsplit("::", 1)[-1].rstrip("%]").replace("_", " ").capitalize()
    imports: dict[str, set] = {}
    helpers: list[str] = []
    rows: list[str] = []
    for plat in PLATFORMS:
        src = (comp / f"{plat}.py").read_text()
        src = re.sub(r"except (\w+(?:, \w+)+):", r"except (\1):", src)  # Python 3.14 syntax HA uses
        tree = ast.parse(src)
        for node in tree.body:
            if isinstance(node, ast.ImportFrom) and node.module and node.module.startswith("reolink_aio"):
                imports.setdefault(node.module, set()).update(a.name for a in node.names)
            elif isinstance(node, ast.FunctionDef) and not node.name.startswith("async_") and node.name.startswith("_"):
                helpers.append(ast.get_source_segment(src, node))
        for node in ast.walk(tree):
            if not (isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id.endswith("EntityDescription")):
                continue
            kind = kind_of(node.func.id)
            if not kind:
                continue
            fields = {}
            for kw in node.keywords:
                if kw.arg not in KEEP:
                    continue
                code = ast.get_source_segment(src, kw.value)
                if kw.arg in CODE:
                    if HA_NAMES.search(code):
                        continue
                    fields[kw.arg] = code
                elif HA_NAMES.search(code):
                    fields[kw.arg] = repr(ha_value(code))
                else:
                    fields[kw.arg] = code
            key = ast.literal_eval(fields.get("key", "''"))
            tk = ast.literal_eval(fields.get("translation_key", "None") or "None") or key
            tr = (strings.get(plat) or {}).get(tk) or {}
            name = tr.get("name") or tk.replace("_", " ").capitalize()
            m = re.match(r"\[%key:component::(\w+)::title%\]", name)
            if m:  # "[%key:component::siren::title%]" -> "Siren"
                name = m.group(1).replace("_", " ").capitalize()
            elif name.startswith("[%key:"):
                name = tk.replace("_", " ").capitalize()
            states = {k: resolve(v) for k, v in (tr.get("state") or {}).items()}
            body = [f"'platform': {plat!r}", f"'kind': {kind!r}", f"'label': {name!r}"]
            if states:
                body.append(f"'states': {states!r}")
            body += [f"{k!r}: {v}" for k, v in fields.items()]
            rows.append("    {" + ", ".join(body) + "},")
    rev = subprocess.run(["git", "-C", str(comp), "log", "-1", "--format=%h %cs"], capture_output=True, text=True).stdout.strip()
    out = ['"""Every Reolink camera capability as reolink_aio calls. GENERATED by tools/gen_reolink_caps.py from Home',
           f'Assistant\'s Reolink integration (Apache-2.0, core {rev}). Do not edit by hand."""',
           "# ruff: noqa", "from __future__ import annotations", ""]
    for mod, names in sorted(imports.items()):
        out.append(f"from {mod} import {', '.join(sorted(names))}")
    out += ["", "", *[h + "\n\n" for h in dict.fromkeys(helpers)], "CAPS = [", *rows, "]", ""]
    sys.stdout.write("\n".join(out))


if __name__ == "__main__":
    main(Path(sys.argv[1]))
