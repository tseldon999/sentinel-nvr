import { Tabs } from "expo-router/js-tabs";
import { Ionicons } from "@expo/vector-icons";
import { C } from "../../lib/theme";

const icon = (name: keyof typeof Ionicons.glyphMap) => ({ color, size }: { color: any; size: number }) => <Ionicons name={name} color={color as string} size={size} />;
export default function TabsLayout() {
  return (
    <Tabs screenOptions={{
      headerStyle: { backgroundColor: C.bar }, headerTintColor: C.text, headerShadowVisible: false, headerTitleStyle: { fontWeight: "700" },
      tabBarStyle: { backgroundColor: C.bar, borderTopColor: C.line }, tabBarActiveTintColor: C.accent, tabBarInactiveTintColor: C.muted,
      sceneStyle: { backgroundColor: C.bg },
    }}>
      <Tabs.Screen name="index" options={{ title: "Home", tabBarLabel: "Home", tabBarIcon: icon("home") }} />
      <Tabs.Screen name="cameras" options={{ title: "Cameras", tabBarIcon: icon("grid") }} />
      <Tabs.Screen name="events" options={{ title: "Events", tabBarIcon: icon("notifications") }} />
      <Tabs.Screen name="search" options={{ title: "Search", tabBarIcon: icon("sparkles") }} />
      <Tabs.Screen name="settings" options={{ title: "Settings", tabBarIcon: icon("settings") }} />
    </Tabs>
  );
}
