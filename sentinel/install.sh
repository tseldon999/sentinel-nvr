#!/usr/bin/env bash
# Sentinel NVR installer for a Debian 12/13 (or Ubuntu 22.04+) Proxmox LXC. No Docker.
#   tar xzf sentinel-nvr.tar.gz && cd sentinel && sudo ./install.sh
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo "Run as root"; exit 1; }
SRC="$(cd "$(dirname "$0")" && pwd)"
APP=/opt/sentinel
ETC=/etc/sentinel
DATA=/var/lib/sentinel

echo "==> Installing system packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq ffmpeg python3 python3-venv python3-pip curl ca-certificates git >/dev/null

echo "==> Creating user and directories"
getent group render >/dev/null || groupadd --system render
getent group video >/dev/null || groupadd --system video
id sentinel >/dev/null 2>&1 || useradd --system --home-dir "$DATA" --shell /usr/sbin/nologin --groups video,render sentinel
mkdir -p "$APP" "$ETC" "$DATA" "$APP/models"

echo "==> Copying application"
cp -r "$SRC/server" "$SRC/web" "$SRC/tools" "$SRC/requirements.txt" "$SRC/VERSION" "$APP/"
chmod +x "$APP/tools/"*.sh

echo "==> Python environment"
[ -d "$APP/venv" ] || python3 -m venv "$APP/venv"
"$APP/venv/bin/pip" install -q --upgrade pip
"$APP/venv/bin/pip" install -q -r "$APP/requirements.txt"

# Intel GPU passed into the LXC: run object detection on it (OpenVINO) and decode video on it (VA-API), which takes
# most of the load off the CPU. Sentinel falls back to the CPU by itself if any of this doesn't work.
if [ -e /dev/dri/renderD128 ]; then
  echo "==> Intel GPU found: installing GPU drivers and OpenVINO"
  apt-get install -y -qq intel-opencl-icd >/dev/null 2>&1 || echo "    (no intel-opencl-icd package: detection stays on the CPU)"
  apt-get install -y -qq intel-media-va-driver vainfo >/dev/null 2>&1 || apt-get install -y -qq mesa-va-drivers vainfo >/dev/null 2>&1 || true
  "$APP/venv/bin/pip" install -q "openvino>=2025.0" || echo "    (OpenVINO didn't install: detection stays on the CPU)"
  mkdir -p /var/cache/sentinel/openvino
fi

if [ ! -f "$ETC/config.yml" ]; then
  cp "$SRC/config.example.yml" "$ETC/config.yml"
  echo "    wrote $ETC/config.yml (edit your cameras in here)"
fi
if [ ! -f "$ETC/sentinel.env" ]; then
  cat > "$ETC/sentinel.env" <<EOF
# Secrets referenced as {NAME} in config.yml
SENTINEL_PASSWORD=$(head -c 12 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 16)
SENTINEL_MQTT_PASSWORD=
CAM_PASSWORD=
EOF
  echo "    wrote $ETC/sentinel.env (web UI password generated)"
  FRESH=1
fi
chmod 640 "$ETC/sentinel.env"; chgrp sentinel "$ETC/sentinel.env"
chown -R sentinel:sentinel "$DATA" "$ETC"
chown -R root:root "$APP"; chown -R sentinel:sentinel "$APP/models"
# Older versions printed the admin password at the end of every update; scrub it from the update log.
[ -f /var/log/sentinel-update.log ] && sed -i -E 's#(Login:[[:space:]]*[^[:space:]]+[[:space:]]*/[[:space:]]*)[^[:space:](]+.*$#\1(hidden)#' /var/log/sentinel-update.log
chmod 600 /var/log/sentinel-update.log 2>/dev/null || true

echo "==> go2rtc (live view, WebRTC, two-way talk)"
mkdir -p "$APP/bin"
ARCH=$(uname -m); case "$ARCH" in x86_64) GA=amd64;; aarch64|arm64) GA=arm64;; armv7l) GA=arm;; *) GA=amd64;; esac
if [ ! -x "$APP/bin/go2rtc" ]; then
  curl -fsSL -o "$APP/bin/go2rtc" "https://github.com/AlexxIT/go2rtc/releases/latest/download/go2rtc_linux_$GA" && chmod +x "$APP/bin/go2rtc" \
    || echo "!! go2rtc download failed - live view falls back to snapshots; place the binary at $APP/bin/go2rtc"
fi

echo "==> Models"
DEST="$APP/models" "$APP/tools/get_models.sh" || echo "!! Model download failed - recording still works; rerun $APP/tools/get_models.sh"

echo "==> systemd service"
cat > /etc/systemd/system/sentinel.service <<EOF
[Unit]
Description=Sentinel NVR
After=network-online.target
Wants=network-online.target

[Service]
User=sentinel
Group=sentinel
SupplementaryGroups=video render
EnvironmentFile=-$ETC/sentinel.env
Environment=SENTINEL_CONFIG=$ETC/config.yml
WorkingDirectory=$APP
ExecStart=$APP/venv/bin/python -m server.main
Restart=always
RestartSec=5
LimitNOFILE=65536
Nice=-2

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable sentinel >/dev/null 2>&1
systemctl restart sentinel

IP=$(hostname -I | awk '{print $1}')
echo
echo "Sentinel is running:  http://$IP:5080"
echo "Secure (for talking): https://$IP:5443  (self-signed certificate: accept the warning once)"
# Only show the generated password on a brand-new install. Updates from the web UI run this script too, and
# their output is kept in the update log, which the UI displays.
if [ "${FRESH:-0}" = 1 ] && [ -t 1 ]; then
  echo "  Login: admin / $(grep ^SENTINEL_PASSWORD= "$ETC/sentinel.env" | cut -d= -f2)"
else
  echo "  Login: admin (password: SENTINEL_PASSWORD in $ETC/sentinel.env, or the one you set)"
fi
echo "  Config: $ETC/config.yml   Secrets: $ETC/sentinel.env   Logs: journalctl -u sentinel -f"
