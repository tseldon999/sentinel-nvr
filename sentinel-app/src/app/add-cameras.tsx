import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { api, Config } from "../lib/api";
import { C } from "../lib/theme";
import {
  CameraCfg, Found, quickScan, QuickScan, ROOMS, rowChips, rowKey, rowProblem, rowSub, rowTitle, saveCamera, ScanThumb, uniqueId,
} from "../lib/discovery";

type Added = { cfg: CameraCfg; name: string; group: string };
type Phase = "scanning" | "password" | "list" | "adding" | "name" | "error";

/** Add cameras: scan with the saved camera login, tick what to add, then (optionally) name and place them. */
export default function AddCameras() {
  const insets = useSafeAreaInsets();
  const [phase, setPhase] = useState<Phase>("scanning");
  const [scan, setScan] = useState<QuickScan | null>(null);
  const [error, setError] = useState("");
  const [sel, setSel] = useState<Record<string, boolean>>({});
  const [progress, setProgress] = useState("");
  const [added, setAdded] = useState<Added[]>([]);
  const [groups, setGroups] = useState<string[]>([]);
  const [user, setUser] = useState("admin");
  const [pass, setPass] = useState("");
  const [record, setRecord] = useState(true);
  const [peopleOnly, setPeopleOnly] = useState(false);

  const run = useCallback(async (creds?: { username: string; password: string }) => {
    setPhase("scanning"); setError("");
    try {
      const r = await quickScan(creds ?? {});
      setScan(r);
      if (r.username) setUser(r.username);
      if (r.needs_password) { setPhase("password"); if (creds) setError("The cameras didn't accept that username and password."); return; }
      setSel(Object.fromEntries(r.cameras.filter((c) => c.suggested && !c.already_added).map((c) => [rowKey(c), true])));
      setPhase("list");
    } catch (e: any) { setError(e?.message ?? "Scan failed"); setPhase("error"); }
  }, []);
  useEffect(() => { run(); }, [run]);

  const sections = useMemo(() => {
    const m = new Map<string, Found[]>();
    for (const c of scan?.cameras ?? []) {
      const k = c.nvr ? `${c.nvr_name || "Reolink NVR"} · ${c.ip}` : "On your network";
      m.set(k, [...(m.get(k) ?? []), c]);
    }
    return [...m.entries()].sort(([a], [b]) => (a === "On your network" ? 1 : b === "On your network" ? -1 : a.localeCompare(b)));
  }, [scan]);
  const picked = (scan?.cameras ?? []).filter((c) => sel[rowKey(c)] && c.suggested && !c.already_added);

  async function addPicked() {
    setPhase("adding");
    try {
      const cfg = await api<Config>("api/config");
      const taken = new Set(cfg.cameras.map((c) => c.id));
      setGroups([...new Set([...ROOMS, ...cfg.cameras.map((c) => c.group).filter((g) => g && g !== "Default")])]);
      const done: Added[] = [], failed: string[] = [];
      for (let i = 0; i < picked.length; i++) {
        const s = picked[i].suggested!;
        setProgress(`Adding ${i + 1} of ${picked.length}…`);
        // Adding a TrackMix's zoom lens to a camera that's already here: same camera, so keep its id
        const c: CameraCfg = { ...s, id: picked[i].adds_lens ? s.id : uniqueId(s.id, taken) };
        try { c.id = await saveCamera(c); done.push({ cfg: c, name: c.name, group: c.group }); }
        catch (e: any) { failed.push(`${s.name}: ${e?.message ?? "failed"}`); }
      }
      setAdded(done);
      if (failed.length) setError(failed.join("\n"));
      setPhase(done.length ? "name" : "list");
    } catch (e: any) { setError(e?.message ?? "Couldn't add cameras"); setPhase("list"); }
  }

  async function finish() {
    setPhase("adding"); setProgress("Saving…");
    const fails: string[] = [];
    for (const a of added) {
      const changed = a.name.trim() !== a.cfg.name || a.group !== a.cfg.group || !record || peopleOnly;
      if (!changed) continue;
      const body: CameraCfg = { ...a.cfg, name: a.name.trim() || a.cfg.name, group: a.group || "Default" };
      if (!record) body.record = { enabled: false };
      if (peopleOnly) body.notify = { labels: ["person"] };
      try { await saveCamera(body); } catch (e: any) { fails.push(`${a.name}: ${e?.message ?? "failed"}`); }
    }
    if (fails.length) { setError(fails.join("\n")); setPhase("name"); return; }
    router.back();
  }

  const close = () => router.back();
  const header = (right?: React.ReactNode) => (
    <View style={[s.top, { paddingTop: insets.top + 6 }]}>
      <Pressable onPress={close} style={s.icon} accessibilityRole="button" accessibilityLabel="Close"><Ionicons name="close" size={24} color={C.text} /></Pressable>
      {right}
    </View>
  );
  const bottom = (label: string, onPress: () => void, enabled = true, second?: React.ReactNode) => (
    <View style={[s.bar, { paddingBottom: insets.bottom + 14 }]}>
      {second}
      <Pressable onPress={onPress} disabled={!enabled} style={[s.btn, { flex: 2 }, !enabled && { backgroundColor: C.panel3 }]} accessibilityRole="button">
        <Text style={[s.btnT, !enabled && { color: C.text2 }]}>{label}</Text>
      </Pressable>
    </View>
  );

  if (phase === "scanning" || phase === "adding") {
    return (
      <View style={s.page}>
        {header()}
        <View style={s.center}>
          <ActivityIndicator color={C.accent} size="large" />
          <Text style={s.centerT}>{phase === "scanning" ? "Looking for cameras…" : progress}</Text>
          {phase === "scanning" && <Text style={s.centerS}>Usually 5 to 20 seconds</Text>}
        </View>
      </View>
    );
  }

  if (phase === "error") {
    return (
      <View style={s.page}>
        {header()}
        <View style={s.center}>
          <Ionicons name="alert-circle-outline" size={40} color={C.bad} />
          <Text style={s.centerT}>Couldn't scan</Text>
          <Text style={s.centerS}>{error}</Text>
          <Pressable onPress={() => run()} style={[s.btn, { marginTop: 18, paddingHorizontal: 28 }]}><Text style={s.btnT}>Try again</Text></Pressable>
        </View>
      </View>
    );
  }

  if (phase === "password") {
    return (
      <KeyboardAvoidingView style={s.page} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        {header()}
        <ScrollView contentContainerStyle={{ padding: 20, gap: 14 }} keyboardShouldPersistTaps="handled">
          <Text style={s.h1}>Camera login</Text>
          <Text style={s.lead}>
            {scan?.saved_password === false && !error ? "Sentinel doesn't have a saved camera password yet. " : ""}
            Enter the username and password your cameras (or NVR) use.
          </Text>
          {!!error && <Text style={s.err}>{error}</Text>}
          <View><Text style={s.label}>Username</Text><TextInput style={s.in} value={user} onChangeText={setUser} autoCapitalize="none" autoCorrect={false} /></View>
          <View><Text style={s.label}>Password</Text><TextInput style={s.in} value={pass} onChangeText={setPass} secureTextEntry autoCapitalize="none" autoCorrect={false} /></View>
          <Text style={s.hint}>Tip: put it in /etc/sentinel/sentinel.env as CAM_PASSWORD, and the app won't need to ask.</Text>
        </ScrollView>
        {bottom("Find cameras", () => run({ username: user, password: pass }), !!pass)}
      </KeyboardAvoidingView>
    );
  }

  if (phase === "name") {
    return (
      <KeyboardAvoidingView style={s.page} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView contentContainerStyle={{ paddingTop: insets.top + 24, paddingHorizontal: 12, paddingBottom: 140, gap: 12 }} keyboardShouldPersistTaps="handled">
          <View style={{ paddingHorizontal: 8, gap: 6, marginBottom: 4 }}>
            <View style={s.okRow}><Ionicons name="checkmark" size={18} color={C.good} /><Text style={s.okT}>{added.length} camera{added.length === 1 ? "" : "s"} added{record ? " and recording" : ""}</Text></View>
            <Text style={s.h1}>Name and place them</Text>
            <Text style={s.lead}>Optional. You can skip this and change it later.</Text>
            {!!error && <Text style={s.err}>{error}</Text>}
          </View>
          {added.map((a, i) => (
            <View key={a.cfg.id} style={s.card}>
              <View style={{ flexDirection: "row", gap: 12, alignItems: "center" }}>
                <ScanThumb url={a.cfg.detect_url} w={112} />
                <View style={{ flex: 1 }}>
                  <Text style={s.label}>Name</Text>
                  <TextInput style={[s.in, { height: 42 }]} value={a.name} accessibilityLabel={`Name for ${a.cfg.name}`}
                    onChangeText={(t) => setAdded((xs) => xs.map((x, j) => (j === i ? { ...x, name: t } : x)))} />
                </View>
              </View>
              <View style={s.pills} accessibilityRole="radiogroup" accessibilityLabel={`Where is ${a.name}`}>
                {[...new Set([...groups, ...(a.group && a.group !== "Default" ? [a.group] : [])])].map((g) => {
                  const on = a.group === g;
                  return (
                    <Pressable key={g} onPress={() => setAdded((xs) => xs.map((x, j) => (j === i ? { ...x, group: on ? "Default" : g } : x)))}
                      style={[s.pill, on && s.pillOn]} accessibilityRole="radio" accessibilityState={{ selected: on }}>
                      <Text style={[s.pillT, on && s.pillTOn]}>{g}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ))}
          <View style={[s.card, { paddingVertical: 4, gap: 0 }]}>
            <View style={s.swRow}>
              <View style={{ flex: 1 }}><Text style={s.swT}>Record around the clock</Text><Text style={s.swS}>Off: these cameras only do live view and detections</Text></View>
              <Switch value={record} onValueChange={setRecord} trackColor={{ true: C.accent, false: C.panel3 }} thumbColor="#fff" accessibilityLabel="Record around the clock" />
            </View>
            <View style={s.sep} />
            <View style={s.swRow}>
              <View style={{ flex: 1 }}><Text style={s.swT}>Only notify me about people</Text><Text style={s.swS}>Off: every detection can notify. Fine-tune per camera later</Text></View>
              <Switch value={peopleOnly} onValueChange={setPeopleOnly} trackColor={{ true: C.accent, false: C.panel3 }} thumbColor="#fff" accessibilityLabel="Only notify me about people" />
            </View>
          </View>
        </ScrollView>
        {bottom("Done", finish, true,
          <Pressable onPress={close} style={[s.btn, s.btn2, { flex: 1 }]} accessibilityRole="button"><Text style={s.btnT}>Skip</Text></Pressable>)}
      </KeyboardAvoidingView>
    );
  }

  // phase === "list"
  const total = scan?.cameras.length ?? 0;
  return (
    <View style={s.page}>
      {header(<Pressable onPress={() => run()} style={{ height: 44, justifyContent: "center", paddingHorizontal: 12 }} accessibilityRole="button"><Text style={{ color: C.live, fontWeight: "600", fontSize: 14 }}>Scan again</Text></Pressable>)}
      <ScrollView contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 140, gap: 16 }}>
        <View style={{ paddingHorizontal: 8, gap: 8 }}>
          <Text style={s.h1}>Add cameras</Text>
          <View style={s.okRow}>
            <Ionicons name={total ? "checkmark" : "search"} size={16} color={total ? C.good : C.text2} />
            <Text style={s.lead}>{total ? `Found ${total}${scan?.saved_password ? " · signed in with your saved camera password" : ""}` : "No cameras found on this network"}</Text>
          </View>
          {!!error && <Text style={s.err}>{error}</Text>}
        </View>
        {sections.map(([title, rows]) => (
          <View key={title}>
            <Text style={s.sec}>{title}</Text>
            <View style={s.group}>
              {rows.map((c, i) => {
                const k = rowKey(c), problem = rowProblem(c), can = !!c.suggested && !c.already_added, on = can && !!sel[k];
                return (
                  <Pressable key={k} disabled={!can} onPress={() => setSel((x) => ({ ...x, [k]: !x[k] }))}
                    style={[s.row, i > 0 && s.rowLine, !can && { opacity: 0.55 }]}
                    accessibilityRole="checkbox" accessibilityState={{ checked: on, disabled: !can }} accessibilityLabel={rowTitle(c)}>
                    <ScanThumb url={c.suggested?.detect_url} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={s.name} numberOfLines={1}>{rowTitle(c)}</Text>
                      <Text style={s.sub} numberOfLines={1}>{rowSub(c)}</Text>
                      {problem ? <Text style={[s.sub, { color: C.bad, marginTop: 4 }]} numberOfLines={2}>{problem}</Text>
                        : <View style={s.chips}>{rowChips(c).map((t) => <Text key={t} style={s.chip}>{t}</Text>)}</View>}
                    </View>
                    {c.already_added ? <Text style={{ color: C.good, fontSize: 12, fontWeight: "600" }}>Added</Text>
                      : can ? <View style={[s.box, on && s.boxOn]}>{on && <Ionicons name="checkmark" size={16} color="#fff" />}</View> : null}
                  </Pressable>
                );
              })}
            </View>
          </View>
        ))}
        <Pressable onPress={() => router.push({ pathname: "/add-camera-ip", params: { nearby: (scan?.cameras ?? []).filter((c) => !c.suggested && !c.nvr).map((c) => c.ip).slice(0, 6).join(",") } })}
          style={s.link} accessibilityRole="button">
          <Ionicons name="add" size={20} color={C.text2} />
          <Text style={{ flex: 1, color: C.text, fontSize: 15 }}>Not listed? Add by IP address</Text>
          <Ionicons name="chevron-forward" size={18} color={C.muted} />
        </Pressable>
      </ScrollView>
      {bottom(picked.length ? `Add ${picked.length} camera${picked.length === 1 ? "" : "s"}` : "Pick cameras to add", addPicked, picked.length > 0)}
    </View>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: C.bg },
  top: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 8, paddingBottom: 4 },
  icon: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 30, gap: 8 },
  centerT: { color: C.text, fontSize: 17, fontWeight: "600", marginTop: 8, textAlign: "center" },
  centerS: { color: C.text2, fontSize: 14, textAlign: "center" },
  h1: { color: C.text, fontSize: 28, fontWeight: "700", letterSpacing: -0.3 },
  lead: { color: C.text2, fontSize: 14, lineHeight: 20, flexShrink: 1 },
  okRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  okT: { color: C.good, fontSize: 14, fontWeight: "600" },
  err: { color: C.bad, fontSize: 13.5, lineHeight: 19 },
  sec: { color: "#a2a2aa", fontSize: 12.5, fontWeight: "600", textTransform: "uppercase", letterSpacing: 0.6, paddingHorizontal: 8, paddingBottom: 8 },
  group: { backgroundColor: C.panel, borderRadius: 20, overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", gap: 12, padding: 12, paddingHorizontal: 14, minHeight: 78 },
  rowLine: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.line },
  name: { color: C.text, fontSize: 16, fontWeight: "600" },
  sub: { color: "#a2a2aa", fontSize: 12.5, marginTop: 2 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 5, marginTop: 6 },
  chip: { color: "#cfcfd4", backgroundColor: C.panel3, borderRadius: 99, paddingHorizontal: 8, paddingVertical: 3, fontSize: 11.5, fontWeight: "600", overflow: "hidden" },
  box: { width: 26, height: 26, borderRadius: 8, borderWidth: 2, borderColor: "#4a4a50", alignItems: "center", justifyContent: "center" },
  boxOn: { backgroundColor: C.accent, borderColor: C.accent },
  link: { flexDirection: "row", alignItems: "center", gap: 12, padding: 16, backgroundColor: C.panel, borderRadius: 20, minHeight: 52 },
  bar: { position: "absolute", left: 0, right: 0, bottom: 0, flexDirection: "row", gap: 10, paddingHorizontal: 16, paddingTop: 14, backgroundColor: C.bg, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.line },
  btn: { height: 54, borderRadius: 99, backgroundColor: C.accent, alignItems: "center", justifyContent: "center" },
  btn2: { backgroundColor: C.panel2 },
  btnT: { color: "#fff", fontSize: 16, fontWeight: "600" },
  card: { backgroundColor: C.panel, borderRadius: 20, padding: 14, gap: 12 },
  label: { color: "#a2a2aa", fontSize: 12.5, marginBottom: 4 },
  in: { backgroundColor: "#121213", borderRadius: 12, color: C.text, height: 50, paddingHorizontal: 12, borderWidth: 1, borderColor: C.line, fontSize: 16 },
  hint: { color: C.text2, fontSize: 13, lineHeight: 18 },
  pills: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  pill: { height: 36, paddingHorizontal: 14, borderRadius: 99, backgroundColor: C.panel3, justifyContent: "center" },
  pillOn: { backgroundColor: "#4a1a24" },
  pillT: { color: "#d6d6db", fontSize: 13.5, fontWeight: "600" },
  pillTOn: { color: "#ffb3c0" },
  swRow: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 60, paddingVertical: 8 },
  swT: { color: C.text, fontSize: 15 },
  swS: { color: "#a2a2aa", fontSize: 12.5, marginTop: 2 },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: C.line },
});
