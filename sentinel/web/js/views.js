/* Views: dashboards + widgets, camview, detections, AI search, camera (vertical timeline, PTZ, talk), faces, system. */
"use strict";

// ============================================================================ camera tiles
function camTile(c, { live = false, sub = true, onclick, editing, onRemove, showObjects = true } = {}) {
  const st = S.status?.cameras?.find((x) => x.id === c.id);
  const off = h("div", { class: "off", hidden: true }, "Camera offline");
  const chips = h("div", { class: "bl" });
  const el = h("div", { class: "cam-tile", onclick: () => !editing && (onclick ? onclick() : go(`#/camera/${c.id}`)) },
    off, h("div", { class: "ov" }, h("div", { class: "nm" }, c.name), h("div", { class: "grp" }, c.group || "Default")), chips,
    h("div", { class: "act" }, h("button", { title: "Camera settings", html: icon("sliders", "ic sm"), onclick: (e) => { e.stopPropagation(); go(`#/settings/cameras/${c.id}`); } })),
    editing && onRemove && h("button", { class: "rm", html: icon("minus", "ic sm"), onclick: (e) => { e.stopPropagation(); onRemove(); } }));
  let stop;
  const z = zoomOf(c.id);
  // A dual-lens camera (TrackMix): wide view on top, zoom lens below, in one tile, like the Reolink app
  const halves = z ? [h("div", { class: "half t" }, h("span", { class: "lens-tag" }, "Wide")), h("div", { class: "half b" }, h("span", { class: "lens-tag" }, "Zoom"))] : null;
  if (z) { el.classList.add("stacked"); el.prepend(...halves); }
  const feeds = z ? [[c.id, halves[0]], [z.id, halves[1]]] : [[c.id, el]];
  const stops = feeds.map(([id, box], i) => {
    const offline = (bad) => { if (i === 0) off.hidden = !bad; };
    if (live && S.config.go2rtc) {
      const lp = new LivePlayer(box, id, { sub, onState: (s) => offline(s === "offline") });
      box.prepend(lp.video, lp.img); return () => lp.destroy();
    }
    const img = h("img", { alt: "" }); box.prepend(img);
    return poller(img, () => `api/cameras/${id}/latest.jpg?h=360`, () => 1.5, (ok) => offline(!ok));
  });
  stop = () => stops.forEach((f) => f());
  el._update = (s) => {
    if (!showObjects || !s) return;
    const zs = z && S.status?.cameras?.find((x) => x.id === z.id);
    const lists = [s.objects || [], zs?.objects || []];  // both lenses of a dual-lens camera
    el.classList.toggle("motion", lists.some((l) => l.some((o) => !o.stationary)));
    // The two lenses often see the same car: per kind, the higher count of the two, not the sum
    const counts = {};
    lists.forEach((l) => {
      const c1 = {};
      l.forEach((o) => { const k = o.sub_label || o.label; (c1[k] ||= { n: 0, l: o.label }).n++; });
      Object.entries(c1).forEach(([k, v]) => { if (!counts[k] || counts[k].n < v.n) counts[k] = v; });
    });
    fill(chips, ...Object.entries(counts).map(([k, v]) => h("span", { class: `tag l-${kindOf(v.l)}` }, `${title(k)}${v.n > 1 ? " ×" + v.n : ""}`)));
  };
  el._update(st);
  el._stop = stop;
  return el;
}
function statusLoop(fn, ms = 2500) {
  let alive = true;
  const tick = async () => { if (!alive) return; try { S.status = await api("api/status"); fn(S.status); } catch {} setTimeout(tick, ms); };
  tick();
  return () => (alive = false);
}

// ============================================================================ widgets
const optCams = () => S.config.cameras.map((c) => [c.id, c.name]);
const optLabels = () => S.config.labels.map((l) => [l, title(l)]);
const optGroups = () => [["", "All groups"], ...[...new Set(S.config.cameras.map((c) => c.group || "Default"))].map((g) => [g, g])];
/** Square event thumbnail with a type icon and time: Recent detections and the camera page's Recordings. */
function detTile(ev, { fresh = false, onclick = null, len = false } = {}) {
  return h("div", { class: "det", onclick: onclick || (() => openEvent(ev.id)) }, h("div", { class: "th" },
    h("img", { src: `api/events/${ev.id}/thumb.jpg${ev.end ? "" : "?t=" + Date.now()}`, loading: "lazy" }), (fresh || !ev.end) && h("span", { class: "new" }),
    len && ev.end && h("span", { class: "len" }, fmtDur(ev.end - ev.start))),
    h("div", { class: "tm", title: ev.sub_label || ev.label }, h("span", { class: `tk k-${kindOf(ev.label)}`, html: icon(kindIcon(ev.label), "ic sm") }), h("span", {}, fmtTime(ev.start))));
}
/** A doorbell's Reolink chimes: online, volume, light, ringtone for each kind of event, silent mode, test ring. */
function chimePanel(camId) {
  const box = h("div", { class: "chimes" }, h("div", { class: "muted", style: { padding: "8px 0" } }, "Looking for chimes…"));
  const load = async () => {
    let r;
    try { r = await api(`api/cameras/${camId}/chimes`); } catch (e) { fill(box, h("div", { class: "muted" }, `Couldn't read the chimes: ${e.message}`)); return; }
    if (!r.chimes.length && r.doorbell === false) { const sec = box.closest(".s-group") || box.closest(".s-sec"); if (sec) sec.hidden = true; }
    if (!r.chimes.length) { fill(box, h("div", { class: "muted", style: { padding: "8px 0" } }, "No chime is paired with this doorbell. Pair one in the Reolink app (doorbell settings → Chime)."), r.note && h("div", { class: "muted sm" }, r.note)); return; }
    const tones = Object.entries(r.tones).map(([k, l]) => [+k, l]);
    const set = async (c, body, msg) => { try { const nc = await api(`api/cameras/${camId}/chimes/${c.id}`, { json: body }); if (msg) note(msg); if (nc && nc.id != null) Object.assign(c, nc); } catch (e) { errToast(e); load(); } };
    fill(box, ...r.chimes.map((c) => {
      const toneSel = (t) => h("select", { class: "in sm", onchange: (e) => set(c, { event: t.event, tone: +e.target.value }, `${t.label}: ${r.tones[e.target.value]}`) },
        ...tones.map(([v, l]) => h("option", { value: v, selected: v === t.tone }, l)));
      const vol = h("div", { class: "seg vs-seg", style: { width: "220px" } }, ...[[0, "Off"], [1, "1"], [2, "2"], [3, "3"], [4, "4"]].map(([v, l]) => {
        const b = h("button", { class: c.volume === v ? "on" : "", onclick: () => { [...vol.children].forEach((x) => x.classList.toggle("on", x === b)); set(c, { volume: v }); } }, l); return b; }));
      const led = h("input", { type: "checkbox", checked: !!c.led, onchange: () => set(c, { led: led.checked }) });
      const ringSel = h("select", { class: "in sm" }, ...tones.filter(([v]) => v >= 0).map(([v, l]) => h("option", { value: v }, l)));
      const silentSel = h("select", { class: "in sm", onchange: (e) => set(c, { silent: +e.target.value }, +e.target.value ? `Chime silent for ${e.target.selectedOptions[0].textContent}` : "Chime will ring again") },
        ...[[0, "Off (rings)"], [30, "30 minutes"], [60, "1 hour"], [120, "2 hours"], [240, "4 hours"], [480, "8 hours"], [720, "12 hours"]].map(([v, l]) => h("option", { value: v, selected: Math.round((c.silent || 0) / 60) === v }, l)));
      const row = (label, ctl, help) => h("div", { class: "ch-row" }, h("div", {}, h("div", { class: "ch-l" }, label), help && h("div", { class: "ch-h" }, help)), ctl);
      return h("div", { class: "chime" },
        h("div", { class: "ch-top" }, iconEl("bell", "ic"), h("div", { style: { flex: 1, minWidth: 0 } }, h("b", {}, c.name || `Chime ${c.id}`),
          h("div", { class: "muted sm" }, [c.online ? "Online" : "Offline", c.version && `firmware ${c.version}`].filter(Boolean).join(" · "))),
          h("span", { class: "st", style: { color: c.online ? "var(--good)" : "var(--bad)" } }, h("i", { style: { background: c.online ? "var(--good)" : "var(--bad)" } }), c.online ? "Online" : "Offline")),
        c.volume != null && row("Volume", vol),
        c.led != null && row("Chime light", h("label", { class: "switch sm" }, led, h("span"))),
        c.tones?.length ? h("div", { class: "ch-sub" }, "Ringtone for each event") : null,
        ...(c.tones || []).map((t) => row(t.label, toneSel(t))),
        c.tones?.length || r.via === "reolink_aio" ? row("Silent mode", silentSel, "Stops ringing for a while (e.g. while the baby sleeps)") : null,
        row("Test", h("div", { class: "row", style: { gap: "6px" } }, ringSel, h("button", { class: "pill sm", onclick: () => set(c, { ring: +ringSel.value }, "Ringing the chime") }, "Ring"))));
    }), r.via === "http" ? h("div", { class: "muted sm", style: { marginTop: "6px" } }, "Ringtones per event and silent mode need Reolink's protocol (update Sentinel / turn on port 9000).") : null);
  };
  load();
  return box;
}
const WIDGETS = {
  detections: { name: "Recent detections", desc: "Latest event thumbnails", icon: "gallery", w: 12, h: 3,
    opts: [{ k: "cameras", l: "Cameras", t: "multi", o: optCams }, { k: "labels", l: "Objects", t: "multi", o: optLabels }, { k: "title", l: "Title", t: "text" }],
    render(el, o) {
      const strip = h("div", { class: "det-strip" });
      el.append(h("div", { class: "wtitle" }, o.title || "Recent detections"), strip);
      const ok = (ev) => (!o.cameras?.length || o.cameras.includes(ev.camera)) && (!o.labels?.length || o.labels.includes(ev.label));
      const item = (ev, fresh) => detTile(ev, { fresh });
      const p = new URLSearchParams({ limit: 30 }); if (o.cameras?.length) p.set("camera", o.cameras.join(",")); if (o.labels?.length) p.set("label", o.labels.join(","));
      api(`api/events?${p}`).then((evs) => fill(strip, ...(evs.length ? evs.map((e) => item(e)) : [h("div", { class: "empty" }, "No detections yet")])));
      return on((m) => { if (m.type === "event_new" && ok(m.event)) { $(".empty", strip)?.remove(); strip.prepend(item(m.event, true)); } });
    } },
  cameras: { name: "Cameras", desc: "Live grid of your cameras", icon: "grid", w: 12, h: 9,
    opts: [{ k: "title", l: "Title", t: "text" }, { k: "group", l: "Group", t: "select", o: optGroups }, { k: "cameras", l: "Only these cameras", t: "multi", o: optCams },
      { k: "stream", l: "Tiles show", t: "select", o: () => [["auto", "Auto (video when ≤ 6 cameras)"], ["video", "Live video"], ["snap", "Snapshots (lightest)"]] },
      { k: "min", l: "Minimum tile width (px)", t: "number" }],
    render(el, o, ctx) {
      const cams = S.config.cameras.filter((c) => (!o.group || (c.group || "Default") === o.group) && (!o.cameras?.length || o.cameras.includes(c.id)));
      const order = S.ui.camOrder || [];
      cams.sort((a, b) => (order.indexOf(a.id) + 1 || 999) - (order.indexOf(b.id) + 1 || 999));
      const live = o.stream === "video" || (o.stream !== "snap" && cams.length <= 6);
      const grid = h("div", { class: "cam-tiles", style: { "--tile-min": `${o.min || 300}px` } });
      const tiles = cams.map((c) => camTile(c, { live, editing: ctx.editing }));
      grid.append(...tiles);
      el.append(h("div", { class: "wtitle" }, o.title ?? "Cameras"), h("div", { class: "wscroll" }, cams.length ? grid : h("div", { class: "empty" }, "No cameras yet — add one in Settings → Cameras")));
      const stop = statusLoop((s) => tiles.forEach((t, i) => t._update(s.cameras.find((x) => x.id === cams[i].id))));
      return () => { stop(); tiles.forEach((t) => t._stop()); };
    } },
  camera: { name: "Single camera", desc: "One camera, live", icon: "cctv", w: 6, h: 6,
    opts: [{ k: "camera", l: "Camera", t: "select", o: optCams }, { k: "main", l: "Full-quality stream", t: "bool" }],
    render(el, o) {
      const c = cam(o.camera) || S.config.cameras[0];
      if (!c) return el.append(h("div", { class: "empty" }, "No camera"));
      const t = camTile(c, { live: true, sub: !o.main });
      t.style.aspectRatio = "auto"; t.style.height = "100%";
      el.append(t);
      const stop = statusLoop((s) => t._update(s.cameras.find((x) => x.id === c.id)));
      return () => { stop(); t._stop(); };
    } },
  events: { name: "Event list", desc: "Scrolling list of recent events", icon: "list", w: 4, h: 7, boxed: true,
    opts: [{ k: "title", l: "Title", t: "text" }, { k: "cameras", l: "Cameras", t: "multi", o: optCams }, { k: "labels", l: "Objects", t: "multi", o: optLabels }],
    render(el, o) {
      const list = h("div", { class: "ev-list wscroll" });
      el.append(h("div", { class: "wtitle" }, o.title || "Events"), list);
      const row = (ev) => h("div", { class: "er", onclick: () => openEvent(ev.id) }, h("img", { src: `api/events/${ev.id}/thumb.jpg`, loading: "lazy" }),
        h("div", {}, h("b", {}, `${title(ev.sub_label || ev.label)} · ${camName(ev.camera)}`), h("div", {}, `${fmtTime(ev.start)} · ${fmtDay(ev.start)}`)));
      const p = new URLSearchParams({ limit: 40 }); if (o.cameras?.length) p.set("camera", o.cameras.join(",")); if (o.labels?.length) p.set("label", o.labels.join(","));
      api(`api/events?${p}`).then((evs) => fill(list, ...evs.map(row)));
      return on((m) => { if (m.type === "event_new" && (!o.cameras?.length || o.cameras.includes(m.event.camera))) list.prepend(row(m.event)); });
    } },
  clock: { name: "Clock", desc: "Time and date", icon: "clock", w: 4, h: 3, boxed: true, opts: [],
    render(el) {
      // The date is the widget's title row, so the clock lines up with the other widgets' titles.
      const tm = h("div", { class: "tm" }), dt = h("div", { class: "wtitle" });
      el.append(dt, h("div", { class: "clock-w" }, tm));
      const tick = () => { tm.textContent = fmtTime(now()); dt.textContent = fmtDay(now(), true); };
      tick(); const iv = setInterval(tick, 1000); return () => clearInterval(iv);
    } },
  system: { name: "System", desc: "CPU, memory, storage, detector", icon: "cpu", w: 4, h: 5, boxed: true, opts: [],
    render(el) {
      const body = h("div", { class: "wscroll" });
      el.append(h("div", { class: "wtitle" }, "System"), body);
      const m = (l, v, pct) => h("div", { class: "metric" }, h("div", { class: "lb" }, h("span", {}, l), h("span", {}, v)), h("div", { class: "bar" }, h("i", { style: { width: `${Math.min(100, pct)}%` } })));
      return statusLoop((s) => {
        const sy = s.system || {}, st = s.storage || {};
        fill(body, 
          m("CPU load", `${(sy.load?.[0] || 0).toFixed(2)} / ${sy.cpus}`, (sy.load?.[0] || 0) / (sy.cpus || 1) * 100),
          m("Memory", `${fmtBytes(sy.mem_used || 0)} / ${fmtBytes(sy.mem_total || 1)}`, (sy.mem_used || 0) / (sy.mem_total || 1) * 100),
          m("Storage", `${fmtBytes(st.free || 0)} free`, (st.used || 0) / (st.total || 1) * 100),
          m("Detector", s.detector?.error ? "error" : `${(s.detector?.inference_ms || 0).toFixed(0)} ms`, (s.detector?.inference_ms || 0) / 2));
      }, 4000);
    } },
  counts: { name: "Today's activity", desc: "Event counts by object", icon: "chart", w: 4, h: 4, boxed: true, opts: [{ k: "cameras", l: "Cameras", t: "multi", o: optCams }],
    render(el, o) {
      const body = h("div", { class: "counts" });
      el.append(h("div", { class: "wtitle" }, "Today"), h("div", { class: "wscroll counts-wrap" }, body));
      const load = async () => {
        const d = new Date(); d.setHours(0, 0, 0, 0);
        const p = new URLSearchParams({ after: d / 1000, limit: 500 }); if (o.cameras?.length) p.set("camera", o.cameras.join(","));
        const evs = await api(`api/events?${p}`).catch(() => []);
        const c = {}; evs.forEach((e) => (c[e.label] = (c[e.label] || 0) + 1));
        fill(body, ...(Object.keys(c).length ? Object.entries(c).sort((a, b) => b[1] - a[1]).map(([l, n]) =>
          h("div", { class: "count", style: { cursor: "pointer" }, onclick: () => go(`#/detections?label=${l}`) },
            h("span", { class: "ci", style: { color: colorOf(l) }, html: icon(kindIcon(l), "ic") }), h("b", { style: { color: colorOf(l) } }, n), h("span", {}, title(l)))) : [h("div", { class: "muted" }, "Quiet so far")]));
      };
      load(); const iv = setInterval(load, 30000);
      const off = on((m) => m.type === "event_new" && load());
      return () => { clearInterval(iv); off(); };
    } },
  shortcuts: { name: "Shortcuts", desc: "Buttons to pages or links", icon: "link", w: 4, h: 4, boxed: true,
    opts: [{ k: "links", l: "One per line: Label | #/page or https://url", t: "textarea" }],
    render(el, o) {
      const links = (o.links || "Detections | #/detections\nAI search | #/search\nHome Assistant | http://homeassistant.local:8123").split("\n").map((l) => l.split("|").map((x) => x.trim())).filter((l) => l[0] && l[1]);
      el.append(h("div", { class: "wtitle" }, "Shortcuts"), h("div", { class: "wscroll" }, h("div", { class: "shortcuts" }, ...links.map(([l, u]) =>
        h("a", { class: "shortcut", href: u, target: u.startsWith("#") ? null : "_blank", rel: "noopener" }, iconEl(u.startsWith("#") ? "right" : "globe"), l)))));
    } },
  web: { name: "Web page", desc: "Embed any URL (HA dashboard, weather…)", icon: "globe", w: 6, h: 6, opts: [{ k: "url", l: "URL", t: "text" }],
    render(el, o) {
      el.append(o.url ? h("iframe", { src: o.url, style: { width: "100%", height: "100%", border: 0, borderRadius: "var(--radius)", background: "var(--panel)" } }) :
        h("div", { class: "card empty", style: { height: "100%" } }, "Set a URL in this widget's settings"));
    } },
};

// ============================================================================ dashboard grid engine
const COLS = 12, ROWH = 56, GAP = 18;
const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
function resolveLayout(items, moved) {
  let changed = true, guard = 0;
  while (changed && guard++ < 200) {
    changed = false;
    for (const it of items) {
      if (it === moved) continue;
      const hit = items.find((o) => o !== it && overlap(o, it) && (o === moved || o.y <= it.y));
      if (hit) { it.y = hit.y + hit.h; changed = true; }
    }
  }
  [...items].sort((a, b) => a.y - b.y || a.x - b.x).forEach((it) => {  // gravity: float everything up
    if (it === moved) return;
    while (it.y > 0 && !items.some((o) => o !== it && overlap(o, { ...it, y: it.y - 1 }))) it.y--;
  });
}
function defaultDashboards() {
  const n = S.config.cameras.length;
  return [
    { id: "cameras", name: "Cameras", widgets: [
      { id: uid(), type: "detections", x: 0, y: 0, w: 12, h: 4, opts: {} },
      { id: uid(), type: "cameras", x: 0, y: 4, w: 12, h: Math.max(6, Math.ceil(n / 4) * 4 + 1), opts: {} }] },
    { id: "home", name: "Home", widgets: [
      { id: uid(), type: "clock", x: 0, y: 0, w: 4, h: 3, opts: {} }, { id: uid(), type: "counts", x: 4, y: 0, w: 4, h: 3, opts: {} },
      { id: uid(), type: "system", x: 8, y: 0, w: 4, h: 5, opts: {} }, { id: uid(), type: "events", x: 0, y: 3, w: 4, h: 7, opts: {} },
      { id: uid(), type: "shortcuts", x: 4, y: 3, w: 4, h: 4, opts: {} }] },
  ];
}

