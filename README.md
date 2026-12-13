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

## Layout

| Path | What |
| --- | --- |
| `ct/sentinel.sh` | Proxmox host installer |
| `sentinel/` | The server, web UI and in-container `install.sh` |
| `sentinel-app/` | Expo companion app (iOS / Android) |
| `CHANGELOG.md` | What changed in each version |

See `sentinel/README.md` and `sentinel-app/README.md` for details.
