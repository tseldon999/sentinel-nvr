import { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { api, Config } from "../lib/api";
import { DockBar } from "../lib/dock";
import { DockItem, DockLabels, DOCK_DEFAULTS, LOCKED, MAX_ITEMS, PAGES, saveDockPrefs, SCREENS, TABS, useDockPrefs } from "../lib/dockPrefs";
import { Category, ChoiceDialog, Group, Note, Row } from "../lib/prefs";
import { C } from "../lib/theme";

const LABELS: [DockLabels, string][] = [["all", "Always"], ["active", "Only the one you're on"], ["none", "Never (icons only)"]];

/** Pick the dock's shortcuts: what's in it, in what order, and how it's labelled. */
export default function DockSettings() {
  const prefs = useDockPrefs();
  const [cfg, setCfg] = useState<Config | null>(null);
  const [labelsOpen, setLabelsOpen] = useState(false);
  useEffect(() => { api<Config>("api/config").then(setCfg).catch(() => {}); }, []);
  const items = prefs.items;
  const full = items.length >= MAX_ITEMS;
  const has = (id: string) => items.some((i) => i.id === id);
  const set = (next: DockItem[]) => saveDockPrefs({ items: next });
  const move = (i: number, by: number) => { const n = [...items]; const j = i + by; if (j < 0 || j >= n.length) return; [n[i], n[j]] = [n[j], n[i]]; set(n); };
  const remove = (id: string) => set(items.filter((i) => i.id !== id));
  const add = (it: DockItem) => { if (has(it.id) || full) return; const n = [...items]; const at = n.findIndex((i) => i.id === LOCKED); n.splice(at < 0 ? n.length : at, 0, it); set(n); };
  const cams: DockItem[] = (cfg?.cameras ?? []).map((c) => ({ id: `cam:${c.id}`, title: c.name, icon: "videocam" }));
  const pick = (it: DockItem, summary: string) => (
    <Row key={it.id} icon={it.icon} color={has(it.id) ? "#ffd9de" : C.text2} title={it.title} summary={has(it.id) ? "In your dock" : full ? `${summary} · dock is full` : summary}
      disabled={!has(it.id) && full} onPress={() => (has(it.id) ? (it.id !== LOCKED && remove(it.id)) : add(it))}
      right={<Ionicons name={has(it.id) ? "checkmark-circle" : "add-circle-outline"} size={24} color={has(it.id) ? C.accent : C.muted} />} />
  );
  return (
    <ScrollView style={{ backgroundColor: C.bg }} contentContainerStyle={{ paddingBottom: 40 }}>
      <Category>Preview</Category>
      <View style={{ marginHorizontal: 16 }}><DockBar items={items} labels={prefs.labels} current={items[0]?.id ?? ""} /></View>

      <Category>{`In your dock (${items.length} of ${MAX_ITEMS})`}</Category>
      <Group>
        {items.map((it, i) => (
          <Row key={it.id} icon={it.icon} color="#ffd9de" title={it.title} summary={it.id === LOCKED ? "Always in the dock, so you can change it" : kindOf(it.id)}
            right={
              <View style={x.tools}>
                <Pressable style={x.tool} onPress={() => move(i, -1)} disabled={i === 0} accessibilityLabel={`Move ${it.title} left`}><Ionicons name="chevron-up" size={22} color={i === 0 ? C.panel3 : C.text2} /></Pressable>
                <Pressable style={x.tool} onPress={() => move(i, 1)} disabled={i === items.length - 1} accessibilityLabel={`Move ${it.title} right`}><Ionicons name="chevron-down" size={22} color={i === items.length - 1 ? C.panel3 : C.text2} /></Pressable>
                <Pressable style={x.tool} onPress={() => remove(it.id)} disabled={it.id === LOCKED || items.length <= 2} accessibilityLabel={`Remove ${it.title}`}>
                  <Ionicons name="remove-circle-outline" size={22} color={it.id === LOCKED || items.length <= 2 ? C.panel3 : C.bad} /></Pressable>
              </View>} />
        ))}
      </Group>
      <Note>Up moves a shortcut left in the dock, down moves it right. Long-press the dock anywhere to come back here.</Note>

      <Category>Tabs</Category>
      <Group>{TABS.map((t) => pick(t, "Tab"))}</Group>
      <Category>Sentinel pages</Category>
      <Group>{PAGES.map((p) => pick(p, p.summary))}</Group>
      {cams.length > 0 && <>
        <Category>Cameras</Category>
        <Group>{cams.map((c) => pick(c, "Opens its live view"))}</Group>
      </>}
      <Category>App</Category>
      <Group>{SCREENS.map((s) => pick(s, s.summary))}</Group>

      <Category>Look</Category>
      <Group>
        <Row icon="text" color="#9aa0ff" title="Labels" summary={LABELS.find(([v]) => v === prefs.labels)?.[1]} onPress={() => setLabelsOpen(true)} />
        <Row icon="refresh" color="#9aa0ff" title="Reset dock" summary="Home, Cameras, Events, Search, Settings" onPress={() => saveDockPrefs(DOCK_DEFAULTS)} />
      </Group>
      <ChoiceDialog visible={labelsOpen} title="Labels" message="Names under the icons in the dock." options={LABELS} value={prefs.labels}
        onPick={(v) => saveDockPrefs({ labels: v })} onClose={() => setLabelsOpen(false)} />
    </ScrollView>
  );
}

const kindOf = (id: string) => id.startsWith("tab:") ? "Tab" : id.startsWith("page:") ? "Sentinel page" : id.startsWith("cam:") ? "Camera · live view" : "App screen";
const x = StyleSheet.create({
  tools: { flexDirection: "row", alignItems: "center" },
  tool: { width: 38, height: 44, alignItems: "center", justifyContent: "center" },
});
