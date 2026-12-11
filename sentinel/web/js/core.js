/* Sentinel UI core: helpers, API, theme, shell, router, notifications. No build step, no dependencies. */
"use strict";

// ============================================================================ helpers
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const ICONS = {
  home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1v-9.5Z"/>',
  grid: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>',
  gallery: '<rect x="3" y="5" width="18" height="15" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m21 16-5-5-8 8"/><path d="M6 2.5h13a2 2 0 0 1 2 2V15" opacity=".55"/>',
  cctv: '<path d="M3.5 9.5 16 4l2.5 5.5L6 15z"/><path d="M18.5 9.5 21 11"/><path d="M8.5 14l1.4 3H6.5v3.5"/><path d="M3 20.5h4"/>',
  face: '<path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2"/><circle cx="12" cy="12" r="4.5"/><path d="M10.4 13.3c.9.8 2.3.8 3.2 0M10.5 11h.01M13.5 11h.01"/>',
  sparkle: '<path d="M12 3c.6 3.8 2.2 5.4 6 6-3.8.6-5.4 2.2-6 6-.6-3.8-2.2-5.4-6-6 3.8-.6 5.4-2.2 6-6Z"/><path d="M19 15c.3 1.6 1 2.3 2.5 2.5-1.6.3-2.2 1-2.5 2.5-.3-1.6-1-2.2-2.5-2.5 1.6-.3 2.2-1 2.5-2.5Z"/>',
  server: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>',
  pulse: '<path d="M3 12h4l2.5-6 5 12 2.5-6H21"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3h0a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8v0a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>',
  bulb: '<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.6 10.8c.7.6 1.1 1.3 1.1 2.2h5c0-.9.4-1.6 1.1-2.2A6 6 0 0 0 12 3Z"/>',
  siren: '<path d="M7 18v-5a5 5 0 0 1 10 0v5"/><path d="M4 18h16v3H4z"/><path d="M12 3v2M4.2 6.2l1.4 1.4M19.8 6.2l-1.4 1.4"/>',
  ir: '<circle cx="12" cy="12" r="3"/><path d="M12 3v2M12 19v2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M3 12h2M19 12h2M5.6 18.4 7 17M17 7l1.4-1.4"/><circle cx="12" cy="12" r="7.5" stroke-dasharray="2 2.6"/>',
  pin: '<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z"/><circle cx="12" cy="10" r="2.3"/>',
  route: '<circle cx="6" cy="18" r="2"/><circle cx="18" cy="6" r="2"/><path d="M8 18h7.5a3.5 3.5 0 0 0 0-7h-7a3.5 3.5 0 0 1 0-7H16"/>',
  power: '<path d="M12 3v9"/><path d="M6.4 6.4a8 8 0 1 0 11.2 0"/>',
  bell: '<path d="M6 9a6 6 0 1 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9Z"/><path d="M10 20a2 2 0 0 0 4 0"/>',
  moon: '<path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11Z" fill="currentColor"/>',
  sun: '<circle cx="12" cy="12" r="4.5"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  menu: '<path d="M4 6.5h16M4 12h11M4 17.5h16"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  sliders: '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
  more: '<circle cx="12" cy="5" r="1.4" fill="currentColor"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/><circle cx="12" cy="19" r="1.4" fill="currentColor"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 13 9 5 9-5"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  up: '<path d="m6 15 6-6 6 6"/>', down: '<path d="m6 9 6 6 6-6"/>', left: '<path d="m15 18-6-6 6-6"/>', right: '<path d="m9 18 6-6-6-6"/>',
  back: '<path d="M11 18 5 12l6-6M5 12h14"/>',
  person: '<circle cx="12" cy="7.5" r="3.5"/><path d="M5 21c.8-4 3.5-6 7-6s6.2 2 7 6"/>',
  car: '<path d="M5 16V11l2-5h10l2 5v5"/><path d="M3.5 11h17v5h-17zM6.5 19v-3M17.5 19v-3"/><circle cx="7.5" cy="13.5" r=".8" fill="currentColor"/><circle cx="16.5" cy="13.5" r=".8" fill="currentColor"/>',
  paw: '<circle cx="7" cy="9" r="1.8"/><circle cx="11" cy="5.5" r="1.8"/><circle cx="15.5" cy="6.5" r="1.8"/><circle cx="18" cy="11" r="1.8"/><path d="M8.5 18.5c-2 0-2.5-2.5-1-4 1.5-1.5 2.5-3 5-3s3.5 2 4.5 3.5c1.3 2-.2 3.8-2.2 3.5-1.2-.2-2-.7-3-.7s-2 .7-3.3.7Z"/>',
  package: '<path d="M3.5 7.5 12 3l8.5 4.5v9L12 21l-8.5-4.5v-9Z"/><path d="M3.5 7.5 12 12l8.5-4.5M12 12v9M7.8 5.2l8.5 4.6"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
  speaker: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>',
  mute: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="m16 9.5 5 5M21 9.5l-5 5"/>',
  joystick: '<circle cx="12" cy="12" r="9"/><path d="m12 6 1.5 2h-3L12 6ZM12 18l-1.5-2h3L12 18ZM6 12l2-1.5v3L6 12ZM18 12l-2 1.5v-3l2 1.5Z" fill="currentColor"/>',
  zin: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.3-4.3M11 8v6M8 11h6"/>',
  zout: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.3-4.3M8 11h6"/>',
  star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3 6.4 20.2l1.1-6.2L3 9.6l6.2-.9L12 3Z"/>',
  download: '<path d="M12 3v12m0 0-4.5-4.5M12 15l4.5-4.5M4 19.5h16"/>',
  upload: '<path d="M12 16V4m0 0L7.5 8.5M12 4l4.5 4.5M4 19.5h16"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16v4Z"/><path d="m14 6 4 4"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M17 6l3 3M15 8l2 2"/>',
  shield: '<path d="M12 3 4 6v6c0 5 3.4 8.4 8 9 4.6-.6 8-4 8-9V6l-8-3Z"/><path d="m9 12 2 2 4-4"/>',
  palette: '<path d="M12 3a9 9 0 0 0 0 18c1.2 0 1.8-.8 1.8-1.7 0-1.3-1-1.6-1-2.6 0-.9.7-1.6 1.6-1.6H17a4 4 0 0 0 4-4C21 6.6 17 3 12 3Z"/><circle cx="7.5" cy="11" r="1.2" fill="currentColor"/><circle cx="10" cy="7" r="1.2" fill="currentColor"/><circle cx="15" cy="7.5" r="1.2" fill="currentColor"/>',
  phone: '<rect x="6.5" y="2.5" width="11" height="19" rx="2.5"/><path d="M11 18h2"/>',
  cpu: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2.5v3M15 2.5v3M9 18.5v3M15 18.5v3M2.5 9h3M2.5 15h3M18.5 9h3M18.5 15h3"/><rect x="9.5" y="9.5" width="5" height="5" rx="1"/>',
  disk: '<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>',
  share: '<circle cx="18" cy="5.5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="18.5" r="2.5"/><path d="m8.2 10.8 7.6-4.1M8.2 13.2l7.6 4.1"/>',
  film: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/>',
  eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  rec: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3.5" fill="currentColor"/>',
  zone: '<path d="M4 7 9 4l7 3 4-2v12l-4 3-7-3-5 3V7Z"/>',
  expand: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>',
  camera: '<path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z"/><circle cx="12" cy="13" r="3.5"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.7 5.6 3.7 9s-1.2 6.4-3.7 9c-2.5-2.6-3.7-5.6-3.7-9S9.5 5.6 12 3Z"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  robot: '<rect x="4" y="8" width="16" height="11" rx="3"/><path d="M12 4v4M9 13h.01M15 13h.01M9.5 16h5M2 12v3M22 12v3"/><circle cx="12" cy="3.5" r="1"/>',
  backup: '<path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/><path d="M12 15V4m0 0L8 8m4-4 4 4"/>',
  user: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="10" r="3.2"/><path d="M6.2 18.2c1.3-2 3.3-3.2 5.8-3.2s4.5 1.2 5.8 3.2"/>',
  hd: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 9v6M7 12h3.5M10.5 9v6M14 9v6h1.6a2.4 2.4 0 0 0 2.4-2.4v-1.2A2.4 2.4 0 0 0 15.6 9H14Z"/>',
  play: '<path d="M7 4.5v15l12-7.5-12-7.5Z" fill="currentColor"/>',
  pause: '<rect x="6" y="4.5" width="4" height="15" rx="1" fill="currentColor"/><rect x="14" y="4.5" width="4" height="15" rx="1" fill="currentColor"/>',
  noVideo: '<path d="M3 3l18 18"/><path d="M15 11.5V8a1 1 0 0 0-1-1H8.5M5 7H4a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h10a1 1 0 0 0 .8-.4M15 10l5.2-3v10L17 15"/>',
  puzzle: '<path d="M14 4a2 2 0 1 0-4 0v1H6a1 1 0 0 0-1 1v4h1a2 2 0 1 1 0 4H5v4a1 1 0 0 0 1 1h4v-1a2 2 0 1 1 4 0v1h4a1 1 0 0 0 1-1v-4h-1a2 2 0 1 1 0-4h1V6a1 1 0 0 0-1-1h-4V4Z"/>',
  mqtt: '<path d="M4 4a16 16 0 0 1 16 16M4 10a10 10 0 0 1 10 10M4 16a4 4 0 0 1 4 4"/>',
};
const icon = (n, cls = "ic") => `<span class="${cls}"><svg class="i" viewBox="0 0 24 24">${ICONS[n] || ""}</svg></span>`;
const iconEl = (n, cls) => { const t = document.createElement("template"); t.innerHTML = icon(n, cls); return t.content.firstChild; };

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "html") el.innerHTML = v;
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "icon") el.prepend(iconEl(v, attrs.iconClass || "ic sm"));
    else if (k === "iconClass") continue;
    else if (k === "value" && "value" in el) el.value = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(kid));
  return el;
}

