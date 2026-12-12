import { Pressable, StyleSheet, Text, View } from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { Event, media } from "./api";
import { C, colorOf, fmtDur, fmtTime, iconOf, title } from "./theme";

export function EventRow({ ev, camName, flat }: { ev: Event; camName: string; flat?: boolean }) {
  return (
    <Pressable style={({ pressed }) => [s.row, flat && s.flat, pressed && { opacity: 0.7 }]} onPress={() => router.push({ pathname: "/event/[id]", params: { id: ev.id } })}>
      <Image source={media(`api/events/${ev.id}/thumb.jpg`)} style={s.img} contentFit="cover" transition={150} cachePolicy={ev.end ? "disk" : "none"} />
      <View style={{ flex: 1, gap: 4 }}>
        <View style={s.line}>
          <Ionicons name={iconOf(ev.label) as any} size={15} color={colorOf(ev.label)} />
          <Text style={s.t} numberOfLines={1}>{title(ev.sub_label || ev.label)}</Text>
          <Text style={s.time}>{fmtTime(ev.start)}</Text>
        </View>
        <Text style={s.cam} numberOfLines={1}>{camName}{ev.zones.length ? ` · ${ev.zones.map(title).join(", ")}` : ""}</Text>
        {!!ev.description && <Text style={s.desc} numberOfLines={2}>{ev.description}</Text>}
        <View style={s.line}>
          {!ev.end ? <Text style={[s.tag, { backgroundColor: C.bad, color: "#fff" }]}>Live</Text> : <Text style={s.tag}>{fmtDur(ev.end - ev.start)}</Text>}
          {ev.loitering && <Text style={[s.tag, { color: C.bad }]}>Loitering</Text>}
          {ev.favorite && <Ionicons name="star" size={14} color="#f5b13d" />}
        </View>
      </View>
    </Pressable>
  );
}
const s = StyleSheet.create({
  row: { flexDirection: "row", gap: 12, padding: 10, backgroundColor: C.panel, borderRadius: 16, marginHorizontal: 12, marginBottom: 10 },
  flat: { backgroundColor: "transparent", padding: 0, marginHorizontal: 0, marginBottom: 12, borderRadius: 0 },
  img: { width: 120, height: 90, borderRadius: 11, backgroundColor: "#000" },
  line: { flexDirection: "row", alignItems: "center", gap: 6 },
  t: { color: C.text, fontWeight: "700", fontSize: 15.5, flex: 1 }, time: { color: C.text2, fontSize: 13, fontVariant: ["tabular-nums"] },
  cam: { color: C.muted, fontSize: 13 }, desc: { color: C.text2, fontSize: 12.5 },
  tag: { color: C.text2, backgroundColor: C.panel3, fontSize: 11.5, fontWeight: "600", paddingHorizontal: 8, paddingVertical: 2, borderRadius: 99, overflow: "hidden" },
});
