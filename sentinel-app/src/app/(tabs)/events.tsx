import { useCallback, useEffect, useRef, useState } from "react";
import { FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useFocusEffect, useLocalSearchParams } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { api, Config, Event } from "../../lib/api";
import { EventRow } from "../../lib/EventRow";
import { C, fmtDay, title } from "../../lib/theme";

type Row = { type: "day"; key: string; label: string } | { type: "ev"; key: string; ev: Event };

export default function Events() {
  const [cfg, setCfg] = useState<Config | null>(null);
  const [events, setEvents] = useState<Event[]>([]);
  const params = useLocalSearchParams<{ label?: string; favorite?: string }>();
  const [label, setLabel] = useState<string | null>(params.label || null);
  const [fav, setFav] = useState(params.favorite === "1");
  // Opened from a dashboard widget/shortcut with a filter.
  useEffect(() => { if (params.label !== undefined) setLabel(params.label || null); if (params.favorite !== undefined) setFav(params.favorite === "1"); }, [params.label, params.favorite]);
  const [refreshing, setRefreshing] = useState(false);
  const [done, setDone] = useState(false);
  const loadingMore = useRef(false);

  const load = useCallback(async () => {
    const p = new URLSearchParams({ limit: "40" }); if (label) p.set("label", label); if (fav) p.set("favorite", "true");
    const evs = await api<Event[]>(`api/events?${p}`).catch(() => null);
    if (evs) { setEvents(evs); setDone(evs.length < 40); }
  }, [label, fav]);
  const more = async () => {
    if (loadingMore.current || done || !events.length) return;
    loadingMore.current = true;
    const p = new URLSearchParams({ limit: "40", before: String(events[events.length - 1].start) }); if (label) p.set("label", label); if (fav) p.set("favorite", "true");
    const evs = await api<Event[]>(`api/events?${p}`).catch(() => []);
    setEvents((cur) => [...cur, ...evs]); setDone(evs.length < 40); loadingMore.current = false;
  };
  useEffect(() => { api<Config>("api/config").then(setCfg).catch(() => {}); }, []);
  useEffect(() => { load(); }, [load]);
  // Light polling while visible: push notifications cover the background case.
  useFocusEffect(useCallback(() => { load(); const iv = setInterval(load, 8000); return () => clearInterval(iv); }, [load]));

  const camName = (id: string) => cfg?.cameras.find((c) => c.id === id)?.name ?? title(id);
  const rows: Row[] = [];
  let lastDay = "";
  for (const ev of events) {
    const d = fmtDay(ev.start);
    if (d !== lastDay) { rows.push({ type: "day", key: `d${ev.start}`, label: d }); lastDay = d; }
    rows.push({ type: "ev", key: ev.id, ev });
  }
  return (
    <View style={{ flex: 1, backgroundColor: C.bg }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={s.chips}>
        <Pressable onPress={() => setFav((f) => !f)} style={[s.chip, fav && s.chipOn, { flexDirection: "row", alignItems: "center", gap: 5 }]}>
          <Ionicons name={fav ? "star" : "star-outline"} size={14} color={fav ? "#f5b13d" : C.text2} />
          <Text style={[s.chipT, fav && { color: C.text }]}>Favorites</Text>
        </Pressable>
        {[null, ...(cfg?.labels ?? [])].map((l) => (
          <Pressable key={l ?? "all"} onPress={() => setLabel(l)} style={[s.chip, label === l && s.chipOn]}>
            <Text style={[s.chipT, label === l && { color: C.text }]}>{l ? title(l) : "All"}</Text>
          </Pressable>
        ))}
      </ScrollView>
      <FlatList data={rows} keyExtractor={(r) => r.key} onEndReached={more} onEndReachedThreshold={0.5}
        refreshControl={<RefreshControl refreshing={refreshing} tintColor={C.accent} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}
        renderItem={({ item }) => item.type === "day" ? <Text style={s.day}>{item.label}</Text> : <EventRow ev={item.ev} camName={camName(item.ev.camera)} />}
        ListEmptyComponent={<Text style={s.empty}>No events yet</Text>} contentContainerStyle={{ paddingBottom: 30 }} />
    </View>
  );
}
const s = StyleSheet.create({
  chips: { gap: 8, padding: 12 },
  chip: { paddingHorizontal: 14, height: 34, borderRadius: 99, backgroundColor: C.panel2, justifyContent: "center", borderWidth: 1.5, borderColor: "transparent" },
  chipOn: { borderColor: C.accent, backgroundColor: "#2a1318" }, chipT: { color: C.text2, fontWeight: "600", fontSize: 13.5 },
  day: { color: C.text, fontWeight: "700", fontSize: 20, marginHorizontal: 14, marginTop: 10, marginBottom: 10 },
  empty: { color: C.muted, textAlign: "center", marginTop: 60 },
});
