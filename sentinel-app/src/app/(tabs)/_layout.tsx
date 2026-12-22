import { Pressable } from "react-native";
import { router } from "expo-router";
import { Tabs } from "expo-router/js-tabs";
import { Ionicons } from "@expo/vector-icons";
import { C } from "../../lib/theme";
import { FloatingDock } from "../../lib/dock";

// Icon style C: outline normally, solid for the tab you're on.
type IconName = keyof typeof Ionicons.glyphMap;
const icon = (name: IconName) => ({ color, size, focused }: { color: any; size: number; focused: boolean }) =>
  <Ionicons name={(focused ? name : `${name}-outline`) as IconName} color={color as string} size={size} />;
export default function TabsLayout() {
  return (
    <Tabs tabBar={(props) => <FloatingDock {...props} />} screenOptions={{
      headerStyle: { backgroundColor: C.bar }, headerTintColor: C.text, headerShadowVisible: false, headerTitleStyle: { fontWeight: "700" },
      tabBarStyle: { backgroundColor: C.bar, borderTopColor: C.line }, tabBarActiveTintColor: C.accent, tabBarInactiveTintColor: C.muted,
      sceneStyle: { backgroundColor: C.bg },
    }}>
      <Tabs.Screen name="index" options={{ title: "Home", tabBarLabel: "Home", tabBarIcon: icon("home") }} />
      <Tabs.Screen name="cameras" options={{ title: "Cameras", tabBarIcon: icon("grid"),
        headerRight: () => (
          <Pressable onPress={() => router.push("/add-cameras")} hitSlop={8} accessibilityRole="button" accessibilityLabel="Add cameras"
            style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center", marginRight: 6 }}>
            <Ionicons name="add" size={28} color={C.text} />
          </Pressable>
        ) }} />
      <Tabs.Screen name="events" options={{ title: "Events", tabBarIcon: icon("notifications") }} />
      <Tabs.Screen name="search" options={{ title: "Search", tabBarIcon: icon("sparkles") }} />
      <Tabs.Screen name="settings" options={{ title: "Settings", headerShown: false, tabBarIcon: icon("settings") }} />
    </Tabs>
  );
}
