/* Sentinel camera card for Home Assistant: live view, and Sentinel's timeline laid on its side underneath
   (recorded time as a dotted track, gaps in orange, detections with thumbnails, the blue playhead).
   Data comes from the Sentinel integration's websocket commands; video plays through Home Assistant's proxy. */
const ACCENT = "#e8264a", LIVE = "#1aa3ff", WARN = "#f5b13d";
const CARD_VERSION = "1.1.0";

const ICONS = {
  mute: '<path d="M4 9h4l5-4v14l-5-4H4zM17 9l4 6M21 9l-4 6"/>',
  sound: '<path d="M4 9h4l5-4v14l-5-4H4zM16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/>',
  snap: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
  fs: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 10V9h3M17 14v1h-3"/>',
  more: '<circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/>',
  cal: '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M3 9h18M8 2v4M16 2v4"/>',
  zout: '<circle cx="11" cy="11" r="6"/><path d="M8 11h6M20 20l-4-4"/>',
  zin: '<circle cx="11" cy="11" r="6"/><path d="M8 11h6M11 8v6M20 20l-4-4"/>',
  live: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  person: '<circle cx="12" cy="6" r="3"/><path d="M6 21v-5a6 6 0 0 1 12 0v5"/>',
  car: '<path d="M3 16v-4l2-5h14l2 5v4zM3 16v3h3v-3M18 16v3h3v-3"/><circle cx="7.5" cy="13" r="1"/><circle cx="16.5" cy="13" r="1"/>',
  package: '<path d="M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10"/>',
  animal: '<circle cx="6" cy="10" r="2"/><circle cx="10" cy="5.5" r="2"/><circle cx="14" cy="5.5" r="2"/><circle cx="18" cy="10" r="2"/><path d="M8 17c0-3 2-5 4-5s4 2 4 5-2 3-4 3-4 0-4-3z"/>',
  dot: '<circle cx="12" cy="12" r="4"/>',
  face: '<circle cx="12" cy="12" r="9"/><path d="M9 10h.01M15 10h.01M8.5 15a4 4 0 0 0 7 0"/>',
  offline: '<path d="M3 3l18 18M10.5 6H15a2 2 0 0 1 2 2v3l4-3v8M17 17H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2"/>',
};
const svg = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ICONS.dot}</svg>`;
const kindIcon = (label) => ({ person: "person", car: "car", truck: "car", motorcycle: "car", bicycle: "car", package: "package",
  dog: "animal", cat: "animal", bird: "animal", deer: "animal", bear: "animal", horse: "animal" }[label] || "dot");
const now = () => Date.now() / 1000;
const ZMIN = 0.5, ZMAX = 120;  // seconds per pixel: right end of the slider = seconds, left end = hours

const STYLE = `
:host { --sn-accent: ${ACCENT}; --sn-live: ${LIVE}; --sn-warn: ${WARN}; --sn-mono: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace; }
ha-card { overflow: hidden; }
ha-card:fullscreen { display: flex; flex-direction: column; border-radius: 0; }
ha-card:fullscreen .stage { flex: 1; aspect-ratio: auto; }
.stage { position: relative; aspect-ratio: var(--sn-aspect, 16 / 9); background: #000; overflow: hidden; }
.stage > .live, .stage > video, .stage > img.poster { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; }
.stage > .live > * { width: 100%; height: 100%; --video-max-height: 100%; }
.stage > img.poster { visibility: hidden; } .stage > img.poster.ok { visibility: visible; }
.stage [hidden] { display: none !important; }
.chips { position: absolute; top: 12px; left: 12px; display: flex; flex-direction: column; gap: 6px; align-items: flex-start; z-index: 2; pointer-events: none; }
.chip { background: rgba(0,0,0,.55); backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px); color: #fff; padding: 4px 10px; border-radius: 99px; font: 700 12px/1.3 var(--ha-font-family-body, system-ui); display: inline-flex; gap: 6px; align-items: center; }
.chip i { width: 7px; height: 7px; border-radius: 50%; background: var(--sn-accent); }
.chip.past i { background: var(--sn-live); }
.chip.off i { background: #888; }
.offline { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; color: #fff; font-weight: 600; z-index: 1; background: rgba(0,0,0,.6); }
.offline svg { width: 40px; height: 40px; stroke: #fff; fill: none; stroke-width: 1.6; }
.spin { position: absolute; left: 50%; top: 50%; width: 34px; height: 34px; margin: -17px; border-radius: 50%; border: 3px solid rgba(255,255,255,.25); border-top-color: #fff; animation: sp 0.9s linear infinite; z-index: 2; }
@keyframes sp { to { transform: rotate(360deg); } }
.bar { display: flex; align-items: center; justify-content: flex-end; gap: 4px; padding: 6px 10px; border-top: 1px solid var(--divider-color); }
.ib { width: 38px; height: 38px; border-radius: 10px; display: grid; place-items: center; color: var(--secondary-text-color); background: none; border: 0; cursor: pointer; padding: 0; }
.ib:hover { color: var(--primary-text-color); background: color-mix(in srgb, var(--primary-text-color) 8%, transparent); }
.ib svg, .z svg, .daychip svg { width: 20px; height: 20px; stroke: currentColor; fill: none; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.ib.on { color: var(--sn-accent); background: color-mix(in srgb, var(--sn-accent) 14%, transparent); }
.tl[hidden] { display: none; }
.tlh { display: flex; align-items: center; gap: 8px; padding: 10px 14px 0; }
.daychip { position: relative; background: var(--secondary-background-color, rgba(127,127,127,.12)); color: var(--secondary-text-color); border: 0; border-radius: 12px; padding: 6px 12px; font: 500 13.5px var(--ha-font-family-body, system-ui); display: flex; gap: 6px; align-items: center; cursor: pointer; }
.daychip:hover { color: var(--primary-text-color); }
.daychip svg { width: 15px; height: 15px; }
.daychip input { position: absolute; inset: 0; opacity: 0; pointer-events: none; }
.sp { flex: 1; }
.z { display: flex; align-items: center; gap: 4px; color: var(--secondary-text-color); }
.z button { background: none; border: 0; color: inherit; cursor: pointer; padding: 2px; display: grid; }
.z svg { width: 16px; height: 16px; }
.z input { width: 110px; accent-color: var(--sn-accent); }
.vt { position: relative; height: var(--sn-tl-h, 220px); overflow: hidden; touch-action: pan-y; cursor: ew-resize; user-select: none; -webkit-user-select: none; }
.vt canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
.th { position: absolute; width: var(--sn-th-w, 118px); aspect-ratio: 16/9; border-radius: 10px; overflow: hidden; background: #000; box-shadow: 0 6px 18px rgb(0 0 0 / .35); transform: translateX(-14px); cursor: pointer; z-index: 2; }
.th img { width: 100%; height: 100%; object-fit: cover; display: block; }
.th:hover, .th.sel { outline: 2px solid var(--sn-accent); }
.icn { position: absolute; transform: translate(-50%, -50%); color: var(--secondary-text-color); background: var(--ha-card-background, var(--card-background-color)); padding: 3px 0; display: flex; gap: 4px; pointer-events: none; }
.icn svg { width: 18px; height: 18px; stroke: currentColor; fill: none; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.pill { position: absolute; transform: translateX(-50%); color: #fff; font: 700 13px var(--sn-mono); padding: 5px 8px; border-radius: 9px; z-index: 3; white-space: nowrap; pointer-events: none; }
.livebtn { position: absolute; right: 12px; width: 38px; height: 38px; border-radius: 50%; border: 0; background: var(--sn-accent); display: grid; place-items: center; box-shadow: 0 6px 18px rgb(0 0 0 / .35); z-index: 4; cursor: pointer; padding: 0; }
.livebtn svg { width: 18px; height: 18px; stroke: #fff; fill: none; stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round; }
.livebtn[hidden] { display: none; }
.gap { position: absolute; transform: translate(-50%, -50%); font: 600 12px var(--ha-font-family-body, system-ui); color: var(--primary-text-color); white-space: nowrap; pointer-events: none; }
.msg { position: absolute; left: 0; right: 0; top: 42%; text-align: center; color: var(--secondary-text-color); font-size: 13px; pointer-events: none; }
.err { padding: 16px; color: var(--error-color, #db4437); }
`;

class SentinelCameraCard extends HTMLElement {
  static getConfigElement() { return document.createElement("sentinel-camera-card-editor"); }
  static getStubConfig(hass) {
    const cam = Object.keys(hass.states).find((e) => e.startsWith("camera.") && hass.entities?.[e]?.platform === "sentinel");
    return { entity: cam || "" };
  }

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this.t = now(); this.live = true; this.spp = 30; this.ranges = []; this.events = []; this.loaded = null;
    this.segs = []; this.segIdx = -1; this.muted = true; this.thumbs = new Map(); this._seq = 0;
  }

  setConfig(config) {
    if (!config || !config.entity) throw new Error("Choose a Sentinel camera (entity: camera.…)");
    if (!config.entity.startsWith("camera.")) throw new Error("The entity must be a camera");
    const changed = this.config?.entity !== config.entity;
    this.config = { thumbnails: true, timeline_open: false, ...config };
    if (this.zoomSet !== true && config.zoom) this.spp = Math.min(ZMAX, Math.max(ZMIN, +config.zoom));
    if (changed) { this.info = null; this.loaded = null; this.ranges = []; this.events = []; this.segs = []; }
    this.render();
  }

  set hass(hass) {
    const first = !this._hass; this._hass = hass;
    if (!this.config) return;
    if (first || !this.info) this.loadInfo();
    this.updateLive();
    this.updateChips();
  }
  get hass() { return this._hass; }

  getCardSize() { return this.tlOpen ? 9 : 5; }
  getGridOptions() { return { columns: 12, min_columns: 6, rows: "auto" }; }

  connectedCallback() {
    this.ro = new ResizeObserver(() => this.draw()); if (this.vt) this.ro.observe(this.vt);
    this.tick = setInterval(() => this.onTick(), 1000);
  }
  disconnectedCallback() { this.ro?.disconnect(); clearInterval(this.tick); this.vid?.pause(); }

  /* ---------------------------------------------------------------- building the card */
  render() {
    const root = this.shadowRoot;
    root.innerHTML = `<style>${STYLE}</style>
      <ha-card>
        <div class="stage">
          <img class="poster" alt="">
          <div class="live"></div>
          <video class="pb" playsinline muted preload="auto" hidden></video>
          <div class="spin" hidden></div>
          <div class="offline" hidden>${svg("offline")}<span>Camera offline</span></div>
          <div class="chips"><span class="chip name"></span><span class="chip state"><i></i><b>LIVE</b></span></div>
        </div>
        <div class="bar">
          <button class="ib mute" title="Sound">${svg("mute")}</button>
          <button class="ib snap" title="Snapshot">${svg("snap")}</button>
          <button class="ib fs" title="Fullscreen">${svg("fs")}</button>
          <button class="ib more" title="More">${svg("more")}</button>
          <button class="ib tlbtn" title="Timeline">${svg("cal")}</button>
        </div>
        <div class="tl" hidden>
          <div class="tlh">
            <button class="daychip" title="Pick a day">${svg("cal")}<span></span><input type="date" tabindex="-1"></button>
            <span class="sp"></span>
            <span class="z"><button class="zo" title="Zoom out">${svg("zout")}</button><input type="range" min="0" max="100" step="1"><button class="zi" title="Zoom in">${svg("zin")}</button></span>
          </div>
          <div class="vt"><canvas></canvas><div class="gaps"></div><div class="layer"></div><div class="msg"></div><div class="pill"></div>
            <button class="livebtn" title="Back to live" hidden>${svg("live")}</button></div>
        </div>
      </ha-card>`;
    const $ = (s) => root.querySelector(s);
    Object.assign(this, { card: $("ha-card"), stage: $(".stage"), poster: $(".poster"), liveBox: $(".live"), vid: $("video.pb"),
      spin: $(".spin"), offline: $(".offline"), nameChip: $(".chip.name"), stateChip: $(".chip.state"), tl: $(".tl"), vt: $(".vt"),
      canvas: $(".vt canvas"), layer: $(".layer"), gapsEl: $(".gaps"), msg: $(".msg"), pill: $(".pill"), liveBtn: $(".livebtn"),
      day: $(".daychip span"), dateIn: $(".daychip input"), zoom: $(".z input"), tlBtn: $(".tlbtn"), muteBtn: $(".mute") });
    this.liveEl = null; this.thumbs = new Map();
    this.poster.onerror = () => this.poster.classList.remove("ok");
    this.poster.onload = () => this.poster.classList.add("ok");
    this.zoom.value = this.sliderFromSpp(this.spp);
    this.ro?.disconnect(); this.ro = new ResizeObserver(() => this.draw()); this.ro.observe(this.vt);

    this.tlBtn.onclick = () => this.setTimeline(!this.tlOpen);
    this.muteBtn.onclick = () => { this.muted = !this.muted; this.applyMute(); };
    $(".snap").onclick = () => this.snapshot();
    $(".fs").onclick = () => this.fullscreen();
    $(".more").onclick = () => this.dispatchEvent(new CustomEvent("hass-more-info", { bubbles: true, composed: true, detail: { entityId: this.config.entity } }));
    this.liveBtn.onclick = (e) => { e.stopPropagation(); this.goLive(); };
    $(".zo").onclick = () => this.setZoom(this.spp * 1.6);
    $(".zi").onclick = () => this.setZoom(this.spp / 1.6);
    this.zoom.oninput = () => this.setZoom(this.sppFromSlider(+this.zoom.value), true);
    $(".daychip").onclick = (e) => { e.stopPropagation(); const d = new Date(this.t * 1000);
      this.dateIn.max = this.ymd(new Date()); this.dateIn.value = this.ymd(d);
      try { this.dateIn.showPicker(); } catch { this.dateIn.focus(); this.dateIn.click(); } };
    this.dateIn.onchange = () => { if (!this.dateIn.value) return; const [y, m, d] = this.dateIn.value.split("-").map(Number);
      const end = new Date(y, m - 1, d + 1).getTime() / 1000 - 1; this.playAt(Math.min(now() - 5, end), { before: true }); };

    this.vid.addEventListener("timeupdate", () => { const s = this.segs[this.segIdx]; if (!s || this.live || this.dragging) return;
      this.t = s.start + this.vid.currentTime; this.draw(); this.updateChips(); });
    this.vid.addEventListener("ended", () => this.nextSeg());
    this.vid.addEventListener("waiting", () => (this.spin.hidden = false));
    this.vid.addEventListener("playing", () => (this.spin.hidden = true));
    this.vid.addEventListener("error", () => { this.spin.hidden = true; if (!this.live) this.nextSeg(); });
    this.bindTimeline();
    this.setTimeline(this.tlOpen ?? !!this.config.timeline_open, true);
    this.applyMute();
    if (this._hass) { this.updateLive(); this.updateChips(); }
  }

  bindTimeline() {
    let sx = null, st = 0, moved = false, pid = null;
    this.vt.addEventListener("pointerdown", (e) => {
      if (e.target.closest(".th,.livebtn")) return;
      sx = e.clientX; st = this.t; moved = false; pid = e.pointerId;
    });
    this.vt.addEventListener("pointermove", (e) => {
      if (sx == null || e.pointerId !== pid) return;
      const dx = e.clientX - sx;
      if (!moved && Math.abs(dx) > 4) { moved = true; this.dragging = true; this.vt.setPointerCapture(pid); this.vid.pause(); }
      if (!moved) return;
      this.t = Math.min(now(), st - dx * this.spp); this.live = false; this.draw(); this.updateChips();
    });
    const up = (e) => {
      if (sx == null) return;
      const was = moved; sx = null; this.dragging = false;
      if (was) this.playAt(this.t);
      else { const r = this.vt.getBoundingClientRect(); const t = this.t + (e.clientX - r.left - this.phX()) * this.spp; this.playAt(Math.min(now() - 5, t)); }
    };
    this.vt.addEventListener("pointerup", up);
    this.vt.addEventListener("pointercancel", () => { sx = null; this.dragging = false; });
    let settle;
    this.vt.addEventListener("wheel", (e) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) { this.setZoom(this.spp * (e.deltaY > 0 ? 1.15 : 1 / 1.15)); return; }
      const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      this.live = false; this.vid.pause(); this.t = Math.min(now(), this.t + d * this.spp); this.draw(); this.updateChips();
      clearTimeout(settle); settle = setTimeout(() => this.playAt(this.t), 450);
    }, { passive: false });
  }

  setTimeline(open, initial = false) {
    this.tlOpen = open; this.tl.hidden = !open; this.tlBtn.classList.toggle("on", open);
    if (open) { this.ensureData(true); requestAnimationFrame(() => this.draw()); }
    if (!initial) this.dispatchEvent(new Event("iron-resize", { bubbles: true, composed: true }));
  }

  /* ---------------------------------------------------------------- data */
  async ws(type, extra = {}) { return this._hass.callWS({ type, entity_id: this.config.entity, ...extra }); }

  async loadInfo() {
    if (this._infoLoading) return; this._infoLoading = true;
    try { this.info = await this.ws("sentinel/camera"); this.error = null; }
    catch (e) { this.error = e.message || String(e); }
    this._infoLoading = false; this.updateChips();
    if (this.error) this.msgText(this.error);
  }

  phX() { return Math.round((this.vt?.clientWidth || 0) * 0.7); }

  async ensureData(force = false) {
    if (!this._hass || !this.tlOpen) return;
    const W = this.vt.clientWidth || 600, left = this.t - this.phX() * this.spp, right = this.t + (W - this.phX()) * this.spp;
    const l = this.loaded;
    if (!force && l && left >= l[0] && right <= l[1] && !(this.live && now() - this.loadedAt > 20)) return;
    if (this._loading) return; this._loading = true;
    const span = Math.max(3 * 3600, (right - left) * 1.5), s = left - span / 2, e = Math.min(now() + 120, right + span / 2);
    try {
      const d = await this.ws("sentinel/timeline", { start: s, end: e });
      this.ranges = d.ranges || []; this.events = d.events || []; this.loaded = [s, e]; this.loadedAt = now();
      this.msgText(this.ranges.length || this.events.length ? "" : "No recordings here");
    } catch (err) { this.msgText(err.message || "Couldn't load the timeline"); }
    this._loading = false; this.draw();
  }
  msgText(t) { if (this.msg) this.msg.textContent = t || ""; }

  /* ---------------------------------------------------------------- live */
  updateLive() {
    const st = this._hass?.states[this.config.entity];
    if (!st) return;
    const off = st.state === "unavailable";
    this.offline.hidden = !off || !this.live;
    if (st.attributes.entity_picture && (!this.posterAt || Date.now() - this.posterAt > 10000)) {
      this.poster.src = st.attributes.entity_picture; this.posterAt = Date.now();
    }
    if (!this.live || off) return;
    if (!this.liveEl) {
      if (!customElements.get("ha-camera-stream")) { this.loadStreamElement(); return; }
      this.liveEl = document.createElement("ha-camera-stream");
      this.liveEl.controls = false; this.liveEl.muted = this.muted; this.liveEl.allowExoPlayer = true; this.liveEl.fitMode = "contain";
      this.liveBox.append(this.liveEl);
    }
    this.liveEl.hass = this._hass;
    if (this.liveEl.stateObj !== st) this.liveEl.stateObj = st;
  }

  async loadStreamElement() {
    // ha-camera-stream is part of HA's frontend but loaded lazily; building a camera card pulls it in.
    if (SentinelCameraCard._loadingStream) return; SentinelCameraCard._loadingStream = true;
    try {
      const helpers = await window.loadCardHelpers?.();
      const c = helpers?.createCardElement({ type: "picture-entity", entity: this.config.entity, camera_view: "live" });
      if (c) { c.hass = this._hass; }
      await Promise.race([customElements.whenDefined("ha-camera-stream"), new Promise((r) => setTimeout(r, 8000))]);
    } catch { /* the still picture stays */ }
    SentinelCameraCard._loadingStream = false; this.updateLive();
  }

  goLive() {
    this.live = true; this.t = now(); this.vid.pause(); this.vid.hidden = true; this.spin.hidden = true;
    this.liveBox.hidden = false; this.poster.hidden = false; this.segIdx = -1;
    this.updateLive(); this.updateChips(); this.ensureData(true); this.draw();
  }

  /* ---------------------------------------------------------------- playback */
  async playAt(t, { before = false } = {}) {
    if (t >= now() - 3) return this.goLive();
    this.live = false; this.t = t; this.draw(); this.updateChips(); this.ensureData();
    const want = ++this._seq;
    let segs = this.segs;
    if (!segs.length || t < segs[0].start || t > segs[segs.length - 1].end) {
      this.spin.hidden = false;
      try { segs = await this.ws("sentinel/segments", { start: t - 6 * 3600, end: t + 6 * 3600 }); }
      catch (e) { this.spin.hidden = true; this.msgText(e.message || "Couldn't load the recording"); return; }
      if (want !== this._seq) return;
      this.segs = segs;
    }
    let i = segs.findIndex((s) => s.start <= t && t < s.end), off = 0;
    if (i >= 0) off = t - segs[i].start;
    else if (!before && (i = segs.findIndex((s) => s.start > t)) >= 0) off = 0;
    else if ((i = segs.findLastIndex((s) => s.end <= t)) >= 0) off = Math.max(0, segs[i].end - segs[i].start - 5);
    if (i < 0) { this.spin.hidden = true; this.msgText("Nothing recorded here"); return; }
    this.msgText("");
    this.loadSeg(i, off);
  }

  loadSeg(i, off) {
    const s = this.segs[i]; this.segIdx = i;
    this.liveBox.hidden = true; this.poster.hidden = true; this.offline.hidden = true; this.vid.hidden = false;
    this.t = s.start + off; this.draw(); this.updateChips();
    const start = () => { try { this.vid.currentTime = off; } catch { /* */ } this.vid.play().catch(() => {}); };
    if (this.vid.src !== new URL(s.url, location.href).href) { this.spin.hidden = false; this.vid.src = s.url; this.vid.addEventListener("loadedmetadata", start, { once: true }); }
    else start();
  }

  async nextSeg() {
    if (this.live) return;
    const cur = this.segs[this.segIdx];
    let i = this.segIdx + 1;
    if (i >= this.segs.length) {
      if (cur && now() - cur.end < 120) return this.goLive();
      try { this.segs = await this.ws("sentinel/segments", { start: (cur?.end ?? this.t) - 1, end: (cur?.end ?? this.t) + 6 * 3600 }); i = this.segs.findIndex((s) => s.start >= (cur?.end ?? this.t) - 1); }
      catch { return; }
      if (i < 0 || !this.segs.length) return this.goLive();
    }
    this.loadSeg(i, 0);
  }

  /* ---------------------------------------------------------------- toolbar */
  applyMute() {
    this.muteBtn.innerHTML = svg(this.muted ? "mute" : "sound");
    this.muteBtn.title = this.muted ? "Turn sound on" : "Turn sound off";
    this.vid.muted = this.muted; if (this.liveEl) this.liveEl.muted = this.muted;
    this.liveBox.querySelectorAll("video").forEach((v) => (v.muted = this.muted));
  }

  async snapshot() {
    const name = `${(this.info?.camera || "camera")}-${new Date(this.t * 1000).toISOString().slice(0, 19).replace(/[:T]/g, "-")}`;
    const save = (href, ext) => { const a = document.createElement("a"); a.href = href; a.download = `${name}.${ext}`; document.body.append(a); a.click(); a.remove(); };
    if (!this.live && this.vid.videoWidth) {
      const c = document.createElement("canvas"); c.width = this.vid.videoWidth; c.height = this.vid.videoHeight;
      c.getContext("2d").drawImage(this.vid, 0, 0); return save(c.toDataURL("image/jpeg", 0.92), "jpg");
    }
    try { const r = await this._hass.callWS({ type: "auth/sign_path", path: `/api/camera_proxy/${this.config.entity}` }); save(r.path, "jpg"); }
    catch { /* nothing to save */ }
  }

  fullscreen() {
    if (document.fullscreenElement) return document.exitFullscreen();
    if (this.card.requestFullscreen) return this.card.requestFullscreen().catch(() => {});
    const v = this.live ? this.liveBox.querySelector("video") || this.liveEl?.shadowRoot?.querySelector("video") : this.vid;
    v?.webkitEnterFullscreen?.();  // iPhone: only a video can go fullscreen
  }

  /* ---------------------------------------------------------------- display */
  updateChips() {
    if (!this.nameChip || !this._hass) return;
    const st = this._hass.states[this.config.entity];
    this.nameChip.textContent = this.config.name || this.info?.name || st?.attributes.friendly_name || this.config.entity;
    const off = st?.state === "unavailable";
    this.stateChip.classList.toggle("past", !this.live); this.stateChip.classList.toggle("off", this.live && off);
    this.stateChip.querySelector("b").textContent = this.live ? (off ? "OFFLINE" : "LIVE") : this.fmtClock(this.t);
    this.offline.hidden = !(this.live && off);
  }

  onTick() {
    if (!this.tlOpen) return;
    if (this.live && !this.dragging) { this.t = now(); this.draw(); }
    this.ensureData();
  }

  setZoom(spp, fromSlider = false) {
    this.spp = Math.min(ZMAX, Math.max(ZMIN, spp)); this.zoomSet = true;
    if (!fromSlider) this.zoom.value = this.sliderFromSpp(this.spp);
    this.draw(); this.ensureData();
  }
  sppFromSlider(v) { return ZMAX * Math.pow(ZMIN / ZMAX, v / 100); }
  sliderFromSpp(s) { return Math.round(100 * Math.log(s / ZMAX) / Math.log(ZMIN / ZMAX)); }

  hour12() {
    const f = this._hass?.locale?.time_format;
    if (f === "12") return true; if (f === "24") return false;
    return undefined;
  }
  lang() { return this._hass?.locale?.language || this._hass?.language || undefined; }
  fmtTick(t, secs) { return new Date(t * 1000).toLocaleTimeString(this.lang(), { hour: "numeric", minute: "2-digit", second: secs ? "2-digit" : undefined, hour12: this.hour12() }); }
  fmtClock(t) { return new Date(t * 1000).toLocaleTimeString(this.lang(), { hour: "numeric", minute: "2-digit", second: "2-digit", hour12: this.hour12() }); }
  fmtDay(t) { const d = new Date(t * 1000); return d.toLocaleDateString(this.lang(), { weekday: "long", month: "short", day: "numeric", year: d.getFullYear() !== new Date().getFullYear() ? "numeric" : undefined }); }
  ymd(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }
  fmtDur(s) { s = Math.round(s); if (s < 90) return `${s}s`; if (s < 5400) return `${Math.round(s / 60)}m`; const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60); return m ? `${h}h ${m}m` : `${h}h`; }

  draw() { if (!this._raf && this.tlOpen) this._raf = requestAnimationFrame(() => { this._raf = null; this._draw(); }); }

  _draw() {
    const el = this.vt, W = el.clientWidth, H = el.clientHeight; if (!W || !H) return;
    const dpr = window.devicePixelRatio || 1, c = this.canvas.getContext("2d");
    if (this.canvas.width !== W * dpr || this.canvas.height !== H * dpr) { this.canvas.width = W * dpr; this.canvas.height = H * dpr; }
    c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, W, H);
    const cs = getComputedStyle(this), muted = cs.getPropertyValue("--secondary-text-color").trim() || "#8a8a93",
      line = cs.getPropertyValue("--divider-color").trim() || "rgba(127,127,127,.25)", mono = cs.getPropertyValue("--sn-mono").trim();
    const narrow = W < 460, thumbW = narrow ? 96 : 118, thumbH = thumbW * 9 / 16;
    el.style.setProperty("--sn-th-w", `${thumbW}px`);
    const phX = this.phX(), spp = this.spp, x = (t) => phX + (t - this.t) / spp, left = this.t - phX * spp, right = this.t + (W - phX) * spp;
    const thY = 14, trackY = thY + thumbH + 66, tickBase = H - 8, labelY = H - 46;
    const NOW = now();
    // the future, shaded
    const nx = x(NOW); if (nx < W) { c.fillStyle = "rgba(127,127,127,.07)"; c.fillRect(Math.max(0, nx), 0, W, H); }
    // ticks
    const steps = [5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200];
    const step = steps.find((s) => s / spp >= (narrow ? 96 : 110)) || 86400, minor = step / 5;
    const tz = -new Date(this.t * 1000).getTimezoneOffset() * 60;  // ticks on local whole hours
    c.font = `500 ${narrow ? 12 : 13}px ${mono}`; c.textAlign = "center"; c.textBaseline = "top";
    for (let t = Math.ceil((left + tz) / minor) * minor - tz; t <= right; t += minor) {
      const xx = Math.round(x(t)) + 0.5, major = Math.abs((t + tz) / step - Math.round((t + tz) / step)) < 1e-6;
      c.strokeStyle = major ? muted : line; c.lineWidth = major ? 1.5 : 1;
      c.beginPath(); c.moveTo(xx, tickBase); c.lineTo(xx, major ? tickBase - 20 : tickBase - 10); c.stroke();
      if (major) { c.fillStyle = muted; c.fillText(this.fmtTick(t, step < 60), xx, labelY); }
    }
    // recorded time: dotted track
    c.fillStyle = muted;
    for (const [s, e] of this.ranges) {
      if (e < left || s > right) continue;
      for (let xx = Math.max(0, x(s)); xx < Math.min(W, x(Math.min(e, NOW))); xx += 9) { c.globalAlpha = 0.35; c.beginPath(); c.roundRect(xx, trackY - 2, 4, 4, 2); c.fill(); }
    }
    c.globalAlpha = 1;
    // gaps in the recording
    const gapEls = [];
    for (let i = 1; i < this.ranges.length; i++) {
      const gs = this.ranges[i - 1][1], ge = this.ranges[i][0];
      if (ge - gs <= 8 || ge < left || gs > right) continue;
      const x1 = Math.max(0, x(gs)), x2 = Math.min(W, x(ge));
      c.fillStyle = WARN + "22"; c.fillRect(x1, 0, Math.max(2, x2 - x1), labelY - 6);
      c.fillStyle = WARN; c.fillRect(x1, 0, Math.max(2, x2 - x1), 3);
      for (let xx = x1; xx < x2; xx += 9) { c.beginPath(); c.roundRect(xx, trackY - 3, 6, 6, 3); c.fill(); }
      if (x2 - x1 > 120) { const d = document.createElement("div"); d.className = "gap"; d.style.left = `${(x1 + x2) / 2}px`; d.style.top = `${trackY - 34}px`; d.textContent = `Disrupted for ${this.fmtDur(ge - gs)}`; gapEls.push(d); }
    }
    this.gapsEl.replaceChildren(...gapEls);
    // detections: a pill on the track, and a thumbnail above it when there's room
    const seen = new Set(); let lastX = -1e9;
    const evs = this.events.filter((e) => (e.end || NOW) > left && e.start < right).sort((a, b) => a.start - b.start);
    const playing = !this.live ? this.events.find((e) => e.start - 2 <= this.t && this.t <= (e.end || NOW) + 2) : null;
    for (const ev of evs) {
      const x1 = x(ev.start), x2 = x(ev.end || NOW);
      c.fillStyle = ACCENT; c.beginPath(); c.roundRect(x1, trackY - 4, Math.max(8, x2 - x1), 8, 4); c.fill();
      c.beginPath(); c.arc(x1, trackY, 5.5, 0, 7); c.fill();
      if (!this.config.thumbnails || x1 - lastX < thumbW + 12) continue;
      lastX = x1; seen.add(ev.id);
      c.strokeStyle = line; c.lineWidth = 1.5; c.beginPath(); c.moveTo(x1, thY + thumbH + 4); c.lineTo(x1, trackY - 10); c.stroke();
      let th = this.thumbs.get(ev.id);
      if (!th) {
        const img = document.createElement("img"); img.loading = "lazy"; img.alt = ev.label; img.src = ev.thumb;
        const ic = document.createElement("div"); ic.className = "icn"; ic.innerHTML = svg(kindIcon(ev.label)) + (ev.sub_label ? svg("face") : "");
        const box = document.createElement("div"); box.className = "th"; box.title = `${ev.sub_label || ev.label} · ${this.fmtClock(ev.start)}`; box.append(img);
        box.onclick = (e) => { e.stopPropagation(); this.playAt(ev.start - 3); };
        th = { box, ic }; this.thumbs.set(ev.id, th);
      }
      th.box.style.left = `${x1}px`; th.box.style.top = `${thY}px`; th.box.classList.toggle("sel", playing?.id === ev.id);
      th.ic.style.left = `${x1}px`; th.ic.style.top = `${(thY + thumbH + trackY - 6) / 2}px`;
      if (th.box.parentNode !== this.layer) this.layer.append(th.box, th.ic);
    }
    for (const [id, th] of this.thumbs) if (!seen.has(id)) { th.box.remove(); th.ic.remove(); if (this.thumbs.size > 300) this.thumbs.delete(id); }
    // playhead
    c.strokeStyle = LIVE; c.lineWidth = 2.5; c.beginPath(); c.moveTo(phX, 0); c.lineTo(phX, H); c.stroke();
    this.pill.style.left = `${phX}px`; this.pill.style.top = `${labelY - 6}px`;
    this.pill.style.background = this.live ? ACCENT : LIVE; this.pill.textContent = this.live ? "LIVE" : this.fmtClock(this.t);
    this.liveBtn.hidden = this.live; this.liveBtn.style.top = `${trackY - 19}px`;
    this.day.textContent = this.fmtDay(this.t);
  }
}

/* ---------------------------------------------------------------- visual editor */
class SentinelCameraCardEditor extends HTMLElement {
  setConfig(config) { this.config = config; this.renderForm(); }
  set hass(hass) { this._hass = hass; this.renderForm(); }
  renderForm() {
    if (!this._hass || !this.config) return;
    if (!this.form) {
      this.form = document.createElement("ha-form");
      this.form.computeLabel = (s) => ({ entity: "Camera", name: "Name (optional)", timeline_open: "Open the timeline when the card loads", thumbnails: "Show detection thumbnails" }[s.name] || s.name);
      this.form.addEventListener("value-changed", (e) => this.dispatchEvent(new CustomEvent("config-changed", { detail: { config: e.detail.value }, bubbles: true, composed: true })));
      this.append(this.form);
    }
    this.form.hass = this._hass;
    this.form.schema = [
      { name: "entity", required: true, selector: { entity: { domain: "camera", integration: "sentinel" } } },
      { name: "name", selector: { text: {} } },
      { name: "timeline_open", selector: { boolean: {} } },
      { name: "thumbnails", selector: { boolean: {} } },
    ];
    this.form.data = { thumbnails: true, timeline_open: false, ...this.config };
  }
}

if (!customElements.get("sentinel-camera-card")) customElements.define("sentinel-camera-card", SentinelCameraCard);
if (!customElements.get("sentinel-camera-card-editor")) customElements.define("sentinel-camera-card-editor", SentinelCameraCardEditor);
window.customCards = window.customCards || [];
if (!window.customCards.some((c) => c.type === "sentinel-camera-card"))
  window.customCards.push({ type: "sentinel-camera-card", name: "Sentinel camera", description: "Live view with Sentinel's timeline of recordings and detections underneath.", preview: true, documentationURL: "https://github.com/tseldon999/sentinel-nvr" });
console.info(`%c SENTINEL-CAMERA-CARD %c ${CARD_VERSION} `, `color:#fff;background:${ACCENT};font-weight:700`, "color:#fff;background:#333");
