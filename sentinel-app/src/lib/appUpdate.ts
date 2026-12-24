import { useEffect, useState } from "react";
import { Platform } from "react-native";
import * as Application from "expo-application";
import { File, Paths } from "expo-file-system";
import * as IntentLauncher from "expo-intent-launcher";
import * as SecureStore from "expo-secure-store";
import { api, authHeaders, url } from "./api";

/** In-app updates. The phone asks its Sentinel server whether a newer app build exists; Sentinel fetches the .apk and
 *  hands it over, so the app never needs to know (or show) where builds are published. */
export type AppRelease = { version?: string; build?: number; size?: number; notes?: string; published?: string; available: boolean; error?: string | null; checked?: number };

export const installedVersion = Application.nativeApplicationVersion ?? "?";
export const installedBuild = Number(Application.nativeBuildVersion) || 0;

const AUTO_KEY = "sentinel.appUpdate.auto";
const EVERY = 6 * 3600e3;
let latest: AppRelease | null = null;
let lastCheck = 0;
let auto = true;
const listeners = new Set<(r: AppRelease | null) => void>();
const emit = () => listeners.forEach((fn) => fn(latest));

export async function loadUpdatePrefs() {
  try { auto = (await SecureStore.getItemAsync(AUTO_KEY)) !== "0"; } catch { /* keep default */ }
  return auto;
}
export const getAutoCheck = () => auto;
export async function setAutoCheck(on: boolean) { auto = on; await SecureStore.setItemAsync(AUTO_KEY, on ? "1" : "0"); }

export async function checkForUpdate(force = false): Promise<AppRelease> {
  const r = await api<AppRelease>(`api/app/update?build=${installedBuild}${force ? "&force=1" : ""}`);
  latest = { ...r, checked: Date.now() };
  lastCheck = Date.now();
  emit();
  return latest;
}

/** When the app opens or comes back: check now and then, if automatic checks are on. Never throws. */
export async function maybeCheck() {
  if (Platform.OS !== "android" || !auto || Date.now() - lastCheck < EVERY) return;
  lastCheck = Date.now();
  try { await checkForUpdate(); } catch { /* server unreachable or older than 2.26: try again later */ }
}

export function useAppUpdate() {
  const [r, setR] = useState<AppRelease | null>(latest);
  useEffect(() => { listeners.add(setR); return () => { listeners.delete(setR); }; }, []);
  return r;
}

export const mb = (b?: number) => (b ? `${Math.round(b / 1e6)} MB` : "");

/** Download the build through Sentinel, then hand it to Android's installer. Resolves when the installer is open. */
export async function downloadAndInstall(build: number, onProgress: (done: number, total: number) => void, signal?: AbortSignal) {
  const dest = new File(Paths.cache, `sentinel-update-${build}.apk`);
  if (dest.exists) dest.delete();
  const task = File.createDownloadTask(url(`api/app/apk?build=${build}`), dest, {
    headers: authHeaders(),
    onProgress: ({ bytesWritten, totalBytes }) => onProgress(bytesWritten, totalBytes),
    signal,
  });
  const file = await task.downloadAsync();
  if (!file) throw new Error("The download was stopped");
  if (file.size < 1e6) { // an error page rather than an app
    let msg = "The download didn't finish. Try again.";
    try { msg = JSON.parse(file.textSync()).error ?? msg; } catch { /* not JSON */ }
    file.delete();
    throw new Error(msg);
  }
  await IntentLauncher.startActivityAsync("android.intent.action.VIEW", {
    data: file.contentUri,
    type: "application/vnd.android.package-archive",
    flags: 1, // FLAG_GRANT_READ_URI_PERMISSION, so the installer can read our file
  });
}
