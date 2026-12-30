/* Sentinel UI core: helpers, API, theme, shell, router, notifications. No build step, no dependencies. */
"use strict";

// ============================================================================ helpers
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const ICONS = {
  home: '<path d="M4 10.3 12 3.9l8 6.4v8.9a1.9 1.9 0 0 1-1.9 1.9H5.9A1.9 1.9 0 0 1 4 19.2z"/><path d="M9.8 21.1v-4.4a2.2 2.2 0 0 1 4.4 0v4.4"/>',
  grid: '<rect x="3.5" y="3.5" width="7.2" height="7.2" rx="2.2"/><rect x="13.3" y="3.5" width="7.2" height="7.2" rx="2.2"/><rect x="3.5" y="13.3" width="7.2" height="7.2" rx="2.2"/><rect x="13.3" y="13.3" width="7.2" height="7.2" rx="2.2"/>',
  gallery: '<rect x="3" y="4.5" width="18" height="15" rx="3.2"/><path d="m3.6 17 4.7-4.7a1.4 1.4 0 0 1 2 0l3.5 3.5M13.2 14.6l1.5-1.5a1.4 1.4 0 0 1 2 0l3.7 3.7"/><circle cx="15.6" cy="8.9" r="1.4"/>',
  cctv: '<path d="M3 5h18v4H3zM5.5 9a6.5 6.5 0 0 0 13 0"/><circle cx="12" cy="12.5" r="2.2"/>',
  face: '<circle cx="12" cy="12" r="5"/><path d="M10.3 13.4c.95.85 2.45.85 3.4 0M10.5 11h.01M13.5 11h.01"/><path d="M4 8.2V6.4A2.4 2.4 0 0 1 6.4 4h1.8M15.8 4h1.8A2.4 2.4 0 0 1 20 6.4v1.8M20 15.8v1.8a2.4 2.4 0 0 1-2.4 2.4h-1.8M8.2 20H6.4A2.4 2.4 0 0 1 4 17.6v-1.8"/>',
  sparkle: '<path d="M11.5 3.5c.6 4 2.5 5.9 6.5 6.5-4 .6-5.9 2.5-6.5 6.5-.6-4-2.5-5.9-6.5-6.5 4-.6 5.9-2.5 6.5-6.5z"/><path d="M18.6 15.2c.3 1.6 1 2.3 2.6 2.6-1.6.3-2.3 1-2.6 2.6-.3-1.6-1-2.3-2.6-2.6 1.6-.3 2.3-1 2.6-2.6z"/>',
  server: '<rect x="3.2" y="4" width="17.6" height="7" rx="2.4"/><rect x="3.2" y="13" width="17.6" height="7" rx="2.4"/><path d="M7 7.5h.01M7 16.5h.01M13.5 7.5h3.5M13.5 16.5h3.5"/>',
  pulse: '<path d="M3 12h4l2.5-6 5 12 2.5-6H21"/>',
  gear: '<path d="M10.3 3.6a1.8 1.8 0 0 1 3.4 0l.3.9a1.8 1.8 0 0 0 2.4 1l.9-.4a1.8 1.8 0 0 1 2.4 2.4l-.4.9a1.8 1.8 0 0 0 1 2.4l.9.3a1.8 1.8 0 0 1 0 3.4l-.9.3a1.8 1.8 0 0 0-1 2.4l.4.9a1.8 1.8 0 0 1-2.4 2.4l-.9-.4a1.8 1.8 0 0 0-2.4 1l-.3.9a1.8 1.8 0 0 1-3.4 0l-.3-.9a1.8 1.8 0 0 0-2.4-1l-.9.4a1.8 1.8 0 0 1-2.4-2.4l.4-.9a1.8 1.8 0 0 0-1-2.4l-.9-.3a1.8 1.8 0 0 1 0-3.4l.9-.3a1.8 1.8 0 0 0 1-2.4l-.4-.9a1.8 1.8 0 0 1 2.4-2.4l.9.4a1.8 1.8 0 0 0 2.4-1z"/><circle cx="12" cy="12" r="2.8"/>',
  bulb: '<path d="M12 3a6 6 0 0 0-3.6 10.8c.7.6 1.1 1.3 1.1 2.2h5c0-.9.4-1.6 1.1-2.2A6 6 0 0 0 12 3z"/><path d="M9.6 18.6h4.8M10.6 21.1h2.8"/>',
  siren: '<path d="M6.8 17.4V13a5.2 5.2 0 0 1 10.4 0v4.4z"/><path d="M9.9 13a2.1 2.1 0 0 1 2.1-2.1"/><rect x="4.4" y="17.4" width="15.2" height="3.2" rx="1.2"/><path d="M12 3v1.8M4.6 6.4l1.3 1.3M19.4 6.4l-1.3 1.3"/>',
  ir: '<circle cx="12" cy="12" r="3"/><path d="M12 3v2M12 19v2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M3 12h2M19 12h2M5.6 18.4 7 17M17 7l1.4-1.4"/><circle cx="12" cy="12" r="7.5" stroke-dasharray="2 2.6"/>',
  pin: '<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z"/><circle cx="12" cy="10" r="2.3"/>',
  route: '<circle cx="6" cy="18" r="2"/><circle cx="18" cy="6" r="2"/><path d="M8 18h7.5a3.5 3.5 0 0 0 0-7h-7a3.5 3.5 0 0 1 0-7H16"/>',
  'chev-down': '<path d="m6 9 6 6 6-6"/>',
  'chev-up': '<path d="m6 15 6-6 6 6"/>',
  'chev-right': '<path d="m9 6 6 6-6 6"/>',
  'chev-left': '<path d="m15 6-6 6 6 6"/>',
  sidebar: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
  logs: '<path d="M5 4h14v16H5zM8 8h8M8 12h8M8 16h5"/>',
  rotate: '<path d="M20 12a8 8 0 1 1-2.3-5.7M20 4v4h-4"/>',
  back10: '<path d="M4.5 13a7.5 7.5 0 1 0 2.2-5.3M4 4v4h4"/><text x="12.6" y="15.6" font-size="7.2" font-weight="700" text-anchor="middle" fill="currentColor" stroke="none" font-family="system-ui,sans-serif">10</text>',
  fwd10: '<path d="M19.5 13a7.5 7.5 0 1 1-2.2-5.3M20 4v4h-4"/><text x="11.4" y="15.6" font-size="7.2" font-weight="700" text-anchor="middle" fill="currentColor" stroke="none" font-family="system-ui,sans-serif">10</text>',
  msg: '<path d="M4 5h16v11H9.5L4 20z"/>',
  power: '<path d="M12 3.4v7.8M7.2 6.5a7.6 7.6 0 1 0 9.6 0"/>',
  "bell-off": '<path d="M8.6 4.7A6 6 0 0 1 18 10c0 4.4 1.1 6.2 1.9 7.1a.7.7 0 0 1-.5 1.2H8"/><path d="M6.2 7.6A6 6 0 0 0 6 10c0 4.4-1.1 6.2-1.9 7.1a.7.7 0 0 0 .5 1.2H8"/><path d="M10 20.8a2.3 2.3 0 0 0 4 0M3.5 3.5l17 17"/>',
  checks: '<path d="m2.5 12.5 4.5 4.5 9-10M12.5 16.2l.8.8 9-10"/>',
  bell: '<path d="M6 10a6 6 0 0 1 12 0c0 4.4 1.1 6.2 1.9 7.1a.7.7 0 0 1-.5 1.2H4.6a.7.7 0 0 1-.5-1.2C4.9 16.2 6 14.4 6 10z"/><path d="M10 20.8a2.3 2.3 0 0 0 4 0"/>',
  moon: '<path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11Z" fill="currentColor"/>',
  sun: '<circle cx="12" cy="12" r="4.5"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  menu: '<path d="M4 6.5h16M4 12h11M4 17.5h16"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  toggles: '<rect x="2.5" y="4" width="19" height="7" rx="3.5"/><circle cx="16" cy="7.5" r="1.8"/><rect x="2.5" y="13" width="19" height="7" rx="3.5"/><circle cx="8" cy="16.5" r="1.8"/>',
  aspect: '<rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M6.5 11V8.5H9M17.5 13v2.5H15"/>',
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
  mic: '<rect x="9" y="3" width="6" height="11.5" rx="3"/><path d="M5.6 11.4a6.4 6.4 0 0 0 12.8 0M12 17.8V21"/>',
  speaker: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>',
  mute: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="m16 9.5 5 5M21 9.5l-5 5"/>',
  joystick: '<circle cx="12" cy="12" r="8.8"/><path d="m10.4 7.8 1.6-1.6 1.6 1.6M10.4 16.2l1.6 1.6 1.6-1.6M7.8 10.4 6.2 12l1.6 1.6M16.2 10.4l1.6 1.6-1.6 1.6"/><circle cx="12" cy="12" r="1.5"/>',
  zin: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.3-4.3M11 8v6M8 11h6"/>',
  zout: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.3-4.3M8 11h6"/>',
  star: '<path d="M11.1 3.9a1 1 0 0 1 1.8 0l2.2 4.4 4.9.7a1 1 0 0 1 .6 1.7l-3.6 3.5.9 4.9a1 1 0 0 1-1.5 1L12 17.8l-4.4 2.3a1 1 0 0 1-1.5-1l.9-4.9-3.6-3.5a1 1 0 0 1 .6-1.7l4.9-.7z"/>',
  download: '<path d="M12 3v12m0 0-4.5-4.5M12 15l4.5-4.5M4 19.5h16"/>',
  upload: '<path d="M12 16V4m0 0L7.5 8.5M12 4l4.5 4.5M4 19.5h16"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  alert: '<path d="M12 3.5 2.8 19.5h18.4L12 3.5z"/><path d="M12 10v4.5M12 17h.01"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16v4Z"/><path d="m14 6 4 4"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M17 6l3 3M15 8l2 2"/>',
  shield: '<path d="M12 3 4 6v6c0 5 3.4 8.4 8 9 4.6-.6 8-4 8-9V6l-8-3Z"/><path d="m9 12 2 2 4-4"/>',
  palette: '<path d="M12 3a9 9 0 0 0 0 18c1.2 0 1.8-.8 1.8-1.7 0-1.3-1-1.6-1-2.6 0-.9.7-1.6 1.6-1.6H17a4 4 0 0 0 4-4C21 6.6 17 3 12 3Z"/><circle cx="7.5" cy="11" r="1.2" fill="currentColor"/><circle cx="10" cy="7" r="1.2" fill="currentColor"/><circle cx="15" cy="7.5" r="1.2" fill="currentColor"/>',
  monitor: '<rect x="2.5" y="4" width="19" height="13" rx="2.5"/><path d="M8.5 21h7M12 17v4"/>',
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
  search: '<circle cx="10.8" cy="10.8" r="6.6"/><path d="m15.8 15.8 4.6 4.6"/>',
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
  hass: '<path d="M3.5 11.2 12 4l8.5 7.2"/><path d="M6 9.6V20h12V9.6"/><path d="M9.6 14.2a3.4 3.4 0 0 1 4.8 0"/><circle cx="12" cy="16.6" r="1.1" fill="currentColor" stroke="none"/>',
};
/* Solid versions of the navigation icons, shown for the page you're on (icon style C). */
const ICONS_FILL = {
  home: '<path fill="currentColor" d="M4 10.3 12 3.9l8 6.4v8.9a1.9 1.9 0 0 1-1.9 1.9H5.9A1.9 1.9 0 0 1 4 19.2z"/><path style="stroke:var(--cut)" d="M9.8 21.1v-4.4a2.2 2.2 0 0 1 4.4 0v4.4"/>',
  grid: '<rect fill="currentColor" x="3.5" y="3.5" width="7.2" height="7.2" rx="2.2"/><rect fill="currentColor" x="13.3" y="3.5" width="7.2" height="7.2" rx="2.2"/><rect fill="currentColor" x="3.5" y="13.3" width="7.2" height="7.2" rx="2.2"/><rect fill="currentColor" x="13.3" y="13.3" width="7.2" height="7.2" rx="2.2"/>',
  gallery: '<rect fill="currentColor" x="3" y="4.5" width="18" height="15" rx="3.2"/><path style="stroke:var(--cut)" d="m3.6 17 4.7-4.7a1.4 1.4 0 0 1 2 0l3.5 3.5M13.2 14.6l1.5-1.5a1.4 1.4 0 0 1 2 0l3.7 3.7"/><circle style="stroke:var(--cut)" cx="15.6" cy="8.9" r="1.4"/>',
  cctv: '<path fill="currentColor" d="M3 5h18v4H3z"/><path fill="currentColor" d="M5.5 9a6.5 6.5 0 0 0 13 0z"/><circle style="stroke:var(--cut)" cx="12" cy="12.5" r="2.2"/>',
  sparkle: '<path fill="currentColor" d="M11.5 3.5c.6 4 2.5 5.9 6.5 6.5-4 .6-5.9 2.5-6.5 6.5-.6-4-2.5-5.9-6.5-6.5 4-.6 5.9-2.5 6.5-6.5z"/><path fill="currentColor" d="M18.6 15.2c.3 1.6 1 2.3 2.6 2.6-1.6.3-2.3 1-2.6 2.6-.3-1.6-1-2.3-2.6-2.6 1.6-.3 2.3-1 2.6-2.6z"/>',
  face: '<circle fill="currentColor" cx="12" cy="12" r="5"/><path style="stroke:var(--cut)" d="M10.3 13.4c.95.85 2.45.85 3.4 0M10.5 11h.01M13.5 11h.01"/><path d="M4 8.2V6.4A2.4 2.4 0 0 1 6.4 4h1.8M15.8 4h1.8A2.4 2.4 0 0 1 20 6.4v1.8M20 15.8v1.8a2.4 2.4 0 0 1-2.4 2.4h-1.8M8.2 20H6.4A2.4 2.4 0 0 1 4 17.6v-1.8"/>',
  server: '<rect fill="currentColor" x="3.2" y="4" width="17.6" height="7" rx="2.4"/><rect fill="currentColor" x="3.2" y="13" width="17.6" height="7" rx="2.4"/><path style="stroke:var(--cut)" d="M7 7.5h.01M7 16.5h.01M13.5 7.5h3.5M13.5 16.5h3.5"/>',
  gear: '<path fill="currentColor" d="M10.3 3.6a1.8 1.8 0 0 1 3.4 0l.3.9a1.8 1.8 0 0 0 2.4 1l.9-.4a1.8 1.8 0 0 1 2.4 2.4l-.4.9a1.8 1.8 0 0 0 1 2.4l.9.3a1.8 1.8 0 0 1 0 3.4l-.9.3a1.8 1.8 0 0 0-1 2.4l.4.9a1.8 1.8 0 0 1-2.4 2.4l-.9-.4a1.8 1.8 0 0 0-2.4 1l-.3.9a1.8 1.8 0 0 1-3.4 0l-.3-.9a1.8 1.8 0 0 0-2.4-1l-.9.4a1.8 1.8 0 0 1-2.4-2.4l.4-.9a1.8 1.8 0 0 0-1-2.4l-.9-.3a1.8 1.8 0 0 1 0-3.4l.9-.3a1.8 1.8 0 0 0 1-2.4l-.4-.9a1.8 1.8 0 0 1 2.4-2.4l.9.4a1.8 1.8 0 0 0 2.4-1z"/><circle style="stroke:var(--cut)" cx="12" cy="12" r="2.8"/>',
  bell: '<path fill="currentColor" d="M6 10a6 6 0 0 1 12 0c0 4.4 1.1 6.2 1.9 7.1a.7.7 0 0 1-.5 1.2H4.6a.7.7 0 0 1-.5-1.2C4.9 16.2 6 14.4 6 10z"/><path d="M10 20.8a2.3 2.3 0 0 0 4 0"/>',
};
const iconPair = (n) => { const t = document.createElement("template");
  t.innerHTML = `<span class="ic line"><svg class="i" viewBox="0 0 24 24">${ICONS[n] || ""}</svg></span><span class="ic fill"><svg class="i" viewBox="0 0 24 24">${ICONS_FILL[n] || ICONS[n] || ""}</svg></span>`;
  return [...t.content.childNodes]; };
