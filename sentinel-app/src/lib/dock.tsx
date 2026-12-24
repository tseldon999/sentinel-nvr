import { useEffect, useState } from "react";
import { Keyboard, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import type { BottomTabBarProps } from "expo-router/js-tabs";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { router } from "expo-router";
import { DockItem, DockLabels, openShortcut, useDockPrefs } from "./dockPrefs";
import { C } from "./theme";

/** The app's bottom navigation as a floating dock: a rounded bar inset from the screen edges, the current tab in a
 *  rose pill. It holds the shortcuts you picked (Settings › This phone › Dock, or long-press the dock). It floats over
 *  the screens: the space around it is see-through, and each tab's list pads its end with useDockSpace() so the last
 *  item can still scroll clear of it. */
export function FloatingDock({ state, emitter, navigateToTab, insets }: BottomTabBarProps) {
  const prefs = useDockPrefs();
  const [kb, setKb] = useState(false);
  useEffect(() => {
    const a = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow", () => setKb(true));
    const b = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide", () => setKb(false));
    return () => { a.remove(); b.remove(); };
  }, []);
  if (kb) return null;  // out of the way while typing
  const current = state.routes[state.index]?.name;
  const press = (it: DockItem) => {
    if (!it.id.startsWith("tab:")) return openShortcut(it);
    const route = state.routes.find((r) => r.name === it.id.slice(4));
    if (!route) return;
    const ev = emitter.emit({ type: "tabPress", target: route.key, canPreventDefault: true });
    if (route.name !== current && !ev.defaultPrevented) navigateToTab(route.key);
  };
  return (
    <View pointerEvents="box-none" style={[d.wrap, { paddingBottom: Math.max(insets.bottom, 10) + 6 }]}>
      <DockBar items={prefs.items} labels={prefs.labels} current={`tab:${current}`} onPress={press} onLongPress={() => router.push("/settings-dock")} />
    </View>
  );
}

/** How much room the floating dock takes at the bottom of the screen, plus a little air: pad scroll lists by this. */
export function useDockSpace() {
  const insets = useSafeAreaInsets();
  return Math.max(insets.bottom, 10) + 6 + 72 + 6 + 14;
}

/** The bar itself; also used for the live preview on the Dock settings screen. */
export function DockBar({ items, labels, current, onPress, onLongPress }:
  { items: DockItem[]; labels: DockLabels; current: string; onPress?: (it: DockItem) => void; onLongPress?: () => void }) {
  const many = items.length >= 6;
  return (
    <View style={d.dock}>
      {items.map((it) => {
        const on = it.id === current;
        const showLabel = labels === "all" || (labels === "active" && on);
        return (
          <Pressable key={it.id} onPress={() => onPress?.(it)} onLongPress={onLongPress} disabled={!onPress} delayLongPress={450}
            accessibilityRole={it.id.startsWith("tab:") ? "tab" : "button"} accessibilityState={{ selected: on }} accessibilityLabel={it.title} style={d.item} hitSlop={4}>
            <View style={[d.pill, many && { width: 48 }, on && d.pillOn]}>
              <Ionicons name={(on ? it.icon : `${it.icon}-outline`) as any} size={22} color={on ? "#ffd9de" : C.muted} />
            </View>
            {showLabel && <Text style={[d.label, on && d.labelOn]} numberOfLines={1}>{it.title}</Text>}
          </Pressable>
        );
      })}
    </View>
  );
}

const d = StyleSheet.create({
  wrap: { position: "absolute", left: 0, right: 0, bottom: 0, backgroundColor: "transparent", paddingHorizontal: 16, paddingTop: 6 },
  dock: { flexDirection: "row", alignItems: "center", height: 72, borderRadius: 36, backgroundColor: C.panel, paddingHorizontal: 6,
    borderWidth: StyleSheet.hairlineWidth, borderColor: "#ffffff14",
    shadowColor: "#000", shadowOpacity: 0.5, shadowRadius: 16, shadowOffset: { width: 0, height: 6 }, elevation: 10 },
  item: { flex: 1, alignItems: "center", justifyContent: "center", gap: 4, height: 72, minWidth: 0 },
  pill: { width: 56, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center" },
  pillOn: { backgroundColor: "#4a1f28" },
  label: { color: C.muted, fontSize: 11.5, fontWeight: "500", maxWidth: "100%", paddingHorizontal: 2 },
  labelOn: { color: C.text, fontWeight: "700" },
});
