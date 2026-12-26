import { useCallback, useEffect, useRef, useState } from "react";
import { useDockSpace } from "../../lib/dock";
import { FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import { api, Config, Event, media } from "../../lib/api";
import { EventRow } from "../../lib/EventRow";
import { C, fmtDay, fmtDur, fmtTime, title } from "../../lib/theme";

type Row = { type: "day"; key: string; label: string } | { type: "ev"; key: string; ev: Event };

export default function Events() {
  const dockPad = useDockSpace();
  const [tab, setTab] = useState<"events" | "episodes">("events");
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
  const tabs = (
    <View style={s.seg}>
      {(["events", "episodes"] as const).map((t) => (
        <Pressable key={t} onPress={() => setTab(t)} style={[s.segB, tab === t && s.segOn]}>
          <Text style={[s.segT, tab === t && { color: C.text }]}>{t === "events" ? "Events" : "Episodes"}</Text>
        </Pressable>))}
    </View>);
  const rows: Row[] = [];
  let lastDay = "";
  for (const ev of events) {
    const d = fmtDay(ev.start);
    if (d !== lastDay) { rows.push({ type: "day", key: `d${ev.start}`, label: d }); lastDay = d; }
    rows.push({ type: "ev", key: ev.id, ev });
  }
  if (tab === "episodes") return <View style={{ flex: 1, backgroundColor: C.bg }}>{tabs}<Episodes /></View>;
  return (
    <View style={{ flex: 1, backgroundColor: C.bg }}>
      {tabs}
      <ScrollView showsVerticalScrollIndicator={false} horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={s.chips}>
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
      <FlatList showsVerticalScrollIndicator={false} showsHorizontalScrollIndicator={false} data={rows} keyExtractor={(r) => r.key} onEndReached={more} onEndReachedThreshold={0.5}
        refreshControl={<RefreshControl refreshing={refreshing} tintColor={C.accent} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}
        renderItem={({ item }) => item.type === "day" ? <Text style={s.day}>{item.label}</Text> : <EventRow ev={item.ev} camName={camName(item.ev.camera)} />}
        ListEmptyComponent={<Text style={s.empty}>No events yet</Text>} contentContainerStyle={{ paddingBottom: dockPad }} />
    </View>
  );
}
/** Episodes: events close together, on any camera, as one story. Tapping one plays it in Sentinel's episode player. */
type Episode = { id: string; title: string; summary: string; summary_ai: boolean; start: number; end: number; duration: number; ongoing: boolean; camera_names: string[]; events: { id: string }[] };
function Episodes() {
  const dockPad = useDockSpace();
  const [eps, setEps] = useState<Episode[] | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const load = useCallback(async () => {
    const now = Date.now() / 1000;
    try { setEps(await api<Episode[]>(`api/episodes?after=${now - 3 * 86400}&before=${now + 60}&limit=100`)); } catch { setEps([]); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const rows: ({ type: "day"; key: string; label: string } | { type: "ep"; key: string; ep: Episode })[] = [];
  let last = "";
  for (const ep of eps ?? []) {
    const d = fmtDay(ep.start);
    if (d !== last) { rows.push({ type: "day", key: `d${ep.start}`, label: d }); last = d; }
    rows.push({ type: "ep", key: ep.id, ep });
  }
  const open = (ep: Episode) => {
    const d = new Date(ep.start * 1000); const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    router.push({ pathname: "/camera/[id]", params: { id: "_", name: ep.title, hash: `#/episodes?day=${day}&id=${ep.id}` } });
  };
  return (
    <FlatList showsHorizontalScrollIndicator={false} data={rows} keyExtractor={(r) => r.key} showsVerticalScrollIndicator={false}
      refreshControl={<RefreshControl refreshing={refreshing} tintColor={C.accent} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}
      renderItem={({ item }) => item.type === "day" ? <Text style={s.day}>{item.label}</Text> : (
        <Pressable onPress={() => open(item.ep)} style={({ pressed }) => [s.ep, pressed && { opacity: 0.7 }]}>
          {/* One picture, with a stack edge behind it and a count when the episode has several clips */}
          <View style={s.epThumb}>
            {item.ep.events.length > 2 && <View style={[s.epBack, { top: 0, left: 12, right: 12, opacity: 0.4 }]} />}
            {item.ep.events.length > 1 && <View style={[s.epBack, { top: 4, left: 6, right: 6, opacity: 0.7 }]} />}
            <Image source={media(`api/events/${item.ep.events[0]?.id}/thumb.jpg`)} style={s.epImg} contentFit="cover" />
            {item.ep.events.length > 1 && (
              <View style={s.epN}><Ionicons name="layers" size={11} color="#fff" /><Text style={s.epNT}>{item.ep.events.length}</Text></View>)}
          </View>
          <View style={{ flex: 1, gap: 3 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              {item.ep.summary_ai && <Ionicons name="sparkles" size={13} color={C.accent} />}
              <Text style={s.epT} numberOfLines={1}>{item.ep.title}</Text>
            </View>
            <Text style={s.epM} numberOfLines={1}>{fmtTime(item.ep.start)} · {fmtDur(item.ep.duration)} · {item.ep.camera_names.join(", ")}</Text>
            {!!item.ep.summary && <Text style={s.epS} numberOfLines={2}>{item.ep.summary}</Text>}
          </View>
        </Pressable>)}
      ListEmptyComponent={<Text style={s.empty}>{eps === null ? "Loading…" : "No episodes in the last 3 days"}</Text>} contentContainerStyle={{ paddingBottom: dockPad }} />
  );
}

const s = StyleSheet.create({
  seg: { flexDirection: "row", margin: 12, marginBottom: 0, backgroundColor: C.panel2, borderRadius: 12, padding: 3 },
  segB: { flex: 1, height: 34, borderRadius: 9, alignItems: "center", justifyContent: "center" },
  segOn: { backgroundColor: C.panel3 }, segT: { color: C.muted, fontWeight: "600", fontSize: 14 },
  ep: { flexDirection: "row", gap: 14, alignItems: "center", paddingHorizontal: 14, paddingVertical: 10 },
  epThumb: { width: 116, height: 74 },
  epBack: { position: "absolute", height: 24, borderRadius: 8, backgroundColor: "rgba(255,255,255,0.22)" },
  epImg: { position: "absolute", left: 0, right: 0, bottom: 0, height: 66, borderRadius: 10, backgroundColor: C.panel2 },
  epN: { position: "absolute", right: 5, bottom: 5, flexDirection: "row", alignItems: "center", gap: 3, paddingHorizontal: 6, height: 20, borderRadius: 99, backgroundColor: "rgba(0,0,0,0.6)" },
  epNT: { color: "#fff", fontSize: 11.5, fontWeight: "700" },
  epT: { color: C.text, fontWeight: "700", fontSize: 15.5, flexShrink: 1 }, epM: { color: C.muted, fontSize: 12.5 }, epS: { color: C.text2, fontSize: 12.5 },
  chips: { gap: 8, padding: 12 },
  chip: { paddingHorizontal: 14, height: 34, borderRadius: 99, backgroundColor: C.panel2, justifyContent: "center", borderWidth: 1.5, borderColor: "transparent" },
  chipOn: { borderColor: C.accent, backgroundColor: "#2a1318" }, chipT: { color: C.text2, fontWeight: "600", fontSize: 13.5 },
  day: { color: C.text, fontWeight: "700", fontSize: 20, marginHorizontal: 14, marginTop: 10, marginBottom: 10 },
  empty: { color: C.muted, textAlign: "center", marginTop: 60 },
});
