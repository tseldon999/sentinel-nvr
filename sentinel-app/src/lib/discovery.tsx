import { useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { Image } from "expo-image";
import { api } from "./api";
import { C } from "./theme";

/** One row from /api/discover/quick (a camera, or one channel of a Reolink NVR). */
export type Found = {
  ip: string; brand?: string; model?: string; name?: string; channel?: number; firmware?: string; dual_lens?: boolean; adds_lens?: boolean; note?: string;
  nvr?: boolean; nvr_name?: string; online?: boolean; error?: string; auth_failed?: boolean; warning?: string;
  ptz?: boolean; doorbell?: boolean; speaker?: boolean;
  streams?: { main?: { width?: number; height?: number; codec?: string }; sub?: { width?: number; height?: number } };
  already_added?: boolean;
  suggested?: CameraCfg | null;
};
export type CameraCfg = { id: string; name: string; group: string; record_url: string; detect_url: string; talk?: string; ptz?: { type: string }; [k: string]: unknown };
export type QuickScan = { cameras: Found[]; needs_password: boolean; saved_password: boolean; username?: string; seconds?: number };

export const quickScan = (body: { host?: string; username?: string; password?: string } = {}) =>
  api<QuickScan>("api/discover/quick", { json: body });

export const rowKey = (c: Found) => `${c.ip}#${c.channel ?? 0}`;
export const rowTitle = (c: Found) => c.suggested?.name || c.name || [c.brand, c.model].filter(Boolean).join(" ") || c.ip;
export const rowSub = (c: Found) =>
  c.nvr ? [c.model, `ch ${(c.channel ?? 0) + 1}`].filter(Boolean).join(" · ") : [c.brand && c.model ? `${c.brand} ${c.model}` : c.model, c.ip].filter(Boolean).join(" · ");

/** Short feature labels: resolution, PTZ, talk, doorbell. */
export function rowChips(c: Found): string[] {
  const m = c.streams?.main;
  const out: string[] = [];
  if (c.adds_lens) out.push("Adds zoom lens");
  else if (c.dual_lens) out.push("2 lenses");
  if (m?.width && m?.height) {
    const mp = (m.width * m.height) / 1e6;
    out.push(mp >= 8 ? "4K" : mp >= 1.9 && mp < 2.2 ? "1080p" : `${Math.round(mp)}MP`);
  }
  if (c.doorbell) out.push("Doorbell");
  if (c.ptz || (c.suggested?.ptz && c.suggested.ptz.type !== "none")) out.push("PTZ");
  if (c.suggested?.talk && c.suggested.talk !== "off") out.push("Talk");
  return out;
}

/** Why a row can't be added, if it can't. */
export function rowProblem(c: Found): string | null {
  if (c.already_added) return null;
  if (c.online === false) return "Offline";
  if (c.error) return c.error;
  if (!c.suggested) return "Found, but its video couldn't be read";
  return null;
}

/** A picture from the camera's sub stream (via /api/test-stream), cached so the next screen reuses it. */
const snaps = new Map<string, string | null>();
export function ScanThumb({ url, w = 96 }: { url?: string | null; w?: number }) {
  const [src, setSrc] = useState<string | null | undefined>(url ? snaps.get(url) : null);
  useEffect(() => {
    if (!url || snaps.has(url)) return;
    let live = true;
    api<{ ok: boolean; snapshot?: string }>("api/test-stream", { json: { url } })
      .then((t) => { const v = t.ok && t.snapshot ? `data:image/jpeg;base64,${t.snapshot}` : null; snaps.set(url, v); if (live) setSrc(v); })
      .catch(() => { snaps.set(url, null); if (live) setSrc(null); });
    return () => { live = false; };
  }, [url]);
  return (
    <View style={[st.thumb, { width: w, height: Math.round((w * 9) / 16) }]}>
      {src ? <Image source={{ uri: src }} style={StyleSheet.absoluteFill} contentFit="cover" />
        : src === undefined ? <ActivityIndicator color={C.muted} size="small" />
        : <Text style={st.none}>No picture</Text>}
    </View>
  );
}

/** Ids already used by cameras, so new ones get unique ids. */
export function uniqueId(id: string, taken: Set<string>) {
  let x = id || "camera", n = 2;
  while (taken.has(x)) x = `${id}_${n++}`;
  taken.add(x);
  return x;
}

export async function saveCamera(cfg: CameraCfg): Promise<string> {
  const r = await api<{ ok: boolean; id: string }>(`api/settings/cameras/${encodeURIComponent(cfg.id)}`, { method: "PUT", json: cfg });
  return r.id;
}

export const ROOMS = ["Front", "Back", "Side", "Garage", "Inside"];

const st = StyleSheet.create({
  thumb: { borderRadius: 10, overflow: "hidden", backgroundColor: "#000", alignItems: "center", justifyContent: "center" },
  none: { color: C.muted, fontSize: 11 },
});
