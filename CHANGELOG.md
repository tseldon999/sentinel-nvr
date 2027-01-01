# Changelog

Each Sentinel release, newest first. The version lives in `sentinel/VERSION`.

## 2.28.2 — 2027-01-01
- **Fix: Sentinel restarting every 30 seconds when the Intel GPU hangs.** A GPU hang makes Intel's OpenCL driver crash the whole process, and systemd restarted Sentinel straight back onto the same hung GPU, about 110 times an hour. Sentinel now remembers that: if the last run died on the GPU, or the GPU kept failing, detection runs on the CPU for 30 minutes (doubling on each repeat, at most a day) before the GPU is tried again. The compiled GPU kernel cache is also cleared, in case a bad cached kernel is what hangs it. A run that stays healthy for 15 minutes clears the record.
- When the GPU fails, every model (objects, packages, plates) moves off it, not just the one that hit the error.
- Settings → AI shows when detection is on the CPU because of the GPU, and until when.

## 2.28.1 — 2026-12-31
- **Security: video links only open what they were made for.** A link to part of a recording could be edited to show any other time on the same camera until it expired. The times are now part of the link's signature, so a changed link is refused.
- **Security: users can only make links to what they may open themselves.** Any signed-in user could ask for a link to any camera's clips, pictures or recordings, including cameras they aren't allowed to see. Links now follow the user's permissions and cameras, and last at most 7 days.
- Recording links made before this update stop working. Pictures in phone notifications and Home Assistant's media aren't affected.

## 2.28.0 — 2026-12-31
- **MCP server: use Sentinel from Claude and other AI apps.** At `/mcp` on Sentinel's own address, with nothing extra to install or run. 20 tools: look at a camera now or at a past moment, what happened (episodes, detections, search), video links, recording gaps, notifications, system health and the log; and Reolink controls, PTZ, detection and recording on/off, muting phone alerts, favourites.
  - **Signs in with an API token** (Settings → Account). A token can do what its user can do, on the cameras that user may see; tools the user isn't allowed to use aren't offered. For a look-only Claude, make a Viewer user and use a token from that account.
  - **Not possible through it:** deleting footage or detections, changing settings or users, restarting or updating Sentinel. Every change made through it is logged with the user's name.
  - Browser sign-ins and requests from other websites are refused. `mcp: {enabled: false}` in config.yml turns it off.
  - `mcp-extension/` holds a Claude Desktop extension that connects to Sentinel over the local network. Setup: see `sentinel/README.md`.

## 2.27.6 — 2026-12-30
- **TrackMix camera page: collapse or resize the zoom view.** A divider sits between the wide and zoom views. Tap it to hide the zoom view (a slim strip with a small picture, refreshed every 5 s, stays; tap it to show the zoom view again); drag it to size the zoom view, or all the way down to hide it. Arrow keys resize it from the keyboard. Remembered per camera on each device. While hidden, the zoom view's live stream stops to save data; the zoom lens keeps recording and detecting.

## 2.27.5 — 2026-12-29
- **Fix: adding or changing a camera could take every camera offline.** go2rtc refuses to update a running camera's main stream the usual way (it won't delete it, then won't add it again because it's still there), and Sentinel answered by restarting go2rtc. Twice the restarted go2rtc never worked again (every camera offline until Sentinel restarted: 43 minutes once), and the camera watchdog then rebooted cameras that were fine.
  - Streams are now updated with go2rtc's other method (PATCH) when the first is refused. If go2rtc still won't take a camera's streams, only that camera connects directly until go2rtc next restarts; go2rtc is never restarted for it.
  - go2rtc's own log (it writes to stdout, which was thrown away) now goes into Sentinel's log, so the reason it fails shows up.
  - Before go2rtc starts, any leftover instance holding its ports is stopped: a go2rtc that starts while its port is taken keeps running without its API, unusable.
  - If go2rtc stops answering for a minute, Sentinel restarts it; its run loop can no longer die on an error.
- **The camera watchdog doesn't reboot a camera when most other cameras have no video either** (the problem is on Sentinel's side then).