const icon = (n, cls = "ic") => `<span class="${cls}"><svg class="i" viewBox="0 0 24 24">${ICONS[n] || ""}</svg></span>`;
const iconEl = (n, cls) => { const t = document.createElement("template"); t.innerHTML = icon(n, cls); return t.content.firstChild; };

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "html") el.innerHTML = v;
    else if (k === "style" && typeof v === "object") {
      // CSS variables (--x) only take effect through setProperty; assigning them like normal properties is ignored.
      for (const [sk, sv] of Object.entries(v)) { if (sk.startsWith("--")) el.style.setProperty(sk, sv); else el.style[sk] = sv; }
    }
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
const fmtClock = (t) => fmtTime(t, true);
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** Date formats the user can pick in Appearance. */
const DATE_FORMATS = [["auto", "System default"], ["mdy-long", "Dec 31, 2026"], ["dmy-long", "31 Dec 2026"], ["mdy", "12/31/2026"], ["dmy", "31/12/2026"], ["ymd", "2026-12-31"], ["dmy-dot", "31.12.2026"]];
const dateFmt = () => S.ui?.theme?.dateFormat || "auto";
/** A date in the chosen format. weekday: "long" | "short" | false; year: false hides it on the long styles. */
function fmtDate(t, { weekday = false, year = true } = {}) {
  const d = new Date(t * 1000), Y = d.getFullYear(), M = d.getMonth(), D = d.getDate(), f = dateFmt();
  const mon = MONTHS[M].slice(0, 3);
  let s;
  switch (f) {
    case "mdy-long": s = `${mon} ${D}${year ? `, ${Y}` : ""}`; break;
    case "dmy-long": s = `${D} ${mon}${year ? ` ${Y}` : ""}`; break;
    case "mdy": s = `${pad(M + 1)}/${pad(D)}/${Y}`; break;
    case "dmy": s = `${pad(D)}/${pad(M + 1)}/${Y}`; break;
    case "ymd": s = `${Y}-${pad(M + 1)}-${pad(D)}`; break;
    case "dmy-dot": s = `${pad(D)}.${pad(M + 1)}.${Y}`; break;
    default: s = d.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(year ? { year: "numeric" } : {}) });
  }
  if (!weekday) return s;
  const wd = weekday === "short" ? WEEKDAYS[d.getDay()].slice(0, 3) : WEEKDAYS[d.getDay()];
  return f === "auto" ? d.toLocaleDateString(undefined, { weekday, month: "short", day: "numeric", ...(year ? { year: "numeric" } : {}) }) : `${wd}, ${s}`;
}
const fmtDay = (t, long = false) => {
  const d = new Date(t * 1000), today = new Date(); today.setHours(0, 0, 0, 0);
  const diff = Math.round((today - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 864e5);
  if (!long && diff === 0) return "Today";
  if (!long && diff === 1) return "Yesterday";
  return fmtDate(t, { weekday: "long", year: d.getFullYear() !== today.getFullYear() || ["mdy", "dmy", "ymd", "dmy-dot"].includes(dateFmt()) });
};
const fmtDur = (s) => { s = Math.max(0, Math.round(s)); if (s < 60) return `${s}s`; if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`; return `${Math.floor(s / 3600)}h ${Math.floor(s % 3600 / 60)}m`; };
const fmtBytes = (b) => { const u = ["B", "KB", "MB", "GB", "TB"]; let i = 0; while (b >= 1024 && i < 4) { b /= 1024; i++; } return `${b.toFixed(b < 10 && i ? 1 : 0)} ${u[i]}`; };
const fmtAgo = (t) => { const s = now() - t; if (s < 60) return "just now"; if (s < 3600) return `${Math.floor(s / 60)} min ago`; if (s < 86400) return `${Math.floor(s / 3600)} h ago`; const d = Math.floor(s / 86400); return d === 1 ? "yesterday" : `${d} days ago`; };
/** "Mozilla/5.0 (Windows NT 10.0…) Chrome/…" → "Chrome on Windows". */
const deviceName = (ua) => {
  if (!ua || !/mozilla|applewebkit/i.test(ua)) return ua || "Unknown device";
  const b = /edg\//i.test(ua) ? "Edge" : /firefox/i.test(ua) ? "Firefox" : /chrome|crios/i.test(ua) ? "Chrome" : /safari/i.test(ua) ? "Safari" : "Browser";
  const o = /android/i.test(ua) ? "Android" : /iphone|ipad/i.test(ua) ? "iOS" : /windows/i.test(ua) ? "Windows" : /mac os/i.test(ua) ? "Mac" : /linux|x11/i.test(ua) ? "Linux" : "";
  return o ? `${b} on ${o}` : b;
};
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
const S = { status: null, ui: {}, notifs: [], unseen: 0, listeners: new Set(), user: null };
// A dual-lens camera's zoom lens (TrackMix) comes from the server as a camera of its own with "parent" set. The UI
// shows it under its parent, stacked below the main view, like the Reolink app: so S.config.cameras lists only real
// cameras, S.config.allCameras everything, and zoomOf(id) gives a camera's zoom lens.
let _config = null;
Object.defineProperty(S, "config", {
  enumerable: true,
  get: () => _config,
  set: (v) => {
    if (v && Array.isArray(v.cameras) && !v.allCameras) {
      const all = v.cameras;
      v = { ...v, allCameras: all, cameras: all.filter((c) => !c.parent) };
    }
    _config = v;
  },
});
const cam = (id) => (S.config.allCameras || S.config.cameras).find((c) => c.id === id);
const zoomOf = (id) => { const c = cam(id); return c && c.lenses?.length ? cam(c.lenses[0]) : null; };
const parentOf = (id) => { const c = cam(id); return c?.parent ? cam(c.parent) : null; };
const camName = (id) => cam(id)?.name || title(id);
const on = (fn) => { S.listeners.add(fn); return () => S.listeners.delete(fn); };
const emit = (msg) => S.listeners.forEach((fn) => { try { fn(msg); } catch (e) { console.error(e); } });
const saveUI = debounce(() => api("api/ui", { method: "PUT", json: S.ui }).catch(() => {}), 500);

/** Toasts: a small card at the bottom right. kind sets the icon and colour (success, error, warn, info),
 *  or pass img (event thumbnail) / dot (notice colour). Hover pauses the timer; click opens, × closes. */
const TOAST_KIND = { success: ["check", "var(--good)"], error: ["alert", "var(--bad)"], warn: ["alert", "var(--warn)"], info: ["info", "var(--live)"] };
function toastX({ kind = "info", title: t = "", body = "", img = null, dot = null, label = null, onclick = null, ms = 5000 } = {}) {
  const host = $("#toasts");
  const [ic, col] = TOAST_KIND[kind] || TOAST_KIND.info;
  const color = dot || (label ? colorOf(label) : col);
  const lead = img
    ? h("div", { class: "tst-img" }, h("img", { src: img, alt: "" }), label && h("span", { class: "tst-tag", style: { background: color }, html: icon(kindIcon(label), "ic") }))
    : h("span", { class: "tst-ic", style: { color, background: `color-mix(in srgb, ${color} 16%, transparent)` }, html: icon(dot ? "bell" : ic, "ic") });
  const bar = h("i", { class: "tst-bar", style: { background: color, animationDuration: `${ms}ms` } });
  const close = () => { if (!el.isConnected || el.classList.contains("out")) return; el.classList.add("out"); setTimeout(() => el.remove(), 220); };
  const el = h("div", { class: "tst" + (onclick ? " click" : ""), role: kind === "error" ? "alert" : "status",
    onclick: (e) => { if (e.target.closest(".tst-x")) return; if (onclick) { onclick(); close(); } } },
    lead, h("div", { class: "tst-txt" }, h("b", {}, t), body && h("span", {}, body)),
    h("button", { class: "tst-x", "aria-label": "Dismiss", html: icon("x", "ic"), onclick: close }), bar);
  // the timer is the bar's animation, so hovering (which pauses it) pauses the toast too
  bar.addEventListener("animationend", close);
  host.append(el);
  while (host.children.length > 4) host.firstChild.remove();
  return el;
}
// Older callers: toast(content, onclick, ms) with [img|dot, div(b, span)] content.
function toast(content, onclick, ms = 6000) {
  const parts = [].concat(content).filter(Boolean);
  const img = parts.find((p) => p.tagName === "IMG")?.src;
  const dot = parts.find((p) => p.classList?.contains("nt-dot"))?.style.background;
  const txt = parts.find((p) => p.tagName === "DIV");
  return toastX({ title: $("b", txt)?.textContent || "", body: $("span", txt)?.textContent || "", img, dot, onclick, ms });
}
const note = (msg, sub = "", kind = "success") => toastX({ kind, title: msg, body: sub, ms: 4000 });
const errToast = (e) => toastX({ kind: "error", title: "Something went wrong", body: String(e?.message || e), ms: 7000 });

// ============================================================================ theme
const DEFAULT_THEME = { mode: "dark", accent: "#e8264a", radius: 24, density: "normal", font: "system", tiles: "rounded",
  names: "show", clock: "12h", dateFormat: "auto", weekStart: "sun", toastCooldown: 30, css: "" };
const FONTS = { system: 'Roboto, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
  rounded: 'ui-rounded, "SF Pro Rounded", "Nunito", system-ui, sans-serif', mono: 'ui-monospace, "JetBrains Mono", Menlo, monospace',
  serif: 'ui-serif, Georgia, "Times New Roman", serif' };
function applyTheme() {
  // 2.21 Android look: older saved themes kept the old 18 px corners; move them to the new default once.
  if (S.ui.theme && !S.ui.theme.look) { if (S.ui.theme.radius === 18) S.ui.theme.radius = 24; S.ui.theme.look = 2; }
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
  $('meta[name="theme-color"]')?.setAttribute("content", mode === "light" ? "#fdf8f8" : "#0e0e0f");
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
  const p = h("div", { class: `popover ${cls}` }, content);
  document.body.append(p);
  // Place below the anchor, or above it when there's no room; again whenever the content changes size
  // (a calendar fills in its days after opening, and was running off the bottom of the screen).
  const place = () => {
    if (!p.isConnected) return;
    const r = anchor.getBoundingClientRect(), w = p.offsetWidth, ph = p.offsetHeight;
    const below = innerHeight - r.bottom - 8, above = r.top - 8;
    const top = ph <= below - 8 || below >= above ? r.bottom + 8 : r.top - 8 - ph;
    p.style.top = `${Math.max(8, Math.min(top, innerHeight - ph - 8))}px`;
    p.style.left = `${Math.max(8, Math.min(r.right - w, innerWidth - w - 8))}px`;
  };
  place();
  const ro = new ResizeObserver(place); ro.observe(p);
  const off = (e) => { if (!p.contains(e.target) && !anchor.contains(e.target)) { p.remove(); ro.disconnect(); document.removeEventListener("pointerdown", off, true); } };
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

// ============================================================================ calendar
/**
 * Month calendar pop-over. days(startTs, endTs) resolves to { recordings: {dayIndex: secs}, events: {dayIndex: n}, oldest }
 * where dayIndex = local days since 1970. onPick(dayStartTs) is called with local midnight of the chosen day.
 */
function calendarPicker(anchor, { value = now(), days, onPick }) {
  const sel = new Date(value * 1000); sel.setHours(0, 0, 0, 0);
  let y = sel.getFullYear(), m = sel.getMonth(), info = null, req = 0;
  const dayIdx = (d) => Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5);
  const startDow = () => (S.ui?.theme?.weekStart === "mon" ? 1 : 0);
  const title = h("b", { class: "cal-title" }), grid = h("div", { class: "cal-grid" }), foot = h("div", { class: "cal-foot muted" });
  const box = h("div", { class: "cal" },
    h("div", { class: "cal-head" },
      h("button", { class: "icon-btn sm", title: "Previous month", html: icon("chev-left"), onclick: () => step(-1) }), title,
      h("button", { class: "icon-btn sm cal-next", title: "Next month", html: icon("chev-right"), onclick: () => step(1) })),
    grid,
    h("div", { class: "cal-legend" }, h("span", {}, h("i", { class: "lg-rec" }), "Recordings"), h("span", {}, h("i", { class: "lg-ev" }), "Detections"),
      h("button", { class: "pill sm", onclick: () => pick(new Date()) }, "Today")),
    foot);
  const p = popover(anchor, box, "cal-pop");
  function pick(d) { d = new Date(d); d.setHours(0, 0, 0, 0); p.remove(); onPick(d / 1000); }
  function step(n) { m += n; if (m < 0) { m = 11; y--; } if (m > 11) { m = 0; y++; } draw(); load(); }
  function cells() {
    const first = new Date(y, m, 1), off = (first.getDay() - startDow() + 7) % 7;
    return Array.from({ length: 42 }, (_, i) => new Date(y, m, 1 - off + i));
  }
  function draw() {
    title.textContent = `${MONTHS[m]} ${y}`;
    const today = new Date(); today.setHours(0, 0, 0, 0);
    $(".cal-next", box).disabled = y > today.getFullYear() || (y === today.getFullYear() && m >= today.getMonth());
    const heads = Array.from({ length: 7 }, (_, i) => h("span", { class: "cal-dow" }, WEEKDAYS[(i + startDow()) % 7].slice(0, 2)));
    let recDays = 0, evTotal = 0;
    const list = cells().map((d) => {
      const k = dayIdx(d), secs = info?.recordings?.[k] || 0, evs = info?.events?.[k] || 0;
      const inMonth = d.getMonth() === m, future = d > today;
      if (inMonth && secs) recDays++; if (inMonth) evTotal += evs;
      const cov = Math.min(1, secs / 86400);
      const tip = [fmtDate(d / 1000, { weekday: "long" }), secs ? `${fmtDur(secs)} recorded` : "No recordings", evs ? `${evs} detection${evs === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ");
      return h("button", { class: ["cal-d", inMonth ? "" : "out", secs ? "rec" : "", +d === +sel ? "sel" : "", +d === +today ? "today" : ""].join(" "),
        disabled: future, title: tip, onclick: () => pick(d) },
        h("span", { class: "n" }, d.getDate()),
        secs ? h("i", { class: "bar", style: { "--cov": `${Math.max(.15, cov) * 100}%` } }) : null,
        evs ? h("i", { class: "dot" }) : null);
    });
    fill(grid, heads, list);
    foot.textContent = info ? (recDays || evTotal ? `${recDays} day${recDays === 1 ? "" : "s"} with recordings · ${evTotal} detection${evTotal === 1 ? "" : "s"} this month` : "Nothing recorded this month")
      + (info.oldest ? ` · oldest recording ${fmtDate(info.oldest)}` : "") : "Loading…";
  }
  async function load() {
    info = null; draw();
    const c = cells(), mine = ++req;
    const r = await days(c[0] / 1000, (+c[41] + 864e5) / 1000).catch(() => ({ recordings: {}, events: {} }));
    if (mine === req) { info = r; draw(); }
  }
  load();
  return p;
}

