import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Switch, Text, View } from "react-native";
import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import { router, useFocusEffect } from "expo-router";
import { api, Camera, Config, Event, media } from "./api";
import { EventRow } from "./EventRow";
import { C, colorOf, iconOf, kindOf, title } from "./theme";
import type { Widget } from "./dashboard";

/** Shared data for every widget on screen: config + status, polled only while the dashboard is visible. */
export type Ctx = { cfg: Config | null; status: any; tick: number; reload: () => void };

export function useDashData(): Ctx {
  const [cfg, setCfg] = useState<Config | null>(null);
  const [status, setStatus] = useState<any>(null);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => {
    api<Config>("api/config").then(setCfg).catch(() => {});
    api("api/status").then(setStatus).catch(() => {});
  }, []);
  useEffect(reload, [reload]);
  useFocusEffect(useCallback(() => {
    reload();
    const t = setInterval(() => setTick((x) => x + 1), 1000);
    const st = setInterval(() => api("api/status").then(setStatus).catch(() => {}), 5000);
    return () => { clearInterval(t); clearInterval(st); };
  }, [reload]));
  return { cfg, status, tick, reload };
}

const openCam = (c: { id: string; name: string }) => router.push({ pathname: "/camera/[id]", params: { id: c.id, name: c.name } });
const camStatus = (ctx: Ctx, id: string) => (ctx.status?.cameras ?? []).find((c: any) => c.id === id);

export function Card({ title: t, children, pad = true, right }: { title?: string; children: React.ReactNode; pad?: boolean; right?: React.ReactNode }) {
  return (
    <View style={s.card}>
      {!!t && <View style={s.cardHead}><Text style={s.cardT} numberOfLines={1}>{t}</Text>{right}</View>}
      {children}
    </View>
  );
}

// ------------------------------------------------------------------ snapshot tile
function Snapshot({ cam, ctx, refresh, aspect, showName = true, compact }: { cam: Camera; ctx: Ctx; refresh: number; aspect: number; showName?: boolean; compact?: boolean }) {
  const st = camStatus(ctx, cam.id);
  const slot = Math.floor(ctx.tick / Math.max(1, refresh));
  const objs: string[] = [...new Set<string>((st?.objects ?? []).map((o: any) => o.sub_label || o.label))];
  return (
    <Pressable onPress={() => openCam(cam)} style={({ pressed }) => [s.snap, { aspectRatio: aspect }, pressed && { opacity: 0.85 }]}>
      <Image source={media(`api/cameras/${cam.id}/latest.jpg?h=${compact ? 240 : 480}&t=${slot}`)} style={StyleSheet.absoluteFill}
        contentFit="cover" cachePolicy="none" transition={0} />
      {showName && <Text style={[s.snapName, compact && { fontSize: 13.5 }]} numberOfLines={1}>{cam.name}</Text>}
      <View style={s.snapBadges}>
        {st?.motion && <Ionicons name="walk" size={compact ? 13 : 15} color="#fff" />}
        <View style={[s.dot, { backgroundColor: st?.status === "offline" ? C.bad : C.good }]} />
      </View>
      {objs.length > 0 && <View style={s.objs}>{objs.slice(0, compact ? 1 : 3).map((o) => <Text key={o} style={s.obj}>{o}</Text>)}</View>}
    </Pressable>
  );
}

const ASPECT: Record<string, number> = { "16:9": 16 / 9, "4:3": 4 / 3, "1:1": 1, "9:16": 9 / 16 };

function CameraW({ w, ctx }: { w: Widget; ctx: Ctx }) {
  const cam = ctx.cfg?.cameras.find((c) => c.id === w.o.camera) ?? (w.o.camera ? null : ctx.cfg?.cameras[0]);
  if (!ctx.cfg) return <View style={[s.snap, { aspectRatio: 16 / 9 }]} />;
  if (!cam) return <Card title={w.title || "Camera"}><Text style={s.muted}>Camera not found. Edit this widget to pick one.</Text></Card>;
  return <Snapshot cam={cam} ctx={ctx} refresh={w.o.refresh ?? 3} aspect={ASPECT[w.o.aspect] ?? 16 / 9} showName={w.o.showName !== false} compact={w.size === "half"} />;
}

