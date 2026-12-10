# Sentinel companion app

A native iOS and Android app for Sentinel NVR, built with Expo SDK 58 and Expo Router.

- **Events:** a live-updating feed with thumbnails, AI descriptions, filters and infinite scroll. Opening an event shows its clip (native player, PiP), the snapshot, and a jump to the timeline.
- **Cameras:** a snapshot grid. Tap a camera for live view, the vertical timeline, PTZ and two-way talk. These screens are the Sentinel web UI embedded without its own navigation, so they always match the server.
- **Search:** natural-language AI search.
- **Notifications:** push in a second or two, even with the app closed. Rules are per phone: cameras, objects, zone-only, and quiet hours with exceptions. Tapping a notification opens the event.

## Build it

You need Node 20+, a free Expo account, and for iPhone an Apple Developer account ($99/yr). No local Xcode or Android Studio is required; EAS builds in the cloud.

```bash
cd sentinel-app
npm install
npx eas-cli@latest login
npx eas-cli@latest init          # creates the EAS project and writes extra.eas.projectId into app.json
```

1. In `app.json`, change `ios.bundleIdentifier` and `android.package` from `com.yourname.sentinel` to your own identifier.
2. **Android push:**
   1. Create a Firebase project and add an Android app with the same package name.
   2. Download `google-services.json` into this folder and add `"googleServicesFile": "./google-services.json"` under `android` in `app.json`.
   3. Upload an FCM V1 service-account key with `npx eas-cli@latest credentials`. Expo's FCM guide walks through it.
3. **iOS push:** EAS creates the APNs key for you on the first iOS build.
4. Build:
   ```bash
   npx eas-cli@latest build -p android --profile preview      # installable APK
   npx eas-cli@latest build -p ios --profile production       # then: npx eas-cli@latest submit -p ios  (TestFlight)
   ```
5. Open the app, enter your server (`192.168.1.20` or `https://nvr.example.com`) and sign in. The phone registers itself for notifications and appears under **Settings → Notifications** in the web UI.

**Remote access:** use an HTTPS URL (reverse proxy or Tailscale) so the app works away from home. Set `push.public_url` on the server too. Two-way talk needs HTTPS as well, because of the microphone permission in web views.

## Develop

```bash
npm run typecheck
npx expo start          # needs a development build (eas build --profile development); Expo Go lacks some native modules
```