async function api(path, opts = {}) {
  const init = { ...opts, credentials: "same-origin" };
  if (opts.json !== undefined) {
    init.method = init.method || "POST";
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(opts.json);
  }
  const r = await fetch(path, init);
  if (r.status === 401 && !path.includes("/auth/")) { showLogin(); throw new Error("Please sign in"); }
  if (!r.ok) {
    let msg = r.statusText;
    try { msg = (await r.json()).error || msg; } catch {}
    throw new Error(msg);
  }
  return r.headers.get("content-type")?.includes("json") ? r.json() : r;
}

const pad = (n) => String(n).padStart(2, "0");
const now = () => Date.now() / 1000;
const use24 = () => S.ui.theme?.clock === "24h";
const fmtTime = (t, sec = false) => {
  const d = new Date(t * 1000);
  if (use24()) return `${pad(d.getHours())}:${pad(d.getMinutes())}${sec ? ":" + pad(d.getSeconds()) : ""}`;
  const hh = d.getHours() % 12 || 12;
  return `${pad(hh)}:${pad(d.getMinutes())}${sec ? ":" + pad(d.getSeconds()) : ""} ${d.getHours() < 12 ? "AM" : "PM"}`;
};
const fmtClock = (t) => { const d = new Date(t * 1000); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const fmtDay = (t, long = false) => {
  const d = new Date(t * 1000), today = new Date(); today.setHours(0, 0, 0, 0);
  const diff = Math.round((today - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 864e5);
  if (!long && diff === 0) return "Today";
  if (!long && diff === 1) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
};
const fmtDur = (s) => { s = Math.max(0, Math.round(s)); if (s < 60) return `${s}s`; if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`; return `${Math.floor(s / 3600)}h ${Math.floor(s % 3600 / 60)}m`; };
const fmtBytes = (b) => { const u = ["B", "KB", "MB", "GB", "TB"]; let i = 0; while (b >= 1024 && i < 4) { b /= 1024; i++; } return `${b.toFixed(b < 10 && i ? 1 : 0)} ${u[i]}`; };
const fmtAgo = (t) => { const s = now() - t; if (s < 60) return "just now"; if (s < 3600) return `${Math.floor(s / 60)} min ago`; if (s < 86400) return `${Math.floor(s / 3600)} h ago`; return `${Math.floor(s / 86400)} days ago`; };
const title = (s) => (s || "").replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const uid = () => Math.random().toString(36).slice(2, 9);

const VEHICLES = ["car", "truck", "motorcycle", "bus", "bicycle"];
const ANIMALS = ["dog", "cat", "bird", "horse", "sheep", "cow", "bear", "deer"];
const kindOf = (l) => l === "person" ? "person" : l === "package" ? "package" : VEHICLES.includes(l) ? "vehicle" : ANIMALS.includes(l) ? "animal" : "other";
const kindIcon = (l) => ({ person: "person", vehicle: "car", animal: "paw", package: "package" }[kindOf(l)] || "eye");
const cssVar = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const colorOf = (l) => cssVar(`--${kindOf(l)}`) || "#aaa";
const labelTag = (l) => h("span", { class: `tag l-${kindOf(l)}` }, title(l));

// ============================================================================ state
const S = { config: null, status: null, ui: {}, notifs: [], unseen: 0, listeners: new Set(), user: null };
const cam = (id) => S.config.cameras.find((c) => c.id === id);
const camName = (id) => cam(id)?.name || title(id);
const on = (fn) => { S.listeners.add(fn); return () => S.listeners.delete(fn); };
const emit = (msg) => S.listeners.forEach((fn) => { try { fn(msg); } catch (e) { console.error(e); } });
const saveUI = debounce(() => api("api/ui", { method: "PUT", json: S.ui }).catch(() => {}), 500);

function toast(content, onclick, ms = 6000) {
  const el = h("div", { class: "toast", onclick: () => { onclick?.(); el.remove(); } }, ...[].concat(content));
  $("#toasts").append(el);
  setTimeout(() => el.remove(), ms);
  while ($("#toasts").children.length > 4) $("#toasts").firstChild.remove();
}
const note = (msg, sub = "") => toast(h("div", {}, h("b", {}, msg), sub && h("span", {}, sub)), null, 4000);
const errToast = (e) => note("Something went wrong", String(e.message || e));

// ============================================================================ theme
const DEFAULT_THEME = { mode: "dark", accent: "#e8264a", radius: 18, density: "normal", font: "system", tiles: "rounded",
  names: "show", clock: "12h", css: "" };
const FONTS = { system: 'Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  rounded: 'ui-rounded, "SF Pro Rounded", "Nunito", system-ui, sans-serif', mono: 'ui-monospace, "JetBrains Mono", Menlo, monospace',
  serif: 'ui-serif, Georgia, "Times New Roman", serif' };
function applyTheme() {
  const t = { ...DEFAULT_THEME, ...(S.ui.theme || {}) };
  const root = document.documentElement;
  const mode = t.mode === "auto" ? (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark") : t.mode;
  root.dataset.theme = mode;
  root.dataset.density = t.density;
  root.dataset.tiles = t.tiles;
  root.dataset.names = t.names;
  root.style.setProperty("--accent", t.accent);
  root.style.setProperty("--radius", `${t.radius}px`);
  root.style.setProperty("--radius-sm", `${Math.round(t.radius * 0.66)}px`);
  root.style.setProperty("--font", FONTS[t.font] || FONTS.system);
  $('meta[name="theme-color"]')?.setAttribute("content", mode === "light" ? "#ffffff" : "#151516");
  let st = $("#custom-css");
  if (!st) { st = h("style", { id: "custom-css" }); document.head.append(st); }
  st.textContent = t.css || "";
  localStorage.setItem("theme", JSON.stringify(t));
}

// ============================================================================ modal / popover
function modal(heading, body, { width, actions = [], onclose } = {}) {
  const close = () => { bg.remove(); document.removeEventListener("keydown", esc); onclose?.(); };
  const esc = (e) => e.key === "Escape" && close();
  const m = h("div", { class: "modal", style: width ? { width: `min(${width}, 100%)` } : {} },
    h("div", { class: "modal-head" }, typeof heading === "string" ? h("h2", {}, heading) : heading, h("div", { class: "spacer" }), ...actions,
      h("button", { class: "icon-btn", html: icon("x"), onclick: close })),
    h("div", { class: "modal-body" }, body));
  const bg = h("div", { class: "modal-bg", onmousedown: (e) => e.target === bg && close() }, m);
  document.body.append(bg);
  document.addEventListener("keydown", esc);
  return { close, el: m };
}
function popover(anchor, content, cls = "") {
  $$(".popover").forEach((p) => p.remove());
  const r = anchor.getBoundingClientRect();
  const p = h("div", { class: `popover ${cls}` }, content);
  document.body.append(p);
  const w = p.offsetWidth;
  p.style.top = `${Math.min(r.bottom + 8, innerHeight - p.offsetHeight - 8)}px`;
  p.style.left = `${Math.max(8, Math.min(r.right - w, innerWidth - w - 8))}px`;
  const off = (e) => { if (!p.contains(e.target) && !anchor.contains(e.target)) { p.remove(); document.removeEventListener("pointerdown", off, true); } };
  setTimeout(() => document.addEventListener("pointerdown", off, true));
  return p;
}
/** replaceChildren that skips null/false (the DOM would print them as text). */
function fill(el, ...kids) { el.replaceChildren(...kids.flat().filter((k) => k != null && k !== false)); return el; }
function menu(anchor, items) {
  const p = popover(anchor, h("div", {}, ...items.filter(Boolean).map(([ic, label, fn]) =>
    h("button", { onclick: () => { p.remove(); fn(); } }, iconEl(ic, "ic sm"), label))), "menu");
}
function confirmBox(text, okLabel = "Delete") {
  return new Promise((res) => {
    let answered = false;
    const answer = (v) => { if (!answered) { answered = true; res(v); } m.close(); };  // answer first: close() also fires onclose
    const m = modal("Are you sure?", h("div", {}, h("p", { style: { margin: "0 0 18px" } }, text),
      h("div", { class: "actions" }, h("button", { class: "pill", onclick: () => answer(false) }, "Cancel"),
        h("button", { class: "pill primary", onclick: () => answer(true) }, okLabel))), { width: "460px", onclose: () => { if (!answered) { answered = true; res(false); } } });
  });
}
function prompt2(heading, value = "", placeholder = "") {
  return new Promise((res) => {
    const inp = h("input", { class: "in", value, placeholder });
    const done = (v) => { m.close(); res(v); };
    const m = modal(heading, h("form", { onsubmit: (e) => { e.preventDefault(); done(inp.value.trim()); } }, inp,
      h("div", { class: "actions" }, h("button", { type: "button", class: "pill", onclick: () => done(null) }, "Cancel"), h("button", { class: "pill primary" }, "Save"))), { width: "460px" });
    setTimeout(() => inp.focus(), 50);
  });
}

// ============================================================================ login
function showLogin() {
  if ($(".login")) return;
  const u = h("input", { class: "in", placeholder: "Username", autocomplete: "username", value: "admin" });
  const p = h("input", { class: "in", type: "password", placeholder: "Password", autocomplete: "current-password" });
  const err = h("div", { class: "err" });
  const el = h("div", { class: "login" }, h("form", { onsubmit: async (e) => {
    e.preventDefault(); err.textContent = "";
    try { await api("api/auth/login", { json: { username: u.value, password: p.value, device: navigator.userAgent.slice(0, 60) } }); el.remove(); boot(); }
    catch (ex) { err.textContent = ex.message; }
  } }, h("div", { class: "logo", html: LOGO }), h("h2", { style: { margin: "0 0 4px" } }, "Welcome back"), h("div", { class: "muted", style: { marginBottom: "10px" } }, "Sign in to Sentinel"), u, p, err,
    h("button", { class: "pill primary", style: { justifyContent: "center" } }, "Sign in")));
  document.body.append(el);
  setTimeout(() => p.focus(), 50);
}
const LOGO = '<svg viewBox="0 0 24 24" class="i" style="width:30px;height:30px;stroke-width:2.2"><path d="M12 2.5 4 6v6c0 5 3.4 8.6 8 9.5 4.6-.9 8-4.5 8-9.5V6l-8-3.5Z"/><circle cx="12" cy="11" r="3" fill="currentColor"/></svg>';

// ============================================================================ shell
const NAV = [
  ["home", "#/home", "Home"], ["grid", "#/cameras", "Cameras"], ["gallery", "#/detections", "Detections"], "sep",
  ["cctv", "#/camera", "Camera"], ["sparkle", "#/search", "AI search", "desk"], ["face", "#/faces", "Faces", "desk"], ["server", "#/system", "System"], "grow",
  ["gear", "#/settings", "Settings"],
];
const EMBED = new URLSearchParams(location.search).get("embed") === "1";  // inside the mobile app: no rail / top bar
function renderShell() {
  const rail = h("nav", { class: "rail" }, h("div", { class: "logo", html: LOGO }),
    ...NAV.map((n) => n === "sep" ? h("div", { class: "sep" }) : n === "grow" ? h("div", { class: "grow" }) :
      h("a", { href: n[1], "data-nav": n[1].slice(2), class: n[3] || null }, iconEl(n[0]), h("span", { class: "tip" }, n[2]))),
    h("div", { class: "sep desk" }),
    h("button", { class: "desk", onclick: logout, title: "Sign out" }, iconEl("power"), h("span", { class: "tip" }, "Sign out")));
  const searchIn = h("input", { placeholder: S.config.ai?.enabled ? "Ask anything… “red truck in the driveway last night”" : "Search events…",
    onkeydown: (e) => { if (e.key === "Enter" && searchIn.value.trim()) { go(`#/search?q=${encodeURIComponent(searchIn.value.trim())}`); searchIn.blur(); } } });
  const themeBtn = h("button", { class: "round", title: "Light / dark", onclick: () => {
    const cur = document.documentElement.dataset.theme;
    S.ui.theme = { ...DEFAULT_THEME, ...(S.ui.theme || {}), mode: cur === "dark" ? "light" : "dark" };
    applyTheme(); saveUI(); themeBtn.innerHTML = icon(cur === "dark" ? "sun" : "moon");
  }, html: icon(document.documentElement.dataset.theme === "dark" ? "moon" : "sun") });
  const bell = h("button", { class: "round", title: "Notifications", onclick: () => openNotifications(bell), html: icon("bell") + '<i class="pip" hidden></i>' });
  const top = h("header", { class: "topbar" },
    h("button", { class: "round", html: icon("menu"), onclick: () => { $(".app").classList.toggle("expanded"); localStorage.setItem("expanded", $(".app").classList.contains("expanded") ? "1" : ""); } }),
    h("div", { class: "search-box" }, iconEl(S.config.ai?.enabled ? "sparkle" : "search"), searchIn, h("kbd", {}, "/")),
    themeBtn, bell);
  document.body.prepend(h("div", { class: "app" + (localStorage.getItem("expanded") ? " expanded" : "") + (EMBED ? " embed" : "") }, rail, top, h("main", { id: "view" })));
  document.addEventListener("keydown", (e) => { if (e.key === "/" && !e.target.matches("input,textarea,select")) { e.preventDefault(); searchIn.focus(); } });
}
async function logout() { await api("api/auth/logout", { method: "POST" }).catch(() => {}); location.reload(); }

function updateBell() { const pip = $(".topbar .pip"); if (pip) pip.hidden = !S.unseen; }
function openNotifications(anchor) {
  S.unseen = 0; updateBell();
  const list = h("div", { class: "ev-list", style: { padding: "4px 10px 12px" } });
  const p = popover(anchor, h("div", {}, h("div", { class: "ph" }, "Notifications", h("div", { class: "spacer" }),
    h("button", { class: "pill sm", onclick: () => { p.remove(); go("#/detections"); } }, "View all")), list));
  api("api/events?limit=25").then((evs) => fill(list, ...(evs.length ? evs.map((ev) =>
    h("div", { class: "er", onclick: () => { p.remove(); openEvent(ev.id); } }, h("img", { src: `api/events/${ev.id}/thumb.jpg`, loading: "lazy" }),
      h("div", {}, h("b", {}, `${title(ev.sub_label || ev.label)} · ${camName(ev.camera)}`), h("div", {}, `${fmtTime(ev.start)} · ${fmtAgo(ev.start)}`)))) :
    [h("div", { class: "empty" }, "Nothing yet")])));
}

// ============================================================================ live updates
function connectStream() {
  const es = new EventSource("api/stream");
  es.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    emit(msg);
    if (msg.type === "event_package_removed") {
      const ev = msg.event;
      toast([h("img", { src: `api/events/${ev.id}/thumb.jpg` }), h("div", {}, h("b", {}, "Package picked up"), h("span", {}, `${camName(ev.camera)} · ${fmtTime(ev.removed_at || now())}`))],
        () => go(`#/camera/${ev.camera}?t=${Math.floor((ev.removed_at || now()) - 60)}`));
    }
    if (msg.type === "event_new") {
      const ev = msg.event;
      S.unseen++; updateBell();
      const t = S.ui.theme?.toasts ?? true;
      if (t) toast([h("img", { src: `api/events/${ev.id}/thumb.jpg?t=${Date.now()}` }),
        h("div", {}, h("b", {}, `${title(ev.label)} detected`), h("span", {}, `${camName(ev.camera)} · ${fmtTime(ev.start)}`))], () => openEvent(ev.id));
      browserNotify(ev);
    }
  };
}
function browserNotify(ev) {
  const n = S.ui.browserNotify;
  if (!n?.enabled || !("Notification" in window) || Notification.permission !== "granted" || !document.hidden) return;
  if (n.cameras?.length && !n.cameras.includes(ev.camera)) return;
  if (n.labels?.length && !n.labels.includes(ev.label)) return;
  const x = new Notification(`${title(ev.label)} detected`, { body: camName(ev.camera), icon: `api/events/${ev.id}/thumb.jpg`, tag: ev.id });
  x.onclick = () => { focus(); openEvent(ev.id); };
}

// ============================================================================ router
let cleanup = [];
const onCleanup = (fn) => cleanup.push(fn);
function route() {
  cleanup.forEach((fn) => { try { fn(); } catch {} });
  cleanup = [];
  $$(".popover").forEach((p) => p.remove());
  const [path, query] = location.hash.slice(2).split("?");
  const parts = path.split("/");
  const q = Object.fromEntries(new URLSearchParams(query || ""));
  const view = $("#view");
  view.replaceChildren();
  view.scrollTop = 0;
  const section = parts[0] || "home";
  $$(".rail a").forEach((a) => a.classList.toggle("active", a.dataset.nav === section));
  const views = { home: HomeView, cameras: CamviewView, detections: DetectionsView, camera: CameraView, search: SearchView,
    faces: FacesView, system: SystemView, settings: SettingsView };
  (views[section] || HomeView)(view, parts, q);
}
const go = (hash) => { if (location.hash === hash) route(); else location.hash = hash; };

// ============================================================================ boot
async function boot() {
  try { S.ui.theme = JSON.parse(localStorage.getItem("theme") || "null") || undefined; } catch {}
  applyTheme();
  const st = await fetch("api/auth/status").then((r) => r.json()).catch(() => null);
  if (!st) { document.body.append(h("div", { class: "empty" }, "Can't reach Sentinel.")); return; }
  if (st.auth_required && !st.authenticated) { showLogin(); return; }
  S.user = st.username;
  [S.config, S.ui] = await Promise.all([api("api/config"), api("api/ui")]);
  S.ui = S.ui || {};
  applyTheme();
  matchMedia("(prefers-color-scheme: light)").addEventListener("change", applyTheme);
  if (!$(".app")) renderShell();
  connectStream();
  window.addEventListener("hashchange", () => { document.querySelectorAll(".modal-bg").forEach((m) => m.remove()); route(); });
  if (!location.hash) location.hash = "#/home"; else route();
}
document.addEventListener("DOMContentLoaded", boot);
