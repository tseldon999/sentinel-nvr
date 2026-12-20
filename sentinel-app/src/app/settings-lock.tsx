import { useEffect, useState } from "react";
import { Alert, ScrollView } from "react-native";
import { authenticate, getLockPrefs, LockPrefs, lockSupport, saveLockPrefs } from "../lib/lock";
import { Category, ChoiceDialog, Group, Note, Row, SwitchRow } from "../lib/prefs";
import { C } from "../lib/theme";

const AFTER: [number, string][] = [[0, "Right away"], [60, "After 1 minute"], [300, "After 5 minutes"], [900, "After 15 minutes"]];

export default function LockSettings() {
  const [lock, setLock] = useState<LockPrefs>(getLockPrefs());
  const [sup, setSup] = useState<{ biometrics: boolean; hasPin: boolean; label: string } | null>(null);
  useEffect(() => { lockSupport().then(setSup).catch(() => setSup({ biometrics: false, hasPin: false, label: "biometrics" })); }, []);
  const change = async (patch: Partial<LockPrefs>, confirm = true) => {
    const next = { ...lock, ...patch };
    if (patch.enabled && sup && !sup.biometrics && !(next.allowPin && sup.hasPin)) {
      Alert.alert("Set up a screen lock first", "Add a fingerprint or face (or a PIN) in your phone's security settings, then try again."); return;
    }
    if (confirm) { const r = await authenticate(patch.enabled === false ? "Turn off app lock" : "Confirm it's you"); if (!r.ok) return; }
    setLock(next); await saveLockPrefs(next);
  };
  const [picking, setPicking] = useState(false);
  return (
    <ScrollView style={{ backgroundColor: C.bg }} contentContainerStyle={{ paddingBottom: 40 }}>
      <Category>Unlock</Category>
      <Group>
        <SwitchRow icon="finger-print" color="#9aa0ff" title={`Unlock with ${sup?.label ?? "biometrics"}`} value={lock.enabled} onChange={(v) => change({ enabled: v })}
          summary={sup && !sup.biometrics ? (sup.hasPin ? "No fingerprint or face on this phone; it will ask for your PIN or pattern" : "Set up a fingerprint, face or screen lock first")
            : "Asks when Sentinel opens and after it's been in the background"} />
        <Row icon="time-outline" color="#9aa0ff" title="Lock again" summary={AFTER.find(([v]) => v === lock.after)?.[1] ?? "Right away"} disabled={!lock.enabled} onPress={() => setPicking(true)} />
        <SwitchRow icon="keypad-outline" color="#9aa0ff" title="Allow phone PIN instead" value={lock.allowPin} disabled={!lock.enabled} onChange={(v) => change({ allowPin: v }, !v)}
          summary={lock.allowPin ? "Use your PIN, pattern or password if fingerprint or face fails" : "Only fingerprint or face unlock Sentinel"} />
      </Group>
      <ChoiceDialog visible={picking} title="Lock again" message="How long Sentinel can be in the background before it asks again."
        options={AFTER} value={lock.after} onPick={(v) => change({ after: v }, false)} onClose={() => setPicking(false)} />
      <Note>App lock is kept on this phone only. Other phones signed in to Sentinel have their own setting.</Note>
    </ScrollView>
  );
}
