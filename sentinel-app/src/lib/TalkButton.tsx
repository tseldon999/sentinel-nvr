import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, Animated, Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder } from "expo-audio";
import { authHeaders, url } from "./api";
import { C } from "./theme";

/** Hold to talk: records while held, then Sentinel plays the clip through the camera's speaker (via go2rtc).
 *  Works over plain HTTP because the app records natively; browsers would need HTTPS for the microphone. */
export type TalkState = "idle" | "rec" | "send" | "sent";
export const TALK_LABEL: Record<TalkState, string> = { idle: "Hold to talk", rec: "Talking… let go to send", send: "Sending…", sent: "Played on the camera" };

/** The recorder behind hold-to-talk: start() when pressed, finish() when let go. Used by the floating button and by
 *  the big mic in Sentinel's Controls tab (the web page tells the app when its button goes down and up). */
export function useTalk(camId: string) {
  const rec = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const [state, setState] = useState<TalkState>("idle");
  const started = useRef(0);
  const pulse = useRef(new Animated.Value(1)).current;
  const pressed = useRef(false);
  const recording = useRef(false);

  useEffect(() => {
    if (state !== "rec") { pulse.setValue(1); return; }
    const a = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 1.18, duration: 450, useNativeDriver: true }),
      Animated.timing(pulse, { toValue: 1, duration: 450, useNativeDriver: true })]));
    a.start();
    return () => a.stop();
  }, [state, pulse]);

  const start = async () => {
    pressed.current = true;
    const perm = await requestRecordingPermissionsAsync();
    if (!perm.granted) { Alert.alert("Microphone needed", "Allow Sentinel to use the microphone in your phone's settings to talk through cameras."); return; }
    await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
    await rec.prepareToRecordAsync();
    if (!pressed.current) return;  // let go while we were preparing
    rec.record();
    recording.current = true;
    started.current = Date.now();
    setState("rec");
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
  };

  const finish = async () => {
    pressed.current = false;
    if (!recording.current) return;
    recording.current = false;
    await rec.stop();
    await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true });
    if (Date.now() - started.current < 400 || !rec.uri) { setState("idle"); return; }  // a tap, not a message
    setState("send");
    try {
      const blob = await (await fetch(rec.uri)).blob();
      const r = await fetch(url(`api/cameras/${camId}/talk/clip`), { method: "POST", body: blob,
        headers: { ...authHeaders(), "Content-Type": "audio/mp4" } });
      if (!r.ok) {
        let msg = `HTTP ${r.status}`;
        try { msg = (await r.json()).error ?? msg; } catch {}
        throw new Error(msg);
      }
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setState("sent");
      setTimeout(() => setState("idle"), 1500);
    } catch (e: any) {
      setState("idle");
      Alert.alert("Couldn't talk through the camera", e?.message ?? String(e));
    }
  };

  return { state, start, finish, pulse };
}

export function TalkButton({ camId }: { camId: string }) {
  const { state, start, finish, pulse } = useTalk(camId);
  const label = TALK_LABEL[state];
  return (
    <View style={s.wrap} pointerEvents="box-none">
      {state !== "idle" && <Text style={s.pill}>{label}</Text>}
      <Animated.View style={{ transform: [{ scale: pulse }] }}>
        <Pressable onPressIn={start} onPressOut={finish} delayLongPress={10000} accessibilityLabel="Hold to talk"
          style={({ pressed: p }) => [s.btn, state === "rec" && { backgroundColor: C.accent }, p && state === "idle" && { opacity: 0.85 }]}>
          {state === "send" ? <ActivityIndicator color="#fff" /> : <Ionicons name={state === "sent" ? "checkmark" : "mic"} size={28} color="#fff" />}
        </Pressable>
      </Animated.View>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { position: "absolute", right: 18, bottom: 28, alignItems: "flex-end", gap: 10 },
  btn: { width: 64, height: 64, borderRadius: 32, backgroundColor: "rgba(30,30,34,.92)", alignItems: "center", justifyContent: "center",
    borderWidth: 1.5, borderColor: "rgba(255,255,255,.18)", elevation: 6, shadowColor: "#000", shadowOpacity: 0.4, shadowRadius: 10, shadowOffset: { width: 0, height: 4 } },
  pill: { color: "#fff", backgroundColor: "rgba(0,0,0,.75)", paddingHorizontal: 12, paddingVertical: 6, borderRadius: 99, overflow: "hidden", fontWeight: "600", fontSize: 13 },
});
