# Changelog

Each Sentinel release, newest first. The version lives in `sentinel/VERSION`.

## 2.15.0 — 2026-12-12
- **Settings → Updates**: shows the installed and latest version, what's new, and the last update's result. "Check now" asks GitHub straight away; "Update to vX" installs it from the browser.
- **Top bar**: an "Update to vX" chip appears for admins when a newer version is out. Sentinel also adds one notification (and phone push) per new version.
- Sentinel checks GitHub (`tseldon999/sentinel-nvr`, `main`) every 6 hours. Override with `SENTINEL_UPDATE_REPO` / `SENTINEL_UPDATE_BRANCH` in `sentinel.env`.
- The install runs as its own systemd unit (`sentinel-update`), backs up `/etc/sentinel` to `/root`, runs `install.sh`, and restarts Sentinel. Log: `/var/log/sentinel-update.log`.
- One-click updating needs the service to run as root (it installs packages and restarts itself). Otherwise the page shows the Proxmox host command instead.
- **New logo**: a perched owl with one camera-lens eye. Web UI sidebar, sign-in screen and browser tab icon (`web/icon.svg`); the sidebar owl follows the theme's accent colour.
- **Companion app 1.7.0**: new app icon (dark tile, white owl, teal lens eye), Android adaptive and monochrome icons, and splash image. Needs a new app build to show up.
- New API: `GET /api/system/update`, `POST /api/system/update`, `GET /api/system/update/status` (settings permission).

## 2.14.1 — 2026-12-12
- Redesigned System page: health banner with grouped issues, CPU / memory / detection cards with an hour of history.
- Storage breakdown per camera with retention, services list with status badges, cleaner camera table.
- New `/api/system/overview`; system stats add CPU %, Sentinel's own CPU and memory, host uptime and temperature.

## 2.14.0 — 2026-12-12
- Timeline date opens a month calendar showing days with recordings and detections.
- Appearance: date format, week start, pop-up cooldown per camera, mute pop-ups.
- Phone push mute is separate from in-app pop-ups.
- New sign-in screen; case-insensitive usernames.
- Scripts are version-stamped so browsers never keep an old UI after updating.
- Version shown in the top bar and account menu.
