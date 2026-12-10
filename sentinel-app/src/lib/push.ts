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

/** Ask permission, get this phone's Expo push token and register it with Sentinel. */
export async function registerForPush(): Promise<string | null> {
  if (Platform.OS === "android") {
    await Notifications.setNotificationChannelAsync("events", {
      name: "Camera events", importance: Notifications.AndroidImportance.MAX, vibrationPattern: [0, 200, 120, 200],
      lightColor: C.accent, sound: "default", lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
    });
  }
  if (!Device.isDevice) return null; // simulators can't receive push
  let { status } = await Notifications.getPermissionsAsync();
  if (status !== "granted") ({ status } = await Notifications.requestPermissionsAsync());
  if (status !== "granted") return null;
  const projectId = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
  if (!projectId) throw new Error("Missing EAS projectId — run `npx eas-cli init` in the app folder first.");
  const token = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
  await api("api/push/register", { json: { token, name: Device.deviceName ?? "Phone", platform: `${Platform.OS} ${Device.osVersion ?? ""}`.trim() } });
  const s = getSession();
  if (s && s.pushToken !== token) await saveSession({ ...s, pushToken: token });
  return token;
}
