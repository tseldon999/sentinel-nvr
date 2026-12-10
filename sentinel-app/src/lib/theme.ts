export const C = {
  bg: "#0e0e0f", bar: "#151516", panel: "#1b1b1d", panel2: "#232326", panel3: "#2c2c30", line: "#2a2a2d",
  text: "#f2f2f3", text2: "#b4b4ba", muted: "#7c7c84", accent: "#e8264a", live: "#1aa3ff", good: "#34d399", bad: "#ff4d5e",
  person: "#5b9bff", vehicle: "#f5b13d", animal: "#e47be0", package: "#34d399",
};
const VEHICLES = ["car", "truck", "motorcycle", "bus", "bicycle"];
const ANIMALS = ["dog", "cat", "bird", "horse", "sheep", "cow", "bear", "deer"];
export const kindOf = (l: string) => l === "person" ? "person" : l === "package" ? "package" : VEHICLES.includes(l) ? "vehicle" : ANIMALS.includes(l) ? "animal" : "other";
export const colorOf = (l: string) => (C as Record<string, string>)[kindOf(l)] ?? C.text2;
export const iconOf = (l: string) => ({ person: "person", vehicle: "car", animal: "paw", package: "cube" } as Record<string, string>)[kindOf(l)] ?? "eye";
export const title = (s?: string | null) => (s ?? "").replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
export const fmtTime = (t: number) => new Date(t * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
export const fmtDay = (t: number) => {
  const d = new Date(t * 1000), today = new Date(); today.setHours(0, 0, 0, 0);
  const diff = Math.round((today.getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 864e5);
  return diff === 0 ? "Today" : diff === 1 ? "Yesterday" : d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
};
export const fmtDur = (s: number) => { s = Math.round(s); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`; };