function HomeView(root, parts, q) {
  if (!S.ui.dashboards?.length) { S.ui.dashboards = defaultDashboards(); saveUI(); }
  let dash = S.ui.dashboards.find((d) => d.id === (q.d || S.ui.lastDash)) || S.ui.dashboards[0];
  S.ui.lastDash = dash.id;
  let editing = false, snapshot = null;
  const grid = h("div", { class: "dgrid" });
  const head = h("div", { class: "dash-head" });
  const hr = new Date().getHours();
  const greet = h("h1", { class: "dash-greet" }, `${hr < 5 ? "Good evening" : hr < 12 ? "Good morning" : hr < 18 ? "Good afternoon" : "Good evening"}${S.user ? `, ${S.user}` : ""}`);
  const page = h("div", { class: "page" }, greet, head, grid);
  root.append(page);
  let cleanups = [];
  const els = new Map();
  const mobile = () => innerWidth <= 760;

  const renderHead = () => {
    const tabs = h("div", { class: "tabs" }, ...S.ui.dashboards.map((d) => h("button", { class: d === dash ? "on" : "",
      onclick: () => { if (editing) return; dash = d; S.ui.lastDash = d.id; saveUI(); renderAll(); },
      oncontextmenu: (e) => { e.preventDefault(); dashMenu(e.currentTarget, d); } }, d.name)));
    const add = h("button", { class: "round", style: { background: "var(--panel)" }, title: "New dashboard", html: icon("plus"), onclick: async () => {
      const name = await prompt2("New dashboard", "", "e.g. Outside"); if (!name) return;
      const d = { id: uid(), name, widgets: [] }; S.ui.dashboards.push(d); dash = d; saveUI(); renderAll(); startEdit();
    } });
    fill(head, tabs, add, h("div", { class: "spacer" }), ...(editing ? [
      h("button", { class: "pill", icon: "plus", onclick: openPicker }, "Widgets"),
      h("button", { class: "pill", onclick: () => { dash.widgets = snapshot; editing = false; renderAll(); } }, "Cancel"),
      h("button", { class: "pill primary", onclick: () => { editing = false; saveUI(); renderAll(); } }, "Done")] : [
      h("button", { class: "pill", icon: "edit", onclick: startEdit }, "Edit"),
      h("button", { class: "icon-btn", html: icon("more"), onclick: (e) => dashMenu(e.currentTarget, dash) })]));
  };
  const dashMenu = (anchor, d) => menu(anchor, [
    ["edit", "Rename", async () => { const n = await prompt2("Rename dashboard", d.name); if (n) { d.name = n; saveUI(); renderHead(); } }],
    ["grid", "Reset to default", async () => { if (await confirmBox("Reset this dashboard's widgets?", "Reset")) { d.widgets = (defaultDashboards().find((x) => x.id === d.id) || defaultDashboards()[0]).widgets; saveUI(); renderAll(); } }],
    S.ui.dashboards.length > 1 && ["trash", "Delete dashboard", async () => { if (await confirmBox(`Delete "${d.name}"?`)) { S.ui.dashboards = S.ui.dashboards.filter((x) => x !== d); dash = S.ui.dashboards[0]; saveUI(); renderAll(); } }],
  ]);
  const startEdit = () => { snapshot = JSON.parse(JSON.stringify(dash.widgets)); editing = true; renderAll(); };

  const geo = () => { const W = grid.clientWidth; const cw = (W - GAP * (COLS - 1)) / COLS; return { cw, W }; };
  const place = (el, it) => {
    const { cw } = geo();
    Object.assign(el.style, { left: `${it.x * (cw + GAP)}px`, top: `${it.y * (ROWH + GAP)}px`, width: `${it.w * cw + (it.w - 1) * GAP}px`, height: `${it.h * ROWH + (it.h - 1) * GAP}px` });
  };
  const layout = () => {
    if (mobile()) { grid.style.height = "auto"; return; }
    dash.widgets.forEach((it) => els.get(it.id) && place(els.get(it.id), it));
    grid.style.height = `${Math.max(1, ...dash.widgets.map((w) => w.y + w.h)) * (ROWH + GAP)}px`;
  };

  const renderAll = () => {
    cleanups.forEach((f) => f && f()); cleanups = []; els.clear();
    renderHead();
    page.classList.toggle("editing", editing);
    grid.replaceChildren();
    const items = mobile() ? [...dash.widgets].sort((a, b) => a.y - b.y || a.x - b.x) : dash.widgets;
    if (!items.length) grid.append(h("div", { class: "empty", style: { position: "relative" } }, editing ? "Add widgets with the + Widgets button" : "This dashboard is empty — tap Edit to add widgets"));
    for (const it of items) {
      const W = WIDGETS[it.type]; if (!W) continue;
      const body = h("div", { class: "wbody" });
      const el = h("div", { class: "widget" + (W.boxed ? " boxed" : "") + (["events", "web", "camera", "system"].includes(it.type) ? " tall" : "") }, body);
      if (editing) {
        el.append(h("div", { class: "wctl" },
          h("button", { class: "rm", title: "Remove", html: icon("minus", "ic sm"), onclick: () => { dash.widgets = dash.widgets.filter((w) => w !== it); renderAll(); } }),
          W.opts.length ? h("button", { title: "Widget settings", html: icon("sliders", "ic sm"), onclick: () => editWidget(it) }) : null),
          h("div", { class: "resize" }));
        bindDrag(el, it);
      }
      grid.append(el); els.set(it.id, el);
      try { cleanups.push(W.render(body, it.opts || {}, { editing })); } catch (e) { console.error(e); body.append(h("div", { class: "empty" }, "Widget failed to load")); }
    }
    layout();
  };

  const bindDrag = (el, it) => {
    el.addEventListener("pointerdown", (e) => {
      if (e.target.closest(".wctl")) return;
      const resizing = !!e.target.closest(".resize");
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      const { cw } = geo();
      const sx = e.clientX, sy = e.clientY, ox = it.x, oy = it.y, ow = it.w, oh = it.h;
      const left0 = el.offsetLeft, top0 = el.offsetTop, w0 = el.offsetWidth, h0 = el.offsetHeight;
      const ghost = h("div", { class: "ghost" }); grid.append(ghost); place(ghost, it);
      el.classList.add("dragging");
      const move = (ev) => {
        const dx = ev.clientX - sx, dy = ev.clientY - sy;
        if (resizing) {
          el.style.width = `${Math.max(cw, w0 + dx)}px`; el.style.height = `${Math.max(ROWH, h0 + dy)}px`;
          it.w = Math.max(1, Math.min(COLS - it.x, Math.round((w0 + dx + GAP) / (cw + GAP))));
          it.h = Math.max(2, Math.round((h0 + dy + GAP) / (ROWH + GAP)));
        } else {
          el.style.left = `${left0 + dx}px`; el.style.top = `${top0 + dy}px`;
          it.x = Math.max(0, Math.min(COLS - it.w, Math.round((left0 + dx) / (cw + GAP))));
          it.y = Math.max(0, Math.round((top0 + dy) / (ROWH + GAP)));
        }
        resolveLayout(dash.widgets, it);
        place(ghost, it);
        dash.widgets.forEach((o) => o !== it && els.get(o.id) && place(els.get(o.id), o));
        grid.style.height = `${Math.max(...dash.widgets.map((w) => w.y + w.h)) * (ROWH + GAP) + 200}px`;
      };
      const up = () => {
        el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", up);
        el.classList.remove("dragging"); ghost.remove();
        resolveLayout(dash.widgets, it); layout();
        if (resizing && (ow !== it.w || oh !== it.h)) renderAll();
      };
      el.addEventListener("pointermove", move); el.addEventListener("pointerup", up);
    });
  };

  const openPicker = () => {
    const m = modal("Add widget", h("div", { class: "picker" }, ...Object.entries(WIDGETS).map(([type, W]) =>
      h("div", { class: "opt", onclick: () => {
        const y = Math.max(0, ...dash.widgets.map((w) => w.y + w.h));
        dash.widgets.push({ id: uid(), type, x: 0, y, w: W.w, h: W.h, opts: {} }); m.close(); renderAll();
        setTimeout(() => root.scrollTo({ top: root.scrollHeight, behavior: "smooth" }), 50);
      } }, iconEl(W.icon), h("b", {}, W.name), h("span", {}, W.desc)))), { width: "900px" });
  };
  const editWidget = (it) => {
    const W = WIDGETS[it.type], draft = JSON.parse(JSON.stringify(it.opts || {}));
    const m = modal(`${W.name} settings`, h("div", {}, ...W.opts.map((f) => formField(f, draft)),
      h("div", { class: "actions" }, h("button", { class: "pill", onclick: () => m.close() }, "Cancel"),
        h("button", { class: "pill primary", onclick: () => { it.opts = draft; m.close(); renderAll(); } }, "Apply"))), { width: "560px" });
  };
  renderAll();
  const ro = new ResizeObserver(debounce(() => layout(), 60)); ro.observe(grid);
  let wasMobile = mobile();
  const onResize = () => { if (mobile() !== wasMobile) { wasMobile = mobile(); renderAll(); } };
  addEventListener("resize", onResize);
  onCleanup(() => { cleanups.forEach((f) => f && f()); ro.disconnect(); removeEventListener("resize", onResize); });
}

/** A dropdown with a tick box per option; the button lists what's picked. */
function multiSelect(opts, value, onchange, none = "Any") {
  const cur = new Set(value);
  const label = h("span", { class: "ms-label" });
  const btn = h("button", { type: "button", class: "in ms-btn" }, label, iconEl("chev-down", "ic sm"));
  const show = () => {
    const picked = opts.filter(([v]) => cur.has(v)).map(([, l]) => l);
    label.textContent = picked.length ? picked.join(", ") : none;
    label.classList.toggle("muted", !picked.length);
  };
  btn.onclick = () => {
    const rows = opts.map(([v, l]) => {
      const cb = h("input", { type: "checkbox", checked: cur.has(v), onchange: () => { cb.checked ? cur.add(v) : cur.delete(v); show(); onchange([...cur]); } });
      return h("label", { class: "ms-opt" }, cb, h("span", {}, l));
    });
    popover(btn, h("div", { class: "ms-pop", style: { minWidth: `${btn.offsetWidth}px` } },
      h("div", { class: "ms-list" }, ...rows),
      h("div", { class: "ms-foot" },
        h("button", { type: "button", class: "pill sm", onclick: () => { opts.forEach(([v]) => cur.add(v)); rows.forEach((r) => (r.firstChild.checked = true)); show(); onchange([...cur]); } }, "All"),
        h("button", { type: "button", class: "pill sm", onclick: () => { cur.clear(); rows.forEach((r) => (r.firstChild.checked = false)); show(); onchange([]); } }, `None (${none.toLowerCase()})`))), "menu ms-menu");
  };
  show();
  return btn;
}

// generic option field (used by widget settings + settings pages)
function formField(f, obj, onchange) {
  const get = () => f.k.split(".").reduce((o, k) => o?.[k], obj);
  const set = (v) => { const ks = f.k.split("."); let o = obj; ks.slice(0, -1).forEach((k) => (o = o[k] ??= {})); o[ks.at(-1)] = v; onchange?.(v); };
  const v = get();
  let ctl;
  if (f.t === "bool") {
    const inp = h("input", { type: "checkbox", onchange: (e) => set(e.target.checked) }); inp.checked = !!v;
    return h("div", { class: "field inline" }, h("div", {}, h("label", {}, f.l), f.h && h("div", { class: "help" }, f.h)), h("label", { class: "switch" }, inp, h("span")));
  }
  if (f.t === "select") ctl = h("select", { class: "in", onchange: (e) => set(e.target.value) }, ...(typeof f.o === "function" ? f.o() : f.o).map(([val, l]) => h("option", { value: val, selected: String(v ?? "") === String(val) }, l)));
  else if (f.t === "multi" && !(typeof f.o === "function" ? f.o() : f.o).length) ctl = h("div", { class: "muted", style: { paddingTop: "8px" } }, f.empty || "Nothing to choose from yet");
  else if (f.t === "multi" && f.dropdown) ctl = multiSelect(typeof f.o === "function" ? f.o() : f.o, v || [], (vals) => set(vals), f.none || "None");
  else if (f.t === "multi") {
    const cur = new Set(v || []);
    ctl = h("div", { class: "row", style: { flexWrap: "wrap", gap: "8px" } }, ...(typeof f.o === "function" ? f.o() : f.o).map(([val, l]) => {
      const c = h("span", { class: "chip" + (cur.has(val) ? " on" : ""), onclick: () => { cur.has(val) ? cur.delete(val) : cur.add(val); c.classList.toggle("on", cur.has(val)); set([...cur]); } }, l);
      return c;
    }));
  }
  else if (f.t === "textarea") ctl = h("textarea", { class: "in", oninput: (e) => set(e.target.value), placeholder: f.p || "" }, Array.isArray(v) ? v.join("\n") : (v ?? ""));
  else if (f.t === "list") ctl = h("input", { class: "in", value: (v || []).join(", "), placeholder: f.p || "", oninput: (e) => set(e.target.value.split(",").map((x) => x.trim()).filter(Boolean)) });
  else if (f.t === "number") ctl = h("input", { class: "in", type: "number", step: f.step || "any", value: v ?? "", placeholder: f.p || "", oninput: (e) => set(e.target.value === "" ? null : Number(e.target.value)) });
  else ctl = h("input", { class: "in", type: f.t === "password" ? "password" : "text", value: v ?? "", placeholder: f.p || "", autocomplete: "off", oninput: (e) => set(e.target.value) });
  return h("div", { class: "field" }, h("label", {}, f.l), ctl, f.h && h("div", { class: "help" }, f.h));
}

// ============================================================================ CAMVIEW (all cameras)
function CamviewView(root, parts, q) {
  const groups = [...new Set(S.config.cameras.map((c) => c.group || "Default"))];
  let group = q.group || "";
  let cols = S.ui.camviewCols || "auto";
  let reorder = false;
  const grid = h("div", { class: "cam-tiles" });
  let tiles = [], stop;
  const render = () => {
    tiles.forEach((t) => t._stop()); stop?.();
    const order = S.ui.camOrder || [];
    const cams = S.config.cameras.filter((c) => !group || (c.group || "Default") === group)
      .sort((a, b) => (order.indexOf(a.id) + 1 || 999) - (order.indexOf(b.id) + 1 || 999));
    grid.style.setProperty("--cols", cols === "auto" ? "auto-fill" : cols);
    const live = S.ui.camviewLive ?? cams.length <= 9;
    tiles = cams.map((c) => {
      const t = camTile(c, { live, editing: reorder });
      if (reorder) {
        t.draggable = true;
        t.addEventListener("dragstart", (e) => e.dataTransfer.setData("text/plain", c.id));
        t.addEventListener("dragover", (e) => e.preventDefault());
        t.addEventListener("drop", (e) => {
          e.preventDefault(); const from = e.dataTransfer.getData("text/plain");
          const ids = (S.ui.camOrder?.length ? S.ui.camOrder : S.config.cameras.map((x) => x.id)).filter((x) => x !== from);
          ids.splice(ids.indexOf(c.id), 0, from); S.ui.camOrder = ids; saveUI(); render();
        });
      }
      return t;
    });
    fill(grid, ...(tiles.length ? tiles : [h("div", { class: "empty" }, "No cameras in this group")]));
    stop = statusLoop((s) => tiles.forEach((t, i) => t._update(s.cameras.find((x) => x.id === cams[i]?.id))));
  };
  const groupTabs = h("div", { class: "tabs" }, ...["", ...groups].map((g) => h("button", { class: g === group ? "on" : "", onclick: (e) => {
    group = g; $$("button", groupTabs).forEach((b) => b.classList.remove("on")); e.target.classList.add("on"); render(); } }, g || "All")));
  const colSel = h("select", { class: "in", style: { width: "130px", minHeight: "44px", borderRadius: "99px" }, onchange: (e) => { cols = e.target.value; S.ui.camviewCols = cols; saveUI(); render(); } },
    ...["auto", "1", "2", "3", "4", "5", "6"].map((c) => h("option", { value: c, selected: c === cols }, c === "auto" ? "Auto" : `${c} columns`)));
  const reBtn = h("button", { class: "pill", icon: "grid", onclick: () => { reorder = !reorder; reBtn.classList.toggle("primary", reorder); reBtn.lastChild.textContent = reorder ? "Done" : "Reorder"; render(); } }, "Reorder");
  root.append(h("div", { class: "page" }, h("div", { class: "dash-head" }, groupTabs, h("div", { class: "spacer" }), colSel, reBtn,
    h("button", { class: "round", title: "Fullscreen", html: icon("expand"), onclick: () => grid.requestFullscreen?.() })), grid));
  render();
  onCleanup(() => { tiles.forEach((t) => t._stop()); stop?.(); });
}

// ============================================================================ DETECTIONS (gallery)
// ============================================================================ EPISODES (one story instead of many clips)
function EpisodesView(root, parts, q) {
  const page = h("div", { class: "page ep-page" });
  root.append(page);
  let day = q.day ? new Date(q.day + "T00:00") : new Date(); day.setHours(0, 0, 0, 0);
  let cur = null;
  const list = h("div", { class: "ep-list" });
  const dayLbl = h("b", {});
  const shift = (n) => { day = new Date(day.getTime() + n * 86400000); load(); };
  const head = h("div", { class: "ep-head" }, h("h1", {}, "Episodes"),
    h("span", { class: "muted" }, "Events that follow each other, on any camera, shown as one story."), h("div", { class: "spacer" }),
    h("div", { class: "row", style: { gap: "4px" } }, h("button", { class: "icon-btn sm", title: "Previous day", html: icon("back"), onclick: () => shift(-1) }), dayLbl,
      h("button", { class: "icon-btn sm", title: "Next day", html: icon("chev-right"), onclick: () => shift(1) })));
  // ---- player
  const video = h("video", { playsinline: true, muted: true, controls: false });
  const camTag = h("span", { class: "ep-tag" }), timeTag = h("span", { class: "ep-tag r" });
  const stage = h("div", { class: "ep-stage" }, video, camTag, timeTag, h("div", { class: "ep-none" }, "Pick an episode"));
  const meta = h("div", { class: "ep-meta" }), strip = h("div", { class: "ep-strip" }), axis = h("div", { class: "ep-axis" });
  const playhead = h("i", { class: "ep-ph" });
  const story = h("div", { class: "ep-story" });
  const player = h("div", { class: "ep-player" }, stage, h("div", { class: "ep-tl" }, meta, h("div", { class: "ep-track" }, h("span", { class: "ep-lab" }, "Episode"), h("div", { class: "ep-strip-wrap" }, strip, playhead)), axis), story);
  page.append(head, h("div", { class: "ep-body" }, player, list));
  let segs = [], idx = 0, total = 0;
  const segStart = (i) => segs.slice(0, i).reduce((a, x) => a + x.dur, 0);
  function play(i, at = 0) {
    if (!segs[i]) { video.pause(); return; }
    idx = i; const sg = segs[i];
    video.src = `api/cameras/${sg.c.camera}/export.mp4?start=${Math.floor(sg.c.start)}&end=${Math.ceil(sg.c.end)}`;
    video.onloadedmetadata = () => { if (at) video.currentTime = at; };
    video.play().catch(() => {});
    camTag.textContent = camName(sg.c.camera);
    [...strip.children].forEach((c, k) => c.classList.toggle("on", k === i));
  }
  video.addEventListener("ended", () => play(idx + 1));
  video.addEventListener("timeupdate", () => {
    const sg = segs[idx]; if (!sg || !total) return;
    const t = segStart(idx) + Math.min(video.currentTime, sg.dur);
    playhead.style.left = `${(t / total) * 100}%`;
    timeTag.textContent = fmtTime(sg.c.start + video.currentTime, true);
  });
  strip.addEventListener("click", (e) => {
    const r = strip.getBoundingClientRect(), t = ((e.clientX - r.left) / r.width) * total;
    let acc = 0; for (let i = 0; i < segs.length; i++) { if (t < acc + segs[i].dur) return play(i, t - acc); acc += segs[i].dur; }
  });
  function open(ep) {
    cur = ep; [...list.children].forEach((c) => c.classList.toggle("on", c._ep?.id === ep.id));
    stage.classList.add("has");
    segs = ep.cuts.map((c) => ({ c, dur: c.end - c.start }));
    total = segs.reduce((a, x) => a + x.dur, 0);
    fill(strip, ...segs.map((sg) => h("div", { class: `ep-seg k-${kindOf(sg.c.labels[0])}`, style: { flexGrow: sg.dur, backgroundImage: `url(api/events/${sg.c.event_id}/thumb.jpg)` }, title: `${camName(sg.c.camera)} · ${sg.c.labels.map(title).join(", ")} · ${fmtTime(sg.c.start, true)}` })));
    fill(meta, h("b", {}, `1 episode · ${fmtDur(total)} · ${ep.cameras.length} camera${ep.cameras.length > 1 ? "s" : ""}`),
      h("span", { class: "muted" }, `${fmtTime(ep.start, true)} – ${ep.ongoing ? "now" : fmtTime(ep.end, true)}`));
    fill(axis, h("span", {}, fmtTime(ep.start, true)), h("span", {}, fmtTime(ep.start + (ep.end - ep.start) / 2, true)), h("span", {}, fmtTime(ep.end, true)));
    drawStory(ep);
    play(0);
  }
  function drawStory(ep) {
    const aiBtn = S.config.ai?.enabled ? h("button", { class: "pill sm", onclick: async () => {
      aiBtn.disabled = true; aiBtn.textContent = "Writing…";
      try { const n = await api(`api/episodes/${ep.id}/summarize`, { method: "POST" }); Object.assign(ep, n); drawStory(ep); const c = [...list.children].find((x) => x._ep?.id === ep.id); c?.replaceWith(card(ep)); }
      catch (e) { errToast(e); aiBtn.disabled = false; aiBtn.textContent = "Write summary"; } } }, iconEl("sparkle", "ic sm"), ep.summary_ai ? "Rewrite summary" : "Write summary") : null;
    fill(story, h("div", { class: "ep-st-h" }, h("span", { class: "ep-ai", html: icon(ep.summary_ai ? "sparkle" : "film", "ic sm") }), h("b", {}, ep.title),
      ep.level === "alert" && h("span", { class: "tag bad" }, "Alert"), h("div", { class: "spacer" }), aiBtn,
      h("button", { class: "pill sm", onclick: () => play(0) }, iconEl("play", "ic sm"), "Watch")),
      h("p", {}, ep.summary),
      h("div", { class: "row", style: { gap: "6px", flexWrap: "wrap" } }, ...ep.camera_names.map((n) => h("span", { class: "tag" }, n)), ...ep.people.map((p) => h("span", { class: "tag who" }, p))));
  }
  const card = (ep) => {
    const c = h("div", { class: "ep-card" + (cur?.id === ep.id ? " on" : ""), onclick: () => open(ep) },
      // one picture with a stack edge behind it and a clip count, so every row lines up
      h("div", { class: "ep-th" + (ep.events.length > 2 ? " s2" : ep.events.length > 1 ? " s1" : "") },
        h("img", { src: `api/events/${ep.events[0]?.id}/thumb.jpg`, loading: "lazy" }),
        ep.events.length > 1 && h("span", { class: "ep-n", html: icon("layers", "ic") + ep.events.length })),
      h("div", { class: "ep-ct" }, h("div", { class: "row", style: { gap: "6px" } }, ep.summary_ai && h("span", { class: "ep-ai sm", html: icon("sparkle", "ic sm") }), h("b", {}, ep.title)),
        h("div", { class: "muted sm" }, `${fmtTime(ep.start)} · ${fmtDur(ep.duration)} · ${ep.camera_names.slice(0, 3).join(", ")}${ep.camera_names.length > 3 ? "…" : ""}`)),
      ep.ongoing && h("span", { class: "dot rec" }));
    c._ep = ep; return c;
  };
  async function load() {
    dayLbl.textContent = fmtDay(day / 1000);
    fill(list, h("div", { class: "muted", style: { padding: "12px" } }, "Loading…"));
    const eps = await api(`api/episodes?after=${day / 1000}&before=${day / 1000 + 86400}&limit=200`).catch(() => []);
    fill(list, ...(eps.length ? eps.map(card) : [h("div", { class: "empty" }, "No episodes on this day")]));
    const want = q.id && eps.find((e) => e.events.some((ev) => ev.id === q.id));
    if (want) open(want); else if (eps.length && !cur) open(eps[0]);
  }
  onCleanup(() => { video.pause(); video.removeAttribute("src"); });
  load();
}

