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
  # OpenVINO needs Intel's GPU compute driver. Debian 13 doesn't package it, so fall back to Intel's own build
  # (the release made for Ubuntu 24.04, which works on Debian 13), checked against Intel's published checksums.
  if ! dpkg -s intel-opencl-icd >/dev/null 2>&1 && ! apt-get install -y -qq intel-opencl-icd >/dev/null 2>&1; then
    echo "    fetching Intel's GPU compute driver from github.com/intel/compute-runtime"
    NEO=$(mktemp -d)
    CR=https://github.com/intel/compute-runtime/releases/download/25.18.33578.6
    IGC=https://github.com/intel/intel-graphics-compiler/releases/download/v2.11.7
    # sha256 pinned from Intel's ww18.sum (compute-runtime) and the v2.11.7 release files (IGC)
    cat > "$NEO/SHA256SUMS" <<'SUMS'
f9a593d38ddcca83325725b12289fb3972a737fb821ddb8d7e4adbe616140f1a  intel-igc-core-2_2.11.7+19146_amd64.deb
632b9665712f85c906a51ad8d43f5913ef0a026e8f74d78c3cf36857f702b1b8  intel-igc-opencl-2_2.11.7+19146_amd64.deb
f522954a3cd85bafcfb16c303f808b6fc41af54b96637ecebe2d88f7c8a9655a  intel-opencl-icd_25.18.33578.6-0_amd64.deb
8c61b62e91e96e481f64bc74c011601bdcf8fb3c13b990037a0f87e9eb736e15  libze-intel-gpu1_25.18.33578.6-0_amd64.deb
3360af2bc0efaf05ad77c7f04a72320bf02ee6ae4989415d7256a656ee1ed37e  libigdgmm12_22.7.0_amd64.deb
SUMS
    GMM=1  # Debian's own libigdgmm12 (pulled in by the VA-API driver) is kept when it's new enough
    v=$(dpkg-query -W -f='${Version}' libigdgmm12 2>/dev/null || true)
    [ -n "$v" ] && dpkg --compare-versions "$v" ge 22.7.0 && GMM=0
    if apt-get install -y -qq ocl-icd-libopencl1 >/dev/null 2>&1 && ( cd "$NEO" \
         && curl -fsSLO "$IGC/intel-igc-core-2_2.11.7+19146_amd64.deb" \
         && curl -fsSLO "$IGC/intel-igc-opencl-2_2.11.7+19146_amd64.deb" \
         && curl -fsSLO "$CR/intel-opencl-icd_25.18.33578.6-0_amd64.deb" \
         && curl -fsSLO "$CR/libze-intel-gpu1_25.18.33578.6-0_amd64.deb" \
         && { [ "$GMM" = 0 ] || curl -fsSLO "$CR/libigdgmm12_22.7.0_amd64.deb"; } \
         && sha256sum -c --ignore-missing --quiet SHA256SUMS \
         && [ "$(ls ./*.deb | wc -l)" -eq $((4 + GMM)) ] \
         && dpkg -i ./*.deb >/dev/null ) \
       && dpkg -s intel-opencl-icd >/dev/null 2>&1; then
      echo "    installed Intel's GPU compute driver"
    else
      apt-get install -y -qq -f >/dev/null 2>&1 || true  # leave apt in a clean state if dpkg stopped half-way
      echo "    (Intel's GPU compute driver didn't install: detection stays on the CPU)"
    fi
    rm -rf "$NEO"
  fi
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
