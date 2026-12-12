import AsyncStorage from "@react-native-async-storage/async-storage";
import { api } from "./api";

/** Dashboards live on the Sentinel server (under "app" in /api/ui, next to the web UI's layout),
 *  so they survive reinstalls and are the same on every phone. A local copy makes the app start instantly. */

export type WidgetType = "camera" | "cameras" | "events" | "detections" | "counts" | "status" | "detection" | "controls" | "shortcuts" | "heading";
export type Size = "half" | "full";
export type Widget = { id: string; type: WidgetType; size: Size; title?: string; o: Record<string, any> };
export type Dashboard = { id: string; name: string; widgets: Widget[] };
export type AppLayout = { v: 1; dashboards: Dashboard[] };

const CACHE = "sentinel.dashboards";
export const uid = () => Math.random().toString(36).slice(2, 9);

export const CATALOG: { type: WidgetType; name: string; icon: string; desc: string; size: Size; o: Record<string, any> }[] = [
  { type: "camera", name: "Camera", icon: "videocam", desc: "One camera's picture, refreshed every few seconds. Tap to open it.", size: "full", o: { camera: "", aspect: "16:9", refresh: 3, showName: true } },
  { type: "cameras", name: "Camera grid", icon: "grid", desc: "All cameras, or one group, as a grid.", size: "full", o: { group: "", columns: 2, refresh: 4 } },
  { type: "events", name: "Recent events", icon: "notifications", desc: "The latest events, filtered by what or where.", size: "full", o: { count: 5, label: "", camera: "" } },
  { type: "detections", name: "Recent detections", icon: "images", desc: "The latest detections as a strip of thumbnails, like the web dashboard.", size: "full", o: { label: "", camera: "", big: false } },
  { type: "counts", name: "Detection counts", icon: "stats-chart", desc: "People, vehicles, animals and packages detected.", size: "full", o: { period: "today" } },
  { type: "status", name: "System status", icon: "pulse", desc: "Cameras online, storage, live events, detector speed.", size: "full", o: {} },
  { type: "detection", name: "Detection switches", icon: "toggle", desc: "Turn detection on or off per camera.", size: "full", o: { cameras: [] } },
  { type: "controls", name: "Camera controls", icon: "bulb", desc: "Floodlight, siren, night vision and more for a Reolink camera.", size: "full", o: { camera: "", show: ["floodlight", "siren", "ir", "daynight"] } },
  { type: "shortcuts", name: "Shortcuts", icon: "flash", desc: "Buttons for the pages you open most.", size: "full", o: { items: ["events", "search", "favorites"] } },
  { type: "heading", name: "Heading", icon: "text", desc: "A title to split the dashboard into sections.", size: "full", o: { text: "Outside" } },
];

export const newWidget = (type: WidgetType, over: Partial<Widget> = {}): Widget => {
  const c = CATALOG.find((x) => x.type === type)!;
  return { id: uid(), type, size: c.size, o: JSON.parse(JSON.stringify(c.o)), ...over };
};

export function defaultLayout(cameras: { id: string }[] = []): AppLayout {
  const w: Widget[] = [newWidget("detections"), newWidget("status"), newWidget("counts")];
  if (cameras[0]) w.push(newWidget("camera", { o: { ...newWidget("camera").o, camera: cameras[0].id } }));
  w.push(newWidget("cameras"), newWidget("events"), newWidget("shortcuts"));
  return { v: 1, dashboards: [{ id: uid(), name: "Home", widgets: w }] };
}

const valid = (l: any): l is AppLayout => l && Array.isArray(l.dashboards) && l.dashboards.length > 0;

export async function loadCached(): Promise<AppLayout | null> {
  try { const raw = await AsyncStorage.getItem(CACHE); const l = raw ? JSON.parse(raw) : null; return valid(l) ? l : null; } catch { return null; }
}

export async function loadLayout(): Promise<AppLayout | null> {
  const ui = await api<any>("api/ui");
  const l = ui?.app;
  if (valid(l)) { AsyncStorage.setItem(CACHE, JSON.stringify(l)).catch(() => {}); return l; }
  return null;
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
/** Saves locally at once and to the server shortly after (edits come in bursts). */
export function saveLayout(l: AppLayout) {
  AsyncStorage.setItem(CACHE, JSON.stringify(l)).catch(() => {});
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      const ui = (await api<any>("api/ui")) || {};   // keep the web UI's own layout
      await api("api/ui", { method: "PUT", json: { ...ui, app: l } });
    } catch { /* offline: the local copy is kept and saved next time */ }
  }, 800);
}
