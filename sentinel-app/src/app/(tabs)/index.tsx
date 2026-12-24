import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useDockSpace } from "../../lib/dock";
import { Alert, KeyboardAvoidingView, Modal, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router, useNavigation } from "expo-router";
import * as Haptics from "expo-haptics";
import { AppLayout, CATALOG, Dashboard, defaultLayout, loadCached, loadLayout, newWidget, saveLayout, uid, Widget } from "../../lib/dashboard";
import { CONTROL_ITEMS, Ctx, SHORTCUTS, useDashData, WidgetView } from "../../lib/widgets";
import { C, title } from "../../lib/theme";

/** Home: one or more dashboards of widgets. Tap Edit to add, remove, resize, reorder and configure them. */
export default function Home() {
  const dockPad = useDockSpace();
  const nav = useNavigation();
  const ctx = useDashData();
  const [layout, setLayout] = useState<AppLayout | null>(null);
  const [page, setPage] = useState(0);
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [config, setConfig] = useState<Widget | null>(null);
  const [rename, setRename] = useState<Dashboard | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [server, setServer] = useState<"pending" | "found" | "none" | "error">("pending");
  const gotServer = useRef(false);

  // Local copy first (instant), then the server's.
  useEffect(() => {
    loadCached().then((l) => { if (l && !gotServer.current) setLayout(l); });
    loadLayout().then((l) => { gotServer.current = true; if (l) setLayout(l); setServer(l ? "found" : "none"); }).catch(() => setServer("error"));
  }, []);
  // First run: build a starter dashboard - only when the server confirms there isn't one yet.
  useEffect(() => {
    if (!layout && ctx.cfg && server === "none") { const l = defaultLayout(ctx.cfg.cameras); setLayout(l); saveLayout(l); }
  }, [layout, ctx.cfg, server]);

  const update = (fn: (l: AppLayout) => AppLayout) => setLayout((cur) => { if (!cur) return cur; const n = fn(structuredClone(cur)); saveLayout(n); return n; });
  const dash = layout?.dashboards[Math.min(page, (layout?.dashboards.length ?? 1) - 1)];
  const editDash = (fn: (d: Dashboard) => void) => update((l) => { const d = l.dashboards.find((x) => x.id === dash?.id); if (d) fn(d); return l; });

  useLayoutEffect(() => {
    nav.setOptions({
      title: editing ? "Edit dashboard" : dash?.name ?? "Home",
      headerRight: () => (
        <Pressable hitSlop={12} style={{ paddingHorizontal: 16 }} onPress={() => { Haptics.selectionAsync(); setEditing((e) => !e); }}>
          <Text style={{ color: C.accent, fontWeight: "700", fontSize: 16 }}>{editing ? "Done" : "Edit"}</Text>
        </Pressable>),
    });
  }, [nav, editing, dash?.name]);

  if (!layout || !dash) return (
    <View style={{ flex: 1, backgroundColor: C.bg, alignItems: "center", justifyContent: "center", padding: 30 }}>
      {server === "error" && <Text style={{ color: C.muted, textAlign: "center" }}>Can't reach Sentinel to load your dashboard. Pull down on another tab or reopen the app to retry.</Text>}
    </View>);

  const move = (i: number, d: -1 | 1) => editDash((x) => { const j = i + d; if (j < 0 || j >= x.widgets.length) return; [x.widgets[i], x.widgets[j]] = [x.widgets[j], x.widgets[i]]; });
  const remove = (id: string) => editDash((x) => { x.widgets = x.widgets.filter((w) => w.id !== id); });
  const resize = (id: string) => editDash((x) => { const w = x.widgets.find((v) => v.id === id); if (w) w.size = w.size === "full" ? "half" : "full"; });

  const showTabs = layout.dashboards.length > 1 || editing;
  return (
    <View style={{ flex: 1, backgroundColor: C.bg }}>
      {/* The search bar (and dashboard tabs) float over the page like the dock: see-through around them. */}
      <View pointerEvents="box-none" style={st.float}>
      {!editing && <HomeSearch />}
      {showTabs && (
        <View style={{ height: 50 }}><ScrollView showsVerticalScrollIndicator={false} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.tabs}>
          {layout.dashboards.map((d, i) => (
            <Pressable key={d.id} onPress={() => setPage(i)} onLongPress={() => setRename(d)} style={[st.tab, i === page && st.tabOn]}>
              <Text style={[st.tabT, i === page && { color: C.text }]}>{d.name}</Text>
              {editing && i === page && <Ionicons name="pencil" size={13} color={C.text2} />}
            </Pressable>
          ))}
          {editing && (
            <Pressable style={st.tab} onPress={() => { const d = { id: uid(), name: `Dashboard ${layout.dashboards.length + 1}`, widgets: [] }; update((l) => { l.dashboards.push(d); return l; }); setPage(layout.dashboards.length); setRename(d); }}>
              <Ionicons name="add" size={18} color={C.text2} />
            </Pressable>)}
        </ScrollView></View>)}
      </View>

      <ScrollView showsVerticalScrollIndicator={false} showsHorizontalScrollIndicator={false} contentContainerStyle={[st.wrap, { paddingTop: (editing ? 0 : 60) + (showTabs ? 50 : 0) + 6, paddingBottom: dockPad }]}
        refreshControl={<RefreshControl refreshing={refreshing} tintColor={C.accent} onRefresh={async () => { setRefreshing(true); ctx.reload(); await loadLayout().then((l) => l && setLayout(l)).catch(() => {}); setRefreshing(false); }} />}>
        {dash.widgets.map((w, i) => (
          <View key={w.id} style={[w.size === "half" ? st.half : st.full]}>
            <View pointerEvents={editing ? "none" : "auto"} style={editing && { opacity: 0.55 }}>
              <WidgetView w={w} ctx={ctx} />
            </View>
            {editing && (
              <View style={st.edit}>
                <Text style={st.editName} numberOfLines={1}>{w.title || CATALOG.find((c) => c.type === w.type)?.name}</Text>
                <View style={st.editBtns}>
                  <EBtn ic="chevron-back" on={() => move(i, -1)} off={i === 0} />
                  <EBtn ic="chevron-forward" on={() => move(i, 1)} off={i === dash.widgets.length - 1} />
                  <EBtn ic={w.size === "full" ? "contract" : "expand"} on={() => resize(w.id)} />
                  <EBtn ic="options" on={() => setConfig(w)} />
                  <EBtn ic="trash" color={C.bad} on={() => remove(w.id)} />
                </View>
              </View>)}
          </View>
        ))}
        {!dash.widgets.length && !editing && (
          <Pressable style={st.empty} onPress={() => { setEditing(true); setAdding(true); }}>
            <Ionicons name="add-circle" size={36} color={C.accent} />
            <Text style={{ color: C.text, fontWeight: "700", fontSize: 16 }}>Add your first widget</Text>
          </Pressable>)}
        {editing && (
          <View style={st.full}>
            <Pressable style={st.addBtn} onPress={() => setAdding(true)}>
              <Ionicons name="add" size={20} color="#fff" /><Text style={st.addT}>Add widget</Text>
            </Pressable>
            <Text style={st.hint}>Arrows move a widget, the expand button switches between full and half width, and the sliders button changes its settings. Long-press a dashboard name to rename or delete it. Saved to your Sentinel server, so it's the same on every phone.</Text>
            <Pressable onPress={() => Alert.alert("Reset this dashboard?", "It goes back to the starter widgets.", [{ text: "Cancel", style: "cancel" },
              { text: "Reset", style: "destructive", onPress: () => editDash((x) => { x.widgets = defaultLayout(ctx.cfg?.cameras).dashboards[0].widgets; }) }])}>
              <Text style={[st.hint, { color: C.bad, marginTop: 4 }]}>Reset to starter layout</Text>
            </Pressable>
          </View>)}
      </ScrollView>

      <AddSheet open={adding} onClose={() => setAdding(false)} onPick={(type) => {
        const w = newWidget(type);
        if (type === "camera") w.o.camera = ctx.cfg?.cameras[0]?.id ?? "";
        if (type === "controls") w.o.camera = ctx.cfg?.cameras.find((c) => c.reolink)?.id ?? "";
        editDash((x) => { x.widgets.push(w); }); setAdding(false); setConfig(w);
      }} />
      {config && <ConfigSheet w={config} ctx={ctx} onClose={() => setConfig(null)} onSave={(w) => { editDash((x) => { x.widgets = x.widgets.map((v) => v.id === w.id ? w : v); }); setConfig(null); }} />}
      {rename && <RenameSheet d={rename} canDelete={layout.dashboards.length > 1} onClose={() => setRename(null)}
        onSave={(name) => { update((l) => { const d = l.dashboards.find((x) => x.id === rename.id); if (d) d.name = name || d.name; return l; }); setRename(null); }}
        onDelete={() => { update((l) => { l.dashboards = l.dashboards.filter((x) => x.id !== rename.id); return l; }); setPage(0); setRename(null); }} />}
    </View>
  );
}

