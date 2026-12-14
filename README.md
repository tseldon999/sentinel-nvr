# Sentinel NVR

A self-hosted NVR for Proxmox: 24/7 recording, object, face and plate detection, AI search, PTZ, two-way talk, Home Assistant and a companion app.

## Install

Run this on the **Proxmox host** as root:

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/tseldon999/sentinel-nvr/main/ct/sentinel.sh)"
```

The script downloads this repo, creates a Debian LXC, passes through the iGPU and an optional recordings folder, installs Sentinel and its systemd service, and prints the login.

**Update an existing container:**

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/tseldon999/sentinel-nvr/main/ct/sentinel.sh)" -- --update <ctid>
```

From 2.15.0 on you can also update from the web UI: **Settings → Updates**, or the "Update to vX" chip in the top bar.

**Options** (put them after `--`):

| Option | Effect |
| --- | --- |
| `--update <ctid>` | Update that container in place |
| `--branch <name>` or `--version v2.7.0` | Install a branch or tag |
| `--repo <user/repo>` | Pull from another repo |
| `--local <file.tar.gz>` | Use a local bundle instead of downloading |

For a **private repo**, run it as `GITHUB_TOKEN=ghp_… bash -c "…"`. The raw URL for the script itself needs the token too, or copy `ct/sentinel.sh` to the host and run it with `--repo`.

## Home Assistant integration

`custom_components/sentinel` is a Home Assistant integration for Sentinel (installable with HACS as a custom
repository, or by copying the folder into Home Assistant's `custom_components`). It runs alongside Sentinel's MQTT
entities.

1. HACS → ⋮ → Custom repositories → `https://github.com/tseldon999/sentinel-nvr`, type *Integration* → install
   *Sentinel NVR*, then restart Home Assistant.
2. Settings → Devices & services → Add integration → *Sentinel NVR*. Enter Sentinel's address (e.g.
   `https://192.168.201.203:5443`) and a Sentinel username and password. Home Assistant creates its own API token.
3. For live video in Home Assistant, turn on Sentinel → Settings → Live view & talk → *Share streams on the network*.

What you get, per camera: a camera entity (snapshots; live video when streams are shared), online, motion and one
*detected* sensor per object (person, car, package, …), a *Detection* event entity and a `sentinel_event` bus event for
every detection, detections today and the last detection, detection and recording switches, a doorbell event and
sensor for doorbells, and — when the Reolink plugin talks to the cameras directly — every control the camera reports
(lights, siren, volumes, day/night, PTZ presets and buttons, chime, quick replies, …). For the server: storage, CPU,
memory, detector time, active detections, version, and a *Phone alerts* switch. Recordings and detection clips are in
Home Assistant's Media panel, served through Home Assistant.

### Camera card

The integration also adds a dashboard card, **Sentinel camera** (`custom:sentinel-camera-card`); there's nothing extra to
install. It shows the live view with Sentinel's timeline laid on its side underneath: recorded time as a dotted track,
gaps in orange, detections with thumbnails, and the blue playhead. Drag or tap the timeline to play back recordings, tap
a thumbnail to jump to that detection, use the day chip to pick another day, and the → button to go back to live.

```yaml
type: custom:sentinel-camera-card
entity: camera.front_door
timeline_open: true   # optional: open the timeline when the card loads
thumbnails: true      # optional: detection thumbnails above the timeline
name: Front door      # optional
```

Live video uses Home Assistant's own camera stream, so turn on **Share streams** in Sentinel (Settings → Live view & talk).
Recordings and pictures play through Home Assistant, so the browser never needs Sentinel's address or token.

## Layout

| Path | What |
| --- | --- |
| `ct/sentinel.sh` | Proxmox host installer |
| `sentinel/` | The server, web UI and in-container `install.sh` |
| `sentinel-app/` | Expo companion app (iOS / Android) |
| `CHANGELOG.md` | What changed in each version |

See `sentinel/README.md` and `sentinel-app/README.md` for details.
