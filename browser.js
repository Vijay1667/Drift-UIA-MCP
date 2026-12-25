"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { Driver } = require("./driver");
const { makePolicy, normalizeCheck, RISKY_PAGE, CHROME_OK, CHROME_ASK } = require("./policy");
const { RefBook, buildSnapshot, findSurface, findBestRef, rawTree } = require("./surface");
const { interpret } = require("./interpreter");
const { buildBriefing, computeDelta } = require("./context");
const { maskSnapshot, cleanOutput } = require("./mask");
const { truncate, redactUrl, makeAuditor, log } = require("./util");

const sleep = ms => new Promise(r => setTimeout(r, ms));
const pageKey = u => { try { const x = new URL(u); return x.origin + x.pathname; } catch { return u; } };
const DOCUMENT = 50030;

/** Drop non-chrome nodes inside any nested iframe whose readable URL fails policy. */
function stripBlockedFrames(raw, urlProblem) {
  const blockedState = new Array(raw.nodes.length).fill(false);
  const kept = [];
  const remap = new Map();
  let blockedFrames = 0;
  for (let i = 0; i < raw.nodes.length; i++) {
    const n = raw.nodes[i];
    const chrome = !!(n.k & 64);
    const parentBlocked = n.p >= 0 ? blockedState[n.p] : false;
    let isBlocked = !chrome && parentBlocked;
    if (!chrome && n.t === DOCUMENT && n.p >= 0 && /^[a-z]+:/i.test(n.v)) {
      if (urlProblem(n.v)) {
        isBlocked = true;
        if (!parentBlocked) blockedFrames++;
      }
    }
    blockedState[i] = isBlocked;
    if (isBlocked) continue;
    const newParent = n.p >= 0 && remap.has(n.p) ? remap.get(n.p) : -1;
    remap.set(i, kept.length);
    kept.push(newParent === n.p ? n : { ...n, p: newParent });
  }
  return blockedFrames ? { ...raw, nodes: kept, blockedFrames } : raw;
}

const BROWSERS = {
  edge: { exe: "msedge.exe", dirs: e => [e["ProgramFiles(x86)"], e.ProgramFiles, "C:\\Program Files (x86)", "C:\\Program Files"], sub: ["Microsoft", "Edge", "Application"] },
  chrome: { exe: "chrome.exe", dirs: e => [e.ProgramFiles, e["ProgramFiles(x86)"], e.LOCALAPPDATA, "C:\\Program Files"], sub: ["Google", "Chrome", "Application"] },
};

/** The <option> nodes inside one dropdown. */
function optionsOf(snap, id) {
  const at = snap.nodes.findIndex(n => n.id === id);
  if (at < 0) return [];
  const inside = new Set([at]), found = [];
  snap.nodes.forEach((n, i) => {
    if (!inside.has(n.p)) return;
    inside.add(i);
    if (n.t === 50007 && n.n) found.push(n);
  });
  return found;
}

class BrowserManager {
  constructor({ env = process.env, driver } = {}) {
    this.env = env;
    this.policy = makePolicy(env);
    this.driver = driver || new Driver({ env });
    this.driver.onExit = () => this.invalidate();
    this.kind = BROWSERS[env.BROWSER] || BROWSERS.edge;
    this.mine = env.BROWSER_ATTACH === "mine"; // your everyday window instead of the separate profile
    this.profileDir = path.resolve(env.BROWSER_PROFILE_DIR ||
      path.join(env.LOCALAPPDATA || os.homedir(), "browser-uia-mcp", "profile"));
    this.book = new RefBook();
    this.view = null;     // the last snapshot the model was shown
    this.latest = null;   // the newest page read
    this.state = null;
    this.task = null;
    this.halted = null;
    this.lastShot = null;
    this.attached = false;
    this.lastSeq = null;
    this.actionTimes = [];
    this.dlCache = { dir: null, mtime: -1, files: new Set() };
    const auditPath = env.AUDIT_LOG === "off" ? null
      : (env.AUDIT_LOG || path.join(path.dirname(this.profileDir), "audit.jsonl"));
    this.audit = makeAuditor(auditPath);
    this._queue = Promise.resolve();
  }

