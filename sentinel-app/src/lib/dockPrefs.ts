import { useEffect, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { router } from "expo-router";

/** The dock's shortcuts, picked by you and kept on this phone. A shortcut is one of the app's tabs, a Sentinel page,
 *  a camera's live view, or an app screen. Settings always stays, so you can always get back to change the dock. */
export type DockLabels = "all" | "active" | "none";
export type DockItem = { id: string; title: string; icon: string };
export type DockPrefs = { items: DockItem[]; labels: DockLabels };

export const MAX_ITEMS = 6;
export const LOCKED = "tab:settings";
export const TABS: DockItem[] = [
  { id: "tab:index", title: "Home", icon: "home" },
  { id: "tab:cameras", title: "Cameras", icon: "grid" },
  { id: "tab:events", title: "Events", icon: "notifications" },
  { id: "tab:search", title: "Search", icon: "sparkles" },
  { id: "tab:settings", title: "Settings", icon: "settings" },
];
/** Sentinel's own pages, opened in the app like Settings pages are. */
export const PAGES: (DockItem & { hash: string; summary: string })[] = [
  { id: "page:recordings", title: "Recordings", icon: "film", hash: "#/recordings", summary: "Browse every recording by day" },
  { id: "page:episodes", title: "Episodes", icon: "albums", hash: "#/episodes", summary: "Events grouped into stories" },
  { id: "page:detections", title: "Detections", icon: "images", hash: "#/detections", summary: "Every detection with its picture" },
  { id: "page:faces", title: "Faces", icon: "happy", hash: "#/faces", summary: "Known and unknown faces" },
  { id: "page:system", title: "System", icon: "server", hash: "#/system", summary: "Health, storage and services" },
];
export const SCREENS: (DockItem & { route: string; summary: string })[] = [
  { id: "screen:add-cameras", title: "Add cameras", icon: "add-circle", route: "/add-cameras", summary: "Find and add cameras" },
  { id: "screen:phone", title: "Alerts", icon: "phone-portrait", route: "/settings-phone", summary: "Notifications on this phone" },
];
export const DOCK_DEFAULTS: DockPrefs = { items: TABS, labels: "all" };

/** Opens a shortcut that isn't a tab. Tabs are opened by the dock itself. */
export function openShortcut(it: DockItem) {
  const [kind, key] = [it.id.slice(0, it.id.indexOf(":")), it.id.slice(it.id.indexOf(":") + 1)];
  if (kind === "page") { const p = PAGES.find((x) => x.id === it.id); if (p) router.push({ pathname: "/camera/[id]", params: { id: "_", name: p.title, hash: p.hash } }); }
  else if (kind === "cam") router.push({ pathname: "/camera/[id]", params: { id: key, name: it.title } });
  else if (kind === "screen") { const s = SCREENS.find((x) => x.id === it.id); if (s) router.push(s.route as any); }
}

const KEY = "sentinel.dock";
let prefs: DockPrefs = DOCK_DEFAULTS;
const subs = new Set<(p: DockPrefs) => void>();
const tidy = (p: Partial<DockPrefs>): DockPrefs => {
  const seen = new Set<string>();
  let items = (p.items ?? DOCK_DEFAULTS.items).filter((i) => i && typeof i.id === "string" && !seen.has(i.id) && seen.add(i.id));
  items = items.map((i) => TABS.find((t) => t.id === i.id) ?? PAGES.find((t) => t.id === i.id) ?? SCREENS.find((t) => t.id === i.id) ?? i)
    .map(({ id, title, icon }) => ({ id, title, icon }));
  if (!items.some((i) => i.id === LOCKED)) items.push(TABS.find((t) => t.id === LOCKED)!);
  if (items.length > MAX_ITEMS) items = [...items.filter((i) => i.id !== LOCKED).slice(0, MAX_ITEMS - 1), ...items.filter((i) => i.id === LOCKED)];
  return { items, labels: p.labels === "active" || p.labels === "none" ? p.labels : "all" };
};
export async function loadDockPrefs() {
  try { const raw = await AsyncStorage.getItem(KEY); prefs = tidy(raw ? JSON.parse(raw) : {}); } catch { prefs = DOCK_DEFAULTS; }
  subs.forEach((f) => f(prefs));
  return prefs;
}
export const getDockPrefs = () => prefs;
export async function saveDockPrefs(p: Partial<DockPrefs>) {
  prefs = tidy({ ...prefs, ...p });
  subs.forEach((f) => f(prefs));
  await AsyncStorage.setItem(KEY, JSON.stringify(prefs)).catch(() => {});
}
export function useDockPrefs() {
  const [p, setP] = useState(prefs);
  useEffect(() => { subs.add(setP); loadDockPrefs(); return () => { subs.delete(setP); }; }, []);
  return p;
}
