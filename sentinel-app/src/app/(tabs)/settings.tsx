import { useCallback, useMemo, useState } from "react";
import { useDockSpace } from "../../lib/dock";
import { Alert, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router, useFocusEffect } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api, Config, getSession, saveSession } from "../../lib/api";
import { getLockPrefs } from "../../lib/lock";
import { useDockPrefs } from "../../lib/dockPrefs";
import { Category, Group, Row } from "../../lib/prefs";
import { C } from "../../lib/theme";
import { installedBuild, installedVersion, mb, useAppUpdate } from "../../lib/appUpdate";
import { Pressable } from "react-native";

/** Android-style Settings: phone-only settings are native screens; everything else opens Sentinel's own settings page,
 *  shown as Android preferences, so every option the web interface has is here too. */
type Me = { admin?: boolean; owner?: boolean; perms?: string[] };
type Item = { key: string; icon: string; color: string; title: string; summary: string; words?: string; open: () => void; perm?: "settings" | "users" };

const page = (title: string, hash: string) => () => router.push({ pathname: "/camera/[id]", params: { id: "_settings", name: title, hash } });
const gb = (b: number) => b >= 1e12 ? `${(b / 1e12).toFixed(1)} TB` : `${Math.round(b / 1e9)} GB`;

export default function Settings() {
  const dockPad = useDockSpace();
  const s = getSession();
  const insets = useSafeAreaInsets();
  const [cfg, setCfg] = useState<(Config & { me?: Me }) | null>(null);
  const [st, setSt] = useState<any>(null);
  const [push, setPush] = useState<any>(null);
  const [q, setQ] = useState("");
  const [lock, setLock] = useState(getLockPrefs());
  const dock = useDockPrefs();
  const upd = useAppUpdate();
  useFocusEffect(useCallback(() => {
    setLock(getLockPrefs());
    api("api/config").then(setCfg).catch(() => {});
    api("api/status").then(setSt).catch(() => {});
    const tok = getSession()?.pushToken;
    if (tok) api("api/push/devices").then((r) => setPush(r?.devices?.find((d: any) => d.token === tok) ?? null)).catch(() => {});
  }, []));

  const me: Me = cfg?.me ?? { admin: true, owner: true, perms: [] };
  const can = (perm?: string) => !perm || me.admin || (me.perms ?? []).includes(perm);
  const cams = cfg?.cameras ?? [];
  const online = (st?.cameras ?? []).filter((c: any) => c.status !== "offline").length;
  const det = st?.detector;
  const f = push?.filters ?? {};

  const groups: [string, Item[]][] = useMemo(() => [
    ["This phone", [
      { key: "appupdate", icon: "download-outline", color: "#34d399", title: "App updates", words: "update upgrade install apk version new",
        summary: upd?.available ? `${upd.version} is ready to install` : `Version ${installedVersion}${installedBuild ? ` · build ${installedBuild}` : ""}`,
        open: () => router.push("/app-update") },
      { key: "lock", icon: "finger-print", color: "#9aa0ff", title: "App lock", words: "biometrics fingerprint face pin security",
        summary: lock.enabled ? `On · locks ${lock.after ? `after ${lock.after >= 60 ? `${lock.after / 60} min` : `${lock.after} s`}` : "right away"}` : "Off", open: () => router.push("/settings-lock") },
      { key: "phone", icon: "phone-portrait", color: "#ff8fa3", title: "Notifications on this phone", words: "push alerts quiet hours zones objects test",
        summary: !s?.pushToken ? "Not set up" : push && !push.enabled ? "Off" : [f.cameras?.length ? `${f.cameras.length} camera${f.cameras.length > 1 ? "s" : ""}` : "All cameras",
          f.quiet?.from && f.quiet?.to ? `quiet ${f.quiet.from}–${f.quiet.to}` : null].filter(Boolean).join(" · "), open: () => router.push("/settings-phone") },
      { key: "dock", icon: "apps", color: "#5b9bff", title: "Dock", words: "toolbar shortcuts tabs bottom bar navigation customize",
        summary: `${dock.items.map((i) => i.title).join(", ")}`, open: () => router.push("/settings-dock") },
    ]],
    ["You", [
      { key: "account", icon: "person-circle", color: "#5b9bff", title: "Account", words: "password username api tokens sessions devices sign out",
        summary: `${s?.username ?? "Signed in"} · password, API tokens, sessions`, open: page("Account", "#/settings/account") },
      { key: "appearance", icon: "color-palette", color: "#e47be0", title: "Appearance", words: "theme dark light accent colour font density",
        summary: "Theme, accent colour, density", open: page("Appearance", "#/settings/appearance") },
      { key: "notifications", icon: "notifications", color: "#f5b13d", title: "Notifications", words: "devices rules quiet hours phones",
        summary: "Phones, rules and quiet hours", open: page("Notifications", "#/settings/notifications") },
    ]],
    ["Sentinel", [
      { key: "cameras", perm: "settings", icon: "videocam", color: "#34d399", title: "Cameras", words: "add scan nvr streams ptz talk zones doorbell chime",
        summary: cams.length ? `${cams.length} camera${cams.length > 1 ? "s" : ""}${st ? ` · ${online} online` : ""}` : "Add cameras, streams, PTZ and talk", open: page("Cameras", "#/settings/cameras") },
      { key: "detection", perm: "settings", icon: "eye", color: "#5b9bff", title: "Detection", words: "model yolo thresholds score tracking objects",
        summary: det?.inference_ms ? `Detector ${Math.round(det.inference_ms)} ms · model, scores, tracking` : "Object model, thresholds and tracking", open: page("Detection", "#/settings/detection") },
      { key: "recording", perm: "settings", icon: "server", color: "#f5b13d", title: "Recording & storage", words: "retention days disk space hardware decoding",
        summary: st?.storage?.free ? `${gb(st.storage.free)} free · retention, disk, decoding` : "Retention, disk space and decoding", open: page("Recording & storage", "#/settings/recording") },
      { key: "live", perm: "settings", icon: "mic", color: "#9aa0ff", title: "Live view & talk", words: "go2rtc webrtc restream two-way audio",
        summary: "go2rtc, WebRTC and restreaming", open: page("Live view & talk", "#/settings/live") },
      { key: "ai", perm: "settings", icon: "sparkles", color: "#e47be0", title: "AI", words: "ollama openai claude anthropic gemini describe search",
        summary: cfg?.ai?.enabled ? "On · describe events and search" : "Describe events and search", open: page("AI", "#/settings/ai") },
      { key: "faces", perm: "settings", icon: "happy", color: "#34d399", title: "Faces & plates", words: "face recognition licence license plates",
        summary: "Face recognition and licence plates", open: page("Faces & plates", "#/settings/faces") },
      { key: "mqtt", perm: "settings", icon: "home", color: "#41bdf5", title: "MQTT & Home Assistant", words: "broker discovery hass ha",
        summary: st?.mqtt?.enabled ? (st.mqtt.connected ? "Connected" : "Not connected") : "Broker connection and discovery", open: page("MQTT & Home Assistant", "#/settings/mqtt") },
      { key: "network", perm: "settings", icon: "globe", color: "#41bdf5", title: "Network & remote access", words: "ports https ssl reverse proxy nginx caddy traefik cloudflare remote outside certificate",
        summary: "Ports, HTTPS and reverse proxy", open: page("Network & remote access", "#/settings/network") },
      { key: "reolink", perm: "settings", icon: "extension-puzzle", color: "#f5b13d", title: "Reolink", words: "lights siren presets chime nvr plugin",
        summary: "Lights, sirens, presets and chimes", open: page("Reolink", "#/settings/plugin-reolink") },
    ]],
    ["Admin", [
      { key: "users", perm: "users", icon: "people", color: "#5b9bff", title: "Users", words: "accounts permissions who can sign in",
        summary: "Who can sign in, and what they may do", open: page("Users", "#/settings/users") },
      { key: "logs", perm: "settings", icon: "document-text", color: "#b4b4ba", title: "Logs", words: "errors warnings debug",
        summary: "What Sentinel and its parts are doing", open: page("Logs", "#/settings/logs") },
      { key: "updates", perm: "settings", icon: "cloud-download", color: "#34d399", title: "Updates", words: "version upgrade install",
        summary: st?.version ? `Sentinel ${st.version}` : "Check for a new version", open: page("Updates", "#/settings/updates") },
      { key: "backup", perm: "settings", icon: "refresh-circle", color: "#ff8fa3", title: "Backup & restore", words: "download restore restart",
        summary: "Download, restore and restart", open: page("Backup & restore", "#/settings/backup") },
    ]],
  ], [cfg, st, push, lock, dock, s?.username, s?.pushToken]);

  const needle = q.trim().toLowerCase();
  const shown = groups.map(([g, items]) => [g, items.filter((i) => can(i.perm) && (!needle || `${i.title} ${i.summary} ${i.words ?? ""}`.toLowerCase().includes(needle)))] as [string, Item[]])
    .filter(([, items]) => items.length);

  const signOut = () => Alert.alert("Sign out?", "This phone stops getting notifications.", [{ text: "Cancel", style: "cancel" }, { text: "Sign out", style: "destructive", onPress: async () => {
    const tok = getSession()?.pushToken;
    if (tok) await api("api/push/devices", { method: "DELETE", json: { token: tok } }).catch(() => {});
    await saveSession(null);
  } }]);

  return (
    <ScrollView style={{ backgroundColor: C.bg }} contentContainerStyle={{ paddingTop: insets.top + 24, paddingBottom: dockPad }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
      <Text style={x.big}>Settings</Text>
      <View style={x.search}>
        <Ionicons name="search" size={22} color={C.muted} />
        <TextInput style={x.searchIn} placeholder="Search settings" placeholderTextColor={C.muted} value={q} onChangeText={setQ} returnKeyType="search" />
        {!!q && <Ionicons name="close" size={22} color={C.muted} onPress={() => setQ("")} />}
      </View>
      {upd?.available && !needle && (
        <View style={x.upd}>
          <View style={x.updIco}><Ionicons name="download-outline" size={20} color="#0e2a1f" /></View>
          <View style={{ flex: 1 }}><Text style={x.updT}>App update ready</Text><Text style={x.updS}>Version {upd.version}{upd.size ? ` · ${mb(upd.size)}` : ""}</Text></View>
          <Pressable style={x.updBtn} onPress={() => router.push("/app-update")} accessibilityRole="button"><Text style={x.updBtnT}>Install</Text></Pressable>
        </View>)}
      {shown.map(([g, items]) => (
        <View key={g}>
          <Category>{g}</Category>
          <Group>{items.map((i) => <Row key={i.key} icon={i.icon} color={i.color} title={i.title} summary={i.summary} onPress={i.open} />)}</Group>
        </View>))}
      {!shown.length && <Text style={x.none}>No settings match “{q}”.</Text>}
      {!needle && <>
        <Category>Sentinel server</Category>
        <Group>
          <Row icon="globe-outline" color="#b4b4ba" title="Open full interface" summary={s?.server ?? ""} onPress={page("Sentinel", "#/home")} />
          <Row icon="log-out-outline" color={C.bad} title="Sign out" summary={`Signed in as ${s?.username ?? "—"}`} danger onPress={signOut} />
        </Group>
      </>}
    </ScrollView>
  );
}

const x = StyleSheet.create({
  big: { color: C.text, fontSize: 36, marginHorizontal: 24, marginBottom: 18 },
  search: { flexDirection: "row", alignItems: "center", gap: 14, height: 56, borderRadius: 28, backgroundColor: C.panel2, marginHorizontal: 16, paddingHorizontal: 20 },
  searchIn: { flex: 1, color: C.text, fontSize: 16, height: 56 },
  none: { color: C.muted, fontSize: 15, textAlign: "center", marginTop: 40 },
  upd: { flexDirection: "row", alignItems: "center", gap: 14, marginHorizontal: 16, marginTop: 14, borderRadius: 24, backgroundColor: "#12382b", paddingVertical: 14, paddingHorizontal: 16 },
  updIco: { width: 40, height: 40, borderRadius: 20, backgroundColor: "#34d399", alignItems: "center", justifyContent: "center" },
  updT: { color: "#d7fbe9", fontSize: 16 }, updS: { color: "#9fe3c4", fontSize: 13.5, marginTop: 2 },
  updBtn: { height: 40, paddingHorizontal: 18, borderRadius: 20, backgroundColor: "#34d399", justifyContent: "center" },
  updBtnT: { color: "#0e2a1f", fontSize: 14.5, fontWeight: "600" },
});
