import { useCallback, useState } from "react";
import { useDockSpace } from "../../lib/dock";
import { FlatList, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import { router, useFocusEffect } from "expo-router";
import { api, Camera, Config, media } from "../../lib/api";
import { C } from "../../lib/theme";

/** Snapshot grid (light on data); tapping opens full live view with timeline, PTZ and talk. */
export default function Cameras() {
  const dockPad = useDockSpace();
  const [cams, setCams] = useState<Camera[]>([]);
  const [tick, setTick] = useState(0);
  const [status, setStatus] = useState<Record<string, any>>({});
  const { width } = useWindowDimensions();
  const cols = width > 700 ? 2 : 1;
  // Re-read on focus, so cameras added from the Add cameras screen show up straight away.
  useFocusEffect(useCallback(() => { api<Config>("api/config").then((c) => setCams(c.cameras)).catch(() => {}); }, []));
  useFocusEffect(useCallback(() => {
    const iv = setInterval(() => setTick((t) => t + 1), 2000);
    const st = setInterval(() => api("api/status").then((s) => setStatus(Object.fromEntries(s.cameras.map((c: any) => [c.id, c])))).catch(() => {}), 4000);
    return () => { clearInterval(iv); clearInterval(st); };
  }, []));
  return (
    <FlatList showsVerticalScrollIndicator={false} showsHorizontalScrollIndicator={false} key={cols} numColumns={cols} data={cams} keyExtractor={(c) => c.id} contentContainerStyle={{ padding: 10, gap: 10, paddingBottom: dockPad }} columnWrapperStyle={cols > 1 ? { gap: 10 } : undefined}
      ListEmptyComponent={
        <View style={{ alignItems: "center", marginTop: 80, gap: 14 }}>
          <Ionicons name="videocam-outline" size={40} color={C.muted} />
          <Text style={{ color: C.text2, fontSize: 15 }}>No cameras yet</Text>
          <Pressable onPress={() => router.push("/add-cameras")} accessibilityRole="button"
            style={{ height: 48, paddingHorizontal: 24, borderRadius: 99, backgroundColor: C.accent, justifyContent: "center" }}>
            <Text style={{ color: "#fff", fontWeight: "600", fontSize: 15 }}>Add cameras</Text>
          </Pressable>
        </View>}
      renderItem={({ item: c }) => {
        const st = status[c.id];
        const objs: string[] = [...new Set<string>((st?.objects ?? []).map((o: any) => o.sub_label || o.label))];
        return (
          <Pressable style={s.tile} onPress={() => router.push({ pathname: "/camera/[id]", params: { id: c.id, name: c.name } })}>
            <Image source={{ ...media(`api/cameras/${c.id}/latest.jpg?h=360&t=${tick}`) }} style={StyleSheet.absoluteFill} contentFit="cover" cachePolicy="none" transition={0} placeholder={null} />
            <View style={s.ov}>
              <Text style={s.nm}>{c.name}</Text>
              <Text style={s.grp}>{c.group}</Text>
            </View>
            <View style={s.badges}>
              {c.ptz && <Ionicons name="game-controller" size={16} color="#fff" />}
              {c.talk && <Ionicons name="mic" size={16} color="#fff" />}
              <View style={[s.dot, { backgroundColor: st?.status === "offline" ? C.bad : C.good }]} />
            </View>
            {objs.length > 0 && <View style={s.objs}>{objs.slice(0, 3).map((o) => <Text key={o} style={s.obj}>{o}</Text>)}</View>}
          </Pressable>
        );
      }} />
  );
}
const s = StyleSheet.create({
  tile: { flex: 1, aspectRatio: 16 / 9, borderRadius: 18, overflow: "hidden", backgroundColor: "#000" },
  ov: { position: "absolute", top: 12, left: 14 }, nm: { color: "#fff", fontWeight: "700", fontSize: 18, textShadowColor: "#000", textShadowRadius: 6 },
  grp: { color: "rgba(255,255,255,.85)", fontWeight: "600", textShadowColor: "#000", textShadowRadius: 6 },
  badges: { position: "absolute", top: 14, right: 14, flexDirection: "row", gap: 8, alignItems: "center" },
  dot: { width: 9, height: 9, borderRadius: 5 },
  objs: { position: "absolute", left: 12, bottom: 10, flexDirection: "row", gap: 5 },
  obj: { color: "#fff", backgroundColor: "rgba(0,0,0,.55)", paddingHorizontal: 9, paddingVertical: 3, borderRadius: 99, fontSize: 12, fontWeight: "600", overflow: "hidden", textTransform: "capitalize" },
});