function EBtn({ ic, on, off, color }: { ic: string; on: () => void; off?: boolean; color?: string }) {
  return (
    <Pressable disabled={off} onPress={() => { Haptics.selectionAsync(); on(); }} hitSlop={4} style={({ pressed }) => [st.eBtn, off && { opacity: 0.3 }, pressed && { backgroundColor: C.panel3 }]}>
      <Ionicons name={ic as any} size={18} color={color ?? C.text} />
    </Pressable>
  );
}

// ------------------------------------------------------------------ sheets
function Sheet({ open, title: t, onClose, children, footer }: { open: boolean; title: string; onClose: () => void; children: React.ReactNode; footer?: React.ReactNode }) {
  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
        <Pressable style={st.scrim} onPress={onClose} />
        <View style={st.sheet}>
          <View style={st.sheetHead}><Text style={st.sheetT}>{t}</Text><Pressable onPress={onClose} hitSlop={12}><Ionicons name="close" size={24} color={C.text2} /></Pressable></View>
          <ScrollView showsVerticalScrollIndicator={false} showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 16 }} keyboardShouldPersistTaps="handled">{children}</ScrollView>
          {footer}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function AddSheet({ open, onClose, onPick }: { open: boolean; onClose: () => void; onPick: (t: Widget["type"]) => void }) {
  return (
    <Sheet open={open} title="Add widget" onClose={onClose}>
      {CATALOG.map((c) => (
        <Pressable key={c.type} onPress={() => onPick(c.type)} style={({ pressed }) => [st.pick, pressed && { backgroundColor: C.panel3 }]}>
          <View style={st.pickIc}><Ionicons name={c.icon as any} size={20} color={C.accent} /></View>
          <View style={{ flex: 1 }}><Text style={st.pickT}>{c.name}</Text><Text style={st.pickD}>{c.desc}</Text></View>
        </Pressable>
      ))}
    </Sheet>
  );
}

