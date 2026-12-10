import { useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { login } from "../lib/api";
import { registerForPush } from "../lib/push";
import { C } from "../lib/theme";

export default function Login() {
  const [server, setServer] = useState("");
  const [user, setUser] = useState("admin");
  const [pass, setPass] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const submit = async () => {
    setBusy(true); setErr("");
    try { await login(server, user, pass); registerForPush().catch((e) => console.warn(e)); }
    catch (e: any) { setErr(e.message ?? String(e)); }
    setBusy(false);
  };
  return (
    <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={s.wrap}>
      <View style={s.card}>
        <View style={s.logo}><Ionicons name="shield-half" size={34} color={C.accent} /></View>
        <Text style={s.h}>Sentinel</Text>
        <Text style={s.sub}>Connect to your NVR</Text>
        <TextInput style={s.in} placeholder="192.168.1.20 or https://nvr.example.com" placeholderTextColor={C.muted} autoCapitalize="none" autoCorrect={false}
          keyboardType="url" value={server} onChangeText={setServer} />
        <TextInput style={s.in} placeholder="Username" placeholderTextColor={C.muted} autoCapitalize="none" value={user} onChangeText={setUser} />
        <TextInput style={s.in} placeholder="Password" placeholderTextColor={C.muted} secureTextEntry value={pass} onChangeText={setPass} onSubmitEditing={submit} />
        {!!err && <Text style={s.err}>{err}</Text>}
        <Pressable style={[s.btn, busy && { opacity: 0.6 }]} onPress={submit} disabled={busy || !server}>
          {busy ? <ActivityIndicator color="#fff" /> : <Text style={s.btnT}>Sign in</Text>}
        </Pressable>
        <Text style={s.hint}>Use https:// for two-way talk and when you're away from home.</Text>
      </View>
    </KeyboardAvoidingView>
  );
}
const s = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: C.bg, justifyContent: "center", padding: 20 },
  card: { backgroundColor: C.panel, borderRadius: 24, padding: 26, gap: 12 },
  logo: { width: 64, height: 64, borderRadius: 20, backgroundColor: "#3a1219", alignItems: "center", justifyContent: "center", marginBottom: 4 },
  h: { color: C.text, fontSize: 26, fontWeight: "700" }, sub: { color: C.muted, marginBottom: 8 },
  in: { backgroundColor: "#121213", borderColor: C.line, borderWidth: 1, borderRadius: 14, color: C.text, paddingHorizontal: 16, height: 52, fontSize: 16 },
  btn: { backgroundColor: C.accent, height: 52, borderRadius: 99, alignItems: "center", justifyContent: "center", marginTop: 6 },
  btnT: { color: "#fff", fontWeight: "700", fontSize: 16 }, err: { color: C.bad }, hint: { color: C.muted, fontSize: 12.5, textAlign: "center" },
});