function DetectionsView(root, parts, q) {
  const F = { cameras: new Set(q.camera ? [q.camera] : []), labels: new Set(q.label ? [q.label] : []), day: "", favorite: false };
  const list = h("div", {});
  const more = h("div", { class: "row", style: { justifyContent: "center", marginTop: "24px" }, hidden: true }, h("button", { class: "pill", onclick: () => load(true) }, "Load more"));
  let oldest = null, groups = new Map(), seq = 0;
  const chips = (items, set, nameFn) => items.map(([v, l]) => { const c = h("span", { class: "chip" + (set.has(v) ? " on" : ""), onclick: () => { set.has(v) ? set.delete(v) : set.add(v); c.classList.toggle("on", set.has(v)); load(); } }, l); return c; });
  const day = h("input", { class: "in", type: "date", style: { width: "180px", minHeight: "36px", borderRadius: "99px" }, onchange: (e) => { F.day = e.target.value; load(); } });
  const fav = h("span", { class: "chip", onclick: () => { F.favorite = !F.favorite; fav.classList.toggle("on", F.favorite); load(); } }, iconEl("star", "ic xs"), "Favorites");
  root.append(h("div", { class: "page" },
    h("div", { class: "dash-head" }, h("h1", { class: "h1" }, "Detections"), h("div", { class: "spacer" }),
      h("button", { class: "pill", icon: "sparkle", onclick: () => go("#/search") }, "AI search")),
    h("div", { class: "row", style: { flexWrap: "wrap", gap: "8px", marginBottom: "22px" } }, ...chips(optCams(), F.cameras), h("span", { style: { width: "10px" } }),
      ...chips(optLabels(), F.labels), day, fav),
    list, more));
  const group = (t, prepend) => {
    const key = new Date(t * 1000).toDateString();
    if (!groups.has(key)) {
      const g = h("div", { class: "rec-cards" }); groups.set(key, g);
      const blk = [h("div", { class: "h2", style: { marginTop: groups.size > 1 ? "30px" : "0" } }, fmtDay(t)), g];
      prepend ? list.prepend(...blk) : list.append(...blk);
    }
    return groups.get(key);
  };
  async function load(append = false) {
    const my = ++seq, p = new URLSearchParams({ limit: 60 });
    if (F.cameras.size) p.set("camera", [...F.cameras].join(","));
    if (F.labels.size) p.set("label", [...F.labels].join(","));
    if (F.favorite) p.set("favorite", "true");
    if (F.day) { const s = new Date(F.day + "T00:00") / 1000; p.set("after", s); p.set("before", s + 86400); }
    if (append && oldest) p.set("before", Math.min(oldest, Number(p.get("before") || Infinity)));
    const evs = await api(`api/events?${p}`).catch((e) => (errToast(e), []));
    if (my !== seq) return;
    if (!append) { list.replaceChildren(); groups = new Map(); }
    evs.forEach((ev) => group(ev.start).append(recCard(ev)));
    if (evs.length) oldest = evs.at(-1).start;
    more.hidden = evs.length < 60;
    if (!append && !evs.length) list.append(h("div", { class: "empty" }, "No detections match these filters"));
  }
  load();
  onCleanup(on((m) => {
    const ev = m.event; if (!ev) return;
    const card = $$(".rec", list).find((c) => c._ev?.id === ev.id);
    if (m.type === "event_new" && !card && !F.day && !F.favorite && (!F.cameras.size || F.cameras.has(ev.camera)) && (!F.labels.size || F.labels.has(ev.label))) {
      $(".empty", list)?.remove(); group(ev.start, true).prepend(recCard(ev, { fresh: true }));
    } else if (card && m.type === "event_deleted") card.remove();
    else if (card && m.type !== "event_new") { Object.assign(card._ev, ev); card.replaceWith(recCard(card._ev)); }
  }));
}

// ============================================================================ AI SEARCH
function SearchView(root, parts, q) {
  const inp = h("input", { class: "in", placeholder: "Describe what you're looking for…", value: q.q || "", style: { minHeight: "58px", fontSize: "17px", paddingLeft: "52px", borderRadius: "99px" } });
  const info = h("div", { class: "row", style: { flexWrap: "wrap", gap: "8px", margin: "16px 0 22px", minHeight: "34px" } });
  const results = h("div", { class: "rec-cards" });
  const ai = S.config.ai || {};
  const examples = ["person carrying a package at the front door", "white car in the driveway yesterday", "dog in the backyard this morning", "someone loitering last night"];
  const run = async () => {
    const query = inp.value.trim(); if (!query) return;
    history.replaceState(null, "", `#/search?q=${encodeURIComponent(query)}`);
    fill(info, h("span", { class: "muted" }, "Searching…")); results.replaceChildren();
    try {
      const r = await api("api/search", { json: { q: query, tz: Intl.DateTimeFormat().resolvedOptions().timeZone } });
      const f = r.filters;
      fill(info, h("span", { class: "tag" }, iconEl(r.method === "semantic" ? "sparkle" : "search", "ic xs"), r.method === "semantic" ? "AI semantic match" : r.method === "keyword" ? "Keyword match" : "Filters only"),
        ...(f.cameras || []).map((c) => h("span", { class: "tag" }, camName(c))), ...(f.labels || []).map((l) => labelTag(l)),
        f.after && h("span", { class: "tag" }, `after ${fmtDay(f.after)} ${fmtTime(f.after)}`), f.before && h("span", { class: "tag" }, `before ${fmtDay(f.before)} ${fmtTime(f.before)}`),
        f.who && h("span", { class: "tag who" }, f.who), f.text && h("span", { class: "tag" }, `“${f.text}”`), h("span", { class: "muted", style: { marginLeft: "6px" } }, `${r.results.length} results`));
      fill(results, ...(r.results.length ? r.results.map((ev) => recCard(ev)) : [h("div", { class: "empty", style: { gridColumn: "1/-1" } }, "Nothing matched. Try different words or a wider time range.")]));
    } catch (e) { fill(info, h("span", { class: "tag bad" }, e.message)); }
  };
  inp.addEventListener("keydown", (e) => e.key === "Enter" && run());
  root.append(h("div", { class: "page", style: { maxWidth: "1500px", margin: "0 auto" } },
    h("h1", { class: "h1", style: { marginBottom: "16px" } }, "Search"),
    h("div", { style: { position: "relative" } }, h("span", { style: { position: "absolute", left: "18px", top: "17px", color: "var(--accent)" } }, iconEl(ai.enabled ? "sparkle" : "search")), inp),
    !ai.enabled && h("div", { class: "card", style: { marginTop: "14px" } }, h("b", {}, "Turn on AI search for natural-language results. "),
      h("span", { class: "muted" }, "Pick Ollama, OpenAI, Claude or Gemini in Settings → AI. Without it, search matches camera names, objects and simple dates."), " ",
      h("a", { href: "#/settings/ai", style: { color: "var(--accent)" } }, "Set up AI →")),
    info, results,
    !q.q && h("div", { class: "row", style: { flexWrap: "wrap", gap: "8px" } }, h("span", { class: "muted" }, "Try:"), ...examples.map((x) => h("span", { class: "chip", onclick: () => { inp.value = x; run(); } }, x)))));
  setTimeout(() => inp.focus(), 50);
  if (q.q) run();
}

// ============================================================================ CAMERA VIEW
class VTimeline {
  constructor(host, { onScrub, onLive, onEvent, onDate }) {
    this.host = host; this.onScrub = onScrub; this.onLive = onLive; this.onEvent = onEvent;
    this.t = now(); this.spp = 1; this.live = true; this.ranges = []; this.events = []; this.thumbs = new Map(); this.icons = new Map();
    this.canvas = h("canvas"); this.layer = h("div", { style: { position: "absolute", inset: 0 } });
    this.pill = h("div", { class: "ph-pill" }); this.liveBtn = h("button", { class: "live-btn", title: "Back to live", html: icon("up"), onclick: (e) => { e.stopPropagation(); this.onLive(); } });
    this.dayChip = h("button", { class: "day-chip", title: "Pick a day", onclick: (e) => { e.stopPropagation(); onDate?.(this.dayChip); } }); this.gapLabels = h("div");
    this.zoomChip = h("div", { class: "vt-zoom-chip", "aria-live": "polite" });
    this.el = h("div", { class: "vt" }, this.canvas, this.layer, this.gapLabels, this.pill, this.liveBtn, this.dayChip, this.zoomChip);
    host.append(this.el);
    this.ro = new ResizeObserver(() => this.draw()); this.ro.observe(this.el);
    let sy = null, st = 0, moved = false;
    // Two fingers = pinch to zoom (spread to zoom in), around the playhead so playback doesn't jump.
    const fingers = new Map(); let pinch = null;
    const gap = () => { const [a, b] = [...fingers.values()]; return Math.hypot(a.x - b.x, a.y - b.y) || 1; };
    this.el.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "touch") {
        fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (fingers.size === 2) {
          if (moved) this.onScrub(this.t, true);
          sy = null; moved = false; this.dragging = false;
          pinch = { d: gap(), spp: this.spp };
          this.el.setPointerCapture(e.pointerId);
          return;
        }
        if (fingers.size > 2) return;
      }
      if (e.target.closest(".th,.live-btn,.day-chip")) return;
      sy = e.clientY; st = this.t; moved = false; this.el.setPointerCapture(e.pointerId); this.dragging = true;
    });
    this.el.addEventListener("pointermove", (e) => {
      if (fingers.has(e.pointerId)) fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && fingers.size >= 2) { this.setZoom(pinch.spp * pinch.d / gap()); this.showZoom(); this.onZoom?.(); return; }
      if (sy == null) return;
      const dy = e.clientY - sy; if (Math.abs(dy) > 3) moved = true;
      if (!moved) return;
      this.live = false; this.t = Math.min(now(), st + dy * this.spp); this.draw(); this.onScrub(this.t, false);
    });
    const up = (e) => {
      if (fingers.delete(e.pointerId) && pinch) { if (fingers.size < 2) { pinch = null; this.onZoomEnd?.(); } return; }
      if (sy == null) return; sy = null; this.dragging = false; if (moved) this.onScrub(this.t, true);
    };
    this.el.addEventListener("pointerup", up); this.el.addEventListener("pointercancel", up);
    const settle = debounce(() => this.onScrub(this.t, true), 450);
    this.el.addEventListener("wheel", (e) => {
      e.preventDefault();
      if (e.ctrlKey) { this.setZoom(this.spp * (e.deltaY > 0 ? 1.15 : 1 / 1.15)); this.showZoom(); this.onZoom?.(); this.onZoomEnd?.(); return; }
      this.live = false; this.t = Math.min(now(), this.t - e.deltaY * this.spp); this.draw(); this.onScrub(this.t, false); settle();
    }, { passive: false });
  }
  setZoom(spp) { this.spp = Math.max(0.1, Math.min(120, spp)); this.draw(); }
  static STEPS = [5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200];
  step() { return VTimeline.STEPS.find((s) => s / this.spp >= 90) || 86400; }
  /** "30 seconds per line" while zooming; fades out shortly after the last change. */
  showZoom() {
    const s = this.step();
    const txt = s < 60 ? `${s} seconds per line` : s < 3600 ? `${s / 60} minute${s === 60 ? "" : "s"} per line` : `${s / 3600} hour${s === 3600 ? "" : "s"} per line`;
    this.zoomChip.textContent = txt; this.zoomChip.classList.add("on");
    clearTimeout(this._zt); this._zt = setTimeout(() => this.zoomChip.classList.remove("on"), 900);
  }
  setData(ranges, events) { this.ranges = ranges; this.events = events; this.draw(); }
  setTime(t, live = false) { if (this.dragging) return; this.t = t; this.live = live; this.draw(); }
  draw() { if (!this._raf) this._raf = requestAnimationFrame(() => { this._raf = null; this._draw(); }); }
  _draw() {
    const W = this.el.clientWidth, H = this.el.clientHeight; if (!W) return;
    const dpr = devicePixelRatio || 1, c = this.canvas.getContext("2d");
    if (this.canvas.width !== W * dpr || this.canvas.height !== H * dpr) { this.canvas.width = W * dpr; this.canvas.height = H * dpr; }
    c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, W, H);
    const phY = Math.round(H * 0.38), spp = this.spp, y = (t) => phY - (t - this.t) / spp, top = this.t + phY * spp, bottom = this.t - (H - phY) * spp;
    const colX = W < 420 ? 112 : 172, thumbW = W < 420 ? 120 : W < 520 ? 150 : 190, thumbX = W - 24 - thumbW;
    const muted = cssVar("--muted"), line = cssVar("--line"), accent = cssVar("--accent"), warn = cssVar("--warn"), live = cssVar("--live");
    // future shade
    const nowY = y(now());
    if (nowY > 0) { c.fillStyle = "rgba(127,127,127,.06)"; c.fillRect(0, 0, W, Math.min(H, nowY)); }
    // ticks
    const step = this.step(), minor = step / 5;
    c.font = "500 13px " + cssVar("--font"); c.textBaseline = "middle";
    for (let t = Math.ceil(bottom / minor) * minor; t <= top; t += minor) {
      const yy = Math.round(y(t)) + .5, major = Math.abs(t / step - Math.round(t / step)) < 1e-6;
      c.strokeStyle = major ? muted : line; c.lineWidth = major ? 1.5 : 1;
      c.beginPath(); c.moveTo(8, yy); c.lineTo(major ? 30 : 18, yy); c.stroke();
      if (major) { c.fillStyle = muted; c.fillText(fmtTime(t, step < 60), 36, yy); }
    }
    // recording track (dotted) + gaps
    const vis = this.ranges.filter(([s, e]) => e > bottom && s < top);
    c.fillStyle = muted;
    for (const [s, e] of vis) {
      for (let yy = Math.max(0, y(e)); yy < Math.min(H, y(s)); yy += 9) { c.globalAlpha = .35; c.beginPath(); c.roundRect(colX - 2, yy, 4, 4, 2); c.fill(); }
    }
    c.globalAlpha = 1;
    const gaps = [];
    for (let i = 1; i < this.ranges.length; i++) {
      const gs = this.ranges[i - 1][1], ge = this.ranges[i][0];
      if (ge - gs > 8 && ge > bottom && gs < top) gaps.push([gs, ge]);
    }
    for (const [gs, ge] of gaps) {
      const y1 = Math.max(0, y(ge)), y2 = Math.min(H, y(gs));
      c.fillStyle = warn + "22"; c.fillRect(0, y1, W, Math.max(2, y2 - y1));
      c.fillStyle = warn; c.fillRect(0, y1, 3, Math.max(2, y2 - y1));
      for (let yy = y1; yy < y2; yy += 9) { c.beginPath(); c.roundRect(colX - 3, yy, 6, 6, 3); c.fill(); }
    }
    this.gapLabels.replaceChildren(...gaps.filter(([gs, ge]) => (y(gs) - y(ge)) > 18).map(([gs, ge]) =>
      h("div", { class: "gap-label", style: { top: `${(Math.max(0, y(ge)) + Math.min(H, y(gs))) / 2}px` } }, `Disrupted for ${fmtDur(ge - gs)}`)));
    // events
    const seen = new Set(); let lastThumbY = -1e9;
    const evs = this.events.filter((e) => (e.end || now()) > bottom && e.start < top).sort((a, b) => b.start - a.start);
    for (const ev of evs) {
      const y1 = y(ev.end || now()), y2 = y(ev.start);
      c.fillStyle = accent; c.beginPath(); c.roundRect(colX - 4, Math.min(y1, y2 - 8), 8, Math.max(8, y2 - y1), 4); c.fill();
      c.beginPath(); c.arc(colX, y2, 5.5, 0, 7); c.fill();
      const ty = y2;
      if (ty - lastThumbY >= (thumbW * 9 / 16) + 14 || lastThumbY < -1e8) {
        lastThumbY = ty; seen.add(ev.id);
        c.strokeStyle = line; c.lineWidth = 1.5; c.beginPath(); c.moveTo(colX + 10, ty); c.lineTo(thumbX - 6, ty); c.stroke();
        let th = this.thumbs.get(ev.id);
        if (!th) { th = h("div", { class: "th", onclick: () => this.onEvent(ev) }, h("img", { src: `api/events/${ev.id}/thumb.jpg${ev.end ? "" : "?t=" + Date.now()}`, loading: "lazy" }),
          ev.lens === "tele" && h("span", { class: "th-lens" }, "Zoom")); this.thumbs.set(ev.id, th); }
        th.style.left = `${thumbX}px`; th.style.top = `${ty}px`; th.style.width = `${thumbW}px`;
        if (th.parentNode !== this.layer) this.layer.append(th);
        let ic = this.icons.get(ev.id);
        if (!ic) { ic = h("div", { class: "icons", html: icon(kindIcon(ev.label)) + (ev.sub_label ? icon("face") : "") }); this.icons.set(ev.id, ic); }
        const midX = colX + (thumbX - colX) / 2 - 12;
        ic.style.left = `${midX}px`; ic.style.top = `${ty}px`; ic.style.background = cssVar("--panel"); ic.style.padding = "0 8px";
        if (ic.parentNode !== this.layer) this.layer.append(ic);
      }
    }
    for (const [id, th] of this.thumbs) if (!seen.has(id)) { th.remove(); this.icons.get(id)?.remove(); }
    if (this.thumbs.size > 300) { for (const [id, th] of this.thumbs) if (!seen.has(id)) { this.thumbs.delete(id); this.icons.delete(id); } }
    // playhead
    c.strokeStyle = live; c.lineWidth = 2.5; c.beginPath(); c.moveTo(0, phY); c.lineTo(W, phY); c.stroke();
    this.pill.style.top = `${phY}px`; this.pill.textContent = this.live ? "LIVE" : fmtClock(this.t);
    this.pill.style.background = this.live ? accent : live;
    this.liveBtn.hidden = this.live; this.liveBtn.style.left = `${colX + 100}px`; this.liveBtn.style.top = "24px";
    this.dayChip.textContent = fmtDate(this.t, { weekday: "short", year: new Date(this.t * 1000).getFullYear() !== new Date().getFullYear() });
  }
  destroy() { this.ro.disconnect(); }
}

/** The browser only gives the microphone to HTTPS pages: offer Sentinel's HTTPS port (self-signed certificate). */
function needHttps() {
  const port = S.config.https_port;
  const url = port ? `https://${location.hostname}:${port}${location.pathname}${location.hash}` : null;
  modal("Talking needs a secure page", h("div", {},
    h("p", { style: { margin: "0 0 12px" } }, "Browsers only let a page use the microphone over HTTPS, and this page is plain HTTP."),
    url ? h("p", { class: "muted", style: { margin: "0 0 16px" } }, "Sentinel also runs on HTTPS. Its certificate is self-made, so the first time your browser shows a warning: choose Advanced → Continue (or Proceed). You stay signed in. The phone app's hold-to-talk button works without this.")
      : h("p", { class: "muted", style: { margin: "0 0 16px" } }, "Turn on Sentinel's HTTPS port (server.https_port in the config) or open Sentinel through an HTTPS reverse proxy."),
    url && h("div", { class: "actions" }, h("a", { class: "pill primary", href: url }, "Open secure page"))), { width: "520px" });
}