// ============================================================================ login
function showLogin(reason) {
  if ($(".login")) return;
  const last = localStorage.getItem("lastUser") || "";
  const u = h("input", { class: "in", name: "username", placeholder: "Username", autocomplete: "username", autocapitalize: "none", spellcheck: "false", value: last });
  const p = h("input", { class: "in", name: "password", type: "password", placeholder: "Password", autocomplete: "current-password" });
  const eye = h("button", { type: "button", class: "lg-eye", title: "Show password", html: icon("eye"), onclick: () => {
    p.type = p.type === "password" ? "text" : "password"; eye.classList.toggle("on", p.type === "text"); p.focus(); } });
  const err = h("div", { class: "lg-err", role: "alert" });
  const btn = h("button", { class: "lg-btn", type: "submit" }, h("span", {}, "Sign in"));
  const fail = (m) => { err.textContent = m; form.classList.remove("shake"); void form.offsetWidth; form.classList.add("shake"); };
  if (sessionStorage.getItem("justSignedIn")) {
    sessionStorage.removeItem("justSignedIn");
    fail("You signed in, but the browser didn't keep the session. If you use the http:// address, try the https:// one (or the other way round) and allow cookies for this site.");
  } else if (reason) err.textContent = reason;
  const form = h("form", { class: "lg-card", onsubmit: async (e) => {
    e.preventDefault();
    if (!u.value.trim() || !p.value) return fail("Enter your username and password.");
    btn.disabled = true; btn.classList.add("busy"); err.textContent = "";
    try {
      const r = await fetch("api/auth/login", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: u.value.trim(), password: p.value, device: navigator.userAgent.slice(0, 60) }) });
      if (!r.ok) {
        let m = r.status === 401 ? "Wrong username or password." : `Sign-in failed (${r.status}).`;
        try { const j = await r.json(); if (r.status !== 401) m = j.error || j.detail || m; } catch {}
        throw new Error(m);
      }
      localStorage.setItem("lastUser", u.value.trim());
      sessionStorage.setItem("justSignedIn", "1");
      location.reload();
    } catch (ex) {
      btn.disabled = false; btn.classList.remove("busy");
      fail(ex instanceof TypeError ? "Can't reach Sentinel. Check the server is running." : ex.message);
      p.select();
    }
  } },
    h("div", { class: "lg-brand" }, h("div", { class: "logo", html: LOGO }), h("div", {}, h("b", {}, "Sentinel"), h("span", { class: "lg-ver" }, ""))),
    h("h1", {}, "Sign in"), h("p", { class: "muted" }, "Use your Sentinel account to see your cameras."),
    h("label", { class: "lg-field" }, h("span", {}, "Username"), u),
    h("label", { class: "lg-field" }, h("span", {}, "Password"), h("div", { class: "lg-pw" }, p, eye)),
    err, btn);
  const el = h("div", { class: "login" }, h("div", { class: "lg-bg" }), form);
  document.body.append(el);
  fetch("api/auth/status").then((r) => r.json()).then((st) => { if (st.version) $(".lg-ver", el).textContent = `v${st.version}`; }).catch(() => {});
  setTimeout(() => (u.value ? p : u).focus(), 50);
}
const LOGO = '<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" style="width:30px;height:30px"><path d="M15 9C20 13 23 15 26 15H38C41 15 44 13 49 9C51 18 51 24 50 32C50 46 42 55 32 55S14 46 14 32C13 24 13 18 15 9Z" stroke-width="4.4"/><circle cx="24.5" cy="26" r="7.5" stroke-width="4"/><circle cx="24.5" cy="26" r="2.6" fill="currentColor" stroke="none"/><circle cx="39.5" cy="26" r="7.5" stroke-width="4"/><circle cx="39.5" cy="26" r="3.4" stroke-width="2.6"/><path d="M32 30L34.6 34 32 38.5 29.4 34Z" fill="currentColor" stroke-width="1.5"/><path d="M6 59H58" stroke-width="4.4"/></svg>';

