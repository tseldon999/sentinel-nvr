/* Settings: everything in config.yml is editable here (camera.ui-style two-pane layout). */
"use strict";

const SETTINGS_NAV = [
  ["Personal"],
  ["account", "user", "Account", "Manage account settings, API tokens & sessions."],
  ["appearance", "palette", "Appearance", "Manage app appearance & interface."],
  ["notifications", "bell", "Notifications", "Mobile app devices, rules and quiet hours."],
  ["System"],
  ["cameras", "cctv", "Cameras", "Add cameras, streams, PTZ and two-way talk."],
  ["detection", "eye", "Detection", "Object model, thresholds and tracking."],
  ["recording", "disk", "Recording & storage", "Retention, disk space and hardware decoding."],
  ["live", "speaker", "Live view & talk", "go2rtc, WebRTC and restreaming."],
  ["ai", "robot", "AI", "Describe events and search with Ollama, OpenAI, Claude or Gemini."],
  ["faces", "face", "Faces & plates", "Face recognition and licence plates."],
  ["mqtt", "mqtt", "MQTT & Home Assistant", "Broker connection and discovery."],
  ["network", "globe", "Network & remote access", "Ports, HTTPS and running behind a reverse proxy."],
  ["Plugins"],
  ["plugin-reolink", "puzzle", "Reolink", "Lights, sirens, presets and chimes for Reolink cameras and NVRs, directly or through Home Assistant."],
  ["Access"],
  ["users", "user", "Users", "Who can sign in, and what each person may see and do."],
  ["Maintenance"],
  ["logs", "logs", "Logs", "What Sentinel and its parts are doing. Kept for 7 days."],
  ["updates", "download", "Updates", "Check for a new version of Sentinel and install it."],
  ["backup", "backup", "Backup & restore", "Download, restore and restart."],
];
let SETTINGS = null;

const PERSONAL_PAGES = ["account", "appearance", "notifications"];
/** The settings pages this user may open: their own (account, look, phones) for everyone, the rest by permission. */
const pageAllowed = (id) => PERSONAL_PAGES.includes(id) || (id === "users" ? can("users") : can("settings"));
async function SettingsView(root, parts) {
  let sec = parts[1] || (innerWidth > 760 ? "account" : null);
  if (sec && !pageAllowed(sec)) sec = "account";
  // Group headings only appear when the group has a page this user may open.
  const navItems = [];
  for (const n of SETTINGS_NAV) {
    if (n.length === 1) navItems.push(n);
    else if (pageAllowed(n[0])) navItems.push(n);
  }
  for (let i = navItems.length - 1; i >= 0; i--) if (navItems[i].length === 1 && (!navItems[i + 1] || navItems[i + 1].length === 1)) navItems.splice(i, 1);
  const wrap = h("div", { class: "settings" + (sec ? " detail" : "") });
  const nav = h("nav", { class: "s-nav", "aria-label": "Settings" }, ...navItems.map((n) => n.length === 1 ? h("h6", {}, n[0]) :
    h("a", { class: "s-item" + (n[0] === sec ? " on" : ""), href: `#/settings/${n[0]}`, title: n[3] }, iconEl(n[1]), h("div", {}, h("b", {}, n[2]), h("span", {}, n[3])))));
  const body = h("div", { class: "s-body" });
  wrap.append(nav, body);
  root.append(wrap);
  // On the web the page card scrolls inside the window. In the phone app (Android preferences) the page is one long list,
  // so the view itself has to scroll; hiding its overflow there cut every page off at the bottom of the screen.
  if (!EMBED) {
    root.style.overflow = "hidden";
    onCleanup(() => (root.style.overflow = ""));
  }
  if (!sec) return;
  if (can("settings")) { try { SETTINGS = await api("api/settings"); } catch (e) { body.append(h("div", { class: "empty" }, e.message)); return; } }
  else SETTINGS = { sections: {}, cameras: {} };
  const back = innerWidth <= 760 ? h("button", { class: "pill sm", icon: "back", style: { margin: "0 0 12px 8px" }, onclick: () => go("#/settings") }, "Settings") : null;
  const fn = { account: AccountPage, appearance: AppearancePage, notifications: NotificationsPage, cameras: CamerasPage, detection: DetectionPage,
    recording: RecordingPage, live: LivePage, ai: AIPage, faces: FacesPage, mqtt: MqttPage, network: NetworkPage, backup: BackupPage, updates: UpdatesPage, logs: LogsPage, users: UsersPage, "plugin-reolink": ReolinkPluginPage }[sec];
  if (back) body.append(back);
  fn ? fn(body, parts.slice(2)) : body.append(h("div", { class: "empty" }, "Not found"));
  // Page header: the title each page adds, with its one-line description underneath.
  const h1 = $(":scope > h1, :scope > .s-head", body), meta = SETTINGS_NAV.find((n) => n[0] === sec);
  if (h1 && meta && !parts[2] && !h1.nextElementSibling?.classList.contains("s-desc")) h1.after(h("p", { class: "s-desc" }, meta[3]));
  if (EMBED) androidPrefs(body);
}

// ============================================================================ Android-style preferences (inside the phone app)
/* The app shows each settings page under its own native header. Here every form row becomes an Android preference:
   the setting's name with its current value underneath; tapping it opens a dialog (radio list for choices, a text box
   for text and numbers, plus a slider for 0-1 values). The real controls are moved into the dialog and back, so every
   option saves exactly as it does on the web. Rows added later (tabs, re-renders) are converted as they appear. */
function androidPrefs(body) {
  document.documentElement.classList.add("prefs");
  const summaryOf = (ctl) => {
    if (ctl.tagName === "SELECT") return ctl.selectedOptions[0]?.textContent || "Not set";
    if (ctl.type === "password") return ctl.value ? "••••••••" : "Not set";
    const v = (ctl.value ?? "").trim();
    return v ? (ctl.tagName === "TEXTAREA" ? v.split("\n").filter(Boolean).join(", ") : v) : (ctl.placeholder ? `${ctl.placeholder}` : "Not set");
  };
  const fire = (el) => { el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); };
  function openDialog(row, label, help, ctl, sum) {
    const old = ctl.value;
    const home = ctl.parentNode, next = ctl.nextSibling;
    const close = (ok) => {
      // Put the control back first, so the page (draft, "unsaved changes" bar) hears the change.
      home.insertBefore(ctl, next); bg.remove();
      if (!ok && ctl.value !== old) { ctl.value = old; fire(ctl); }
      else if (ok && ctl.value !== old) fire(ctl);
      sum.textContent = summaryOf(ctl);
    };
    let content;
    if (ctl.tagName === "SELECT") {
      // Android list preference: tap a choice and it's set at once.
      content = h("div", { class: "ap-radios", role: "radiogroup" }, ...[...ctl.options].map((o) => h("button", { class: "ap-radio" + (o.selected ? " on" : ""), role: "radio", "aria-checked": String(o.selected),
        onclick: () => { ctl.value = o.value; close(true); } }, h("i"), h("span", {}, o.textContent))));
    } else {
      const parts = [ctl];
      const step = parseFloat(ctl.step), v = parseFloat(ctl.value);
      if (ctl.type === "number" && step > 0 && step < 1 && v >= 0 && v <= 1) {
        const r = h("input", { type: "range", class: "ap-range", min: 0, max: 1, step: step, value: v, oninput: (e) => { ctl.value = e.target.value; } });
        ctl.addEventListener("input", () => (r.value = ctl.value));
        parts.unshift(r);
      }
      content = h("div", { class: "ap-edit" }, ...parts);
    }
    const isList = ctl.tagName === "SELECT";
    const bg = h("div", { class: "ap-scrim", onclick: (e) => e.target === bg && close(false) },
      h("div", { class: "ap-dialog", role: "dialog", "aria-label": label }, h("h3", {}, label), help && h("p", {}, help), content,
        h("div", { class: "ap-btns" }, h("button", { onclick: () => close(false) }, "Cancel"), !isList && h("button", { onclick: () => close(true) }, "OK"))));
    document.body.append(bg);
    if (!isList) setTimeout(() => { ctl.focus(); ctl.select?.(); }, 50);
  }
  function convert(field) {
    if (field.dataset.ap || field.classList.contains("inline")) return;
    const lab = $(":scope > label", field);
    const ctl = $(":scope > input.in, :scope > select.in, :scope > textarea.in", field);
    if (!lab || !ctl || ctl.type === "file") return;
    field.dataset.ap = "1";
    const help = $(":scope > .help", field)?.textContent || "";
    const sum = h("span", { class: "ap-sum" }, summaryOf(ctl));
    const btn = h("button", { class: "ap-row", type: "button", onclick: () => openDialog(field, lab.textContent, help, ctl, sum) },
      h("b", {}, lab.textContent), sum);
    ctl.addEventListener("input", () => (sum.textContent = summaryOf(ctl)));
    ctl.addEventListener("change", () => (sum.textContent = summaryOf(ctl)));
    field.classList.add("ap-field");
    field.prepend(btn);
  }
  const scan = (root) => $$(".field", root).forEach(convert);
  scan(body);
  const mo = new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) { if (n.matches?.(".field")) convert(n); scan(n); } });
  mo.observe(body, { childList: true, subtree: true });
  onCleanup(() => { mo.disconnect(); $$(".ap-scrim").forEach((d) => d.remove()); });
}

/** A sub-section: a titled card of setting rows. A leading <p> becomes its description. */
const secBlock = (heading, ...kids) => {
  kids = kids.filter((k) => k != null && k !== false);
  const desc = kids[0]?.tagName === "P" ? kids.shift() : null;
  return h("div", { class: "s-sec" }, (heading || desc) && h("div", { class: "s-sec-head" }, heading && h("h6", {}, heading), desc), h("div", { class: "s-card" }, ...kids));
};
/** A section: a heading and description over one or more sub-section cards. */
const sGroup = (title, desc, ...kids) => h("section", { class: "s-group" }, h("div", { class: "s-ghead" }, h("h2", {}, title), desc && h("p", {}, desc)), ...kids.filter(Boolean));
/** Tabs across the top of a long page. Remembers the open tab per key for this browser session. */
function sTabs(key, tabs, onchange) {
  let cur = sessionStorage.getItem(`stab:${key}`);
  if (!tabs.some((t) => t[0] === cur)) cur = tabs[0][0];
  const btns = tabs.map(([id, label, ic]) => h("button", { class: id === cur ? "on" : "", "data-tab": id, onclick: () => set(id) }, ic && iconEl(ic, "ic sm"), label));
  const bar = h("div", { class: "s-tabs", role: "tablist" }, ...btns);
  function set(id) {
    cur = id; sessionStorage.setItem(`stab:${key}`, id);
    btns.forEach((b) => b.classList.toggle("on", b.dataset.tab === id));
    onchange?.(id);
  }
  return { bar, get: () => cur, set };
}
const deep = (o) => JSON.parse(JSON.stringify(o ?? {}));

