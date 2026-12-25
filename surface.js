"use strict";

// Turns the Windows UI tree into the ranked, ref-labelled surface the model sees.
const { slugify, truncate, redactUrl } = require("./util");

const TYPE = { 50000: "button", 50002: "checkbox", 50003: "combobox", 50004: "textbox", 50005: "link",
  50011: "menuitem", 50013: "radio", 50015: "slider", 50016: "spinbutton", 50019: "tab", 50024: "treeitem", 50031: "button" };
const DOCUMENT = 50030, TEXT = 50020, COMBO = 50003, WINDOW = 50032, PANE = 50033;
const ARIA_ACTIONABLE = new Set(["button", "link", "textbox", "searchbox", "combobox", "checkbox", "radio", "switch",
  "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "option", "slider", "treeitem", "spinbutton"]);
const LANDMARK = { 80001: "form", 80002: "main", 80003: "navigation", 80004: "search" };
const ARIA_LANDMARK = new Set(["main", "navigation", "form", "search", "banner", "contentinfo", "complementary", "dialog", "alertdialog", "region"]);
const REGION_PRIORITY = { "browser-dialog": -1, dialog: 0, alertdialog: 0, form: 1, main: 2, search: 3, navigation: 4,
  banner: 5, complementary: 6, contentinfo: 7 };
const ROLE_SCORE = { button: 100, searchbox: 100, textbox: 95, combobox: 95, link: 90, menuitem: 85, tab: 85,
  checkbox: 80, radio: 80, switch: 80, slider: 70, generic: 55, text: 10 };
const SENSITIVE_RE = require("./mask").SENSITIVE;

/**
 * Stable refs: an element keeps its ref for as long as it lives, and a ref is
 * never silently handed to a different element when names repeat.
 */
class RefBook {
  constructor() { this.reset(); }
  reset() {
    this.byId = new Map();
    this.used = new Set();
    this.ambiguous = new Set();
    this.page = null;
  }
  assign(items, page) {
    if (page !== this.page) { this.reset(); this.page = page; }
    const count = new Map();
    for (const it of items) count.set(it.base, (count.get(it.base) || 0) + 1);
    for (const [base, n] of count) if (n > 1) this.ambiguous.add(base);
    const taken = new Set();
    for (const it of items) {
      const old = this.byId.get(it.id);
      if (old && old.base === it.base && !taken.has(old.ref)) { it.ref = old.ref; taken.add(old.ref); }
    }
    for (const it of items) {
      if (it.ref) continue;
      let ref = it.base;
      for (let i = 2; taken.has(ref) || (this.ambiguous.has(it.base) && this.used.has(ref)); i++) ref = `${it.base}-${i}`;
      it.ref = ref;
      taken.add(ref);
    }
    for (const it of items) {
      this.byId.set(it.id, { ref: it.ref, base: it.base });
      this.used.add(it.ref);
    }
  }
}

function pageKey(url) {
  try { const u = new URL(url); return u.origin + u.pathname; } catch { return String(url); }
}

function roleOf(n) {
  if (ARIA_ACTIONABLE.has(n.ar)) return n.ar;
  if (TYPE[n.t]) return TYPE[n.t];
  const focusable = n.k & 32;
  if (focusable && n.n && n.t !== DOCUMENT && n.t !== PANE && n.t !== WINDOW) return "generic";
  return null;
}

function formatItem(it) {
  const marks = [];
  if (it.focused) marks.push("focus");
  if (it.disabled) marks.push("disabled");
  if (it.checked) marks.push("checked");
  if (it.offscreen) marks.push("offscreen");
  if (["textbox", "searchbox", "combobox", "spinbutton"].includes(it.role)) {
    marks.push(!it.value ? "empty" : `value:"${it.sensitive ? "•••" : truncate(it.value, 24)}"`);
  }
  return `[ref=${it.ref}] "${truncate(it.name, 48)}"${marks.length ? " " + marks.join(" ") : ""}`;
}

function formatGroups(items) {
  const byRegion = new Map();
  for (const it of items) {
    if (!byRegion.has(it.region)) byRegion.set(it.region, []);
    byRegion.get(it.region).push(it);
  }
  return [...byRegion.values()]
    .sort((a, b) => (REGION_PRIORITY[a[0].regionRole] ?? 8) - (REGION_PRIORITY[b[0].regionRole] ?? 8))
    .map(g => [`[${g[0].region}]`, ...g.map(it => "  " + formatItem(it))].join("\n"))
    .join("\n");
}

/** raw = the helper's snapshot: a flat node list where p is the parent's index */
function buildSnapshot(raw, { book, scrub = s => s, urlProblem = () => null, maxItems = 80, viewportOnly = false } = {}) {
  const nodes = raw.nodes;
  const info = [];       // per node: region, frame url, blocked reason, inside an actionable element / combobox
  const items = [], texts = [], outline = [], regionTexts = {};
  let pageText = "", visibleText = "", blockedFrames = Number(raw.blockedFrames || 0);
  const box = raw.page && raw.page.w ? raw.page : null;
  const onScreen = n => !box || (n.w > 0 && n.h > 0 && n.x < box.x + box.w && n.x + n.w > box.x &&
    n.y < box.y + box.h && n.y + n.h > box.y);

  const seen = new Set(); // a popup can show up twice in the tree
  nodes.forEach((n, i) => {
    n.n = scrub(n.n);
    n.v = scrub(n.v);
    const up = n.p >= 0 ? info[n.p] : { region: "page", regionRole: "", frame: raw.url, blocked: null, inside: false, combo: false };
    const me = { ...up };
    const chrome = !!(n.k & 64);
    if (chrome) { me.region = "browser-dialog"; me.regionRole = "browser-dialog"; me.blocked = null; }
    const landmark = ARIA_LANDMARK.has(n.ar) ? n.ar : LANDMARK[n.lm];
    if (landmark && !chrome) {
      me.region = truncate(n.n || landmark, 40);
      me.regionRole = landmark;
    }
    // a frame with no readable address gets "" so secrets are refused there
    if (n.t === DOCUMENT) {
      me.frame = /^[a-z]+:/i.test(n.v) ? n.v : (n.p >= 0 ? "" : raw.url);
      if (!chrome && n.p >= 0 && me.frame) {
        const why = urlProblem(me.frame);
        if (why) { me.blocked = why; if (!up.blocked) blockedFrames++; }
      }
    }
    info[i] = me;
    if (me.blocked && !chrome) return; // defense in depth: skip blocked iframe content
    if (seen.has(n.id)) return;
    if (n.id) seen.add(n.id);
    if (n.v && n.t !== DOCUMENT && SENSITIVE_RE.test(n.n)) n.v = "•••";
    else if (/^https?:\/\//i.test(n.v)) n.v = redactUrl(n.v);

    if (n.n && onScreen(n)) visibleText += n.n + "\n";

    if (n.n && (n.t === TEXT || (chrome && !roleOf(n)))) {
      pageText += n.n + "\n";
      if (me.regionRole) regionTexts[me.region] = ((regionTexts[me.region] || "") + " " + n.n).slice(0, 600);
    } else if (n.n) pageText += n.n + "\n";

    const heading = n.hl > 80050 ? n.hl - 80050 : n.ar === "heading" ? 2 : 0;
    if (heading && n.n) outline.push(`h${heading}: ${truncate(n.n, 80)}`);
    else if (landmark && !chrome) outline.push(`landmark: ${truncate(n.n || landmark, 60)}`);

    let role = roleOf(n);
    if (up.combo) role = null; // <select> options are chosen with browser_select
    const password = !!(n.k & 4);
    const entry = {
      id: n.id, index: i, name: truncate(n.n, 120), rawName: n.n, expect: n.orig !== undefined ? n.orig : n.n, value: n.v,
      sensitive: password || SENSITIVE_RE.test(n.n), password,
      disabled: !(n.k & 1), offscreen: !!(n.k & 2), focused: !!(n.k & 8), checked: !!(n.k & 16),
      chrome, region: me.region, regionRole: me.regionRole, frameUrl: me.frame,
      onScreen: chrome || !!(n.k & 8) || onScreen(n),
    };
    if (role && (entry.name || role === "textbox" || role === "combobox")) {
      items.push({ ...entry, role });
      me.inside = true;
    } else if (n.t === TEXT && entry.name && !up.inside) {
      texts.push({ ...entry, role: "text" });
    }
    if (n.t === COMBO) me.combo = true;
  });

  const all = [...items, ...texts];
  for (const it of all) it.base = `${slugify(it.region)}.${it.role}${it.name ? "." + slugify(it.name) : ""}`;
  book.assign(all, pageKey(raw.url));

  const refIndex = new Map(), values = {};
  for (const it of all) refIndex.set(it.ref, it);
  for (const it of items) values[it.ref] = it.value || "";

  const pool = viewportOnly ? items.filter(it => it.onScreen) : items;
  const score = it => (ROLE_SCORE[it.role] ?? 60) + (it.focused ? 20 : 0) + (it.chrome ? 200 : 0) -
    (it.disabled ? 1000 : 0) - (it.offscreen ? 30 : 0) - it.index * 0.01;
  const shown = [...pool].sort((a, b) => score(b) - score(a)).slice(0, maxItems);
  let surfaceText = formatGroups(shown) || "(no actionable elements — try browser_read)";
  if (pool.length > shown.length) surfaceText += `\n… +${pool.length - shown.length} more — use browser_find(intent="…")`;
  if (viewportOnly && pool.length < items.length) {
    surfaceText += `\n(+${items.length - pool.length} off screen: browser_find reaches them, or scroll)`;
  }
  if (raw.fileDialog) surfaceText = "(a file dialog is open: use browser_upload, or click Cancel)\n" + surfaceText;
  if (blockedFrames > 0) surfaceText += `\n(${blockedFrames} iframe(s) hidden: outside allowed sites)`;
  if (raw.truncated) surfaceText += "\n(very large page: the tree was cut off)";

  return {
    title: scrub(raw.title),
    url: truncate(scrub(raw.url), 300),
    fullUrl: raw.url,
    page: raw.page,
    tabs: raw.tabs,
    nodes,
    items: all,
    total: items.length,
    refIndex,
    values,
    regionTexts,
    pageText,
    visibleText,
    outline: outline.slice(0, 15).join("\n"),
    surfaceText,
  };
}

function findMatches(snap, intent, limit = 12) {
  const words = String(intent).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (!words.length) return [];
  const exact = String(intent).toLowerCase().trim();
  return snap.items
    .map(it => {
      const nameLow = it.name.toLowerCase();
      const hay = `${nameLow} ${it.role} ${it.region.toLowerCase()}`;
      let s = 0;
      for (const w of words) if (hay.includes(w)) s += 1 + Math.min(w.length, 8) / 8;
      if (s && nameLow === exact) s += 3;
      else if (s && nameLow.includes(exact)) s += 1.5;
      return { it, s: s + (s && it.role !== "text" ? 0.5 : 0) };
    })
    .filter(x => x.s > 0)
    .sort((a, b) => b.s - a.s || a.it.index - b.it.index)
    .slice(0, limit);
}

/** Pick the single best actionable element matching text (used by semantic targets in browser_act). */
function findBestRef(snap, intent) {
  const hits = findMatches(snap, intent, 5).filter(x => x.it.role !== "text" && !x.it.disabled);
  return hits.length ? hits[0].it : null;
}

function findSurface(snap, intent, limit = 12) {
  if (!String(intent).trim()) return "(empty intent)";
  const hits = findMatches(snap, intent, limit).map(x => x.it);
  const body = hits.length ? formatGroups(hits) : "(no matches — use browser_snapshot)";
  return `${body}\nsummary: ${snap.total} actionable elements on "${redactUrl(snap.url)}"`;
}

/** Indented view of the tree under one element (replaces raw HTML). */
function rawTree(snap, index = 0, max = 6000) {
  const depth = new Map([[index, 0]]);
  const lines = [];
  let size = 0;
  for (let i = index; i < snap.nodes.length; i++) {
    const n = snap.nodes[i];
    if (i !== index) {
      if (!depth.has(n.p)) continue;
      depth.set(i, depth.get(n.p) + 1);
    }
    if (!n.n && !n.v && !n.ar) continue;
    const line = `${"  ".repeat(Math.min(depth.get(i), 12))}${TYPE[n.t] || n.ar || (n.t === TEXT ? "text" : "node")} "${truncate(n.n, 80)}"` +
      (n.v ? ` = "${truncate(n.v, 80)}"` : "");
    size += line.length + 1;
    if (size > max) { lines.push("… (cut)"); break; }
    lines.push(line);
  }
  return lines.join("\n") || "(empty)";
}

module.exports = { RefBook, buildSnapshot, findSurface, findBestRef, rawTree, formatItem };
