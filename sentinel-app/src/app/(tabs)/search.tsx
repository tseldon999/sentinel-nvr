import { useEffect, useState } from "react";
import { useDockSpace } from "../../lib/dock";
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useLocalSearchParams } from "expo-router";
import { api, Config, Event } from "../../lib/api";
import { EventRow } from "../../lib/EventRow";
import { C, title } from "../../lib/theme";

const EXAMPLES = ["person at the front door today", "white car in the driveway yesterday", "delivery driver with a package", "dog in the backyard"];

export default function Search() {
  const dockPad = useDockSpace();
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<{ method: string; results: Event[] } | null>(null);
  const [err, setErr] = useState("");
  const [cfg, setCfg] = useState<Config | null>(null);
  useEffect(() => { api<Config>("api/config").then(setCfg).catch(() => {}); }, []);
  // A search typed on Home arrives here as ?q=…
  const params = useLocalSearchParams<{ q?: string; at?: string }>();
  useEffect(() => { if (params.q) run(params.q); }, [params.q, params.at]);
  const run = async (query = q) => {
    if (!query.trim()) return;
    setQ(query); setBusy(true); setErr("");
    try { setRes(await api("api/search", { json: { q: query, tz: Intl.DateTimeFormat().resolvedOptions().timeZone } })); }
    catch (e: any) { setErr(e.message); }
    setBusy(false);
  };
  const camName = (id: string) => cfg?.cameras.find((c) => c.id === id)?.name ?? title(id);
  return (
    <View style={{ flex: 1, backgroundColor: C.bg }}>
      {/* floats over the results like the dock: see-through around it */}
      <View style={{ height: 78 }} />
      <View style={s.box}>
        <Ionicons name="sparkles" size={20} color={C.accent} />
        <TextInput style={s.in} placeholder={cfg?.ai?.enabled ? "Describe what you're looking for…" : "Search events…"} placeholderTextColor={C.muted}
          value={q} onChangeText={setQ} onSubmitEditing={() => run()} returnKeyType="search" />
        {busy && <ActivityIndicator color={C.accent} />}
      </View>
      {!res && <View style={s.ex}>{EXAMPLES.map((x) => <Pressable key={x} style={s.chip} onPress={() => run(x)}><Text style={s.chipT}>{x}</Text></Pressable>)}</View>}
      {!!err && <Text style={{ color: C.bad, margin: 14 }}>{err}</Text>}
      {res && <Text style={s.meta}>{res.results.length} results · {res.method === "semantic" ? "AI match" : res.method === "keyword" ? "keyword match" : "filters"}</Text>}
      <FlatList showsVerticalScrollIndicator={false} showsHorizontalScrollIndicator={false} data={res?.results ?? []} keyExtractor={(e) => e.id} renderItem={({ item }) => <EventRow ev={item} camName={camName(item.camera)} />}
        ListEmptyComponent={res ? <Text style={{ color: C.muted, textAlign: "center", marginTop: 40 }}>Nothing matched</Text> : undefined} style={{ marginTop: -78 }} contentContainerStyle={{ paddingTop: 78, paddingBottom: dockPad }} />
    </View>
  );
}
const s = StyleSheet.create({
  box: { position: "absolute", top: 12, left: 12, right: 12, zIndex: 5, flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, height: 54, borderRadius: 99, backgroundColor: C.panel, borderWidth: 1, borderColor: C.line,
    shadowColor: "#000", shadowOpacity: 0.5, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 8 },
  in: { flex: 1, color: C.text, fontSize: 16 }, meta: { color: C.muted, marginHorizontal: 16, marginBottom: 8 },
  ex: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingHorizontal: 12 },
  chip: { backgroundColor: C.panel2, borderRadius: 99, paddingHorizontal: 14, paddingVertical: 8 }, chipT: { color: C.text2 },
});