/** Reolink camera controls: lights, siren, IR, LEDs, image, the camera's own switches. A drawer over the live view. */
function openControls(stage, camId, onClose) {
  // Every control the camera has, read from the camera / NVR itself (or from Home Assistant when the Reolink plugin
  // goes through it). A doorbell shows doorbell, quick-reply and chime controls; a PTZ camera its PTZ, guard and
  // tracking settings; nothing is shown that the camera doesn't have.
  const C = cam(camId);
  const body = h("div", { class: "ctl-body" }, h("div", { class: "row", style: { gap: "12px", padding: "30px 4px" } }, h("div", { class: "spin", style: { position: "static", margin: 0 } }), "Asking the camera…"));
  const el = h("div", { class: "ctl" },
    h("div", { class: "ctl-head" }, h("b", {}, "Camera controls"), h("div", { class: "spacer" }),
      h("button", { class: "icon-btn sm", title: "Read again from the camera", html: icon("rotate"), onclick: () => load(true) }),
      h("button", { class: "icon-btn sm", title: "Close", html: icon("x"), onclick: () => close() })), body);
  stage.append(el);
  let st = null, busy = false;
  const close = () => { el.remove(); clearInterval(poll); onClose?.(); };
  const sw = (on, fn) => { const i = h("input", { type: "checkbox" }); i.checked = !!on; i.onchange = () => fn(i.checked); return h("label", { class: "switch" }, i, h("span")); };
  const seg = (val, opts, fn) => h("div", { class: "seg sm" }, ...opts.map(([v, l]) => h("button", { class: String(v) === String(val) ? "on" : "", onclick: () => String(v) !== String(val) && fn(v) }, l)));
  const slider = (val, fn, lo = 0, hi = 100, step = 1, fmt = (v) => `${v}`) => {
    const r = h("input", { type: "range", min: lo, max: hi, step, value: val ?? lo }); const o = h("span", { class: "mono muted" }, val == null ? "–" : fmt(val));
    r.oninput = () => (o.textContent = fmt(r.value)); r.onchange = () => fn(+r.value); return h("div", { class: "ctl-slider" }, r, o); };
  const GROUP_IC = { Lights: "bulb", Sound: "speaker", Doorbell: "bell", Chime: "bell", PTZ: "joystick", Image: "moon", Detection: "person",
    "Recording & alerts": "rec", Device: "cpu", Status: "pulse", Other: "sliders" };
  const OPEN = ["Lights", "Sound", "Doorbell", "Chime", "PTZ"];
  const OPT = { stayoff: "Off", stayon: "On", alwayson: "Always on", alwaysoff: "Always off", keepon: "Always on", keepoff: "Always off", blackwhite: "Black & white",
    onatnight: "On at night", originaltune: "Original tune", pianokey: "Piano key", citybird: "City bird", hophop: "Hop hop", goodday: "Good day",
    waybackhome: "Way back home", autoadaptive: "Auto adaptive", auto: "Auto", color: "Color", off: "Off", on: "On", schedule: "Schedule" };
  const nice = (o, c) => { const k = String(o); if (c?.labels?.[k]) return c.labels[k]; if (OPT[k.toLowerCase()]) return OPT[k.toLowerCase()]; const t = k.replace(/_/g, " "); return t.charAt(0).toUpperCase() + t.slice(1); };
  const numFmt = (v, c) => `${+(+v).toFixed((c.step || 1) < 1 ? 1 : 0)}${c.unit ? (c.unit === "%" ? "%" : " " + c.unit) : ""}`;
  const ctl = async (id, value, label) => {
    if (busy) return; busy = true; el.classList.add("busy");
    try { st = await api(`api/cameras/${camId}/reolink/capabilities`, { json: { id, value } }); render(); if (label) note(label); }
    catch (e) { note("The camera said no", String(e.message || e)); render(); }
    busy = false; el.classList.remove("busy");
  };
  function capCtl(c) {
    if (!c.available) return h("span", { class: "ctl-na", title: c.error || "" }, "Unavailable");
    const on = c.state === "on";
    switch (c.domain) {
      case "switch": return sw(on, (v) => ctl(c.id, v, `${c.name} ${v ? "on" : "off"}`));
      case "light": return sw(on, (v) => ctl(c.id, { on: v }, `${c.name} ${v ? "on" : "off"}`));
      case "siren": return h("div", { class: "row", style: { gap: "6px" } },
        h("button", { class: "pill sm" + (on ? " primary" : ""), onclick: () => ctl(c.id, true, `${c.name} sounding`) }, "Sound"),
        h("button", { class: "pill sm", onclick: () => ctl(c.id, false, `${c.name} stopped`) }, "Stop"));
      case "button": return h("button", { class: "pill sm", onclick: async () => {
        if (/reboot|restart/i.test(c.id) && !(await confirmBox(`Restart ${C.name}? It's offline for about a minute.`, "Restart"))) return;
        ctl(c.id, null, c.name); } }, /reboot|restart/i.test(c.id) ? "Restart" : "Run");
      case "select": {
        const opts = c.options || [];
        if (opts.length && opts.length <= 3 && opts.every((o) => nice(o, c).length <= 10))
          return seg(c.state, opts.map((o) => [o, nice(o, c)]), (v) => ctl(c.id, v, `${c.name}: ${nice(v, c)}`));
        return h("select", { class: "in sm ctl-sel", onchange: (e) => ctl(c.id, e.target.value, `${c.name}: ${nice(e.target.value, c)}`) },
          !opts.includes(String(c.state)) && h("option", { value: "", selected: true, disabled: true }, opts.length ? "Choose…" : "None"),
          ...opts.map((o) => h("option", { value: o, selected: o === String(c.state) }, nice(o, c))));
      }
      case "number": {
        const v = parseFloat(c.state);
        return slider(isNaN(v) ? null : v, (x) => ctl(c.id, x, `${c.name}: ${numFmt(x, c)}`), c.min ?? 0, c.max ?? 100, c.step || 1, (x) => numFmt(x, c));
      }
      case "binary_sensor": return h("span", { class: "ctl-chip" + (on ? " on" : "") }, on ? "Detected" : "Clear");
      case "sensor": return h("span", { class: "mono", style: { fontSize: "13px" } }, c.state == null ? "–" : `${nice(c.state, c)}${c.unit ? " " + c.unit : ""}`);
    }
    return h("span", { class: "muted" }, String(c.state ?? ""));
  }
  function render() {
    const byId = Object.fromEntries(st.capabilities.map((c) => [c.id, c]));
    const fl = byId[st.quick?.floodlight], sir = byId[st.quick?.siren];
    const quick = (fl || sir) && h("div", { class: "ctl-quick" },
      fl && h("button", { class: "ctl-big" + (fl.state === "on" ? " on" : ""), onclick: () => ctl(fl.id, { on: fl.state !== "on" }, fl.state === "on" ? "Floodlight off" : "Floodlight on") }, iconEl("bulb"), h("span", {}, fl.state === "on" ? "Floodlight on" : "Floodlight")),
      sir && h("button", { class: "ctl-big warn", onclick: () => ctl(sir.id, true, "Siren sounding") }, iconEl("siren"), h("span", {}, "Sound siren")),
      sir && h("button", { class: "ctl-big", onclick: () => ctl(sir.id, false, "Siren stopped") }, iconEl("mute"), h("span", {}, "Stop siren")));
    // the PTZ pad does the moves, and the big buttons above sound the siren
    const caps = st.capabilities.filter((c) => !/ptz_(left|right|up|down|stop|zoom_in|zoom_out|left_up|left_down|right_up|right_down)(_\d+)?$/.test(c.id) && c.id !== sir?.id);
    const groups = [];
    for (const c of caps) { let g = groups.find((x) => x.name === c.group); if (!g) groups.push(g = { name: c.group, items: [] }); g.items.push(c); }
    let openState = {};
    try { openState = JSON.parse(localStorage.getItem("ctlGroups") || "{}"); } catch {}
    const det = (g) => {
      const d = h("details", { class: "ctl-grp", open: openState[g.name] ?? OPEN.includes(g.name) },
        h("summary", {}, iconEl(GROUP_IC[g.name] || "sliders", "ic sm"), h("span", {}, g.name), h("em", {}, g.items.length), iconEl("chev-down", "ic sm chev")),
        ...g.items.map((c) => {
          const extra = c.domain === "light" && c.brightness != null && c.available
            ? h("div", { class: "ctl-sub" }, h("span", {}, "Brightness"), slider(c.brightness, (v) => ctl(c.id, { brightness: v }, `${c.name}: ${v}%`), 0, 100, 1, (v) => `${v}%`)) : null;
          return h("div", { class: "ctl-row" + (c.available ? "" : " na") },
            h("div", { class: "ctl-l" }, h("span", {}, c.name), (c.sub && g.name !== "Chime" || c.advanced) && h("small", {}, [c.sub && g.name !== "Chime" ? c.sub : "", c.advanced ? "Advanced" : ""].filter(Boolean).join(" · "))),
            capCtl(c), extra);
        }));
      d.addEventListener("toggle", () => { openState[g.name] = d.open; try { localStorage.setItem("ctlGroups", JSON.stringify(openState)); } catch {} });
      return d;
    };
    const dev = st.device;
    const where = st.via === "home_assistant"
      ? (dev ? `${dev.name}${dev.model ? " · " + dev.model : ""} in Home Assistant` : "Home Assistant")
      : dev ? [dev.model, dev.nvr ? `${dev.nvr}, channel ${dev.channel + 1}` : dev.host].filter(Boolean).join(" · ") : "";
    fill(body,
      st.note && h("div", { class: "ctl-note" }, iconEl("alert", "ic sm"), h("span", {}, st.note)),
      quick,
      groups.length ? groups.map(det) : h("p", { class: "muted", style: { padding: "12px 2px" } }, "The camera didn't report any controls."),
      h("p", { class: "muted ctl-foot" }, `${where} · ${caps.length} controls · `,
        h("a", { href: "#", style: { color: "var(--accent)" }, onclick: (e) => { e.preventDefault(); showDetails(); } }, "Details")));
  }
  function showDetails() {
    const dev = st.device;
    modal(st.via === "home_assistant" ? "Home Assistant" : "What the camera reports", h("div", {},
      h("p", { class: "muted", style: { margin: "0 0 12px" } }, st.via === "home_assistant"
        ? (dev ? `This camera is the “${dev.name}” device${dev.model ? ` (${dev.model})` : ""} in Home Assistant's Reolink integration.` : "Matched by entity names in Home Assistant.")
        : `Read from ${dev?.nvr ? `the NVR ${dev.nvr} (${dev.host}), channel ${dev.channel + 1}` : `the camera at ${dev?.host}`}${dev?.model ? `, a ${dev.model}` : ""}. The camera's capability list decides which controls show.`),
      h("div", { class: "kv-list" }, ...st.capabilities.map((c) => h("div", { class: "kv" }, h("span", { class: "muted" }, `${c.group} · ${c.name}`),
        h("code", {}, c.available ? `${c.id} = ${c.state ?? "–"}` : `${c.id} (unavailable${c.error ? ": " + c.error : ""})`)))),
      h("div", { class: "actions" }, h("a", { class: "pill", href: "#/settings/plugin-reolink" }, "Reolink settings"))), { width: "640px" });
  }
  async function load(fresh) {
    try { st = await api(`api/cameras/${camId}/reolink/capabilities${fresh ? "?fresh=1" : ""}`); render(); }
    catch (e) { fill(body, h("div", { class: "test-result", style: { color: "var(--bad)" } }, String(e.message || e))); }
  }
  load(false);
  const poll = setInterval(() => !busy && document.visibilityState === "visible" && !el.querySelector("select:focus,input:active") && load(false), 15000);
  return { close };
}

/** Reolink PTZ presets, patrols, guard position and calibration. */
function openPresets(camId, anchor, onChange) {
  let st = null;
  const body = h("div", {}, h("div", { class: "row", style: { gap: "12px", padding: "20px 0" } }, h("div", { class: "spin", style: { position: "static", margin: 0 } }), "Loading presets…"));
  const m = modal("Presets & patrols", body, { width: "560px" });
  const ptzApi = async (json, label) => {
    try { st = await api(`api/cameras/${camId}/reolink/ptz`, { json }); render(); onChange?.(); if (label) note(label); } catch (e) { errToast(e); }
  };
  const nameIn = h("input", { class: "in", placeholder: "Name for this position, e.g. Gate", maxlength: 31 });
  function render() {
    const p = st.features.ptz || {};
    const presets = p.presets || [];
    const lim = st.via === "baichuan";
    fill(body,
      st.note && h("p", { class: "muted", style: { fontSize: "13px" } }, st.note),
      h("div", { class: "field" }, h("label", {}, "Save where the camera is pointing now"),
        h("div", { class: "row", style: { gap: "8px" } }, nameIn,
          h("button", { class: "pill primary", icon: "plus", onclick: () => { ptzApi({ action: "preset_save", name: nameIn.value.trim() }, "Preset saved"); nameIn.value = ""; } }, "Save"))),
      h("h6", { class: "pp-h" }, `Presets (${presets.length})`),
      presets.length ? h("div", { class: "pp-list" }, ...presets.map((pr) => h("div", { class: "pp-row" },
        h("button", { class: "pp-go", title: "Go there", onclick: () => ptzApi({ action: "preset_goto", id: pr.id }) }, iconEl("pin", "ic sm"), h("span", {}, pr.name)),
        !lim && h("button", { class: "icon-btn sm", title: "Rename", html: icon("edit"), onclick: async () => {
          const n = await prompt2("Rename preset", pr.name); if (n) ptzApi({ action: "preset_rename", id: pr.id, name: n }, "Renamed"); } }),
        !lim && h("button", { class: "icon-btn sm", title: "Delete", html: icon("trash"), onclick: async () => {
          if (await confirmBox(`Delete the preset "${pr.name}"?`)) ptzApi({ action: "preset_delete", id: pr.id }, "Preset deleted"); } }))))
        : h("p", { class: "muted" }, "No presets yet. Point the camera, name the position above and save it."),
      p.patrols !== undefined && h("h6", { class: "pp-h" }, "Patrols"),
      p.patrols !== undefined && h("div", { class: "pp-list" },
        ...(p.patrols.length ? p.patrols : [{ id: 0, name: "Patrol 1", running: false, presets: [] }]).map((pa) => h("div", { class: "pp-row" },
          h("div", { class: "pp-go", style: { cursor: "default" } }, iconEl("route", "ic sm"), h("span", {}, pa.name, h("small", { class: "muted" }, `  ${pa.presets.length} stop${pa.presets.length === 1 ? "" : "s"}`))),
          pa.presets.length ? h("button", { class: "pill sm" + (pa.running ? " primary" : ""), onclick: () => ptzApi({ action: pa.running ? "patrol_stop" : "patrol_start", id: pa.id }, pa.running ? "Patrol stopped" : "Patrol started") }, pa.running ? "Stop" : "Start") : null,
          h("button", { class: "icon-btn sm", title: "Edit route", html: icon("edit"), onclick: () => editPatrol(pa, presets) })))),
      p.guard && h("h6", { class: "pp-h" }, "Guard position"),
      p.guard && h("p", { class: "muted", style: { margin: "0 0 8px" } }, "Where the camera returns to after it's been moved or has tracked something."),
      p.guard && h("div", { class: "row", style: { gap: "8px", flexWrap: "wrap" } },
        h("button", { class: "pill sm", onclick: () => ptzApi({ action: "guard_set" }, "Guard position saved") }, "Set to current view"),
        p.guard.set && h("button", { class: "pill sm", onclick: () => ptzApi({ action: "guard_goto" }) }, "Go to it"),
        p.guard.set && h("label", { class: "row", style: { gap: "8px" } }, (() => { const i = h("input", { type: "checkbox" }); i.checked = p.guard.enabled;
          i.onchange = () => ptzApi({ action: i.checked ? "guard_enable" : "guard_disable" }); return h("label", { class: "switch" }, i, h("span")); })(), "Return automatically after",
          (() => { const s = h("select", { class: "in sm", onchange: (e) => ptzApi({ action: p.guard.enabled ? "guard_enable" : "guard_disable", timeout: +e.target.value }) },
            ...[10, 30, 60, 120, 300, 600].map((v) => h("option", { value: v, selected: v === p.guard.timeout }, v < 60 ? `${v}s` : `${v / 60} min`))); return s; })())),
      p.calibrate && h("div", { style: { marginTop: "18px" } }, h("button", { class: "pill sm", onclick: async () => {
        if (await confirmBox("Calibrate pan and tilt? The camera sweeps through its whole range, which takes about a minute.", "Calibrate")) ptzApi({ action: "calibrate" }, "Calibrating"); } }, "Calibrate PTZ")));
  }
  function editPatrol(pa, presets) {
    const stops = pa.presets.map((x) => ({ ...x }));
    const nm = h("input", { class: "in", value: pa.name, maxlength: 31 });
    const list = h("div", { class: "pp-list" });
    const draw = () => fill(list, ...stops.map((x, i) => h("div", { class: "pp-row" },
      h("select", { class: "in sm", style: { flex: 1 }, onchange: (e) => (x.id = +e.target.value) }, ...presets.map((pr) => h("option", { value: pr.id, selected: pr.id === x.id }, pr.name))),
      h("select", { class: "in sm", title: "Stay for", onchange: (e) => (x.dwell = +e.target.value) }, ...[3, 5, 10, 15, 30, 60].map((d) => h("option", { value: d, selected: d === x.dwell }, `${d}s`))),
      h("button", { class: "icon-btn sm", html: icon("trash"), onclick: () => { stops.splice(i, 1); draw(); } }))),
      !presets.length ? h("p", { class: "muted" }, "Save some presets first.") : "");
    draw();
    const pm = modal(`Patrol route`, h("div", {}, h("div", { class: "field" }, h("label", {}, "Name"), nm),
      h("label", { class: "muted", style: { display: "block", margin: "6px 0" } }, "Stops, in order"), list,
      presets.length ? h("button", { class: "pill sm", icon: "plus", style: { marginTop: "8px" }, onclick: () => { stops.push({ id: presets[0].id, dwell: 10, speed: 32 }); draw(); } }, "Add stop") : null,
      h("div", { class: "actions", style: { marginTop: "16px" } }, h("button", { class: "pill primary", onclick: () => { pm.close(); ptzApi({ action: "patrol_save", id: pa.id, name: nm.value, presets: stops }, "Patrol saved"); } }, "Save"))), { width: "480px" });
  }
  api(`api/cameras/${camId}/reolink?fresh=1`).then((r) => { st = r; render(); }).catch((e) => fill(body, h("div", { class: "test-result", style: { color: "var(--bad)" } }, e.message)));
}

