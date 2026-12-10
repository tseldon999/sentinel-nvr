#!/usr/bin/env bash
# ==============================================================================
#  Sentinel NVR - Proxmox VE LXC installer (community-scripts style)
#  Run on the Proxmox HOST as root - it downloads everything itself:
#     bash -c "$(curl -fsSL https://raw.githubusercontent.com/tseldon999/sentinel-nvr/main/ct/sentinel.sh)"
#  Update an existing container:
#     bash -c "$(curl -fsSL https://raw.githubusercontent.com/tseldon999/sentinel-nvr/main/ct/sentinel.sh)" -- --update 140
#  Options:  --update <ctid>   --repo <user/repo>   --branch <branch|tag>   --local <file.tar.gz>
#  Env:      SENTINEL_REPO, SENTINEL_BRANCH, SENTINEL_URL (any tarball), GITHUB_TOKEN (private repo)
# ==============================================================================
set -Eeuo pipefail

APP="Sentinel NVR"
NSAPP="sentinel"
var_version="13"
var_cpu="4"
var_ram="4096"
var_disk="20"
var_unprivileged="1"
var_tags="nvr;cameras;sentinel"

# Where the installer pulls Sentinel from. Set this once to your GitHub repo.
REPO="${SENTINEL_REPO:-tseldon999/sentinel-nvr}"
BRANCH="${SENTINEL_BRANCH:-main}"
LOCAL_TARBALL="${SENTINEL_TARBALL:-}"

# ------------------------------------------------------------------ look & feel
YW=$'\033[33m'; GN=$'\033[1;92m'; RD=$'\033[01;31m'; BL=$'\033[36m'; DGN=$'\033[32m'; CL=$'\033[m'; BOLD=$'\033[1m'
TAB="  "; CM="${TAB}✔️${TAB}"; CROSS="${TAB}✖️${TAB}"; INFO="${TAB}💡${TAB}"; HOLD=" "
SPINNER_PID=""
header_info() {
  clear
  cat <<"EOF"
   _____            __  _            __
  / ___/___  ____  / /_(_)___  ___  / /
  \__ \/ _ \/ __ \/ __/ / __ \/ _ \/ /
 ___/ /  __/ / / / /_/ / / / /  __/ /
/____/\___/_/ /_/\__/_/_/ /_/\___/_/   NVR

EOF
}
spinner() { local frames=('⠋' '⠙' '⠹' '⠸' '⠼' '⠴' '⠦' '⠧' '⠇' '⠏'); local i=0; while true; do printf "\r %s" "${frames[i++ % 10]}"; sleep 0.1; done; }
stop_spinner() { [[ -n "$SPINNER_PID" ]] && kill "$SPINNER_PID" 2>/dev/null && wait "$SPINNER_PID" 2>/dev/null || true; SPINNER_PID=""; printf "\r\e[K"; }
msg_info() { stop_spinner; printf "%s%s%s%s" "$HOLD" "$YW" "$1" "$CL"; spinner & SPINNER_PID=$!; }
msg_ok() { stop_spinner; printf "\r\e[K%s%s%s%s\n" "$CM" "$GN" "$1" "$CL"; }
msg_error() { stop_spinner; printf "\r\e[K%s%s%s%s\n" "$CROSS" "$RD" "$1" "$CL"; }
msg_note() { printf "%s%s%s\n" "$INFO" "$1" "$CL"; }

LOG="/tmp/sentinel-lxc-$(date +%s).log"
error_handler() {
  local code=$? line=${1:-?}
  stop_spinner
  msg_error "Failed (exit ${code}) at line ${line}. Log: ${LOG}"
  tail -n 15 "$LOG" 2>/dev/null | sed "s/^/${TAB}${TAB}/"
  exit "$code"
}
trap 'error_handler $LINENO' ERR
WORKDIR=""
trap 'stop_spinner; [[ -n "$WORKDIR" ]] && rm -rf "$WORKDIR"' EXIT
run() { "$@" >>"$LOG" 2>&1; }

