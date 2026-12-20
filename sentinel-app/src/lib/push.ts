import * as Notifications from "expo-notifications";
import * as Device from "expo-device";
import Constants from "expo-constants";
import { Platform } from "react-native";
import { api, getSession, saveSession } from "./api";
import { C } from "./theme";

// Show notifications as banners even while the app is open.
Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
});

/** The app build is missing the Expo project ID or Firebase config (set as GitHub secrets for the build). */
export class PushSetupError extends Error { setup = true; }

/** Ask permission, get this phone's Expo push token and register it with Sentinel. */
export async function registerForPush(): Promise<string | null> {
  if (Platform.OS === "android") {
    await Notifications.setNotificationChannelAsync("events", {
      name: "Camera events", importance: Notifications.AndroidImportance.MAX, vibrationPattern: [0, 200, 120, 200],
      lightColor: C.accent, sound: "default", lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
    });
    await Notifications.setNotificationChannelAsync("urgent", {
      name: "Urgent camera events", importance: Notifications.AndroidImportance.MAX, vibrationPattern: [0, 400, 150, 400, 150, 400],
      lightColor: C.accent, sound: "default", bypassDnd: true, lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
    });
    await Notifications.setNotificationChannelAsync("events-quiet", {
      name: "Quiet camera events", importance: Notifications.AndroidImportance.DEFAULT, sound: null,
      lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
    });
    await Notifications.setNotificationChannelAsync("system", {
      name: "Camera and system alerts", importance: Notifications.AndroidImportance.HIGH, sound: "default",
      lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
    });
  }
  // Buttons under each camera notification.
  await Notifications.setNotificationCategoryAsync("event", [
    { identifier: "view", buttonTitle: "View", options: { opensAppToForeground: true } },
    { identifier: "live", buttonTitle: "Live", options: { opensAppToForeground: true } },
    { identifier: "snooze", buttonTitle: "Snooze 1 h", options: { opensAppToForeground: false } },
  ]).catch(() => {});
  if (!Device.isDevice) return null; // simulators can't receive push
  let { status } = await Notifications.getPermissionsAsync();
  if (status !== "granted") ({ status } = await Notifications.requestPermissionsAsync());
  if (status !== "granted") return null;
  let token: string;
  try {
    if (Platform.OS === "android") {
      // Android: the phone's own Firebase address. Sentinel sends to Firebase directly with its service-account key,
      // so no Expo account or project is involved; the build only needs google-services.json.
      token = "fcm:" + String((await Notifications.getDevicePushTokenAsync()).data);
    } else {
      const projectId = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
      if (!projectId) throw new PushSetupError("This copy of the app was built without an Expo project ID, so it can't receive notifications yet.");
      token = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
    }
  } catch (e: any) {
    if (e instanceof PushSetupError) throw e;
    const m = String(e?.message ?? e);
    if (/firebase|FCM|google-services|FirebaseApp|SERVICE_NOT_AVAILABLE|MISSING_INSTANCEID/i.test(m))
      throw new PushSetupError("This copy of the app was built without Firebase, which Android needs for notifications.");
    throw new Error(`Couldn't get a notification address: ${m}`);
  }
  await api("api/push/register", { json: { token, name: Device.deviceName ?? "Phone", platform: `${Platform.OS} ${Device.osVersion ?? ""}`.trim(), base_url: getSession()?.server ?? "" } });
  const s = getSession();
  if (s && s.pushToken !== token) await saveSession({ ...s, pushToken: token });
  return token;
}

/** "Snooze 1 h" from a notification: stop that camera's notifications to this phone for an hour. */
export async function snoozeCamera(camera: string, minutes = 60) {
  const t = getSession()?.pushToken;
  if (t && camera) await api("api/push/snooze", { json: { token: t, camera, minutes } });
}
