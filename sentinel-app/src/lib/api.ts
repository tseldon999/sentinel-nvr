import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import * as Device from "expo-device";

export type Session = { server: string; token: string | null; username?: string; pushToken?: string | null };
export type Event = {
  id: string; camera: string; label: string; sub_label: string | null; score: number; start: number; end: number | null;
  zones: string[]; loitering: boolean; favorite: boolean; description?: string | null;
};
export type Camera = { id: string; name: string; group: string; objects: string[]; ptz: boolean; talk: boolean; reolink?: boolean };
export type Config = { cameras: Camera[]; labels: string[]; ai: { enabled: boolean } };

const KEY = "sentinel.session";
let session: Session | null = null;
const listeners = new Set<(s: Session | null) => void>();

export const getSession = () => session;
export const onSession = (fn: (s: Session | null) => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
export async function loadSession() {
  try { const raw = await SecureStore.getItemAsync(KEY); session = raw ? JSON.parse(raw) : null; } catch { session = null; }
  return session;
}
export async function saveSession(s: Session | null) {
  session = s;
  if (s) await SecureStore.setItemAsync(KEY, JSON.stringify(s)); else await SecureStore.deleteItemAsync(KEY);
  listeners.forEach((fn) => fn(s));
}

export class ApiError extends Error { constructor(public status: number, msg: string) { super(msg); } }
export const authHeaders = (): Record<string, string> => session?.token ? { Authorization: `Bearer ${session.token}` } : {};
export const url = (path: string) => `${session?.server ?? ""}/${path.replace(/^\//, "")}`;
export const media = (path: string) => ({ uri: url(path), headers: authHeaders() });

export async function api<T = any>(path: string, init: { method?: string; json?: unknown } = {}): Promise<T> {
  if (!session) throw new ApiError(0, "Not signed in");
  const r = await fetch(url(path), {
    method: init.method ?? (init.json !== undefined ? "POST" : "GET"),
    headers: { ...authHeaders(), ...(init.json !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: init.json !== undefined ? JSON.stringify(init.json) : undefined,
  });
  if (r.status === 401) { await saveSession(null); throw new ApiError(401, "Signed out"); }
  if (!r.ok) { let m = r.statusText; try { m = (await r.json()).error ?? m; } catch {} throw new ApiError(r.status, m); }
  return (r.headers.get("content-type") ?? "").includes("json") ? r.json() : (r as unknown as T);
}

export function normalizeServer(input: string) {
  let s = input.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(s)) s = `http://${s}`;
  if (!/:\d+$/.test(s.replace(/^https?:\/\//, "")) && s.startsWith("http://")) s += ":5080";
  return s;
}

export async function login(serverInput: string, username: string, password: string): Promise<Session> {
  const server = normalizeServer(serverInput);
  const status = await fetch(`${server}/api/auth/status`).then((r) => r.json()).catch(() => { throw new Error(`Can't reach ${server}`); });
  let token: string | null = null;
  if (status.auth_required) {
    const r = await fetch(`${server}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password, device: `Sentinel app · ${Device.deviceName ?? Platform.OS}` }) });
    if (!r.ok) throw new Error(r.status === 401 ? "Wrong username or password" : `Login failed (${r.status})`);
    token = (await r.json()).token;
  }
  const s: Session = { server, token, username };
  await saveSession(s);
  return s;
}

/** URL that signs the embedded web UI in (cookie) and opens a page without Sentinel's own nav. */
export const webUrl = (hash: string) =>
  session?.token ? url(`api/auth/session?token=${encodeURIComponent(session.token)}&next=${encodeURIComponent(`/?embed=1${hash}`)}`) : url(`?embed=1${hash}`);
