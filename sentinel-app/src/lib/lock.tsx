import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, AppStateStatus, Image, Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import * as LocalAuthentication from "expo-local-authentication";
import * as SecureStore from "expo-secure-store";
import { C } from "./theme";

/** App lock: fingerprint / face (or the phone's PIN, if allowed) before Sentinel shows anything. */

export type LockPrefs = { enabled: boolean; after: number; allowPin: boolean };  // after: seconds in the background before locking
const KEY = "sentinel.lock";
const DEFAULTS: LockPrefs = { enabled: false, after: 0, allowPin: true };
let prefs: LockPrefs = DEFAULTS;
const listeners = new Set<(p: LockPrefs) => void>();

export async function loadLockPrefs(): Promise<LockPrefs> {
  try { const raw = await SecureStore.getItemAsync(KEY); prefs = raw ? { ...DEFAULTS, ...JSON.parse(raw) } : DEFAULTS; } catch { prefs = DEFAULTS; }
  return prefs;
}
export const getLockPrefs = () => prefs;
export async function saveLockPrefs(p: LockPrefs) {
  prefs = p;
  await SecureStore.setItemAsync(KEY, JSON.stringify(p));
  listeners.forEach((fn) => fn(p));
}

/** What this phone can do: which biometrics are set up, and whether a PIN/pattern exists as a fallback. */
export async function lockSupport() {
  const [hw, enrolled, types, level] = await Promise.all([
    LocalAuthentication.hasHardwareAsync(), LocalAuthentication.isEnrolledAsync(),
    LocalAuthentication.supportedAuthenticationTypesAsync(), LocalAuthentication.getEnrolledLevelAsync()]);
  const face = types.includes(LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION);
  const finger = types.includes(LocalAuthentication.AuthenticationType.FINGERPRINT);
  return {
    biometrics: hw && enrolled,
    hasPin: level >= LocalAuthentication.SecurityLevel.SECRET,
    label: finger && face ? "fingerprint or face" : face ? "face" : finger ? "fingerprint" : "biometrics",
  };
}

let authenticating = false;
let lastUnlock = 0;

export async function authenticate(reason = "Unlock Sentinel"): Promise<{ ok: boolean; error?: string }> {
  authenticating = true;
  try {
    const r = await LocalAuthentication.authenticateAsync({
      promptMessage: reason, promptSubtitle: "Sentinel NVR", cancelLabel: "Cancel",
      disableDeviceFallback: !prefs.allowPin, requireConfirmation: false,
    });
    if (r.success) { lastUnlock = Date.now(); return { ok: true }; }
    return { ok: false, error: r.error };
  } finally {
    // The PIN screen is a separate Android activity: ignore the background/foreground bounce it causes.
    setTimeout(() => { authenticating = false; }, 1500);
  }
}

const ERRORS: Record<string, string> = {
  lockout: "Too many attempts. Use your phone's PIN, or wait and try again.",
  not_enrolled: "No fingerprint or face is set up on this phone.",
  passcode_not_set: "Set a screen lock on this phone first.",
  not_available: "Biometrics aren't available right now.",
};

/** Wraps the app: shows the lock screen on start and after the app has been in the background long enough. */
export function LockGate({ active, children }: { active: boolean; children: React.ReactNode }) {
  const [p, setP] = useState<LockPrefs | null>(null);
  const [locked, setLocked] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);
  const bgAt = useRef<number | null>(null);

  useEffect(() => {
    loadLockPrefs().then((x) => { setP(x); setLocked(x.enabled); });
    const fn = (x: LockPrefs) => setP(x);
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }, []);

  const unlock = useCallback(async () => {
    setMsg(null);
    const r = await authenticate();
    if (r.ok) setLocked(false);
    else if (r.error && !["user_cancel", "system_cancel", "app_cancel"].includes(r.error)) setMsg(ERRORS[r.error] ?? "Didn't recognise you. Try again.");
  }, []);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (s: AppStateStatus) => {
      if (!prefs.enabled || authenticating || Date.now() - lastUnlock < 1500) return;
      if (s === "background") {
        bgAt.current = Date.now();
        if (prefs.after === 0) setLocked(true);  // lock now, so the recent-apps preview shows the lock screen
      } else if (s === "active" && bgAt.current) {
        if ((Date.now() - bgAt.current) / 1000 >= prefs.after) setLocked(true);
        bgAt.current = null;
      }
    });
    return () => sub.remove();
  }, []);

  const showLock = !!p?.enabled && active && locked;
  // Ask straight away when the lock screen appears with the app in front.
  useEffect(() => {
    if (showLock && AppState.currentState === "active" && !authenticating) unlock();
  }, [showLock, unlock]);

  if (!p) return <View style={{ flex: 1, backgroundColor: C.bg }} />;
  return (
    <View style={{ flex: 1 }}>
      {children}
      {showLock && (
        <View style={s.lock}>
          <Image source={require("../../assets/icon.png")} style={s.icon} />
          <Text style={s.t}>Sentinel is locked</Text>
          <Text style={s.sub}>{msg ?? "Unlock to see your cameras."}</Text>
          <Pressable style={({ pressed }) => [s.btn, pressed && { opacity: 0.8 }]} onPress={unlock}>
            <Ionicons name="finger-print" size={22} color="#fff" />
            <Text style={s.btnT}>Unlock</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  lock: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: C.bg, alignItems: "center", justifyContent: "center", padding: 30, zIndex: 1000, elevation: 1000 },
  icon: { width: 84, height: 84, borderRadius: 22, marginBottom: 22 },
  t: { color: C.text, fontSize: 22, fontWeight: "800" },
  sub: { color: C.muted, fontSize: 14.5, marginTop: 8, textAlign: "center", maxWidth: 300, lineHeight: 20 },
  btn: { flexDirection: "row", gap: 10, alignItems: "center", backgroundColor: C.accent, height: 52, paddingHorizontal: 30, borderRadius: 99, marginTop: 30 },
  btnT: { color: "#fff", fontWeight: "700", fontSize: 16.5 },
});
