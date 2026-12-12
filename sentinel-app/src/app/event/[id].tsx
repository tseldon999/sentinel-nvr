import { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Stack, router, useLocalSearchParams } from "expo-router";
import { useVideoPlayer, VideoView } from "expo-video";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import { api, authHeaders, Config, Event, media, url } from "../../lib/api";
import { C, colorOf, fmtDay, fmtDur, fmtTime, title } from "../../lib/theme";

export default function EventScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [ev, setEv] = useState<Event | null>(null);
  const [cfg, setCfg] = useState<Config | null>(null);
  const [showSnap, setShowSnap] = useState(false);
  const player = useVideoPlayer({ uri: url(`api/events/${id}/clip.mp4`), headers: authHeaders() }, (p) => { p.loop = true; p.muted = true; p.play(); });
  useEffect(() => {
    api<Event>(`api/events/${id}`).then(setEv).catch(() => {});
    api<Config>("api/config").then(setCfg).catch(() => {});
  }, [id]);
  if (!ev) return <View style={{ flex: 1, backgroundColor: C.bg }} />;
  const cam = cfg?.cameras.find((c) => c.id === ev.camera);
  const fav = async () => { await api(`api/events/${id}/favorite`, { json: { favorite: !ev.favorite } }); setEv({ ...ev, favorite: !ev.favorite }); };
  return (
    <ScrollView showsVerticalScrollIndicator={false} showsHorizontalScrollIndicator={false} style={{ backgroundColor: C.bg }} contentContainerStyle={{ paddingBottom: 40 }}>
      <Stack.Screen options={{ title: cam?.name ?? title(ev.camera), headerRight: () => (
        <Pressable onPress={fav} hitSlop={10}><Ionicons name={ev.favorite ? "star" : "star-outline"} size={22} color={ev.favorite ? "#f5b13d" : C.text} /></Pressable>) }} />
      <View style={s.player}>
        {showSnap ? <Image source={media(`api/events/${id}/snap.jpg`)} style={StyleSheet.absoluteFill} contentFit="contain" />
          : <VideoView player={player} style={StyleSheet.absoluteFill} contentFit="contain" nativeControls allowsPictureInPicture />}
      </View>
      <View style={{ padding: 16, gap: 12 }}>
        <View style={s.row}>
          <Text style={[s.tag, { color: colorOf(ev.label) }]}>{title(ev.label)}</Text>
          {!!ev.sub_label && <Text style={[s.tag, { color: C.text }]}>{title(ev.sub_label)}</Text>}
          <Text style={s.tag}>{Math.round(ev.score * 100)}%</Text>
          <Text style={s.tag}>{ev.end ? fmtDur(ev.end - ev.start) : "Live"}</Text>
          {ev.loitering && <Text style={[s.tag, { color: C.bad }]}>Loitering</Text>}
          {ev.zones.map((z) => <Text key={z} style={s.tag}>{title(z)}</Text>)}
        </View>
        <Text style={s.when}>{fmtTime(ev.start)} · {fmtDay(ev.start)}</Text>
        {!!ev.description && <Text style={s.desc}>{ev.description}</Text>}
        <View style={s.row}>
          <Pressable style={s.btn} onPress={() => setShowSnap(!showSnap)}><Ionicons name={showSnap ? "play" : "image"} size={18} color={C.text} /><Text style={s.btnT}>{showSnap ? "Clip" : "Snapshot"}</Text></Pressable>
          <Pressable style={[s.btn, { backgroundColor: C.accent }]} onPress={() => router.push({ pathname: "/camera/[id]", params: { id: ev.camera, name: cam?.name ?? "", t: String(Math.floor(ev.start - 5)) } })}>
            <Ionicons name="film" size={18} color="#fff" /><Text style={[s.btnT, { color: "#fff" }]}>Timeline</Text></Pressable>
        </View>
      </View>
    </ScrollView>
  );
}
const s = StyleSheet.create({
  player: { width: "100%", aspectRatio: 16 / 9, backgroundColor: "#000" },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" },
  tag: { color: C.text2, backgroundColor: C.panel2, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 99, fontWeight: "600", fontSize: 13, overflow: "hidden" },
  when: { color: C.text, fontSize: 20, fontWeight: "700" }, desc: { color: C.text2, fontSize: 15, lineHeight: 21 },
  btn: { flex: 1, flexDirection: "row", gap: 8, height: 48, borderRadius: 99, backgroundColor: C.panel2, alignItems: "center", justifyContent: "center" },
  btnT: { color: C.text, fontWeight: "700" },
});
