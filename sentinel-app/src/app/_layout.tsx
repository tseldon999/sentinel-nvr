import { useEffect, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { Stack, router } from "expo-router";
import { StatusBar } from "expo-status-bar";
import * as Notifications from "expo-notifications";
import { loadSession, onSession, Session } from "../lib/api";
import { registerForPush } from "../lib/push";
import { C } from "../lib/theme";
import { LockGate } from "../lib/lock";

export default function RootLayout() {
  const [ready, setReady] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const response = Notifications.useLastNotificationResponse();

  useEffect(() => {
    loadSession().then((s) => { setSession(s); setReady(true); if (s) registerForPush().catch(() => {}); });
    return onSession(setSession);
  }, []);

  // Tapping a notification opens that event.
  useEffect(() => {
    const id = response?.notification.request.content.data?.event_id;
    if (ready && session && typeof id === "string") router.push({ pathname: "/event/[id]", params: { id } });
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
        </Stack.Protected>
        <Stack.Protected guard={!session}>
          <Stack.Screen name="login" options={{ headerShown: false }} />
        </Stack.Protected>
      </Stack>
    </LockGate>
  );
}