## 2.27.4 — 2026-12-29
- **Fix: Settings → Cameras → Scan network did nothing.** In 2.27.3 a new helper ended up under the scan's route, so the scan address called the helper instead of the scan. Every route is checked again against the previous release.

## 2.27.3 / app 1.17.2 — 2026-12-29
- **Dual-lens Reolink cameras (TrackMix) work like in the Reolink app: one camera, wide view on top, zoom lens below.**
  - **Adding:** a scan lists the TrackMix once, labelled "2 lenses", and adding it adds both lenses. A TrackMix that's already here with only its wide lens is offered as "Add zoom lens", which adds it to that same camera (its name, settings and history stay).
  - **Live:** one tile with both views stacked. Object chips count what either lens sees, without counting the same car twice.
  - **Camera page:** the wide view on top and the zoom lens right below, half the height each (side by side on a phone turned sideways). In playback both follow one timeline: seek, play, pause, skip and speed move them together, and the zoom view re-syncs if it drifts. Live view, detection boxes and picture fit apply to both.
  - **Events:** the timeline and detections list show both lenses' events, each marked with the lens that saw it ("Zoom lens").
  - **Under the hood** the zoom lens is recorded and watched on its own (`<id>_zoom`), with the parent's detection and notification settings, so Home Assistant also gets a camera for it. Its small stream for detection needs RTMP on in the camera (else its main stream is used). Its streams are always RTSP, since FLV addresses can't name the zoom lens.
  - **Settings → Cameras → (camera) → Video** shows the zoom lens's two streams, with Test buttons and a way to remove it.
- Passwords in Reolink FLV and snapshot addresses are hidden in the log, like RTSP ones.
- The hung-camera watchdog leaves a zoom lens to its parent (same device).