// ============================================================================ shell
// [icon, link, label, class, permission]. AI search is the button at the top of the rail, not a row.
const NAV = [
  ["home", "#/home", "Home"], ["grid", "#/cameras", "Cameras"], ["gallery", "#/detections", "Detections", "", "recordings"], ["film", "#/episodes", "Episodes", "", "recordings"], ["disk", "#/recordings", "Recordings", "", "recordings"],
  ["cctv", "#/camera", "Camera"], ["face", "#/faces", "Faces", "desk", "recordings"], "sep",
  ["server", "#/system", "System", "desk", "settings"], ["gear", "#/settings", "Settings", "desk"],
];
/** What the signed-in user may do (the admin account and admins can do everything). camera: limited to that camera too. */
const can = (perm, camera) => {
  const me = S.me; if (!me || me.admin) return true;
  if (perm && !me.perms.includes(perm)) return false;
  return !camera || !me.cameras || me.cameras.includes(camera);
};
const EMBED = new URLSearchParams(location.search).get("embed") === "1";  // inside the mobile app: no rail / top bar
function renderShell() {
  // Floating dock: a short rounded panel at the left edge (a bottom bar on phones).
  // Android-style navigation rail: AI search button on top, then labelled destinations with a pill on the active one.
  const fab = can("recordings") ? h("a", { class: "fab", href: "#/search", "data-nav": "search", "aria-label": "AI search", title: "AI search" }, iconEl("sparkle")) : null;
  const rail = h("nav", { class: "rail", "aria-label": "Main" }, h("div", { class: "dock" }, fab,
    ...NAV.filter((n) => typeof n === "string" || !n[4] || can(n[4])).map((n) => n === "sep" ? h("div", { class: "sep" }) : n === "grow" ? h("div", { class: "grow" }) :
      h("a", { href: n[1], "data-nav": n[1].slice(2), class: n[3] || null, "aria-label": n[2] }, h("span", { class: "ind" }, ...iconPair(n[0])), h("span", { class: "tip" }, n[2]))),
    // Home Assistant: only shown while it's connected (core.js checkHA)
    h("div", { class: "ha-slot", hidden: true }, h("div", { class: "sep" }),
      h("a", { class: "ha-dock", href: can("settings") ? "#/settings/mqtt" : "#/home", "aria-label": "Home Assistant connected" },
        h("span", { class: "ind" }, ...iconPair("hass"), h("i", { class: "ha-pip" })), h("span", { class: "tip" }, "Home Assistant")))));
  const searchIn = h("input", { placeholder: S.config.ai?.enabled ? "Ask anything… “red truck in the driveway last night”" : "Search events…",
    onkeydown: (e) => { if (e.key === "Enter" && searchIn.value.trim()) { go(`#/search?q=${encodeURIComponent(searchIn.value.trim())}`); searchIn.blur(); } } });
  const themeBtn = h("button", { class: "round", title: "Light / dark", onclick: () => {
    const cur = document.documentElement.dataset.theme;
    S.ui.theme = { ...DEFAULT_THEME, ...(S.ui.theme || {}), mode: cur === "dark" ? "light" : "dark" };
    applyTheme(); saveUI(); themeBtn.innerHTML = icon(cur === "dark" ? "sun" : "moon");
  }, html: icon(document.documentElement.dataset.theme === "dark" ? "moon" : "sun") });
  const bell = h("button", { class: "round bell-btn", title: "Notifications", onclick: () => openNotifications(bell), html: icon("bell") + '<i class="pip" hidden></i>' });
  const who = S.user || "Account";
  const acct = h("button", { class: "acct", "aria-label": "Account menu", onclick: () => menu(acct, [
    ["user", `Signed in as ${who}`, () => go("#/settings/account")],
    ["gear", "Settings", () => go("#/settings")],
    ["palette", "Appearance", () => go("#/settings/appearance")],
    ...(can("users") ? [["user", "Users", () => go("#/settings/users")]] : []),
    ["sidebar", $(".app").classList.contains("expanded") ? "Compact menu" : "Show menu labels", () => {
      $(".app").classList.toggle("expanded"); localStorage.setItem("expanded", $(".app").classList.contains("expanded") ? "1" : ""); }],
    ...(S.version ? [["server", `Sentinel v${S.version}`, () => go("#/system")]] : []),
    ["power", "Sign out", logout]]) },
    h("span", { class: "av" }, who.slice(0, 1).toUpperCase()), h("span", { class: "nm" }, who), iconEl("chev-down", "ic sm"));
  const top = h("header", { class: "topbar" }, acct,
    h("div", { class: "search-box" }, iconEl(S.config.ai?.enabled ? "sparkle" : "search"), searchIn, h("kbd", {}, "/")),
    can("recordings") ? h("a", { class: "det-chip", href: "#/detections", title: "Detections today" }, iconEl("eye", "ic sm"), h("b", { class: "det-n" }, "–")) : null,
    h("a", { class: "upd-chip", href: "#/settings/updates", hidden: true, title: "A new version of Sentinel is ready to install" }, iconEl("download", "ic sm"), h("span", { class: "upd-lbl" })),
    bell, themeBtn);
  // Version: a quiet label in the bottom-left corner, under the dock.
  const ver = S.version ? h("a", { class: "ver-chip", href: "#/settings/updates", title: "Sentinel version · check for updates" }, `v${S.version}`) : null;
  document.body.prepend(h("div", { class: "app" + (localStorage.getItem("expanded") ? " expanded" : "") + (EMBED ? " embed" : "") }, rail, top, h("main", { id: "view" }), ver));
  document.addEventListener("keydown", (e) => { if (e.key === "/" && !e.target.matches("input,textarea,select")) { e.preventDefault(); searchIn.focus(); } });
}
async function logout() { await api("api/auth/logout", { method: "POST" }).catch(() => {}); location.reload(); }

