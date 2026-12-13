/* Live (go2rtc MSE/WebRTC + talk), recorded playback, overlays, event modal, zone editor. */
"use strict";

// ============================================================================ snapshot poller (fallback / thumbnails)
function poller(img, urlFn, fps, onState) {
  let alive = true, timer, fails = 0;
  const tick = () => {
    if (!alive) return;
    if (document.hidden) { timer = setTimeout(tick, 1000); return; }
    const next = new Image(), url = urlFn();
    next.onload = () => { if (!alive) return; img.src = next.src; fails = 0; onState?.(true); timer = setTimeout(tick, 1000 / fps()); };
    next.onerror = () => { if (!alive) return; if (++fails > 1) onState?.(false); timer = setTimeout(tick, 3000); };
    next.src = url + (url.includes("?") ? "&" : "?") + "t=" + Date.now();
  };
  tick();
  return () => { alive = false; clearTimeout(timer); };
}

// ============================================================================ live player
const wsURL = (src) => `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${location.pathname.replace(/[^/]*$/, "")}api/live/ws?src=${encodeURIComponent(src)}`;
const MSE_CODECS = ["avc1.640029", "avc1.64002A", "avc1.640033", "hvc1.1.6.L153.B0", "mp4a.40.2", "mp4a.40.5", "flac", "opus"];

/** Live view via go2rtc: MSE over WebSocket (works everywhere incl. iOS 17.1+), WebRTC when talking.
 *  Falls back to polling snapshots if go2rtc isn't available. */
