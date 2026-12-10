import { useEffect, useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { router } from "expo-router";
import { api, Config, getSession, saveSession, webUrl } from "../../lib/api";
import { registerForPush } from "../../lib/push";
import { C, title } from "../../lib/theme";

type Filters = { cameras?: string[]; labels?: string[]; zones_only?: boolean; quiet?: { from?: string; to?: string; allow?: string[] } };

export default function Settings() {
  const s = getSession();
  const [cfg, setCfg] = useState<Config | null>(null);
  const [token, setToken] = useState<string | null>(s?.pushToken ?? null);
  const [enabled, setEnabled] = useState(true);
  const [f, setF] = useState<Filters>({});
  const [msg, setMsg] = useState("");
  useEffect(() => {
    api<Config>("api/config").then(setCfg).catch(() => {});
    (async () => {
      const t = token ?? (await registerForPush().catch((e) => { setMsg(e.message); return null; }));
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
  const Chip = ({ on, label, onPress }: { on: boolean; label: string; onPress: () => void }) => (
    <Pressable onPress={onPress} style={[st.chip, on && st.chipOn]}><Text style={[st.chipT, on && { color: C.text }]}>{label}</Text></Pressable>
  );
  return (
    <ScrollView style={{ backgroundColor: C.bg }} contentContainerStyle={{ padding: 14, paddingBottom: 50 }}>
      <Text style={st.sec}>SERVER</Text>
      <View style={st.card}>
        <Text style={st.v}>{s?.server}</Text>
        <Text style={st.m}>Signed in as {s?.username ?? "—"}</Text>
        <Pressable style={st.btn} onPress={() => router.push({ pathname: "/camera/[id]", params: { id: "_home", name: "Sentinel", hash: "#/home" } })}><Text style={st.btnT}>Open full interface</Text></Pressable>
      </View>
      <Text style={st.sec}>NOTIFICATIONS</Text>
      <View style={st.card}>
        <View style={st.row}><Text style={st.l}>Push notifications</Text><Switch value={enabled} disabled={!token} onValueChange={(v) => { setEnabled(v); save({ enabled: v }); }} trackColor={{ true: C.accent }} /></View>
        {!token && <Text style={st.m}>{msg || "Allow notifications for Sentinel in your phone's settings."}</Text>}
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
      <Pressable style={[st.btn, { backgroundColor: C.panel, marginTop: 24 }]} onPress={signOut}><Text style={[st.btnT, { color: C.bad }]}>Sign out</Text></Pressable>
    </ScrollView>
  );
}
const st = StyleSheet.create({
  sec: { color: C.muted, fontSize: 13, letterSpacing: 1.2, fontWeight: "600", marginTop: 18, marginBottom: 8, marginLeft: 4 },
  card: { backgroundColor: C.panel, borderRadius: 16, padding: 16, gap: 10 },
  v: { color: C.text, fontWeight: "600", fontSize: 15 }, m: { color: C.muted, fontSize: 13 },
  l: { color: C.text, fontSize: 15.5, fontWeight: "600", flex: 1 }, l2: { color: C.text, fontSize: 14.5, fontWeight: "600", marginTop: 6 },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: { paddingHorizontal: 13, height: 34, borderRadius: 99, backgroundColor: C.panel2, justifyContent: "center", borderWidth: 1.5, borderColor: "transparent" },
  chipOn: { borderColor: C.accent, backgroundColor: "#2a1318" }, chipT: { color: C.text2, fontWeight: "600", fontSize: 13 },
  in: { flex: 1, backgroundColor: "#121213", borderRadius: 12, color: C.text, height: 44, paddingHorizontal: 12, borderWidth: 1, borderColor: C.line },
  btn: { backgroundColor: C.panel2, height: 48, borderRadius: 99, alignItems: "center", justifyContent: "center", marginTop: 6 },
  btnT: { color: C.text, fontWeight: "700" },
});