// ---- notification centre
const NOTICE_COLOR = { detection: "#8b8b93", package_removed: "#f5b13d", camera_offline: "#ff8a1f", camera_online: "#2f8cff",
  storage: "#f5b13d", system: "#a98bff", detector: "#ff4d5e", doorbell: "#2fd18a" };
const fmtShortAgo = (t) => { const s = Math.max(0, now() - t); return s < 3600 ? `${Math.floor(s / 60)}min` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`; };
const FOREVER = 4102444800;
const isMuted = (until) => (until || 0) > now();
const toastsMuted = () => isMuted(S.ui?.toastMute);
const muteText = (until) => until >= FOREVER - 1 ? "until you turn them back on" : `until ${fmtDay(until) === "Today" ? "" : fmtDay(until) + " "}${fmtTime(until)}`.replace("until  ", "until ");
function updateBell() {
  const pip = $(".topbar .pip"); if (!pip) return;
  pip.hidden = !S.unread; pip.textContent = "";
  const b = $(".topbar .bell-btn"); if (!b) return;
  b.classList.toggle("muted", toastsMuted());
  b.classList.toggle("push-muted", isMuted(S.mutedUntil));
  b.title = [toastsMuted() && `Pop-ups muted ${muteText(S.ui.toastMute)}`, isMuted(S.mutedUntil) && `Phone alerts muted ${muteText(S.mutedUntil)}`].filter(Boolean).join(" · ") || "Notifications";
}
function refreshUnread() { api("api/notifications?limit=1").then((r) => { S.unread = r.unread; S.mutedUntil = r.muted_until; updateBell(); }).catch(() => {}); }
function openNotice(n, close) {
  close?.();
  if (!n.read) api("api/notifications/read", { json: { ids: [n.id] } }).then(refreshUnread);
  if (n.event_id) openEvent(n.event_id);
  else if (n.camera) go(`#/camera/${n.camera}?t=${Math.floor(n.ts - 30)}`);
  else if (n.kind === "storage" || n.kind === "detector" || n.kind === "system") go("#/system");
}
function noticeRow(n, close) {
  return h("div", { class: "nt" + (n.read ? "" : " unread"), onclick: () => openNotice(n, close) },
    h("i", { class: "nt-dot", style: { background: NOTICE_COLOR[n.kind] || "#8b8b93" } }),
    n.event_id ? h("img", { class: "nt-th", src: `api/events/${n.event_id}/thumb.jpg`, loading: "lazy", onerror: (e) => e.target.remove() }) : null,
    h("div", { class: "nt-txt" }, h("b", {}, n.title), h("span", {}, n.body)),
    h("div", { class: "nt-meta" }, n.read ? null : h("i", { class: "nt-unread" }), h("span", {}, fmtShortAgo(n.ts))));
}
const MUTE_FOR = [[30, "30 minutes"], [60, "1 hour"], [480, "8 hours"], [1440, "24 hours"], [-1, "Until I turn them back on"]];
/** Pop-ups in the app and phone push alerts are muted separately. */
function muteMenu(anchor, after) {
  const box = h("div", { class: "mute-pop" });
  const draw = () => {
    const tUntil = S.ui.toastMute || 0, pUntil = S.mutedUntil || 0;
    const block = (ic, title, help, until, set) => h("div", { class: "mute-sec" },
      h("div", { class: "mute-h" }, iconEl(ic, "ic sm"), h("div", {}, h("b", {}, title),
        h("span", { class: isMuted(until) ? "mute-st on" : "mute-st" }, isMuted(until) ? `Muted ${muteText(until)}` : help))),
      isMuted(until) ? h("button", { class: "mute-opt on", onclick: () => set(0) }, iconEl("bell", "ic sm"), "Turn back on") : null,
      ...MUTE_FOR.map(([m, l]) => h("button", { class: "mute-opt", onclick: () => set(m) }, iconEl("bell-off", "ic sm"), m < 0 ? l : `Mute for ${l}`)));
    fill(box, [
      block("monitor", "Pop-ups in the app", "On", tUntil, (m) => {
        S.ui.toastMute = m < 0 ? FOREVER : m ? now() + m * 60 : 0; saveUI(); updateBell(); draw(); after?.();
        note(m ? `Pop-ups muted ${muteText(S.ui.toastMute)}` : "Pop-ups back on", m ? "Phone alerts are not affected" : "");
      }),
      block("phone", "Phone push alerts", "On", pUntil, (m) => api("api/notifications/mute", { json: { minutes: m } }).then((r) => {
        S.mutedUntil = r.muted_until; updateBell(); draw(); after?.();
        note(m ? `Phone alerts muted ${muteText(r.muted_until)}` : "Phone alerts back on", m ? "Pop-ups in the app are not affected" : "");
      }).catch(errToast)),
    ]);
  };
  draw();
  popover(anchor, box, "menu mute-menu");
}
function openNotifications(anchor) {
  const list = h("div", { class: "nt-list" }, h("div", { class: "empty" }, "Loading…"));
  const badge = h("span", { class: "nt-count" });
  const muteBtn = h("button", { class: "icon-btn sm", title: "Mute notifications", html: icon("bell-off") });
  const p = popover(anchor, h("div", { class: "nt-pop" },
    h("div", { class: "nt-head" }, h("b", {}, "Notifications"), badge, h("div", { class: "spacer" }), muteBtn,
      h("button", { class: "icon-btn sm", title: "Mark all as read", html: icon("checks"), onclick: async () => { await api("api/notifications/read", { json: {} }); load(); } }),
      h("button", { class: "icon-btn sm danger", title: "Clear all", html: icon("trash"), onclick: async () => {
        if (await confirmBox("Clear all notifications?", "Clear all")) { await api("api/notifications", { method: "DELETE" }); load(); } } })),
    list,
    h("div", { class: "nt-foot" }, h("button", { class: "nt-all", onclick: () => { p.remove(); go("#/notifications"); } }, "Show all"))), "nt-popover");
  muteBtn.onclick = () => muteMenu($(".topbar .bell-btn") || muteBtn);  // the list closes; anchor the menu on the bell
  async function load() {
    const r = await api("api/notifications?limit=30").catch(() => null); if (!r) return;
    S.unread = r.unread; S.mutedUntil = r.muted_until; updateBell();
    badge.textContent = r.unread > 99 ? "99+" : r.unread; badge.hidden = !r.unread;
    muteBtn.classList.toggle("on", toastsMuted() || isMuted(r.muted_until));
    muteBtn.title = "Mute pop-ups or phone alerts";
    fill(list, r.items.length ? r.items.map((n) => noticeRow(n, () => p.remove())) : [h("div", { class: "empty" }, "You're all caught up")]);
  }
  load();
  const off = on((m) => { if (!document.body.contains(list)) return off(); if (m.type === "notice") load(); });
}