class LivePlayer {
  constructor(stage, camId, { sub = false, onState, muted = true } = {}) {
    this.stage = stage; this.cam = camId; this.sub = sub; this.onState = onState || (() => {});
    this.video = h("video", { autoplay: true, playsinline: true, muted: true });
    this.video.muted = muted;
    this.img = h("img", { hidden: true, alt: "" });
    stage.append(this.video, this.img);
    this.alive = true;
    this.start();
  }
  get src() { return this.sub ? `${this.cam}_sub` : this.cam; }
  start() {
    if (!S.config.go2rtc) return this.fallback();
    this.mse();
  }
  fallback() {
    this.video.hidden = true; this.img.hidden = false;
    this.stopPoll?.();
    this.stopPoll = poller(this.img, () => `api/cameras/${this.cam}/latest.jpg`, () => 6, (ok) => this.onState(ok ? "playing" : "offline"));
  }
  mse() {
    const MS = window.ManagedMediaSource || window.MediaSource;
    if (!MS) return this.fallback();
    const codecs = MSE_CODECS.filter((c) => MS.isTypeSupported(`video/mp4; codecs="${c}"`)).join(",");
    const ws = this.ws = new WebSocket(wsURL(this.src));
    ws.binaryType = "arraybuffer";
    let sb, queue = [], ms;
    const pump = () => {
      if (!sb || sb.updating || !queue.length) return;
      try { sb.appendBuffer(queue.shift()); } catch (e) { queue = []; }
    };
    ws.onopen = () => ws.send(JSON.stringify({ type: "mse", value: codecs }));
    // Watchdog: a stream that stops sending (camera or NVR hiccup) reconnects instead of freezing.
    let lastData = Date.now();
    clearInterval(this.stallTimer);
    this.stallTimer = setInterval(() => {
      if (!this.alive || this.talking || ws !== this.ws) return clearInterval(this.stallTimer);
      if (document.visibilityState === "visible" && Date.now() - lastData > 6000) {
        clearInterval(this.stallTimer); try { ws.close(); } catch {}  // onclose reconnects
      }
    }, 2000);
    ws.onmessage = (m) => {
      lastData = Date.now();
      if (typeof m.data === "string") {
        const msg = JSON.parse(m.data);
        if (msg.type === "mse") {
          ms = new MS();
          if (window.ManagedMediaSource) this.video.disableRemotePlayback = true;
          this.video.src = URL.createObjectURL(ms);
          ms.addEventListener("sourceopen", () => {
            sb = ms.addSourceBuffer(msg.value);
            sb.mode = "segments";
            sb.addEventListener("updateend", () => {
              let b;
              try { b = sb.buffered; } catch { return; }  // player closed while a segment was finishing
              if (b.length) {
                const end = b.end(b.length - 1);
                if (end - this.video.currentTime > 1.5) this.video.currentTime = end - 0.3;  // stay near live edge
                if (!sb.updating && this.video.currentTime - b.start(0) > 30) { try { sb.remove(b.start(0), this.video.currentTime - 15); return; } catch {} }
              }
              pump();
            });
            pump();
          }, { once: true });
          this.video.play().catch(() => {});
        } else if (msg.type === "error") { this.fallback(); }
      } else { queue.push(m.data); if (queue.length > 60) queue.splice(0, queue.length - 60); pump(); }
    };
    ws.onclose = () => { if (this.alive && !this.talking) setTimeout(() => this.alive && !this.stopPoll && this.mse(), 2500); };
    this.video.onplaying = () => this.onState("playing");
    this.video.onwaiting = () => this.onState("waiting");
    ws.onerror = () => { if (!this.video.currentTime) this.fallback(); };
  }
  setMuted(m) { this.video.muted = m; if (this.rtcVideo) this.rtcVideo.muted = m; }
  /** Talk over Reolink's own protocol: microphone → 16-bit PCM at the camera's rate → server → camera.
   *  The live picture keeps playing as it is (no WebRTC switch). */
  async talkReolink() {
    const mic = this.mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    const base = location.pathname.replace(/[^/]*$/, "");
    const ws = this.talkWs = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${base}api/cameras/${encodeURIComponent(this.cam)}/talk/ws`);
    ws.binaryType = "arraybuffer";
    const rate = await new Promise((res, rej) => {
      ws.onmessage = (m) => { const msg = JSON.parse(m.data); if (msg.type === "ready") res(msg.rate); else if (msg.type === "error") rej(new Error(msg.value)); };
      ws.onclose = () => rej(new Error("The camera didn't accept talk"));
    });
    ws.onmessage = (m) => { try { const msg = JSON.parse(m.data); if (msg.type === "error") { note("Talk stopped", msg.value); this.stopTalk(); } } catch {} };
    ws.onclose = () => this.talking && this.stopTalk();
    const ctx = this.audioCtx = new AudioContext();
    const src = ctx.createMediaStreamSource(mic);
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    const ratio = ctx.sampleRate / rate;
    let carry = 0;
    proc.onaudioprocess = (e) => {
      if (ws.readyState !== 1) return;
      const inp = e.inputBuffer.getChannelData(0);
      const n = Math.floor((inp.length - carry) / ratio);
      const out = new Int16Array(n);
      for (let i = 0; i < n; i++) {  // simple averaging downsampler
        const a = Math.floor(carry + i * ratio), b = Math.min(inp.length, Math.floor(carry + (i + 1) * ratio));
        let sum = 0; for (let j = a; j < b; j++) sum += inp[j];
        // doorbell speakers are small: lift speech well up, with a soft limiter instead of hard clipping
        const v = Math.tanh((sum / Math.max(1, b - a)) * 3);
        out[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
      }
      carry = carry + n * ratio - inp.length;
      if (ws.bufferedAmount < 64000) ws.send(out.buffer);
    };
    src.connect(proc); proc.connect(ctx.destination);
    this.audioNodes = [src, proc];
    this.talking = true;
  }
  async talk(on) {
    if (!on) return this.stopTalk();
    if (!window.isSecureContext) throw new Error("Talking needs HTTPS (browsers only allow the microphone on secure pages).");
    if (S.config.cameras?.find((c) => c.id === this.cam)?.talk_mode === "reolink") return this.talkReolink();
    if (!S.config.go2rtc) throw new Error("Live server (go2rtc) isn't running.");
    const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    const pc = this.pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
    pc.addTransceiver("video", { direction: "recvonly" });
    pc.addTransceiver(mic.getAudioTracks()[0], { direction: "sendrecv" });
    this.mic = mic;
    const v = this.rtcVideo = h("video", { autoplay: true, playsinline: true });
    v.muted = this.video.muted;
    this.stage.append(v);
    pc.ontrack = (e) => { if (!v.srcObject) v.srcObject = new MediaStream(); v.srcObject.addTrack(e.track); };
    const ws = this.talkWs = new WebSocket(wsURL(this.cam));
    pc.onicecandidate = (e) => ws.readyState === 1 && ws.send(JSON.stringify({ type: "webrtc/candidate", value: e.candidate ? e.candidate.candidate : "" }));
    ws.onmessage = async (m) => {
      const msg = JSON.parse(m.data);
      if (msg.type === "webrtc/answer") await pc.setRemoteDescription({ type: "answer", sdp: msg.value });
      else if (msg.type === "webrtc/candidate" && msg.value) await pc.addIceCandidate({ candidate: msg.value, sdpMid: "0" }).catch(() => {});
      else if (msg.type === "error") { note("Talk failed", msg.value); this.stopTalk(); }
    };
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("Couldn't reach the live server")); });
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    ws.send(JSON.stringify({ type: "webrtc/offer", value: pc.localDescription.sdp }));
    this.talking = true;
    pc.onconnectionstatechange = () => { if (pc.connectionState === "connected") { this.video.hidden = true; } if (pc.connectionState === "failed") { note("Talk connection failed", "Is UDP/TCP 8555 reachable from this device?"); this.stopTalk(); } };
  }
  stopTalk() {
    this.talking = false;
    this.mic?.getTracks().forEach((t) => t.stop());
    if (this.talkWs?.readyState === 1 && this.audioCtx) { try { this.talkWs.send("stop"); } catch {} }
    this.audioNodes?.forEach((n) => n.disconnect()); this.audioCtx?.close().catch(() => {});
    this.pc?.close(); this.talkWs?.close(); this.rtcVideo?.remove();
    this.pc = this.mic = this.talkWs = this.rtcVideo = this.audioCtx = this.audioNodes = null;
    if (this.video.hidden && this.img.hidden) this.video.hidden = false;
  }
  frame() {  // current frame as a dataURL-capable canvas source
    const v = this.rtcVideo || (!this.video.hidden ? this.video : null);
    return v && v.videoWidth ? v : (!this.img.hidden ? this.img : null);
  }
  destroy() {
    this.alive = false; clearInterval(this.stallTimer); this.stopTalk(); this.stopPoll?.(); this.ws?.close();
    this.video.removeAttribute("src"); this.video.load(); this.video.remove(); this.img.remove();
  }
}

// ============================================================================ recorded playback
/** Plays per-segment MP4 recordings as one seamless timeline using two double-buffered <video> elements. */
class SegmentPlayer {
  constructor(stage, camId, { onTime, onState, bounds } = {}) {
    this.cam = camId; this.onTime = onTime || (() => {}); this.onState = onState || (() => {});
    this.bounds = bounds; this.segs = []; this.loaded = [0, 0]; this.rate = 1; this.playing = false; this.muted = true;
    this.vids = [0, 1].map(() => h("video", { playsinline: true, preload: "auto" }));
    this.vids.forEach((v) => { v.muted = true; v.hidden = true; stage.append(v); });
    this.spinner = h("div", { class: "spin", hidden: true });
    stage.append(this.spinner);
    this.active = 0; this.idx = -1; this.alive = true;
    this.vids.forEach((v, i) => {
      v.addEventListener("ended", () => i === this.active && this.advance());
      v.addEventListener("waiting", () => i === this.active && (this.spinner.hidden = false));
      v.addEventListener("playing", () => i === this.active && (this.spinner.hidden = true));
      v.addEventListener("seeked", () => i === this.active && (this.spinner.hidden = true));
      v.addEventListener("error", () => i === this.active && this.playing && setTimeout(() => this.advance(), 300));
    });
    const loop = () => {
      if (!this.alive) return;
      const t = this.time();
      if (t && this.visible) { this.onTime(t); if (this.bounds && t >= this.bounds.end && this.playing) { this.pause(); this.onState("end"); } }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }
  get video() { return this.vids[this.active]; }
  time() { const s = this.segs[this.idx]; return s && this.video.src ? s.start + this.video.currentTime : null; }
  async fetchSegs(t) {
    const start = this.bounds ? this.bounds.start - 30 : t - 3 * 3600, end = this.bounds ? this.bounds.end + 30 : Math.min(now() + 60, t + 3 * 3600);
    this.segs = await api(`api/cameras/${this.cam}/recordings?start=${start}&end=${end}`);
    this.loaded = [start, end];
  }
  async seek(t, play = true) {
    this.playing = play; this.visible = true;
    if (!this.segs.length || t < this.loaded[0] + 60 || t > this.loaded[1] - 60 || t > (this.segs.at(-1)?.end || 0) - 20) await this.fetchSegs(t);
    const i = this.segs.findIndex((s) => s.end > t);
    if (i < 0) { this.onState("nodata", t); this.vids.forEach((v) => { v.pause(); v.hidden = true; }); return false; }
    const seg = this.segs[i];
    if (t < seg.start - 2) { this.onState("gap", t, seg.start); this.vids.forEach((v) => { v.pause(); v.hidden = true; }); this.idx = -1; return false; }
    this.onState("ok", t);
    await this.load(i, Math.max(0, t - seg.start));
    return true;
  }
  async load(i, offset) {
    this.idx = i;
    const seg = this.segs[i], v = this.video, url = `api/recordings/${seg.id}.mp4`;
    this.vids.forEach((x, k) => (x.hidden = k !== this.active));
    this.spinner.hidden = false;
    if (!v.src.endsWith(url)) { v.src = url; await new Promise((res) => { v.onloadedmetadata = res; v.onerror = res; }); }
    v.currentTime = Math.min(offset, Math.max(0, (v.duration || 1) - 0.05));
    v.playbackRate = this.rate; v.muted = this.muted;
    if (this.playing) v.play().catch(() => {}); else this.spinner.hidden = true;
    this.preloadNext();
  }
  preloadNext() {
    const next = this.segs[this.idx + 1], other = this.vids[1 - this.active];
    if (next) { const url = `api/recordings/${next.id}.mp4`; if (!other.src.endsWith(url)) { other.src = url; other.load(); } }
  }
  async advance() {
    if (!this.alive) return;
    let next = this.segs[this.idx + 1];
    if (!next) {
      const t = this.time();
      await this.fetchSegs(t);
      this.idx = this.segs.findIndex((s) => s.end > t - 0.5);
      next = this.segs[this.idx + 1];
      if (!next) { this.onState("waiting"); setTimeout(() => this.playing && this.advance(), 2500); return; }
    }
    const cur = this.segs[this.idx];
    if (cur && next.start - cur.end > 3) { this.onState("skipped", cur.end, next.start); }
    const other = this.vids[1 - this.active], url = `api/recordings/${next.id}.mp4`;
    if (other.src.endsWith(url) && other.readyState >= 2) {
      this.video.pause();
      this.active = 1 - this.active; this.idx += 1;
      this.vids.forEach((x, k) => (x.hidden = k !== this.active));
      other.currentTime = 0; other.playbackRate = this.rate; other.muted = this.muted;
      if (this.playing) other.play().catch(() => {});
      this.preloadNext();
    } else { this.active = 1 - this.active; await this.load(this.idx + 1, 0); }
  }
  play() { this.playing = true; this.video.play().catch(() => {}); }
  pause() { this.playing = false; this.vids.forEach((v) => v.pause()); }
  setRate(r) { this.rate = r; this.vids.forEach((v) => (v.playbackRate = r)); }
  setMuted(m) { this.muted = m; this.vids.forEach((v) => (v.muted = m)); }
  hide() { this.visible = false; this.pause(); this.vids.forEach((v) => (v.hidden = true)); this.spinner.hidden = true; }
  frame() { const v = this.video; return v.videoWidth ? v : null; }
  destroy() { this.alive = false; this.vids.forEach((v) => { v.pause(); v.removeAttribute("src"); v.load(); v.remove(); }); this.spinner.remove(); }
}

// ============================================================================ detection boxes overlay (works on top of any player)
class BoxOverlay {
  constructor(stage, camId) {
    this.stage = stage; this.cam = camId; this.canvas = h("canvas", { style: { position: "absolute", inset: 0, width: "100%", height: "100%", zIndex: 4, pointerEvents: "none" } });
    stage.append(this.canvas); this.objects = []; this.on = false;
    this.iv = setInterval(() => this.on && this.refresh(), 500);
  }
  async refresh() {
    try { const s = await api("api/status"); this.objects = s.cameras.find((c) => c.id === this.cam)?.objects || []; } catch { this.objects = []; }
    this.draw();
  }
  set(on) { this.on = on; if (on) this.refresh(); else this.draw(); }
  draw() {
    const W = this.stage.clientWidth, H = this.stage.clientHeight, dpr = devicePixelRatio || 1, c = this.canvas.getContext("2d");
    this.canvas.width = W * dpr; this.canvas.height = H * dpr; c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, W, H);
    if (!this.on) return;
    const C = cam(this.cam), ar = C.width / C.height, fit = this.stage.dataset.fit || "contain";
    let vw = W, vh = W / ar;
    if (fit === "fill") { vw = W; vh = H; } else if (fit === "cover" ? vh < H : vh > H) { vh = H; vw = H * ar; }
    const ox = (W - vw) / 2, oy = (H - vh) / 2;
    for (const z of this.zones === false ? [] : (C.zones || [])) {
      c.beginPath(); z.points.forEach(([x, y], i) => (i ? c.lineTo(ox + x * vw, oy + y * vh) : c.moveTo(ox + x * vw, oy + y * vh))); c.closePath();
      c.fillStyle = "rgba(255,255,255,.06)"; c.fill(); c.strokeStyle = "rgba(255,255,255,.5)"; c.setLineDash([5, 4]); c.stroke(); c.setLineDash([]);
    }
    for (const o of this.objects) {
      const [x1, y1, x2, y2] = o.box, col = colorOf(o.label);
      c.strokeStyle = col; c.lineWidth = 2.5; c.beginPath(); c.roundRect(ox + x1 * vw, oy + y1 * vh, (x2 - x1) * vw, (y2 - y1) * vh, 6); c.stroke();
      const t = `${title(o.sub_label || o.label)} ${Math.round(o.score * 100)}%`;
      c.font = "600 12px system-ui"; const tw = c.measureText(t).width + 12;
      c.fillStyle = col; c.beginPath(); c.roundRect(ox + x1 * vw, oy + y1 * vh - 22, tw, 19, 5); c.fill();
      c.fillStyle = "#000"; c.fillText(t, ox + x1 * vw + 6, oy + y1 * vh - 8);
    }
  }
  destroy() { clearInterval(this.iv); this.canvas.remove(); }
}

// ============================================================================ event modal
async function openEvent(id) {
  let ev;
  try { ev = await api(`api/events/${id}`); } catch (e) { return errToast(e); }
  const pre = S.config.pre_capture, post = S.config.post_capture;
  const stage = h("div", { class: "stage", style: { borderRadius: "14px" } });
  const snap = h("img", { src: `api/events/${id}/snap.jpg?t=${Date.now()}`, hidden: true, style: { zIndex: 6 } });
  const msg = h("div", { class: "msg", hidden: true }, iconEl("noVideo"), h("b", {}, "No recording"), h("span", {}, "Nothing was recorded for this event"));
  stage.append(snap, msg);
  const bounds = { start: ev.start - pre, end: (ev.end || now()) + post };
  const bar = h("div", { style: { position: "relative", height: "8px", background: "var(--panel-3)", borderRadius: "99px", marginTop: "14px", cursor: "pointer", touchAction: "none" } });
  const fill = h("div", { style: { position: "absolute", left: 0, top: 0, bottom: 0, background: "var(--accent)", borderRadius: "99px" } });
  bar.append(fill);
  const timeEl = h("span", { class: "mono muted" });
  const player = new SegmentPlayer(stage, ev.camera, { bounds,
    onTime: (t) => { fill.style.width = `${Math.max(0, Math.min(1, (t - bounds.start) / (bounds.end - bounds.start))) * 100}%`; timeEl.textContent = fmtClock(t); },
    onState: (s) => { msg.hidden = !["nodata", "gap"].includes(s); if (s === "end") playBtn.innerHTML = icon("play"); } });
  const seekAt = (e) => { const r = bar.getBoundingClientRect(); return bounds.start + Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * (bounds.end - bounds.start); };
  bar.addEventListener("pointerdown", (e) => { bar.setPointerCapture(e.pointerId); player.seek(seekAt(e), player.playing); });
  const playBtn = h("button", { class: "icon-btn", html: icon("pause"), onclick: () => {
    if (player.playing) player.pause(); else { const t = player.time(); if (!t || t >= bounds.end - 0.3) player.seek(bounds.start, true); else player.play(); }
    playBtn.innerHTML = icon(player.playing ? "pause" : "play");
  } });
  const muteBtn = h("button", { class: "icon-btn", html: icon("mute"), onclick: () => { player.setMuted(!player.muted); muteBtn.innerHTML = icon(player.muted ? "mute" : "speaker"); } });
  const speeds = [1, 2, 4].map((s) => h("button", { class: s === 1 ? "on" : "", onclick: (e) => { player.setRate(s); speeds.forEach((b) => b.classList.remove("on")); e.target.classList.add("on"); } }, `${s}×`));
  const descEl = h("p", { style: { margin: "14px 2px 0", color: "var(--text-2)" } });
  const tags = h("div", { class: "row", style: { flexWrap: "wrap", gap: "6px", marginTop: "12px" } });
  const render = () => {
    descEl.textContent = ev.description || "";
    descEl.hidden = !ev.description;
    fill(tags, labelTag(ev.label), ev.sub_label && h("span", { class: "tag who" }, title(ev.sub_label)),
      h("span", { class: "tag" }, `${Math.round(ev.score * 100)}%`), h("span", { class: "tag" + (ev.end ? "" : " live-badge") }, ev.end ? fmtDur(ev.end - ev.start) : "Live"),
      ev.loitering && h("span", { class: "tag bad" }, "Loitering"), ...ev.zones.map((z) => h("span", { class: "tag" }, title(z))));
  };
  render();
  const off = on((m) => { if (m.event?.id === id) { Object.assign(ev, m.event); bounds.end = (ev.end || now()) + post; render(); } });
  const favBtn = h("button", { class: "icon-btn" + (ev.favorite ? " on" : ""), title: "Keep forever", html: icon("star"), onclick: async () => {
    ev.favorite = !ev.favorite; favBtn.classList.toggle("on", ev.favorite);
    await api(`api/events/${id}/favorite`, { json: { favorite: ev.favorite } }).catch(errToast); emit({ type: "event_update", event: ev });
  } });
  const m = modal(h("div", { class: "row" }, h("h2", {}, camName(ev.camera)), h("span", { class: "muted mono" }, `${fmtTime(ev.start, true)} · ${fmtDay(ev.start)}`)),
    h("div", {}, stage,
      h("div", { class: "row", style: { marginTop: "12px" } }, playBtn, muteBtn, h("div", { class: "seg", style: { width: "150px" } }, speeds), timeEl, h("div", { class: "spacer" }),
        h("button", { class: "pill sm", icon: "gallery", onclick: (e) => { snap.hidden = !snap.hidden; e.currentTarget.classList.toggle("primary", !snap.hidden); } }, "Snapshot"),
        S.config.ai?.describe && h("button", { class: "pill sm", icon: "sparkle", onclick: async () => {
          try { const r = await api(`api/events/${id}/describe`, { method: "POST" }); ev.description = r.description; render(); } catch (e) { errToast(e); } } }, "Describe")),
      bar, tags, descEl), {
    actions: [favBtn,
      h("a", { class: "icon-btn", href: `api/events/${id}/clip.mp4`, title: "Download clip", html: icon("download") }),
      h("button", { class: "icon-btn", title: "Open in timeline", html: icon("film"), onclick: () => { m.close(); go(`#/camera/${ev.camera}?t=${Math.floor(ev.start - pre)}`); } }),
      h("button", { class: "icon-btn", title: "Delete", html: icon("trash"), onclick: async () => {
        if (!(await confirmBox("Delete this event? The recording itself is kept."))) return;
        await api(`api/events/${id}`, { method: "DELETE" }).catch(errToast); emit({ type: "event_deleted", event: ev }); m.close();
      } })],
    onclose: () => { player.destroy(); off(); } });
  player.seek(bounds.start, true);
}