/** Generic config section page: groups of fields bound to a draft, Save writes config.yml and restarts. */
function sectionPage(body, heading, section, groups, { extra, note: noteText } = {}) {
  const draft = deep(SETTINGS.sections[section]);
  body.append(h("h1", {}, heading));
  const sub = (g) => secBlock(g.title, g.desc && h("p", {}, g.desc), ...g.fields.map((f) => formField(f, draft)));
  for (const g of groups) body.append(g.subs ? sGroup(g.group, g.desc, ...g.subs.map(sub)) : sub(g));
  extra?.(body, draft);
  saveBar(body, () => saveSection(section, draft), noteText);
  return draft;
}
/** "Unsaved changes · Discard · Save" bar, pinned to the bottom of the page, shown once something changes. */
function saveBar(body, onSave, noteText) {
  const bar = h("div", { class: "s-save", hidden: true }, h("i", { class: "dot", style: { background: "var(--warn)" } }), h("span", {}, "You have unsaved changes"),
    noteText && h("span", { class: "muted" }, `· ${noteText}`), h("div", { class: "spacer" }),
    h("button", { class: "pill sm", onclick: () => route() }, "Discard"),
    h("button", { class: "pill sm primary", onclick: async () => { await onSave(); bar.hidden = true; } }, "Save changes"));
  const show = (e) => { if (!bar.contains(e.target)) bar.hidden = false; };
  body.addEventListener("input", show); body.addEventListener("change", show);
  body.addEventListener("click", (e) => { if (e.target.closest(".chip, .swatch")) bar.hidden = false; });
  body.append(bar);
  return bar;
}
async function saveSection(section, draft) {
  try {
    const r = await api(`api/settings/${section}`, { method: "PUT", json: draft });
    if (r.restarting) await waitRestart(); else note("Saved");
  } catch (e) { errToast(e); }
}
async function waitRestart() {
  const m = modal("Applying changes", h("div", { class: "row", style: { gap: "16px", padding: "10px 0" } }, h("div", { class: "spin", style: { position: "static", margin: 0 } }), "Sentinel is restarting with the new settings…"), { width: "480px" });
  await new Promise((r) => setTimeout(r, 2500));
  for (let i = 0; i < 40; i++) {
    try { const st = await fetch("api/auth/status").then((x) => x.json()); if (st) break; } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  m.close(); S.config = await api("api/config"); note("Settings applied"); route();
}

// ============================================================================ account
async function AccountPage(body) {
  body.append(h("h1", {}, "Account"));
  if (!S.me?.owner) return MyAccount(body);
  const auth = deep(SETTINGS.sections.auth);
  const user = h("input", { class: "in", value: auth.username || "" });
  const pw1 = h("input", { class: "in", type: "password", placeholder: "New password", autocomplete: "new-password" });
  const pw2 = h("input", { class: "in", type: "password", placeholder: "Repeat new password", autocomplete: "new-password" });
  const signIn = sGroup("Sign-in", "The admin account. Leave both empty in config.yml to turn sign-in off (LAN only).");
  body.append(signIn);
  signIn.append(secBlock("Admin login",
    h("div", { class: "field" }, h("label", {}, "Username"), user),
    h("div", { class: "field" }, h("label", {}, "New password"), pw1, h("div", { class: "help" }, "At least 8 characters")), h("div", { class: "field" }, h("label", {}, "Repeat new password"), pw2),
    h("div", { class: "actions" }, h("button", { class: "pill", onclick: async () => {
      if (pw1.value !== pw2.value) return errToast(new Error("Passwords don't match"));
      if (pw1.value && pw1.value.length < 8) return errToast(new Error("Use at least 8 characters"));
      await api("api/settings/auth", { method: "PUT", json: { username: user.value.trim(), password: pw1.value || auth.password } }).then(() => note("Account updated")).catch(errToast);
    } }, "Save account"))));
  const tokList = h("div", {}), sessList = h("div", {});
  const load = async () => {
    const t = await api("api/auth/tokens");
    fill(tokList, ...(t.api.length ? [h("table", { class: "tbl" }, h("thead", {}, h("tr", {}, h("th", {}, "Name"), h("th", {}, "Last used"), h("th"))),
      h("tbody", {}, ...t.api.map((k) => h("tr", {}, h("td", {}, h("div", { class: "row" }, iconEl("key", "ic sm"), h("div", {}, h("b", {}, k.name), h("div", { class: "mono muted", style: { fontSize: "12.5px" } }, `${k.prefix}…`)))),
        h("td", { class: "muted" }, k.last_used ? fmtAgo(k.last_used) : "never"),
        h("td", { style: { textAlign: "right" } }, h("button", { class: "icon-btn", html: icon("trash", "ic sm"), onclick: async () => { if (await confirmBox(`Revoke "${k.name}"? Anything using it stops working.`, "Revoke")) { await api(`api/auth/tokens/${k.id}`, { method: "DELETE" }); load(); } } }))))))] :
      [h("div", { class: "muted" }, "No tokens yet.")]));
    fill(sessList, ...t.sessions.map((k) => h("div", { class: "list-row" }, iconEl(/iphone|android|mobile|sentinel app/i.test(k.name) ? "phone" : "globe"),
      h("div", { style: { flex: 1, minWidth: 0 } }, h("b", { title: k.name, style: { display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, deviceName(k.name)), h("span", { class: "muted", style: { fontSize: "13px" } }, `Signed in ${fmtAgo(k.created)} · active ${k.last_used ? fmtAgo(k.last_used) : "—"}`)),
      h("button", { class: "pill sm", onclick: async () => { await api(`api/auth/tokens/${k.id}`, { method: "DELETE" }); load(); } }, "Sign out"))));
  };
  const access = sGroup("Access", "Keys for other programs, and the browsers and phones signed in to this account.");
  body.append(access);
  access.append(secBlock("API tokens", h("p", {}, "For integrations like Home Assistant. Send as “Authorization: Bearer <token>” or ?token=. Tokens have full access and stay valid until revoked."), tokList,
    h("div", { class: "actions" }, h("button", { class: "pill primary", onclick: async () => {
      const name = await prompt2("Token name", "", "e.g. Home Assistant"); if (!name) return;
      const r = await api("api/auth/tokens", { json: { name } });
      modal("Token created", h("div", {}, h("p", {}, "Copy it now — it won't be shown again."), h("div", { class: "secret-box" }, r.token),
        h("div", { class: "actions" }, h("button", { class: "pill primary", onclick: () => { navigator.clipboard?.writeText(r.token); note("Copied"); } }, "Copy"))), { width: "560px" });
      load();
    } }, "Create token"))));
  access.append(secBlock("Signed-in devices", sessList));
  load();
}

/** Account page for users other than the admin: their name and role, their own password, tokens and sessions. */
function MyAccount(body) {
  const cur = h("input", { class: "in", type: "password", autocomplete: "current-password" });
  const pw1 = h("input", { class: "in", type: "password", autocomplete: "new-password" });
  const pw2 = h("input", { class: "in", type: "password", autocomplete: "new-password" });
  const me = S.me;
  body.append(sGroup("Profile", "Your sign-in and what the admin has given you access to.", secBlock("You",
    h("div", { class: "field" }, h("label", {}, "Username"), h("div", { style: { paddingTop: "8px" } }, h("b", {}, me.username))),
    h("div", { class: "field" }, h("label", {}, "Access"), h("div", { style: { paddingTop: "8px" } }, ROLE_NAMES[me.role] || "Custom",
      h("div", { class: "muted sm", style: { marginTop: "4px" } }, me.cameras ? `${me.cameras.length} camera${me.cameras.length === 1 ? "" : "s"}` : "All cameras")),
      h("div", { class: "help" }, "Set by the admin"))), secBlock("Password",
    h("div", { class: "field" }, h("label", {}, "Current password"), cur),
    h("div", { class: "field" }, h("label", {}, "New password"), pw1, h("div", { class: "help" }, "At least 6 characters")),
    h("div", { class: "field" }, h("label", {}, "Repeat new password"), pw2),
    h("div", { class: "actions" }, h("button", { class: "pill primary", onclick: async () => {
      if (pw1.value !== pw2.value) return errToast(new Error("The new passwords don't match"));
      try { await api("api/me/password", { json: { current: cur.value, password: pw1.value } }); note("Password changed"); cur.value = pw1.value = pw2.value = ""; } catch (e) { errToast(e); }
    } }, "Change password")))));
  const sessList = h("div", {});
  api("api/auth/tokens").then((t) => fill(sessList, ...t.sessions.map((k) => h("div", { class: "list-row" }, iconEl(/iphone|android|mobile|sentinel app/i.test(k.name) ? "phone" : "globe"),
    h("div", { style: { flex: 1, minWidth: 0 } }, h("b", { title: k.name }, deviceName(k.name)), h("span", { class: "muted", style: { fontSize: "13px" } }, ` · active ${k.last_used ? fmtAgo(k.last_used) : "—"}`)),
    h("button", { class: "pill sm", onclick: async () => { await api(`api/auth/tokens/${k.id}`, { method: "DELETE" }); route(); } }, "Sign out"))))).catch(() => {});
  body.append(sGroup("Devices", null, secBlock("Signed-in devices", sessList)));
}

// ============================================================================ users (admin)
const ROLE_NAMES = { admin: "Admin", member: "Family member", viewer: "Viewer", live: "Live only", custom: "Custom" };
const ROLE_HELP = { admin: "Everything, including settings and users", member: "Live, recordings, downloads, PTZ, talk, camera controls and faces",
  viewer: "Live video and recordings", live: "Live video only", custom: "Pick exactly what they can do" };
async function UsersPage(body) {
  body.append(h("div", { class: "s-head" }, h("h1", {}, "Users"), h("div", { class: "spacer" }),
    h("button", { class: "pill sm primary", icon: "plus", onclick: () => editUser(null) }, "Add user")));
  const tbody = h("tbody", {});
  body.append(h("p", { class: "s-desc" }, "Who can sign in to Sentinel and the phone app, and what each person may see and do. Each user has their own dashboards and phone notifications."));
  body.append(h("div", { class: "s-tablewrap", style: { marginTop: "16px" } }, h("table", { class: "tbl s-tbl" },
    h("thead", {}, h("tr", {}, h("th", {}, "User"), h("th", {}, "Access"), h("th", {}, "Cameras"), h("th", {}, "Last sign-in"), h("th"))), tbody)));
  let meta;
  async function load() {
    meta = await api("api/users");
    const rows = [
      h("tr", {}, h("td", {}, h("div", { class: "row", style: { gap: "12px" } }, h("span", { class: "u-av" }, meta.owner.slice(0, 1).toUpperCase()),
        h("div", {}, h("b", {}, meta.owner), h("div", { class: "muted sm" }, "Admin account")))),
        h("td", {}, h("span", { class: "s-badge" }, "Admin")), h("td", { class: "muted" }, "All"), h("td", { class: "muted" }, "—"),
        h("td", { style: { textAlign: "right" } }, h("a", { class: "pill sm", href: "#/settings/account" }, "Edit"))),
      ...meta.users.map((u) => h("tr", { class: "click", onclick: () => editUser(u) },
        h("td", {}, h("div", { class: "row", style: { gap: "12px" } }, h("span", { class: "u-av" + (u.disabled ? " off" : "") }, u.username.slice(0, 1).toUpperCase()),
          h("div", {}, h("b", {}, u.username), h("div", { class: "muted sm" }, u.disabled ? "Turned off" : (u.note || ROLE_HELP[u.role] || ""))))),
        h("td", {}, h("span", { class: "s-badge" }, ROLE_NAMES[u.role] || u.role)),
        h("td", { class: "muted" }, u.cameras ? (u.cameras.length ? u.cameras.map(camName).slice(0, 3).join(", ") + (u.cameras.length > 3 ? ` +${u.cameras.length - 3}` : "") : "None") : "All"),
        h("td", { class: "muted" }, u.last_login ? fmtAgo(u.last_login) : "Never"),
        h("td", { style: { textAlign: "right" } }, iconEl("chev-right", "ic sm muted")))),
    ];
    fill(tbody, ...rows);
    if (!meta.users.length) tbody.append(h("tr", {}, h("td", { colspan: 5, class: "muted", style: { padding: "20px 0" } }, "No other users yet. Add someone with “Add user”.")));
  }
  function editUser(u) {
    const d = u ? { ...u, perms: [...u.perms] } : { username: "", role: "member", perms: [], cameras: null, disabled: false, note: "" };
    const name = h("input", { class: "in", value: d.username, placeholder: "e.g. rhiann", autocomplete: "off" });
    const note = h("input", { class: "in", value: d.note || "", placeholder: "Optional, e.g. Babysitter" });
    const pw = h("input", { class: "in", type: "password", placeholder: u ? "Leave empty to keep the current one" : "At least 6 characters", autocomplete: "new-password" });
    const roleBox = h("div", { class: "u-roles" });
    const permBox = h("div", { class: "u-perms" });
    const camBox = h("div", { class: "row", style: { gap: "6px", flexWrap: "wrap" } });
    const allCams = h("input", { type: "checkbox", checked: d.cameras === null, onchange: () => { d.cameras = allCams.checked ? null : S.config.cameras.map((c) => c.id); drawCams(); } });
    const drawRoles = () => fill(roleBox, ...Object.keys(ROLE_NAMES).map((r) => h("label", { class: "u-role" + (d.role === r ? " on" : "") },
      h("input", { type: "radio", name: "role", checked: d.role === r, onchange: () => { if (r === "custom" && d.role !== "custom") d.perms = [...(meta.roles[d.role] || [])]; d.role = r; drawRoles(); drawPerms(); } }),
      h("div", {}, h("b", {}, ROLE_NAMES[r]), h("span", {}, ROLE_HELP[r])))));
    const drawPerms = () => {
      const eff = d.role === "custom" ? d.perms : (meta.roles[d.role] || []);
      fill(permBox, ...Object.entries(meta.perms).map(([k, l]) => h("label", { class: "u-perm" + (d.role === "custom" ? "" : " ro") },
        h("input", { type: "checkbox", checked: eff.includes(k), disabled: d.role !== "custom", onchange: (e) => { d.perms = e.target.checked ? [...new Set([...d.perms, k])] : d.perms.filter((x) => x !== k); } }), h("span", {}, l))));
    };
    const drawCams = () => fill(camBox, ...(d.cameras === null ? [h("span", { class: "muted" }, "Every camera, including ones added later")] :
      S.config.cameras.map((c) => h("span", { class: "chip" + (d.cameras.includes(c.id) ? " on" : ""), onclick: () => { d.cameras = d.cameras.includes(c.id) ? d.cameras.filter((x) => x !== c.id) : [...d.cameras, c.id]; drawCams(); } }, c.name))));
    const off = h("input", { type: "checkbox", checked: !!d.disabled });
    drawRoles(); drawPerms(); drawCams();
    const save = async () => {
      const b = { username: name.value.trim(), note: note.value.trim(), role: d.role, perms: d.perms, cameras: d.cameras, disabled: off.checked, password: pw.value || undefined };
      try {
        await api(u ? `api/users/${u.id}` : "api/users", { method: u ? "PUT" : "POST", json: b });
        m.close(); note(u ? "User updated" : `${b.username} can now sign in`); load();
      } catch (e) { errToast(e); }
    };
    const m = modal(u ? `Edit ${u.username}` : "Add user", h("div", { class: "u-form" },
      h("div", { class: "field" }, h("label", {}, "Username"), name, h("div", { class: "help" }, "What they type to sign in")),
      h("div", { class: "field" }, h("label", {}, u ? "New password" : "Password"), pw),
      h("div", { class: "field" }, h("label", {}, "Note"), note),
      h("div", { class: "field" }, h("label", {}, "Access"), roleBox),
      h("div", { class: "field" }, h("label", {}, "Permissions"), permBox, h("div", { class: "help" }, "Choose Custom to change these")),
      h("div", { class: "field" }, h("label", {}, "Cameras"), h("div", {}, h("label", { class: "row", style: { gap: "8px", marginBottom: "10px" } }, h("span", { class: "switch sm" }, allCams, h("span")), "All cameras"), camBox)),
      u && h("div", { class: "field" }, h("label", {}, "Turn off"), h("label", { class: "row", style: { gap: "8px" } }, h("span", { class: "switch sm" }, off, h("span")), "Can't sign in (signs them out everywhere)")),
      h("div", { class: "actions", style: { paddingLeft: 0 } },
        u && h("button", { class: "pill sm danger", style: { marginRight: "auto" }, onclick: async () => {
          if (!(await confirmBox(`Delete ${u.username}? They're signed out everywhere and their dashboards are kept.`, "Delete"))) return;
          await api(`api/users/${u.id}`, { method: "DELETE" }).catch(errToast); m.close(); note("User deleted"); load(); } }, "Delete user"),
        h("button", { class: "pill sm", onclick: () => m.close() }, "Cancel"),
        h("button", { class: "pill sm primary", onclick: save }, u ? "Save" : "Add user"))), { width: "760px" });
    setTimeout(() => name.focus(), 50);
  }
  load().catch((e) => fill(tbody, h("tr", {}, h("td", { colspan: 5 }, e.message))));
}

// ============================================================================ appearance
function AppearancePage(body) {
  const t = { ...DEFAULT_THEME, ...(S.ui.theme || {}) };
  const apply = () => { S.ui.theme = { ...t }; applyTheme(); saveUI(); preview?.isConnected && showPreview(); };
  const seg = (k, opts) => { const btns = opts.map(([v, l]) => h("button", { class: t[k] === v ? "on" : "", onclick: (e) => { t[k] = v; btns.forEach((b) => b.classList.remove("on")); e.target.classList.add("on"); apply(); } }, l)); return h("div", { class: "seg" }, btns); };
  const accents = ["#e8264a", "#ff6b35", "#f5b13d", "#34d399", "#14b8a6", "#1aa3ff", "#6366f1", "#a855f7", "#ec4899", "#94a3b8"];
  const sw = accents.map((c) => h("span", { class: "swatch" + (t.accent === c ? " on" : ""), style: { background: c }, onclick: () => { t.accent = c; sw.forEach((s) => s.classList.remove("on")); sw[accents.indexOf(c)].classList.add("on"); custom.value = c; apply(); } }));
  const custom = h("input", { type: "color", value: t.accent, style: { width: "48px", height: "40px", border: 0, background: "none", cursor: "pointer" }, oninput: (e) => { t.accent = e.target.value; sw.forEach((s) => s.classList.remove("on")); apply(); } });
  const radius = h("input", { type: "range", min: 0, max: 28, value: t.radius, style: { width: "100%" }, oninput: (e) => { t.radius = +e.target.value; apply(); } });
  const css = h("textarea", { class: "in", placeholder: ".cam-tile .nm { font-size: 15px; }\n:root { --bg: #000; }" }, t.css || "");
  const font = h("select", { class: "in", onchange: (e) => { t.font = e.target.value; apply(); } }, ...[["system", "System (Roboto)"], ["rounded", "Rounded"], ["serif", "Serif"], ["mono", "Monospace"]].map(([v, l]) => h("option", { value: v, selected: t.font === v }, l)));
  const toasts = h("input", { type: "checkbox", onchange: (e) => { t.toasts = e.target.checked; apply(); } }); toasts.checked = t.toasts ?? true;
  const preview = h("span", {});
  const showPreview = () => { preview.textContent = `Looks like: ${fmtDate(now(), { weekday: "long" })} · ${fmtTime(now())}`; };
  const dateSel = h("select", { class: "in", onchange: (e) => { t.dateFormat = e.target.value; apply(); showPreview(); } },
    ...DATE_FORMATS.map(([v, l]) => h("option", { value: v, selected: (t.dateFormat || "auto") === v }, l)));
  const cooldown = h("select", { class: "in", onchange: (e) => { t.toastCooldown = +e.target.value; apply(); } },
    ...[[0, "No cooldown"], [10, "10 seconds"], [30, "30 seconds"], [60, "1 minute"], [120, "2 minutes"], [300, "5 minutes"], [600, "10 minutes"], [1800, "30 minutes"]]
      .map(([v, l]) => h("option", { value: v, selected: +(t.toastCooldown ?? 30) === v }, l)));
  const muteHelp = h("div", { class: "help" });
  const muteBtn = h("button", { class: "pill", icon: "bell-off" }, "Mute…");
  const drawMute = () => { muteHelp.textContent = toastsMuted() ? `Muted ${muteText(S.ui.toastMute)}` : "Silence pop-ups for a while, or until you turn them back on"; };
  muteBtn.onclick = () => muteMenu(muteBtn, drawMute);
  drawMute(); showPreview();
  body.append(h("h1", {}, "Appearance"),
    sGroup("Theme", "Colours and shapes. Changes apply straight away, on this browser.",
      secBlock("Colour", h("div", { class: "field" }, h("label", {}, "Mode"), seg("mode", [["dark", "Dark"], ["light", "Light"], ["auto", "Match system"]])),
        h("div", { class: "field" }, h("label", {}, "Accent colour"), h("div", { class: "row", style: { gap: "14px", flexWrap: "wrap" } }, h("div", { class: "swatches" }, sw), custom))),
      secBlock("Shape & type", h("div", { class: "field" }, h("label", {}, "Corner roundness"), radius),
        h("div", { class: "field" }, h("label", {}, "Font"), font))),
    sGroup("Layout", null,
      secBlock("Spacing & tiles", h("div", { class: "field" }, h("label", {}, "Density"), seg("density", [["compact", "Compact"], ["normal", "Normal"], ["comfy", "Comfortable"]])),
        h("div", { class: "field" }, h("label", {}, "Camera tiles"), seg("tiles", [["rounded", "Rounded"], ["square", "Square"]])),
        h("div", { class: "field" }, h("label", {}, "Camera names on tiles"), seg("names", [["show", "Show"], ["hide", "Hide"]]))),
      secBlock("Date & time", h("div", { class: "field" }, h("label", {}, "Time format"), seg("clock", [["12h", "12-hour (1:30 PM)"], ["24h", "24-hour (13:30)"]])),
        h("div", { class: "field" }, h("label", {}, "Date format"), dateSel, h("div", { class: "help" }, preview)),
        h("div", { class: "field" }, h("label", {}, "Week starts on"), seg("weekStart", [["sun", "Sunday"], ["mon", "Monday"]])))),
    sGroup("Pop-up alerts", "Toasts in this app. Phone push alerts are set up separately under Notifications.",
      secBlock("Pop-ups", h("div", { class: "field inline" }, h("div", {}, h("label", {}, "Detection pop-ups"), h("div", { class: "help" }, "Show a toast with a thumbnail when something is detected")), h("label", { class: "switch" }, toasts, h("span"))),
        h("div", { class: "field" }, h("label", {}, "Cooldown per camera"), cooldown, h("div", { class: "help" }, "After a pop-up for a camera, stay quiet about that camera for this long. Notices like a camera going offline use the same cooldown.")),
        h("div", { class: "field inline" }, h("div", {}, h("label", {}, "Mute pop-ups"), muteHelp), muteBtn))),
    sGroup("Advanced", null, secBlock("Custom CSS", h("p", {}, "Restyle anything. Every colour, radius and spacing is a CSS variable (--accent, --bg, --panel, --radius…)."), css,
      h("div", { class: "actions" }, h("button", { class: "pill", onclick: async () => { if (await confirmBox("Reset all appearance settings?", "Reset")) { S.ui.theme = { ...DEFAULT_THEME }; applyTheme(); saveUI(); route(); } } }, "Reset to defaults"),
        h("button", { class: "pill primary", onclick: () => { t.css = css.value; apply(); note("Custom CSS applied"); } }, "Apply CSS")))));
}

// ============================================================================ notifications
/** One line about what a camera's notification rule sends, for the Notifications camera list. */
function notifySummary(n) {
  if (!n || n.enabled === false) return n?.enabled === false ? "Off" : "Everything · Sound · Picture";
  const what = n.labels?.length ? n.labels.map((l) => title(l)).join(", ") : "Everything";
  const bits = [what];
  if (n.zones?.length) bits.push(`in ${n.zones.map(title).join(", ")}`);
  bits.push({ urgent: "Urgent", normal: "Silent" }[n.priority] || "Sound");
  if (n.snapshot !== false) bits.push("Picture");
  if (n.quiet?.from && n.quiet?.to) bits.push(`Quiet ${hhmm12(n.quiet.from)}–${hhmm12(n.quiet.to)}`);
  return bits.join(" · ");
}
const hhmm12 = (hm) => { const [hh, mm] = String(hm).split(":").map(Number); return new Date(2000, 0, 1, hh, mm).toLocaleTimeString([], { hour: "numeric", minute: mm ? "2-digit" : undefined }); };

async function NotificationsPage(body, rest = []) {
  if (rest[0]) return CameraNotifyPage(body, rest[0]);
  body.append(h("h1", {}, "Notifications"));
  {
    const help = h("div", { class: "help" }), btn = h("button", { class: "pill", icon: "bell-off" }, "Mute…");
    const draw = () => { help.textContent = isMuted(S.mutedUntil) ? `Muted ${muteText(S.mutedUntil)}` : "Phone push alerts are on. Pop-ups in the app are separate (Appearance → Pop-up alerts)."; };
    btn.onclick = () => muteMenu(btn, draw);
    api("api/notifications?limit=1").then((r) => { S.mutedUntil = r.muted_until; draw(); }).catch(draw);
    body.append(sGroup("Mute", null, secBlock(null, h("div", { class: "field inline" }, h("div", {}, h("label", {}, "Mute phone alerts"), help), btn))));
  }
  if (can("settings") && SETTINGS.cameras && Object.keys(SETTINGS.cameras).length) {
    const rows = Object.entries(SETTINGS.cameras).map(([id, c]) => {
      const sum = h("div", { class: "help" }, notifySummary(c.notify));
      const en = h("input", { type: "checkbox", "aria-label": `Notifications from ${c.name || id}`, onclick: (e) => e.stopPropagation(), onchange: async (e) => {
        const rule = { ...(c.notify || {}), enabled: e.target.checked };
        try { await api(`api/settings/cameras/${encodeURIComponent(id)}/notify`, { method: "PUT", json: rule }); c.notify = rule; sum.textContent = notifySummary(rule); }
        catch (ex) { e.target.checked = !e.target.checked; errToast(ex); }
      } });
      en.checked = c.notify?.enabled !== false;
      return h("a", { class: "nt-cam field inline", href: `#/settings/notifications/${encodeURIComponent(id)}` },
        h("img", { class: "s-thumb", src: `api/cameras/${id}/latest.jpg?h=120`, loading: "lazy", alt: "", onerror: (e) => (e.target.style.visibility = "hidden") }),
        h("div", { style: { flex: 1, minWidth: 0 } }, h("label", {}, c.name || id), sum),
        h("label", { class: "switch", onclick: (e) => e.stopPropagation() }, en, h("span")));
    });
    body.append(sGroup("Cameras", "Tap a camera to choose what it tells you about. The switch turns it on or off for every phone.", secBlock(null, ...rows)));
  }
  const devBox = h("div", {});
  const load = async () => {
    const r = await api("api/push/devices");
    fill(devBox, ...(r.devices.length ? r.devices.map((d) => {
      const f = d.filters || {};
      const en = h("input", { type: "checkbox", onchange: (e) => api("api/push/devices", { method: "PUT", json: { token: d.token, enabled: e.target.checked } }) }); en.checked = d.enabled;
      const draft = deep(f);
      draft.quiet ||= {};
      return h("div", { class: "s-sec s-device" },
        h("div", { class: "s-sec-head row" }, iconEl("phone"), h("div", { style: { flex: 1 } }, h("h6", {}, d.name || "Phone"), h("p", {}, `${d.platform || "device"} · added ${fmtAgo(d.created)}`)),
          h("label", { class: "switch" }, en, h("span"))),
        h("div", { class: "s-card" },
        h("div", { class: "s-sub" }, "What it gets"),
        formField({ k: "cameras", l: "Cameras", t: "multi", o: optCams, h: "None selected = all" }, draft),
        formField({ k: "labels", l: "Objects", t: "multi", o: optLabels, h: "None selected = all" }, draft),
        formField({ k: "zones_only", l: "Only when something enters a zone", t: "bool" }, draft),
        h("div", { class: "s-sub" }, "Quiet hours"),
        formField({ k: "quiet.from", l: "From", t: "text", p: "22:00" }, draft), formField({ k: "quiet.to", l: "Until", t: "text", p: "07:00" }, draft),
        formField({ k: "quiet.allow", l: "Still notify for", t: "multi", o: optLabels }, draft),
        h("div", { class: "actions" },
          h("button", { class: "pill sm danger", onclick: async () => { if (await confirmBox(`Remove ${d.name}? It stops getting notifications until the app signs in again.`, "Remove")) { await api("api/push/devices", { method: "DELETE", json: { token: d.token } }); load(); } } }, "Remove"),
          h("button", { class: "pill sm", onclick: () => api("api/push/test", { json: { token: d.token } }).then(() => note("Test sent")).catch(errToast) }, "Send test"),
          h("button", { class: "pill sm primary", onclick: () => api("api/push/devices", { method: "PUT", json: { token: d.token, filters: draft } }).then(() => note("Saved")).catch(errToast) }, "Save rules"))));
    }) : [secBlock(null, h("div", { class: "muted", style: { padding: "16px 0" } }, "No phones yet. Install the Sentinel app, sign in, and it appears here."))]));
  };
  body.append(sGroup("Phones", "Each phone signed in to the Sentinel app, and what it's sent. Cameras set their own rules too, under Settings → Cameras.", devBox));
  load();
  if (can("settings")) {
    // Firebase: Sentinel sends to Android phones itself, signed with this key. No Expo account needed.
    const keyBlock = secBlock("Service-account key", h("div", { class: "muted" }, "Checking…"));
    const card = $(".s-card", keyBlock) || keyBlock;
    const stat = { fill: (...kids) => fill(card, ...kids, file) };
    const file = h("input", { type: "file", accept: ".json,application/json", hidden: true, onchange: async (e) => {
      const f = e.target.files[0]; e.target.value = ""; if (!f) return;
      try { await api("api/settings/push/fcm", { method: "PUT", body: await f.text(), headers: { "Content-Type": "application/json" } }); note("Firebase key saved and accepted by Google"); }
      catch (ex) { errToast(ex); }
      drawFcm();
    } });
    const drawFcm = async () => {
      let st; try { st = await api("api/settings/push/fcm"); } catch (e) { stat.fill(h("div", { class: "muted" }, e.message)); return; }
      stat.fill(
        h("div", { class: "field inline" },
          h("div", {}, h("label", {}, st.configured ? "Firebase key added" : "No Firebase key yet"),
            h("div", { class: "help" }, st.configured ? `Project ${st.project_id} · ${st.client_email}` : "Android phones can't get notifications until you add one.")),
          h("i", { class: "dot", style: { background: st.configured ? "var(--good)" : "var(--warn)" } })),
        h("div", { class: "actions" },
          h("button", { class: "pill" + (st.configured ? "" : " primary"), icon: "upload", onclick: () => file.click() }, st.configured ? "Replace key" : "Upload key file"),
          st.configured && h("button", { class: "pill danger", onclick: async () => {
            if (await confirmBox("Remove the Firebase key? Android phones stop getting notifications until you add one again.", "Remove")) { await api("api/settings/push/fcm", { method: "DELETE" }); drawFcm(); } } }, "Remove")));
    };
    const steps = h("ol", { style: { marginTop: "4px", marginBottom: "8px", paddingLeft: "20px", lineHeight: "1.6" } },
      h("li", {}, "Open the Firebase console, pick your project, then the gear → Project settings → Service accounts."),
      h("li", {}, "Click Generate new private key. A .json file downloads."),
      h("li", {}, "Upload that file here. Sentinel checks it with Google straight away. (google-services.json is a different file: it goes into the app build.)"));
    body.append(sGroup("Firebase", "Sentinel sends notifications to Android phones through Google's Firebase, signed with your project's key. The key stays on this machine.",
      keyBlock, secBlock("Where to get it", steps)));
    drawFcm();
  }
  const draft = deep(SETTINGS.sections.push);
  body.append(sGroup("Delivery", "Android phones get notifications through Firebase (above) within a second or two, even when the app is closed.",
    secBlock("Push service",
      formField({ k: "enabled", l: "Send push notifications", t: "bool" }, draft),
      formField({ k: "cooldown", l: "Cooldown per camera & object (s)", t: "number", h: "Stops a person walking around from sending ten notifications" }, draft)),
    secBlock("Away from home",
      formField({ k: "public_url", l: "Public URL", t: "text", p: "https://nvr.example.com", h: "Optional. Lets phones load pictures when you're away from home" }, draft),
      formField({ k: "expo_access_token", l: "Expo access token", t: "password", h: "Optional, for older app builds that registered through Expo. Only if you turned on enhanced push security there" }, draft),
      h("div", { class: "actions" }, h("button", { class: "pill primary", onclick: () => saveSection("push", draft) }, "Save delivery")))));
  const bn = S.ui.browserNotify ||= { enabled: false, cameras: [], labels: [] };
  const en = h("input", { type: "checkbox", onchange: async (e) => {
    if (e.target.checked && "Notification" in window && Notification.permission !== "granted") { const p = await Notification.requestPermission(); if (p !== "granted") { e.target.checked = false; return errToast(new Error("Notifications are blocked for this site in your browser settings")); } }
    bn.enabled = e.target.checked; saveUI(); } });
  en.checked = bn.enabled;
  body.append(sGroup("This browser", null, secBlock("Desktop notifications", h("div", { class: "field inline" }, h("div", {}, h("label", {}, "Desktop notifications"), h("div", { class: "help" }, "While Sentinel is open in a background tab")), h("label", { class: "switch" }, en, h("span"))),
    formField({ k: "cameras", l: "Cameras", t: "multi", o: optCams }, bn, saveUI), formField({ k: "labels", l: "Objects", t: "multi", o: optLabels }, bn, saveUI))));
}

/** One camera's phone notifications. Saves as you go, without restarting the camera's video. */
async function CameraNotifyPage(body, id) {
  const raw = SETTINGS.cameras?.[id];
  if (!raw) { body.append(h("div", { class: "empty" }, "Camera not found")); return; }
  const name = raw.name || id;
  body.append(h("h1", {}, name), h("p", { class: "s-desc" }, "What this camera sends to your phones."));
  const n = deep(raw.notify || {});
  n.quiet ||= {};
  let quietOn = !!(n.quiet.from && n.quiet.to);
  const save = debounce(async () => {
    const rule = deep(n);
    if (!quietOn || !rule.quiet?.from || !rule.quiet?.to) delete rule.quiet;
    try { await api(`api/settings/cameras/${encodeURIComponent(id)}/notify`, { method: "PUT", json: rule }); raw.notify = rule; }
    catch (e) { errToast(e); }
  }, 400);
  const master = h("input", { type: "checkbox", onchange: (e) => { n.enabled = e.target.checked; rest.hidden = !e.target.checked; save(); } });
  master.checked = n.enabled !== false;
  body.append(h("label", { class: "nt-master" }, h("span", {}, "Send notifications"), h("span", { class: "switch" }, master, h("span"))));
  const objs = () => (raw.objects?.track || SETTINGS.objects_available || ["person", "car", "dog", "cat", "package"]).map((l) => [l, title(l)]);
  const zones = () => (cam(id)?.zones || raw.zones && Object.keys(raw.zones).map((z) => ({ name: z })) || []).map((z) => [z.name, title(z.name)]);
  const ai = !!SETTINGS.sections?.ai?.enabled;
  const quietFrom = h("input", { class: "in", type: "time", value: n.quiet.from || "23:00", "aria-label": "Quiet from", oninput: (e) => { n.quiet.from = e.target.value; save(); } });
  const quietTo = h("input", { class: "in", type: "time", value: n.quiet.to || "06:00", "aria-label": "Quiet until", oninput: (e) => { n.quiet.to = e.target.value; save(); } });
  const quietTimes = h("div", { class: "field nt-times", hidden: !quietOn }, h("label", {}, "From and until"), h("div", { class: "row", style: { gap: "10px" } }, quietFrom, h("span", { class: "muted" }, "–"), quietTo));
  const quietSw = h("input", { type: "checkbox", onchange: (e) => { quietOn = e.target.checked; if (quietOn) { n.quiet.from ||= quietFrom.value; n.quiet.to ||= quietTo.value; } quietTimes.hidden = !quietOn; save(); } });
  quietSw.checked = quietOn;
  const rest = h("div", { hidden: n.enabled === false },
    sGroup("Notify me about", null, secBlock(null,
      formField({ k: "labels", l: "Objects", t: "multi", o: objs, h: "Nothing picked means everything this camera detects" }, n, save),
      formField({ k: "zones", l: "Only in these zones", t: "multi", o: zones, h: "Nothing picked means anywhere in the picture", empty: "No zones drawn yet. Draw them from the camera page (⋯ → Edit zones)." }, n, save),
      formField({ k: "people", l: "People", t: "select", o: [["any", "Anyone"], ["unknown", "Only strangers"], ["known", "Only people it recognises"]], h: "Strangers and known people use face recognition" }, Object.assign(n, { people: n.people || "any" }), save))),
    sGroup("How it arrives", null, secBlock(null,
      formField({ k: "priority", l: "Sound", t: "select", o: [["urgent", "Urgent (loudest, gets through Do Not Disturb)"], ["high", "Sound"], ["normal", "Silent"]] }, Object.assign(n, { priority: n.priority || "high" }), save),
      formField({ k: "snapshot", l: "Include a picture", t: "bool", h: "The snapshot of the moment" }, Object.assign(n, { snapshot: n.snapshot !== false }), save),
      ai && formField({ k: "describe", l: "Say what happened", t: "bool", h: "Waits a few seconds for the AI description" }, n, save))),
    sGroup("Quiet hours", null, secBlock(null,
      h("div", { class: "field inline" }, h("div", {}, h("label", {}, "Quiet hours"), h("div", { class: "help" }, "No notifications from this camera during these hours")), h("label", { class: "switch" }, quietSw, h("span"))),
      quietTimes,
      formField({ k: "cooldown", l: "Wait between notifications (seconds)", t: "number", step: 1, p: String(SETTINGS.sections?.push?.cooldown ?? 30), h: "For the same camera and object" }, n, save))),
    sGroup("Also tell me when", null, secBlock(null,
      formField({ k: "loitering", l: "Someone hangs around", t: "bool", h: "Loitering" }, Object.assign(n, { loitering: n.loitering !== false }), save),
      formField({ k: "package_removed", l: "A package is picked up", t: "bool" }, Object.assign(n, { package_removed: n.package_removed !== false }), save))));
  body.append(rest);

  // On this phone only: needs the app to say which phone this is.
  const token = window.SENTINEL_APP?.pushToken;
  if (token) {
    let dev = null;
    try { dev = (await api("api/push/devices")).devices.find((d) => d.token === token); } catch { /* not signed up for push */ }
    if (dev) {
      const f = dev.filters || {};
      const mute = h("input", { type: "checkbox", onchange: async (e) => {
        const muted = new Set(f.muted || []); e.target.checked ? muted.add(id) : muted.delete(id); f.muted = [...muted];
        try { await api("api/push/devices", { method: "PUT", json: { token, filters: f } }); } catch (ex) { e.target.checked = !e.target.checked; errToast(ex); }
      } });
      mute.checked = (f.muted || []).includes(id);
      const until = (f.snooze || {})[id];
      const snoozeNote = h("div", { class: "help" }, until && until > Date.now() / 1000 ? `Snoozed until ${new Date(until * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : "Stop notifications from this camera for a while");
      const snooze = (min, label) => h("button", { class: "pill", onclick: async () => {
        try { await api("api/push/snooze", { json: { token, camera: id, minutes: min } }); snoozeNote.textContent = `Snoozed for ${label}`; note(`${name} snoozed for ${label}`); } catch (ex) { errToast(ex); } } }, label);
      const tomorrow = Math.max(60, Math.round((new Date(new Date().setHours(24, 0, 0, 0)).getTime() + 7 * 3600e3 - Date.now()) / 60000));
      body.append(sGroup("On this phone only", null, secBlock(null,
        h("div", { class: "field inline" }, h("div", {}, h("label", {}, `Mute ${name} on this phone`), h("div", { class: "help" }, "Other phones still get it")), h("label", { class: "switch" }, mute, h("span"))),
        h("div", { class: "field" }, h("label", {}, "Snooze"), snoozeNote),
        h("div", { class: "actions" }, snooze(60, "1 hour"), snooze(480, "8 hours"), snooze(Math.min(tomorrow, 24 * 60), "Until tomorrow")))));
    }
  }
}

// ============================================================================ cameras
function CamerasPage(body, rest) {
  if (rest[0]) return CameraEditor(body, rest[0]);
  const raw = SETTINGS.cameras, ids = Object.keys(raw);
  const groups = [...new Set(ids.map((id) => raw[id].group || "Default"))];
  body.append(h("div", { class: "s-head" }, h("h1", {}, "Cameras"), h("div", { class: "spacer" }),
    h("button", { class: "pill sm", icon: "search", onclick: () => openScan() }, "Scan network"),
    h("button", { class: "pill sm", icon: "grid", onclick: () => openScan("nvr") }, "Import from NVR"),
    h("button", { class: "pill sm primary", icon: "plus", onclick: () => go("#/settings/cameras/new") }, "Add camera")));
  const summary = h("p", { class: "s-desc" }, `${ids.length} camera${ids.length === 1 ? "" : "s"}`);
  body.append(summary);
  let filter = "", group = "";
  const filterIn = h("input", { class: "in", placeholder: "Filter cameras", oninput: () => { filter = filterIn.value.toLowerCase(); draw(); } });
  const chips = h("div", { class: "row", style: { gap: "6px" } });
  const drawChips = () => fill(chips, ...["", ...groups].map((g) => h("span", { class: "chip" + (g === group ? " on" : ""), onclick: () => { group = g; drawChips(); draw(); } }, g || "All groups")));
  body.append(h("div", { class: "s-tools" }, h("div", { class: "s-filter" }, iconEl("search", "ic sm"), filterIn), groups.length > 1 && chips));
  const tbody = h("tbody", {});
  body.append(h("div", { class: "s-tablewrap" }, h("table", { class: "tbl s-tbl" },
    h("thead", {}, h("tr", {}, h("th", {}, "Camera"), h("th", {}, "Status"), h("th", {}, "Stream"), h("th", {}, "Detects"), h("th", {}, "Features"), h("th"))), tbody)));
  let status = {};
  const draw = () => {
    const rows = ids.filter((id) => (!group || (raw[id].group || "Default") === group) && (!filter || `${raw[id].name || id} ${raw[id].group || ""}`.toLowerCase().includes(filter)));
    fill(tbody, ...rows.map((id) => {
      const c = raw[id], st = status[id], cc = cam(id) || {};
      const on = c.enabled === false ? ["Disabled", "var(--muted)"] : !st ? ["…", "var(--muted)"] : st.status === "online" ? ["Recording", "var(--good)"] : ["Offline", "var(--bad)"];
      const feats = [c.ptz?.type && c.ptz.type !== "none" && "PTZ", c.talk && c.talk !== "off" && "Talk", cc.reolink && "Reolink controls", c.notify === false && "Muted"].filter(Boolean);
      const objs = Array.isArray(c.objects) ? c.objects : (c.objects?.track || ["person", "car", "dog", "cat", "package"]);
      const kinds = [...new Set(objs.map((o) => ({ person: "People", car: "Vehicles", truck: "Vehicles", bus: "Vehicles", motorcycle: "Vehicles", bicycle: "Bikes", dog: "Animals", cat: "Animals", bird: "Animals", package: "Packages" })[o] || title(o)))];
      const det = kinds.slice(0, 3).join(", ") + (kinds.length > 3 ? ` +${kinds.length - 3}` : "");
      return h("tr", { class: "click", onclick: () => go(`#/settings/cameras/${id}`) },
        h("td", {}, h("div", { class: "row", style: { gap: "12px" } }, h("img", { class: "s-thumb", src: `api/cameras/${id}/latest.jpg?h=120`, loading: "lazy", onerror: (e) => (e.target.style.visibility = "hidden") }),
          h("div", {}, h("b", {}, c.name || title(id)), h("div", { class: "muted sm" }, c.group || "Default")))),
        h("td", {}, h("span", { class: "st", style: { color: on[1] } }, h("i", { style: { background: on[1] } }), on[0])),
        h("td", { class: "muted tnum" }, cc.width ? `${cc.width}×${cc.height}${st?.codec ? " · " + st.codec.toUpperCase() : ""}` : "—"),
        h("td", { class: "muted" }, det || "—"),
        h("td", {}, h("div", { class: "row", style: { gap: "6px", flexWrap: "wrap" } }, ...feats.map((f) => h("span", { class: "s-badge" }, f)))),
        h("td", { style: { textAlign: "right" } }, iconEl("chev-right", "ic sm muted")));
    }), ...(rows.length ? [] : [h("tr", {}, h("td", { colspan: 6, class: "muted", style: { padding: "24px 0" } }, ids.length ? "No cameras match." : "No cameras yet."))]));
  };
  drawChips(); draw();
  api("api/status").then((r) => {
    for (const c of r.cameras || []) status[c.id] = c;
    const online = (r.cameras || []).filter((c) => c.status === "online").length;
    summary.textContent = `${ids.length} camera${ids.length === 1 ? "" : "s"} · ${online} online`;
    draw();
  }).catch(() => {});
  if (!ids.length) setTimeout(() => openScan(), 300);  // first run: offer the scan straight away
}

function CameraEditor(body, id) {
  const isNew = id === "new";
  let prefill = null;
  if (isNew) { try { prefill = JSON.parse(sessionStorage.getItem("prefillCamera") || "null"); } catch {} sessionStorage.removeItem("prefillCamera"); }
  const src = deep(isNew ? (prefill || { name: "", group: "Default", record_url: "", detect_url: "" }) : SETTINGS.cameras[id]);
  if (Array.isArray(src.objects)) src.objects = { track: src.objects };
  if (typeof src.record === "boolean") src.record = { enabled: src.record };
  src.objects ||= { track: ["person", "car", "truck", "package", "dog", "cat"] };
  src.record ||= {}; src.detect ||= {}; src.motion ||= {}; src.ptz ||= { type: "none" };
  src.record_url ||= src.url; delete src.url;
  src.id = isNew ? "" : id;
  const d = src;
  const testBox = (k) => {
    const out = h("div");
    const btn = h("button", { class: "pill sm", onclick: async () => {
      const url = k.split(".").reduce((o, x) => o?.[x], d);
      if (!url) return errToast(new Error("Enter a URL first"));
      btn.disabled = true; fill(out, h("div", { class: "muted", style: { marginTop: "8px" } }, "Connecting…"));
      const r = await api("api/test-stream", { json: { url } }).catch((e) => ({ ok: false, error: e.message }));
      btn.disabled = false;
      fill(out, r.ok ? h("div", { class: "test-result" }, r.snapshot && h("img", { src: `data:image/jpeg;base64,${r.snapshot}` }),
        h("div", {}, h("b", { style: { color: "var(--good)" } }, "Connected"), h("div", {}, `${(r.codec || "").toUpperCase()} · ${r.width}×${r.height} · ${r.fps} fps`),
          !r.browser_playable && h("div", { class: "muted", style: { fontSize: "13px" } }, "H.265: recordings play in Safari and in Chrome with hardware HEVC; live view is converted by go2rtc."))) :
        h("div", { class: "test-result", style: { color: "var(--bad)" } }, r.error || "Failed"));
    } }, "Test");
    return [btn, out];
  };
  const urlField = (k, l, help, p) => {
    const [b, out] = testBox(k); const f = formField({ k, l, t: "text", h: help, p }, d);
    const inp = f.querySelector("input"); const row = h("div", { class: "in-row" }); inp.replaceWith(row); row.append(inp, b); f.append(out); return f; };
  body.append(h("h1", {}, isNew ? "Add camera" : `Camera · ${d.name || title(id)}`));

  // Reolink quick setup (built once, so typed values survive re-renders)
  const ip = h("input", { class: "in", placeholder: "192.168.1.50" }), ru = h("input", { class: "in", value: "admin" }), rp = h("input", { class: "in", type: "password", placeholder: "Camera password or {CAM_PASSWORD}" });
  const rptz = h("input", { type: "checkbox" }), rtalk = h("input", { type: "checkbox" });
  const quick = secBlock("Reolink quick setup", h("p", {}, "Fills in the stream URLs for a Reolink camera from its IP address. RTSP and HTTP must be on in the camera's network settings (Advanced → Server settings)."),
    h("div", { class: "field" }, h("label", {}, "IP address"), ip), h("div", { class: "field" }, h("label", {}, "Username"), ru), h("div", { class: "field" }, h("label", {}, "Password"), rp),
    h("div", { class: "field inline" }, h("div", {}, h("label", {}, "PTZ camera")), h("label", { class: "switch" }, rptz, h("span"))),
    h("div", { class: "field inline" }, h("div", {}, h("label", {}, "Has a speaker (two-way talk)")), h("label", { class: "switch" }, rtalk, h("span"))),
    h("div", { class: "actions" }, h("button", { class: "pill primary", onclick: () => {
      const a = ip.value.trim(); if (!a) return errToast(new Error("Enter the camera's IP address"));
      const auth = `${encodeURIComponent(ru.value)}:${rp.value.startsWith("{") ? rp.value : encodeURIComponent(rp.value)}`;
      d.record_url = `rtsp://${auth}@${a}:554/Preview_01_main`;
      d.detect_url = `rtsp://${auth}@${a}:554/Preview_01_sub`;
      d.snapshot_url = `http://${a}/cgi-bin/api.cgi?cmd=Snap&channel=0&rs=sentinel&user=${encodeURIComponent(ru.value)}&password=${rp.value.startsWith("{") ? rp.value : encodeURIComponent(rp.value)}`;
      if (rptz.checked) d.ptz = { type: "reolink", host: a, port: 80, channel: 0 };
      if (rtalk.checked) { d.talk = "reolink"; d.reolink = { ...(d.reolink || {}), direct: a }; }
      rerender(); tabs.set("video"); note("Stream URLs filled in", "Press Test on each, then Save");
    } }, "Fill in")));
  const TABS = [["general", "General", "info"], ["video", "Video & recording", "film"], ["detection", "Detection", "eye"], ["notify", "Notifications", "bell"], ["controls", "Controls & talk", "joystick"]];
  const form = h("div", { class: "s-panes" });
  const show = (t) => [...form.children].forEach((el) => { el.hidden = el.dataset.pane !== t; });
  const tabs = sTabs("camera", TABS, show);
  body.append(tabs.bar, form);
  const pane = (id, ...groups) => h("div", { "data-pane": id }, ...groups);
  Object.assign(d, { enabled: d.enabled ?? true, faces: d.faces ?? true, plates: d.plates ?? true, stream_type: d.stream_type || "auto" });
  d.record = { enabled: true, ...d.record }; d.detect = { enabled: true, ...d.detect };
  d.reolink = { enabled: true, protocol: "auto", ...d.reolink };
  d.notify = { enabled: true, snapshot: true, people: "any", priority: "high", ...d.notify };
  d.notify.loitering ??= true; d.notify.package_removed ??= true;
  const talkCheck = () => {
    const out = h("span", { class: "muted", style: { fontSize: "13.5px" } });
    const b = h("button", { class: "pill sm", type: "button", onclick: async () => {
      b.disabled = true; out.textContent = "Asking the camera…"; out.style.color = "";
      try {
        const r = await api(`api/cameras/${id}/talk/check`);
        out.style.color = r.supported ? "var(--good)" : "var(--warn)"; out.textContent = r.detail;
        if (r.supported && d.talk === "off") { d.talk = r.mode === "reolink" ? "reolink" : "rtsp"; rerender(); note("Two-way talk turned on", "Save to keep it"); }
      } catch (e) { out.textContent = e.message; }
      b.disabled = false; } }, "Check");
    return h("div", { class: "field" }, h("label", {}, "Check this camera"), h("div", { class: "row", style: { gap: "12px", flexWrap: "wrap" } }, b, out),
      h("div", { class: "help" }, "Asks the camera which talk method it supports"));
  };
  const rerender = () => {
    const ptzOn = d.ptz?.type && d.ptz.type !== "none";
    fill(form,
      pane("general",
        sGroup("Camera", "What it's called and where it shows up.",
          secBlock("Identity", formField({ k: "name", l: "Name", t: "text", p: "Front Door" }, d),
            isNew ? formField({ k: "id", l: "ID", t: "text", p: "front_door", h: "Used in URLs and Home Assistant. Can't be changed later." }, d) : null,
            formField({ k: "group", l: "Group / room", t: "text", p: "Outside", h: "Cameras are grouped by this on the Cameras page" }, d)),
          secBlock("Status", formField({ k: "enabled", l: "Enabled", t: "bool", h: "Turned off, the camera isn't recorded, watched or shown" }, d))),
        sGroup("Setup", "For a new Reolink camera, start here.", quick)),
      pane("video",
        sGroup("Streams", "The main stream is recorded as it is. The sub stream is decoded for detection, so keep it small (640×360).",
          secBlock("Camera streams",
            urlField("record_url", "Main stream", "Recorded", "rtsp://user:pass@ip:554/Preview_01_main"),
            urlField("detect_url", "Sub stream", "Used for detection", "rtsp://user:pass@ip:554/Preview_01_sub")),
          d.lens2 && secBlock("Zoom lens",
            h("p", {}, "This camera has a second, zooming lens (TrackMix). It's recorded and watched on its own and shown below the main view, like in the Reolink app."),
            urlField("lens2.record_url", "Zoom lens main stream", "Recorded", "rtsp://user:pass@ip:554/Preview_01_autotrack"),
            urlField("lens2.detect_url", "Zoom lens sub stream", "Used for detection. Its small stream needs RTMP on in the camera; otherwise use the main one here too"),
            h("div", { class: "actions", style: { padding: "4px 0" } }, h("button", { class: "pill sm", type: "button", icon: "trash",
              onclick: () => { delete d.lens2; rerender(); note("Zoom lens removed", "Save to keep the change"); } }, "Remove the zoom lens"))),
          secBlock("Optional streams",
            urlField("live_url", "Live view stream", "Defaults to the main stream"),
            urlField("snapshot_url", "Hi-res snapshot URL", "Used for faces and licence plates")),
          secBlock("Connection",
            formField({ k: "stream_type", l: "Stream type", t: "select", o: [["auto", "RTSP (recommended)"], ["flv", "HTTP-FLV through the camera's web server"]],
              h: "Leave on RTSP for cameras behind a Reolink NVR: pulling streams through the NVR's web server can make it stop responding. HTTP-FLV only for a camera whose RTSP keeps dropping." }, d),
            formField({ k: "input_args", l: "FFmpeg input args", t: "list", p: "-rtsp_transport, tcp" }, d),
            formField({ k: "hwaccel_args", l: "Hardware decode args", t: "list", h: "Overrides the global setting" }, d))),
        sGroup("Recording", null,
          secBlock("Recording",
            formField({ k: "record.enabled", l: "Record 24/7", t: "bool" }, d),
            formField({ k: "record.audio", l: "Record audio", t: "bool" }, d),
            formField({ k: "record.retain_days", l: "Keep footage for (days)", t: "number", h: "Leave empty to use the global setting; 0 = as long as space allows" }, d)))),
      pane("detection",
        sGroup("Objects", "What Sentinel looks for on this camera.",
          secBlock("Detection",
            formField({ k: "detect.enabled", l: "Object detection", t: "bool" }, d),
            formField({ k: "objects.track", l: "Objects to detect", t: "multi", o: () => (SETTINGS.objects_available.length ? SETTINGS.objects_available : ["person", "car", "truck", "dog", "cat", "package"]).map((l) => [l, title(l)]) }, d),
            formField({ k: "objects.min_area", l: "Minimum object size", t: "number", step: "0.0001", p: "0.0005", h: "Fraction of the picture. Ignores tiny far-away detections" }, d)),
          secBlock("Zones", h("p", {}, "Draw zones from the camera page (⋯ → Edit zones)."),
            formField({ k: "required_zones", l: "Required zones", t: "multi", dropdown: true, none: "Anywhere", h: "Only create events once an object enters one of these", o: () => (cam(id)?.zones || []).map((z) => [z.name, title(z.name)]), empty: "No zones drawn yet." }, d),
            !isNew && h("div", { class: "actions" }, h("button", { class: "pill sm", icon: "zone", onclick: () => openZoneEditor(id) }, "Edit zones"))),
          secBlock("Recognition",
            formField({ k: "faces", l: "Face recognition", t: "bool" }, d),
            formField({ k: "plates", l: "Licence plates", t: "bool" }, d))),
        sGroup("Performance", "How hard detection works on this camera.",
          secBlock("Motion", formField({ k: "motion.threshold", l: "Motion sensitivity", t: "number", step: "0.001", p: "0.003", h: "Fraction of pixels that must change. Lower is more sensitive" }, d)),
          secBlock("Detection stream",
            formField({ k: "detect.fps", l: "Frames per second", t: "number", p: "5" }, d),
            formField({ k: "detect.width", l: "Width", t: "number", p: "640" }, d),
            formField({ k: "detect.height", l: "Height", t: "number", p: "360" }, d)))),
      pane("notify",
        sGroup("Phone notifications", "What this camera sends to your phones. Each phone can narrow it further under Settings → Notifications.",
          secBlock("Delivery",
            formField({ k: "notify.enabled", l: "Send notifications", t: "bool" }, d),
            formField({ k: "notify.priority", l: "Priority", t: "select", o: [["urgent", "Urgent (breaks through Do Not Disturb on iPhone, loudest on Android)"], ["high", "Normal, with sound"], ["normal", "Quiet (no sound)"]] }, d),
            formField({ k: "notify.cooldown", l: "Wait between notifications (s)", t: "number", p: String(SETTINGS.sections.push?.cooldown ?? 30), h: "For the same camera and object" }, d)),
          secBlock("Content", h("p", {}, "Pictures need the phone to reach Sentinel: on your Wi-Fi, or with a Public URL set."),
            formField({ k: "notify.snapshot", l: "Include a picture", t: "bool", h: "The full snapshot of the moment" }, d),
            formField({ k: "notify.describe", l: "Say what happened (AI)", t: "bool", h: "Waits up to 8 seconds for the AI description. Needs AI turned on." }, d)),
          secBlock("Filters",
            formField({ k: "notify.labels", l: "Only for", t: "multi", h: "Nothing selected = everything this camera detects", o: () => (d.objects?.track || SETTINGS.objects_available || ["person", "car", "dog", "cat", "package"]).map((l) => [l, title(l)]) }, d),
            formField({ k: "notify.zones", l: "Only in these zones", t: "multi", dropdown: true, none: "Anywhere", h: "Nothing selected = anywhere in the picture", o: () => (cam(id)?.zones || []).map((z) => [z.name, title(z.name)]), empty: "No zones drawn yet. Draw them from the camera page (⋯ → Edit zones)." }, d),
            formField({ k: "notify.people", l: "People", t: "select", o: [["any", "Anyone"], ["unknown", "Only people it doesn't recognise"], ["known", "Only people it recognises"]], h: "Uses face recognition" }, d)),
          secBlock("Schedule",
            h("div", { class: "field" }, h("label", {}, "Quiet hours"), h("div", { class: "row", style: { gap: "8px" } },
              h("input", { class: "in", type: "time", value: d.notify?.quiet?.from || "", oninput: (e) => { d.notify.quiet = { ...(d.notify.quiet || {}), from: e.target.value }; } }),
              h("span", { class: "muted" }, "to"),
              h("input", { class: "in", type: "time", value: d.notify?.quiet?.to || "", oninput: (e) => { d.notify.quiet = { ...(d.notify.quiet || {}), to: e.target.value }; } })),
              h("div", { class: "help" }, "Nothing from this camera between these times. Leave empty for none."))),
          secBlock("Extra alerts",
            formField({ k: "notify.loitering", l: "Loitering", t: "bool", h: "Someone stays in view a long time" }, d),
            formField({ k: "notify.package_removed", l: "Package picked up", t: "bool" }, d)))),
      pane("controls",
        sGroup("Reolink", "Siren, floodlight, IR, status light, presets and the camera's own switches are found automatically for Reolink cameras and NVR channels. Only change these if the camera isn't on port 80, or Sentinel reaches it through an NVR.",
          secBlock("Connection",
            formField({ k: "reolink.enabled", l: "Show Reolink controls", t: "bool" }, d),
            formField({ k: "reolink.host", l: "Camera / NVR address", t: "text", h: "Defaults to the stream's host" }, d),
            formField({ k: "reolink.port", l: "HTTP(S) port", t: "number", p: "80" }, d),
            formField({ k: "reolink.https", l: "Use HTTPS", t: "bool" }, d),
            formField({ k: "reolink.channel", l: "Channel", t: "number", p: "0", h: "NVR channel, counting from 0" }, d),
            formField({ k: "reolink.protocol", l: "Send lights and siren with", t: "select", o: [["auto", "Reolink protocol, HTTP as fallback (recommended)"], ["baichuan", "Reolink protocol only"], ["http", "HTTP API only"]] }, d)),
          secBlock("Direct connection", h("p", {}, "For a camera with its own IP on your network (e.g. Wi-Fi) that's also on the NVR. Lights, siren and talk go straight to it. Leave empty for cameras on the NVR's PoE ports."),
            formField({ k: "reolink.direct", l: "Camera IP", t: "text", p: "192.168.1.50" }, d),
            formField({ k: "reolink.direct_username", l: "Username", t: "text", p: "same as above", h: "The camera's own login. Often different from the NVR's." }, d),
            formField({ k: "reolink.direct_password", l: "Password", t: "password", p: "same as above", h: "Tip: put it in sentinel.env (e.g. GARAGE_CAM_PASSWORD=…) and enter {GARAGE_CAM_PASSWORD} here." }, d),
            formField({ k: "reolink.bc_port", l: "Reolink protocol port", t: "number", p: "9000" }, d))),
        sGroup("Two-way talk", "Reolink cameras: choose Reolink protocol and fill in the direct connection above. Reolink NVRs don't pass talk to cameras on their PoE ports. Other brands use the RTSP backchannel.",
          secBlock("Talk",
            isNew ? null : talkCheck(),
            formField({ k: "talk", l: "Talk method", t: "select", o: [["off", "Off"], ["reolink", "Reolink protocol (port 9000, like the Reolink app)"], ["rtsp", "RTSP / ONVIF backchannel (doorbells, Dahua, Amcrest, Hikvision)"], ["exec", "Custom command (e.g. neolink)"]] }, d, () => rerender()),
            d.talk === "rtsp" && formField({ k: "talk_url", l: "Talk stream", t: "text", h: "Optional. Defaults to the main stream URL" }, d),
            d.talk === "exec" && formField({ k: "talk_exec", l: "Command", t: "text", p: "neolink talk Camera --config=/etc/neolink.toml --microphone", h: "A go2rtc exec source. Receives audio on stdin" }, d))),
        sGroup("Pan / tilt / zoom", null,
          secBlock("Control", formField({ k: "ptz.type", l: "Control", t: "select", o: [["none", "None"], ["reolink", "Reolink HTTP API"], ["onvif", "ONVIF (most brands)"]] }, d, () => rerender()),
            ptzOn && formField({ k: "ptz.step", l: "Tap step size", t: "number", step: "0.1", p: "1", h: "How far one tap moves. 0.5 = half, 2 = double." }, d)),
          ptzOn && secBlock("PTZ connection",
            formField({ k: "ptz.host", l: "Host", t: "text", h: "Defaults to the stream's host" }, d), formField({ k: "ptz.port", l: "Port", t: "number", p: d.ptz.type === "onvif" ? "8000" : "80" }, d),
            formField({ k: "ptz.username", l: "Username", t: "text", h: "Defaults to the stream's" }, d), formField({ k: "ptz.password", l: "Password", t: "password" }, d),
            d.ptz.type === "reolink" && formField({ k: "ptz.channel", l: "Channel", t: "number", p: "0" }, d))),
        id !== "new" && cam(id)?.reolink ? sGroup("Doorbell", null, secBlock("Chime", h("p", {}, "Reolink chimes paired with this doorbell. Changes apply straight away."), chimePanel(id))) : null));
    show(tabs.get());
  };
  rerender();
  body.append(h("div", { class: "actions", style: { padding: "0 12px" } },
    !isNew && h("button", { class: "pill danger", icon: "trash", onclick: async () => {
      if (!(await confirmBox(`Remove ${d.name || id}? Existing recordings stay on disk until retention removes them.`, "Remove camera"))) return;
      try { await api(`api/settings/cameras/${id}`, { method: "DELETE" }); } catch (e) { return errToast(e); }
      S.config = await api("api/config"); note(`Removed ${d.name || id}`); go("#/settings/cameras"); } }, "Remove"),
    !isNew && h("button", { class: "pill", icon: "zone", onclick: () => openZoneEditor(id) }, "Zones"),
    h("button", { class: "pill primary", icon: "check", onclick: async () => {
      if (!d.name) return errToast(new Error("Give the camera a name"));
      if (!d.record_url) return errToast(new Error("A main stream URL is required"));
      const body2 = deep(d); const newId = body2.id || slug(d.name); delete body2.id;
      if (!body2.detect_url) body2.detect_url = body2.record_url;
      try {
        const r = await api(`api/settings/cameras/${isNew ? newId : id}`, { method: "PUT", json: { ...body2, id: isNew ? newId : (body2.id || id) } });
        S.config = await api("api/config"); note("Camera saved", "Its streams were reconnected"); go(`#/settings/cameras/${r.id}`);
      } catch (e) { errToast(e); }
    } }, isNew ? "Add camera" : "Save camera")));
}
// ============================================================================ network scan
function openScan(mode = "scan") {
  const user = h("input", { class: "in", value: localStorage.getItem("scanUser") || "admin", autocomplete: "off" });
  const pass = h("input", { class: "in", type: "password", placeholder: "Password, or {CAM_PASSWORD}", value: localStorage.getItem("scanPassRef") || "", autocomplete: "new-password" });
  const nets = h("input", { class: "in", placeholder: "Automatic (this server's /24). Or e.g. 192.168.1.0/24, 10.0.20.0/24" });
  const host = h("input", { class: "in", placeholder: "e.g. 192.168.1.20 (add :port if HTTP isn't on 80)", value: localStorage.getItem("nvrHost") || "", autocomplete: "off" });
  const sweep = h("input", { type: "checkbox" }); sweep.checked = true;
  const out = h("div");
  const btn = h("button", { class: "pill primary", icon: "search", onclick: run });
  const intro = h("p", { class: "muted", style: { margin: "0 0 16px" } });
  const scanFields = h("div", {}, h("div", { class: "field" }, h("label", {}, "Networks"), nets),
    h("label", { class: "row", style: { gap: "10px", marginBottom: "6px" } }, h("label", { class: "switch" }, sweep, h("span")), "Also sweep ports (finds cameras with ONVIF turned off)"));
  const nvrFields = h("div", { class: "field" }, h("label", {}, "NVR or Home Hub address"), host);
  const segBtns = {};
  const setMode = (m) => {
    mode = m;
    Object.entries(segBtns).forEach(([k, b]) => b.classList.toggle("on", k === m));
    scanFields.style.display = m === "scan" ? "" : "none";
    nvrFields.style.display = m === "nvr" ? "" : "none";
    intro.textContent = m === "scan"
      ? "Finds cameras with ONVIF discovery and a quick port sweep, then logs in to each to read its model, streams, PTZ and audio. Only devices that look like cameras (RTSP or ONVIF ports) are sent the password. Reolink NVRs found here are listed channel by channel."
      : "Logs in to a Reolink NVR or Home Hub and lists every camera connected to it, with its streams and PTZ. Sentinel records from the NVR's RTSP streams, so the cameras can stay on the NVR's own PoE network. Use the NVR's login.";
    btn.lastChild.textContent = m === "scan" ? "Scan" : "Get cameras";
    out.replaceChildren();
  };
  const seg = h("div", { class: "seg", style: { marginBottom: "16px", maxWidth: "460px" } },
    ...[["scan", "Scan network"], ["nvr", "Reolink NVR / Home Hub"]].map(([k, l]) => (segBtns[k] = h("button", { onclick: () => setMode(k) }, l))));
  btn.append(h("span", {}, ""));
  const m = modal(mode === "nvr" ? "Import from NVR" : "Scan for cameras", h("div", {}, seg, intro,
    nvrFields,
    h("div", { class: "grid2" }, h("div", { class: "field" }, h("label", {}, "Username"), user), h("div", { class: "field" }, h("label", {}, "Password"), pass)),
    scanFields,
    h("div", { class: "actions", style: { marginTop: "10px" } }, btn), out), { width: "980px" });
  setMode(mode);

  async function run() {
    localStorage.setItem("scanUser", user.value);
    if (pass.value.startsWith("{")) localStorage.setItem("scanPassRef", pass.value);  // remember placeholders, never real passwords
    const nvr = mode === "nvr";
    if (nvr && !host.value.trim()) { host.focus(); return; }
    if (nvr) localStorage.setItem("nvrHost", host.value.trim());
    btn.disabled = true;
    fill(out, h("div", { class: "row", style: { gap: "14px", padding: "20px 4px" } }, h("div", { class: "spin", style: { position: "static", margin: 0 } }),
      nvr ? "Reading cameras from the NVR…" : "Scanning… usually 5–20 seconds"));
    let r;
    try {
      r = nvr ? await api("api/discover/nvr", { json: { host: host.value.trim(), username: user.value, password: pass.value } })
        : await api("api/discover", { json: { username: user.value, password: pass.value, subnets: nets.value.split(",").map((x) => x.trim()).filter(Boolean), sweep: sweep.checked } });
    } catch (e) { btn.disabled = false; fill(out, h("div", { class: "test-result", style: { color: "var(--bad)" } }, e.message)); return; }
    btn.disabled = false;
    const fresh = r.cameras.filter((c) => !c.already_added && c.suggested);
    const taken = new Set(Object.keys(SETTINGS.cameras));
    const uniq = (id) => { let x = id, n = 2; while (taken.has(x)) x = `${id}_${n++}`; taken.add(x); return x; };
    fresh.forEach((c) => (c.suggested.id = uniq(c.suggested.id)));
    const rows = r.cameras.map((c) => scanRow(c, () => m.close()));
    const summary = nvr
      ? [r.nvr?.nvr_kind && `Reolink ${r.nvr.nvr_kind}`, r.nvr?.model, r.nvr?.name !== r.nvr?.model && r.nvr?.name, r.nvr?.firmware && `fw ${r.nvr.firmware}`, `${r.seconds}s`].filter(Boolean).join(" · ")
      : `${r.seconds}s · ${r.onvif_responses} ONVIF replies · ${r.hosts_swept} hosts with camera ports · ${r.subnets.join(", ") || "no subnet"}`;
    fill(out, 
      h("div", { class: "row", style: { margin: "18px 0 8px", flexWrap: "wrap" } },
        h("b", {}, r.cameras.length ? `Found ${r.cameras.length} camera${r.cameras.length === 1 ? "" : "s"}` : "No cameras found"),
        h("span", { class: "muted", style: { fontSize: "13px" } }, summary),
        h("div", { class: "spacer" }),
        fresh.length > 1 && h("button", { class: "pill primary sm", icon: "plus", onclick: async (e) => {
          e.currentTarget.disabled = true;
          for (const c of fresh) { if (!c._added) await c._add?.(); }
          note(`Added ${fresh.length} cameras`); } }, `Add all ${fresh.length} new`)),
      nvr && r.nvr?.warning ? h("div", { class: "test-result", style: { color: "var(--warn)", marginBottom: "8px" } }, r.nvr.warning) : false,
      ...(rows.length ? rows : [h("div", { class: "empty" }, nvr ? "The NVR didn't report any cameras." : "Nothing answered. Check the cameras are on this network/VLAN, that ONVIF or RTSP is enabled, or enter the subnet above.")]));
  }
}

function scanRow(c, close) {
  const s = c.streams || {}, main = s.main || {}, sub = s.sub || {};
  const res = (x) => x.width ? `${x.width}×${x.height}${x.fps ? ` · ${x.fps} fps` : ""} · ${(x.codec || "").toUpperCase()}` : null;
  const thumb = h("div", { style: { width: "150px", aspectRatio: "16/9", borderRadius: "10px", background: "#000", flex: "none", overflow: "hidden", display: "grid", placeItems: "center", color: "var(--muted)", fontSize: "12px" } }, c.suggested ? "…" : "");
  const isReolink = /reolink/i.test(c.brand || "");
  const tags = [
    main.width && h("span", { class: "tag", title: "Main stream" }, `Main ${res(main)}`),
    sub.width && h("span", { class: "tag", title: "Sub stream" }, `Sub ${res(sub)}`),
    main.codec === "h265" && h("span", { class: "tag", style: { color: "var(--warn)" }, title: "Recordings play in Safari, or Chrome/Edge with hardware HEVC. Live view works everywhere through go2rtc." }, "H.265"),
    c.ptz && h("span", { class: "tag l-vehicle" }, c.ptz_presets === false ? "PTZ" : "PTZ + presets"),
    c.speaker && c.nvr ? h("span", { class: "tag", style: { color: "var(--warn)" }, title: "Talk-back doesn't pass through the NVR. Add the camera by its own IP for two-way talk." }, "Speaker · not via NVR")
    : c.speaker && (c.backchannel === false || (isReolink && c.backchannel === undefined && !c.doorbell)
      ? h("span", { class: "tag", style: { color: "var(--warn)" }, title: c.talk_note || "This camera doesn't accept audio over RTSP, so talk-back only works in the maker's app. The siren still works." }, "Speaker · app-only talk")
      : h("span", { class: "tag l-package" }, "Two-way talk")),
    c.microphone && h("span", { class: "tag" }, "Audio"),
    c.doorbell && h("span", { class: "tag l-person" }, "Doorbell"),
    c.online === false && h("span", { class: "tag", style: { color: "var(--bad)" } }, "Offline"),
    c.via && h("span", { class: "tag" }, c.via),
    c.dual_lens && h("span", { class: "tag l-vehicle", title: "Shown as one camera: the wide view on top, the zoom lens below" }, "2 lenses"),
    c.already_added && h("span", { class: "tag", style: { color: "var(--good)" } }, "Already added"),
  ].filter(Boolean);
  const name = h("input", { class: "in", value: c.suggested?.name || c.model || c.ip, style: { minHeight: "38px", maxWidth: "260px" } });
  const group = h("input", { class: "in", value: c.suggested?.group || "Default", placeholder: "Group", style: { minHeight: "38px", maxWidth: "130px" } });
  const addBtn = h("button", { class: "pill primary sm", icon: "plus" }, c.adds_lens ? "Add zoom lens" : "Add");
  const add = async () => {
    const cfg = { ...c.suggested, name: name.value.trim() || c.suggested.name, group: group.value.trim() || "Default" };
    addBtn.disabled = true; addBtn.lastChild.textContent = "Adding…";
    try {
      await api(`api/settings/cameras/${cfg.id}`, { method: "PUT", json: cfg });
      c._added = true; addBtn.lastChild.textContent = "Added"; addBtn.classList.remove("primary");
      SETTINGS = await api("api/settings"); S.config = await api("api/config");
    } catch (e) { addBtn.disabled = false; addBtn.lastChild.textContent = "Add"; errToast(e); }
  };
  c._add = add;
  addBtn.onclick = add;
  if (c.suggested) {  // live check + thumbnail from the sub stream
    api("api/test-stream", { json: { url: c.suggested.detect_url } }).then((t) => {
      if (t.ok && t.snapshot) fill(thumb, h("img", { src: `data:image/jpeg;base64,${t.snapshot}`, style: { width: "100%", height: "100%", objectFit: "cover" } }));
      else thumb.textContent = "No picture";
    }).catch(() => (thumb.textContent = "No picture"));
  }
  return h("div", { class: "list-row", style: { alignItems: "flex-start" } }, thumb,
    h("div", { style: { flex: 1, minWidth: 0 } },
      h("div", { class: "row", style: { flexWrap: "wrap", gap: "8px" } }, h("b", { style: { fontSize: "15.5px" } }, c.nvr ? `${c.name} · ${c.model}` : [c.brand, c.model].filter(Boolean).join(" ")),
        h("span", { class: "muted mono", style: { fontSize: "13px" } }, c.nvr ? `${c.ip} · channel ${c.channel + 1}` : c.ip), c.firmware && h("span", { class: "muted", style: { fontSize: "12.5px" } }, `fw ${c.firmware}`)),
      h("div", { class: "row", style: { flexWrap: "wrap", gap: "6px", margin: "8px 0" } }, ...tags),
      c.error ? h("div", { style: { color: "var(--bad)", fontSize: "13.5px" } }, c.error) : !c.suggested && c.online === false ? null : !c.suggested ? h("div", { class: "muted", style: { fontSize: "13.5px" } }, "Found, but its streams couldn't be read. Add it by hand with Add camera.") : null,
      c.warning && h("div", { class: "muted", style: { fontSize: "12.5px" } }, c.warning),
      c.note && h("div", { class: "muted", style: { fontSize: "12.5px" } }, c.note),
      c.suggested && !c.already_added && h("div", { class: "row", style: { flexWrap: "wrap", gap: "8px", marginTop: "6px" } }, name, group, addBtn,
        h("button", { class: "pill sm", onclick: () => { sessionStorage.setItem("prefillCamera", JSON.stringify({ ...c.suggested, name: name.value, group: group.value })); close(); go("#/settings/cameras/new"); } }, "Customize…"))));
}

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");

// ============================================================================ system sections
function DetectionPage(body) {
  sectionPage(body, "Detection", "detector", [
    { group: "Object detector", desc: "Any Ultralytics YOLOv8 / YOLO11 ONNX export. A model trained with a “package” class also does package detection.", subs: [
      { title: "Model", fields: [
        { k: "model", l: "Model file", t: "text" }] },
      { title: "Hardware", fields: [
        { k: "device", l: "Run detection on", t: "select", o: [["auto", "Automatic (Intel GPU if available)"], ["gpu", "Intel GPU"], ["cpu", "CPU"]], h: "The GPU takes the heaviest work off the CPU. Takes effect after a restart; the System page shows which one is in use" },
        { k: "providers", l: "Execution providers", t: "list", h: `In order of preference. Available here: ${SETTINGS.providers.join(", ")}` },
        { k: "threads", l: "CPU threads", t: "number", h: "0 = automatic" }] },
      { title: "Efficiency", fields: [
        { k: "idle_motion_interval", l: "Check motion with nothing tracked every (s)", t: "number", step: "0.1", p: "0.5", h: "Wind in trees or shadows is checked this often instead of every frame. 0 = every frame" }] },
      { title: "Scores", fields: [
        { k: "min_score", l: "Minimum detection score", t: "number", step: "0.01" },
        { k: "threshold", l: "Score to create an event", t: "number", step: "0.01", h: "Median score over the object's first detections" },
        { k: "nms", l: "Overlap (NMS) threshold", t: "number", step: "0.01" }] }] },
  ], { extra: (b) => {
    const tr = deep(SETTINGS.sections.tracking);
    const pk = deep(SETTINGS.sections.packages);
    b.append(sGroup("Tracking", "How an object is followed from frame to frame, and when its event ends.",
      secBlock("Confirming", formField({ k: "min_hits", l: "Detections needed to confirm", t: "number" }, tr)),
      secBlock("Ending events",
        formField({ k: "lost_after", l: "Lost after (s)", t: "number" }, tr),
        formField({ k: "stationary_after", l: "Stationary after (s)", t: "number", h: "Ends the event for parked cars and delivered packages" }, tr),
        formField({ k: "stationary_lost_after", l: "Stationary lost after (s)", t: "number" }, tr),
        formField({ k: "max_event_seconds", l: "Longest event (s)", t: "number" }, tr),
        h("div", { class: "actions" }, h("button", { class: "pill", onclick: () => saveSection("tracking", tr) }, "Save tracking")))));
    b.append(sGroup("Packages", "The standard model has no package class, so a second open-vocabulary model (YOLO-World) looks for the words below on cameras that track “package”. It runs on a timer because packages don't move. A custom model with a package class replaces it automatically.",
      secBlock("Package detection",
        formField({ k: "enabled", l: "Detect packages", t: "bool" }, pk),
        formField({ k: "prompts", l: "What to look for", t: "list", h: "Changing these needs the model rebuilt: FORCE_PACKAGES=1 /opt/sentinel/tools/get_models.sh" }, pk),
        formField({ k: "model", l: "Model file", t: "text" }, pk)),
      secBlock("Timing",
        formField({ k: "interval", l: "Check every (s)", t: "number", h: "When nothing is moving" }, pk),
        formField({ k: "motion_interval", l: "Check every (s) during motion", t: "number", h: "Catches a delivery as it happens" }, pk),
        formField({ k: "after_motion", l: "Also check once motion stops, after (s)", t: "number", h: "When a parcel has just been left. 0 = off" }, pk),
        formField({ k: "gone_after", l: "Picked up after unseen for (s)", t: "number" }, pk)),
      secBlock("Scores & events",
        formField({ k: "min_score", l: "Minimum score", t: "number", step: "0.01" }, pk),
        formField({ k: "threshold", l: "Score to create an event", t: "number", step: "0.01", h: "Open-vocabulary scores run lower than YOLO's: 0.2–0.35" }, pk),
        formField({ k: "notify_removed", l: "“Package picked up” events", t: "bool", h: "Also sends a notification" }, pk),
        h("div", { class: "actions" }, h("button", { class: "pill", onclick: () => saveSection("packages", pk) }, "Save package detection")))));
  } });
}
function RecordingPage(body) {
  sectionPage(body, "Recording & storage", "storage", [
    { group: "Storage", desc: "Where footage goes and how long it's kept. Each camera can override how long its footage is kept.", subs: [
      { title: "Disk", fields: [
        { k: "path", l: "Storage folder", t: "text" },
        { k: "min_free_gb", l: "Always keep free (GB)", t: "number", p: "50", h: "When free space drops below this, the oldest footage is overwritten" }] },
      { title: "Retention", fields: [
        { k: "retain_days", l: "Keep 24/7 footage (days)", t: "number", p: "0", h: "0 = as long as possible: record until the disk is full, then overwrite the oldest" },
        { k: "event_retain_days", l: "Keep events (days)", t: "number", p: "30", h: "0 = forever. Favourites are always kept" }] }] },
    { group: "Clips", desc: "How recordings are cut, and how much is kept around each event.", subs: [
      { title: "Segments", fields: [{ k: "segment_seconds", l: "Segment length (s)", t: "number", p: "10" }] },
      { title: "Event clips", fields: [
        { k: "pre_capture", l: "Before the event (s)", t: "number", p: "5" }, { k: "post_capture", l: "After the event (s)", t: "number", p: "5" }] },
      { title: "Event pictures", fields: [
        { k: "hires_snapshots", l: "Full-resolution pictures", t: "bool", h: "Grabs a frame from each camera's main stream for event pictures. Leave off with a Reolink NVR: every grab opens a 4K stream on it, and frequent grabs can make it stop responding." }] }] },
  ], { extra: (b) => {
    const ff = deep(SETTINGS.sections.ffmpeg);
    b.append(sGroup("Decoding", "How video is read from the cameras.",
      secBlock("Hardware decoding", h("p", {}, "For an Intel iGPU passed into the LXC: -hwaccel, vaapi, -hwaccel_device, /dev/dri/renderD128"),
        formField({ k: "hwaccel_args", l: "FFmpeg hwaccel args", t: "list" }, ff)),
      secBlock("Network", formField({ k: "rtsp_transport", l: "RTSP transport", t: "select", o: [["tcp", "TCP (reliable)"], ["udp", "UDP"]] }, ff),
        h("div", { class: "actions" }, h("button", { class: "pill", onclick: () => saveSection("ffmpeg", ff) }, "Save decoding")))));
  } });
}
function LivePage(body) {
  sectionPage(body, "Live view & talk", "go2rtc", [
    { group: "Live server", desc: "The bundled go2rtc server: low-latency WebRTC/MSE live view, H.265 support and two-way audio.", subs: [
      { title: "go2rtc", fields: [
        { k: "enabled", l: "Use go2rtc", t: "bool" },
        { k: "restream", l: "Restream to recorder & detector", t: "bool", h: "One connection per camera stream. Reolink cameras handle this much better" },
        { k: "share_rtsp", l: "Share streams on the network", t: "bool", h: "Lets Home Assistant (the Sentinel integration) and other players open the restreams on the RTSP port, with a password. Off: only this server can" },
        { k: "path", l: "Program path", t: "text", p: "/opt/sentinel/bin/go2rtc" }] }] },
    { group: "Network", desc: "Talking needs HTTPS in browsers, for microphone permission.", subs: [
      { title: "Local ports", fields: [
        { k: "api_port", l: "API port", t: "number", h: "Only reachable from this server" }, { k: "rtsp_port", l: "RTSP restream port", t: "number", h: "Only reachable from this server unless streams are shared" }] },
      { title: "WebRTC", fields: [
        { k: "webrtc_port", l: "WebRTC port (TCP+UDP)", t: "number", h: "Open this on the LXC for talk and WebRTC" },
        { k: "candidates", l: "WebRTC candidates", t: "list", p: "192.168.1.20:8555, stun:8555", h: "Add the LXC's LAN IP; add your public IP or hostname for talk away from home" }] }] },
  ]);
}
function AIPage(body) {
  const draft = deep(SETTINGS.sections.ai);
  body.append(h("h1", {}, "AI"));
  const provOpts = [["none", "Off"], ["ollama", "Ollama (local)"], ["openai", "OpenAI / compatible"], ["anthropic", "Anthropic Claude"], ["gemini", "Google Gemini"]];
  const hints = { describe: { ollama: "qwen2.5vl:7b, llava, gemma3", openai: "gpt-4.1-mini", anthropic: "claude-haiku-5-5", gemini: "gemini-2.5-flash" },
    embed: { ollama: "nomic-embed-text", openai: "text-embedding-3-small", gemini: "gemini-embedding-001" },
    query: { ollama: "qwen2.5:7b, llama3.1", openai: "gpt-4.1-mini", anthropic: "claude-haiku-5-5", gemini: "gemini-2.5-flash" } };
  const test = (task) => h("button", { class: "pill sm", onclick: async (e) => {
    const t = draft[task]; if (!t?.provider || t.provider === "none") return errToast(new Error("Pick a provider first"));
    const b = e.currentTarget; b.disabled = true;
    const r = await api("api/ai/test", { json: { provider: t.provider, model: t.model, conf: draft.providers[t.provider], kind: task === "embed" ? "embed" : "chat" } }).catch((x) => ({ ok: false, error: x.message }));
    b.disabled = false; r.ok ? note("Works", r.result) : errToast(new Error(r.error));
  } }, "Test");
  const taskBlock = (task, heading, desc) => {
    const box = h("div");
    const draw = () => fill(box, h("div", { class: "grid2" },
      formField({ k: `${task}.provider`, l: "Provider", t: "select", o: task === "embed" ? provOpts.filter(([v]) => v !== "anthropic") : provOpts }, draft, draw),
      formField({ k: `${task}.model`, l: "Model", t: "text", p: hints[task][draft[task]?.provider] || "" }, draft)), h("div", { class: "actions" }, test(task)));
    draw();
    return secBlock(heading, h("p", {}, desc), box);
  };
  body.append(sGroup("General", null, secBlock("AI features", formField({ k: "enabled", l: "Enable AI features", t: "bool", h: "Descriptions are written when an event ends; searches work on everything described." }, draft))),
    sGroup("Describing events", "Writes a sentence about each event's snapshot: clothing, colours, vehicles, what's happening.",
      taskBlock("describe", "Vision model", "Looks at the snapshot."),
      secBlock("What to describe", formField({ k: "describe.labels", l: "Describe these objects", t: "multi", o: optLabels }, draft),
        formField({ k: "describe.prompt", l: "Custom prompt", t: "textarea", p: "Placeholders: {camera} {label} {who}", h: "Optional" }, draft))),
    sGroup("Search", "Powers AI search across your events.",
      taskBlock("embed", "Meaning search (embeddings)", "So “someone in a red hoodie” finds “a man wearing a red sweatshirt”. Claude has no embeddings API, so pick another provider here, or Off for keyword search."),
      taskBlock("query", "Understanding questions", "Turns “white truck in the driveway last night” into camera, object and time filters.")),
    sGroup("Providers", "Keys are stored in config.yml. Use {PLACEHOLDER} to keep them in /etc/sentinel/sentinel.env instead.",
      secBlock("Local", formField({ k: "providers.ollama.url", l: "Ollama URL", t: "text", p: "http://192.168.1.20:11434" }, draft),
        formField({ k: "providers.openai.url", l: "OpenAI-compatible base URL", t: "text", p: "https://api.openai.com/v1", h: "Also LM Studio, vLLM, OpenRouter, LocalAI" }, draft)),
      secBlock("Cloud keys", formField({ k: "providers.openai.api_key", l: "OpenAI API key", t: "password" }, draft), formField({ k: "providers.anthropic.api_key", l: "Anthropic API key", t: "password" }, draft),
        formField({ k: "providers.gemini.api_key", l: "Gemini API key", t: "password" }, draft))),
    sGroup("Maintenance", null, secBlock("Existing events", h("p", {}, "Describe events from before AI was switched on."), h("div", { class: "actions" },
      ...[24, 168].map((hrs) => h("button", { class: "pill", onclick: () => api("api/ai/backfill", { json: { hours: hrs } }).then((r) => note(`Queued ${r.queued} events`)).catch(errToast) }, `Last ${hrs === 24 ? "24 hours" : "7 days"}`))))),
    h("div", { class: "actions", style: { padding: "0 12px" } }, h("button", { class: "pill primary", icon: "check", onclick: () => saveSection("ai", draft) }, "Save changes")));
}
function FacesPage(body) {
  const fd = sectionPage(body, "Faces & plates", "faces", [
    { group: "Faces", desc: "Runs on person events. Name people on the Faces page.", subs: [
      { title: "Recognition", fields: [
        { k: "enabled", l: "Recognise faces", t: "bool" }, { k: "threshold", l: "Match threshold", t: "number", step: "0.01", h: "Higher is stricter (0.36–0.5)" },
        { k: "min_face_px", l: "Smallest face (px)", t: "number" }] },
      { title: "Models", fields: [{ k: "detector_model", l: "Detector model", t: "text" }, { k: "recognizer_model", l: "Recogniser model", t: "text" }] }] },
  ], { extra: (b) => {
    const pl = deep(SETTINGS.sections.plates);
    const known = h("textarea", { class: "in", placeholder: "ABC1234 = Tim's truck" }, Object.entries(pl.known || {}).map(([k, v]) => `${k} = ${v}`).join("\n"));
    b.append(sGroup("Licence plates", "Needs fast-plate-ocr installed in Sentinel's venv and a YOLO plate-detector ONNX.",
      secBlock("Reading", formField({ k: "enabled", l: "Read plates", t: "bool" }, pl), formField({ k: "min_score", l: "Minimum plate score", t: "number", step: "0.01" }, pl)),
      secBlock("Models", formField({ k: "detector_model", l: "Plate detector model", t: "text" }, pl), formField({ k: "ocr_model", l: "OCR model", t: "text" }, pl)),
      secBlock("Known plates", h("div", { class: "field" }, h("label", {}, "Plates"), known, h("div", { class: "help" }, "One per line: PLATE = name")),
        h("div", { class: "actions" }, h("button", { class: "pill", onclick: () => {
          pl.known = Object.fromEntries(known.value.split("\n").map((l) => l.split("=").map((x) => x.trim())).filter((x) => x[0] && x[1]));
          saveSection("plates", pl);
        } }, "Save plates")))));
  } });
}
// ============================================================================ plugins: Reolink
function ReolinkPluginPage(body) {
  const all = deep(SETTINGS.sections.plugins || {});
  const d = all.reolink = { enabled: true, backend: "direct", ha_url: "", ha_token: "", map: {}, ...(all.reolink || {}) };
  d.map = d.map || {};
  body.append(h("div", { class: "s-head" }, h("h1", {}, "Reolink"), h("span", { class: "s-badge" }, "Plugin")),
    h("p", { class: "s-desc" }, "Every control each Reolink camera reports: lights, sirens, doorbell, chime, PTZ, image, detection and more, per camera. Live video and recording don't use the plugin: they always come straight from the cameras over RTSP."));
  const paneHA = h("div", {});
  const paneDirect = h("div", {});
  const connBox = h("div", {});
  const mapBox = h("div", {});
  const result = h("div", { class: "muted", style: { fontSize: "13px" } });
  let last = null;
  const card = (val, title, desc) => h("label", { class: "u-role" + (d.backend === val ? " on" : "") },
    h("input", { type: "radio", name: "rl-backend", checked: d.backend === val, onchange: () => { d.backend = val; draw(); } }),
    h("div", {}, h("b", {}, title), h("span", {}, desc)));
  const backendBox = h("div", { class: "u-roles" });
  const urlIn = h("input", { class: "in", value: d.ha_url || "", placeholder: "http://192.168.1.10:8123", oninput: (e) => { d.ha_url = e.target.value.trim(); } });
  const tokIn = h("input", { class: "in", type: "password", value: d.ha_token || "", placeholder: "Long-lived access token", autocomplete: "off", oninput: (e) => { d.ha_token = e.target.value.trim(); } });
  const ROLE_ICON = { floodlight: "bulb", siren: "siren", ir: "ir", status_led: "rec", preset: "joystick" };
  const bad = (st) => /unavailable|unknown/.test(st || "");
  const lbl = (r) => ({ ir: "Infrared", status_led: "Status light", preset: "PTZ presets" })[r] || last.labels[r];
  const short = (e) => (e || "").split(".").slice(1).join(".").replace(/_/g, " ");
  // One card per camera: which Home Assistant device it is, and what that device can do.
  const GROUP_IC = { Lights: "bulb", Sound: "speaker", Doorbell: "bell", Chime: "bell", PTZ: "joystick", Image: "moon", Detection: "person",
    "Recording & alerts": "rec", Device: "cpu", Status: "pulse", Other: "sliders" };
  function drawMap() {
    if (!last) { fill(mapBox, h("div", { class: "s-sec" }, h("div", { class: "s-card" }, h("p", {}, "Press “Check connection” to match your cameras to their Home Assistant devices.")))); return; }
    fill(mapBox, ...last.cameras.map((c) => {
      const pinned = (d.map[c.id] || {}).device;
      const st = !c.device && !c.count ? ["bad", "No device"] : c.unavailable === c.count && c.count ? ["bad", "Unavailable"] : c.unavailable ? ["warn", `${c.unavailable} unavailable`] : ["ok", `${c.count} controls`];
      return h("div", { class: "s-sec rl-cam" },
        h("div", { class: "s-sec-head rl-head" }, h("h6", {}, c.name), h("span", { class: `rl-st ${st[0]}` }, st[1])),
        h("div", { class: "s-card rl-dev" },
          h("button", { type: "button", class: "rl-devbtn", onclick: (e) => pickDevice(e.currentTarget, c) },
            h("span", { class: "rl-ic", html: icon("cctv") }),
            h("span", { class: "rl-txt" }, h("b", {}, c.device ? c.device.name : "No matching device", pinned && h("i", { class: "rl-pin" }, "Manual")),
              h("span", {}, c.device ? [c.device.model, ...c.subs.map((x) => `+ ${x}`)].filter(Boolean).join(" · ") : last.grouped ? "Choose which Home Assistant device this camera is" : "Home Assistant didn't list devices; matched by entity names")),
            h("span", { class: "rl-chg" }, "Change")),
          c.groups.length ? h("div", { class: "rl-groups" }, ...c.groups.map((g) => h("span", { class: "rl-g" + (g.down === g.n ? " down" : ""), title: g.down ? `${g.down} unavailable` : "" },
            iconEl(GROUP_IC[g.name] || "sliders", "ic sm"), g.name, h("em", {}, g.n)))) : null));
    }), h("div", { class: "help", style: { padding: "2px 2px 6px" } }, "Each camera gets exactly what its own Home Assistant device offers, so a doorbell has doorbell controls and a PTZ camera has PTZ controls. Cameras are matched to devices by name; use Change if a name differs, then Save."));
  }
  function pickDevice(anchor, c) {
    const pinned = (d.map[c.id] || {}).device;
    const set = (v) => {
      d.map[c.id] = { ...(d.map[c.id] || {}) };
      if (v === undefined) delete d.map[c.id].device; else d.map[c.id].device = v;
      if (!Object.keys(d.map[c.id]).length) delete d.map[c.id];
      p.remove(); check();
    };
    const item = (label, sub, on, fn) => h("button", { type: "button", class: on ? "on" : "", onclick: fn },
      iconEl(on ? "check" : "minus", "ic sm" + (on ? "" : " ghost")), h("span", { class: "rl-mi" }, h("b", {}, label), sub && h("span", {}, sub)));
    const p = popover(anchor, h("div", {},
      h("div", { class: "ph" }, `${c.name} is…`),
      item("Automatic", "The device named like the camera", !pinned, () => set(undefined)),
      h("div", { class: "rl-sep" }),
      h("div", { class: "rl-list" }, ...(last.devices || []).map((dv) => item(dv.name, `${dv.model || "Reolink"} · ${dv.count} entities`, pinned === dv.id || pinned === dv.name, () => set(dv.id))),
        !(last.devices || []).length && h("div", { class: "muted", style: { padding: "10px 12px", fontSize: "13px" } }, "Home Assistant didn't list any Reolink devices"))), "menu rl-menu");
  }
  async function check() {
    result.textContent = "Connecting…"; result.style.color = "";
    try {
      last = await api("api/plugins/reolink/ha-test", { json: { ha_url: d.ha_url, ha_token: d.ha_token, map: d.map } });
      const matched = last.cameras.filter((c) => c.device).length, total = last.cameras.reduce((n, c) => n + c.count, 0);
      const down = last.cameras.reduce((n, c) => n + c.unavailable, 0);
      result.style.color = down || matched < last.cameras.length ? "var(--warn)" : "var(--good)";
      result.textContent = `Connected to Home Assistant ${last.ha.version || ""}. ${matched} of ${last.cameras.length} cameras matched to a device, ${total} controls in all` + (down ? `; ${down} are unavailable right now.` : ".");
    } catch (e) { last = null; result.style.color = "var(--bad)"; result.textContent = e.message; }
    drawMap();
  }
  // Sentinel's shared connections to each Reolink NVR / camera (one per device).
  const ST = { ok: ["ok", "Connected"], starting: ["off", "Connecting"], degraded: ["warn", "Web API not working"], down: ["bad", "Not reachable"], auth: ["bad", "Login rejected"] };
  const ago = (t) => !t ? "" : fmtShortAgo(t) + " ago";
  async function loadConns() {
    let r;
    try { r = await api("api/plugins/reolink/devices"); } catch (e) { fill(connBox, h("div", { class: "s-card" }, h("p", { class: "muted" }, e.message))); return; }
    if (!r.available) { fill(connBox, h("div", { class: "s-card" }, h("p", {}, "Reolink support isn't installed (reolink_aio). Update Sentinel."))); return; }
    if (!r.devices.length) { fill(connBox, h("div", { class: "s-card" }, h("p", { class: "muted" }, "No connections yet. Sentinel connects to each NVR a few seconds after it starts."))); return; }
    fill(connBox, ...r.devices.map((dv) => {
      const st = ST[dv.state] || ["off", dv.state];
      const facts = [dv.model, dv.firmware && `firmware ${dv.firmware}`, dv.baichuan_only && "Reolink protocol only"].filter(Boolean).join(" · ");
      const push = dv.events ? (dv.events_active === false ? "Push events: waiting for the first one" : `Push events: on${dv.last_push ? `, last ${ago(dv.last_push)}` : ""}`) : "Push events: off (state is read every 30 s instead)";
      return h("div", { class: "s-sec rl-cam" },
        h("div", { class: "s-sec-head rl-head" }, h("h6", {}, `${dv.name || dv.host}`, h("span", { class: "muted", style: { fontWeight: 400, marginLeft: "8px" } }, dv.host)),
          h("span", { class: `rl-st ${st[0]}` }, st[1])),
        h("div", { class: "s-card" },
          facts && h("p", { class: "muted", style: { margin: "0 0 6px" } }, facts),
          h("p", { style: { margin: "0 0 6px" } }, push),
          dv.error && h("p", { style: { margin: "0 0 6px", color: "var(--bad)" } }, dv.error),
          dv.cameras?.length ? h("p", { class: "muted", style: { margin: 0 } }, "Used by: " + dv.cameras.map((c) => `${c.name} (channel ${c.channel + 1})`).join(", ")) : null));
    }), h("div", { class: "help", style: { padding: "2px 2px 6px" } }, "One login per NVR, shared by controls, PTZ, talk and chimes. The NVR pushes doorbell presses, detections and setting changes, so Sentinel doesn't have to keep asking its web server."));
  }
  function draw() {
    fill(backendBox, card("direct", "Directly", "Sentinel asks each camera (or the NVR) what it can do and shows every control it reports, per camera. One shared connection per NVR; doorbell presses and changes are pushed by the NVR."),
      card("home_assistant", "Through Home Assistant", "Uses Home Assistant's Reolink integration, so only Home Assistant talks to the NVR. Each camera gets every control its own Home Assistant device has."));
    paneHA.hidden = d.backend !== "home_assistant";
    paneDirect.hidden = d.backend === "home_assistant";
  }
  fill(paneHA,
    sGroup("Home Assistant", "Where Home Assistant is, and a long-lived access token (your HA profile → Security → Long-lived access tokens).",
      secBlock("Connection",
        h("div", { class: "field" }, h("label", {}, "Address"), urlIn, h("div", { class: "help" }, "Including the port, usually 8123")),
        h("div", { class: "field" }, h("label", {}, "Access token"), tokIn, h("div", { class: "help" }, "Tip: put it in sentinel.env as HA_TOKEN=… and enter {HA_TOKEN} here")),
        h("div", { class: "field" }, h("label", {}, "Check"), h("div", { class: "row", style: { gap: "12px", flexWrap: "wrap" } }, h("button", { class: "pill sm", type: "button", onclick: check }, "Check connection"), result))),
    ),
    sGroup("Cameras", "Which Home Assistant controls belong to each camera.", mapBox));
  fill(paneDirect, sGroup("Connections", "Sentinel's connection to each NVR or camera.", connBox,
    h("div", { class: "actions", style: { padding: "4px 0" } }, h("button", { class: "pill sm", type: "button", icon: "refresh", onclick: loadConns }, "Refresh"))));
  const en = h("input", { type: "checkbox", checked: d.enabled !== false, onchange: (e) => { d.enabled = e.target.checked; } });
  body.append(
    sGroup("Plugin", null, secBlock("Status", h("div", { class: "field inline" }, h("div", {}, h("label", {}, "Reolink controls"), h("div", { class: "help" }, "Turned off, Sentinel doesn't show or use any Reolink controls")), h("label", { class: "switch" }, en, h("span"))))),
    sGroup("Control", "How Sentinel turns lights, sirens and presets on and off.", secBlock("Talk to Reolink", backendBox)),
    paneHA, paneDirect,
    sGroup("Recovery", "Reolink cameras sometimes hang: no video, and their web page answers with an error. Sentinel can reboot them over Reolink's own protocol, which still works then. Never an NVR, at most once an hour per camera.",
      secBlock("Hung cameras",
        h("div", { class: "field inline" }, h("div", {}, h("label", {}, "Reboot a camera that stops sending video"), h("div", { class: "help" }, "Cameras behind an NVR are left alone")),
          h("label", { class: "switch" }, h("input", { type: "checkbox", checked: d.auto_reboot !== false, onchange: (e) => { d.auto_reboot = e.target.checked; } }), h("span"))),
        h("div", { class: "field" }, h("label", {}, "After (minutes without video)"),
          h("input", { type: "number", min: "1", step: "1", placeholder: "5", value: d.reboot_after ?? "", oninput: (e) => { d.reboot_after = e.target.value === "" ? null : Number(e.target.value); } })))),
    h("div", { class: "actions", style: { padding: "8px 0 28px" } }, h("button", { class: "pill primary", onclick: () => saveSection("plugins", all) }, "Save plugin settings")));
  draw(); drawMap(); loadConns();
  if (d.backend === "home_assistant" && d.ha_url) check();
}

function MqttPage(body) {
  sectionPage(body, "MQTT & Home Assistant", "mqtt", [
    { group: "Broker", desc: "Use the same broker as Home Assistant (e.g. the Mosquitto add-on). Devices appear automatically under MQTT.", subs: [
      { title: "Connection", fields: [{ k: "enabled", l: "Connect to MQTT", t: "bool" }, { k: "host", l: "Host", t: "text" }, { k: "port", l: "Port", t: "number" }] },
      { title: "Login", fields: [{ k: "username", l: "Username", t: "text" }, { k: "password", l: "Password", t: "password" }] }] },
    { group: "Topics", desc: "Change these only if you run more than one Sentinel on the same broker.", subs: [
      { title: "Naming", fields: [{ k: "topic_prefix", l: "Topic prefix", t: "text" }, { k: "discovery_prefix", l: "Discovery prefix", t: "text" }, { k: "client_id", l: "Client ID", t: "text" }] }] },
    { group: "Home Assistant", desc: "The Home Assistant button in the dock opens this address. Left empty, it uses the Reolink plugin's Home Assistant address.", subs: [
      { title: "Web address", fields: [{ k: "ha_url", l: "Home Assistant address", t: "text", p: "http://homeassistant.local:8123", h: "Including http:// and the port" }] }] },
    { group: "Reolink", desc: "Home Assistant's own Reolink integration already has your cameras' lights, sirens and presets.", subs: [
      { title: "Reolink controls", fields: [{ k: "reolink_controls", l: "Mirror Reolink controls to Home Assistant", t: "bool",
        h: "Off unless you don't use Home Assistant's Reolink integration. Sentinel would read every camera's settings from the NVR every 5 minutes, and Reolink NVRs struggle with that." }] }] },
  ]);
}
// ============================================================================ network & remote access
function NetworkPage(body) {
  const draft = sectionPage(body, "Network & remote access", "server", [
    { group: "Ports", desc: "Sentinel answers on two ports. Keep the HTTP port on your home network; give the outside world only the HTTPS one, through a reverse proxy.", subs: [
      { title: "Listening", fields: [
        { k: "port", l: "HTTP port", t: "number", step: 1, h: "Plain, unencrypted. Fine at home; never forward it from your router." },
        { k: "https_port", l: "HTTPS port", t: "number", step: 1, h: "Encrypted. This is the port to point a reverse proxy at. 0 turns it off." }] }] },
    { group: "Reverse proxy", desc: "A reverse proxy (Nginx Proxy Manager, Caddy, Traefik, a Cloudflare tunnel…) passes on the real visitor's address and whether they used HTTPS. Sentinel only believes that from the addresses listed here, so nobody else can fake it.", subs: [
      { title: "Trusted proxies", fields: [
        { k: "trusted_proxies", l: "Proxy addresses", t: "list", p: "127.0.0.1, ::1, 192.168.1.10",
          h: "Your proxy's IP address, or a range like 192.168.1.0/24, separated by commas. Keep 127.0.0.1 and ::1 if the proxy or a Cloudflare tunnel runs on this same machine." }] }] },
    { group: "Certificate", desc: "Left empty, Sentinel makes its own certificate for the HTTPS port. That's fine behind a reverse proxy: the proxy shows visitors its own trusted certificate.", subs: [
      { title: "Your own certificate (optional)", fields: [
        { k: "tls_cert", l: "Certificate file", t: "text", p: "Not set: Sentinel's own", h: "Full path on the Sentinel machine, e.g. /etc/sentinel/tls/fullchain.pem" },
        { k: "tls_key", l: "Key file", t: "text", p: "Not set: Sentinel's own", h: "Full path on the Sentinel machine, e.g. /etc/sentinel/tls/privkey.pem" }] }] },
  ], { note: "Sentinel restarts to apply these" });
  if (typeof draft.trusted_proxies === "string") draft.trusted_proxies = draft.trusted_proxies.split(",").map((x) => x.trim()).filter(Boolean);

  // How this page reached Sentinel: the quickest way to check a proxy is set up right.
  const out = h("div", { style: { display: "contents" } }, h("div", { class: "muted" }, "Checking…"));
  const line = (label, value, bad) => h("div", { class: "field" }, h("label", {}, label), h("div", { style: { paddingTop: "6px", color: bad ? "var(--bad)" : "" } }, value));
  const check = async () => {
    let c;
    try { c = await api("api/system/connection"); } catch (e) { fill(out, h("div", { class: "muted" }, e.message)); return; }
    const rows = [
      line("This page", `${c.scheme === "https" ? "HTTPS (encrypted)" : "HTTP (not encrypted)"} · ${c.host || ""}`),
      line("Reached Sentinel", c.via_proxy ? `Through the trusted proxy at ${c.via_proxy}` : "Directly"),
      line("Your address, as Sentinel sees it", c.client || "unknown"),
    ];
    if (c.untrusted_forwarding) rows.push(line("Proxy not trusted",
      `This request carries reverse-proxy headers but came from ${c.client}, which isn't in Proxy addresses. If that's your proxy, add ${c.client} above and save.`, true));
    else if (c.via_proxy && c.scheme !== "https") rows.push(line("Proxy says HTTP",
      "The proxy reports a plain HTTP visit. Turn on HTTPS (Force SSL / a certificate) on the proxy for this address.", true));
    fill(out, ...rows);
  };
  const how = h("ol", { style: { marginTop: "4px", marginBottom: "8px", paddingLeft: "20px", lineHeight: "1.6" } },
    h("li", {}, "On your proxy, add a host for your Sentinel address with a real certificate (e.g. Let's Encrypt)."),
    h("li", {}, `Forward it to https://<this machine's IP>:${draft.https_port || 5443}. The certificate on that hop is Sentinel's own, so tell the proxy not to verify it: in Nginx Proxy Manager just choose scheme "https"; in Caddy add tls_insecure_skip_verify; in Traefik insecureSkipVerify.`),
    h("li", {}, "Turn on websocket support (live view, talk and live updates use websockets)."),
    h("li", {}, "Add the proxy's IP address under Proxy addresses above, then open Sentinel through the proxy: This connection should say HTTPS, through the trusted proxy."),
    h("li", {}, "On your router, forward port 443 to the proxy, never to Sentinel's ports directly."));
  // Put the check and the how-to above the save bar.
  const bar = $(":scope > .s-save", body);
  body.insertBefore(sGroup("Check", "Open this page through your proxy to see what Sentinel receives.",
    secBlock("This connection", out, h("div", { class: "actions" }, h("button", { class: "pill", icon: "refresh", onclick: check }, "Check again"))),
    secBlock("Setting up a reverse proxy", how)), bar);
  check();
}

function BackupPage(body) {
  const file = h("input", { type: "file", accept: ".zip", hidden: true, onchange: async (e) => {
    const f = e.target.files[0]; if (!f) return;
    if (!(await confirmBox("Restore this backup? Your current configuration is replaced (the old one is kept as config.yml.bak).", "Restore"))) return;
    const fd = new FormData(); fd.append("file", f);
    try { await api("api/backup", { method: "POST", body: fd }); await waitRestart(); } catch (ex) { errToast(ex); }
  } });
  body.append(h("h1", {}, "Backup"),
    sGroup("Backup & restore", "Configuration, zones, dashboards, theme and face library. Recordings aren't included.",
      secBlock("Backup", h("div", { class: "actions" }, h("a", { class: "pill primary", icon: "download", href: "api/backup" }, "Download backup"))),
      secBlock("Restore", h("p", {}, "Upload a backup zip from Sentinel. Your current configuration is kept as config.yml.bak."), h("div", { class: "actions" }, file, h("button", { class: "pill", icon: "upload", onclick: () => file.click() }, "Restore from file")))),
    sGroup("Service", null,
      secBlock("Restart", h("p", {}, "Restarts all camera, detection and live processes."), h("div", { class: "actions" },
        h("button", { class: "pill", icon: "power", onclick: async () => { if (await confirmBox("Restart Sentinel now?", "Restart")) { await api("api/system/restart", { method: "POST" }); await waitRestart(); } } }, "Restart Sentinel")))));
}

// ============================================================================ updates
function UpdatesPage(body) {
  body.append(h("h1", {}, "Updates"));
  const box = h("div", {}, h("div", { class: "empty" }, "Checking for updates…"));
  body.append(box);
  const ago = (t) => { if (!t) return "never"; const s = Math.max(0, Date.now() / 1000 - t); return s < 60 ? "just now" : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : new Date(t * 1000).toLocaleString(); };
  const kv = (label, value) => h("div", { class: "field" }, h("label", {}, label), h("div", { style: { paddingTop: "8px" } }, value));
  async function draw(refresh) {
    const u = await checkUpdate(refresh);
    if (!body.isConnected) return;
    if (!u) { fill(box, h("div", { class: "empty" }, "Couldn't ask Sentinel about updates.")); return; }
    const avail = u.available && u.latest;
    const status = u.error ? h("span", { style: { color: "var(--bad)" } }, u.error)
      : avail ? h("b", { style: { color: "var(--accent)" } }, `v${u.latest} is available`) : h("span", {}, "You're up to date");
    const checkBtn = h("button", { class: "pill", icon: "search", onclick: async () => { checkBtn.disabled = true; checkBtn.textContent = "Checking…"; await draw(true); } }, "Check now");
    const installBtn = avail && u.can_install ? h("button", { class: "pill primary", icon: "download", onclick: () => runUpdate(u.latest) }, `Update to v${u.latest}`) : null;
    const cmd = `bash -c "$(curl -fsSL https://raw.githubusercontent.com/${u.repo}/${u.branch}/ct/sentinel.sh)" -- --update <ctid>`;
    const last = u.status && u.status.state && u.status.state !== "idle" ? u.status : null;
    fill(box,
      // In the phone app, don't name where Sentinel is published.
      sGroup("Sentinel", EMBED ? "Sentinel checks for a new version every 6 hours." : `Sentinel checks GitHub (${u.repo}, ${u.branch} branch) every 6 hours and tells you in the top bar when a new version is out.`,
        secBlock("Version",
          kv("Installed", `v${u.current}`),
          kv("Latest", u.latest ? `v${u.latest}` : "—"),
          kv("Status", status),
          kv("Last checked", ago(u.checked)),
          !u.can_install && avail ? (EMBED ? h("p", {}, `This install can't update itself: ${u.cannot_install_reason} Update it from Sentinel in a browser.`)
            : h("p", {}, `This install can't update itself: ${u.cannot_install_reason} Run this on the Proxmox host instead: `, h("code", {}, cmd))) : null,
          h("div", { class: "actions" }, checkBtn, installBtn)),
        avail && u.notes ? secBlock("What's new", h("pre", { class: "upd-notes" }, u.notes)) : null,
        last ? secBlock("Last update", kv("Result", last.state === "done" ? `Updated to v${last.target}` : last.state === "failed" ? h("span", { style: { color: "var(--bad)" } }, last.step) : last.step || last.state),
          kv("When", ago(last.finished || last.started))) : null));
  }
  draw(false);
}

// ============================================================================ logs
function LogsPage(body) {
  body.append(h("div", { class: "s-head" }, h("h1", {}, "Logs"), h("div", { class: "spacer" }),
    h("a", { class: "pill sm", href: "api/logs/download", download: "" }, iconEl("download", "ic sm"), "Download")));
  let level = "", source = "", q = "", follow = true, lastId = 0, timer = null, rows = [];
  const counts = { WARNING: h("span", { class: "lc warn" }), ERROR: h("span", { class: "lc bad" }) };
  const lvBtns = [["", "All"], ["=INFO", "Info"], ["WARNING", "Warnings", counts.WARNING], ["ERROR", "Errors", counts.ERROR]].map(([v, l, c]) =>
    h("button", { class: v === level ? "on" : "", onclick: (e) => { level = v; lvBtns.forEach((b) => b.classList.toggle("on", b === e.currentTarget)); reload(); } }, l, c ? " " : null, c));
  const srcSel = h("select", { class: "in", onchange: () => { source = srcSel.value; reload(); } }, h("option", { value: "" }, "All sources"));
  const qIn = h("input", { class: "in", placeholder: "Search messages", oninput: debounce(() => { q = qIn.value.trim(); reload(); }, 250) });
  const followDot = h("i", { class: "live-dot" });
  const followLbl = h("span", {}, "Following live");
  const pauseBtn = h("button", { class: "pill sm", onclick: () => { follow = !follow; pauseBtn.textContent = follow ? "Pause" : "Resume";
    followLbl.textContent = follow ? "Following live" : "Paused"; followDot.classList.toggle("off", !follow); if (follow) poll(); } }, "Pause");
  body.append(h("div", { class: "s-tools wrap" }, h("div", { class: "s-filter" }, iconEl("search", "ic sm"), qIn),
    h("div", { class: "seg s-seg" }, ...lvBtns), srcSel, h("div", { class: "spacer" }), h("span", { class: "row muted", style: { gap: "8px" } }, followDot, followLbl), pauseBtn));
  const list = h("div", { class: "log-list" });
  body.append(h("div", { class: "log-box" }, h("div", { class: "log-head" }, h("span", {}, "Time"), h("span", {}, "Level"), h("span", {}, "Source"), h("span", {}, "Message")), list));
  const fmt = (ts) => { const d = new Date(ts * 1000); return d.toLocaleTimeString([], { hour12: false }) + "." + String(d.getMilliseconds()).padStart(3, "0"); };
  const row = (r) => h("div", { class: `log-row l-${r.level.toLowerCase()}` }, h("span", { class: "t", title: new Date(r.ts * 1000).toLocaleString() }, fmt(r.ts)),
    h("span", { class: "lv" }, r.level === "WARNING" ? "WARN" : r.level), h("span", { class: "src" }, r.source), h("span", { class: "m" }, r.msg));
  const params = (extra = {}) => new URLSearchParams(Object.entries({ level, source, q, limit: 800, ...extra }).filter(([, v]) => v !== "" && v != null));
  const setMeta = (r) => {
    counts.WARNING.textContent = r.counts.WARNING || ""; counts.ERROR.textContent = r.counts.ERROR || "";
    const cur = srcSel.value; fill(srcSel, h("option", { value: "" }, "All sources"), ...r.sources.map((x) => h("option", { value: x, selected: x === cur }, x)));
  };
  async function reload() {
    try {
      const r = await api(`api/logs?${params()}`);
      rows = r.lines; lastId = r.last_id; setMeta(r);
      fill(list, ...(rows.length ? rows.map(row) : [h("div", { class: "empty" }, "Nothing matches.")]));
    } catch (e) { fill(list, h("div", { class: "empty" }, e.message)); }
  }
  async function poll() {
    clearTimeout(timer);
    if (!body.isConnected) return;
    if (follow && lastId) {
      try {
        const r = await api(`api/logs?${params({ after: lastId })}`);
        if (r.lines.length) { $(".empty", list)?.remove(); list.prepend(...r.lines.map(row)); while (list.children.length > 1500) list.lastChild.remove(); }
        lastId = r.last_id; setMeta(r);
      } catch {}
    }
    if (follow) timer = setTimeout(poll, 2000);
  }
  onCleanup(() => clearTimeout(timer));
  reload().then(poll);
}