/** #/notifications: everything, with filters. */
async function NotificationsView(root) {
  const KINDS = [["", "All"], ["detection,package_removed", "Detections"], ["doorbell", "Doorbell"], ["camera_offline,camera_online", "Cameras"], ["system,storage,detector", "System"]];
  let kinds = "", items = [];
  const seg = h("div", { class: "seg" });
  const list = h("div", { class: "nt-list page" });
  const more = h("button", { class: "pill", hidden: true, onclick: () => load(true) }, "Load more");
  root.append(h("div", { class: "page", style: { maxWidth: "860px" } },
    h("div", { class: "dash-head" }, h("h1", { class: "h1" }, "Notifications"), h("div", { class: "spacer" }),
      h("button", { class: "pill sm", icon: "bell-off", onclick: (e) => muteMenu(e.currentTarget, () => load()) }, "Mute"),
      h("button", { class: "pill sm", icon: "checks", onclick: async () => { await api("api/notifications/read", { json: {} }); load(); } }, "Mark all read"),
      h("button", { class: "pill sm", icon: "trash", onclick: async () => {
        if (await confirmBox("Clear all notifications?", "Clear all")) { await api("api/notifications", { method: "DELETE" }); load(); } } }, "Clear all")),
    seg, list, h("div", { class: "row", style: { justifyContent: "center", marginTop: "18px" } }, more)));
  const drawSeg = () => fill(seg, KINDS.map(([k, l]) => h("button", { class: k === kinds ? "on" : "", onclick: () => { kinds = k; drawSeg(); load(); } }, l)));
  async function load(append) {
    const before = append && items.length ? items[items.length - 1].ts : "";
    const r = await api(`api/notifications?limit=60&kinds=${kinds}${before ? `&before=${before}` : ""}`).catch((e) => (errToast(e), null)); if (!r) return;
    items = append ? items.concat(r.items) : r.items;
    S.unread = r.unread; S.mutedUntil = r.muted_until; updateBell();
    fill(list, items.length ? items.map((n) => noticeRow(n)) : [h("div", { class: "empty" }, "Nothing here")]);
    more.hidden = r.items.length < 60;
  }
  drawSeg(); load();
  onCleanup(on((m) => m.type === "notice" && load()));
}

