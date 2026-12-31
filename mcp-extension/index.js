#!/usr/bin/env node
// Connects Claude Desktop (which talks to local programs over stdin/stdout) to Sentinel's MCP server on the network.
// Each line in is one JSON-RPC message; it's posted to <address>/mcp and the answer goes out as one line.
// No dependencies: Claude Desktop runs this with its own Node.
"use strict";
const readline = require("readline");

const address = (process.env.SENTINEL_URL || "").trim().replace(/\/+$/, "").replace(/\/mcp$/, "");
const token = (process.env.SENTINEL_TOKEN || "").trim();
const base = /^https?:\/\//i.test(address) ? address : `http://${address}`;

const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");

function why(e) {
  const code = (e.cause && e.cause.code) || e.code || e.name;
  if (/CERT|SELF_SIGNED|TLS|ALTNAME/.test(String(code))) return `its HTTPS certificate isn't trusted (${code}). On your own network, use the http:// address with port 5080`;
  if (code === "TimeoutError") return "it didn't answer in time";
  return String(code || e.message);
}

async function forward(line) {
  let msg;
  try { msg = JSON.parse(line); } catch { return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Not valid JSON" } }); }
  const wantsAnswer = msg && typeof msg === "object" && "id" in msg && "method" in msg;
  const fail = (text) => { console.error(text); if (wantsAnswer) send({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: text } }); };
  if (!address || !token) return fail("Set Sentinel's address and an API token in this extension's settings");
  try {
    const r = await fetch(`${base}/mcp`, {
      method: "POST", body: line, signal: AbortSignal.timeout(150000), redirect: "error",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${token}` },
    });
    if (r.status === 202) return;
    if (r.status === 401) return fail("Sentinel didn't accept the API token. Make a new one in Sentinel: Settings → Account");
    const text = await r.text();
    let out;
    try { out = JSON.parse(text); } catch { /* not Sentinel's MCP server */ }
    if (out && (out.jsonrpc || Array.isArray(out))) return send(out);
    if (r.status === 404 || r.status === 405) return fail(`${base} has no MCP server. It needs Sentinel 2.28 or newer`);
    fail(`Sentinel answered ${r.status}${out && typeof out.error === "string" ? `: ${out.error}` : ""}`);
  } catch (e) {
    fail(`Couldn't reach Sentinel at ${base}: ${why(e)}`);
  }
}

// When Claude closes the pipe, answers still on their way are written first; then Node exits by itself.
readline.createInterface({ input: process.stdin, crlfDelay: Infinity }).on("line", (l) => { if (l.trim()) forward(l); });