function CameraView(root, parts, q) {
  const cams = S.config.cameras;
  if (!cams.length) { root.append(h("div", { class: "page" }, h("div", { class: "empty" }, "No cameras yet. ", h("a", { href: "#/settings/cameras", style: { color: "var(--accent)" } }, "Add one →")))); return; }
  const camId0 = parts[1] && cam(parts[1]) ? parts[1] : (cam(S.ui.lastCam) ? S.ui.lastCam : cams[0].id);
  const camId = cam(camId0)?.parent || camId0;  // a zoom lens opens on its camera, where it's shown below the wide view
  if (S.ui.lastCam !== camId) { S.ui.lastCam = camId; saveUI(); }
  const C = cam(camId), pre = S.config.pre_capture;
  // Per-camera view settings (saved with the rest of the UI state, so they follow you between browsers).
  const VIEW_DEFAULT = { fit: "contain", stream: "auto", rotate: 0, boxes: !!S.ui.overlays, zones: false, badge: true, talk: true };
  const view = { ...VIEW_DEFAULT, ...((S.ui.camView || {})[camId] || {}) };
  const saveView = () => { S.ui.camView = { ...(S.ui.camView || {}), [camId]: { ...view } }; saveUI(); };
  const useSub = () => view.stream === "sub" || (view.stream === "auto" && (S.ui.subStream || innerWidth < 760));
  let mode = "live", follow = true, muted = true, overlays = view.boxes, rate = 1;

  // ---- stage
  const stage = h("div", { class: "stage", "data-fit": view.fit, "data-rot": String(view.rotate), "data-badge": view.badge ? "1" : "0", style: { "--stage-h": layout("stageH", "64vh") } });
  const blurBg = h("img", { class: "blur-bg", hidden: true, alt: "" });
  const scrubImg = h("img", { class: "scrub", hidden: true, alt: "" });
  const msg = h("div", { class: "msg", hidden: true }, iconEl("noVideo"), h("b", {}, "No recording"), h("span", {}, "Nothing was recorded at this time"));
  const statusDot = h("span", { class: "dot live" });
  const nameChip = h("span", { class: "nm-chip" }, C.name);
  const badgeLive = h("div", { class: "badge-row" });
  const badge = h("div", { class: "badge" }, nameChip, badgeLive);
  stage.append(blurBg, scrubImg, msg, badge);
  let live = null;
  const player = new SegmentPlayer(stage, camId, {
    onTime: (t) => { if (mode !== "playback") return; vt.setTime(t); highlight(t); syncZoom(t); },
    onState: (s, t, next) => {
      const gap = s === "nodata" || s === "gap";
      msg.hidden = !gap; blurBg.hidden = !gap;
      if (gap) { blurBg.src = `api/cameras/${camId}/preview?ts=${Math.floor(t)}`; msg.lastChild.textContent = s === "gap" ? `Next recording at ${fmtTime(next, true)}` : "Nothing was recorded at this time"; }
    } });
  const boxes = new BoxOverlay(stage, camId);
  boxes.zones = view.zones;
  // ---- the zoom lens of a dual-lens camera (TrackMix): its own picture right below, following the main one
  const Z = zoomOf(camId);
  let zlive = null, zplayer = null, zboxes = null, zstage = null, zmsg = null, zSynced = 0;
  if (Z) {
    const half = `calc(${layout("stageH", "64vh")} / 2)`;
    stage.style.setProperty("--stage-h", half);
    stage.append(h("span", { class: "lens-tag" }, "Wide"));
    zmsg = h("div", { class: "msg", hidden: true }, iconEl("noVideo"), h("b", {}, "No recording"), h("span", {}, "The zoom lens recorded nothing at this time"));
    zstage = h("div", { class: "stage zstage", "data-fit": view.fit, style: { "--stage-h": half } }, zmsg, h("span", { class: "lens-tag" }, "Zoom"));
    zplayer = new SegmentPlayer(zstage, Z.id, { onState: (st) => { zmsg.hidden = !(st === "nodata" || st === "gap"); } });
    zboxes = new BoxOverlay(zstage, Z.id);
    onCleanup(() => { zplayer.destroy(); zlive?.destroy(); zboxes.destroy(); });
  }
  // ---- collapsing and resizing the zoom view: a divider between the two pictures. Tap it to hide the zoom view
  // (a slim strip with a thumbnail stays, tap it to show it again); drag it to size the zoom view, all the way down
  // to collapse. Remembered per camera. While collapsed the zoom view's live stream stops, to save data; the zoom
  // lens keeps recording and detecting on the server.
  const zKey = `zoomSplit:${camId}`;
  let zs = { collapsed: false, frac: 1 };
  try { zs = { ...zs, ...JSON.parse(localStorage.getItem(zKey) || "{}") }; } catch {}
  const saveZs = () => { try { localStorage.setItem(zKey, JSON.stringify({ collapsed: zs.collapsed, frac: zs.frac })); } catch {} };
  let zgrip = null, zstrip = null, zThumbStop = null;
  const zOpen = () => !!Z && !zs.collapsed;
  function sizeZoom() {
    if (!zstage) return;
    if (zs.frac >= 0.99) { zstage.style.height = ""; zstage.classList.remove("sized"); return; }
    const wideH = stage.getBoundingClientRect().height || (stage.clientWidth * 9) / 16;
    zstage.style.height = `${Math.round(wideH * zs.frac)}px`; zstage.classList.add("sized");
  }
  function setZoomCollapsed(c) {
    zs.collapsed = c; saveZs();
    zstage.hidden = c; zstrip.hidden = !c;
    zgrip.querySelector(".zg-l").textContent = c ? "Show zoom" : "Hide zoom";
    zgrip.querySelector(".zg-ic").replaceWith(iconEl(c ? "up" : "down", "zg-ic"));
    zgrip.hidden = c;
    if (c) {
      zlive?.destroy(); zlive = null; zplayer.pause?.(); zboxes.set(false);
      const img = zstrip.querySelector("img");
      zThumbStop = poller(img, () => `api/cameras/${Z.id}/latest.jpg?h=120`, () => 0.2, () => {})  // one picture every 5 s;
    } else {
      zThumbStop?.(); zThumbStop = null; sizeZoom();
      if (mode === "live") { zlive = new LivePlayer(zstage, Z.id, { sub: true, muted: true }); zboxes.set(overlays); }
      else { zSynced = Date.now(); zplayer.seek(vt.t, player.playing).catch(() => {}); }
    }
  }
  if (Z) {
    zgrip = h("button", { class: "zgrip", type: "button", "aria-label": "Drag to resize the zoom view, tap to hide it" },
      h("span", { class: "zg-bar" }), iconEl("down", "zg-ic"), h("span", { class: "zg-l" }, "Hide zoom"));
    zstrip = h("button", { class: "zstrip", type: "button", hidden: true, "aria-label": "Show the zoom view", onclick: () => setZoomCollapsed(false) },
      h("img", { alt: "", class: "zs-th" }), h("span", { class: "zs-t" }, h("b", {}, "Zoom lens"), h("span", {}, "Tap to show")),
      h("span", { class: "zs-show" }, "Show", iconEl("up")));
    // drag to resize; a tap (no real movement) hides it
    let drag = null;
    zgrip.addEventListener("pointerdown", (e) => {
      drag = { y: e.clientY, h0: zstage.getBoundingClientRect().height, wide: stage.getBoundingClientRect().height, moved: false };
      zgrip.setPointerCapture(e.pointerId); zgrip.classList.add("drag");
    });
    zgrip.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const dy = e.clientY - drag.y;
      if (Math.abs(dy) > 6) drag.moved = true;
      if (!drag.moved) return;
      const hNew = Math.max(0, Math.min(drag.wide, drag.h0 - dy));
      zs.frac = Math.max(0.15, hNew / drag.wide);
      zstage.style.height = `${Math.round(Math.max(hNew, 24))}px`; zstage.classList.add("sized");
      zgrip.querySelector(".zg-l").textContent = hNew < drag.wide * 0.15 ? "Release to hide" : `Zoom · ${Math.round((hNew / drag.wide) * 100)}%`;
    });
    const end = (e) => {
      if (!drag) return;
      const d = drag; drag = null; zgrip.classList.remove("drag");
      if (!d.moved) { setZoomCollapsed(true); return; }
      const hNow = zstage.getBoundingClientRect().height;
      if (hNow < d.wide * 0.15) { zs.frac = Math.max(zs.frac, 0.5); setZoomCollapsed(true); return; }
      if (zs.frac > 0.95) zs.frac = 1;
      sizeZoom(); saveZs(); zgrip.querySelector(".zg-l").textContent = "Hide zoom";
    };
    zgrip.addEventListener("pointerup", end); zgrip.addEventListener("pointercancel", end);
    zgrip.addEventListener("keydown", (e) => {  // keyboard: arrows resize, Enter/Space hide
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault(); zs.frac = Math.max(0.15, Math.min(1, zs.frac + (e.key === "ArrowUp" ? 0.1 : -0.1))); sizeZoom(); saveZs();
      }
    });
    const ro = new ResizeObserver(() => sizeZoom()); ro.observe(stage);
    onCleanup(() => { ro.disconnect(); zThumbStop?.(); });
  }
  // Keep the zoom picture on the main one's time (each lens has its own recordings), checking every few seconds
  function syncZoom(t) {
    if (!zOpen() || !player.playing || Date.now() - zSynced < 4000) return;
    const zt = zplayer.time();
    if (zt == null || Math.abs(zt - t) > 1.5) { zSynced = Date.now(); zplayer.seek(t, true).catch(() => {}); }
  }
  onCleanup(() => { player.destroy(); live?.destroy(); boxes.destroy(); vt.destroy(); });
  // Stream resolution, top right of the picture: read from the video (or snapshot) itself, so it follows main/sub switches.
  // Shown as a simple label (4K, 2K, 1080p, 720p, 480p…); tap it to pick the stream (Auto / High / Low).
  const resName = (w, ht) => { const p = Math.min(w, ht); return p >= 2000 ? "4K" : p >= 1400 ? "2K" : p >= 1000 ? "1080p" : p >= 700 ? "720p" : `${Math.round(p / 10) * 10}p`; };
  const resLabel = h("span", { class: "rb-l" });
  const resBadge = h("button", { class: "res-badge", hidden: true, title: "Stream quality (tap to change)",
    onclick: (e) => { e.stopPropagation(); resBadge.blur(); openStreamPick(); } }, resLabel, iconEl("down", "ic rb-c"));
  stage.append(resBadge);
  let resFull = "";
  const showRes = () => {
    const src = mode === "live" ? live?.frame?.() : player.frame?.();
    const w = src?.videoWidth || src?.naturalWidth, ht = src?.videoHeight || src?.naturalHeight;
    resBadge.hidden = !(w && ht);
    if (w && ht) { const txt = resName(w, ht); resFull = `${w}×${ht}`; if (resLabel.textContent !== txt) resLabel.textContent = txt; }
  };
  function openStreamPick() {
    const cur = view.stream || "auto";
    const opt = (k, label, sub) => h("button", { class: cur === k ? "on" : "", onclick: () => {
      pop.remove(); if (k === cur) return; view.stream = k; saveView(); if (mode === "live") startLive(); } },
      h("span", { class: "sp-t" }, h("b", {}, label), h("small", {}, sub)), cur === k ? iconEl("check", "ic sm") : h("span", { class: "ic sm" }));
    const pop = popover(resBadge, h("div", {},
      h("div", { class: "sp-h" }, "Stream", resFull && h("small", {}, ` · ${resFull} now`)),
      opt("auto", "Auto", "Picks for your screen and connection"),
      opt("main", "High", "Full-quality main stream"),
      opt("sub", "Low", "Smaller sub stream, saves data"),
      mode === "playback" && h("div", { class: "sp-n" }, "Recordings always play in full quality. This applies when you go back to live.")), "menu stream-pop");
  }
  const resIv = setInterval(showRes, 1000);
  onCleanup(() => clearInterval(resIv));
  const setBadge = () => fill(badgeLive, mode === "live" ? h("span", {}, h("i", { class: "dot rec", style: { width: "8px", height: "8px" } }), "LIVE") : h("span", {}, "PLAYBACK", rate !== 1 ? ` ${rate}×` : ""));

  // ---- bar
  const playBtn = h("button", { class: "icon-btn", hidden: true, title: "Play / pause (space)", onclick: () => togglePlay() });
  const skip = (d) => enterPlayback((mode === "live" ? now() : player.time() || vt.t) + d).catch(errToast);
  const backBtn = h("button", { class: "icon-btn", hidden: true, title: "Back 10 seconds (←)", html: icon("back10"), onclick: () => skip(-10) });
  const fwdBtn = h("button", { class: "icon-btn", hidden: true, title: "Forward 10 seconds (→)", html: icon("fwd10"), onclick: () => skip(10) });
  const rateBtn = h("button", { class: "icon-btn mono", hidden: true, style: { fontWeight: 700, fontSize: "14px" }, onclick: () => {
    rate = [1, 2, 4, 8, 16][([1, 2, 4, 8, 16].indexOf(rate) + 1) % 5]; player.setRate(rate); zplayer?.setRate(rate); rateBtn.textContent = `${rate}×`; setBadge(); } }, "1×");
  const muteBtn = h("button", { class: "icon-btn", title: "Sound", html: icon("mute"), onclick: () => { muted = !muted; live?.setMuted(muted); player.setMuted(muted); muteBtn.innerHTML = icon(muted ? "mute" : "speaker"); } });
  // Inside the phone app over plain HTTP the app shows its own hold-to-talk button instead.
  // Inside the phone app, talk and PTZ move into the Controls tab (the app records the voice natively).
  const appTalk = EMBED && !!window.SENTINEL_APP?.talk && C.talk && can("talk", camId);
  const appPtz = EMBED && C.ptz && can("ptz", camId);
  const talkBtn = C.talk && can("talk", camId) && !EMBED ? h("button", { class: "icon-btn talk-btn", title: "Hold a conversation (two-way audio)", html: icon("mic"), hidden: !view.talk, onclick: () => toggleTalk() }) : null;
  const ptzBtn = C.ptz && can("ptz", camId) && !EMBED ? h("button", { class: "icon-btn", title: "Pan / tilt / zoom", html: icon("joystick"), onclick: () => togglePtz() }) : null;
  const ctlBtn = C.reolink && can("controls", camId) ? h("button", { class: "icon-btn", title: "Camera controls", html: icon("toggles"), onclick: () => toggleControls() }) : null;
  // Fullscreen. Where the web view can't (some in-app browsers), the picture fills the screen with CSS instead.
  const toggleFull = () => {
    if (document.fullscreenElement) return void document.exitFullscreen?.();
    if (stage.classList.contains("fake-fs")) return void stage.classList.remove("fake-fs");
    const p = stage.requestFullscreen?.();
    if (!p) stage.classList.add("fake-fs"); else p.catch(() => stage.classList.add("fake-fs"));
  };
  const fsBtn = h("button", { class: "icon-btn", title: "Fullscreen", html: icon("aspect"), onclick: toggleFull });
  function openViewSettings() {
    const viewBtn = moreBtn;
    const seg = (key, opts, apply) => h("div", { class: "seg vs-seg" }, ...opts.map(([v, l]) => {
      const b = h("button", { class: view[key] === v ? "on" : "", onclick: () => {
        view[key] = v; saveView(); [...b.parentNode.children].forEach((x) => x.classList.toggle("on", x === b)); apply?.(); } }, l);
      return b; }));
    const sw = (key, label, apply) => { const i = h("input", { type: "checkbox", checked: !!view[key], onchange: () => { view[key] = i.checked; saveView(); apply?.(); } });
      return h("label", { class: "vs-sw" }, h("span", {}, label), h("span", { class: "switch sm" }, i, h("span", {}))); };
    const body = h("div", { class: "vs" },
      h("div", { class: "vs-h" }, h("b", {}, `View for ${C.name}`), h("span", {}, "Saved per camera")),
      h("div", { class: "vs-l" }, "Picture"), seg("fit", [["contain", "Fit"], ["cover", "Fill"], ["fill", "Stretch"]], () => { stage.dataset.fit = view.fit; if (zstage) zstage.dataset.fit = view.fit; boxes.draw(); }),
      h("div", { class: "vs-l" }, "Stream"), seg("stream", [["auto", "Auto"], ["main", "High"], ["sub", "Low"]], () => mode === "live" && startLive()),
      h("div", { class: "vs-l" }, "Rotate"), seg("rotate", [[0, "0°"], [90, "90°"], [180, "180°"], [270, "270°"]], () => { stage.dataset.rot = String(view.rotate); }),
      h("div", { class: "vs-l" }, "Show on the picture"),
      sw("boxes", "Detection boxes", () => { overlays = view.boxes; boxes.set(overlays && mode === "live"); zboxes?.set(overlays && mode === "live"); }),
      sw("zones", "Zones", () => { boxes.zones = view.zones; boxes.set(overlays && mode === "live"); boxes.draw(); }),
      sw("badge", "Name, live label and resolution", () => { stage.dataset.badge = view.badge ? "1" : "0"; }),
      talkBtn && sw("talk", "Talk button", () => { talkBtn.hidden = !view.talk; }),
      h("button", { class: "pill sm", style: { marginTop: "6px", alignSelf: "flex-start" }, onclick: () => {
        Object.assign(view, VIEW_DEFAULT); saveView(); pop.remove(); viewBtn.classList.remove("on");
        stage.dataset.fit = view.fit; stage.dataset.rot = "0"; stage.dataset.badge = "1"; if (talkBtn) talkBtn.hidden = false;
        overlays = view.boxes; boxes.zones = false; boxes.set(overlays && mode === "live"); if (mode === "live") startLive(); } }, "Reset to default"));
    const pop = popover(viewBtn, body, "vs-pop");
    const off = new MutationObserver(() => { if (!pop.isConnected) { viewBtn.classList.remove("on"); off.disconnect(); } });
    off.observe(document.body, { childList: true });
  }
  const moreBtn = h("button", { class: "icon-btn", html: icon("more"), onclick: () => menu(moreBtn, [
    can("export", camId) && ["download", "Export clip…", openExport], ["camera", "Save snapshot", saveSnapshot],
    ["sliders", "View settings…", openViewSettings], can("settings") && ["zone", "Edit zones…", () => openZoneEditor(camId)]].filter(Boolean)) });
  const gearBtn = can("settings") && h("button", { class: "icon-btn", title: "Camera settings", html: icon("gear"), onclick: () => go(`#/settings/cameras/${camId}`) });
  const bellBtn = can("settings") && h("button", { class: "icon-btn", title: "Notifications for this camera", html: icon("bell"), onclick: () => go(`#/settings/notifications/${camId}`) });
  const bar = EMBED ? null : h("div", { class: "cv-bar" }, rateBtn, h("div", { class: "spacer" }), muteBtn, talkBtn, ctlBtn, ptzBtn, fsBtn, moreBtn, bellBtn, gearBtn);

  // ---- phone app: the controls sit on the video and fade away
  // Rewind / play-pause / forward in the middle (playback only), bell and more top right, sound and full screen bottom
  // right. They fade 1.5 s after play or pause and after a few idle seconds; a tap on the picture brings them back.
  // Double-tapping the left or right side skips 10 s back or forward, adding up with each tap.
  let ov = null;
  if (!EMBED) {
    // Browser: rewind / play-pause / forward sit in the middle of the picture during playback, like the app.
    // They show while the mouse moves over the picture and fade after a couple of idle seconds.
    for (const b of [backBtn, playBtn, fwdBtn]) b.classList.add("ov-big");
    ov = h("div", { class: "cv-ov desk" }, h("div", { class: "ov-mid" }, backBtn, playBtn, fwdBtn));
    stage.append(ov);
    let hideT = null;
    const show = (ms = 2500) => { stage.classList.add("ov-on"); clearTimeout(hideT); hideT = setTimeout(() => { if (!ov.querySelector(".ov-mid button:hover")) stage.classList.remove("ov-on"); }, ms); };
    ov.show = show;
    stage.addEventListener("mousemove", () => show());
    stage.addEventListener("mouseleave", () => { clearTimeout(hideT); stage.classList.remove("ov-on"); });
    ov.addEventListener("click", (e) => { if (e.target.closest("button")) { e.stopPropagation(); show(e.target.closest("button") === playBtn ? 1500 : 2500); } });
  }
  if (EMBED) {
    for (const b of [backBtn, playBtn, fwdBtn]) b.classList.add("ov-big");
    rateBtn.classList.add("ov-rate");
    const skipHint = h("div", { class: "ov-skip" });
    ov = h("div", { class: "cv-ov" },
      h("div", { class: "ov-mid" }, backBtn, playBtn, fwdBtn),
      h("div", { class: "ov-tr" }, bellBtn, moreBtn),
      h("div", { class: "ov-br" }, muteBtn, fsBtn),
      h("div", { class: "ov-bl" }, rateBtn), skipHint);
    stage.append(ov);
    let hideT = null, tapT = null, last = { t: 0, side: "" }, sum = 0, sumT = null;
    const show = (ms = 3500) => { stage.classList.add("ov-on"); clearTimeout(hideT); hideT = setTimeout(() => stage.classList.remove("ov-on"), ms); };
    const hide = () => { clearTimeout(hideT); stage.classList.remove("ov-on"); };
    ov.show = show;
    // Any button on the overlay keeps it up a little longer; play / pause makes it go soon after.
    ov.addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; e.stopPropagation(); show(b === playBtn ? 1500 : 3500); });
    stage.addEventListener("click", (e) => {
      if (e.target.closest("button, .fs-ptz, .cc, input, a")) return;
      const r = stage.getBoundingClientRect(), x = (e.clientX - r.left) / r.width;
      const side = x < 0.35 ? "back" : x > 0.65 ? "fwd" : "";
      const nowMs = Date.now();
      if (side && last.side === side && nowMs - last.t < 300) {  // double tap
        clearTimeout(tapT); last = { t: nowMs, side };
        sum += side === "back" ? -10 : 10; skip(side === "back" ? -10 : 10);
        skipHint.className = `ov-skip on ${side}`; skipHint.innerHTML = `${icon(side === "back" ? "back10" : "fwd10")}<b>${sum > 0 ? "+" : "−"}${Math.abs(sum)} s</b>`;
        clearTimeout(sumT); sumT = setTimeout(() => { sum = 0; skipHint.classList.remove("on"); }, 700);
        return;
      }
      last = { t: nowMs, side };
      clearTimeout(tapT); tapT = setTimeout(() => (stage.classList.contains("ov-on") ? hide() : show()), side ? 260 : 0);
    });
    show(4000);
  }

  // ---- PTZ overlay
  let ptzEl = null;
  // PTZ moves, shared by the overlay (browser) and the Controls tab (app).
  const ptzSend = (body) => api(`api/cameras/${camId}/ptz`, { json: body }).catch(errToast);
  // Speed levels: a tap is a short nudge timed on the server; holding moves continuously until release.
  const SPEEDS = [["Fine", 0.016, 60], ["Slow", 0.08, 90], ["Normal", 0.25, 130], ["Fast", 0.6, 220]];
  let ptzLvl = +(localStorage.getItem(`ptzLevel:${camId}`) ?? 0); if (!(ptzLvl in SPEEDS)) ptzLvl = 0;
  const speedButton = (cls, label = (n) => n) => {
    const b = h("button", { class: cls, title: "Movement speed (tap to change)" }, label(SPEEDS[ptzLvl][0]));
    b.onclick = () => { ptzLvl = (ptzLvl + 1) % SPEEDS.length; localStorage.setItem(`ptzLevel:${camId}`, ptzLvl); fill(b, label(SPEEDS[ptzLvl][0])); };
    return b;
  };
  const ptzControl = (b, pan, tilt, zoom) => {
    const send = ptzSend, lvl = () => ptzLvl;
    let timer = null, moving = false;
    const start = (e) => {
      e.preventDefault(); b.setPointerCapture?.(e.pointerId); b.classList.add("on");
      timer = setTimeout(() => { timer = null; moving = true; send({ action: "move", pan, tilt, zoom, speed: SPEEDS[lvl()][1] }); }, 230);
    };
    const end = () => {
      if (!b.classList.contains("on")) return;
      b.classList.remove("on");
      if (timer) { clearTimeout(timer); timer = null; send({ action: "nudge", pan, tilt, zoom, speed: SPEEDS[lvl()][1], ms: SPEEDS[lvl()][2] }); }
      else if (moving) { moving = false; send({ action: "stop" }); }
    };
    b.addEventListener("pointerdown", start); b.addEventListener("pointerup", end); b.addEventListener("pointercancel", end);
    b.addEventListener("contextmenu", (e) => e.preventDefault());
    return b;
  };
  const ptzHold = (dir) => ptzControl(h("button", { class: dir[0], "aria-label": { u: "Up", d: "Down", l: "Left", r: "Right" }[dir[0]], html: icon({ u: "up", d: "down", l: "left", r: "right" }[dir[0]], "ic") }), dir[1], dir[2], 0);
  const ptzPresets = async () => {
    try {
      if (C.reolink) return ((await api(`api/cameras/${camId}/reolink`)).features.ptz?.presets || []).map((p) => ({ id: p.id, name: p.name }));
      return await api(`api/cameras/${camId}/ptz/presets`);
    } catch { return []; }
  };
  const ptzGoTo = (p) => C.reolink ? api(`api/cameras/${camId}/reolink/ptz`, { json: { action: "preset_goto", id: p.id } }).catch(errToast)
    : ptzSend({ action: "preset", preset: p.id });
  const ptzSave = async (n, after) => {
    const name = await prompt2("Save this position", `Preset ${n + 1}`); if (!name) return;
    try { await api(`api/cameras/${camId}/reolink/ptz`, { json: { action: "preset_save", name } }); note(`Saved "${name}"`); after?.(); } catch (e) { errToast(e); }
  };
  // Zoom slider: how far you drag sets how fast it zooms; letting go stops and the slider returns to the middle.
  const ptzZoomSlider = (cls) => {
    const zs = h("input", { type: "range", min: -100, max: 100, step: 1, value: 0, "aria-label": "Zoom (drag left to zoom out, right to zoom in)" });
    let zKey = 0;
    const zSet = () => {
      const v = +zs.value, mag = Math.abs(v);
      const key = mag < 12 ? 0 : Math.sign(v) * Math.min(4, Math.ceil((mag - 12) / 22));
      if (key === zKey) return; zKey = key;
      if (!key) ptzSend({ action: "stop" });
      else ptzSend({ action: "move", pan: 0, tilt: 0, zoom: Math.sign(key), speed: [0, 0.08, 0.2, 0.4, 0.7][Math.abs(key)] });
    };
    const zEnd = () => { zs.value = 0; if (zKey) { zKey = 0; ptzSend({ action: "stop" }); } };
    zs.addEventListener("input", zSet); zs.addEventListener("change", zEnd);
    zs.addEventListener("pointerup", zEnd); zs.addEventListener("pointercancel", zEnd); zs.addEventListener("touchend", zEnd);
    return h("div", { class: cls }, h("span", { title: "Zoom out", html: icon("zout", "ic sm") }), zs, h("span", { title: "Zoom in", html: icon("zin", "ic sm") }));
  };
  // Hold to talk (app only): the app records natively, so the page just tells it when a talk button goes down and up.
  // A newer app buzzes when asked (SENTINEL_APP.haptics); otherwise the page tries the phone's vibration itself.
  const toApp = (m) => { try { window.ReactNativeWebView?.postMessage(JSON.stringify(m)); } catch {} };
  const haptic = (kind = "press") => { if (window.SENTINEL_APP?.haptics) toApp({ type: "haptic", kind }); else navigator.vibrate?.(kind === "press" ? 18 : 10); };
  const talkSetters = [];
  const talkButton = (cls, label) => {
    const b = h("button", { class: cls, "aria-label": "Hold to talk", title: "Hold to talk", html: icon("mic") });
    let down = false;
    b.addEventListener("pointerdown", (e) => { e.preventDefault(); e.stopPropagation(); down = true; b.setPointerCapture?.(e.pointerId); b.classList.add("on"); haptic("press"); toApp({ type: "talk", camera: camId, on: true }); });
    const up = () => { if (!down) return; down = false; b.classList.remove("on"); haptic("release"); toApp({ type: "talk", camera: camId, on: false }); };
    b.addEventListener("pointerup", up); b.addEventListener("pointercancel", up);
    b.addEventListener("contextmenu", (e) => e.preventDefault());
    talkSetters.push((st) => { b.dataset.state = st; if (label) label.textContent = { idle: "Hold to talk", rec: "Talking… let go to send", send: "Sending…", sent: "Played on the camera" }[st] || "Hold to talk"; });
    return b;
  };
  if (appTalk) {
    window.sentinelTalkState = (st) => talkSetters.forEach((f) => f(st));
    onCleanup(() => { if (window.sentinelTalkState) delete window.sentinelTalkState; });
    toApp({ type: "hello", camera: camId, talk: true });  // tells the app this page has its own mic, so it hides its floating one
  }
  // Fullscreen (and the app turned sideways): PTZ zoom on the left, pad on the right, a see-through talk button bottom right.
  const fsPtz = C.ptz && can("ptz", camId);
  if (fsPtz || appTalk) {
    const parts = [];
    if (fsPtz) {
      const fsZoom = ptzZoomSlider("fs-zoom");
      fsZoom.querySelector("input").setAttribute("aria-label", "Zoom (drag up to zoom in, down to zoom out)");
      parts.push(fsZoom, h("div", { class: "spacer" }), h("div", { class: "cc-pad fs-pad" }, ptzHold(["u", 0, 1]), ptzHold(["d", 0, -1]), ptzHold(["l", -1, 0]), ptzHold(["r", 1, 0]), h("i")));
    }
    if (appTalk) parts.push(talkButton("fs-talk"));
    parts.push(h("button", { class: "fs-exit", title: "Exit fullscreen", "aria-label": "Exit fullscreen", html: icon("x"), onclick: toggleFull }));
    stage.append(h("div", { class: "fs-ptz" + (fsPtz ? "" : " talk-only") }, ...parts));
  }
  async function togglePtz() {
    if (ptzEl) { ptzEl.remove(); ptzEl = null; ptzBtn.classList.remove("on"); setPtzPanel(false); return; }
    ptzBtn.classList.add("on");
    const speedBtn = speedButton("ptz-speed");
    const control = ptzControl;
    const hold = ptzHold;
    // Saved positions as one-tap buttons, plus "Save position" and "Manage" (Reolink).
    const strip = h("div", { class: "ptz-presets" });
    const drawStrip = async () => {
      const list = await ptzPresets();
      fill(strip, list.map((p) => h("button", { class: "pp-chip", title: `Go to ${p.name}`, onclick: () => ptzGoTo(p) }, iconEl("pin", "ic sm"), h("span", {}, p.name))),
        C.reolink && h("button", { class: "pp-chip add", title: "Save where the camera is pointing now", onclick: () => ptzSave(list.length, drawStrip) },
          iconEl("plus", "ic sm"), h("span", {}, "Save position")),
        C.reolink && h("button", { class: "pp-chip", title: "Rename, delete, patrols, guard position", onclick: () => openPresets(camId, strip, drawStrip) }, h("span", {}, "Manage")));
    };
    drawStrip();

    ptzEl = h("div", { class: "ptz-wrap" },
      h("div", { class: "ptz" }, h("div", { class: "ptz-side" }, speedBtn),
        h("div", { class: "ptz-pad" }, hold(["u", 0, 1]), hold(["d", 0, -1]), hold(["l", -1, 0]), hold(["r", 1, 0]), h("div", { class: "c" }))),
      ptzZoomSlider("ptz-zoom"), strip);
    // Under the picture, in the panel that only exists for PTZ cameras and only while the PTZ button is on.
    fill(ptzPanel, h("div", { class: "ptz-head" }, h("b", {}, "Pan, tilt & zoom"), h("div", { class: "spacer" }),
      h("button", { class: "icon-btn sm", title: "Close", "aria-label": "Close pan, tilt & zoom", html: icon("x"), onclick: () => togglePtz() })), ptzEl);
    setPtzPanel(true);
  }
  // ---- camera controls drawer (Reolink)
  let ctlEl = null;
  function toggleControls() {
    if (ctlEl) { ctlEl.close(); return; }
    ctlBtn.classList.add("on");
    ctlEl = openControls(stage, camId, () => { ctlEl = null; ctlBtn.classList.remove("on"); });
  }
  onCleanup(() => ctlEl?.close());

  async function toggleTalk() {
    if (live?.talking) { live.stopTalk(); talkBtn.classList.remove("on"); return; }
    if (!window.isSecureContext) return needHttps();
    if (!S.talkOk?.[camId]) {
      const r = await api(`api/cameras/${camId}/talk/check`).catch(() => null);
      if (r && !r.supported) return modal("Two-way audio", h("div", {}, h("p", { style: { margin: "0 0 12px" } }, r.detail),
        h("p", { class: "muted", style: { margin: 0 } }, r.mode === "reolink" ? "Talk only works straight to a camera on its own IP (WiFi cameras on your network). Cameras on the NVR's PoE ports can't receive talk; that's a Reolink limit. The siren still works from the controls (lightbulb) button." : "For Reolink cameras, set Two-way talk to Reolink protocol in the camera's settings. Other brands need the RTSP/ONVIF backchannel. The siren still works from the controls (lightbulb) button.")), { width: "520px" });
      (S.talkOk ||= {})[camId] = true;
    }
    if (mode !== "live") enterLive();
    try { talkBtn.classList.add("on"); await live.talk(true); note("Talking", "Tap the microphone again to stop"); }
    catch (e) { talkBtn.classList.remove("on"); live?.stopTalk(); errToast(e); }
  }
  function saveSnapshot() {
    const src = mode === "live" ? live?.frame() : player.frame();
    if (!src) return (location.href = `api/cameras/${camId}/latest.jpg`);
    const cv = h("canvas"); cv.width = src.videoWidth || src.naturalWidth; cv.height = src.videoHeight || src.naturalHeight;
    cv.getContext("2d").drawImage(src, 0, 0);
    const a = h("a", { href: cv.toDataURL("image/jpeg", .92), download: `${camId}-${new Date().toISOString().slice(0, 19).replace(/:/g, "")}.jpg` }); a.click();
  }

  // ---- modes
  function startLive() { live?.destroy(); live = new LivePlayer(stage, camId, { sub: useSub(), muted, onState: (s) => {
    statusDot.className = "dot " + (s === "offline" ? "bad" : "live"); msg.hidden = s !== "offline";
    if (s === "offline") { msg.children[1].textContent = "Camera offline"; msg.lastChild.textContent = "Trying to reconnect…"; } } });
    stage.prepend(blurBg);
    if (zOpen()) { zlive?.destroy(); zlive = new LivePlayer(zstage, Z.id, { sub: useSub(), muted: true }); } }
  function enterLive() {
    mode = "live"; follow = true; player.hide(); scrubImg.hidden = blurBg.hidden = msg.hidden = true;
    zplayer?.hide(); if (zmsg) zmsg.hidden = true;
    startLive(); boxes.set(overlays); if (zOpen()) zboxes.set(overlays); playBtn.hidden = rateBtn.hidden = backBtn.hidden = fwdBtn.hidden = true; setBadge();
    vt.setTime(now(), true); history.replaceState(null, "", `#/camera/${camId}`);
  }
  async function enterPlayback(t) {
    t = Math.min(t, now() - 3);
    if (mode === "live") { live?.destroy(); live = null; boxes.set(false); if (talkBtn) talkBtn.classList.remove("on"); zlive?.destroy(); zlive = null; zboxes?.set(false); }
    mode = "playback"; playBtn.hidden = rateBtn.hidden = backBtn.hidden = fwdBtn.hidden = false; setBadge();
    vt.setTime(t);
    zSynced = Date.now();
    await Promise.all([player.seek(t, true), zOpen() ? zplayer.seek(t, true).catch(() => {}) : null]);
    scrubImg.hidden = true; playBtn.innerHTML = icon("pause");
    history.replaceState(null, "", `#/camera/${camId}?t=${Math.floor(t)}`);
  }
  function togglePlay() {
    if (mode === "live") return enterPlayback(now() - 30);
    player.playing ? player.pause() : player.play(); playBtn.innerHTML = icon(player.playing ? "pause" : "play");
    if (zOpen()) player.playing ? zplayer.play() : zplayer.pause();
    ov?.show(1500);
  }

  // ---- scrub preview
  let pvBusy = false, pvWant = null;
  const preview = (t) => {
    pvWant = Math.floor(t / 10) * 10; scrubImg.hidden = false;
    if (pvBusy) return; pvBusy = true;
    const want = pvWant, i = new Image();
    const done = () => { pvBusy = false; if (pvWant !== want) preview(pvWant); };
    i.onload = () => { scrubImg.src = i.src; done(); }; i.onerror = done;
    i.src = `api/cameras/${camId}/preview?ts=${want}`;
  };

  // ---- right panel
  const rbody = h("div", { class: "rbody" });
  const vtHost = h("div", { style: { position: "absolute", inset: 0 } });
  const vt = new VTimeline(vtHost, {
    onScrub: (t, final) => { if (!final) { preview(t); return; } enterPlayback(t); },
    onLive: () => enterLive(),
    onEvent: (ev) => enterPlayback(ev.start - pre),
    onDate: (anchor) => openCalendar(anchor),
  });
  // slider left = hours in view, right = seconds
  const zoomV = Number(layout("vtZoom3", 65));
  const sppOf = (v) => 0.2 * Math.pow(300, (100 - v) / 100);
  vt.setZoom(sppOf(zoomV));
  const zoom = h("input", { type: "range", min: 0, max: 100, value: zoomV, title: "Zoom", oninput: (e) => { vt.setZoom(sppOf(+e.target.value)); }, onchange: (e) => setLayout("vtZoom3", +e.target.value) });
  vt.onZoom = () => (zoom.value = 100 - Math.round(Math.log(vt.spp / 0.2) / Math.log(300) * 100));
  vt.onZoomEnd = () => setLayout("vtZoom3", +zoom.value);
  // Pick a day from a month calendar that shows which days have recordings and detections.
  const openCalendar = (anchor) => calendarPicker(anchor, {
    value: vt.t,
    days: (s, e) => api(`api/cameras/${camId}/days?start=${s}&end=${e}&tz=${new Date((s + e) * 500).getTimezoneOffset()}`),
    onPick: (day) => pickDay(day),
  });
  async function pickDay(t) {
    const day = dayOf(t), today = dayOf(now());
    if (day >= today) enterLive();
    else {
      // land on the day's last recording (or its evening) so the whole day is above/below the playhead
      const r = await api(`api/cameras/${camId}/timeline?start=${day}&end=${day + 86400}`).catch(() => null);
      const last = r?.ranges?.length ? r.ranges[r.ranges.length - 1][1] - 30 : r?.events?.length ? r.events[r.events.length - 1].start : day + 86400 - 60;
      const at = Math.max(day, Math.min(last, day + 86400 - 1));
      vt.setTime(at);  // move the timeline first, so the day changes even if the video is slow to load
      try { await enterPlayback(at); } catch (e) { errToast(e); }
    }
    dateLbl.textContent = fmtDay(vt.t, true);
    loaded = [0, 0]; loadTimeline(true);
    if (!detList.hidden) loadDetections();
  }
  const dateLbl = h("span", {});
  const detList = h("div", { class: "det-list", hidden: true });
  // In the app the third tab is Controls (talk, PTZ, quick replies) instead of Find.
  const ctlBox = EMBED && (appTalk || appPtz) ? buildControlsTab() : null;
  const thirdBox = EMBED ? ctlBox : null;  // the browser has no third tab (Find was removed in 2.21.1)
  const showRTab = (i, user) => {
    if (i === 2 && !thirdBox) i = 0;
    tabs.forEach((b, j) => b.classList.toggle("on", j === i));
    vtHost.hidden = i !== 0; detList.hidden = i !== 1; if (ctlBox) ctlBox.hidden = i !== 2;
    cvEl.classList.toggle("ctl-tab", !!ctlBox && i === 2);
    if (EMBED) rhead.hidden = true;  // the app zooms the timeline with a pinch; no slider
    if (i === 1) loadDetections(); if (i === 0) vt.draw();
    if (i === 2 && ctlBox) ctlBox.onShow?.();
    if (user) setLayout(EMBED ? "cvTabApp" : "cvTab", i);
  };
  const tabs = ["Timeline", "Detections", EMBED && ctlBox && "Controls"].filter(Boolean)
    .map((n, i) => h("button", { class: i === 0 ? "on" : "", onclick: () => showRTab(i, true) }, n));
  rbody.append(vtHost, detList, ...(ctlBox ? [ctlBox] : []));

  function buildControlsTab() {
    const box = h("div", { class: "cc", hidden: true });
    const parts = [];
    // hold to talk: the app records natively, so the page just tells it when the button goes down and up
    if (appTalk) {
      const lbl = h("div", { class: "cc-mic-l" }, "Hold to talk");
      parts.push(h("div", { class: "cc-talk" }, talkButton("cc-mic" + (appPtz ? "" : " xl"), lbl), lbl));
    }
    // PTZ: pad, zoom slider that springs back, presets dropdown, speed
    if (appPtz) {
      const pad = h("div", { class: "cc-pad" }, ptzHold(["u", 0, 1]), ptzHold(["d", 0, -1]), ptzHold(["l", -1, 0]), ptzHold(["r", 1, 0]), h("i"));
      const zrow = ptzZoomSlider("cc-zoom");
      let list = [], last = localStorage.getItem(`ptzPreset:${camId}`) || "";
      const ddLabel = h("span", { class: "cc-dd-v" });
      const setLast = (name) => { last = name; localStorage.setItem(`ptzPreset:${camId}`, name); ddLabel.textContent = name || "Choose…"; };
      setLast(last);
      const dd = h("button", { class: "cc-dd" }, iconEl("pin", "ic sm"), h("small", {}, "Preset"), ddLabel, h("span", { class: "spacer" }), iconEl("chev-down", "ic sm"));
      const load = async () => { list = await ptzPresets(); if (last && !list.some((p) => p.name === last)) setLast(""); };
      dd.onclick = async () => {
        if (!list.length) await load();
        menu(dd, [...list.map((p) => ["pin", p.name, () => { setLast(p.name); ptzGoTo(p); }]),
          C.reolink && ["plus", "Save current position", () => ptzSave(list.length, load)],
          C.reolink && ["sliders", "Manage presets & patrols", () => openPresets(camId, dd, load)],
          !list.length && !C.reolink && ["pin", "No presets on this camera", () => {}]]);
      };
      const spd = speedButton("cc-spd", (n) => [h("small", {}, "Speed"), n]);
      parts.push(h("div", { class: "cc-ptz" }, pad, zrow, h("div", { class: "cc-row" }, dd, spd)));
      box.onShow = () => load();
    }
    // Doorbell quick replies (the messages saved on the doorbell), and the automatic reply
    const qr = h("div", { class: "cc-qr" });
    parts.push(qr);
    if (C.reolink) loadQuick();
    async function loadQuick() {
      let st;
      try { st = await api(`api/cameras/${camId}/reolink/capabilities`); } catch { return; }
      const caps = st.capabilities || [];
      const play = caps.find((c) => c.domain === "select" && /quick_reply/.test(c.id) && /play/.test(c.id) && c.available);
      const auto = caps.find((c) => c.domain === "select" && /auto_quick_reply/.test(c.id) && c.available);
      const time = caps.find((c) => c.domain === "number" && /auto_quick_reply_time/.test(c.id) && c.available);
      if (!play && !auto) { fill(qr); return; }
      const set = (id, value, label) => api(`api/cameras/${camId}/reolink/capabilities`, { json: { id, value } }).then(() => label && note(label)).catch((e) => note("The camera said no", String(e.message || e)));
      const out = [];
      if (play) {
        const opts = play.options || [];
        let pick = localStorage.getItem(`quickReply:${camId}`);
        if (!opts.includes(pick)) pick = opts[0] || "";
        const v = h("span", { class: "cc-dd-v" }, pick || "No messages");
        const dd = h("button", { class: "cc-dd" }, iconEl("msg", "ic sm"), v, h("span", { class: "spacer" }), iconEl("chev-down", "ic sm"));
        dd.onclick = () => opts.length && menu(dd, opts.map((o) => ["msg", o, () => { pick = o; v.textContent = o; localStorage.setItem(`quickReply:${camId}`, o); }]));
        const go = h("button", { class: "cc-play", "aria-label": "Play this message on the doorbell", html: icon("play"), onclick: () => pick && set(play.id, pick, `Playing "${pick}"`) });
        out.push(h("div", { class: "cc-h" }, "Quick reply"), h("div", { class: "cc-row" }, dd, go));
      }
      if (auto) {
        const off = (o) => /^off$/i.test(o);
        const sel = h("select", { class: "in cc-sel", onchange: (e) => set(auto.id, e.target.value, off(e.target.value) ? "Auto-reply off" : "Auto-reply set") },
          ...(auto.options || []).map((o) => h("option", { value: o, selected: o === String(auto.state) }, off(o) ? "Off" : o)));
        const tv = parseInt(time?.state) || 10;
        const steps = [...new Set([5, 10, 15, 20, 30, 45, 60, tv])].sort((a, b) => a - b);
        const tsel = time && h("select", { class: "in cc-sel cc-t", onchange: (e) => set(time.id, +e.target.value, `Auto-reply after ${e.target.value} s`) },
          ...steps.map((n) => h("option", { value: n, selected: n === tv }, `${n} s`)));
        out.push(h("div", { class: "cc-h" }, "Auto-reply when nobody answers"), h("div", { class: "cc-row" }, sel, tsel && h("span", { class: "muted" }, "after"), tsel));
      }
      fill(qr, ...out);
    }
    fill(box, ...parts);
    return box;
  }
  const collapseBtn = h("button", { class: "icon-btn sm tl-collapse", title: "Hide the timeline", html: icon("chev-right"), onclick: () => setCollapsed(true) });
  const rhead = h("div", { class: "rhead" },
    h("span", { class: "zoom-ic", title: "Zoomed out (hours)", html: icon("zout") }), zoom, h("span", { class: "zoom-ic", title: "Zoomed in (seconds)", html: icon("zin") }), collapseBtn);
  const rtabs = h("div", { class: "rtabs" }, h("div", { class: "seg" }, tabs));
  if (EMBED) rhead.hidden = true;
  // In the phone app the tabs come first and the zoom slider sits under them, right above the timeline it zooms
  // (and only on the Timeline tab). The browser keeps the slider on top.
  const right = h("div", { class: "cv-right" + (EMBED ? " tabs-first" : "") },
    h("button", { class: "tl-open", title: "Show the timeline", onclick: () => setCollapsed(false) }, iconEl("calendar", "ic sm"), h("span", {}, "Timeline")),
    ...(EMBED ? [rtabs, rhead] : [rhead, rtabs]), rbody);

  // detections tab
  let rowEls = [];
  async function loadDetections() {
    const d = new Date((vt.t) * 1000); d.setHours(0, 0, 0, 0);
    const evs = await api(`api/events?camera=${camId}&after=${d / 1000}&before=${d / 1000 + 86400}&limit=300`).catch(() => []);
    rowEls = evs.map((ev) => { const r = h("div", { class: "det-row", onclick: () => enterPlayback(ev.start - pre) }, h("img", { src: `api/events/${ev.id}/thumb.jpg`, loading: "lazy" }),
      h("div", { style: { minWidth: 0 } }, h("div", { class: "t" }, fmtTime(ev.start, true)), h("div", { class: "d" }, ev.end ? fmtDur(ev.end - ev.start) : "In progress"),
        h("div", { class: "row", style: { gap: "5px", flexWrap: "wrap" } }, labelTag(ev.label), ev.sub_label && h("span", { class: "tag who" }, title(ev.sub_label)), ev.lens === "tele" && h("span", { class: "tag" }, "Zoom lens"), ev.loitering && h("span", { class: "tag bad" }, "Loitering"), ...ev.zones.map((z) => h("span", { class: "tag" }, title(z)))),
        ev.description && h("div", { class: "desc" }, ev.description))); r._ev = ev; return r; });
    fill(detList, ...(rowEls.length ? rowEls : [h("div", { class: "empty" }, `No detections on ${fmtDay(vt.t, true)}`)]));
  }
  function highlight(t) {
    for (const r of rowEls) { const cur = t >= r._ev.start - pre && t <= (r._ev.end || now()) + 2; if (cur !== r.classList.contains("cur")) r.classList.toggle("cur", cur); }
  }
  // ---- panel under the picture
  const canRec = can("recordings", camId);
  // The space under the picture holds only the PTZ controls, opened with the PTZ button (PTZ cameras only).
  const ptzPanel = h("div", { class: "cv-drawer ptz-panel", hidden: true });
  const setPtzPanel = (open) => { ptzPanel.hidden = !open; cvEl.classList.toggle("drawer-hidden", !open); cvEl.classList.toggle("no-drawer", !open); };
  const handle = h("div", { class: "drag-handle", title: "Drag to resize" });
  handle.addEventListener("pointerdown", (e) => {
    handle.setPointerCapture(e.pointerId); const sy = e.clientY, h0 = stage.offsetHeight;
    const mv = (ev) => { const v = `${Math.max(200, Math.min(innerHeight - 200, h0 + ev.clientY - sy))}px`; stage.style.setProperty("--stage-h", v); last = v; };
    let last = null;
    const up = () => { handle.removeEventListener("pointermove", mv); handle.removeEventListener("pointerup", up); if (last) setLayout("stageH", last); };
    handle.addEventListener("pointermove", mv); handle.addEventListener("pointerup", up);
  });

  // Timeline width: drag the grip between the player and the timeline; the arrow hides it.
  const cvEl = h("div", { class: "cv" + (Z ? " dual-lens" : ""), style: { "--tl-w": `${Math.max(280, Math.min(900, +layout("tlW", 380) || 380))}px` } });
  const setCollapsed = (on) => { cvEl.classList.toggle("tl-hidden", on); setLayout("tlHidden", on ? "1" : ""); if (!on) requestAnimationFrame(() => vt.draw()); };
  const vgrip = h("div", { class: "tl-grip", title: "Drag to resize the timeline", role: "separator", "aria-orientation": "vertical" });
  vgrip.addEventListener("pointerdown", (e) => {
    vgrip.setPointerCapture(e.pointerId); const sx = e.clientX, w0 = right.offsetWidth; vgrip.classList.add("on");
    let last = null;
    const mv = (ev) => { const w = Math.max(280, Math.min(Math.min(900, innerWidth - 600), w0 - (ev.clientX - sx))); cvEl.style.setProperty("--tl-w", `${w}px`); last = w; vt.draw(); };
    const up = () => { vgrip.classList.remove("on"); vgrip.removeEventListener("pointermove", mv); vgrip.removeEventListener("pointerup", up); if (last) setLayout("tlW", last); };
    vgrip.addEventListener("pointermove", mv); vgrip.addEventListener("pointerup", up);
  });
  vgrip.addEventListener("dblclick", () => { cvEl.style.setProperty("--tl-w", "380px"); setLayout("tlW", 380); vt.draw(); });
  if (Z && zs.collapsed) requestAnimationFrame(() => setZoomCollapsed(true)); else if (Z) requestAnimationFrame(sizeZoom);
  cvEl.append(h("div", { class: "cv-left" }, h("div", { class: "cv-player" }, stage, zgrip || "", zstage || "", zstrip || "", bar || ""), handle,
      ptzPanel), vgrip, right);
  if (layout("tlHidden", "")) cvEl.classList.add("tl-hidden");
  setPtzPanel(false);
  root.append(cvEl);

  // ---- data + clocks
  let loaded = [0, 0], loading = false;
  async function loadTimeline(force) {
    const span = vt.spp * (vt.el.clientHeight || 800);
    if (!force && vt.t - span > loaded[0] && vt.t + span < loaded[1]) return;
    if (loading) return; loading = true;
    const s = vt.t - span * 4, e = Math.min(vt.t + span * 4, now() + 600);
    try { const d = await api(`api/cameras/${camId}/timeline?start=${s}&end=${e}`); loaded = [s, e]; vt.setData(d.ranges, d.events); } catch {}
    loading = false;
  }
  const tick = setInterval(() => {
    if (mode === "live") vt.setTime(now(), true);
    dateLbl.textContent = fmtDay(vt.t, true);
    loadTimeline(false);
  }, 1000);
  const refresh = setInterval(() => loadTimeline(true), 15000);
  onCleanup(() => { clearInterval(tick); clearInterval(refresh); });
  onCleanup(on((m) => { if (m.event?.camera === camId) { loadTimeline(true); if (!detList.hidden) loadDetections(); } }));
  const onKey = (e) => {
    if (e.target.matches("input,select,textarea")) return;
    if (e.code === "Space") { e.preventDefault(); togglePlay(); }
    else if (e.code === "ArrowLeft") enterPlayback((mode === "live" ? now() : player.time() || now()) - (e.shiftKey ? 60 : 10));
    else if (e.code === "ArrowRight" && mode === "playback") enterPlayback((player.time() || now()) + (e.shiftKey ? 60 : 10));
    else if (e.key === "l") enterLive();
  };
  document.addEventListener("keydown", onKey); onCleanup(() => document.removeEventListener("keydown", onKey));

  function openExport() {
    const base = mode === "playback" ? player.time() || now() : now();
    const loc = (t) => new Date(t * 1000 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 19);
    const from = h("input", { class: "in", type: "datetime-local", step: 1, value: loc(base - 60) });
    const to = h("input", { class: "in", type: "datetime-local", step: 1, value: loc(Math.min(now(), base + 60)) });
    const m = modal(`Export · ${C.name}`, h("div", {}, h("div", { class: "grid2" }, h("div", { class: "field" }, h("label", {}, "From"), from), h("div", { class: "field" }, h("label", {}, "To"), to)),
      h("p", { class: "muted" }, "Cut from the original recording without re-encoding. Up to 4 hours."),
      h("div", { class: "actions" }, h("button", { class: "pill primary", icon: "download", onclick: () => {
        const s = new Date(from.value) / 1000, e = new Date(to.value) / 1000;
        if (!(e > s)) return errToast(new Error("End must be after start"));
        location.href = `api/cameras/${camId}/export.mp4?start=${s}&end=${e}`; m.close(); } }, "Download MP4"))), { width: "560px" });
  }

  setBadge();
  if (!canRec) cvEl.classList.add("tl-hidden", "no-rec");
  const rt = +layout(EMBED ? "cvTabApp" : "cvTab", 0) || 0;
  if (canRec && rt) showRTab(rt, false);
  if (q.t) enterPlayback(Number(q.t)); else enterLive();
  loadTimeline(true);
  if (q.ptz && C.ptz) togglePtz();
}

