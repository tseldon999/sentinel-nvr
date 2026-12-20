"""Checks GitHub for a newer Sentinel and installs it from the web UI.

The install runs as its own transient systemd unit (systemd-run), so it survives the
service restart that install.sh does at the end. Progress goes to update.json in the
storage folder, which the new process reads back after it starts.
"""
from __future__ import annotations

import json
import logging
import os
import re
import shutil
import subprocess
import threading
import time

import httpx

log = logging.getLogger("sentinel.update")

REPO = os.environ.get("SENTINEL_UPDATE_REPO", "tseldon999/sentinel-nvr")
BRANCH = os.environ.get("SENTINEL_UPDATE_BRANCH", "main")
APP_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CHECK_EVERY = 6 * 3600
UNIT = "sentinel-update"
LOG_FILE = "/var/log/sentinel-update.log"

_lock = threading.Lock()
_cache: dict = {}


def _ver(v: str) -> tuple:
    return tuple(int(x) for x in re.findall(r"\d+", v or "")[:3]) or (0,)


def local_version() -> str:
    try:
        return open(os.path.join(APP_DIR, "VERSION")).read().strip()
    except OSError:
        return "dev"


def can_install() -> tuple[bool, str]:
    """Whether this install can update itself, and if not, why."""
    if os.path.realpath(APP_DIR) != "/opt/sentinel":
        return False, "Sentinel isn't running from /opt/sentinel, so it wasn't installed with install.sh."
    if not os.path.isdir("/run/systemd/system") or not shutil.which("systemd-run"):
        return False, "systemd isn't available here."
    if os.geteuid() != 0:
        return False, "The Sentinel service doesn't run as root, so it can't install packages or restart itself."
    return True, ""


def check(force: bool = False) -> dict:
    """Ask GitHub for the newest version on the update branch. Cached between scheduled checks."""
    with _lock:
        if _cache and not force and time.time() - _cache.get("checked", 0) < CHECK_EVERY:
            return dict(_cache)
    cur = local_version()
    out = {"current": cur, "repo": REPO, "branch": BRANCH, "checked": time.time()}
    try:
        h = {"Accept": "application/vnd.github+json", "User-Agent": f"sentinel-nvr/{cur}"}
        with httpx.Client(timeout=15, headers=h, follow_redirects=True) as c:
            r = c.get(f"https://api.github.com/repos/{REPO}/contents/sentinel/VERSION", params={"ref": BRANCH},
                      headers={"Accept": "application/vnd.github.raw"})
            r.raise_for_status()
            latest = r.text.strip()
            notes, date = "", None
            try:
                cm = c.get(f"https://api.github.com/repos/{REPO}/commits/{BRANCH}").json()
                notes = (cm.get("commit") or {}).get("message", "")
                notes = "\n".join(l for l in notes.splitlines() if not l.startswith(("Co-Authored-By:", "Claude-Session:"))).strip()
                date = ((cm.get("commit") or {}).get("committer") or {}).get("date")
            except Exception:  # noqa: BLE001
                pass
        out.update(latest=latest, available=_ver(latest) > _ver(cur), notes=notes[:4000], date=date, error=None)
    except Exception as e:  # noqa: BLE001
        log.info("Update check failed: %s", e)
        out.update(latest=_cache.get("latest"), available=bool(_cache.get("available")), error=f"Couldn't reach GitHub: {e}")
    with _lock:
        _cache.clear()
        _cache.update(out)
    return dict(out)


def status_path(storage: str) -> str:
    return os.path.join(storage, "update.json")


def read_status(storage: str) -> dict:
    try:
        with open(status_path(storage)) as f:
            st = json.load(f)
    except (OSError, ValueError):
        return {"state": "idle"}
    # A run that says "running" but whose unit is gone was killed part-way.
    if st.get("state") == "running" and time.time() - st.get("started", 0) > 120 and not _unit_active():
        st.update(state="failed", step="The update stopped unexpectedly. See " + LOG_FILE)
    return st


def _unit_active() -> bool:
    try:
        return subprocess.run(["systemctl", "is-active", "--quiet", UNIT], timeout=5).returncode == 0
    except Exception:  # noqa: BLE001
        return False


