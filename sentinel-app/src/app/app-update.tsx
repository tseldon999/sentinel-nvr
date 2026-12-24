import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { Category, Group, Note, Row, SwitchRow } from "../lib/prefs";
import { C } from "../lib/theme";
import {
  checkForUpdate, downloadAndInstall, getAutoCheck, installedBuild, installedVersion, mb, setAutoCheck, useAppUpdate,
} from "../lib/appUpdate";

const GREEN = "#34d399", GREEN_INK = "#0e2a1f";

const ago = (t?: number) => {
  if (!t) return "Not checked yet";
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1 ? "Just now" : m < 60 ? `${m} minute${m === 1 ? "" : "s"} ago` : `${Math.round(m / 60)} hour${m < 90 ? "" : "s"} ago`;
};
const day = (iso?: string) => (iso ? new Date(iso).toLocaleDateString([], { month: "short", day: "numeric" }) : "");

/** Settings → App updates: check for a newer build of this app and install it, all through the Sentinel server. */
export default function AppUpdate() {
  const rel = useAppUpdate();
  const [checking, setChecking] = useState(false);
  const [err, setErr] = useState("");
  const [prog, setProg] = useState<{ done: number; total: number } | null>(null);
  const [auto, setAuto] = useState(getAutoCheck());
  const abort = useRef<AbortController | null>(null);

  const check = async () => {
    setChecking(true); setErr("");
    try { await checkForUpdate(true); } catch (e: any) { setErr(e?.message ?? "Couldn't check for updates"); }
    finally { setChecking(false); }
  };
  useEffect(() => { if (!rel || Date.now() - (rel.checked ?? 0) > 60e3) check(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const install = async () => {
    if (!rel?.build) return;
    setErr(""); setProg({ done: 0, total: rel.size ?? -1 });
    abort.current = new AbortController();
    try { await downloadAndInstall(rel.build, (done, total) => setProg({ done, total: total > 0 ? total : rel.size ?? -1 }), abort.current.signal); }
    catch (e: any) { if (!abort.current?.signal.aborted) setErr(e?.message ?? "The update didn't download"); }
    finally { setProg(null); abort.current = null; }
  };

  const avail = !!rel?.available;
  const pct = prog && prog.total > 0 ? Math.min(1, prog.done / prog.total) : 0;
  return (
    <ScrollView style={{ backgroundColor: C.bg }} contentContainerStyle={{ paddingBottom: 40 }}>
      <View style={x.card}>
        {prog ? (
          <>
            <Text style={x.h}>Downloading {rel?.version}</Text>
            <Text style={x.sub}>{prog.total > 0 ? `${Math.round(prog.done / 1e6)} of ${mb(prog.total)}` : `${Math.round(prog.done / 1e6)} MB`}</Text>
            <View style={x.bar} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: Math.round(pct * 100) }}>
              <View style={[x.fill, { width: `${Math.round(pct * 100)}%` }]} />
            </View>
            <Pressable style={[x.btn, { backgroundColor: C.panel2 }]} onPress={() => abort.current?.abort()} accessibilityRole="button"><Text style={[x.btnT, { color: C.text }]}>Cancel</Text></Pressable>
          </>
        ) : avail ? (
          <>
            <View style={[x.icon, { backgroundColor: GREEN }]}><Ionicons name="download-outline" size={30} color={GREEN_INK} /></View>
            <Text style={x.h}>Version {rel?.version} is ready</Text>
            <Text style={x.sub}>{[mb(rel?.size), rel?.build && `build ${rel.build}`, day(rel?.published)].filter(Boolean).join(" · ")}</Text>
            <Pressable style={x.btn} onPress={install} accessibilityRole="button"><Text style={x.btnT}>Download and install</Text></Pressable>
          </>
        ) : (
          <>
            <View style={[x.icon, { backgroundColor: C.panel3 }]}>
              {checking ? <ActivityIndicator color={C.text} /> : <Ionicons name="checkmark" size={30} color={GREEN} />}
            </View>
            <Text style={x.h}>{checking ? "Checking…" : rel?.build ? "You're up to date" : "App updates"}</Text>
            <Text style={x.sub}>Version {installedVersion}{installedBuild ? ` · build ${installedBuild}` : ""}</Text>
          </>
        )}
      </View>
      {!!(err || rel?.error) && <Text style={x.err}>{err || rel?.error}</Text>}
      {prog && <Note>When it's done, Android asks you to confirm the install. The first time, it may ask you to allow installs from Sentinel: turn that on, then come back. You stay signed in.</Note>}
      {avail && !prog && !!rel?.notes && <><Category>What's new</Category><Text style={x.notes}>{rel.notes}</Text></>}
      <Category>This phone</Category>
      <Group>
        <Row title="Installed" summary={`Version ${installedVersion}${installedBuild ? ` · build ${installedBuild}` : ""}`} />
        <Row title="Check for updates" summary={checking ? "Checking…" : ago(rel?.checked)} onPress={checking || prog ? undefined : check}
          right={<Ionicons name="refresh" size={22} color={C.muted} />} />
        <SwitchRow title="Check automatically" summary="When the app opens, every few hours" value={auto} onChange={(v) => { setAuto(v); setAutoCheck(v); }} />
      </Group>
    </ScrollView>
  );
}

const x = StyleSheet.create({
  card: { margin: 16, marginBottom: 8, borderRadius: 28, backgroundColor: C.panel, padding: 24, alignItems: "center", gap: 6 },
  icon: { width: 64, height: 64, borderRadius: 32, alignItems: "center", justifyContent: "center", marginBottom: 8 },
  h: { color: C.text, fontSize: 22, textAlign: "center" },
  sub: { color: C.muted, fontSize: 14, textAlign: "center" },
  btn: { alignSelf: "stretch", height: 52, borderRadius: 26, backgroundColor: GREEN, alignItems: "center", justifyContent: "center", marginTop: 14 },
  btnT: { color: GREEN_INK, fontSize: 16, fontWeight: "600" },
  bar: { alignSelf: "stretch", height: 8, borderRadius: 4, backgroundColor: C.panel3, marginTop: 14, overflow: "hidden" },
  fill: { height: "100%", backgroundColor: GREEN, borderRadius: 4 },
  err: { color: C.bad, fontSize: 14, marginHorizontal: 24, marginTop: 6 },
  notes: { color: C.text2, fontSize: 14.5, lineHeight: 21, marginHorizontal: 24 },
});