## 2.27.2 — 2026-12-28
- **Detection survives a GPU failure.** If the GPU stops running the model (OpenVINO's "CL_OUT_OF_RESOURCES", e.g. after a GPU reset), Sentinel compiles the model again, and if that doesn't help, carries on on the CPU instead of failing on every frame until a restart. The System page says when that happened.
- **Hung Reolink cameras are rebooted automatically.** A Reolink camera that sends no video for 5 minutes is rebooted over Reolink's own protocol, which still answers when the camera's web server and streams have hung (its web page returns 502 Bad Gateway). At most once an hour per camera; an NVR is never rebooted (it would take every camera down). Settings → Plugins → Reolink → Recovery turns it off or changes the 5 minutes.
- **Quieter log when detection fails:** one traceback, then a line a minute with a count, instead of a traceback for every frame of every camera.

## Home Assistant integration 1.3.1 — 2026-12-27
- **Fix: cameras, sensors and images unavailable after a reload on recent Home Assistant.** Each camera device was registered as "connected via" the Sentinel device with DeviceInfo's `via_device`, which recent Home Assistant rejects while adding entities ("deprecated `via_device` parameter; use `via_device_id`"), so most of a camera's entities weren't added. Camera devices are now linked to the Sentinel device by device id when the integration starts, which works on every version.

## Home Assistant integration 1.3.0 — 2026-12-27
- **Live Snapshot entity per camera** (e.g. `image.front_door_snapshot`): the camera's current frame as an image, for picture cards and notifications. It refreshes every 10 s while there's motion or a detection, straight away when something is detected, and once a minute when nothing is happening, so it stays current without filling Home Assistant's history. It's unavailable while the camera is offline. The picture comes from the detection stream (low resolution), the same as the camera entity's still.

## Home Assistant integration 1.2.0 — 2026-12-27
- **Snapshot entities per camera.** Each camera now has a **Last event** image (the picture of its latest detection) and one per object type it tracks: **Last person**, **Last car**, **Last dog**, **Last package** and so on, e.g. `image.front_door_last_person`. They update as soon as something is detected, refresh while the event goes on (Sentinel keeps picking a better frame), and carry the event's label, name, score, zones, start time and whether it's still going on as attributes. Use them in picture cards, or attach them to notifications from automations.

## 2.27.1 — 2026-12-27
- **Detection on the Intel GPU now installs on Debian 13.** Debian 13 doesn't package Intel's GPU compute driver (intel-opencl-icd), so 2.27.0 couldn't use the GPU and stayed on the CPU. The update now installs Intel's own build (compute-runtime 25.18 with graphics compiler 2.11.7, made for Ubuntu 24.04 and compatible with Debian 13) from Intel's GitHub releases, checked against pinned SHA-256 sums. Debian's own libigdgmm12 is kept when it is new enough, so VA-API isn't disturbed.
- **GPU video decoding no longer switches itself off.** Ordinary stream drops from the NVR ("Invalid data found when processing input", or no message at all) were mistaken for GPU failures and moved every camera to CPU decoding for good. Now only errors that actually mention the GPU count, and a camera that did fall back tries the GPU again after an hour.

## 2.27.0 — 2026-12-27
- **Much less CPU.**
  - **Detection runs on the Intel GPU.** When the LXC has the iGPU passed in (/dev/dri/renderD128), both the object model and the package model run on it through OpenVINO instead of on the CPU. Updating installs OpenVINO and Intel's GPU driver (intel-opencl-icd) by itself. If the GPU can't be used, detection falls back to the CPU on its own. The System page shows which one is in use, e.g. "GPU (OpenVINO, Intel(R) UHD Graphics 770)". Choose it under Settings → Detection → Run detection on (Automatic / Intel GPU / CPU).
  - **Motion that turns out to be nothing is checked less often.** Wind in trees, shadows and rain used to be run through the detector on every frame (5 a second per camera). With nothing being tracked, it's now checked twice a second; as soon as something is found, every frame is checked again ("Check motion with nothing tracked every", 0 = old behaviour).
  - **Package checks are smarter.** Instead of every 5 s all day (every 2 s during motion): every 30 s when quiet, every 5 s during motion, and once 3 s after the motion stops, which is when a parcel has just been left. Settings that were saved with their own numbers keep them.
  - **Video for detection is decoded on the GPU** whenever a GPU is passed in and no decode arguments are set (Settings → Recording → Hardware decoding still overrides it). Falls back to the CPU on its own if decoding fails.
  - On the CPU, detection uses at most half the LXC's cores (up to 4) and its threads no longer spin while waiting for the next frame.

## 2.26.3 — 2026-12-27
- **Old footage and events are deleted again.** If a storage number in Settings → Storage was left empty (keep footage, keep events, free space, segment length, before/after capture), the empty value was saved as nothing. Housekeeping then failed with "unsupported operand type(s) for *: 'NoneType' and 'int'" when removing old recordings, removing old events and tidying folders, so nothing old was deleted. An empty or invalid value now means the default, and the boxes show that default when empty.
- **Record as much as possible.** "Keep 24/7 footage" set to 0 (the new default) means no age limit: Sentinel records until free space drops to the buffer, then overwrites the oldest footage first. The default buffer is now 50 GB (was 20). A camera's own "Keep footage for" also accepts 0, and "Keep events" 0 keeps events forever. Timeline previews are removed along with the footage they belong to. The System page reads "Keeps: Until full".

## 2.26.2 — 2026-12-25 (app 1.17.1)
- **Episode rows line up.** Each episode shows one picture of a fixed size, with a faint stack edge behind it and a clip count when it holds several clips, in the app's Episodes tab and in the Episodes page list. The overlapping thumbnails no longer run into the text.
- **Shorter automatic summaries.** Instead of a run of "dog on Backyard at 10:00:57 AM; …", an episode without an AI summary reads e.g. "5 sightings: dog (4), person (1)", plus "Front Door → Garage" when it crosses cameras; a single sighting reads "Dog seen on Backyard at 8:46:06 AM."
- **Episodes page on a phone:** proper side margins, rounded player, the timeline no longer cut off, and the page scrolls as one (player, story, then the list).

## 2.26.1 — 2026-12-25
- **Episodes follow the story properly.**
  - **Only related things are joined.** People, vehicles and packages can be one story (someone parks, walks up, leaves a parcel); animals only join animals. Several episodes can run at once, so a dog in the garden while a car passes the street are two episodes instead of one muddle. Before, anything on any camera within 45 seconds was glued onto the latest episode.
  - **The video edit goes back to a camera.** It always shows the camera that most recently started seeing something, and returns to one that is still seeing something when that stops, so "walks up (Driveway) → rings (Front Door) → leaves (Driveway)" plays in that order. Before, once it cut away from a camera it never came back, and the end of the visit was missing.
  - **Packages and parked cars count only for their arrival** (their first 15 seconds), so they no longer hold an episode open, glue later visits onto it, or end the edit with minutes of a still picture.
  - **The same events always make the same episode**, whether you open the day list, an episode from a notification, or a visit that crosses midnight (grouping now starts from a quiet moment before the time asked about). Written summaries stay attached to their episode for the same reason.
  - Episodes can now run up to 30 minutes of continuous activity (was 15) before a new one starts.

## 2.26.0 / app 1.17.0 — 2026-12-24
- **Update the phone app from inside the app.** Settings › This phone › **App updates** shows the installed version, checks for a newer build, and downloads and installs it: the app hands the download to Android's installer, which asks you to confirm (the first time, Android may ask you to allow installs from Sentinel). You stay signed in. The app also checks on its own when it opens, every few hours (can be turned off), and shows an "App update ready" banner at the top of Settings when there is one.
- **The app never shows or contacts where it's published.** It asks your Sentinel server (`GET /api/app/update`), and Sentinel fetches the newest build and hands it to the phone (`GET /api/app/apk`), keeping just the newest one under storage/app-updates so the next phone gets it straight away. Any signed-in user can update their own app. The app's notification setup warning now points to App updates, and Sentinel's Updates page inside the app no longer names the repository or shows the install command (the browser still does).
- App 1.17.0 also brings the see-through dock and search bars from 2.25.2. Phones on 1.16.0 or older need this one update the usual way; after that, updates come through the app.

## 2.25.2 — 2026-12-24
- **Camera page: the stream's quality shows top right of the picture**, as a simple label (4K, 2K, 1080p, 720p, 480p…) read from the video itself. Tap it to pick the stream: Auto (picks for your screen and connection), High (full-quality main stream) or Low (smaller sub stream, saves data); the choice is remembered per camera. Recordings always play in full quality, so a change made during playback applies when you go back to live. In the app it sits below the bell and ⋯ while they're showing. The "Name and live label" view setting now hides it too.
- **Timeline: the date moved to the left**, so it no longer sits against the round back-to-live button.
- **Browser: rewind 10, play/pause and forward 10 sit on the picture during playback**, like the app. They show while the mouse is over the picture and fade after a couple of idle seconds; playback speed stays in the bar under the video.
- **Phone app (next app build): see-through around the dock and the search bars.** The floating dock, the Home search bar (with the dashboard tabs) and the Search tab's bar now float over the page, so it shows around them as you scroll; each tab's list ends with room to scroll its last item clear of the dock. The app version is bumped with the next build.

## app 1.16.0 — 2026-12-22
- **Phone app: pick your own dock shortcuts.** Settings › This phone › Dock (or long-press the dock) shows a live preview and lets you choose what's in the dock: the app's tabs, Sentinel pages (Recordings, Episodes, Detections, Faces, System), any camera (opens its live view) and app screens (Add cameras, Alerts). Up to 6 shortcuts; arrows reorder them and − removes one. Settings always stays, so you can always change the dock. Labels can be shown always, only for the tab you're on, or never. Reset dock brings back Home, Cameras, Events, Search and Settings. Kept on this phone; no server change.

## 2.25.1 — 2026-12-22
- **Fixed: storage and recordings-by-camera figures stayed empty** (System page: dashes or 0 B for every camera in the Storage card and the Cameras table; System widget: 0 B free). The once-a-minute housekeeping filled them in only at its very end, so a single stray file in the recordings folder, or a missing previews folder, made the whole pass fail every minute before it got there. The figures are now worked out first and again at the end, each housekeeping step (old recordings, disk space, old events, tidying folders) runs on its own so one failure doesn't stop the rest, the folder tidy skips anything that isn't a folder, and a failure is logged once with what went wrong.

## app 1.15.0 — 2026-12-22
- **Phone app: the bottom toolbar is a floating dock.** A rounded bar inset from the screen edges, with a shadow, and the tab you're on in a rose pill with its label in bold (matching the web interface's rail). It takes its own space at the bottom, so lists end above it rather than behind it, and it gets out of the way while the keyboard is open. No server change.