// ============================================================================ FACES
async function FacesView(root) {
  const page = h("div", { class: "page" }, h("div", { class: "dash-head" }, h("h1", { class: "h1" }, "Faces")));
  root.append(page);
  if (!S.config.faces) { page.append(h("div", { class: "card" }, h("b", {}, "Face recognition is off. "), h("span", { class: "muted" }, "Turn it on in "), h("a", { href: "#/settings/faces", style: { color: "var(--accent)" } }, "Settings → Faces & plates"))); return; }
  const body = h("div", {}); page.append(body);
  const render = async () => {
    const data = await api("api/faces").catch((e) => (errToast(e), null)); if (!data) return;
    const nameIn = h("input", { class: "in", placeholder: "New person's name", style: { maxWidth: "320px" } });
    const file = h("input", { type: "file", accept: "image/*", multiple: true, hidden: true, onchange: async (e) => {
      const name = file.dataset.name || nameIn.value.trim(); if (!name) return errToast(new Error("Enter a name first"));
      for (const f of e.target.files) { const fd = new FormData(); fd.append("file", f); await api(`api/faces/${encodeURIComponent(name)}`, { method: "POST", body: fd }).catch(errToast); }
      render(); } });
    const upload = (n) => { file.dataset.name = n || ""; file.value = ""; file.click(); };
    const photo = (src, label, onRemove) => h("div", { class: "face-ph" }, h("img", { src, alt: "" }),
      h("button", { class: "face-x", title: label, "aria-label": label, html: icon("x", "ic sm"), onclick: (e) => { e.stopPropagation(); onRemove(); } }));
    const personMenu = (n, files) => h("button", { class: "icon-btn sm", title: "More", html: icon("more"), onclick: (e) => menu(e.currentTarget, [
      ["upload", "Add photos", () => upload(n)],
      ["edit", "Rename", async () => {
        const nn = await prompt2(`Rename ${title(n)}`, title(n)); if (!nn) return;
        try { await api(`api/faces/${encodeURIComponent(n)}/rename`, { json: { name: nn } }); note("Renamed"); render(); } catch (e) { errToast(e); } }],
      ["trash", "Delete person", async () => {
        if (!(await confirmBox(`Forget ${title(n)}? All ${files.length} photo${files.length === 1 ? "" : "s"} are deleted, and new detections won't be named ${title(n)}. Past events keep their name.`, "Delete person"))) return;
        try { await api(`api/faces/${encodeURIComponent(n)}`, { method: "DELETE" }); note(`${title(n)} removed`); render(); } catch (e) { errToast(e); } }],
    ]) });
    const people = Object.entries(data.people);
    fill(body, h("div", { class: "row", style: { marginBottom: "22px", flexWrap: "wrap" } }, nameIn, h("button", { class: "pill primary", icon: "upload", onclick: () => upload() }, "Add photos"), file),
      people.length ? null : h("p", { class: "muted" }, "Nobody yet. Enter a name and add a few clear photos of their face, or name someone from the unknown faces below."),
      h("div", { class: "rec-cards", style: { gridTemplateColumns: "repeat(auto-fill, minmax(300px, 1fr))" } }, ...people.map(([n, files]) =>
        h("div", { class: "card" }, h("div", { class: "row", style: { marginBottom: "12px" } }, h("b", { style: { fontSize: "17px" } }, title(n)), h("span", { class: "muted" }, `${files.length} photo${files.length === 1 ? "" : "s"}`), h("div", { class: "spacer" }),
          h("button", { class: "icon-btn sm", title: "Add photos", html: icon("plus"), onclick: () => upload(n) }), personMenu(n, files)),
          h("div", { class: "face-grid" }, ...files.map((f) => photo(`api/faces/image/${n}/${f}`, "Remove this photo", async () => {
            if (files.length === 1 && !(await confirmBox(`This is ${title(n)}'s last photo. Removing it forgets ${title(n)}.`, "Remove"))) return;
            await api(`api/faces/${n}/${f}`, { method: "DELETE" }).catch(errToast); render(); })))))),
      h("div", { class: "row", style: { marginTop: "34px", marginBottom: "12px", flexWrap: "wrap" } }, h("div", { class: "h2", style: { margin: 0 } }, `Unknown faces (${data.unknown_total ?? data.unknown.length})`),
        (data.unknown_total ?? 0) > data.unknown.length ? h("span", { class: "muted", style: { fontSize: "13px" } }, `showing the newest ${data.unknown.length}`) : null, h("div", { class: "spacer" }),
        data.unknown.length ? h("button", { class: "pill sm", icon: "trash", onclick: async () => {
          if (await confirmBox(`Delete all ${data.unknown_total ?? data.unknown.length} unknown faces?`, "Delete all")) { await api("api/faces/_unknown", { method: "DELETE" }).catch(errToast); note("Unknown faces cleared"); render(); } } }, "Delete all") : null),
      data.unknown.length ? null : h("p", { class: "muted" }, "Faces Sentinel sees but doesn't recognise show up here, so you can name them."),
      h("div", { class: "rec-cards", style: { gridTemplateColumns: "repeat(auto-fill, minmax(170px, 1fr))" } }, ...data.unknown.map((f) => {
        const inp = h("input", { class: "in", placeholder: "Who is this?", list: "people", style: { minHeight: "38px" } });
        return h("div", { class: "card", style: { padding: "8px" } }, photo(`api/faces/image/_unknown/${f}`, "Delete this face", async () => { await api(`api/faces/_unknown/${f}`, { method: "DELETE" }).catch(errToast); render(); }),
          h("form", { style: { marginTop: "8px" }, onsubmit: async (e) => { e.preventDefault(); if (!inp.value.trim()) return; await api(`api/faces/unknown/${f}/assign`, { json: { name: inp.value.trim() } }).catch(errToast); render(); } }, inp));
      })), h("datalist", { id: "people" }, ...Object.keys(data.people).map((n) => h("option", { value: n }))));
  };
  render();
}