// ============================================================================ live updates
function connectStream() {
  const es = new EventSource("api/stream");
  es.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    emit(msg);
    if (msg.type === "notice") {
      const n = msg.notice;
      S.unread = (S.unread || 0) + 1; updateBell();
      // detections already have their own toast below; show the rest (camera offline, storage, ...)
      if (n.kind !== "detection" && n.kind !== "package_removed" && toastAllowed(`n:${n.kind}:${n.camera || ""}`))
        toastX({ kind: n.kind === "camera_online" ? "success" : ["camera_offline", "storage", "detector"].includes(n.kind) ? "warn" : "info",
          title: n.title, body: n.body, onclick: () => openNotice(n), ms: 7000 });
    }
    if (msg.type === "update") { S.update = msg.update; updateChip(); }
    if (msg.type === "event_new") { clearTimeout(detCount.soon); detCount.soon = setTimeout(detCount, 1500); }
    if (msg.type === "notice_mute") { S.mutedUntil = msg.muted_until; updateBell(); }
    if (msg.type === "event_package_removed" && toastAllowed(`p:${msg.event.camera}`)) {
      const ev = msg.event;
      toastX({ img: `api/events/${ev.id}/thumb.jpg`, label: "package", title: "Package picked up", body: `${camName(ev.camera)} · ${fmtTime(ev.removed_at || now())}`,
        onclick: () => go(`#/camera/${ev.camera}?t=${Math.floor((ev.removed_at || now()) - 60)}`), ms: 8000 });
    }
    if (msg.type === "event_new") {
      const ev = msg.event;
      if ((S.ui.theme?.toasts ?? true) && toastAllowed(`e:${ev.camera}`)) toastX({ img: `api/events/${ev.id}/thumb.jpg?t=${Date.now()}`, label: ev.label, title: `${title(ev.sub_label || ev.label)} at ${camName(ev.camera)}`,
        body: fmtTime(ev.start), onclick: () => openEvent(ev.id), ms: 6000 });
      browserNotify(ev);
    }
  };
}
/** Pop-ups: not while muted, and at most one per camera (or per kind of notice) per cooldown period. */
const _lastToast = {};
function toastAllowed(key) {
  if (toastsMuted()) return false;
  const cd = +(S.ui.theme?.toastCooldown ?? 30);
  if (cd > 0 && now() - (_lastToast[key] || 0) < cd) return false;
  _lastToast[key] = now();
  return true;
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
// Settings open as a popup over the page you were on: `mounted` is that page's hash, kept alive underneath.
let mounted = null, sheet = null, sheetCleanup = [];
const isSettings = (hash) => /^#\/settings(\/|\?|$)/.test(hash || "");
function closeSettings() { location.hash = mounted || "#/home"; }
function dropSheet() {
  sheetCleanup.forEach((fn) => { try { fn(); } catch {} });
  sheetCleanup = [];
  sheet?.remove(); sheet = null;
  document.body.classList.remove("sheet-open");
}
function openSheet(parts, q) {
  sheetCleanup.forEach((fn) => { try { fn(); } catch {} });
  $$(".popover").forEach((p) => p.remove());
  if (!sheet) {
    sheet = h("div", { class: "s-overlay", onmousedown: (e) => { if (e.target === sheet) closeSettings(); } },
      h("div", { class: "s-sheet", role: "dialog", "aria-modal": "true", "aria-label": "Settings" },
        h("div", { class: "s-sheet-body" }),
        h("button", { class: "s-close icon-btn", title: "Close (Esc)", "aria-label": "Close settings", html: icon("x"), onclick: closeSettings })));
    document.body.append(sheet);
    document.body.classList.add("sheet-open");
  }
  const box = $(".s-sheet-body", sheet);
  box.replaceChildren();
  const under = cleanup; cleanup = [];
  SettingsView(box, parts, q);
  sheetCleanup = cleanup; cleanup = under;
}
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && sheet && !$(".modal-bg, .popover")) closeSettings();
});
function route() {
  const hash = location.hash || "#/home";
  const [path0, query0] = hash.slice(2).split("?");
  if (isSettings(hash) && !EMBED) {
    if (!mounted) { mounted = "#/home"; mountView("#/home"); }  // opened straight from a link: put home behind it
    openSheet(path0.split("/"), Object.fromEntries(new URLSearchParams(query0 || "")));
    markNav("settings");
    return;
  }
  const wasOpen = !!sheet;
  dropSheet();
  if (wasOpen && hash === mounted) { markNav((mounted.slice(2).split(/[/?]/)[0]) || "home"); return; }  // closing settings: the page underneath is still there, as you left it
  mountView(hash);
}
const markNav = (section) => $$(".rail a").forEach((a) => a.classList.toggle("active", a.dataset.nav === section));
function mountView(hash) {
  mounted = hash;
  cleanup.forEach((fn) => { try { fn(); } catch {} });
  cleanup = [];
  $$(".popover").forEach((p) => p.remove());
  const [path, query] = hash.slice(2).split("?");
  const parts = path.split("/");
  const q = Object.fromEntries(new URLSearchParams(query || ""));
  const view = $("#view");
  view.replaceChildren();
  view.scrollTop = 0;
  const section = parts[0] || "home";
  markNav(section);
  const views = { home: HomeView, cameras: CamviewView, detections: DetectionsView, camera: CameraView, search: SearchView,
    faces: FacesView, system: SystemView, settings: SettingsView, notifications: NotificationsView, episodes: EpisodesView, recordings: RecordingsView };
  (views[section] || HomeView)(view, parts, q);
}
const go = (hash) => { if (location.hash === hash) route(); else location.hash = hash; };
/** Layout choices (panel sizes, open tabs) saved to the account, so they're the same in every browser and the app. */
const layout = (key, def) => { const v = S.ui?.layout?.[key]; if (v !== undefined && v !== null) return v; try { const l = localStorage.getItem(key); if (l !== null && l !== "") return l; } catch {} return def; };
const setLayout = (key, val) => { S.ui.layout = { ...(S.ui.layout || {}), [key]: val }; try { localStorage.setItem(key, val ?? ""); } catch {} saveUI(); };

// ============================================================================ updates
/** Admins: ask the server whether a newer Sentinel is out (it checks GitHub every few hours) and show the top-bar chip. */
async function checkUpdate(refresh = false) {
  if (!can("settings")) return null;
  clearTimeout(checkUpdate.timer);
  checkUpdate.timer = setTimeout(() => checkUpdate(), 30 * 60 * 1000);
  try { S.update = await api(`api/system/update${refresh ? "?refresh=1" : ""}`); } catch { return null; }
  updateChip();
  return S.update;
}
function updateChip() {
  const chip = $(".topbar .upd-chip"); if (!chip) return;
  const u = S.update, on = !!(u && u.available && u.latest && u.latest !== S.version);
  chip.hidden = !on;
  if (on) $(".upd-lbl", chip).textContent = `Update to v${u.latest}`;
  $(".ver-chip")?.classList.toggle("has-update", on);
}
/** Install the newest version: confirm, start it, then follow its progress through the service restart. */
async function runUpdate(target) {
  if (!(await confirmBox(`Update Sentinel from v${S.version} to v${target}? Recording and live view stop for a minute or two while it installs and restarts. Your configuration is backed up first.`, "Update now"))) return;
  try { await api("api/system/update", { method: "POST" }); } catch (e) { errToast(e); return; }
  const stepEl = h("span", {}, "Starting…");
  const logEl = h("pre", { class: "upd-log" });
  const det = h("details", { class: "upd-det" }, h("summary", {}, "Show details"), logEl);
  const m = modal("Updating Sentinel", h("div", {}, h("div", { class: "row", style: { gap: "16px", padding: "10px 0" } },
    h("div", { class: "spin", style: { position: "static", margin: 0 } }), stepEl), det), { width: "560px" });
  let lost = false;
  for (let i = 0; i < 600 && m.el.isConnected; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    let st;
    try { st = await fetch("api/system/update/status", { credentials: "same-origin" }).then((r) => (r.ok ? r.json() : null)); } catch { st = null; }
    if (!st) { lost = true; stepEl.textContent = "Restarting Sentinel…"; continue; }
    if (st.log) { logEl.textContent = st.log; logEl.scrollTop = logEl.scrollHeight; }
    stepEl.textContent = st.step || "Working…";
    if (st.state === "failed") {
      m.close();
      modal("Update failed", h("div", {}, h("p", {}, st.step || "The update didn't finish."), h("p", { class: "muted" }, "Sentinel is still on the old version. The full log is in /var/log/sentinel-update.log."),
        h("pre", { class: "upd-log" }, st.log || "")), { width: "620px" });
      return;
    }
    if (st.state === "done" && (st.current === target || (lost && st.current !== S.version))) {
      stepEl.textContent = `Updated to v${st.current}. Reloading…`;
      await new Promise((r) => setTimeout(r, 1200));
      location.reload();
      return;
    }
  }
}

