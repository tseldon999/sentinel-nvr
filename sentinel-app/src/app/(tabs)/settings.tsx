import { useEffect, useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { api, Config, getSession, saveSession, webUrl } from "../../lib/api";
import { registerForPush } from "../../lib/push";
import * as Linking from "expo-linking";
import { authenticate, getLockPrefs, LockPrefs, lockSupport, saveLockPrefs } from "../../lib/lock";
import { C, title } from "../../lib/theme";

type Filters = { cameras?: string[]; labels?: string[]; zones_only?: boolean; system?: boolean; quiet?: { from?: string; to?: string; allow?: string[] } };

export default function Settings() {
  const s = getSession();
  const [cfg, setCfg] = useState<Config | null>(null);
  const [token, setToken] = useState<string | null>(s?.pushToken ?? null);
  const [enabled, setEnabled] = useState(true);
  const [f, setF] = useState<Filters>({});
  const [msg, setMsg] = useState("");
  const [setup, setSetup] = useState<string | null>(null);
  const tryRegister = async () => {
    setSetup(null);
    return registerForPush().catch((e) => { if (e?.setup) setSetup(e.message); else setMsg(e.message); return null; });
  };
  useEffect(() => {
    api<Config>("api/config").then(setCfg).catch(() => {});
    (async () => {
      const t = token ?? (await tryRegister());
      setToken(t);
      if (!t) return;
      const r = await api("api/push/devices").catch(() => null);
      const d = r?.devices.find((x: any) => x.token === t);
      if (d) { setEnabled(d.enabled); setF(d.filters ?? {}); }
    })();
  }, []);
  const save = async (patch: Partial<{ enabled: boolean; filters: Filters }>) => {
    if (!token) return;
    await api("api/push/devices", { method: "PUT", json: { token, ...patch } }).then(() => setMsg("Saved")).catch((e) => setMsg(e.message));
  };
  const toggle = (key: "cameras" | "labels", v: string) => {
    const cur = new Set(f[key] ?? []); cur.has(v) ? cur.delete(v) : cur.add(v);
    const nf = { ...f, [key]: [...cur] }; setF(nf); save({ filters: nf });
  };
  const signOut = () => Alert.alert("Sign out?", "This phone stops getting notifications.", [{ text: "Cancel", style: "cancel" }, { text: "Sign out", style: "destructive", onPress: async () => {
    if (token) await api("api/push/devices", { method: "DELETE", json: { token } }).catch(() => {});
    await saveSession(null);
  } }]);
  // ---- app lock
  const [lock, setLock] = useState<LockPrefs>(getLockPrefs());
  const [sup, setSup] = useState<{ biometrics: boolean; hasPin: boolean; label: string } | null>(null);
  useEffect(() => { lockSupport().then(setSup).catch(() => setSup({ biometrics: false, hasPin: false, label: "biometrics" })); }, []);
  const changeLock = async (patch: Partial<LockPrefs>, confirm = true) => {
    const next = { ...lock, ...patch };
    if (patch.enabled && sup && !sup.biometrics && !(next.allowPin && sup.hasPin)) {
      Alert.alert("Set up a screen lock first", "Add a fingerprint or face (or a PIN) in your phone's security settings, then try again."); return;
    }
    if (confirm) {
      const r = await authenticate(patch.enabled === false ? "Turn off app lock" : "Confirm it's you");
      if (!r.ok) return;
    }
    setLock(next); await saveLockPrefs(next);
  };
  const Chip = ({ on, label, onPress }: { on: boolean; label: string; onPress: () => void }) => (
    <Pressable onPress={onPress} style={[st.chip, on && st.chipOn]}><Text style={[st.chipT, on && { color: C.text }]}>{label}</Text></Pressable>
  );
  return (
    <ScrollView showsVerticalScrollIndicator={false} showsHorizontalScrollIndicator={false} style={{ backgroundColor: C.bg }} contentContainerStyle={{ padding: 14, paddingBottom: 50 }}>
      <Text style={st.sec}>Server</Text>
      <View style={st.card}>
        <Text style={st.v}>{s?.server}</Text>
        <Text style={st.m}>Signed in as {s?.username ?? "—"}</Text>
        <Pressable style={st.btn} onPress={() => router.push({ pathname: "/camera/[id]", params: { id: "_home", name: "Sentinel", hash: "#/home" } })}><Text style={st.btnT}>Open full interface</Text></Pressable>
      </View>
      <Text style={st.sec}>App lock</Text>
      <View style={st.card}>
        <View style={st.row}>
          <Text style={st.l}>Unlock with {sup?.label ?? "biometrics"}</Text>
          <Switch value={lock.enabled} onValueChange={(v) => changeLock({ enabled: v })} trackColor={{ true: C.accent }} />
        </View>
        <Text style={st.m}>{sup && !sup.biometrics
          ? (sup.hasPin ? "No fingerprint or face is set up on this phone, so it will ask for your phone's PIN or pattern." : "Set up a fingerprint, face or screen lock on this phone to use this.")
          : "Sentinel asks for your fingerprint or face when it opens, and after it's been in the background."}</Text>
        {lock.enabled && <>
          <Text style={st.l2}>Lock again after</Text>
          <View style={st.chips}>
            {([[0, "Right away"], [60, "1 minute"], [300, "5 minutes"], [900, "15 minutes"]] as [number, string][]).map(([v, l]) => (
              <Chip key={v} on={lock.after === v} label={l} onPress={() => changeLock({ after: v }, false)} />))}
          </View>
          <View style={[st.row, { marginTop: 6 }]}>
            <Text style={[st.l, { fontSize: 14.5 }]}>Allow phone PIN instead</Text>
            <Switch value={lock.allowPin} onValueChange={(v) => changeLock({ allowPin: v }, !v)} trackColor={{ true: C.accent }} />
          </View>
          <Text style={st.m}>{lock.allowPin ? "If your fingerprint or face doesn't work, you can use your phone's PIN, pattern or password." : "Only fingerprint or face unlock Sentinel. If they're locked out after too many tries, wait and try again."}</Text>
        </>}
      </View>
      <Text style={st.sec}>Notifications on this phone</Text>
      <View style={st.card}>
        <View style={st.row}><Text style={st.l}>Push notifications</Text><Switch value={enabled} disabled={!token} onValueChange={(v) => { setEnabled(v); save({ enabled: v }); }} trackColor={{ true: C.accent }} /></View>
        {!token && setup && (
          <View style={st.warn}>
            <Text style={st.warnT}>Notifications aren't set up in this app build</Text>
            <Text style={st.m}>{setup} Add the EXPO_PROJECT_ID and GOOGLE_SERVICES_JSON secrets to the sentinel-nvr repo on GitHub, rebuild the app, and install the new version. The Sentinel documentation has the steps.</Text>
            <Pressable style={[st.btn, { marginTop: 4 }]} onPress={() => Linking.openURL("https://github.com/tseldon999/sentinel-nvr/settings/secrets/actions")}><Text style={st.btnT}>Open GitHub secrets</Text></Pressable>
          </View>)}
        {!token && !setup && <Text style={st.m}>{msg || "Allow notifications for Sentinel in your phone's settings."}</Text>}
        {!token && !setup && <Pressable style={st.btn} onPress={async () => { const t = await tryRegister(); if (t) { setToken(t); setMsg("Notifications on"); } }}><Text style={st.btnT}>Try again</Text></Pressable>}
        <View style={st.row}><Text style={st.l}>Camera and system alerts</Text><Switch value={f.system !== false} disabled={!token} onValueChange={(v) => { const nf = { ...f, system: v }; setF(nf); save({ filters: nf }); }} trackColor={{ true: C.accent }} /></View>
        <Text style={st.m}>Camera offline or back online, storage almost full, Sentinel updated.</Text>
        <Text style={st.l2}>Cameras <Text style={st.m}>(none = all)</Text></Text>
        <View style={st.chips}>{cfg?.cameras.map((c) => <Chip key={c.id} on={!!f.cameras?.includes(c.id)} label={c.name} onPress={() => toggle("cameras", c.id)} />)}</View>
        <Text style={st.l2}>Objects <Text style={st.m}>(none = all)</Text></Text>
        <View style={st.chips}>{cfg?.labels.map((l) => <Chip key={l} on={!!f.labels?.includes(l)} label={title(l)} onPress={() => toggle("labels", l)} />)}</View>
        <View style={st.row}><Text style={st.l}>Only when entering a zone</Text><Switch value={!!f.zones_only} onValueChange={(v) => { const nf = { ...f, zones_only: v }; setF(nf); save({ filters: nf }); }} trackColor={{ true: C.accent }} /></View>
        <Text style={st.l2}>Quiet hours</Text>
        <View style={st.row}>
          <TextInput style={st.in} placeholder="22:00" placeholderTextColor={C.muted} value={f.quiet?.from ?? ""} onChangeText={(v) => setF({ ...f, quiet: { ...f.quiet, from: v } })} onEndEditing={() => save({ filters: f })} />
          <Text style={st.m}>to</Text>
          <TextInput style={st.in} placeholder="07:00" placeholderTextColor={C.muted} value={f.quiet?.to ?? ""} onChangeText={(v) => setF({ ...f, quiet: { ...f.quiet, to: v } })} onEndEditing={() => save({ filters: f })} />
        </View>
        <Text style={st.m}>During quiet hours only these still notify:</Text>
        <View style={st.chips}>{cfg?.labels.map((l) => <Chip key={l} on={!!f.quiet?.allow?.includes(l)} label={title(l)} onPress={() => {
          const cur = new Set(f.quiet?.allow ?? []); cur.has(l) ? cur.delete(l) : cur.add(l);
          const nf = { ...f, quiet: { ...f.quiet, allow: [...cur] } }; setF(nf); save({ filters: nf }); }} />)}</View>
        <Pressable style={st.btn} disabled={!token} onPress={() => api("api/push/test", { json: { token } }).then(() => setMsg("Test sent")).catch((e) => setMsg(e.message))}><Text style={st.btnT}>Send test notification</Text></Pressable>
        {!!msg && !!token && <Text style={st.m}>{msg}</Text>}
      </View>
      <Text style={st.sec}>Sentinel settings</Text>
      <View style={[st.card, { paddingVertical: 4, gap: 0 }]}>
        {([
          ["notifications-outline", "Notifications per camera", "What each camera sends: objects, zones, people, picture, priority", "#/settings/cameras"],
          ["musical-notes-outline", "Doorbell chime", "Open the doorbell under Cameras: volume, ringtone per event, silent mode", "#/settings/cameras"],
          ["document-text-outline", "Logs", "What Sentinel and its parts are doing", "#/settings/logs"],
          ["settings-outline", "All settings", "Everything else, as on the web", "#/settings"],
        ] as [string, string, string, string][]).map(([ic, l, d, hash], i) => (
          <Pressable key={l} onPress={() => router.push({ pathname: "/camera/[id]", params: { id: "_", name: l, hash } })}
            style={({ pressed }) => [st.link, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.line }, pressed && { opacity: 0.6 }]}>
            <Ionicons name={ic as any} size={19} color={C.text2} />
            <View style={{ flex: 1 }}><Text style={st.l}>{l}</Text><Text style={st.m}>{d}</Text></View>
            <Ionicons name="chevron-forward" size={17} color={C.muted} />
          </Pressable>))}
      </View>
      <Pressable style={[st.btn, { backgroundColor: C.panel, marginTop: 24 }]} onPress={signOut}><Text style={[st.btnT, { color: C.bad }]}>Sign out</Text></Pressable>
    </ScrollView>
  );
}
const st = StyleSheet.create({
  sec: { color: C.text, fontSize: 17, fontWeight: "700", marginTop: 22, marginBottom: 10, marginLeft: 2 },
  link: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12 },
  card: { backgroundColor: C.panel, borderRadius: 16, padding: 16, gap: 10 },
  v: { color: C.text, fontWeight: "600", fontSize: 15 }, m: { color: C.muted, fontSize: 13 },
  l: { color: C.text, fontSize: 15.5, fontWeight: "600", flex: 1 }, l2: { color: C.text, fontSize: 14.5, fontWeight: "600", marginTop: 6 },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: { paddingHorizontal: 13, height: 34, borderRadius: 99, backgroundColor: C.panel2, justifyContent: "center", borderWidth: 1.5, borderColor: "transparent" },
  chipOn: { borderColor: C.accent, backgroundColor: "#2a1318" }, chipT: { color: C.text2, fontWeight: "600", fontSize: 13 },
  in: { flex: 1, backgroundColor: "#121213", borderRadius: 12, color: C.text, height: 44, paddingHorizontal: 12, borderWidth: 1, borderColor: C.line },
  warn: { backgroundColor: "#2a2113", borderRadius: 12, padding: 12, gap: 6, borderWidth: 1, borderColor: "#5a4520" },
  warnT: { color: "#f5c46a", fontWeight: "700", fontSize: 14.5 },
  btn: { backgroundColor: C.panel2, height: 48, borderRadius: 99, alignItems: "center", justifyContent: "center", marginTop: 6 },
  btnT: { color: C.text, fontWeight: "700" },
});