// ============================================================================ SYSTEM
function SystemView(root) {
  const fmtUp = (sec) => { sec = Math.max(0, sec | 0); const d = Math.floor(sec / 86400), hh = Math.floor(sec % 86400 / 3600), mm = Math.floor(sec % 3600 / 60);
    return d ? `${d}d ${hh}h` : hh ? `${hh}h ${mm}m` : `${mm}m`; };
  const pct = (a, b) => (b ? Math.round(100 * a / b) : 0);
  const CAM_COLORS = ["#5b9bff", "#34d399", "#f5b13d", "#e47be0", "#ff8a5b", "#2dd4bf", "#a78bfa", "#f472b6", "#94a3b8", "#facc15", "#60a5fa", "#4ade80"];
  let ov = { history: [], events_24h: {} }, hist = [];
  const spark = (vals, max, cls = "") => {
    const W = 220, H = 46, n = vals.length;
    if (n < 2) return h("div", { class: "sys-spark empty", title: "History builds up over the next few minutes" });
    const m = Math.max(max ?? 0, ...vals, 1), x = (i) => (i / (n - 1)) * W, y = (v) => H - 3 - (v / m) * (H - 6);
    const line = vals.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
    const el = h("div", { class: `sys-spark ${cls}` });
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><path class="a" d="${line}L${W},${H}L0,${H}Z"/><path class="l" d="${line}"/></svg>`;
    return el;
  };
  const meter = (p, tone = "") => h("div", { class: `sys-meter ${tone}` }, h("i", { style: { width: `${Math.min(100, Math.max(0, p))}%` } }));
  const tone = (p, warn, bad) => (p >= bad ? "bad" : p >= warn ? "warn" : "");

  const sub = h("div", { class: "sys-sub" });
  const health = h("div", { class: "sys-health" });
  const metrics = h("div", { class: "sys-metrics" });
  const services = h("div", { class: "card sys-card" });
  const storage = h("div", { class: "card sys-card" });
  const cams = h("div", { class: "card sys-card sys-cams" });
  root.append(h("div", { class: "page sys-page" },
    h("div", { class: "dash-head sys-head" }, h("div", {}, h("h1", { class: "h1" }, "System"), sub), h("div", { class: "spacer" }),
      can("settings") && h("button", { class: "pill", icon: "logs", onclick: () => go("#/settings/logs") }, "Logs"),
      can("settings") && h("button", { class: "pill", icon: "power", onclick: async () => {
        if (await confirmBox("Restart Sentinel? Recording pauses for a few seconds.", "Restart")) { await api("api/system/restart", { method: "POST" }); note("Restarting…"); setTimeout(() => location.reload(), 6000); } } }, "Restart")),
    health, metrics, h("div", { class: "sys-two" }, services, storage), cams));

  const loadOv = () => api("api/system/overview").then((r) => { ov = r; if (!hist.length) hist = r.history.slice(); }).catch(() => {});
  loadOv(); const ovT = setInterval(loadOv, 60000); onCleanup(() => clearInterval(ovT));

  function render(s) {
    const st = s.storage || {}, sy = s.system || {}, det = s.detector || {};
    if (sy.cpu_pct != null && (!hist.length || now() - hist[hist.length - 1][0] >= 15))
      { hist.push([now(), sy.cpu_pct, pct(sy.mem_used, sy.mem_total), det.inference_ms || 0]); hist = hist.slice(-240); }
    const camList = s.cameras || [];
    const online = camList.filter((c) => c.status === "online").length;
    const recording = camList.filter((c) => c.recorder === "recording").length;
    const freePct = 100 - pct(st.used || 0, st.total || 1);

    // ---- header line
    fill(sub, h("span", {}, `Sentinel ${s.version ? "v" + s.version : ""}`), h("i", {}, "·"), h("span", {}, `up ${fmtUp(s.uptime)}`),
      sy.hostname && [h("i", {}, "·"), h("span", { class: "mono" }, sy.hostname)], sy.host_uptime && [h("i", {}, "·"), h("span", {}, `host up ${fmtUp(sy.host_uptime)}`)]);

    // ---- health
    const issues = [];
    // group per kind so six offline cameras are one line, not six
    const group = (lv, list, one, many, detail, href) => {
      if (!list.length) return;
      if (list.length === 1) issues.push([lv, one(list[0]), detail(list[0]), href(list[0])]);
      else issues.push([lv, many(list.length), list.map((c) => c.name).join(", "), href(list[0])]);
    };
    const off = camList.filter((c) => c.status !== "online");
    group("bad", off, (c) => `${c.name} is offline`, (n) => `${n} cameras are offline`, () => "No video from the camera", (c) => `#/camera/${c.id}`);
    group("warn", camList.filter((c) => c.status === "online" && c.record_error), (c) => `${c.name} isn't recording`, (n) => `${n} cameras aren't recording`, (c) => c.record_error, (c) => `#/camera/${c.id}`);
    group("warn", camList.filter((c) => c.status === "online" && c.detect_error), (c) => `${c.name}: detection problem`, (n) => `Detection problem on ${n} cameras`, (c) => c.detect_error, (c) => `#/camera/${c.id}`);
    if (st.total && st.free < (ov.min_free_gb || 50) * 1.5 * 2 ** 30) issues.push(["warn", "Storage is nearly full", `${fmtBytes(st.free)} free — oldest recordings are being removed`, "#/settings/recording"]);
    if (det.error) issues.push(["bad", "Object detector isn't running", det.error, "#/settings/detection"]);
    if (s.go2rtc && !s.go2rtc.healthy) issues.push(["warn", "Live server isn't running", s.go2rtc.available ? "go2rtc is starting or restarting" : "go2rtc isn't installed", null]);
    if (s.mqtt?.enabled && !s.mqtt.connected) issues.push(["warn", "MQTT broker not connected", "Home Assistant won't see Sentinel's entities", "#/settings/mqtt"]);
    if (s.push?.last_error) issues.push(["warn", "Phone notifications failed", s.push.last_error, "#/settings/notifications"]);
    if (s.ai?.last_error && S.config.ai?.enabled) issues.push(["warn", "AI descriptions failed", s.ai.last_error, "#/settings/ai"]);
    const worst = issues.some((i) => i[0] === "bad") ? "bad" : issues.length ? "warn" : "ok";
    fill(health, h("div", { class: `sys-banner ${worst}` },
      h("div", { class: "sys-bi", html: icon(worst === "ok" ? "check" : "alert") }),
      h("div", { class: "sys-bt" }, h("b", {}, worst === "ok" ? "All systems normal" : `${issues.length} ${issues.length === 1 ? "issue needs" : "issues need"} attention`),
        h("span", {}, `${online} of ${camList.length} cameras online · ${recording} recording · ${s.active_events || 0} active detection${s.active_events === 1 ? "" : "s"}`)),
      ), issues.length ? h("div", { class: "sys-issues" }, ...issues.map(([lv, t, d, href]) =>
        h(href ? "a" : "div", { class: `sys-issue ${lv}`, ...(href ? { href } : {}) }, h("span", { class: `dot ${lv}` }), h("div", {}, h("b", {}, t), h("span", {}, d)), href ? iconEl("chev-right", "ic sm") : null))) : null);

    // ---- metrics
    const H = hist.length ? hist : ov.history;
    const cpu = sy.cpu_pct, mem = pct(sy.mem_used, sy.mem_total);
    const metric = (label, value, unit, sub2, extra, t = "") => h("div", { class: `card sys-metric ${t}` },
      h("div", { class: "sys-ml" }, label), h("div", { class: "sys-mv" }, value, unit && h("small", {}, unit)), h("div", { class: "sys-ms" }, sub2), extra);
    fill(metrics,
      metric("CPU", cpu != null ? cpu.toFixed(0) : "—", "%", `${sy.cpus} cores · load ${(sy.load?.[0] || 0).toFixed(2)}${sy.proc_cpu_pct != null ? ` · Sentinel ${sy.proc_cpu_pct.toFixed(0)}%` : ""}${sy.temp_c ? ` · ${sy.temp_c.toFixed(0)}°C` : ""}`,
        spark(H.map((r) => r[1]), 100, tone(cpu || 0, 75, 90)), tone(cpu || 0, 75, 90)),
      metric("Memory", mem, "%", `${fmtBytes(sy.mem_used || 0)} of ${fmtBytes(sy.mem_total || 0)}${sy.rss ? ` · Sentinel ${fmtBytes(sy.rss)}` : ""}`,
        spark(H.map((r) => r[2]), 100, tone(mem, 80, 92)), tone(mem, 80, 92)),
      metric("Storage", fmtBytes(st.free || 0).replace(/ \w+$/, ""), (fmtBytes(st.free || 0).match(/ (\w+)$/) || [])[1] + " free", `${fmtBytes(st.used || 0)} of ${fmtBytes(st.total || 0)} used`,
        meter(100 - freePct, freePct < 8 ? "bad" : freePct < 15 ? "warn" : ""), freePct < 8 ? "bad" : freePct < 15 ? "warn" : ""),
      metric("Detection", det.error ? "Error" : (det.inference_ms || 0).toFixed(0), det.error ? "" : "ms", det.error ? det.error : `per frame · ${(det.providers || ["CPU"]).map((p) => p.replace("ExecutionProvider", "")).join(", ")}`,
        spark(H.map((r) => r[3]), null, "acc"), det.error ? "bad" : ""));

    // ---- services
    const pk = det.packages;
    const svc = [
      ["cctv", "Live server", "go2rtc · WebRTC, MSE and two-way audio", s.go2rtc?.healthy ? ["ok", "Running"] : s.go2rtc?.available ? ["warn", "Starting"] : ["bad", "Not installed"]],
      ["sparkle", "Object detector", det.error ? det.error : `${det.count || 0} frames analysed since start`, det.error ? ["bad", "Error"] : ["ok", `${(det.inference_ms || 0).toFixed(0)} ms`]],
      ["package", "Package detector", typeof pk === "object" ? `${pk.count} checks since start` : pk === "off" ? "Model not built — run tools/get_models.sh" : title(pk || ""),
        typeof pk === "object" ? ["ok", `${(pk.inference_ms || 0).toFixed(0)} ms`] : pk === "off" ? ["off", "Off"] : ["ok", "Built in"]],
      ["sparkle", "AI descriptions", S.config.ai?.enabled ? (s.ai?.last_error || `${s.ai?.described || 0} described since start`) : "Turned off",
        !S.config.ai?.enabled ? ["off", "Off"] : s.ai?.last_error ? ["warn", "Errors"] : ["ok", "On"]],
      ["phone", "Phone notifications", s.push?.last_error || `${s.push?.sent || 0} sent since start${isMuted(S.mutedUntil) ? " · muted" : ""}`,
        s.push?.last_error ? ["warn", "Errors"] : isMuted(S.mutedUntil) ? ["warn", "Muted"] : ["ok", "Ready"]],
      ["home", "Home Assistant (MQTT)", s.mqtt?.enabled ? "MQTT discovery and controls" : "Turned off",
        !s.mqtt?.enabled ? ["off", "Off"] : s.mqtt.connected ? ["ok", "Connected"] : ["bad", "Disconnected"]],
      ["puzzle", "Reolink plugin", ov.reolink ? (ov.reolink.enabled ? (ov.reolink.backend === "home_assistant" ? "Controls through Home Assistant" : "Talks to the cameras directly") : "Turned off") : "",
        ov.reolink && !ov.reolink.enabled ? ["off", "Off"] : ["ok", "On"]],
      ["face", "Face & plate recognition", [s.faces && "Faces", s.plates && "Plates"].filter(Boolean).join(" and ") || "Turned off", s.faces || s.plates ? ["ok", "On"] : ["off", "Off"]],
    ];
    fill(services, h("div", { class: "sys-ch" }, h("b", {}, "Services"), h("span", {}, `${svc.filter((x) => x[3][0] === "ok").length} of ${svc.length} running`)),
      h("div", { class: "sys-svcs" }, ...svc.map(([ic, n, d, [lv, label]]) => h("div", { class: "sys-svc" },
        h("span", { class: "sys-si", html: icon(ic) }), h("div", { class: "sys-st" }, h("b", {}, n), h("span", { title: d }, d)),
        h("span", { class: `sys-badge ${lv}` }, label)))));

    // ---- storage breakdown
    const per = camList.map((c, i) => ({ c, b: st.cameras?.[c.id]?.bytes || 0, o: st.cameras?.[c.id]?.oldest, col: CAM_COLORS[i % CAM_COLORS.length] }));
    const recTotal = per.reduce((a, x) => a + x.b, 0), other = Math.max(0, (st.used || 0) - recTotal), T = st.total || 1;
    const oldest = per.filter((x) => x.o).reduce((m, x) => Math.min(m, x.o), Infinity);
    fill(storage, h("div", { class: "sys-ch" }, h("b", {}, "Storage"), h("span", {}, `${fmtBytes(st.total || 0)} disk`)),
      h("div", { class: "sys-stack" }, ...per.filter((x) => x.b).map((x) => h("i", { style: { width: `${100 * x.b / T}%`, background: x.col }, title: `${x.c.name}: ${fmtBytes(x.b)}` })),
        other > 0 && h("i", { class: "other", style: { width: `${100 * other / T}%` }, title: `Other files: ${fmtBytes(other)}` })),
      h("div", { class: "sys-kv" },
        h("div", {}, h("span", {}, "Recordings"), h("b", {}, fmtBytes(recTotal))),
        h("div", {}, h("span", {}, "Free"), h("b", {}, fmtBytes(st.free || 0))),
        h("div", {}, h("span", {}, "Keeps"), h("b", {}, ov.retain_days ? `${ov.retain_days} days` : "Until full")),
        h("div", {}, h("span", {}, "Oldest"), h("b", {}, isFinite(oldest) ? fmtDate(oldest) : "—"))),
      h("div", { class: "sys-legend" }, ...per.sort((a, b) => b.b - a.b).map((x) => h("div", {}, h("i", { style: { background: x.col } }), h("span", {}, x.c.name),
        h("b", {}, x.b ? fmtBytes(x.b) : "—"), h("em", {}, recTotal ? `${Math.round(100 * x.b / recTotal)}%` : "")))),
      h("div", { class: "sys-foot" }, (ov.retain_days ? `Recordings older than ${ov.retain_days} days are removed, and the oldest go first if free space drops below ${ov.min_free_gb} GB.` : `Recording continues until free space drops below ${ov.min_free_gb} GB, then the oldest footage is overwritten.`)));

    // ---- cameras
    const maxB = Math.max(1, ...per.map((x) => x.b));
    fill(cams, h("div", { class: "sys-ch" }, h("b", {}, "Cameras"), h("span", {}, `${online}/${camList.length} online`)),
      h("div", { class: "sys-tw" }, h("table", { class: "tbl sys-tbl" },
        h("thead", {}, h("tr", {}, ...["Camera", "Status", "Recording", "Resolution", "FPS", "Detect", "Detections 24h", "Storage", "Since", "Drops"].map((t) => h("th", {}, t)))),
        h("tbody", {}, ...camList.map((c) => { const x = per.find((p) => p.c.id === c.id) || {};
          const on = c.status === "online";
          return h("tr", { onclick: () => go(`#/camera/${c.id}`) },
            h("td", {}, h("div", { class: "sys-cn" }, h("i", { style: { background: x.col } }), h("b", {}, c.name))),
            h("td", {}, h("span", { class: `sys-badge ${on ? "ok" : "bad"}` }, on ? "Online" : title(c.status || "offline"))),
            h("td", {}, c.record_error ? h("span", { class: "sys-badge warn", title: c.record_error }, "Error")
              : c.recorder === "recording" ? h("span", { class: "sys-rec" }, h("span", { class: "dot rec" }), "Recording") : h("span", { class: "muted" }, title(c.recorder || "off"))),
            h("td", { class: "mono" }, c.width ? `${c.width}×${c.height}` : "—"),
            h("td", { class: "mono" }, on ? c.camera_fps : "—"),
            h("td", { class: "mono" }, c.detect ? (on ? `${c.detect_fps} fps` : "—") : h("span", { class: "muted" }, "off")),
            h("td", { class: "mono" }, ov.events_24h?.[c.id] ?? 0),
            h("td", {}, h("div", { class: "sys-bar" }, h("i", { style: { width: `${100 * (x.b || 0) / maxB}%`, background: x.col } })), h("span", { class: "mono sm" }, x.b ? fmtBytes(x.b) : "—")),
            h("td", {}, x.o ? fmtDate(x.o, { year: false }) : "—"),
            h("td", { class: "mono" + (c.reconnects + c.restarts > 20 ? " warn-t" : "") }, c.reconnects + c.restarts));
        })))));
  }
  onCleanup(statusLoop(render, 3000));
}