  checkRateLimit() {
    const limit = this.env.MAX_ACTIONS_PER_MIN === undefined ? 120 : Number(this.env.MAX_ACTIONS_PER_MIN);
    if (!limit || limit <= 0) return;
    const now = Date.now();
    this.actionTimes = this.actionTimes.filter(t => now - t < 60000);
    if (this.actionTimes.length >= limit) {
      throw new Error(`rate limit reached (${limit} actions/min) — pausing to prevent runaway loops`);
    }
    this.actionTimes.push(now);
  }

  invalidate() {
    this.attached = false;
    this.view = null;
    this.latest = null;
    this.lastShot = null;
    this.book.reset();
  }

  /** One mouse, one keyboard: everything runs one at a time. */
  _locked(fn) {
    const run = this._queue.then(fn, fn);
    this._queue = run.then(() => {}, () => {});
    return run;
  }

  async call(cmd, args, opts) {
    try {
      return await this.driver.call(cmd, args, opts);
    } catch (e) {
      if (e.message.startsWith("KILL_SWITCH")) this.halted = e.message;
      if (e.message.startsWith("NO_WINDOW")) this.invalidate();
      throw e;
    }
  }

  launch() {
    const exe = this.env.BROWSER_PATH || this.kind.dirs(this.env)
      .filter(Boolean)
      .map(d => path.join(d, ...this.kind.sub, this.kind.exe))
      .find(fs.existsSync);
    if (!exe) throw new Error(`${this.kind.exe} not found — set BROWSER_PATH`);
    fs.mkdirSync(this.profileDir, { recursive: true });
    log("launching", exe);
    // no debugging port, no automation switches: an ordinary browser start
    spawn(exe, [`--user-data-dir=${this.profileDir}`, "--force-renderer-accessibility", "--no-first-run",
      "--no-default-browser-check", "about:blank"], { detached: true, stdio: "ignore" }).unref();
  }

  async ensure() {
    if (this.halted) throw new Error(this.halted);
    if (this.attached) return;
    const args = { exe: this.kind.exe, profileDir: this.profileDir, mine: this.mine,
      typeDelay: this.env.TYPE_DELAY_MS === undefined ? 0 : Number(this.env.TYPE_DELAY_MS) };
    let r = await this.call("attach", args);
    if (!r.found && !this.mine) {
      this.launch();
      for (let i = 0; i < 60 && !r.found; i++) { await sleep(250); r = await this.call("attach", args); }
    }
    if (!r.found) throw new Error(this.mine ? "open your browser first, then retry" : "the browser window did not appear");
    this.attached = true;
  }

  async snapshot({ viewportOnly = true, full = false, light = false } = {}) {
    await this.ensure();
    let raw;
    try {
      raw = await this.call("snapshot", { full, light });
    } catch (e) {
      if (!e.message.startsWith("NO_WINDOW")) throw e;
      await this.ensure();
      raw = await this.call("snapshot", { full: true, light });
    }
    const blocked = this.policy.urlProblem(raw.url);
    if (blocked) {
      raw = {
        ...raw,
        nodes: raw.nodes.filter(n => n.k & 64).map(n => ({ ...n, p: -1 })),
        tabs: (raw.tabs || []).map(t => (t.selected ? { ...t, name: "(restricted)" } : t)),
      }; // never read pages or active tab titles outside the rules
    } else {
      raw = stripBlockedFrames(raw, this.policy.urlProblem);
    }
    if (this.env.HIDE_BG_TABS === "true" && Array.isArray(raw.tabs)) {
      raw = { ...raw, tabs: raw.tabs.map(t => (t.selected ? t : { ...t, name: "(other tab)" })) };
    }
    const masked = maskSnapshot(raw, this.env); // balances and account numbers stop here
    const snap = buildSnapshot(raw, { book: this.book, scrub: this.policy.scrub,
      urlProblem: this.policy.urlProblem, maxItems: Number(this.env.MAX_SURFACE || 60), viewportOnly });
    Object.assign(snap, { money: masked.money, hide: masked.hide, popups: raw.popups, seq: raw.seq ?? null,
      at: Date.now(), scroll: raw.scroll >= 0 ? raw.scroll : null });
    if (raw.seq !== undefined) this.lastSeq = raw.seq;
    if (blocked) {
      snap.blocked = blocked;
      snap.title = "(hidden)";
      snap.surfaceText = `(page content hidden: ${blocked}. Use browser_open to go somewhere else.)\n` +
        (snap.total ? snap.surfaceText : "");
    }
    this.latest = snap;
    return snap;
  }

