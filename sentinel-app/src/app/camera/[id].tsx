import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { Stack, useLocalSearchParams } from "expo-router";
import { WebView, WebViewMessageEvent } from "react-native-webview";
import * as Haptics from "expo-haptics";
import { api, Config, getSession, webUrl } from "../../lib/api";
import { TalkButton, useTalk } from "../../lib/TalkButton";
import { C } from "../../lib/theme";

/** Live view, vertical timeline, PTZ, camera controls and presets come from Sentinel's web UI (same code, always in sync).
 *  Talking records natively, because the web page's microphone would need HTTPS: Sentinel 2.20+ shows a big mic in its
 *  Controls tab and tells the app when it's held; with an older Sentinel the app shows its own floating button.
 *  It runs embedded without its own navigation; the session token signs the web view in via a cookie. */
export default function CameraScreen() {
  const { id, name, t, hash } = useLocalSearchParams<{ id: string; name?: string; t?: string; hash?: string }>();
  const [loading, setLoading] = useState(true);
  const src = useMemo(() => webUrl(hash ?? `#/camera/${id}${t ? `?t=${t}` : ""}`), [id, t, hash]);
  const [talk, setTalk] = useState(false);
  const [pageTalk, setPageTalk] = useState(false);  // the page has its own mic (Controls tab)
  const web = useRef<any>(null);  // the WebView (its ref type and React 19 refs disagree)
  const talker = useTalk(id);
  useEffect(() => {  // tell the page's mic what the recorder is doing
    web.current?.injectJavaScript(`window.sentinelTalkState && window.sentinelTalkState(${JSON.stringify(talker.state)}); true;`);
  }, [talker.state]);
  const onMessage = (e: WebViewMessageEvent) => {
    let m: any; try { m = JSON.parse(e.nativeEvent.data); } catch { return; }
    if (m?.type === "hello" && m.talk) setPageTalk(true);
    // Sentinel 2.21.2+ asks for a buzz the moment a talk button goes down or up (the page can't reliably vibrate itself).
    if (m?.type === "haptic") m.kind === "release" ? Haptics.selectionAsync() : Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (m?.type === "talk" && m.camera === id) { setPageTalk(true); m.on ? talker.start() : talker.finish(); }
  };
  useEffect(() => {
    if (hash) return;  // a web page (Faces, full UI), not a camera
    api<Config>("api/config").then((c) => setTalk(!!c.cameras.find((x) => x.id === id)?.talk)).catch(() => {});
  }, [id, hash]);
  return (
    <View style={{ flex: 1, backgroundColor: C.bg }}>
      <Stack.Screen options={{ title: name ?? "" }} />
      <WebView ref={web} onMessage={onMessage} injectedJavaScriptBeforeContentLoaded={`window.SENTINEL_APP = ${JSON.stringify({ talk: 1, haptics: 1, pushToken: getSession()?.pushToken || null })}; true;`}
        showsVerticalScrollIndicator={false} showsHorizontalScrollIndicator={false} source={{ uri: src }} style={{ flex: 1, backgroundColor: C.bg }}
        allowsInlineMediaPlayback mediaPlaybackRequiresUserAction={false} mediaCapturePermissionGrantType="grant"
        sharedCookiesEnabled thirdPartyCookiesEnabled javaScriptEnabled domStorageEnabled allowsFullscreenVideo
        onLoadEnd={() => setLoading(false)} originWhitelist={["*"]} />
      {talk && !loading && !pageTalk && <TalkButton camId={id} />}
      {loading && <View style={[StyleSheet.absoluteFill, { alignItems: "center", justifyContent: "center" }]}><ActivityIndicator color={C.accent} size="large" /></View>}
    </View>
  );
}
