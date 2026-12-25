"use strict";

const fs = require("fs");
const path = require("path");

function slugify(text) {
  return (
    String(text || "")
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "unnamed"
  );
}

const INVISIBLE_RE = /[\u00AD\u034F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

function stripInvisible(s) {
  return String(s == null ? "" : s).replace(INVISIBLE_RE, "");
}

function truncate(s, n = 120) {
  s = stripInvisible(s)                   // invisible text (incl. soft hyphens) used to hide words/instructions
    .replace(/[\u2500-\u257F]/g, "-")   // page text cannot forge briefing block markers
    .replace(/\[ref=/gi, "(ref=")       // ...or fake refs
    .replace(/\s+/g, " ")
    .trim();
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

/** localhost, private ranges, link-local, carrier NAT, IPv6 local & NAT64 */
function isPrivateHost(host) {
  const h = String(host || "").toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return true;
  if (h.includes(":")) {
    return h === "::1" || h === "::" || /^f[cd]/.test(h) || /^fe[89ab]/.test(h) ||
      h.startsWith("::ffff:") || /^64:ff9b:(?:1:)?/.test(h);
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) {
    const [a, b] = h.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  return false;
}

const SENSITIVE_PARAM_RE = /token|secret|pass(wd|word)?|auth|session|sig|signature|api[-_]?key|access[_-]?key|code|reset|credential/i;

/** Hide secrets carried in a URL: query, #fragment and user:password@ */
function redactUrl(u) {
  try {
    const x = new URL(String(u));
    let hit = false;
    for (const k of [...x.searchParams.keys()]) {
      if (SENSITIVE_PARAM_RE.test(k)) { x.searchParams.set(k, "***"); hit = true; }
    }
    if (x.hash.includes("=") && SENSITIVE_PARAM_RE.test(x.hash)) { x.hash = "***"; hit = true; }
    if (x.username || x.password) { x.username = ""; x.password = ""; hit = true; }
    return hit ? x.toString() : String(u);
  } catch {
    return String(u);
  }
}

/** Non-blocking append-only JSONL audit writer (never logs secret values or typed text). */
function makeAuditor(file) {
  if (!file) return () => {};
  let ready = false;
  return entry => {
    try {
      if (!ready) { fs.mkdirSync(path.dirname(file), { recursive: true }); ready = true; }
      const line = JSON.stringify({ ts: new Date().toISOString(), ...entry }) + "\n";
      fs.appendFile(file, line, () => {});
    } catch { /* never break tool calls if audit disk write fails */ }
  };
}

function log(...args) {
  // stdio transport: stdout is reserved for JSON-RPC. Logs go to stderr.
  console.error(`[mcp-browser ${new Date().toISOString()}]`, ...args);
}

module.exports = { slugify, stripInvisible, truncate, log, redactUrl, isPrivateHost, makeAuditor };