## 2.25.0 / app 1.14.0 — 2026-12-22
- **Phone app: playback controls sit on the video and fade away.** Rewind 10, play/pause and forward 10 (with the seconds shown in the buttons) are in the middle of the picture; the bell and ⋯ are top right, sound and full screen bottom right, playback speed bottom left. The row of buttons under the video is gone, so the timeline gets that space. The controls fade 1.5 s after play or pause and after a few idle seconds; tap the picture to bring them back. Double-tap the left or right side of the video to jump 10 s back or forward; keep tapping to add up (−20 s, −30 s…). The browser layout is unchanged.
- **Phone app: pinch to zoom the timeline.** The zoom slider is gone; spread two fingers to zoom in, pinch to zoom out. A label ("30 seconds per line") shows the scale while you zoom, and the zoom is remembered. In the browser, Ctrl + scroll / trackpad pinch shows the same label, and the slider stays.
- **Notifications per camera.** Settings → Notifications now lists every camera with a one-line summary and an on/off switch. Tap one for its own page: which objects and zones, anyone / strangers / known people, urgent / sound / silent, picture, AI description, quiet hours, the wait between notifications, loitering and package-picked-up alerts. Changes save as you tap and no longer restart the camera's video (new `PUT /api/settings/cameras/{id}/notify`). A bell on the camera page (and in the browser toolbar) opens that camera's page.
- **On this phone only**: mute a camera on just your phone, or snooze it for 1 hour, 8 hours or until tomorrow, from that camera's notification page in the app (needs app 1.14.0, which tells the page which phone it's on). Phones keep a new `muted` filter.