// ============================================================================ recording card (camera.ui style)
function recCard(ev, { onclick, fresh } = {}) {
  const img = h("img", { src: `api/events/${ev.id}/thumb.jpg${ev.end ? "" : "?t=" + Date.now()}`, loading: "lazy", alt: "" });
  const fav = h("button", { class: ev.favorite ? "fav" : "", title: "Favorite", html: icon("star", "ic sm"), onclick: async (e) => {
    e.stopPropagation(); ev.favorite = !ev.favorite; fav.classList.toggle("fav", ev.favorite);
    await api(`api/events/${ev.id}/favorite`, { json: { favorite: ev.favorite } }).catch(errToast);
  } });
  const more = h("button", { html: icon("more", "ic sm"), onclick: (e) => { e.stopPropagation(); menu(more, [
    ["film", "Open in timeline", () => go(`#/camera/${ev.camera}?t=${Math.floor(ev.start - S.config.pre_capture)}`)],
    ["download", "Download clip", () => (location.href = `api/events/${ev.id}/clip.mp4`)],
    ["trash", "Delete", async () => { if (await confirmBox("Delete this event?")) { await api(`api/events/${ev.id}`, { method: "DELETE" }); el.remove(); } }]]); } });
  const kinds = [...new Set([ev.label, ...(ev.sub_label ? [] : [])])];
  const el = h("div", { class: "rec" + (fresh ? " new" : ""), onclick: onclick || (() => openEvent(ev.id)) }, img, h("div", { class: "ov" }),
    h("div", { class: "t1" }, camName(ev.camera), h("small", {}, fmtTime(ev.start))),
    h("div", { class: "tr" }, fav, more),
    ev.description && h("div", { class: "desc" }, ev.description),
    h("div", { class: "bl" }, ...kinds.map((l) => h("span", { class: "lic", title: title(l), html: icon(kindIcon(l)) })),
      ev.sub_label && h("span", { class: "tag who", style: { background: "rgb(0 0 0 / .55)", color: "#fff" } }, title(ev.sub_label))),
    !ev.end && h("span", { class: "tag live-badge live" }, "Live"));
  el._ev = ev; el._img = img;
  return el;
}

