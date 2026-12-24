import { useEffect, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { Stack, router } from "expo-router";
import { StatusBar } from "expo-status-bar";
import * as Notifications from "expo-notifications";
import { loadSession, onSession, Session } from "../lib/api";
import { registerForPush, snoozeCamera } from "../lib/push";
import { C } from "../lib/theme";
import { LockGate } from "../lib/lock";
import { AppState } from "react-native";
import { loadUpdatePrefs, maybeCheck } from "../lib/appUpdate";

export default function RootLayout() {
  const [ready, setReady] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const response = Notifications.useLastNotificationResponse();

  useEffect(() => {
    loadSession().then((s) => { setSession(s); setReady(true); if (s) registerForPush().catch(() => {}); });
    return onSession(setSession);
  }, []);

  // App updates: look now and then (Settings → App updates can turn this off).
  useEffect(() => {
    if (!session) return;
    loadUpdatePrefs().then(() => maybeCheck());
    const sub = AppState.addEventListener("change", (st) => { if (st === "active") maybeCheck(); });
    return () => sub.remove();
  }, [session]);

  // Tapping a notification opens that event; its buttons open live view or snooze the camera.
  useEffect(() => {
    if (!ready || !session || !response) return;
    const data = response.notification.request.content.data || {};
    const action = response.actionIdentifier;
    if (action === "snooze") { snoozeCamera(String(data.camera ?? "")).catch(() => {}); return; }
    if (action === "live" && typeof data.camera === "string") { router.push({ pathname: "/camera/[id]", params: { id: data.camera } }); return; }
    if (typeof data.event_id === "string") router.push({ pathname: "/event/[id]", params: { id: data.event_id } });
    else if (typeof data.camera === "string") router.push({ pathname: "/camera/[id]", params: { id: data.camera } });
  }, [response, ready, session]);

  if (!ready) return <View style={{ flex: 1, backgroundColor: C.bg, justifyContent: "center" }}><ActivityIndicator color={C.accent} /></View>;
  return (
    <LockGate active={!!session}>
      <StatusBar style="light" />
      <Stack screenOptions={{ headerStyle: { backgroundColor: C.bar }, headerTintColor: C.text, contentStyle: { backgroundColor: C.bg }, headerShadowVisible: false }}>
        <Stack.Protected guard={!!session}>
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          <Stack.Screen name="event/[id]" options={{ title: "Event" }} />
          <Stack.Screen name="camera/[id]" options={{ title: "", headerTransparent: false }} />
          <Stack.Screen name="add-cameras" options={{ presentation: "modal", headerShown: false }} />
          <Stack.Screen name="add-camera-ip" options={{ headerShown: false }} />
          <Stack.Screen name="settings-lock" options={{ title: "App lock" }} />
          <Stack.Screen name="settings-phone" options={{ title: "Notifications on this phone" }} />
          <Stack.Screen name="settings-dock" options={{ title: "Dock" }} />
          <Stack.Screen name="app-update" options={{ title: "App updates" }} />
        </Stack.Protected>
        <Stack.Protected guard={!session}>
          <Stack.Screen name="login" options={{ headerShown: false }} />
        </Stack.Protected>
      </Stack>
    </LockGate>
  );
}
