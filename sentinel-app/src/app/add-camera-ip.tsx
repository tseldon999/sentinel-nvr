import { useMemo, useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { router, useLocalSearchParams } from "expo-router";
import { api, Config } from "../lib/api";
import { C } from "../lib/theme";
import { Found, quickScan, ROOMS, rowChips, rowKey, rowProblem, rowSub, rowTitle, saveCamera, ScanThumb, uniqueId } from "../lib/discovery";

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

/** Add one camera by IP address: Sentinel signs in and works out the model, streams, PTZ and talk. */
export default function AddCameraByIp() {
  const insets = useSafeAreaInsets();
  const { nearby } = useLocalSearchParams<{ nearby?: string }>();
  const near = useMemo(() => (nearby ? nearby.split(",").filter((x) => IPV4.test(x)) : []), [nearby]);
  const [ip, setIp] = useState(near[0] ?? "");
  const [showLogin, setShowLogin] = useState(false);
  const [user, setUser] = useState("admin");
  const [pass, setPass] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [found, setFound] = useState<Found[] | null>(null);
  const [pick, setPick] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [group, setGroup] = useState("Default");

  async function find() {
    const host = ip.trim();
    if (!IPV4.test(host)) { setError("Enter an IP address like 192.168.1.57"); return; }
    setBusy("Looking at " + host + "…"); setError(""); setFound(null);
    try {
      const r = await quickScan({ host, ...(showLogin && pass ? { username: user, password: pass } : {}) });
      if (r.needs_password) { setShowLogin(true); setError(r.saved_password ? "The camera refused the saved password. Enter its login." : "Enter the camera's login."); return; }
      if (!r.cameras.length) { setError(`Nothing answered at ${host}. Check the address, and that RTSP or ONVIF is on in the camera's network settings.`); return; }
      setFound(r.cameras);
      const first = r.cameras.find((c) => c.suggested && !c.already_added) ?? null;
      setPick(first ? rowKey(first) : null);
      if (first) { setName(first.suggested!.name); setGroup("Default"); }
    } catch (e: any) { setError(e?.message ?? "Couldn't reach the camera"); }
    finally { setBusy(""); }
  }

  async function add() {
    const c = found?.find((x) => rowKey(x) === pick);
    if (!c?.suggested) return;
    setBusy("Adding…"); setError("");
    try {
      const cfg = await api<Config>("api/config");
      const taken = new Set(cfg.cameras.map((x) => x.id));
      await saveCamera({ ...c.suggested, id: uniqueId(c.suggested.id, taken), name: name.trim() || c.suggested.name, group });
      if (router.canDismiss()) router.dismissAll(); else router.back();
    } catch (e: any) { setError(e?.message ?? "Couldn't add the camera"); setBusy(""); }
  }

  const chosen = found?.find((x) => rowKey(x) === pick);
  return (
    <KeyboardAvoidingView style={s.page} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <View style={{ paddingTop: insets.top + 6, paddingHorizontal: 8 }}>
        <Pressable onPress={() => (found ? setFound(null) : router.back())} style={s.icon} accessibilityRole="button" accessibilityLabel="Back">
          <Ionicons name="chevron-back" size={24} color={C.text} />
        </Pressable>
      </View>
      <ScrollView contentContainerStyle={{ padding: 16, paddingTop: 6, paddingBottom: 150, gap: 16 }} keyboardShouldPersistTaps="handled">
        {!found ? (
          <>
            <View style={{ gap: 8, paddingHorizontal: 4 }}>
              <Text style={s.h1}>Add a camera</Text>
              <Text style={s.lead}>Type its IP address. Sentinel signs in with your saved camera password and works out the model, streams, PTZ and talk.</Text>
            </View>
            <View>
              <Text style={s.label}>IP address</Text>
              <TextInput style={s.ip} value={ip} onChangeText={setIp} placeholder="192.168.1.57" placeholderTextColor={C.muted}
                keyboardType="decimal-pad" autoCorrect={false} autoCapitalize="none" returnKeyType="search" onSubmitEditing={find} accessibilityLabel="IP address" />
            </View>
            {near.length > 0 && (
              <View>
                <Text style={s.sec}>Seen nearby, not added</Text>
                <View style={s.pills}>
                  {near.map((n) => (
                    <Pressable key={n} onPress={() => setIp(n)} style={[s.near, ip === n && s.pillOn]} accessibilityRole="button">
                      <Text style={[s.nearT, ip === n && s.pillTOn]}>{n}</Text>
                    </Pressable>
                  ))}
                </View>
              </View>
            )}
            <View style={s.card}>
              <Pressable onPress={() => setShowLogin((v) => !v)} style={{ flexDirection: "row", alignItems: "center", minHeight: 44 }} accessibilityRole="button" accessibilityState={{ expanded: showLogin }}>
                <Text style={{ flex: 1, color: C.text, fontSize: 15 }}>Different username or password</Text>
                <Ionicons name={showLogin ? "chevron-up" : "chevron-down"} size={18} color={C.muted} />
              </Pressable>
              {showLogin && (
                <View style={{ gap: 10, paddingBottom: 6 }}>
                  <View><Text style={s.label}>Username</Text><TextInput style={s.in} value={user} onChangeText={setUser} autoCapitalize="none" autoCorrect={false} /></View>
                  <View><Text style={s.label}>Password</Text><TextInput style={s.in} value={pass} onChangeText={setPass} secureTextEntry autoCapitalize="none" autoCorrect={false} /></View>
                </View>
              )}
            </View>
          </>
        ) : (
          <>
            {found.length > 1 && (
              <View style={{ gap: 8 }}>
                <Text style={s.sec}>{found[0].nvr ? `${found[0].nvr_name || "Reolink NVR"}: pick a camera` : "Pick a camera"}</Text>
                <View style={[s.card, { padding: 0, gap: 0, overflow: "hidden" }]}>
                  {found.map((c, i) => {
                    const k = rowKey(c), can = !!c.suggested && !c.already_added, on = pick === k;
                    return (
                      <Pressable key={k} disabled={!can} onPress={() => { setPick(k); setName(c.suggested!.name); }}
                        style={[s.row, i > 0 && s.rowLine, !can && { opacity: 0.55 }]} accessibilityRole="radio" accessibilityState={{ selected: on, disabled: !can }}>
                        <View style={{ flex: 1 }}><Text style={s.rowT}>{rowTitle(c)}</Text><Text style={s.rowS}>{c.already_added ? "Already added" : rowProblem(c) ?? rowSub(c)}</Text></View>
                        {can && <Ionicons name={on ? "radio-button-on" : "radio-button-off"} size={22} color={on ? C.accent : C.muted} />}
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            )}
            {chosen?.suggested ? (
              <>
                <ScanThumb url={chosen.suggested.detect_url} w={358} />
                <View style={{ gap: 4 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}><Ionicons name="checkmark" size={16} color={C.good} /><Text style={{ color: C.good, fontWeight: "600" }}>Connected</Text></View>
                  <Text style={s.h2}>{[chosen.brand, chosen.model].filter(Boolean).join(" ") || rowTitle(chosen)}</Text>
                  <Text style={s.rowS}>{rowSub(chosen)}</Text>
                  <View style={[s.pills, { marginTop: 8 }]}>{rowChips(chosen).map((t) => <Text key={t} style={s.chip}>{t}</Text>)}</View>
                </View>
                <View style={s.card}>
                  <View><Text style={s.label}>Name</Text><TextInput style={s.in} value={name} onChangeText={setName} accessibilityLabel="Camera name" /></View>
                  <View style={s.pills} accessibilityRole="radiogroup" accessibilityLabel="Where is it">
                    {ROOMS.map((g) => (
                      <Pressable key={g} onPress={() => setGroup(group === g ? "Default" : g)} style={[s.pill, group === g && s.pillOn]} accessibilityRole="radio" accessibilityState={{ selected: group === g }}>
                        <Text style={[s.pillT, group === g && s.pillTOn]}>{g}</Text>
                      </Pressable>
                    ))}
                  </View>
                </View>
              </>
            ) : (
              <Text style={s.err}>{found.every((c) => c.already_added) ? "That camera is already in Sentinel." : rowProblem(found[0]) ?? "This camera can't be added automatically. Use All settings → Cameras → Add camera."}</Text>
            )}
          </>
        )}
        {!!error && <Text style={s.err}>{error}</Text>}
      </ScrollView>
      <View style={[s.bar, { paddingBottom: insets.bottom + 14 }]}>
        {busy ? <View style={[s.btn, { flexDirection: "row", gap: 10 }]}><ActivityIndicator color="#fff" /><Text style={s.btnT}>{busy}</Text></View>
          : found ? <Pressable onPress={add} disabled={!chosen?.suggested} style={[s.btn, !chosen?.suggested && { backgroundColor: C.panel3 }]} accessibilityRole="button"><Text style={s.btnT}>Add camera</Text></Pressable>
          : <Pressable onPress={find} style={s.btn} accessibilityRole="button"><Text style={s.btnT}>Find camera</Text></Pressable>}
      </View>
    </KeyboardAvoidingView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: C.bg },
  icon: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  h1: { color: C.text, fontSize: 28, fontWeight: "700", letterSpacing: -0.3 },
  h2: { color: C.text, fontSize: 24, fontWeight: "700" },
  lead: { color: C.text2, fontSize: 14.5, lineHeight: 21 },
  label: { color: C.text2, fontSize: 13, marginBottom: 6, paddingLeft: 4 },
  sec: { color: "#a2a2aa", fontSize: 12.5, fontWeight: "600", textTransform: "uppercase", letterSpacing: 0.6, paddingHorizontal: 4, paddingBottom: 10 },
  ip: { backgroundColor: "#121213", borderRadius: 16, color: C.text, height: 60, paddingHorizontal: 16, borderWidth: 2, borderColor: C.accent, fontSize: 22, fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }) },
  in: { backgroundColor: "#121213", borderRadius: 12, color: C.text, height: 48, paddingHorizontal: 12, borderWidth: 1, borderColor: C.line, fontSize: 16 },
  card: { backgroundColor: C.panel, borderRadius: 16, paddingHorizontal: 16, paddingVertical: 4, gap: 10 },
  pills: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  near: { height: 40, paddingHorizontal: 14, borderRadius: 99, backgroundColor: C.panel2, justifyContent: "center" },
  nearT: { color: "#d6d6db", fontSize: 13.5, fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }) },
  pill: { height: 36, paddingHorizontal: 14, borderRadius: 99, backgroundColor: C.panel3, justifyContent: "center" },
  pillOn: { backgroundColor: "#4a1a24" },
  pillT: { color: "#d6d6db", fontSize: 13.5, fontWeight: "600" },
  pillTOn: { color: "#ffb3c0" },
  chip: { color: "#d6d6db", backgroundColor: C.panel3, borderRadius: 99, paddingHorizontal: 10, paddingVertical: 5, fontSize: 12.5, fontWeight: "600", overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", gap: 12, padding: 14, minHeight: 56 },
  rowLine: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.line },
  rowT: { color: C.text, fontSize: 15.5, fontWeight: "600" },
  rowS: { color: "#a2a2aa", fontSize: 13, marginTop: 2 },
  err: { color: C.bad, fontSize: 13.5, lineHeight: 19, paddingHorizontal: 4 },
  bar: { position: "absolute", left: 0, right: 0, bottom: 0, paddingHorizontal: 16, paddingTop: 14, backgroundColor: C.bg, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.line },
  btn: { height: 54, borderRadius: 99, backgroundColor: C.accent, alignItems: "center", justifyContent: "center" },
  btnT: { color: "#fff", fontSize: 16, fontWeight: "600" },
});