// ============================================================================ detections today
/** Top-bar counter: detections since local midnight, with a per-kind breakdown on hover. Refreshes on new events. */
async function detCount() {
  const chip = $(".topbar .det-chip"); if (!chip) return;
  clearTimeout(detCount.timer);
  detCount.timer = setTimeout(detCount, 5 * 60 * 1000);
  const d = new Date(); d.setHours(0, 0, 0, 0);
  let r; try { r = await api(`api/events/stats?after=${d / 1000}`); } catch { return; }
  $(".det-n", chip).textContent = r.total > 9999 ? "9999+" : String(r.total);
  const kinds = {};
  for (const [l, n] of Object.entries(r.by_label || {})) { const k = kindOf(l); kinds[k] = (kinds[k] || 0) + n; }
  const names = { person: ["person", "people"], vehicle: ["vehicle", "vehicles"], animal: ["animal", "animals"], package: ["package", "packages"], other: ["other", "other"] };
  const parts = Object.entries(kinds).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} ${names[k][n === 1 ? 0 : 1]}`);
  const tip = `${r.total} detection${r.total === 1 ? "" : "s"} today` + (parts.length ? `: ${parts.join(", ")}` : "");
  chip.title = tip; chip.setAttribute("aria-label", tip);
}
// The day rolls over at midnight: reset the counter then.
setInterval(() => { const n = new Date(); if (n.getHours() === 0 && n.getMinutes() === 0 && n.getSeconds() < 30) detCount(); }, 30000);

// ============================================================================ Home Assistant
/** Dock icon that's only there while Home Assistant is connected (MQTT, or its API for the Reolink plugin). */
async function checkHA() {
  clearTimeout(checkHA.timer);
  checkHA.timer = setTimeout(checkHA, 30000);
  let st = null;
  try { st = await api("api/ha/status"); } catch { return; }
  const slot = $(".rail .ha-slot"); if (!slot) return;
  slot.hidden = !st.connected;
  if (st.connected) {
    const how = st.via.map((v) => (v === "mqtt" ? "MQTT" : "API")).join(" and ");
    const txt = `Home Assistant connected · ${how}${st.version ? ` · ${st.version}` : ""}`;
    const a = $(".ha-dock", slot);
    if (st.url) { a.href = st.url; a.target = "_blank"; a.rel = "noopener"; }
    else { a.href = can("settings") ? "#/settings/mqtt" : "#/home"; a.removeAttribute("target"); }
    $(".tip", slot).textContent = st.url ? `Open Home Assistant · ${how}` : txt; a.setAttribute("aria-label", st.url ? `Open Home Assistant (${txt})` : txt);
    a.title = txt;
  }
}

// ============================================================================ overlay scroll bars
/** Native scroll bars are hidden (app.css). This draws a thin one over whatever is scrolling, only while it scrolls,
 *  in the app's own colours; it can be dragged with a mouse, and fades out a second after scrolling stops. */
(function overlayScrollbars() {
  const bars = { y: null, x: null };
  let target = null, timer = 0, drag = null, hover = false;
  const el = (axis) => {
    if (!bars[axis]) {
      const b = bars[axis] = document.createElement("div");
      b.className = `osb osb-${axis}`; b.setAttribute("aria-hidden", "true");
      b.addEventListener("pointerenter", () => { hover = true; clearTimeout(timer); });
      b.addEventListener("pointerleave", () => { hover = false; if (!drag) hideSoon(); });
      b.addEventListener("pointerdown", (e) => {
        if (!target) return;
        e.preventDefault(); b.setPointerCapture(e.pointerId); b.classList.add("drag");
        drag = { axis, start: axis === "y" ? e.clientY : e.clientX, pos: axis === "y" ? target.scrollTop : target.scrollLeft, ratio: b._ratio || 1 };
      });
      b.addEventListener("pointermove", (e) => {
        if (!drag || !target) return;
        const d = ((drag.axis === "y" ? e.clientY : e.clientX) - drag.start) * drag.ratio;
        if (drag.axis === "y") target.scrollTop = drag.pos + d; else target.scrollLeft = drag.pos + d;
      });
      const end = () => { if (!drag) return; drag = null; b.classList.remove("drag"); if (!hover) hideSoon(); };
      b.addEventListener("pointerup", end); b.addEventListener("pointercancel", end);
      document.body.append(b);
    }
    return bars[axis];
  };
  function hideSoon() {
    clearTimeout(timer);
    timer = setTimeout(() => { if (hover || drag) return; for (const b of Object.values(bars)) b?.classList.remove("on"); }, 1000);
  }
  function show(sc) {
    const root = sc === document.scrollingElement;
    const r = root ? { top: 0, left: 0, width: innerWidth, height: innerHeight } : sc.getBoundingClientRect();
    if (!root && (!r.width || !r.height)) return;
    const top = r.top + (root ? 0 : sc.clientTop), left = r.left + (root ? 0 : sc.clientLeft);
    for (const axis of ["y", "x"]) {
      const total = axis === "y" ? sc.scrollHeight : sc.scrollWidth, view = axis === "y" ? sc.clientHeight : sc.clientWidth;
      const pos = axis === "y" ? sc.scrollTop : sc.scrollLeft;
      if (total <= view + 1) { bars[axis]?.classList.remove("on"); continue; }
      const b = el(axis), track = view - 8, len = Math.max(28, track * view / total), max = total - view;
      const at = 4 + (track - len) * Math.min(1, Math.max(0, pos / max));
      b._ratio = max / Math.max(1, track - len);
      if (axis === "y") Object.assign(b.style, { top: `${top + at}px`, left: `${left + (sc.clientWidth || view) - 9}px`, height: `${len}px` });
      else Object.assign(b.style, { left: `${left + at}px`, top: `${top + view - 9}px`, width: `${len}px` });
      b.classList.add("on");
    }
    hideSoon();
  }
  document.addEventListener("scroll", (e) => {
    const sc = e.target === document ? document.scrollingElement : e.target;
    if (!(sc instanceof Element)) return;
    if (target !== sc && !drag) target = sc;
    if (sc === target) show(sc);
  }, { capture: true, passive: true });
})();

// ============================================================================ boot
async function boot() {
  try { S.ui.theme = JSON.parse(localStorage.getItem("theme") || "null") || undefined; } catch {}
  applyTheme();
  const st = await fetch("api/auth/status").then((r) => r.json()).catch(() => null);
  if (!st) { document.body.append(h("div", { class: "empty" }, "Can't reach Sentinel.")); return; }
  if (st.auth_required && !st.authenticated) { showLogin(); return; }
  sessionStorage.removeItem("justSignedIn");
  S.user = st.username; S.version = st.version;
  [S.config, S.ui] = await Promise.all([api("api/config"), api("api/ui")]);
  S.me = S.config.me || st.me || { admin: true, owner: true, perms: [] };
  S.ui = S.ui || {};
  applyTheme();
  matchMedia("(prefers-color-scheme: light)").addEventListener("change", applyTheme);
  if (!$(".app")) renderShell();
  connectStream(); refreshUnread(); checkUpdate(); checkHA(); detCount();
  window.addEventListener("hashchange", () => { document.querySelectorAll(".modal-bg").forEach((m) => m.remove()); route(); });
  if (!location.hash) location.hash = "#/home"; else route();
}
document.addEventListener("DOMContentLoaded", boot);