  /** The page before an action: reuse the last read if URL, popups and DOM event counter are unchanged. */
  async current() {
    const last = this.latest;
    if (!last || Date.now() - last.at > 15000) return this.snapshot();
    await this.ensure();
    const now = await this.call("state"); // cheap: does not read the page tree
    const seqSame = !now.hasEvents || last.seq == null || now.seq === last.seq;
    return now.url === last.fullUrl && now.popups === last.popups && seqSame ? last : this.snapshot();
  }

  /** Applied to every text result before the model sees it. */
  clean(text) {
    return cleanOutput(this.policy.scrub(text), !!(this.latest && this.latest.money), this.env);
  }

  // ---- checks ---------------------------------------------------------------
  guardPage(snap) {
    if (snap.blocked && !snap.items.some(i => i.chrome)) throw new Error(`blocked: ${snap.blocked}`);
  }

  async confirm(what, name, snap) {
    const r = await this.call("confirm", {
      text: `The AI wants to ${what}:\n\n"${truncate(name, 120)}"\n\non ${truncate(redactUrl(snap.fullUrl), 120)}\n\nAllow it?`,
    }, { timeout: 180000 });
    this.audit({ event: "confirm", what, name: truncate(this.policy.scrub(name), 120), url: redactUrl(snap.fullUrl), yes: !!r.yes });
    if (!r.yes) throw new Error("the user said NO to this action — do not retry it");
  }

  /** Decide whether an action on this element is fine, needs your OK, or is refused. */
  async gate(kind, el, snap) {
    if (!el.chrome) {
      this.guardPageContent(snap, el);
      if (["click", "hold", "check", "drag"].includes(kind) && this.policy.needsConfirm(el.name)) await this.confirm(kind, el.name, snap);
      return;
    }
    // the browser's own popups
    const name = normalizeCheck(el.rawName);
    if (kind === "hover") return;
    if (kind === "type" && el.role === "textbox") return; // prompt() boxes
    if (kind === "click" && CHROME_ASK.test(name)) return this.confirm("press the browser's button", name, snap);
    if (kind === "click" && CHROME_OK.test(name)) {
      const message = snap.nodes.filter(n => n.k & 64).map(n => n.n).join(" ");
      if (/^(ok|leave)$/i.test(name) && this.policy.needsConfirm(message)) await this.confirm(`press ${name}`, message, snap);
      return;
    }
    if (el.role === "option") throw new Error("use browser_select on the dropdown instead");
    throw new Error(`"${truncate(name, 40)}" belongs to the browser itself and is off limits — ask the user to do it`);
  }

  guardPageContent(snap, el = null) {
    if (snap.blocked) throw new Error(`blocked: ${snap.blocked}`);
    if (el && !el.chrome && el.frameUrl) {
      const why = this.policy.urlProblem(el.frameUrl);
      if (why) throw new Error(`blocked iframe: ${why}`);
    }
  }

  async resolve(ref, snap, { retry = false } = {}) {
    const find = s => s && s.refIndex.get(ref);
    const samePage = this.view && pageKey(this.view.fullUrl) === pageKey(snap.fullUrl);
    let el = (samePage && find(this.view)) || find(snap);
    if (!el) {
      if (retry) await sleep(300);
      snap = await this.snapshot(); // the element may be newer than the last read
      el = find(snap);
      if (!el && retry) { await sleep(500); snap = await this.snapshot(); el = find(snap); }
    }
    if (!el) throw new Error(`STALE: unknown ref "${ref}" — call browser_snapshot`);
    return { el, snap };
  }

  async resolveByFind(query, snap, { retry = false } = {}) {
    let el = findBestRef(snap, query);
    if (!el) {
      snap = await this.snapshot();
      el = findBestRef(snap, query);
      if (!el && retry) { await sleep(350); snap = await this.snapshot(); el = findBestRef(snap, query); }
    }
    if (!el) throw new Error(`STALE: could not find "${truncate(query, 40)}" on the page`);
    return { el, snap };
  }