// ============================================================================ zone editor
function openZoneEditor(camId) {
  const C = cam(camId);
  let zones = JSON.parse(JSON.stringify(C.zones || []));
  let sel = zones.length ? 0 : -1, drag = null;
  const img = h("img", { src: `api/cameras/${camId}/latest.jpg?t=${Date.now()}` });
  const canvas = h("canvas");
  const wrap = h("div", { class: "zone-canvas" }, img, canvas);
  const list = h("div", {});
  const palette = ["#6ea8ff", "#34d399", "#f5b13d", "#e47be0", "#ff4d5e", "#7fe0f0"];
  const draw = () => {
    const W = wrap.clientWidth, H = wrap.clientHeight, dpr = devicePixelRatio || 1;
    canvas.width = W * dpr; canvas.height = H * dpr;
    const c = canvas.getContext("2d"); c.setTransform(dpr, 0, 0, dpr, 0, 0);
    zones.forEach((z, i) => {
      const col = palette[i % palette.length];
      if (!z.points.length) return;
      c.beginPath(); z.points.forEach(([x, y], k) => (k ? c.lineTo(x * W, y * H) : c.moveTo(x * W, y * H))); c.closePath();
      c.fillStyle = col + (i === sel ? "40" : "22"); c.fill(); c.strokeStyle = col; c.lineWidth = i === sel ? 2 : 1.2; c.stroke();
      if (i === sel) z.points.forEach(([x, y]) => { c.beginPath(); c.arc(x * W, y * H, 6, 0, 7); c.fillStyle = "#fff"; c.fill(); c.strokeStyle = col; c.stroke(); });
      const [lx, ly] = z.points[0]; c.fillStyle = "#fff"; c.font = "600 13px system-ui"; c.fillText(title(z.name), lx * W + 8, ly * H - 8);
    });
  };
  const pos = (e) => { const r = canvas.getBoundingClientRect(); return [Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), Math.max(0, Math.min(1, (e.clientY - r.top) / r.height))]; };
  const nearest = (p) => sel < 0 ? -1 : zones[sel].points.findIndex(([x, y]) => Math.hypot((x - p[0]) * wrap.clientWidth, (y - p[1]) * wrap.clientHeight) < 12);
  canvas.addEventListener("pointerdown", (e) => {
    const p = pos(e); if (sel < 0) addZone();
    const k = nearest(p);
    if (e.button === 2 || e.altKey) { if (k >= 0) { zones[sel].points.splice(k, 1); draw(); } return; }
    if (k >= 0) { drag = k; canvas.setPointerCapture(e.pointerId); return; }
    zones[sel].points.push(p); draw();
  });
  canvas.addEventListener("pointermove", (e) => { if (drag != null) { zones[sel].points[drag] = pos(e); draw(); } });
  canvas.addEventListener("pointerup", () => (drag = null));
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());
  img.onload = draw;
  const ro = new ResizeObserver(draw); ro.observe(wrap);
  const addZone = () => { zones.push({ name: `zone_${zones.length + 1}`, points: [], objects: [], loiter_seconds: 0 }); sel = zones.length - 1; renderList(); draw(); };
  const renderList = () => fill(list, ...zones.map((z, i) => h("div", { class: "zone-item" + (i === sel ? " sel" : ""), onclick: () => { sel = i; renderList(); draw(); } },
    h("div", { class: "row" }, h("span", { class: "dot", style: { background: palette[i % palette.length] } }),
      h("input", { class: "in", value: z.name, style: { minHeight: "38px" }, oninput: (e) => { z.name = e.target.value; draw(); } }),
      h("button", { class: "icon-btn", html: icon("trash", "ic sm"), onclick: (e) => { e.stopPropagation(); zones.splice(i, 1); sel = Math.min(sel, zones.length - 1); renderList(); draw(); } })),
    h("div", { class: "muted", style: { fontSize: "12.5px", marginTop: "8px" } }, z.objects.length ? "Only these objects" : "All objects (tap to limit)"),
    h("div", { class: "objs" }, ...C.objects.map((o) => h("span", { class: "chip" + (z.objects.includes(o) ? " on" : ""), onclick: (e) => {
      e.stopPropagation(); z.objects.includes(o) ? z.objects.splice(z.objects.indexOf(o), 1) : z.objects.push(o); renderList(); } }, title(o)))),
    h("div", { class: "row", style: { marginTop: "10px" } }, h("span", { class: "muted", style: { fontSize: "12.5px", flex: 1 } }, "Loitering alert after (s)"),
      h("input", { class: "in", type: "number", min: 0, value: z.loiter_seconds, style: { width: "90px", minHeight: "38px" }, onclick: (e) => e.stopPropagation(), oninput: (e) => (z.loiter_seconds = Number(e.target.value) || 0) })))));
  renderList();
  const m = modal(`Zones · ${C.name}`, h("div", { class: "zone-editor" },
    h("div", {}, wrap, h("p", { class: "muted", style: { fontSize: "13px" } }, "Click to add points · drag to move · right-click a point to delete it. An object is in a zone when the bottom-centre of its box is inside.")),
    h("div", {}, list, h("button", { class: "pill", icon: "plus", onclick: addZone, style: { width: "100%", justifyContent: "center" } }, "Add zone"))), {
    actions: [h("button", { class: "pill primary sm", onclick: async () => {
      const bad = zones.find((z) => z.points.length < 3 || !z.name.trim());
      if (bad) return errToast(new Error(`Zone "${bad.name}" needs a name and at least 3 points`));
      try { await api(`api/cameras/${camId}/zones`, { method: "PUT", json: { zones } }); } catch (e) { return errToast(e); }
      S.config = await api("api/config"); note("Zones saved", "Applied immediately"); m.close();
    } }, "Save zones")],
    onclose: () => ro.disconnect() });
}