// ============================================================================ recordings
/** Every recorded day per camera, with what it holds and how much room it takes; delete days, hours or everything
 *  older than a date. */
function RecordingsView(root, parts, q) {
  const tz = new Date().getTimezoneOffset();
  const allCams = () => S.config.cameras || [];
  const canDel = can("delete");
  const COLORS = ["#5b9bff", "#34d399", "#f5b13d", "#e47be0", "#ff8a5b", "#2dd4bf", "#a78bfa", "#f472b6", "#94a3b8", "#facc15", "#60a5fa", "#4ade80"];
  const colorOf = (id) => COLORS[Math.max(0, allCams().findIndex((c) => c.id === id)) % COLORS.length];
  const ymd = (d) => new Date(d * 864e5).toISOString().slice(0, 10).split("-").map(Number);
  const dayStart = (d) => { const [y, m, dd] = ymd(d); return new Date(y, m - 1, dd) / 1000; };
  const dayEnd = (d) => { const [y, m, dd] = ymd(d); return new Date(y, m - 1, dd + 1) / 1000; };
  const hm = (s) => { s = Math.round(s / 60); const hh = Math.floor(s / 60), mm = s % 60; return hh ? `${hh} h ${mm ? mm + " m" : ""}`.trim() : `${mm} m`; };
  let data = null, filter = q.camera || "", sel = new Map();  // key -> {camera, start, end, bytes, label}
  const open = new Set();

  const sub = h("div", { class: "muted rc-sub" });
  const chips = h("div", { class: "rc-chips" });
  const selBar = h("div", { class: "rc-selbar", hidden: true });
  const list = h("div", { class: "rc-list" });
  const cleanBtn = canDel && h("button", { class: "pill", icon: "trash", onclick: () => cleanup() }, "Delete older than…");
  root.append(h("div", { class: "page rc-page" },
    h("div", { class: "dash-head rc-head" }, h("div", {}, h("h1", { class: "h1" }, "Recordings"), sub), h("div", { class: "spacer" }), cleanBtn),
    chips, list, selBar));

  async function load() {
    try { data = await api(`api/recordings/summary?tz=${tz}`); }
    catch (e) { fill(list, h("div", { class: "empty" }, e.message)); return; }
    draw();
  }
  function rows() { return data.days.filter((d) => !filter || d.camera === filter); }
  function draw() {
    const all = data.days, tot = all.reduce((a, d) => a + d.bytes, 0), secs = all.reduce((a, d) => a + d.seconds, 0);
    const oldest = all.length ? Math.min(...all.map((d) => d.first)) : null;
    fill(sub, `${fmtBytes(tot)} of video · ${Math.round(secs / 3600).toLocaleString()} hours`,
      oldest ? ` · since ${fmtDate(oldest)}` : "", data.disk?.free != null ? ` · ${fmtBytes(data.disk.free)} free` : "",
      data.retain_days ? ` · kept ${data.retain_days} days` : "");
    const camIds = [...new Set(all.map((d) => d.camera))];
    fill(chips, h("button", { class: "rc-chip" + (!filter ? " on" : ""), onclick: () => { filter = ""; draw(); } }, "All cameras"),
      ...camIds.map((id) => h("button", { class: "rc-chip" + (filter === id ? " on" : ""), onclick: () => { filter = id; draw(); } },
        h("i", { style: { background: colorOf(id) } }), camName(id))));
    const byDay = new Map();
    for (const d of rows()) { if (!byDay.has(d.day)) byDay.set(d.day, []); byDay.get(d.day).push(d); }
    if (!byDay.size) { fill(list, h("div", { class: "empty" }, "No recordings")); drawSel(); return; }
    fill(list, ...[...byDay].map(([day, items]) => {
      const t0 = dayStart(day), bytes = items.reduce((a, d) => a + d.bytes, 0);
      const allKey = items.every((d) => sel.has(`${d.camera}|${d.day}`));
      return h("section", { class: "rc-day" },
        h("div", { class: "rc-dh" },
          canDel && h("input", { type: "checkbox", class: "rc-cb", checked: allKey, title: "Select the whole day", onchange: (e) => { items.forEach((d) => toggleDay(d, e.target.checked)); draw(); } }),
          h("b", {}, fmtDay(t0 + 43200, true)), h("span", { class: "muted" }, `${items.length} camera${items.length === 1 ? "" : "s"} · ${fmtBytes(bytes)}`)),
        h("div", { class: "rc-rows card" }, ...items.map((d) => dayRow(d, t0))));
    }));
    drawSel();
  }
  function toggleDay(d, on) {
    const k = `${d.camera}|${d.day}`, t0 = dayStart(d.day);
    [...sel.keys()].filter((x) => x.startsWith(`${d.camera}|${d.day}|`)).forEach((x) => sel.delete(x));  // whole day replaces its hours
    if (on) sel.set(k, { camera: d.camera, start: t0, end: dayEnd(d.day), bytes: d.bytes, label: `${camName(d.camera)}, ${fmtDay(t0 + 43200, true)}` });
    else sel.delete(k);
  }
  function dayRow(d, t0) {
    const k = `${d.camera}|${d.day}`, isOpen = open.has(k);
    const hoursBox = h("div", { class: "rc-hours" });
    const row = h("div", { class: "rc-row" + (isOpen ? " open" : "") },
      h("div", { class: "rc-main", onclick: (e) => { if (e.target.closest("input,button")) return; isOpen ? open.delete(k) : open.add(k); draw(); } },
        canDel ? h("input", { type: "checkbox", class: "rc-cb", checked: sel.has(k), onchange: (e) => { toggleDay(d, e.target.checked); draw(); } }) : h("span"),
        h("span", { class: "rc-cam" }, h("i", { style: { background: colorOf(d.camera) } }), camName(d.camera)),
        h("div", { class: "rc-cov", title: `${hm(d.seconds)} of 24 h recorded` }, h("i", { style: { width: `${Math.min(100, d.seconds / 864)}%`, background: colorOf(d.camera) } })),
        h("span", { class: "rc-n" }, hm(d.seconds)),
        h("span", { class: "rc-n rc-gb" }, fmtBytes(d.bytes)),
        h("span", { class: "rc-n muted" }, d.events ? `${d.events} detection${d.events === 1 ? "" : "s"}` : "—"),
        h("button", { class: "icon-btn sm", title: "Watch this day", html: icon("play"), onclick: () => go(`#/camera/${d.camera}?t=${Math.floor(Math.min(d.last - 60, now() - 10))}`) }),
        !canDel ? h("span") : h("button", { class: "icon-btn sm rc-del", title: "Delete this day", html: icon("trash"), onclick: () => remove([{ camera: d.camera, start: t0, end: dayEnd(d.day), bytes: d.bytes, label: `${camName(d.camera)}, ${fmtDay(t0 + 43200, true)}` }]) }),
        iconEl("chev-down", "ic sm rc-chev")),
      isOpen ? hoursBox : null);
    if (isOpen) loadHours(d, t0, hoursBox);
    return row;
  }
  async function loadHours(d, t0, box) {
    fill(box, h("div", { class: "muted", style: { padding: "10px 4px" } }, "Loading…"));
    const r = await api(`api/recordings/hours?camera=${d.camera}&start=${t0}`).catch((e) => ({ error: e.message }));
    if (r.error) { fill(box, h("div", { class: "muted" }, r.error)); return; }
    const by = new Map(r.hours.map((x) => [x.hour, x]));
    fill(box, ...Array.from({ length: 24 }, (_, i) => {
      const x = by.get(i), k = `${d.camera}|${d.day}|${i}`, st = t0 + i * 3600;
      if (!x) return h("div", { class: "rc-h empty" }, h("span", { class: "rc-ht" }, fmtTime(st).replace(/:00(?= |$)/, "")));
      const wholeDay = sel.has(`${d.camera}|${d.day}`);
      return h("div", { class: "rc-h" + (sel.has(k) || wholeDay ? " sel" : ""), title: `${hm(x.seconds)} · ${fmtBytes(x.bytes)}${x.events ? ` · ${x.events} detections` : ""}`,
        onclick: (e) => { if (e.target.closest("button,input")) return; go(`#/camera/${d.camera}?t=${Math.floor(x.first)}`); } },
        h("span", { class: "rc-ht" }, fmtTime(st).replace(/:00(?= |$)/, "")),
        h("div", { class: "rc-hc" }, h("i", { style: { height: `${Math.min(100, x.seconds / 36)}%`, background: colorOf(d.camera) } })),
        h("span", { class: "rc-hb" }, fmtBytes(x.bytes)),
        x.events ? h("span", { class: "rc-he" }, x.events) : null,
        canDel && !wholeDay && h("input", { type: "checkbox", class: "rc-cb sm", checked: sel.has(k), title: "Select this hour",
          onchange: (e) => { if (e.target.checked) sel.set(k, { camera: d.camera, start: st, end: st + 3600, bytes: x.bytes, label: `${camName(d.camera)}, ${fmtDay(st, true)} ${fmtTime(st)}` }); else sel.delete(k); draw(); } }));
    }));
  }
  function drawSel() {
    const items = [...sel.values()];
    selBar.hidden = !items.length;
    if (!items.length) return;
    fill(selBar, h("b", {}, `${items.length} selected`), h("span", { class: "muted" }, fmtBytes(items.reduce((a, x) => a + x.bytes, 0))),
      h("div", { class: "spacer" }), h("button", { class: "pill", onclick: () => { sel.clear(); draw(); } }, "Clear"),
      h("button", { class: "pill danger", icon: "trash", onclick: () => remove(items) }, "Delete"));
  }
  function remove(items) {
    const bytes = items.reduce((a, x) => a + (x.bytes || 0), 0);
    const evs = h("input", { type: "checkbox" });
    const m = modal("Delete recordings", h("div", {},
      h("p", { style: { marginTop: 0 } }, items.length === 1 ? `Delete the recording of ${items[0].label}?` : `Delete ${items.length} recordings?`,
        bytes ? ` That frees about ${fmtBytes(bytes)}.` : ""),
      items.length > 1 && h("ul", { class: "rc-ul" }, ...items.slice(0, 8).map((x) => h("li", {}, x.label)), items.length > 8 && h("li", { class: "muted" }, `and ${items.length - 8} more`)),
      h("label", { class: "row", style: { gap: "10px", margin: "10px 0 4px" } }, evs, "Also delete the detections from these times (favourites are kept)"),
      h("p", { class: "muted", style: { fontSize: "13px" } }, "This can't be undone."),
      h("div", { class: "actions" }, h("button", { class: "pill", onclick: () => m.close() }, "Cancel"),
        h("button", { class: "pill danger", icon: "trash", onclick: async (e) => {
          e.currentTarget.disabled = true;
          try {
            const r = await api("api/recordings/delete", { json: { ranges: items.map(({ camera, start, end }) => ({ camera, start, end })), events: evs.checked } });
            m.close(); sel.clear(); note(`Deleted ${r.segments} clip${r.segments === 1 ? "" : "s"} (${fmtBytes(r.bytes)})`, r.events ? `and ${r.events} detections` : ""); load();
          } catch (ex) { errToast(ex); e.currentTarget.disabled = false; }
        } }, "Delete"))), { width: "520px" });
  }
  function cleanup() {
    const camSel = h("select", { class: "in" }, h("option", { value: "" }, "All cameras"), ...allCams().map((c) => h("option", { value: c.id, selected: c.id === filter }, c.name)));
    const d0 = new Date(); d0.setDate(d0.getDate() - 7);
    const date = h("input", { class: "in", type: "date", value: d0.toLocaleDateString("en-CA") });
    const info = h("p", { class: "muted", style: { margin: "8px 0 0" } });
    const calc = () => {
      const t = new Date(date.value + "T00:00") / 1000;
      const hit = data.days.filter((d) => (!camSel.value || d.camera === camSel.value) && dayStart(d.day) < t);
      info.textContent = hit.length ? `${hit.length} camera-day${hit.length === 1 ? "" : "s"}, about ${fmtBytes(hit.reduce((a, d) => a + d.bytes, 0))}` : "Nothing recorded before then";
    };
    camSel.onchange = calc; date.oninput = calc;
    const m = modal("Delete older recordings", h("div", {},
      h("div", { class: "grid2" }, h("div", { class: "field" }, h("label", {}, "Camera"), camSel), h("div", { class: "field" }, h("label", {}, "Everything before"), date)), info,
      h("div", { class: "actions" }, h("button", { class: "pill", onclick: () => m.close() }, "Cancel"),
        h("button", { class: "pill danger", icon: "trash", onclick: () => {
          const t = new Date(date.value + "T00:00") / 1000;
          const ids = camSel.value ? [camSel.value] : [...new Set(data.days.map((d) => d.camera))];
          const hit = data.days.filter((d) => ids.includes(d.camera) && dayStart(d.day) < t);
          if (!hit.length) return;
          m.close();
          remove(ids.map((id) => ({ camera: id, start: 0, end: t, bytes: hit.filter((d) => d.camera === id).reduce((a, d) => a + d.bytes, 0),
            label: `${camName(id)}, everything before ${fmtDate(t)}` })).filter((x) => x.bytes || hit.some((d) => d.camera === x.camera)));
        } }, "Continue…"))), { width: "520px" });
    calc();
  }
  load();
}