## 2.24.0 / app 1.13.0 — 2026-12-20
- **Settings in the phone app scroll again.** Since 2.23.0 every settings page in the app was cut off at the bottom of the screen: the page still told its frame not to scroll (the desktop layout scrolls an inner card instead), and the new Android-style layout had turned that inner scrolling off. In the app the page itself now scrolls; the browser is unchanged.
- **New Settings → Network & remote access** (also in the app's Settings list): the HTTP and HTTPS ports, trusted reverse-proxy addresses, and your own certificate if you have one. A **This connection** check shows how the page reached Sentinel (HTTPS or not, through which proxy, and the visitor's address as Sentinel sees it) and warns when a proxy's headers arrive from an address that isn't trusted. Step-by-step notes for Nginx Proxy Manager, Caddy and Traefik are on the page.
- **Reverse proxies handled properly.** Sentinel now applies X-Forwarded-Proto / X-Forwarded-For / X-Real-IP / CF-Connecting-IP itself, only from the addresses in `server.trusted_proxies` (single addresses or ranges like `192.168.1.0/24`; uvicorn's own handling only trusted this machine). Sign-in throttling, logs and Secure cookies all see the real visitor and HTTPS.
- Saving Network settings checks the values first, so a typo can't leave Sentinel unreachable (ports 1–65535, HTTP and HTTPS different, proxy entries must be addresses, certificate files must exist).
- **Phone notifications no longer need Expo.** Android phones now register their own Firebase address, and Sentinel sends to Firebase directly, signed with your Firebase service-account key: upload it under **Settings → Notifications → Firebase** (Firebase console → Project settings → Service accounts → Generate new private key). Sentinel checks the key with Google as soon as it's uploaded, keeps it next to config.yml readable by root only, and "Send test" now shows the real error if a notification can't be sent. Pictures, sounds, channels and tapping to open the event work as before; phones Firebase no longer knows about are removed. The app build still needs the `GOOGLE_SERVICES_JSON` secret; `EXPO_PROJECT_ID` is now optional (iOS only). Phones registered through Expo by older builds keep working through Expo.
- Settings in the app: buttons (Save, Download backup, Check again…) now line up with the text instead of sitting against the left edge of the screen.

## 2.23.0 / app 1.12.0 — 2026-12-20
- **Android-style Settings in the phone app.** The Settings tab is a native Android settings list: large title, search (matches words inside each section too), rose section headers, and rows with a live summary (cameras online, storage free, detector speed, MQTT connected, version). Admin pages show only for users allowed to use them; Sign out and "Open full interface" are at the bottom.
- **Every option from the web interface is in the app.** Each section opens Sentinel's own settings page shown as Android preferences: the setting's name with its current value underneath, switches on the right, a radio-list dialog for choices and a text dialog for text and numbers (with a slider for 0–1 scores). Changes still go through Discard / Save changes, shown as a floating bar. Cameras and Logs are laid out as phone lists, and the camera editor gets Android tabs. New options added to Sentinel appear in the app without an app update.
- **App lock** and **Notifications on this phone** are now their own native screens with Android switches, choice dialogs and chips.
- **Dashboard: new System and Today cards** (app). System shows gauges for CPU, memory, storage and detector speed, a health badge ("All good", or what's wrong), and chips for cameras online, live events and uptime, naming any offline camera. Today shows a tile per kind (people, vehicles, animals, packages) over a bar chart of the period, coloured by kind. Both work at half width.
- Fixed: in app Settings, a change made in a dialog now always brings up the save bar, and an open dialog closes when you leave the page.

## 2.22.1 — 2026-12-20
- **Phone app, camera page**: the Timeline / Detections / Controls tabs now sit right under the video controls, with the timeline's zoom slider below them, directly above the timeline it zooms. The slider only shows on the Timeline tab (it was already hidden on Controls), so the tab bar no longer moves when you switch tabs. The browser layout is unchanged.

## 2.22.0 / app 1.11.0 — 2026-12-19
- **Adding cameras in the phone app, redone.** A **+** on the Cameras tab (and an Add cameras button when there are none) opens a native screen that starts scanning straight away with your saved camera login (`CAM_PASSWORD` in sentinel.env), so there's nothing to type. Cameras are listed with a live thumbnail and what they can do (resolution, PTZ, talk, doorbell), grouped by NVR or "On your network". Ones already in Sentinel show as Added; everything new is pre-ticked, and one button adds them all. It only asks for a login when there's no saved password or the cameras refuse it.
- **Name and place them** (optional, right after adding): rename each camera, pick where it is (Front, Back, Side, Garage, Inside, or your existing groups), choose whether they record around the clock, and optionally notify only about people.
- **Not listed? Add by IP address**: type one address (or tap one seen nearby that couldn't be added); Sentinel works out the model, streams, PTZ and talk, shows a live picture, and adds it. A Reolink NVR's address lists its channels to pick from.
- New `POST /api/discover/quick` (needs the Change settings permission): the scan above, plus a re-read of any Reolink NVR Sentinel already records from, even on another subnet. The Cameras tab now refreshes when you come back to it.
- Needs the new app build (1.11.0) for the phone screens.

## 2.21.3 — 2026-12-19
- **Security: the admin password no longer shows in the update log.** install.sh used to end with "Login: admin / <password>", and because updates from the web UI run install.sh, that line landed in the update log under Settings → System. Now the password is only printed on a brand-new install in a terminal; updates say where it's kept instead. This update also scrubs it from the existing log, makes the log root-only, and the log shown in the UI hides any password lines.
- **Security: wrong-password throttling.** After 5 wrong passwords from one address, that address has to wait 30 s, doubling with each further miss up to 15 minutes (a correct sign-in clears it). It covers the login page and HTTP basic auth, which had no limit at all before. Failed sign-ins are logged with the address and username. Behind a reverse proxy or tunnel, add its address to `server.trusted_proxies` (this machine is trusted by default) so the real caller's address is used.
- Security headers on every response (`X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, so a `?token=` link is never passed on to other sites), and the phone app's sign-in cookie is marked Secure over HTTPS.

## 2.21.2 / app 1.10.0 — 2026-12-19
- **Phone app, camera page**: no more scrolling to reach the controls. The picture is back to a normal widescreen size on phones (2.21.1 had stretched it), and the Controls tab sizes itself to the space it has: a bigger talk button on top, then the pad, zoom slider, preset and speed, spread to fill the screen.
- **Fullscreen PTZ**: on PTZ cameras the controls appear over the picture automatically in fullscreen: zoom slider on the left (drag up to zoom in), pad on the right, both see-through. Upright, they sit at the bottom within thumb reach.
- **Phone turned sideways** (app): goes straight to the fullscreen view with the PTZ controls; turn it back upright for the timeline and Controls tab.
- **Talk in landscape** (app): a see-through red talk button in the lower right corner, solid while held. Shown for any camera with talk.
- **Haptics**: talk buttons buzz the moment you press them and tick when you let go. Needs app 1.10.0; older apps fall back to the page's own vibration where the phone allows it.
- Fullscreen falls back to filling the screen with CSS where a web view can't go truly fullscreen.

## 2.21.1 — 2026-12-17
- **Camera page, timeline**: the Find tab is gone (AI search is the button at the top of the rail). The date button beside the zoom slider is gone too, since the day chip on the timeline already opens the calendar; the zoom slider now fills the header.
- **Camera page, under the picture**: the Recordings and Cameras tabs are removed, so the picture uses the full height. The space under it now holds only the pan, tilt & zoom controls, opened and closed with the PTZ button (or the card's X). Cameras without PTZ show no PTZ button and no controls.
- **PTZ controls**: centred pad with the speed button beside it, zoom as a slider under the pad (drag further to zoom faster, let go to stop; it springs back to the middle), saved positions as chips below. The phone app's Controls tab uses the same slider.

## 2.21.0 — 2026-12-17
- **New Android-style look for the web app** (the approved "Sentinel web app, in the same Android style" design). Roboto type, warm dark surfaces with no outlines or glows, rounder cards (24 px), and tonal highlights taken from your accent colour, so a custom accent still works. A matching light theme.
- **Navigation rail with labels**: each destination shows its name under the icon, and the active one sits in a pill. AI search is the large button at the top of the rail (it replaces the owl logo there). Settings now has its own spot at the bottom, under System. "Show menu labels" in the account menu still gives a wide rail.
- **Top bar**: a filled, rounded search bar, and the account, detections and update chips are filled the same way.
- **Settings sits in the page** instead of a pop-up over it: a menu card and a page card beside the rail, with the rail and top bar still showing. Esc or the close button goes back to where you were. Grouped settings are tonal cards; switches, selects, segmented buttons, chips and buttons follow the Android (Material 3) style.
- **Home** greets you by name. **Camera page**: round tonal tool buttons, Recordings / Cameras as chips, and timeline times in the UI font.
- **Phones**: the bottom bar shows labels too; System and Settings move to the account menu there.
- Saved themes still using the old 18 px corner default move to the new 24 px default once. "System" font is now Roboto (falls back to the device font when offline).

## 2.18.0 — 2026-12-13
- **One shared connection per Reolink NVR / camera.** Before, Sentinel logged in to the same NVR three times (its own HTTP client, a second one for PTZ, and reolink_aio), each with its own retries and up to 4 requests at once. That filled the NVR's few login sessions and overloaded its web server (HTTP 502, its own web page failing to log in). Now everything (controls, PTZ, chimes, snapshots, codec checks, talk) goes through one reolink_aio connection per device: one HTTP login and one Reolink-protocol login, HTTP requests one at a time, big batches split at 35 commands, commands that hang the firmware skipped, and Reolink's protocol used when the web API refuses a command.
- **Connected at startup.** The NVR's capability scan runs once in the background a few seconds after Sentinel starts (and every 6 hours), instead of inside the first button press, and no longer every 10 minutes.
- **Push events from the NVR.** Sentinel subscribes to the NVR's events over port 9000. Control states (lights, siren, IR, PTZ…) are re-read only when the NVR says something changed, or every 5 minutes, instead of every 30 seconds while a page is open.
- **Doorbell presses**: a Reolink doorbell press is now a "doorbell" notification (with phone push, and a Doorbell filter in Notifications) and is published to MQTT as `<prefix>/<camera>/doorbell`. The NVR's own AI detections are sent to open pages as `reolink_event` messages.
- **PTZ**: moves and Stop go over Reolink's protocol, so a Stop never waits behind another request (falls back to the HTTP API if the device refuses).
- **Two-way talk through the NVR**: the "NVRs don't pass talk through" message was wrong for newer NVRs. Talk through the NVR is tried, and when the NVR says no, the message names the NVR hardware versions that do and don't support it.
- **Settings → Plugins → Reolink → Connections** (with "Directly" selected): each NVR/camera connection with its state (Connected, Web API not working, Not reachable, Login rejected), model, firmware, push events and which cameras use it.
- Clean shutdown stops push events and logs out of every device, so restarts don't leave sessions open on the NVR for an hour.
- New API: `GET /api/plugins/reolink/devices`. `GET /api/cameras/{id}/reolink` includes `events` (the NVR's latest motion / AI / doorbell state for that channel).

## 2.17.0 — 2026-12-13
- **Detections today** in the top bar: an eye and a number, counted from local midnight. Hover for the breakdown (people, vehicles, animals, packages); click for Detections. Updates as new detections come in, and resets at midnight. Only shown to accounts that can see recordings, and only counts their cameras.
- **Home Assistant button** in the dock now opens Home Assistant in a new tab. Set the address in Settings → MQTT & Home Assistant → Home Assistant; left empty, the Reolink plugin's Home Assistant address is used. With no address it opens the MQTT settings as before.
- New API: `GET /api/events/stats?after=…`; `/api/ha/status` includes `url`. New setting `mqtt.ha_url`.

## 2.16.0 — 2026-12-13
- **Camera page, Recordings**: shows only the day the timeline is on, with the date, a count, previous/next day arrows and a calendar button. It follows the calendar, the arrows, and scrolling the timeline past midnight.
- **Calendar fix**: pop-overs measured themselves before their content was drawn, so the calendar could open running off the bottom of the screen with its days out of reach. Pop-overs now re-position as they fill in, and open above the button when there's no room below. Clearer hover and press states on days.
- **Scroll bars**: a thin overlay bar in the app's colours appears only while something scrolls and fades out a second later. Takes no space; drag it with a mouse; indicator-only on touch screens.
- **Version chip** moved to the bottom-left corner under the dock (a dot shows when an update is out). The "Update to vX" chip stays in the top bar; its label no longer overlaps (the text was being written into the icon).
- **Reolink plugin settings**: the camera × entity table is replaced by a card per camera with a tile per control (icon, matched entity, On/Off/Unavailable). Click a tile to pick Automatic, None, or any entity from a searchable menu.
- **Camera controls through Home Assistant**: shows Home Assistant's "unavailable" warning, hides Restart (not possible through HA), the footer says "Through Home Assistant", and Details lists the entities instead of asking the NVR. Refresh button has a refresh icon.
- **Home Assistant in the dock**: an icon at the bottom of the dock while Home Assistant is connected (MQTT up and HA not offline, or its API answering for the Reolink plugin); hidden otherwise. Tooltip says how it's connected.
- New API: `GET /api/ha/status`; `/api/status` includes `ha`.
- Dock no longer runs past the bottom of short windows; it scrolls instead.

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