function CamerasW({ w, ctx }: { w: Widget; ctx: Ctx }) {
  const cams = (ctx.cfg?.cameras ?? []).filter((c) => !w.o.group || c.group === w.o.group);
  const cols = Math.max(1, Math.min(3, w.size === "half" ? 1 : w.o.columns ?? 2));
  return (
    <Card title={w.title || (w.o.group || "Cameras")} pad={false}>
      <View style={s.grid}>
        {cams.map((c) => (
          <View key={c.id} style={{ width: `${100 / cols}%`, padding: 4 }}>
            <Snapshot cam={c} ctx={ctx} refresh={w.o.refresh ?? 4} aspect={16 / 9} compact={cols > 1} />
          </View>
        ))}
        {!cams.length && <Text style={[s.muted, { padding: 4 }]}>No cameras{w.o.group ? ` in ${w.o.group}` : ""}.</Text>}
      </View>
    </Card>
  );
}

// ------------------------------------------------------------------ events
function EventsW({ w, ctx }: { w: Widget; ctx: Ctx }) {
  const [evs, setEvs] = useState<Event[] | null>(null);
  const n = Math.max(1, Math.min(20, w.o.count ?? 5));
  const slot = Math.floor(ctx.tick / 10);
  useEffect(() => {
    const p = new URLSearchParams({ limit: String(n) });
    if (w.o.label) p.set("label", w.o.label);
    if (w.o.camera) p.set("camera", w.o.camera);
    api<Event[]>(`api/events?${p}`).then(setEvs).catch(() => {});
  }, [n, w.o.label, w.o.camera, slot]);
  const name = (id: string) => ctx.cfg?.cameras.find((c) => c.id === id)?.name ?? title(id);
  const half = w.size === "half";
  return (
    <Card title={w.title || "Recent events"} pad={false} right={<Pressable onPress={() => router.push("/events")} hitSlop={10}><Text style={s.link}>All</Text></Pressable>}>
      <View>
        {evs === null ? <Text style={s.muted}>Loading…</Text>
          : !evs.length ? <Text style={s.muted}>Nothing yet.</Text>
          : half ? evs.map((e) => (
            <Pressable key={e.id} onPress={() => router.push({ pathname: "/event/[id]", params: { id: e.id } })} style={s.miniEv}>
              <Image source={media(`api/events/${e.id}/thumb.jpg`)} style={s.miniImg} contentFit="cover" />
              <View style={{ flex: 1 }}>
                <Text style={s.miniT} numberOfLines={1}>{title(e.sub_label || e.label)}</Text>
                <Text style={s.muted} numberOfLines={1}>{new Date(e.start * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</Text>
              </View>
            </Pressable>))
          : evs.map((e) => <EventRow key={e.id} ev={e} camName={name(e.camera)} flat />)}
      </View>
    </Card>
  );
}

// ------------------------------------------------------------------ recent detections (thumbnail strip, like the web)
function DetectionsW({ w, ctx }: { w: Widget; ctx: Ctx }) {
  const [evs, setEvs] = useState<Event[] | null>(null);
  const slot = Math.floor(ctx.tick / 10);
  const size = w.size === "half" ? 84 : (w.o.big ? 132 : 104);
  useEffect(() => {
    const p = new URLSearchParams({ limit: "30" });
    if (w.o.label) p.set("label", w.o.label);
    if (w.o.camera) p.set("camera", w.o.camera);
    api<Event[]>(`api/events?${p}`).then(setEvs).catch(() => {});
  }, [w.o.label, w.o.camera, slot]);
  return (
    <Card title={w.title || "Recent detections"}>
      {evs === null ? <Text style={s.muted}>Loading…</Text> : !evs.length ? <Text style={s.muted}>No detections yet.</Text> :
        <ScrollView showsVerticalScrollIndicator={false} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10 }}>
          {evs.map((e) => (
            <Pressable key={e.id} onPress={() => router.push({ pathname: "/event/[id]", params: { id: e.id } })} style={({ pressed }) => [{ width: size }, pressed && { opacity: 0.8 }]}>
              <View style={{ width: size, height: size, borderRadius: 12, overflow: "hidden", backgroundColor: C.panel2 }}>
                <Image source={media(`api/events/${e.id}/thumb.jpg`)} style={StyleSheet.absoluteFill} contentFit="cover" cachePolicy={e.end ? "disk" : "none"} />
                {!e.end && <View style={s.newDot} />}
              </View>
              <View style={s.detTm}>
                <Ionicons name={iconOf(e.label) as any} size={13} color={colorOf(e.label)} />
                <Text style={s.detTmT}>{new Date(e.start * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</Text>
              </View>
            </Pressable>))}
        </ScrollView>}
    </Card>
  );
}

// ------------------------------------------------------------------ counts
const KINDS = [["person", "People"], ["vehicle", "Vehicles"], ["animal", "Animals"], ["package", "Packages"]] as const;
const SAMPLE: Record<string, string> = { person: "person", vehicle: "car", animal: "dog", package: "package" };

function CountsW({ w, ctx }: { w: Widget; ctx: Ctx }) {
  const [counts, setCounts] = useState<Record<string, number> | null>(null);
  const period = w.o.period ?? "today";
  const slot = Math.floor(ctx.tick / 30);
  useEffect(() => {
    const now = Date.now() / 1000;
    const mid = new Date(); mid.setHours(0, 0, 0, 0);
    const after = period === "24h" ? now - 86400 : period === "7d" ? now - 7 * 86400 : mid.getTime() / 1000;
    api<Event[]>(`api/events?after=${after}&limit=500`).then((evs) => {
      const c: Record<string, number> = {};
      evs.forEach((e) => { const k = kindOf(e.label); c[k] = (c[k] ?? 0) + 1; });
      setCounts(c);
    }).catch(() => {});
  }, [period, slot]);
  const label = { today: "Today", "24h": "Last 24 hours", "7d": "Last 7 days" }[period as string] ?? "Today";
  const half = w.size === "half";
  return (
    <Card title={w.title || label}>
      <View style={[s.counts, half && { flexWrap: "wrap" }]}>
        {KINDS.map(([k, l]) => (
          <Pressable key={k} style={half ? [s.count, { flex: 0, width: "50%" }] : s.count} onPress={() => router.push({ pathname: "/events", params: { label: k === "person" || k === "package" ? k : "" } })}>
            <Ionicons name={iconOf(SAMPLE[k]) as any} size={20} color={colorOf(SAMPLE[k])} />
            <Text style={[s.countN, { color: colorOf(SAMPLE[k]) }]}>{counts ? counts[k] ?? 0 : "–"}</Text>
            <Text style={s.countL}>{l}</Text>
          </Pressable>
        ))}
      </View>
    </Card>
  );
}

// ------------------------------------------------------------------ status
const gb = (b: number) => b >= 1e12 ? `${(b / 1e12).toFixed(1)} TB` : `${Math.round(b / 1e9)} GB`;

function StatusW({ w, ctx }: { w: Widget; ctx: Ctx }) {
  const st = ctx.status;
  const cams: any[] = st?.cameras ?? [];
  const online = cams.filter((c) => c.status !== "offline").length;
  const used = st?.storage?.total ? st.storage.used / st.storage.total : 0;
  const inf = st?.detector?.inference_ms;
  const items = [
    { ic: "videocam", v: st ? `${online}/${cams.length}` : "–", l: "Cameras online", bad: st && online < cams.length },
    { ic: "radio-button-on", v: st ? String(st.active_events ?? 0) : "–", l: "Live events", hot: (st?.active_events ?? 0) > 0 },
    { ic: "server", v: st?.storage?.total ? `${Math.round(used * 100)}%` : "–", l: st?.storage?.free ? `${gb(st.storage.free)} free` : "Storage", bad: used > 0.95 },
    { ic: "hardware-chip", v: inf ? `${Math.round(inf)} ms` : st?.detector?.error ? "Off" : "–", l: "Detector" },
  ];
  const half = w.size === "half";
  return (
    <Card title={w.title || "System"}>
      <View style={[s.counts, { flexWrap: "wrap" }]}>
        {items.map((i) => (
          <View key={i.l} style={[s.stat, { width: half ? "50%" : "25%" }]}>
            <Ionicons name={i.ic as any} size={17} color={i.bad ? C.bad : i.hot ? C.accent : C.text2} />
            <Text style={[s.countN, i.bad && { color: C.bad }]}>{i.v}</Text>
            <Text style={s.countL} numberOfLines={1}>{i.l}</Text>
          </View>
        ))}
      </View>
      {st && online < cams.length && (
        <Text style={[s.muted, { marginTop: 8, color: C.bad }]} numberOfLines={2}>
          Offline: {cams.filter((c) => c.status === "offline").map((c) => c.name).join(", ")}
        </Text>)}
    </Card>
  );
}

// ------------------------------------------------------------------ detection switches
function DetectionW({ w, ctx }: { w: Widget; ctx: Ctx }) {
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [local, setLocal] = useState<Record<string, boolean>>({});
  const pick: string[] = w.o.cameras ?? [];
  const cams = (ctx.cfg?.cameras ?? []).filter((c) => !pick.length || pick.includes(c.id));
  const set = async (id: string, on: boolean) => {
    setLocal((x) => ({ ...x, [id]: on })); setBusy((b) => ({ ...b, [id]: true }));
    try { await api(`api/cameras/${id}/detect`, { json: { enabled: on } }); ctx.reload(); }
    catch { setLocal((x) => ({ ...x, [id]: !on })); }
    setBusy((b) => ({ ...b, [id]: false }));
  };
  return (
    <Card title={w.title || "Detection"}>
      {cams.map((c, i) => {
        const on = local[c.id] ?? camStatus(ctx, c.id)?.detect ?? true;
        return (
          <View key={c.id} style={[s.swRow, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.line }]}>
            <Text style={s.swT} numberOfLines={1}>{c.name}</Text>
            <Switch value={on} disabled={busy[c.id]} onValueChange={(v) => set(c.id, v)} trackColor={{ true: C.accent, false: C.panel3 }} thumbColor="#fff" />
          </View>
        );
      })}
      {!cams.length && <Text style={s.muted}>No cameras.</Text>}
    </Card>
  );
}

// ------------------------------------------------------------------ Reolink camera controls
export const CONTROL_ITEMS: [string, string][] = [["floodlight", "Floodlight"], ["siren", "Siren"], ["ir", "Night vision"], ["daynight", "Day / night"],
  ["status_led", "Status light"], ["auto_track", "Auto-tracking"], ["privacy_mask", "Privacy mask"], ["push", "Reolink alerts"], ["recording", "SD recording"]];
const DN: Record<string, string> = { Auto: "Auto", Color: "Color", "Black&White": "B&W", On: "On", Off: "Off" };

function ControlsW({ w, ctx }: { w: Widget; ctx: Ctx }) {
  const cams = (ctx.cfg?.cameras ?? []).filter((c) => c.reolink);
  const cam = cams.find((c) => c.id === w.o.camera) ?? (w.o.camera ? undefined : cams[0]);
  const [f, setF] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const slot = Math.floor(ctx.tick / 30);
  useEffect(() => {
    if (!cam) return;
    api<any>(`api/cameras/${cam.id}/reolink`).then((r) => { setF(r.features); setErr(null); }).catch((e) => setErr(e.message));
  }, [cam?.id, slot]);
  const set = async (feature: string, value: any) => {
    if (!cam || busy) return;
    setBusy(true); Haptics.selectionAsync();
    try { const r = await api<any>(`api/cameras/${cam.id}/reolink`, { json: { feature, value } }); if (r?.features) setF(r.features); }
    catch (e: any) { setErr(e.message); }
    setBusy(false);
  };
  const show: string[] = w.o.show?.length ? w.o.show : CONTROL_ITEMS.map((x) => x[0]);
  const has = (k: string) => f && f[k] && show.includes(k);
  if (!cam) return <Card title={w.title || "Camera controls"}><Text style={s.muted}>{cams.length ? "Camera not found. Edit this widget to pick one." : "No Reolink cameras."}</Text></Card>;
  const Seg = ({ k, opts }: { k: string; opts: string[] }) => (
    <View style={s.seg}>{opts.map((o) => (
      <Pressable key={o} onPress={() => f[k].value !== o && set(k, o)} style={[s.segB, f[k].value === o && s.segOn]}>
        <Text style={[s.segT, f[k].value === o && { color: C.text }]}>{DN[o] ?? o}</Text>
      </Pressable>))}</View>);
  const Toggle = ({ k, l, ic }: { k: string; l: string; ic: string }) => (
    <View style={s.swRow}><Ionicons name={ic as any} size={18} color={C.text2} style={{ marginRight: 10 }} /><Text style={s.swT}>{l}</Text>
      <Switch value={!!f[k].on} disabled={busy} onValueChange={(v) => set(k, v)} trackColor={{ true: C.accent, false: C.panel3 }} thumbColor="#fff" /></View>);
  return (
    <Card title={w.title || cam.name} right={busy ? <ActivityIndicator size="small" color={C.accent} /> : null}>
      {!f ? <Text style={s.muted}>{err ?? "Asking the camera…"}</Text> : <>
        {(has("floodlight") || has("siren")) && (
          <View style={s.bigRow}>
            {has("floodlight") && (
              <Pressable onPress={() => set("floodlight", { on: !f.floodlight.on })} style={[s.big, f.floodlight.on && s.bigOn]}>
                <Ionicons name={f.floodlight.on ? "bulb" : "bulb-outline"} size={24} color={f.floodlight.on ? "#ffd75e" : C.text} />
                <Text style={[s.bigT, f.floodlight.on && { color: "#ffd75e" }]}>{f.floodlight.on ? "Light on" : "Floodlight"}</Text>
              </Pressable>)}
            {has("siren") && (
              <Pressable onLongPress={() => set("siren", { action: "off" })} onPress={() => Alert.alert(`Sound the siren on ${cam.name}?`, undefined,
                [{ text: "Cancel", style: "cancel" }, { text: "Sound siren", style: "destructive", onPress: () => set("siren", { action: "play", times: 1 }) }])} style={[s.big, s.bigWarn]}>
                <Ionicons name="megaphone" size={24} color="#fff" /><Text style={s.bigT}>Siren</Text>
              </Pressable>)}
          </View>)}
        {has("ir") && <View style={s.ctlRow}><Text style={s.ctlL}>Night vision</Text><Seg k="ir" opts={f.ir.options} /></View>}
        {has("daynight") && <View style={s.ctlRow}><Text style={s.ctlL}>Day / night</Text><Seg k="daynight" opts={f.daynight.options} /></View>}
        {has("status_led") && <View style={s.ctlRow}><Text style={s.ctlL}>Status light</Text><Seg k="status_led" opts={f.status_led.options} /></View>}
        {has("auto_track") && <Toggle k="auto_track" l="Auto-tracking" ic="locate" />}
        {has("privacy_mask") && <Toggle k="privacy_mask" l="Privacy mask" ic="eye-off" />}
        {has("push") && <Toggle k="push" l="Reolink app alerts" ic="notifications" />}
        {has("recording") && <Toggle k="recording" l="Record to SD card" ic="save" />}
        {!!err && <Text style={[s.muted, { color: C.bad, marginTop: 6 }]}>{err}</Text>}
      </>}
    </Card>
  );
}

// ------------------------------------------------------------------ shortcuts
export const SHORTCUTS: Record<string, { l: string; ic: string; go: () => void }> = {
  events: { l: "Events", ic: "notifications", go: () => router.push("/events") },
  cameras: { l: "Cameras", ic: "grid", go: () => router.push("/cameras") },
  search: { l: "AI search", ic: "sparkles", go: () => router.push("/search") },
  favorites: { l: "Favorites", ic: "star", go: () => router.push({ pathname: "/events", params: { favorite: "1" } }) },
  faces: { l: "Faces", ic: "happy", go: () => router.push({ pathname: "/camera/[id]", params: { id: "_", name: "Faces", hash: "#/faces" } }) },
  web: { l: "Full web UI", ic: "globe", go: () => router.push({ pathname: "/camera/[id]", params: { id: "_", name: "Sentinel", hash: "#/home" } }) },
  settings: { l: "Settings", ic: "settings", go: () => router.push("/settings") },
};

function ShortcutsW({ w, ctx }: { w: Widget; ctx: Ctx }) {
  const items: string[] = w.o.items ?? [];
  const btns = items.map((k) => {
    if (k.startsWith("cam:")) {
      const c = ctx.cfg?.cameras.find((x) => x.id === k.slice(4));
      return c ? { k, l: c.name, ic: "videocam", go: () => openCam(c) } : null;
    }
    const sc = SHORTCUTS[k];
    return sc ? { k, ...sc } : null;
  }).filter(Boolean) as { k: string; l: string; ic: string; go: () => void }[];
  return (
    <Card title={w.title}>
      <View style={s.sc}>
        {btns.map((b) => (
          <Pressable key={b.k} onPress={b.go} style={({ pressed }) => [s.scBtn, w.size === "half" && { width: "100%" }, pressed && { opacity: 0.7 }]}>
            <Ionicons name={b.ic as any} size={18} color={C.accent} />
            <Text style={s.scT} numberOfLines={1}>{b.l}</Text>
          </Pressable>
        ))}
        {!btns.length && <Text style={s.muted}>No shortcuts. Edit this widget to add some.</Text>}
      </View>
    </Card>
  );
}

function HeadingW({ w }: { w: Widget }) {
  return <Text style={s.heading}>{w.o.text || w.title || "Section"}</Text>;
}

export function WidgetView({ w, ctx }: { w: Widget; ctx: Ctx }) {
  switch (w.type) {
    case "camera": return <CameraW w={w} ctx={ctx} />;
    case "cameras": return <CamerasW w={w} ctx={ctx} />;
    case "events": return <EventsW w={w} ctx={ctx} />;
    case "detections": return <DetectionsW w={w} ctx={ctx} />;
    case "counts": return <CountsW w={w} ctx={ctx} />;
    case "status": return <StatusW w={w} ctx={ctx} />;
    case "detection": return <DetectionW w={w} ctx={ctx} />;
    case "controls": return <ControlsW w={w} ctx={ctx} />;
    case "shortcuts": return <ShortcutsW w={w} ctx={ctx} />;
    case "heading": return <HeadingW w={w} />;
    default: return <Card><Text style={s.muted}>Unknown widget</Text></Card>;
  }
}

export const s = StyleSheet.create({
  // Widgets have no box of their own: the title and contents sit on the page and line up with the other widgets.
  card: { backgroundColor: "transparent", paddingVertical: 4, overflow: "hidden" },
  cardHead: { flexDirection: "row", alignItems: "center", height: 26, marginBottom: 10 },
  cardT: { color: C.text, fontWeight: "700", fontSize: 17, flex: 1 },
  link: { color: C.accent, fontWeight: "600" },
  muted: { color: C.muted, fontSize: 13 },
  snap: { width: "100%", borderRadius: 16, overflow: "hidden", backgroundColor: "#000" },
  snapName: { position: "absolute", top: 10, left: 12, right: 40, color: "#fff", fontWeight: "700", fontSize: 16, textShadowColor: "#000", textShadowRadius: 6 },
  snapBadges: { position: "absolute", top: 12, right: 12, flexDirection: "row", gap: 6, alignItems: "center" },
  dot: { width: 9, height: 9, borderRadius: 5 },
  objs: { position: "absolute", left: 10, bottom: 8, flexDirection: "row", gap: 5 },
  obj: { color: "#fff", backgroundColor: "rgba(0,0,0,.55)", paddingHorizontal: 8, paddingVertical: 2, borderRadius: 99, fontSize: 11.5, fontWeight: "600", overflow: "hidden", textTransform: "capitalize" },
  grid: { flexDirection: "row", flexWrap: "wrap", margin: -4 },
  counts: { flexDirection: "row" },
  count: { flex: 1, alignItems: "center", gap: 2, paddingVertical: 4 },
  stat: { alignItems: "flex-start", gap: 2, paddingVertical: 4 },
  countN: { color: C.text, fontSize: 26, fontWeight: "700", fontVariant: ["tabular-nums"], letterSpacing: -0.5 },
  countL: { color: C.muted, fontSize: 12 },
  miniEv: { flexDirection: "row", gap: 10, alignItems: "center", paddingBottom: 10 },
  miniImg: { width: 54, height: 40, borderRadius: 8, backgroundColor: "#000" },
  miniT: { color: C.text, fontWeight: "600", fontSize: 13.5 },
  swRow: { flexDirection: "row", alignItems: "center", paddingVertical: 6 },
  swT: { color: C.text, fontSize: 15, flex: 1 },
  sc: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  scBtn: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: C.panel2, borderRadius: 12, paddingHorizontal: 12, height: 44, minWidth: "47%", flexGrow: 1 },
  scT: { color: C.text, fontWeight: "600", fontSize: 14, flexShrink: 1 },
  bigRow: { flexDirection: "row", gap: 10, marginBottom: 8 },
  big: { flex: 1, alignItems: "center", gap: 6, paddingVertical: 14, borderRadius: 14, backgroundColor: C.panel2 },
  bigOn: { backgroundColor: "#3a3013", borderWidth: 1.5, borderColor: "#f5c842aa" },
  bigWarn: { backgroundColor: "#4a1622" },
  bigT: { color: C.text, fontWeight: "700", fontSize: 13.5 },
  ctlRow: { flexDirection: "row", alignItems: "center", paddingVertical: 7, gap: 10 },
  ctlL: { color: C.text, fontSize: 15, flex: 1 },
  seg: { flexDirection: "row", backgroundColor: C.panel2, borderRadius: 10, padding: 3 },
  segB: { paddingHorizontal: 11, height: 30, borderRadius: 8, justifyContent: "center" },
  segOn: { backgroundColor: C.panel3 },
  segT: { color: C.muted, fontWeight: "600", fontSize: 13 },
  newDot: { position: "absolute", top: 7, left: 7, width: 9, height: 9, borderRadius: 5, backgroundColor: C.good },
  detTm: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4, marginTop: 5 },
  detTmT: { color: C.muted, fontSize: 12, fontVariant: ["tabular-nums"] },
  heading: { color: C.text, fontSize: 22, fontWeight: "800", marginTop: 8, marginBottom: -2, marginHorizontal: 2 },
});
