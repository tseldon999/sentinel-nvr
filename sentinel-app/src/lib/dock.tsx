import { useEffect, useState } from "react";
import { Keyboard, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import type { BottomTabBarProps } from "expo-router/js-tabs";
import { C } from "./theme";

/** The app's bottom navigation as a floating dock: a rounded bar inset from the screen edges, the current tab in a
 *  rose pill. It sits in the layout (not over the screens), so nothing scrolls out of reach behind it. */
export function FloatingDock({ state, descriptors, emitter, navigateToTab, insets }: BottomTabBarProps) {
  const [kb, setKb] = useState(false);
  useEffect(() => {
    const a = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow", () => setKb(true));
    const b = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide", () => setKb(false));
    return () => { a.remove(); b.remove(); };
  }, []);
  if (kb) return null;  // out of the way while typing
  return (
    <View style={[d.wrap, { paddingBottom: Math.max(insets.bottom, 10) + 6 }]}>
      <View style={d.dock}>
        {state.routes.map((route, i) => {
          const { options } = descriptors[route.key];
          const focused = i === state.index;
          const label = typeof options.tabBarLabel === "string" ? options.tabBarLabel : options.title ?? route.name;
          const color = focused ? "#ffd9de" : C.muted;
          const onPress = () => {
            const ev = emitter.emit({ type: "tabPress", target: route.key, canPreventDefault: true });
            if (!focused && !ev.defaultPrevented) navigateToTab(route.key);
          };
          return (
            <Pressable key={route.key} onPress={onPress} onLongPress={() => emitter.emit({ type: "tabLongPress", target: route.key })}
              accessibilityRole="tab" accessibilityState={{ selected: focused }} accessibilityLabel={label} style={d.item} hitSlop={4}>
              <View style={[d.pill, focused && d.pillOn]}>
                {options.tabBarIcon?.({ focused, color, size: 22 })}
              </View>
              <Text style={[d.label, focused && d.labelOn]} numberOfLines={1}>{label}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const d = StyleSheet.create({
  wrap: { backgroundColor: C.bg, paddingHorizontal: 16, paddingTop: 6 },
  dock: { flexDirection: "row", alignItems: "center", height: 72, borderRadius: 36, backgroundColor: C.panel, paddingHorizontal: 6,
    borderWidth: StyleSheet.hairlineWidth, borderColor: "#ffffff14",
    shadowColor: "#000", shadowOpacity: 0.5, shadowRadius: 16, shadowOffset: { width: 0, height: 6 }, elevation: 10 },
  item: { flex: 1, alignItems: "center", justifyContent: "center", gap: 4, height: 72 },
  pill: { width: 56, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center" },
  pillOn: { backgroundColor: "#4a1f28" },
  label: { color: C.muted, fontSize: 11.5, fontWeight: "500" },
  labelOn: { color: C.text, fontWeight: "700" },
});