function Chips<T extends string | number>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <View style={st.chips}>
      {options.map(([v, l]) => (
        <Pressable key={String(v)} onPress={() => onChange(v)} style={[st.chip, v === value && st.chipOn]}>
          <Text style={[st.chipT, v === value && { color: C.text }]}>{l}</Text>
        </Pressable>))}
    </View>
  );
}
function Multi({ value, options, onChange }: { value: string[]; options: [string, string][]; onChange: (v: string[]) => void }) {
  return (
    <View style={st.chips}>
      {options.map(([v, l]) => {
        const on = value.includes(v);
        return (
          <Pressable key={v} onPress={() => onChange(on ? value.filter((x) => x !== v) : [...value, v])} style={[st.chip, on && st.chipOn]}>
            {on && <Ionicons name="checkmark" size={14} color={C.text} />}
            <Text style={[st.chipT, on && { color: C.text }]}>{l}</Text>
          </Pressable>);
      })}
    </View>
  );
}
const Field = ({ l, children, h }: { l: string; children: React.ReactNode; h?: string }) => (
  <View style={{ marginBottom: 16 }}><Text style={st.fl}>{l}</Text>{children}{!!h && <Text style={st.fh}>{h}</Text>}</View>
);

function ConfigSheet({ w: initial, ctx, onClose, onSave }: { w: Widget; ctx: Ctx; onClose: () => void; onSave: (w: Widget) => void }) {
  const [w, setW] = useState<Widget>(structuredClone(initial));
  const o = (k: string, v: any) => setW((x) => ({ ...x, o: { ...x.o, [k]: v } }));
  const cams = ctx.cfg?.cameras ?? [];
  const camOpts: [string, string][] = cams.map((c) => [c.id, c.name]);
  const groups = [...new Set(cams.map((c) => c.group))];
  const name = CATALOG.find((c) => c.type === w.type)?.name ?? "Widget";
  return (
    <Sheet open title={name} onClose={onClose}
      footer={<Pressable style={[st.addBtn, { marginTop: 8 }]} onPress={() => onSave(w)}><Text style={st.addT}>Save</Text></Pressable>}>
      {w.type !== "heading" && (
        <Field l="Title" h="Leave empty for the default.">
          <TextInput style={st.in} value={w.title ?? ""} onChangeText={(t) => setW((x) => ({ ...x, title: t || undefined }))} placeholder={name} placeholderTextColor={C.muted} />
        </Field>)}
      <Field l="Width"><Chips value={w.size} options={[["full", "Full"], ["half", "Half"]]} onChange={(v) => setW((x) => ({ ...x, size: v }))} /></Field>

      {w.type === "camera" && <>
        <Field l="Camera"><Chips value={w.o.camera} options={camOpts} onChange={(v) => o("camera", v)} /></Field>
        <Field l="Shape"><Chips value={w.o.aspect ?? "16:9"} options={[["16:9", "16:9"], ["4:3", "4:3"], ["1:1", "Square"], ["9:16", "Tall"]]} onChange={(v) => o("aspect", v)} /></Field>
        <Field l="Refresh every"><Chips value={w.o.refresh ?? 3} options={[[1, "1s"], [3, "3s"], [10, "10s"], [30, "30s"]]} onChange={(v) => o("refresh", v)} /></Field>
        <View style={st.swRow}><Text style={st.swT}>Show name</Text><Switch value={w.o.showName !== false} onValueChange={(v) => o("showName", v)} trackColor={{ true: C.accent, false: C.panel3 }} thumbColor="#fff" /></View>
      </>}
      {w.type === "cameras" && <>
        <Field l="Cameras"><Chips value={w.o.group ?? ""} options={[["", "All"], ...groups.map((g) => [g, g] as [string, string])]} onChange={(v) => o("group", v)} /></Field>
        <Field l="Columns" h="Half-width grids always use one column."><Chips value={w.o.columns ?? 2} options={[[1, "1"], [2, "2"], [3, "3"]]} onChange={(v) => o("columns", v)} /></Field>
        <Field l="Refresh every"><Chips value={w.o.refresh ?? 4} options={[[2, "2s"], [4, "4s"], [10, "10s"], [30, "30s"]]} onChange={(v) => o("refresh", v)} /></Field>
      </>}
      {w.type === "events" && <>
        <Field l="How many"><Chips value={w.o.count ?? 5} options={[[3, "3"], [5, "5"], [10, "10"], [20, "20"]]} onChange={(v) => o("count", v)} /></Field>
        <Field l="Only"><Chips value={w.o.label ?? ""} options={[["", "Everything"], ...(ctx.cfg?.labels ?? []).map((l) => [l, title(l)] as [string, string])]} onChange={(v) => o("label", v)} /></Field>
        <Field l="Camera"><Chips value={w.o.camera ?? ""} options={[["", "All cameras"], ...camOpts]} onChange={(v) => o("camera", v)} /></Field>
      </>}
      {w.type === "detections" && <>
        <Field l="Thumbnail size"><Chips value={w.o.big ? "large" : "small"} options={[["small", "Small"], ["large", "Large"]]} onChange={(v) => o("big", v === "large")} /></Field>
        <Field l="Only"><Chips value={w.o.label ?? ""} options={[["", "Everything"], ...(ctx.cfg?.labels ?? []).map((l) => [l, title(l)] as [string, string])]} onChange={(v) => o("label", v)} /></Field>
        <Field l="Camera"><Chips value={w.o.camera ?? ""} options={[["", "All cameras"], ...camOpts]} onChange={(v) => o("camera", v)} /></Field>
      </>}
      {w.type === "counts" && (
        <Field l="Period"><Chips value={w.o.period ?? "today"} options={[["today", "Today"], ["24h", "24 hours"], ["7d", "7 days"]]} onChange={(v) => o("period", v)} /></Field>)}
      {w.type === "controls" && <>
        <Field l="Camera"><Chips value={w.o.camera ?? ""} options={cams.filter((c) => c.reolink).map((c) => [c.id, c.name])} onChange={(v) => o("camera", v)} /></Field>
        <Field l="Show" h="Only what the camera has is shown."><Multi value={w.o.show ?? []} options={CONTROL_ITEMS} onChange={(v) => o("show", v)} /></Field>
      </>}
      {w.type === "detection" && (
        <Field l="Cameras" h="None picked = all cameras."><Multi value={w.o.cameras ?? []} options={camOpts} onChange={(v) => o("cameras", v)} /></Field>)}
      {w.type === "shortcuts" && <>
        <Field l="Pages"><Multi value={w.o.items ?? []} options={Object.entries(SHORTCUTS).map(([k, v]) => [k, v.l])} onChange={(v) => o("items", v)} /></Field>
        <Field l="Cameras"><Multi value={w.o.items ?? []} options={cams.map((c) => [`cam:${c.id}`, c.name])} onChange={(v) => o("items", v)} /></Field>
      </>}
      {w.type === "heading" && (
        <Field l="Text"><TextInput style={st.in} value={w.o.text ?? ""} onChangeText={(t) => o("text", t)} placeholder="Section title" placeholderTextColor={C.muted} /></Field>)}
    </Sheet>
  );
}

