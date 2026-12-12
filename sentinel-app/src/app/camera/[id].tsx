import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { Stack, useLocalSearchParams } from "expo-router";
import { WebView } from "react-native-webview";
import { api, Config, webUrl } from "../../lib/api";
import { TalkButton } from "../../lib/TalkButton";
import { C } from "../../lib/theme";

/** Live view, vertical timeline, PTZ, camera controls and presets come from Sentinel's web UI (same code, always in sync).
 *  Talking uses a native hold-to-talk button, because the web page's microphone would need HTTPS.
 *  It runs embedded without its own navigation; the session token signs the web view in via a cookie. */
export default function CameraScreen() {
  const { id, name, t, hash } = useLocalSearchParams<{ id: string; name?: string; t?: string; hash?: string }>();
  const [loading, setLoading] = useState(true);
  const src = useMemo(() => webUrl(hash ?? `#/camera/${id}${t ? `?t=${t}` : ""}`), [id, t, hash]);
  const [talk, setTalk] = useState(false);
  useEffect(() => {
    if (hash) return;  // a web page (Faces, full UI), not a camera
    api<Config>("api/config").then((c) => setTalk(!!c.cameras.find((x) => x.id === id)?.talk)).catch(() => {});
  }, [id, hash]);
  return (
    <View style={{ flex: 1, backgroundColor: C.bg }}>
      <Stack.Screen options={{ title: name ?? "" }} />
      <WebView showsVerticalScrollIndicator={false} showsHorizontalScrollIndicator={false} source={{ uri: src }} style={{ flex: 1, backgroundColor: C.bg }}
        allowsInlineMediaPlayback mediaPlaybackRequiresUserAction={false} mediaCapturePermissionGrantType="grant"
        sharedCookiesEnabled thirdPartyCookiesEnabled javaScriptEnabled domStorageEnabled allowsFullscreenVideo
        onLoadEnd={() => setLoading(false)} originWhitelist={["*"]} />
      {talk && !loading && <TalkButton camId={id} />}
      {loading && <View style={[StyleSheet.absoluteFill, { alignItems: "center", justifyContent: "center" }]}><ActivityIndicator color={C.accent} size="large" /></View>}
    </View>
  );
}
