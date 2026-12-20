import { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import * as Linking from "expo-linking";
import { api, Config, getSession } from "../lib/api";
import { registerForPush } from "../lib/push";
import { Category, Chips, Group, Note, Row, SwitchRow, TextDialog } from "../lib/prefs";
import { C, title } from "../lib/theme";

type Filters = { cameras?: string[]; labels?: string[]; zones_only?: boolean; system?: boolean; quiet?: { from?: string; to?: string; allow?: string[] } };

/** What this phone is sent. Kept on the Sentinel server per phone, like the web's Notifications page. */
export default function PhoneNotifications() {
  const [cfg, setCfg] = useState<Config | null>(null);
  const [token, setToken] = useState<string | null>(getSession()?.pushToken ?? null);
  const [enabled, setEnabled] = useState(true);
  const [f, setF] = useState<Filters>({});
  const [msg, setMsg] = useState("");
  const [setup, setSetup] = useState<string | null>(null);
  const [edit, setEdit] = useState<"from" | "to" | null>(null);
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
    await api("api/push/devices", { method: "PUT", json: { token, ...patch } }).then(() => setMsg("")).catch((e) => setMsg(e.message));
  };
  const setFilters = (nf: Filters) => { setF(nf); save({ filters: nf }); };
  const toggle = (key: "cameras" | "labels", v: string) => {
    const cur = new Set(f[key] ?? []); cur.has(v) ? cur.delete(v) : cur.add(v);
    setFilters({ ...f, [key]: [...cur] });
  };
  const off = !token || !enabled;
  return (
    <ScrollView style={{ backgroundColor: C.bg }} contentContainerStyle={{ paddingBottom: 40 }}>
      {!token && (
        <View style={x.warn}>
          <Text style={x.warnT}>{setup ? "Notifications aren't set up in this app build" : "Notifications are off for Sentinel"}</Text>
          <Text style={x.warnM}>{setup ? `${setup} Add the EXPO_PROJECT_ID and GOOGLE_SERVICES_JSON secrets to the sentinel-nvr repo on GitHub, rebuild the app, and install the new version.`
            : msg || "Allow notifications for Sentinel in your phone's settings, then try again."}</Text>
          <View style={{ flexDirection: "row", gap: 8, marginTop: 6 }}>
            {setup ? <Pressable style={x.wbtn} onPress={() => Linking.openURL("https://github.com/tseldon999/sentinel-nvr/settings/secrets/actions")}><Text style={x.wbtnT}>Open GitHub secrets</Text></Pressable>
              : <Pressable style={x.wbtn} onPress={async () => { const t = await tryRegister(); if (t) setToken(t); }}><Text style={x.wbtnT}>Try again</Text></Pressable>}
          </View>
        </View>)}
      <Category>Notifications</Category>
      <Group>
        <SwitchRow icon="notifications" color="#ff8fa3" title="Push notifications" summary={token ? (enabled ? "This phone gets Sentinel's alerts" : "Off for this phone") : "Not available yet"}
          value={enabled && !!token} disabled={!token} onChange={(v) => { setEnabled(v); save({ enabled: v }); }} />
        <SwitchRow icon="pulse" color="#f5b13d" title="Camera and system alerts" summary="Camera offline or back, storage almost full, Sentinel updated"
          value={f.system !== false} disabled={off} onChange={(v) => setFilters({ ...f, system: v })} />
        <SwitchRow icon="map-outline" color="#34d399" title="Only when entering a zone" summary={f.zones_only ? "Ignores movement outside your zones" : "Anywhere in the picture"}
          value={!!f.zones_only} disabled={off} onChange={(v) => setFilters({ ...f, zones_only: v })} />
      </Group>
      <Category>Cameras</Category>
      <Group>
        <Row title="Which cameras" summary={f.cameras?.length ? `${f.cameras.length} chosen` : "All cameras (choose some to limit)"} />
        <Chips items={(cfg?.cameras ?? []).map((c) => [c.id, c.name])} on={(v) => !!f.cameras?.includes(v)} onToggle={(v) => toggle("cameras", v)} />
      </Group>
      <Category>Objects</Category>
      <Group>
        <Row title="What to notify about" summary={f.labels?.length ? f.labels.map(title).join(", ") : "Everything (choose some to limit)"} />
        <Chips items={(cfg?.labels ?? []).map((l) => [l, title(l)])} on={(v) => !!f.labels?.includes(v)} onToggle={(v) => toggle("labels", v)} />
      </Group>
      <Category>Quiet hours</Category>
      <Group>
        <Row icon="moon" color="#9aa0ff" title="Starts" summary={f.quiet?.from || "Not set"} disabled={off} onPress={() => setEdit("from")} />
        <Row icon="sunny" color="#f5b13d" title="Ends" summary={f.quiet?.to || "Not set"} disabled={off} onPress={() => setEdit("to")} />
        <Row title="Still notify during quiet hours" summary={f.quiet?.allow?.length ? f.quiet.allow.map(title).join(", ") : "Nothing"} />
        <Chips items={(cfg?.labels ?? []).map((l) => [l, title(l)])} on={(v) => !!f.quiet?.allow?.includes(v)} onToggle={(l) => {
          const cur = new Set(f.quiet?.allow ?? []); cur.has(l) ? cur.delete(l) : cur.add(l);
          setFilters({ ...f, quiet: { ...f.quiet, allow: [...cur] } });
        }} />
      </Group>
      <Category>Test</Category>
      <Group>
        <Row icon="paper-plane" color="#5b9bff" title="Send test notification" summary={msg || "Checks this phone gets Sentinel's alerts"} disabled={!token}
          onPress={() => api("api/push/test", { json: { token } }).then(() => setMsg("Test sent")).catch((e) => setMsg(e.message))} />
      </Group>
      <Note>Rules for every phone, and per-camera notification settings, are in Settings › Notifications and Settings › Cameras.</Note>
      <TextDialog visible={!!edit} title={edit === "from" ? "Quiet hours start" : "Quiet hours end"} message="24-hour time, like 22:00. Leave empty to turn quiet hours off."
        value={(edit && f.quiet?.[edit]) || ""} placeholder={edit === "from" ? "22:00" : "07:00"} keyboardType="numbers-and-punctuation"
        onSave={(v) => edit && setFilters({ ...f, quiet: { ...f.quiet, [edit]: v || undefined } })} onClose={() => setEdit(null)} />
    </ScrollView>
  );
}

const x = StyleSheet.create({
  warn: { backgroundColor: "#2a2113", borderRadius: 20, padding: 16, gap: 6, marginHorizontal: 16, marginTop: 16 },
  warnT: { color: "#f5c46a", fontWeight: "700", fontSize: 15 },
  warnM: { color: C.text2, fontSize: 13.5, lineHeight: 19 },
  wbtn: { backgroundColor: "#3a2f1c", borderRadius: 20, paddingHorizontal: 16, height: 40, justifyContent: "center" },
  wbtnT: { color: "#f5c46a", fontWeight: "600" },
});