function RenameSheet({ d, canDelete, onClose, onSave, onDelete }: { d: Dashboard; canDelete: boolean; onClose: () => void; onSave: (n: string) => void; onDelete: () => void }) {
  const [name, setName] = useState(d.name);
  return (
    <Sheet open title="Dashboard" onClose={onClose}
      footer={<Pressable style={[st.addBtn, { marginTop: 8 }]} onPress={() => onSave(name.trim())}><Text style={st.addT}>Save</Text></Pressable>}>
      <Field l="Name"><TextInput style={st.in} value={name} onChangeText={setName} autoFocus selectTextOnFocus placeholderTextColor={C.muted} /></Field>
      {canDelete && (
        <Pressable onPress={() => Alert.alert(`Delete ${d.name}?`, "Its widgets are removed. Other dashboards stay.", [{ text: "Cancel", style: "cancel" }, { text: "Delete", style: "destructive", onPress: onDelete }])}>
          <Text style={{ color: C.bad, fontWeight: "600", fontSize: 15 }}>Delete dashboard</Text>
        </Pressable>)}
    </Sheet>
  );
}

/** Search bar at the top of Home: runs the query on the Search tab. */
function HomeSearch() {
  const [q, setQ] = useState("");
  const go = () => { const t = q.trim(); if (!t) return; router.push({ pathname: "/search", params: { q: t, at: String(Date.now()) } }); setQ(""); };
  return (
    <View style={st.search}>
      <Ionicons name="search" size={18} color={C.muted} />
      <TextInput style={st.searchIn} placeholder="Search events…" placeholderTextColor={C.muted} value={q} onChangeText={setQ}
        onSubmitEditing={go} returnKeyType="search" autoCorrect={false} autoCapitalize="none" />
      {!!q && <Pressable hitSlop={10} onPress={() => setQ("")}><Ionicons name="close-circle" size={18} color={C.muted} /></Pressable>}
    </View>);
}

