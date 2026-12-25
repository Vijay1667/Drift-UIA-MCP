"use strict";

// Every safety rule lives here, so you can read and change them in one place.
const dns = require("dns").promises;
const { isPrivateHost, stripInvisible } = require("./util");

const list = v => String(v || "").split(",").map(s => s.trim().toLowerCase()).filter(Boolean);
const inDomains = (host, rules) => rules.some(r => host === r || host.endsWith("." + r));
const hostOf = u => u.hostname.toLowerCase().replace(/\.$/, "");
const normalizeCheck = s => stripInvisible(s).normalize("NFKC").trim();

// Names that mean "this costs money, destroys something or grants access" (English)
const RISKY = /\b(buy|pay|purchase|place (your )?order|order now|check ?out|delete|remove|erase|send|transfer|withdraw|confirm|unsubscribe|deactivate|close account|publish|allow|install|authori[sz]e|grant|proceed anyway|unsafe)\b|^post$/i;
const RISKY_PAGE = /check ?out|payment|place.?order|billing|subscribe|transfer|wire|delete|close.?account/i;
// Buttons the model may press in the browser's OWN popups. Anything else there is refused.
const CHROME_OK = /^(ok|cancel|close|dismiss|block|don[’']?t allow|not now|no thanks|never|leave|stay|reload)$/i;
const CHROME_ASK = /^(allow|allow this time|allow while visiting the site|save|yes|continue)$/i;

const NAMED_KEYS = new Set(["Enter", "Tab", "Escape", "Backspace", "Delete", "Space", "ArrowUp", "ArrowDown",
  "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"]);
const CTRL_KEYS = new Set(["A", "Z", "Y", "Enter", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
  "Home", "End", "Backspace", "Delete"]);

/** Allow-list, not block-list: no Alt, no Windows key, no DevTools, no save/open/print, no clipboard. */
function parseKey(combo) {
  const s = String(combo);
  const parts = s === "+" ? ["+"] : s.split("+");
  let key = parts.pop();
  const mods = parts.map(m => m.toLowerCase());
  const ctrl = mods.includes("control") || mods.includes("ctrl");
  const shift = mods.includes("shift");
  const refuse = () => { throw new Error(`key "${s}" is not allowed (page editing and navigation keys only)`); };
  if (mods.some(m => !["control", "ctrl", "shift"].includes(m))) refuse();
  if (key === " ") key = "Space";
  if (ctrl) {
    if (key.length === 1) key = key.toUpperCase();
    if (!CTRL_KEYS.has(key)) refuse();
  } else if (!NAMED_KEYS.has(key) && !(key.length === 1 && key >= " ")) refuse();
  return { key, ctrl, shift };
}

function makePolicy(env = process.env) {
  const allowed = list(env.ALLOWED_DOMAINS);
  const blocked = list(env.BLOCKED_DOMAINS);
  const allowPrivate = env.ALLOW_PRIVATE_IPS === "true";
  const confirmMode = ["all", "off"].includes(env.CONFIRM) ? env.CONFIRM : "risky";
  const secretNames = () => Object.keys(env).filter(k => k.startsWith("BROWSER_SECRET_") && !k.startsWith("BROWSER_SECRET_DOMAIN_"));

  /** null = the model may act on this page; otherwise the reason it may not */
  function urlProblem(url) {
    let u;
    try { u = new URL(String(url)); } catch { return "the page address could not be read"; }
    if (u.href === "about:blank") return null;
    if (u.protocol !== "http:" && u.protocol !== "https:") return `"${u.protocol}//" pages are off limits`;
    const host = hostOf(u);
    if (!allowPrivate && isPrivateHost(host)) return `private/local host "${host}" is blocked (ALLOW_PRIVATE_IPS=true to allow)`;
    if (inDomains(host, blocked)) return `"${host}" is in BLOCKED_DOMAINS`;
    if (allowed.length && !inDomains(host, allowed)) return `"${host}" is not in ALLOWED_DOMAINS`;
    return null;
  }

  async function assertNavigable(url) {
    const problem = urlProblem(url);
    if (problem) throw new Error(`refusing to open: ${problem}`);
    const u = new URL(url);
    if (allowPrivate || u.href === "about:blank") return u.href;
    // a public name must not point at a private address (fail closed on lookup error)
    const host = hostOf(u).replace(/^\[|\]$/g, "");
    let found;
    try {
      found = await dns.lookup(host, { all: true });
    } catch {
      if (env.ALLOW_UNRESOLVED_DNS === "true") return u.href;
      throw new Error(`refusing to open: could not verify DNS for "${host}" (set ALLOW_UNRESOLVED_DNS=true to allow)`);
    }
    if (!found.length && env.ALLOW_UNRESOLVED_DNS !== "true") {
      throw new Error(`refusing to open: DNS returned no address for "${host}" (set ALLOW_UNRESOLVED_DNS=true to allow)`);
    }
    if (found.some(a => isPrivateHost(a.address))) throw new Error(`refusing to open: "${host}" resolves to a private address`);
    return u.href;
  }

  const needsConfirm = name => confirmMode === "all" || (confirmMode === "risky" && RISKY.test(normalizeCheck(name)));

  /**
   * ${{secrets.NAME}} is replaced only at the last moment, only in typed text,
   * and only on the site named in BROWSER_SECRET_DOMAIN_NAME.
   */
  function resolveSecrets(text, urls) {
    let used = false;
    let requirePassword = false;
    const value = String(text).replace(/\$\{\{\s*secrets\.([A-Za-z0-9_]+)\s*\}\}/gi, (_m, name) => {
      const v = env[`BROWSER_SECRET_${name}`];
      const rules = list(env[`BROWSER_SECRET_DOMAIN_${name}`]);
      if (v === undefined) throw new Error(`secret "${name}" is not defined`);
      if (!rules.length) throw new Error(`secret "${name}" has no BROWSER_SECRET_DOMAIN_${name}, so it cannot be used`);
      for (const url of urls) {
        let u;
        try { u = new URL(url); } catch { throw new Error(`secret "${name}": cannot read the page address`); }
        if (u.protocol !== "https:" && !(allowPrivate && u.protocol === "http:")) throw new Error(`secret "${name}" needs an https page`);
        if (!inDomains(hostOf(u), rules)) throw new Error(`secret "${name}" may not be typed on "${hostOf(u)}"`);
      }
      used = true;
      if (env[`BROWSER_SECRET_TEXT_${name}`] !== "true") requirePassword = true;
      return v;
    });
    return { value, used, requirePassword };
  }

  /** Last line of defence: no secret value ever reaches the model as text. */
  function scrub(text) {
    let out = String(text);
    for (const k of secretNames()) {
      const v = env[k];
      if (v && v.length >= 4) out = out.split(v).join("•••");
    }
    return out;
  }

  return { urlProblem, assertNavigable, needsConfirm, resolveSecrets, scrub, parseKey, confirmMode };
}

module.exports = { makePolicy, parseKey, normalizeCheck, RISKY, RISKY_PAGE, CHROME_OK, CHROME_ASK };
