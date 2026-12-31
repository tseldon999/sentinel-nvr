# Sentinel NVR

A self-hosted NVR that runs natively in a Proxmox LXC (no Docker). The web UI is modelled on camera.ui and nearly everything in it is customisable. It comes with a native companion app.

**Features**

- **24/7 recording:** the main stream is saved without re-encoding.
- **Low-latency live view:** WebRTC/MSE through the bundled go2rtc, with H.265 support.
- **Detection:** people, vehicles, animals and packages, plus zones, loitering, faces and licence plates.
- **AI search:** each event gets a description, and you can search in plain English. Choose Ollama, OpenAI (or any OpenAI-compatible server), Anthropic Claude or Google Gemini separately for each task.
- **PTZ:** Reolink HTTP API or ONVIF, with presets.
- **Two-way talk:** WebRTC from the browser or app microphone.
- **Home Assistant:** MQTT discovery.
- **Customisation:** drag-and-drop dashboards, themes, and every setting editable in the UI.

## Install (Proxmox LXC)

**Easiest:** on the Proxmox host run `bash -c "$(curl -fsSL https://raw.githubusercontent.com/tseldon999/sentinel-nvr/main/ct/sentinel.sh)"`. It downloads everything, creates the container, passes through the iGPU and a recordings folder, installs Sentinel and prints the login. Update later by adding `-- --update <ctid>`.

**Manual:**

1. Create a Debian 12 or 13 LXC.
2. Bind-mount your recording disk to `/var/lib/sentinel`. On the Proxmox host:
   `pct set <id> -mp0 /mnt/tank/nvr,mp=/var/lib/sentinel`
3. Run the installer:
   ```bash
   tar xzf sentinel-nvr.tar.gz && cd sentinel && ./install.sh
   ```
   It installs ffmpeg, a Python venv, the YOLO11 and face models, the go2rtc binary and a systemd service.
4. Open `http://<lxc-ip>:5080` and sign in with the password the installer prints.
5. Go to **Settings → Cameras → Scan network** to find your cameras and add them with one click, or use **Add camera**. **Reolink quick setup** fills in the URLs from the camera's IP, and **Test** shows a frame from each stream.

**Ports**

- `5080/tcp`: web UI, API, app
- `8555/tcp+udp`: WebRTC, needed for talk

To use WebRTC away from home, add your public address under **Settings → Live view & talk → candidates**.

**HTTPS:** browsers only allow the microphone on HTTPS pages, so two-way talk needs it. HTTPS is also the way to use the app away from home. Put Sentinel behind a reverse proxy (Caddy, NPM, Traefik) or use Tailscale. WebSockets must be passed through.

## Reolink notes

- **RTSP URLs:** `rtsp://user:pass@IP:554/Preview_01_main` and `/Preview_01_sub`. Turn on RTSP and HTTP in the camera's network settings.
- **Connections:** restreaming through go2rtc is on by default, so each camera sees one connection per stream. Reolinks get unstable with several clients.
- **One login per NVR:** Sentinel keeps a single shared connection to each Reolink NVR or camera (reolink_aio: HTTP API plus Reolink's own protocol on port 9000). Controls, PTZ, chimes, snapshots and talk all use it. HTTP requests go one at a time. Its status is on **Settings → Plugins → Reolink → Connections**. Every other program logged in to the NVR (Home Assistant's Reolink integration, the Reolink app, other NVR software) uses up its few sessions too.
- **Push events:** the NVR pushes doorbell presses, its own motion/AI detections and setting changes over port 9000. A doorbell press becomes a "doorbell" notification (and phone push) and is published to MQTT as `<prefix>/<camera>/doorbell`. Control states are only re-read when the NVR says something changed (or every 5 minutes).
- **PTZ:** set `ptz: {type: reolink}`. Moves and Stop go over Reolink's protocol, so a Stop is never stuck behind another request. If the HTTP API is off, presets also go over Reolink's protocol, or use `onvif` on port 8000.
- **Two-way talk:** `talk: reolink` talks over Reolink's protocol, like the Reolink app, straight to a camera or through the NVR. Through an NVR it depends on the NVR's hardware: RLN8/16-410 boards H3MB18, N2MB02, N3MB01, N6MB01 and N7MB01 (and RLN36, RLN12W) pass talk to cameras on their PoE ports; H3MB02 and H3MB16 don't. Reolink doorbells also support RTSP talk-back (`talk: rtsp`).
- **Timestamps:** Reolink streams have known glitches here. The recorder checks every segment's length against the file itself.

## AI search

Go to **Settings → AI** and pick a provider and model for each of the three tasks:

| Task | What it does | Good choices |
|---|---|---|
| Describe | One sentence per event snapshot | Ollama `qwen2.5vl:7b`, Gemini Flash, Claude Haiku, GPT-4.1-mini |
| Embed | Meaning-based matching ("red hoodie" finds "red sweatshirt") | Ollama `nomic-embed-text`, OpenAI `text-embedding-3-small`, Gemini embedding. Claude has none. |
| Understand questions | Turns "white truck last night" into camera, object and time filters | Any chat model |

Each task has a **Test** button. Without AI, search still matches cameras, objects, names and simple dates. **Backfill** describes events that happened before you turned AI on.

## Companion app

The source is in `sentinel-app/` (Expo SDK 58). See that folder's README for building and push setup.

Notifications go through Expo → APNs/FCM and typically arrive within a second or two. You can set rules per phone in the app or under **Settings → Notifications**: cameras, objects, zone-only, quiet hours with exceptions, and a cooldown.

## Home Assistant

Point `mqtt` at HA's broker. Each camera becomes a device with:

- motion, per-object and per-zone occupancy, and loitering sensors
- counts
- a last-event image
- switches for detection and recording

Create an API token under **Settings → Account** for REST access (`Authorization: Bearer …`).

## Claude and other AI apps (MCP)

Sentinel is also an MCP server, at `/mcp` on its own address. Create an API token under **Settings → Account** first. The
token can do what its user can do; for look-only access, sign in as a Viewer user and make the token there.

- **Claude Desktop, on the same network:** build the extension with `npx @anthropic-ai/mcpb pack mcp-extension sentinel-nvr.mcpb`,
  open the file, and enter Sentinel's address (`http://<ip>:5080`) and the token.
- **Claude Code:** `claude mcp add --transport http sentinel http://<ip>:5080/mcp --header "Authorization: Bearer <token>"`
- **Other apps:** streamable HTTP, `Authorization: Bearer <token>`. `?token=` in the address works too, but addresses end up in
  proxy logs, so prefer the header.

Turn it off with `mcp: {enabled: false}` in config.yml. `mcp.timezone` (e.g. `America/Chicago`) sets how times without an
offset are read, if the LXC's own time zone isn't yours. Tools are in `server/mcp.py`.

## Layout

```
server/  main.py (API)  camera.py (recorder, pipeline)  detector.py  tracker.py  go2rtc.py  ptz.py
         ai.py (providers, descriptions, search)  push.py  auth.py  recognition.py  mqtt.py  db.py  config.py  mcp.py
web/     index.html  app.css  js/core.js  js/players.js  js/views.js  js/settings.js   (no build step)
tools/   get_models.sh
```