# ------------------------------------------------------------------ preflight
preflight() {
  [[ $EUID -eq 0 ]] || { msg_error "Run this as root on the Proxmox host."; exit 1; }
  command -v pct >/dev/null || { msg_error "pct not found - this must run on a Proxmox VE host."; exit 1; }
  local pve; pve=$(pveversion | grep -oP 'pve-manager/\K[0-9]+\.[0-9]+' || echo 0)
  PVE_MAJOR=${pve%%.*}; PVE_MINOR=${pve##*.}
  (( PVE_MAJOR >= 8 )) || { msg_error "Proxmox VE 8.0 or newer is required (found ${pve})."; exit 1; }
  [[ "$(dpkg --print-architecture)" == "amd64" ]] || msg_note "${YW}Non-amd64 host: the detector runs but is untested here."
  command -v whiptail >/dev/null || run apt-get install -y whiptail
}

find_bundle() {
  # Produces $BUNDLE: a tarball with sentinel/ at its top, ready to push into the container.
  local src="" work; work=$(mktemp -d /tmp/sentinel-src.XXXXXX); WORKDIR="$work"
  local here=""; [[ -n "${BASH_SOURCE[0]:-}" && -f "${BASH_SOURCE[0]}" ]] && here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  if [[ -z "$LOCAL_TARBALL" && -z "${SENTINEL_URL:-}" && -n "$here" && -f "$here/sentinel-nvr.tar.gz" ]]; then LOCAL_TARBALL="$here/sentinel-nvr.tar.gz"; fi
  if [[ -n "$LOCAL_TARBALL" ]]; then
    [[ -f "$LOCAL_TARBALL" ]] || { msg_error "Not found: ${LOCAL_TARBALL}"; exit 1; }
    src="$LOCAL_TARBALL"; msg_ok "Using local bundle ${BL}${LOCAL_TARBALL}${CL}"
  else
    local url="${SENTINEL_URL:-}" ref
    if [[ -z "$url" ]]; then
      if [[ "$BRANCH" =~ ^v?[0-9]+\. ]]; then ref="refs/tags/${BRANCH}"; else ref="refs/heads/${BRANCH}"; fi
      url="https://codeload.github.com/${REPO}/tar.gz/${ref}"
    fi
    if [[ -n "${SENTINEL_URL:-}" ]]; then msg_info "Downloading ${APP} from ${SENTINEL_URL}"; else msg_info "Downloading ${APP} (${REPO}@${BRANCH})"; fi
    local auth=(); [[ -n "${GITHUB_TOKEN:-}" ]] && auth=(-H "Authorization: Bearer ${GITHUB_TOKEN}")
    if ! curl -fsSL "${auth[@]}" -o "$work/src.tar.gz" "$url" >>"$LOG" 2>&1; then
      msg_error "Download failed: ${url} (private repo? set GITHUB_TOKEN=…)"; exit 1
    fi
    src="$work/src.tar.gz"
    msg_ok "Downloaded ${APP}"
  fi
  # Normalise any layout (GitHub archive, release asset, our own bundle) to sentinel/ at the top.
  mkdir -p "$work/x"
  run tar xzf "$src" -C "$work/x"
  local inst; inst=$(find "$work/x" -maxdepth 4 -path '*/sentinel/install.sh' | head -n1)
  [[ -n "$inst" ]] || { msg_error "That archive doesn't contain sentinel/install.sh."; exit 1; }
  local root; root=$(dirname "$(dirname "$inst")")
  VERSION=$(cat "$root/sentinel/VERSION" 2>/dev/null || echo "dev")
  BUNDLE="$work/sentinel-nvr.tar.gz"
  run tar czf "$BUNDLE" -C "$root" sentinel
  msg_ok "Prepared ${APP} ${BL}${VERSION}${CL}"
}

# ------------------------------------------------------------------ settings
default_settings() {
  CT_ID=$(pvesh get /cluster/nextid)
  HN="$NSAPP"; CORE="$var_cpu"; RAM="$var_ram"; DISK="$var_disk"; UNPRIV="$var_unprivileged"
  BRG="vmbr0"; NET="dhcp"; GATE=""; VLAN=""; MTU=""
  OS_VER="$var_version"; ONBOOT="1"; GPU="auto"; MP_HOST=""; CAM_PW=""
  TZ_HOST=$(cat /etc/timezone 2>/dev/null || timedatectl show -p Timezone --value 2>/dev/null || echo "Etc/UTC")
  pick_storages default
  echo -e "${DGN}Container ID: ${BL}${CT_ID}${CL}    ${DGN}Hostname: ${BL}${HN}${CL}"
  echo -e "${DGN}Debian ${OS_VER} · ${CORE} cores · ${RAM} MiB · ${DISK} GB on ${BL}${CT_STORAGE}${CL} · unprivileged"
  echo -e "${DGN}Network: ${BL}${BRG}, DHCP${CL}    ${DGN}iGPU: ${BL}auto-detect${CL}    ${DGN}Recordings: ${BL}container disk${CL}\n"
}

pick_storages() {
  local mode=${1:-default} list
  # templates
  mapfile -t list < <(pvesm status -content vztmpl | awk 'NR>1{print $1}')
  (( ${#list[@]} )) || { msg_error "No storage allows container templates (vztmpl)."; exit 1; }
  TMPL_STORAGE=${list[0]}
  if [[ $mode == advanced && ${#list[@]} -gt 1 ]]; then
    TMPL_STORAGE=$(whiptail --backtitle "$APP" --title "TEMPLATE STORAGE" --menu "Where should the Debian template go?" 15 60 6 $(for s in "${list[@]}"; do echo "$s" "-"; done) 3>&1 1>&2 2>&3)
  fi
  # rootfs
  mapfile -t list < <(pvesm status -content rootdir | awk 'NR>1{print $1}')
  (( ${#list[@]} )) || { msg_error "No storage allows container disks (rootdir)."; exit 1; }
  CT_STORAGE=${list[0]}
  for s in "${list[@]}"; do [[ $s == local-lvm || $s == local-zfs ]] && CT_STORAGE=$s; done
  if [[ $mode == advanced && ${#list[@]} -gt 1 ]]; then
    CT_STORAGE=$(whiptail --backtitle "$APP" --title "CONTAINER STORAGE" --menu "Where should the container disk go?" 15 60 6 $(for s in "${list[@]}"; do echo "$s" "-"; done) 3>&1 1>&2 2>&3)
  fi
}

ask() { whiptail --backtitle "$APP" --title "$1" --inputbox "$2" 10 64 "$3" 3>&1 1>&2 2>&3; }
advanced_settings() {
  CT_ID=$(ask "CONTAINER ID" "Container ID" "$(pvesh get /cluster/nextid)") || exit 1
  pct status "$CT_ID" &>/dev/null && { msg_error "Container ${CT_ID} already exists."; exit 1; }
  HN=$(ask "HOSTNAME" "Hostname" "$NSAPP") || exit 1
  OS_VER=$(whiptail --backtitle "$APP" --title "DEBIAN VERSION" --radiolist "Choose the Debian version" 12 50 2 "13" "Trixie" ON "12" "Bookworm" OFF 3>&1 1>&2 2>&3) || exit 1
  CORE=$(ask "CPU CORES" "CPU cores (about 1 core per 4-6 cameras at 5 fps)" "$var_cpu") || exit 1
  RAM=$(ask "RAM" "RAM in MiB" "$var_ram") || exit 1
  DISK=$(ask "DISK" "Root disk in GB (OS, app, models; recordings can go on a separate mount)" "$var_disk") || exit 1
  if whiptail --backtitle "$APP" --title "CONTAINER TYPE" --yesno "Unprivileged container? (recommended)" 9 50; then UNPRIV=1; else UNPRIV=0; fi
  pick_storages advanced
  BRG=$(ask "BRIDGE" "Network bridge" "vmbr0") || exit 1
  NET=$(ask "IP ADDRESS" "IPv4 address in CIDR (e.g. 192.168.1.20/24) or 'dhcp'" "dhcp") || exit 1
  GATE=""; [[ $NET != dhcp ]] && { GATE=$(ask "GATEWAY" "Gateway IP" "") || exit 1; }
  VLAN=$(ask "VLAN" "VLAN tag (blank for none)" "") || exit 1
  MTU=$(ask "MTU" "MTU (blank for default)" "") || exit 1
  GPU=$(whiptail --backtitle "$APP" --title "HARDWARE ACCELERATION" --radiolist "Pass the Intel/AMD iGPU into the container for video decoding?" 12 64 3 \
    "auto" "Pass /dev/dri if the host has it" ON "yes" "Require it" OFF "no" "CPU only" OFF 3>&1 1>&2 2>&3) || exit 1
  if whiptail --backtitle "$APP" --title "RECORDINGS STORAGE" --yesno "Store recordings on a host folder (e.g. a ZFS dataset or big disk)?\n\n24/7 recording uses about 40 GB per camera per day at 4 Mbps." 12 64; then
    MP_HOST=$(ask "HOST FOLDER" "Host path to bind-mount at /var/lib/sentinel" "/mnt/nvr") || exit 1
  else MP_HOST=""; fi
  CAM_PW=$(whiptail --backtitle "$APP" --title "CAMERA PASSWORD (optional)" --passwordbox "Shared camera password, stored as {CAM_PASSWORD} in /etc/sentinel/sentinel.env.\nLeave blank to set it later." 11 64 3>&1 1>&2 2>&3) || CAM_PW=""
  TZ_HOST=$(ask "TIMEZONE" "Container timezone" "$(cat /etc/timezone 2>/dev/null || timedatectl show -p Timezone --value 2>/dev/null || echo Etc/UTC)") || exit 1
  if whiptail --backtitle "$APP" --title "START ON BOOT" --yesno "Start the container when the host boots?" 9 50; then ONBOOT=1; else ONBOOT=0; fi
}

# ------------------------------------------------------------------ build
get_template() {
  msg_info "Updating LXC template list"
  run pveam update
  TEMPLATE=$(pveam available --section system | awk '{print $2}' | grep -E "^debian-${OS_VER}-standard_.*amd64" | sort -V | tail -n1)
  [[ -n "$TEMPLATE" ]] || { msg_error "No debian-${OS_VER} template available."; exit 1; }
  msg_ok "Found template ${BL}${TEMPLATE}${CL}"
  if ! pveam list "$TMPL_STORAGE" | grep -q "$TEMPLATE"; then
    msg_info "Downloading ${TEMPLATE}"
    run pveam download "$TMPL_STORAGE" "$TEMPLATE"
    msg_ok "Downloaded template"
  fi
}

create_container() {
  local net="name=eth0,bridge=${BRG},ip=${NET}"
  [[ -n "$GATE" ]] && net+=",gw=${GATE}"
  [[ -n "$VLAN" ]] && net+=",tag=${VLAN}"
  [[ -n "$MTU" ]] && net+=",mtu=${MTU}"
  local features="nesting=1"; (( UNPRIV )) && features+=",keyctl=1"
  msg_info "Creating LXC ${CT_ID}"
  run pct create "$CT_ID" "${TMPL_STORAGE}:vztmpl/${TEMPLATE}" \
    --hostname "$HN" --cores "$CORE" --memory "$RAM" --swap 1024 \
    --rootfs "${CT_STORAGE}:${DISK}" --net0 "$net" --features "$features" \
    --unprivileged "$UNPRIV" --onboot "$ONBOOT" --ostype debian --tags "$var_tags" \
    --timezone "$TZ_HOST" --description "Sentinel NVR - http://<ip>:5080"
  msg_ok "Created LXC ${BL}${CT_ID}${CL} (${HN})"

  # iGPU passthrough
  if [[ $GPU != no ]]; then
    if [[ -e /dev/dri/renderD128 ]]; then
      if (( PVE_MAJOR > 8 || (PVE_MAJOR == 8 && PVE_MINOR >= 2) )); then
        run pct set "$CT_ID" -dev0 /dev/dri/renderD128,mode=0666
        [[ -e /dev/dri/card0 ]] && run pct set "$CT_ID" -dev1 /dev/dri/card0,mode=0666
      else
        cat >>"/etc/pve/lxc/${CT_ID}.conf" <<EOF
lxc.cgroup2.devices.allow: c 226:* rwm
lxc.mount.entry: /dev/dri dev/dri none bind,optional,create=dir
EOF
      fi
      HAS_GPU=1
      msg_ok "Passed through iGPU ${BL}/dev/dri${CL}"
    elif [[ $GPU == yes ]]; then
      msg_error "No /dev/dri/renderD128 on this host."; exit 1
    else
      HAS_GPU=0; msg_note "No iGPU found - using CPU decoding"
    fi
  else HAS_GPU=0; fi

  # recordings bind mount
  if [[ -n "$MP_HOST" ]]; then
    mkdir -p "$MP_HOST"
    # unprivileged: container root is uid 100000 on the host, so give it the folder
    (( UNPRIV )) && chown 100000:100000 "$MP_HOST"
    run pct set "$CT_ID" -mp0 "${MP_HOST},mp=/var/lib/sentinel,backup=0"
    msg_ok "Mounted ${BL}${MP_HOST}${CL} at /var/lib/sentinel"
  fi
}

start_container() {
  msg_info "Starting LXC ${CT_ID}"
  run pct start "$CT_ID"
  for _ in $(seq 1 60); do
    IP=$(pct exec "$CT_ID" -- hostname -I 2>/dev/null | awk '{print $1}') || true
    [[ -n "${IP:-}" ]] && break; sleep 1
  done
  [[ -n "${IP:-}" ]] || { msg_error "Container got no IP address."; exit 1; }
  for _ in $(seq 1 30); do pct exec "$CT_ID" -- getent hosts deb.debian.org >/dev/null 2>&1 && break; sleep 1; done
  msg_ok "Started LXC ${CT_ID} (${BL}${IP}${CL})"
}

install_app() {
  msg_info "Preparing the OS (this can take a minute)"
  run pct exec "$CT_ID" -- bash -c "export DEBIAN_FRONTEND=noninteractive; apt-get update -qq && apt-get -y -qq dist-upgrade && apt-get install -y -qq curl ca-certificates sudo locales tar"
  msg_ok "Updated the OS"
  if (( HAS_GPU )); then
    msg_info "Installing VA-API drivers"
    run pct exec "$CT_ID" -- bash -c "export DEBIAN_FRONTEND=noninteractive; apt-get install -y -qq vainfo intel-media-va-driver mesa-va-drivers || apt-get install -y -qq vainfo mesa-va-drivers"
    msg_ok "Installed VA-API drivers"
  fi
  msg_info "Copying ${APP} into the container"
  run pct push "$CT_ID" "$BUNDLE" /root/sentinel-nvr.tar.gz
  run pct exec "$CT_ID" -- bash -c "cd /root && rm -rf sentinel && tar xzf sentinel-nvr.tar.gz && chmod +x sentinel/install.sh sentinel/tools/*.sh"
  msg_ok "Copied ${APP}"
  msg_info "Installing ${APP}: Python, ffmpeg, go2rtc, models, service (5-15 min, the model export is the slow part)"
  run pct exec "$CT_ID" -- bash -c "cd /root/sentinel && ./install.sh"
  msg_ok "Installed ${APP} and its systemd service"

  # optional camera password + hardware decoding
  if [[ -n "$CAM_PW" ]]; then
    printf '%s' "$CAM_PW" | pct exec "$CT_ID" -- bash -c 'pw=$(cat); sed -i "s|^CAM_PASSWORD=.*|CAM_PASSWORD=${pw//|/\\|}|" /etc/sentinel/sentinel.env'
    msg_ok "Stored the camera password in /etc/sentinel/sentinel.env"
  fi
  if (( HAS_GPU )) && pct exec "$CT_ID" -- bash -c "vainfo --display drm --device /dev/dri/renderD128" >>"$LOG" 2>&1; then
    run pct exec "$CT_ID" -- bash -c "grep -q 'hwaccel_args: \[\]' /etc/sentinel/config.yml && sed -i 's|^  hwaccel_args: \[\].*|  hwaccel_args: [-hwaccel, vaapi, -hwaccel_device, /dev/dri/renderD128]|' /etc/sentinel/config.yml || true"
    msg_ok "Enabled VA-API hardware decoding"
  fi
  msg_info "Restarting ${APP}"
  run pct exec "$CT_ID" -- systemctl restart sentinel
  for _ in $(seq 1 40); do pct exec "$CT_ID" -- curl -fs -o /dev/null http://127.0.0.1:5080/api/auth/status && break; sleep 1; done
  msg_ok "${APP} is running"
  pct set "$CT_ID" --description "<div align='center'><h2>Sentinel NVR</h2><a href='http://${IP}:5080'>http://${IP}:5080</a></div>" >>"$LOG" 2>&1 || true
}

update_container() {
  local id=$1
  pct status "$id" &>/dev/null || { msg_error "Container ${id} doesn't exist."; exit 1; }
  [[ "$(pct status "$id")" == *running* ]] || run pct start "$id"
  find_bundle
  msg_info "Backing up the configuration"
  run pct exec "$id" -- bash -c "tar czf /root/sentinel-config-\$(date +%Y%m%d-%H%M).tar.gz -C /etc sentinel"
  msg_ok "Backed up /etc/sentinel"
  msg_info "Updating ${APP} in LXC ${id}"
  run pct push "$id" "$BUNDLE" /root/sentinel-nvr.tar.gz
  run pct exec "$id" -- bash -c "cd /root && rm -rf sentinel && tar xzf sentinel-nvr.tar.gz && cd sentinel && ./install.sh && systemctl restart sentinel"
  msg_ok "Updated ${APP} to ${VERSION} (config, recordings and models kept)"
  IP=$(pct exec "$id" -- hostname -I | awk '{print $1}')
  echo -e "\n${TAB}${GN}Open:${CL} ${BL}http://${IP}:5080${CL}"
  echo -e "${TAB}${GN}Talk in the browser:${CL} ${BL}https://${IP}:5443${CL} (self-signed: accept the warning once)\n"
}

# ------------------------------------------------------------------ main
main() {
  local update_id=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --update) update_id="${2:?--update needs a container ID}"; shift 2 ;;
      --repo) REPO="${2:?--repo needs user/repo}"; shift 2 ;;
      --branch|--version) BRANCH="${2:?--branch needs a name}"; shift 2 ;;
      --local) LOCAL_TARBALL="${2:?--local needs a file}"; shift 2 ;;
      -h|--help) sed -n '2,12p' "${BASH_SOURCE[0]:-/dev/null}" 2>/dev/null || true; exit 0 ;;
      --) shift ;;
      *) msg_error "Unknown option: $1"; exit 1 ;;
    esac
  done
  header_info
  preflight
  if [[ -n "$update_id" ]]; then update_container "$update_id"; exit 0; fi
  whiptail --backtitle "$APP" --title "$APP" --yesno "This will create a new ${APP} LXC.\n\n24/7 recording, AI detection, live view and the companion app API.\n\nProceed?" 13 62 || { echo "Cancelled."; exit 0; }
  find_bundle
  if whiptail --backtitle "$APP" --title "SETTINGS" --yesno "Use default settings?\n\nDebian ${var_version}, ${var_cpu} cores, ${var_ram} MiB RAM, ${var_disk} GB disk, DHCP, iGPU auto-detect." 12 62; then
    header_info; echo -e "${BOLD}Using default settings${CL}\n"; default_settings
  else
    advanced_settings; header_info; echo -e "${BOLD}Using advanced settings${CL}\n"
  fi
  get_template
  create_container
  start_container
  install_app
  local pw; pw=$(pct exec "$CT_ID" -- bash -c "grep ^SENTINEL_PASSWORD= /etc/sentinel/sentinel.env | cut -d= -f2" 2>/dev/null || echo "see /etc/sentinel/sentinel.env")
  echo -e "\n${CM}${GN}${APP} setup has been successfully initialized!${CL}"
  echo -e "${TAB}${YW}Open it in your browser:${CL}  ${BL}http://${IP}:5080${CL}"
  echo -e "${TAB}${YW}For two-way talk:${CL}         ${BL}https://${IP}:5443${CL} (self-signed: accept the warning once)"
  echo -e "${TAB}${YW}Sign in:${CL}                  ${BL}admin${CL} / ${BL}${pw}${CL}"
  echo -e "${TAB}${YW}Config:${CL}                   pct enter ${CT_ID} → /etc/sentinel/config.yml (or Settings in the UI)"
  echo -e "${TAB}${YW}Logs:${CL}                     pct exec ${CT_ID} -- journalctl -u sentinel -f"
  echo -e "${TAB}${YW}Update later:${CL}             rerun the install command with:  -- --update ${CT_ID}"
  echo -e "${TAB}${YW}Two-way talk:${CL}             needs HTTPS (reverse proxy) and TCP+UDP 8555 reachable\n"
}
main "$@"