  uploadPath(file) {
    if (!this.env.UPLOAD_DIR) throw new Error("uploads are off: set UPLOAD_DIR to the one folder the AI may upload from");
    const dir = fs.realpathSync(path.resolve(this.env.UPLOAD_DIR));
    const real = fs.realpathSync(path.resolve(dir, file));
    const rel = path.relative(process.platform === "win32" ? dir.toLowerCase() : dir,
      process.platform === "win32" ? real.toLowerCase() : real);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) throw new Error("that file is outside UPLOAD_DIR");
    if (!fs.statSync(real).isFile()) throw new Error("upload path must be a regular file");
    return real;
  }

  // ---- one action -----------------------------------------------------------
  async exec(kind, params, snap, notes, retry = false) {
    this.checkRateLimit();
    const element = async (ref = params.ref, find = ref === params.ref ? params.find : undefined) => {
      const r = ref !== undefined ? await this.resolve(ref, snap, { retry })
        : await this.resolveByFind(find, snap, { retry });
      snap = r.snap;
      return r.el;
    };
    const labelOf = el => params.ref || el.ref;
    const target = el => ({ id: el.id, expect: el.expect });

    switch (kind) {
      case "navigate": {
        const url = await this.policy.assertNavigable(params.url);
        await this.call("navigate", { url }, { timeout: 30000 });
        return `navigate(${redactUrl(url)})`;
      }
      case "tab": {
        await this.selectTab(params.tab);
        return `tab(${params.tab})`;
      }
      case "back": case "forward": case "reload":
        await this.call("history", { dir: kind });
        return kind;
      case "wait":
        await sleep(Math.min(Number(params.ms) || 0, 15000));
        return `wait(${params.ms}ms)`;
      case "wait_for": {
        const want = String(params.text).toLowerCase();
        const end = Date.now() + Math.min(Number(params.timeout) || 10000, 30000);
        for (;;) {
          if ((await this.snapshot({ light: true })).pageText.toLowerCase().includes(want)) return `wait_for("${truncate(params.text, 40)}")`;
          if (Date.now() > end) throw new Error(`"${truncate(params.text, 40)}" did not appear`);
          await sleep(200);
        }
      }
      case "press": {
        const key = this.policy.parseKey(params.key);
        this.guardPage(snap);
        if (snap.blocked && !["Escape", "Tab"].includes(key.key)) throw new Error(`blocked: ${snap.blocked}`);
        if (key.key === "Enter" || key.key === "Space") {
          const f = snap.items.find(i => i.focused);
          if (f && f.chrome) await this.gate("click", f, snap);
          else if (f && key.key === "Enter" && key.ctrl && ["textbox", "searchbox", "generic"].includes(f.role) && this.policy.confirmMode !== "off") {
            await this.confirm("press Ctrl+Enter (may send/submit) in", f.name || f.role, snap);
          } else if (f && ["button", "link", "menuitem", "generic"].includes(f.role) && this.policy.needsConfirm(f.name)) {
            await this.confirm(`press ${key.key} on`, f.name, snap);
          } else if (RISKY_PAGE.test(`${snap.title} ${snap.fullUrl}`)) {
            await this.confirm(`press ${key.key} on a sensitive page`, snap.title, snap);
          } else if (!f && snap.items.some(i => i.chrome)) throw new Error("a browser popup is open: click its button by ref instead");
        }
        await this.call("press", key);
        return `press(${params.key})`;
      }
      case "scroll": {
        this.guardPageContent(snap);
        const dir = String(params.dir || "down").toLowerCase();
        const move = params.px ? { px: Number(params.px) }
          : { down: { screen: 1 }, up: { screen: -1 }, top: { px: -100000 }, bottom: { px: 100000 } }[dir];
        if (!move) throw new Error("scroll text must be down, up, top or bottom");
        await this.call("scroll", params.ref !== undefined || params.find !== undefined ? { ...target(await element()), ...move } : move);
        return `scroll(${dir})`;
      }
      case "click": case "double_click": case "hold": {
        const el = await element();
        const isHold = kind === "hold";
        await this.gate(isHold ? "hold" : "click", el, snap);
        const button = ["left", "right", "middle"].includes(params.button) ? params.button : "left";
        const count = kind === "double_click" || params.double ? 2 : 1;
        const holdMs = isHold ? Math.min(Math.max(Number(params.ms) || 800, 100), 8000) : 0;
        await this.call("click", { ...target(el), button, count, holdMs });
        return `${count === 2 ? "double_click" : kind}(${labelOf(el)}${button !== "left" ? ", " + button : ""})`;
      }
      case "hover": {
        const el = await element();
        await this.gate("hover", el, snap);
        await this.call("hover", target(el));
        return `hover(${labelOf(el)})`;
      }
      case "type": {
        if (String(params.text).includes("••")) throw new Error("that value is hidden from you and cannot be copied: ask the user to type it");
        const el = await element();
        await this.gate("type", el, snap);
        const secret = this.policy.resolveSecrets(params.text, [snap.fullUrl, el.frameUrl]);
        if (secret.used) {
          if (el.chrome) throw new Error("secrets are never typed into browser popups");
          if (secret.requirePassword && !el.password) {
            throw new Error("secrets may only go into password fields (set BROWSER_SECRET_TEXT_<NAME>=true only for non-password values)");
          }
        }
        if (params.submit && RISKY_PAGE.test(`${snap.title} ${snap.fullUrl}`)) await this.confirm("submit on a sensitive page", el.name, snap);
        const r = await this.call("type", { ...target(el), text: secret.value, submit: !!params.submit,
          onlyIfPassword: secret.used && secret.requirePassword, isSecret: secret.used }, { timeout: 120000 });
        if (r && r.matches === false) notes.push("typed, but the field now reads differently (autocomplete or input mask)");
        return `type(${labelOf(el)})${params.submit ? "+submit" : ""}`;
      }
      case "select": {
        const el = await element();
        await this.gate("select", el, snap);
        let value = String(params.value);
        const options = optionsOf(snap, el.id);
        if (options.length) {
          const hit = options.filter(o => o.n.toLowerCase() === value.toLowerCase());
          if (!hit.length) throw new Error(`no option "${value}". Options: ${options.slice(0, 25).map(o => o.n).join(" | ")}`);
          if (new Set(hit.map(o => o.orig)).size > 1) throw new Error("two options look the same: ask the user to pick");
          value = hit[0].orig !== undefined ? hit[0].orig : hit[0].n; // real name, even if masked
        }
        await this.call("select", { ...target(el), value });
        return `select(${labelOf(el)} → "${truncate(params.value, 30)}")`;
      }
      case "check": {
        const el = await element();
        await this.gate("check", el, snap);
        const checked = params.checked !== false;
        await this.call("check", { ...target(el), checked });
        return `check(${labelOf(el)}=${checked})`;
      }
      case "drag": {
        const from = await element();
        const to = await element(params.to);
        await this.gate("drag", from, snap);
        await this.gate("drag", to, snap);
        await this.call("drag", { ...target(from), toId: to.id, toExpect: to.expect });
        return `drag(${labelOf(from)} → ${params.to})`;
      }
      case "upload": {
        this.guardPageContent(snap);
        const file = this.uploadPath(params.file);
        if (this.policy.confirmMode !== "off") await this.confirm("upload this file", file, snap);
        await this.call("upload", { path: file });
        return `upload(${path.basename(file)})`;
      }
      case "click_at": {
        if (this.env.ALLOW_CLICK_AT !== "true") {
          throw new Error("click_at is disabled for safety and accuracy (use accessibility refs, or set ALLOW_CLICK_AT=true to enable)");
        }
        this.guardPageContent(snap);
        const s = this.lastShot;
        if (!s || pageKey(s.url) !== pageKey(snap.fullUrl)) throw new Error("take a browser_screenshot of this page first");
        const point = { x: s.x + Math.round(Number(params.x) / s.scale), y: s.y + Math.round(Number(params.y) / s.scale) };
        const hit = await this.call("hit", point);
        if (this.policy.needsConfirm(hit.name) || (hit.leafName && this.policy.needsConfirm(hit.leafName))) {
          await this.confirm("click", hit.name || hit.leafName, snap);
        }
        await this.call("click_at", { ...point, button: ["right", "middle"].includes(params.button) ? params.button : "left", count: params.double ? 2 : 1 });
        return `click_at(${params.x},${params.y})`;
      }
      default:
        throw new Error(`unknown action: ${kind}`);
    }
  }

  describe(kind, params) {
    const hide = { text: 1, value: 1 };
    return `${kind}(${Object.entries(params).map(([k, v]) => `${k}=${hide[k] ? "***" : truncate(k === "url" ? redactUrl(v) : v, 40)}`).join(", ")})`;
  }

  downloads() {
    const dir = this.env.DOWNLOADS_DIR || path.join(os.homedir(), "Downloads");
    try {
      const mtime = fs.statSync(dir).mtimeMs;
      if (this.dlCache.dir === dir && this.dlCache.mtime === mtime) return this.dlCache.files;
      const files = new Set(fs.readdirSync(dir).filter(f => !/\.(crdownload|tmp|partial)$/i.test(f)));
      this.dlCache = { dir, mtime, files };
      return files;
    } catch { return new Set(); }
  }

  /** Wait until the page has stopped changing, using helper event notifications when available. */
  async settle(kind, before) {
    if (kind === "wait" || kind === "wait_for") return this.snapshot();
    const moving = ["navigate", "back", "forward", "reload", "tab"].includes(kind);
    const sig = s => `${s.fullUrl}|${s.title}|${s.total}|${s.pageText.length}`;
    const startDelay = moving ? Number(this.env.SETTLE_MS || 80) : Number(this.env.SETTLE_MS || 45);
    await sleep(startDelay);
    let state = await this.call("state");
    const end = Date.now() + Number(this.env.NAV_TIMEOUT_MS || 10000);
    const wantsChange = moving || ["click", "press", "type", "click_at", "batch"].includes(kind);

    if (state.hasEvents) {
      const beforeSeq = before.seq == null ? -1 : before.seq;
      const quietTarget = moving ? 120 : 65;
      // Wait cheaply for DOM/URL to settle (no repeated full 6,000-node tree walks).
      if (moving || state.url !== before.fullUrl) {
        let lastUrlTitle = `${state.url}|${state.title}`;
        while (Date.now() < end) {
          if (`${state.url}|${state.title}` === lastUrlTitle && state.quietMs >= quietTarget) break;
          lastUrlTitle = `${state.url}|${state.title}`;
          await sleep(60);
          state = await this.call("state");
        }
        return this.snapshot({ full: true });
      }
      // Same URL: give a slow click/XHR briefly to emit its first event, then wait until quiet.
      const firstEventWait = Date.now() + 180;
      while (wantsChange && state.seq === beforeSeq && state.url === before.fullUrl && Date.now() < firstEventWait) {
        await sleep(45);
        state = await this.call("state");
      }
      while (state.seq !== beforeSeq && state.quietMs >= 0 && state.quietMs < quietTarget && Date.now() < end) {
        await sleep(45);
        state = await this.call("state");
      }
      return this.snapshot({ full: state.url !== before.fullUrl });
    }

    // Fallback when OS event hooks are unavailable.
    if (moving || state.url !== before.fullUrl) {
      for (let last = ""; Date.now() < end; ) {
        const now = `${state.url}|${state.title}`;
        if (now === last) break;
        last = now;
        await sleep(150);
        state = await this.call("state");
      }
      let snap = await this.snapshot({ full: true });
      while (Date.now() < end) {
        await sleep(250);
        const next = await this.snapshot();
        const same = sig(next) === sig(snap);
        snap = next;
        if (same) break;
      }
      return snap;
    }
    let snap = await this.snapshot();
    if (sig(snap) === sig(before) && wantsChange) {
      await sleep(220); // give a slow server a moment before calling it "no change"
      snap = await this.snapshot();
    }
    return snap;
  }

  async finish({ kind, before, dlBefore, actionDesc, error, notes, stale = false, scrolled = false }) {
    if (this.halted) throw new Error(this.halted);
    const after = error ? await this.snapshot() : await this.settle(kind, before);
    const oldIds = new Set(before.nodes.map(n => n.id));
    const oldTabs = new Set(before.tabs.map(t => t.id));
    const fresh = after.nodes.filter(n => (n.k & 64) && !oldIds.has(n.id));
    // tooltips are popups too: only report ones that have a button
    const popup = fresh.some(n => n.t === 50000) ? fresh.filter(n => n.n).map(n => n.n) : [];
    const dlAfter = this.downloads();
    if (after.blocked && after.fullUrl !== before.fullUrl) notes.push(`landed on a page outside the rules: ${after.blocked}`);
    const events = {
      notes,
      dialog: popup.slice(0, 6).join(" | "),
      newTabs: after.tabs.filter(t => !oldTabs.has(t.id)).map(t => t.name),
      downloads: [...dlAfter].filter(f => !dlBefore.has(f)),
    };
    const delta = computeDelta(this.view || before, after); // compare with what the model last saw
    const outcome = interpret({ events, urlBefore: before.fullUrl, urlAfter: after.fullUrl, delta, error, pageText: after.pageText });
    this.state = { lastAction: actionDesc, outcome, navigated: after.fullUrl !== before.fullUrl, task: this.task };
    const samePage = !!this.view && pageKey(this.view.fullUrl) === pageKey(after.fullUrl);
    // send the whole element list only when the model needs it again
    const full = !samePage || stale || scrolled || !!(error && error.message.startsWith("STALE")) || delta.added.length > 12;
    this.view = after;
    this.audit({
      event: "action", action: actionDesc, url: redactUrl(after.fullUrl),
      result: outcome.result, navigated: after.fullUrl !== before.fullUrl,
      error: error ? truncate(this.policy.scrub(error.message), 200) : undefined,
      downloads: events.downloads.length ? events.downloads : undefined,
    });
    return buildBriefing({ snapshot: after, state: this.state, delta, includeOutcome: true, compact: !full,
      showOutline: !samePage && !!after.outline, outline: after.outline });
  }

  act(kind, params = {}) {
    return this._locked(async () => {
      if (params.tab !== undefined && kind !== "tab") await this.selectTab(params.tab);
      const before = await this.current();
      const dlBefore = this.downloads();
      const notes = [];
      let error = null, actionDesc;
      try { actionDesc = await this.exec(kind, params, before, notes); }
      catch (e) { error = e; actionDesc = this.describe(kind, params); }
      if (this.task) this.task.step++;
      return this.finish({ kind, before, dlBefore, actionDesc, error, notes, scrolled: kind === "scroll" });
    });
  }

  batch(steps, { stopOn = "failed" } = {}) {
    return this._locked(async () => {
      if (!Array.isArray(steps) || !steps.length || steps.length > 30) throw new Error("1 to 30 steps required");
      const before = await this.current();
      const dlBefore = this.downloads();
      const notes = [], log_ = [];
      let stale = false;
      let ok = 0, failed = 0, stopped = false;
      for (let i = 0; i < steps.length; i++) {
        const { action, tab, ...params } = steps[i];
        if (stopped) { log_.push(`  ${i + 1}. skipped`); continue; }
        try {
          if (tab !== undefined && action !== "tab") await this.selectTab(tab);
          const snap = i === 0 && tab === undefined ? before : await this.current();
          await this.exec(action, action === "tab" ? { tab } : params, snap, notes, true);
          ok++;
          log_.push(`  ${i + 1}. ${action} → ok`);
          if (i < steps.length - 1) await sleep(35);
        } catch (e) {
          failed++;
          let msg = e.message;
          if (msg.startsWith("STALE")) stale = true;
          for (const k of ["text", "value"]) if (params[k]) msg = msg.split(String(params[k])).join("***");
          log_.push(`  ${i + 1}. ${action} → failed: ${truncate(msg, 300)}`);
          if (this.halted || stopOn !== "never") stopped = true;
        }
      }
      if (this.task) this.task.step += ok;
      const actionDesc = `batch(${ok} ok, ${failed} failed, ${steps.length - ok - failed} skipped)`;
      if (failed) notes.unshift(`${failed} step(s) failed`);
      const brief = await this.finish({ kind: "batch", before, dlBefore, actionDesc, error: null, notes, stale,
        scrolled: steps.some(s => s.action === "scroll") });
      if (failed) this.state.outcome.result = "failed";
      return `batch: ${steps.length} step(s)\n${log_.join("\n")}\n\n` +
        (failed ? brief.replace(/^result: \w+$/m, "result: failed") : brief);
    });
  }

  // ---- reading --------------------------------------------------------------
  show(snap, outline) {
    this.view = snap;
    return buildBriefing({ snapshot: snap, state: this.state, showOutline: !!(outline && snap.outline), outline: snap.outline });
  }

  look({ all = false } = {}) {
    return this._locked(async () => this.show(await this.snapshot({ viewportOnly: !all, full: true }), false));
  }

  /** Search the loaded page. With scroll, keep going down until a lazy page shows it. */
  find(intent, { scroll = false } = {}) {
    return this._locked(async () => {
      let snap = await this.snapshot();
      const want = String(intent).toLowerCase();
      const words = want.split(/\s+/).filter(Boolean);
      const has = s => s.pageText.toLowerCase().includes(want) ||
        s.items.some(it => words.every(w => it.name.toLowerCase().includes(w)));
      let screens = 0;
      if (scroll && !snap.blocked) {
        // stop when found, after 15 screens, or when two scrolls change nothing (bottom)
        for (let still = 0; !has(snap) && screens < 15 && still < 2; screens++) {
          const before = `${snap.scroll}|${snap.pageText.length}`;
          await this.call("scroll", { screen: 1 });
          await sleep(500); // time for the site to load more
          snap = await this.snapshot();
          still = `${snap.scroll}|${snap.pageText.length}` === before ? still + 1 : 0;
        }
      }
      this.view = snap;
      const note = scroll ? ` (${has(snap) ? "found" : "not found"} after ${screens} scroll(s))` : "";
      return `── find: "${truncate(intent, 60)}"${note} ──\n${findSurface(snap, intent)}`;
    });
  }

  read(all = false) {
    return this._locked(async () => {
      const snap = await this.snapshot({ light: true });
      if (snap.blocked) return `blocked: ${snap.blocked}`;
      const max = all ? 8000 : 4000;
      const text = (all ? snap.pageText : snap.visibleText).split("\n").map(l => truncate(l, 500))
        .filter((l, i, a) => l && l !== a[i - 1]).join("\n");
      return `── ${all ? "page" : "screen"} text (untrusted) ──\n${text.length > max ? text.slice(0, max) + "\n… (cut)" : text}`;
    });
  }

  getRaw(ref) {
    return this._locked(async () => {
      const snap = await this.snapshot();
      if (snap.blocked) return `blocked: ${snap.blocked}`;
      if (!ref) return rawTree(snap);
      const { el, snap: s } = await this.resolve(ref, snap);
      const index = s.nodes.findIndex(n => n.id === el.id);
      if (index < 0) throw new Error("STALE: that element is gone");
      return rawTree(s, index);
    });
  }

  screenshot(fileName) {
    return this._locked(async () => {
      const snap = await this.snapshot();
      if (snap.blocked) throw new Error(`blocked: ${snap.blocked}`);
      const saveShots = this.env.SAVE_SHOTS === "true";
      const dir = saveShots ? path.resolve(__dirname, this.env.SHOT_DIR || "shots") : os.tmpdir();
      fs.mkdirSync(dir, { recursive: true });
      let name = path.basename(fileName || `browser-uia-shot-${Date.now()}-${process.pid}.png`);
      if (!name.toLowerCase().endsWith(".png")) name += ".png";
      const file = path.join(dir, name);
      try {
        const s = await this.call("screenshot", { file, hide: snap.hide });
        this.lastShot = { ...s, url: snap.fullUrl };
        const data = fs.readFileSync(file).toString("base64");
        this.audit({ event: "screenshot", url: redactUrl(snap.fullUrl), w: s.w, h: s.h });
        return { file: saveShots ? file : null, w: s.w, h: s.h, data };
      } finally {
        if (!saveShots) { try { fs.unlinkSync(file); } catch { /* already gone */ } }
      }
    });
  }

  // ---- tabs -----------------------------------------------------------------
  async selectTab(index) {
    const snap = await this.snapshot({ full: true });
    const t = snap.tabs[index];
    if (!t) throw new Error(`tab ${index} does not exist (${snap.tabs.length} open)`);
    if (!t.selected) { await this.call("tab", { action: "select", id: t.id }); await sleep(200); this.view = null; }
  }

  tabsList(action = "list", index) {
    return this._locked(async () => {
      await this.ensure();
      if (action === "select") await this.selectTab(index);
      if (action === "close" && index !== undefined) await this.selectTab(index);
      if (action === "new" || action === "close") {
        await this.call("tab", { action });
        this.view = null;
        await sleep(300);
      }
      const snap = await this.snapshot({ full: true });
      return snap.tabs.map((t, i) => `${t.selected ? "*" : " "} [${i}] "${truncate(t.name, 70)}"`).join("\n") || "(no tabs found)";
    });
  }

  async close() {
    this.driver.kill(); // the browser window stays open for you
    this.invalidate();
    this.state = null;
    this.task = null;
  }
}

module.exports = { BrowserManager };