const st = StyleSheet.create({
  float: { position: "absolute", top: 0, left: 0, right: 0, zIndex: 5 },
  search: { flexDirection: "row", alignItems: "center", gap: 10, marginHorizontal: 12, marginTop: 10, marginBottom: 4, paddingHorizontal: 16, height: 46, borderRadius: 99, backgroundColor: C.panel, borderWidth: 1, borderColor: C.line,
    shadowColor: "#000", shadowOpacity: 0.5, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 8 },
  searchIn: { flex: 1, color: C.text, fontSize: 16, paddingVertical: 0 },
  tabs: { gap: 8, paddingHorizontal: 12, alignItems: "center", height: 50 },
  tab: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 14, height: 34, borderRadius: 99, backgroundColor: C.panel2, borderWidth: 1.5, borderColor: "transparent" },
  tabOn: { borderColor: C.accent, backgroundColor: "#2a1318" }, tabT: { color: C.text2, fontWeight: "600", fontSize: 13.5 },
  wrap: { flexDirection: "row", flexWrap: "wrap", padding: 6, paddingBottom: 40 },
  full: { width: "100%", padding: 6 }, half: { width: "50%", padding: 6 },
  edit: { position: "absolute", left: 6, right: 6, top: 6, bottom: 6, borderRadius: 18, borderWidth: 2, borderColor: C.accent, borderStyle: "dashed", justifyContent: "space-between", padding: 8 },
  editName: { color: C.text, fontWeight: "700", fontSize: 13, backgroundColor: "rgba(0,0,0,.6)", alignSelf: "flex-start", paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8, overflow: "hidden", maxWidth: "100%" },
  editBtns: { flexDirection: "row", flexWrap: "wrap", gap: 4, alignSelf: "flex-end", backgroundColor: "rgba(20,20,22,.92)", borderRadius: 12, padding: 3 },
  eBtn: { width: 36, height: 36, borderRadius: 9, alignItems: "center", justifyContent: "center" },
  empty: { width: "100%", alignItems: "center", gap: 8, paddingVertical: 60 },
  addBtn: { flexDirection: "row", gap: 8, alignItems: "center", justifyContent: "center", backgroundColor: C.accent, borderRadius: 14, height: 50 },
  addT: { color: "#fff", fontWeight: "700", fontSize: 16 },
  hint: { color: C.muted, fontSize: 12.5, marginTop: 12, lineHeight: 18 },
  scrim: { flex: 1, backgroundColor: "rgba(0,0,0,.5)" },
  sheet: { backgroundColor: C.bar, borderTopLeftRadius: 22, borderTopRightRadius: 22, padding: 18, paddingBottom: 30, maxHeight: "85%" },
  sheetHead: { flexDirection: "row", alignItems: "center", marginBottom: 14 },
  sheetT: { color: C.text, fontSize: 19, fontWeight: "700", flex: 1 },
  pick: { flexDirection: "row", gap: 14, alignItems: "center", padding: 10, borderRadius: 14 },
  pickIc: { width: 42, height: 42, borderRadius: 12, backgroundColor: C.panel2, alignItems: "center", justifyContent: "center" },
  pickT: { color: C.text, fontWeight: "700", fontSize: 15.5 }, pickD: { color: C.muted, fontSize: 13, marginTop: 2 },
  fl: { color: C.text2, fontSize: 12.5, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 8 },
  fh: { color: C.muted, fontSize: 12.5, marginTop: 6 },
  in: { backgroundColor: C.panel2, color: C.text, borderRadius: 12, paddingHorizontal: 14, height: 46, fontSize: 15.5 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 14, height: 36, borderRadius: 99, backgroundColor: C.panel2, borderWidth: 1.5, borderColor: "transparent" },
  chipOn: { borderColor: C.accent, backgroundColor: "#2a1318" }, chipT: { color: C.text2, fontWeight: "600", fontSize: 13.5 },
  swRow: { flexDirection: "row", alignItems: "center", marginBottom: 16 }, swT: { color: C.text, fontSize: 15, flex: 1 },
});