SCRIPT = r"""#!/usr/bin/env bash
set -uo pipefail
STATUS="$1"; URL="$2"; TARGET="$3"; FROM="$4"
exec >>"%(log)s" 2>&1
step() { python3 - "$STATUS" "$1" "$2" "$TARGET" "$FROM" <<'PY'
import json, sys, time
p, state, step, target, frm = sys.argv[1:]
try: d = json.load(open(p))
except Exception: d = {}
d.update(state=state, step=step, target=target, previous=frm)
d.setdefault("started", time.time())
if state != "running": d["finished"] = time.time()
json.dump(d, open(p, "w"))
PY
}
fail() { echo "!! $1"; step failed "$1"; rm -rf "$WORK"; exit 1; }
echo; echo "==> $(date '+%%F %%T') updating Sentinel $FROM -> $TARGET from $URL"
WORK=$(mktemp -d /var/tmp/sentinel-update.XXXXXX)
step running "Downloading $TARGET"
curl -fsSL -o "$WORK/src.tar.gz" "$URL" || fail "Download failed"
mkdir -p "$WORK/x" && tar xzf "$WORK/src.tar.gz" -C "$WORK/x" || fail "The download isn't a valid archive"
INST=$(find "$WORK/x" -maxdepth 4 -path '*/sentinel/install.sh' | head -n1)
[ -n "$INST" ] || fail "The download doesn't contain sentinel/install.sh"
step running "Backing up the configuration"
tar czf "/root/sentinel-config-$(date +%%Y%%m%%d-%%H%%M).tar.gz" -C /etc sentinel || echo "!! config backup failed (continuing)"
step running "Installing (packages, Python libraries), then restarting"
# install.sh restarts the service at its end; this unit is separate, so it keeps running.
( cd "$(dirname "$INST")" && chmod +x install.sh && ./install.sh ) || fail "install.sh failed (see %(log)s)"
step done "Updated to $TARGET"
rm -rf "$WORK"
echo "==> done"
"""


def start_install(storage: str) -> dict:
    ok, why = can_install()
    if not ok:
        raise RuntimeError(why)
    if read_status(storage).get("state") == "running" and _unit_active():
        raise RuntimeError("An update is already running.")
    info = check(force=True)
    if info.get("error"):
        raise RuntimeError(info["error"])
    target = info.get("latest") or "latest"
    url = f"https://codeload.github.com/{REPO}/tar.gz/refs/heads/{BRANCH}"
    script = os.path.join(storage, ".update.sh")
    with open(script, "w") as f:
        f.write(SCRIPT % {"log": LOG_FILE})
    os.chmod(script, 0o700)
    with open(status_path(storage), "w") as f:
        json.dump({"state": "running", "step": "Starting", "target": target, "previous": local_version(),
                   "started": time.time()}, f)
    subprocess.run(["systemctl", "reset-failed", UNIT], capture_output=True, timeout=10)
    r = subprocess.run(["systemd-run", f"--unit={UNIT}", "--collect", "--description=Sentinel update",
                        "/bin/bash", script, status_path(storage), url, target, local_version()],
                       capture_output=True, text=True, timeout=20)
    if r.returncode != 0:
        msg = (r.stderr or r.stdout).strip() or "systemd-run failed"
        with open(status_path(storage), "w") as f:
            json.dump({"state": "failed", "step": msg, "target": target, "finished": time.time()}, f)
        raise RuntimeError(msg)
    log.warning("Updating Sentinel %s -> %s (log: %s)", local_version(), target, LOG_FILE)
    return {"ok": True, "target": target}


_SECRET_LINE = re.compile(r"(Login:\s*\S+\s*/\s*)\S+|((?:PASSWORD|TOKEN|SECRET|KEY)[A-Z_]*=)\S+", re.I)


def redact(text: str) -> str:
    """Hide passwords in the update log. Before 2.21.3, install.sh ended by printing the admin login."""
    return _SECRET_LINE.sub(lambda m: (m.group(1) or m.group(2)) + "••••••", text)


def log_tail(lines: int = 60) -> str:
    try:
        with open(LOG_FILE, errors="replace") as f:
            return redact("".join(f.readlines()[-lines:]))
    except OSError:
        return ""


def watch(app) -> None:
    """Background check every few hours; one notification per new version."""
    def loop():
        time.sleep(90)
        while not getattr(app, "stopping", False):
            info = check(force=True)
            if info.get("available") and app.notices.kv("update_notified") != info["latest"]:
                app.notices.add("system", "Update available", f"Sentinel {info['latest']} is ready to install (you have {info['current']}).")
                app.notices.set_kv("update_notified", info["latest"])
                app.broadcast({"type": "update", "update": info})
            for _ in range(CHECK_EVERY // 30):
                if getattr(app, "stopping", False):
                    return
                time.sleep(30)
    threading.Thread(target=loop, name="update-check", daemon=True).start()
