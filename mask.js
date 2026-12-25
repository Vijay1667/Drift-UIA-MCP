"use strict";

// Hides balances, account numbers and similar values before page text reaches the model.
// Aims at clear cases only: emails, shop prices, order numbers and dates stay readable.

// field labels whose value is never shown
const SENSITIVE = /\b(password|passwd|passcode|passphrase|pwd|secret|token|api[-_ ]?key|access[-_ ]?key|cvv|cvc|otp|one[- _]?time|pin|ssn|social security|tax ?id|credential|card ?number|account ?(number|num|no\.?|#)|acct|routing|iban|salary|income)\b/i;

const MONEY = /[$€£₹¥]\s?\d[\d,]*(?:\.\d+)?(?:\s?[KMB]\b)?|\b\d[\d,]*(?:\.\d+)?\s?(?:USD|EUR|GBP|INR|CAD|AUD)\b/g;
const AMOUNT = /\b(?:\d{1,3}(?:,\d{3})+(?:\.\d{2})?|\d+\.\d{2})\b(?!\s?%)/g;
// words that make the number next to them private money
const BALANCE = /\b(balance|available (?:credit|funds|cash)|amount (?:due|owed)|payoff|credit limit|net worth|principal|account value|portfolio value|market value|total (?:assets|debt|owed)|salary|(?:gross|net) pay|take[- ]home|minimum payment|buying power)\b/i;
// short labels that mean the whole page is a money page
const MONEY_PAGE = /\b(?:(?:available|current|account|statement|outstanding) balance|account summary|routing number|(?:gross|net) pay|pay ?stub|net worth|portfolio value)\b|^balance$/i;
const NOT_PRIVATE = /gift ?card|reward|points|work.life/i;
const MONEY_HOSTS = "chase.com,bankofamerica.com,wellsfargo.com,citi.com,citibank.com,capitalone.com,usbank.com,pnc.com," +
  "truist.com,ally.com,53.com,huntington.com,discover.com,sofi.com,chime.com,americanexpress.com,fidelity.com," +
  "vanguard.com,schwab.com,etrade.com,robinhood.com,coinbase.com,paypal.com,venmo.com,adp.com,paychex.com," +
  "gusto.com,myworkday.com,healthequity.com,hsabank.com";

const CARD = /\b\d(?:[ -]?\d){12,18}\b/g;
const CARD_PREFIX = /^(4|5[1-5]|2[2-7]|3[4-8]|6(011|5))/;
const SSN = /\b\d{3}-\d{2}-\d{4}\b/g;
const IBAN = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g;
const LABELLED = /\b((?:account|acct|a\/c|routing|aba)(?:\s*(?:number|num|no\.?|#))?|(?:card|policy|member|tax|loan)\s*(?:id|number|num|no\.?|#))(\s*[:#-]?\s*)(\d[\d -]{4,20}\d)(?!\d)/gi;
const NUMBER_LABEL = /\b(account|acct|routing|iban|card|policy|member(ship)?|loan|social security|tax ?id|ssn)\s*(number|num|no\.?|id|#)?\s*:?\s*$/i;
const ONLY_DIGITS = /^\s*\d[\d -]{4,}\d\s*$/;
const CODE = /\b((?:verification|security|one[- ]?time|login|sign[- ]?in)\s*(?:code|passcode|pin)|otp|cvv|cvc)\b(\D{0,20}?)(?<!\d)(\d{3,8})(?!\d)/gi;
const CODE_FIRST = /(?<!\d)\d{4,8}(?= is your [^.]{0,30}code)/gi;
const KEYS = /\b(?:sk-[\w-]{16,}|[sr]k_live_\w{10,}|gh[pousr]_\w{30,}|github_pat_\w{30,}|AKIA[0-9A-Z]{16}|AIza[\w-]{35}|xox[baprs]-[\w-]{10,}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,})/g;
const URL_PARAM = /([?&#](?:acc(?:oun)?t|card|ssn|routing|iban|policy|member)[\w-]*=)[^&#\s"]+/gi;

const TEXT = 50020, EDIT = 50004, COMBO = 50003, DOCUMENT = 50030;

const REAL_URL = /^(?:https?:\/\/|about:|edge:\/\/|chrome:\/\/|file:\/\/)/i;
const list = v => String(v || "").toLowerCase().split(",").map(s => s.trim()).filter(Boolean);
const onList = (url, domains) => {
  try {
    const h = new URL(url).hostname.toLowerCase();
    return domains.some(d => h === d || h.endsWith("." + d));
  } catch { return false; }
};
const last4 = s => "••••" + s.replace(/[\s-]/g, "").slice(-4);

function luhn(d) {
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let n = +d[d.length - 1 - i];
    if (i % 2) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
  }
  return sum % 10 === 0;
}

function ibanOk(s) {
  const t = s.replace(/ /g, "");
  let m = 0;
  for (const c of t.slice(4) + t.slice(0, 4)) {
    const v = parseInt(c, 36);
    m = (v > 9 ? m * 100 + v : m * 10 + v) % 97;
  }
  return m === 1;
}

/** Numbers and keys that are private on any page. */
function maskNumbers(s) {
  return String(s)
    .replace(KEYS, "•••KEY•••")
    .replace(URL_PARAM, "$1•••")
    .replace(SSN, "•••-••-••••")
    .replace(IBAN, m => (ibanOk(m) ? last4(m) : m))
    .replace(CARD, m => {
      const d = m.replace(/\D/g, "");
      return CARD_PREFIX.test(d) && luhn(d) ? last4(d) : m;
    })
    .replace(LABELLED, (_m, label, gap, num) => label + gap + last4(num))
    .replace(CODE, (_m, label, gap) => label + gap + "••••")
    .replace(CODE_FIRST, "••••");
}

const maskMoney = s => s.replace(MONEY, m => (/^[$€£₹¥]/.test(m) ? m[0] : "") + "•••");

/**
 * Masks the helper's node list in place. Each node keeps the real name in n.orig,
 * which is only ever sent back to the helper, never to the model.
 */
function maskSnapshot(raw, env = process.env) {
  const on = env.MASK !== "off";
  const keepList = list(env.KEEP_MONEY_DOMAINS);
  const moneyList = list(`${MONEY_HOSTS},${env.MASK_MONEY_DOMAINS || ""}`);
  const keep = !on || onList(raw.url, keepList);
  const moneyPage = raw.nodes.some(n => n.n.length <= 40 && MONEY_PAGE.test(n.n) && !NOT_PRIVATE.test(n.n));
  const money = !keep && (onList(raw.url, moneyList) || moneyPage);
  const maxArea = raw.page && raw.page.w ? raw.page.w * raw.page.h * 0.3 : Infinity;
  const hasChild = new Set();
  for (const n of raw.nodes) if (n.p >= 0) hasChild.add(n.p);
  const hide = []; // screen rectangles to black out in screenshots
  const frameStates = []; // per-node { money, keep } so bank iframes are masked even on non-bank pages
  let labels = []; // the last two short text labels, in reading order

  for (let i = 0; i < raw.nodes.length; i++) {
    const n = raw.nodes[i];
    const parent = n.p >= 0 ? raw.nodes[n.p] : null;
    const upFrame = n.p >= 0 ? frameStates[n.p] : { money, keep };
    let nodeKeep = upFrame.keep;
    let nodeMoney = upFrame.money;
    if (n.t === DOCUMENT && n.p >= 0 && REAL_URL.test(n.v)) {
      nodeKeep = !on || onList(n.v, keepList);
      nodeMoney = !nodeKeep && (money || onList(n.v, moneyList));
    }
    frameStates[i] = { money: nodeMoney, keep: nodeKeep };
    const name = n.n, value = n.v;
    n.orig = name;
    const inField = !!(parent && parent.secret);
    n.secret = !!(n.k & 4) || inField || (n.t === EDIT && SENSITIVE.test(name));

    if (inField) { // browsers list a field's text a second time, as a child
      if (n.n) n.n = "•••";
      if (n.v) n.v = "•••";
    } else if ((n.secret || (n.t === COMBO && SENSITIVE.test(name))) && n.v && !/^\D*••••\d{4}\D*$/.test(n.v)) {
      n.v = "•••";
    } else if (on) {
      const near = !nodeKeep && [name, labels[0], labels[1], parent && parent.orig]
        .some(t => t && BALANCE.test(t) && !NOT_PRIVATE.test(t));
      const numberLabel = !!labels[0] && NUMBER_LABEL.test(labels[0]);
      const clean = s => {
        let t = maskNumbers(s);
        if (nodeMoney || near) t = maskMoney(t);
        if (nodeMoney || (near && /^[\s\d,.()+-]+$/.test(t))) t = t.replace(AMOUNT, "•••");
        if (nodeMoney) t = t.replace(/\b\d{8,}\b/g, last4);
        if (numberLabel && ONLY_DIGITS.test(t)) t = last4(t);
        return t;
      };
      n.n = clean(name);
      // Only skip masking genuine URLs on documents, links, or browser chrome (never "pw:secret" in text boxes).
      const keepUrl = (n.t === DOCUMENT || n.t === 50005 || (n.k & 64)) && REAL_URL.test(value);
      if (value && !keepUrl) n.v = clean(value);
    }

    if (n.t === TEXT && name.length <= 40 && /[a-z]{3}/i.test(name)) labels = [name, labels[0]];
    if ((n.n !== name || n.v !== value) && n.t !== DOCUMENT && n.w > 0 && n.h > 0 &&
      (!hasChild.has(i) || n.w * n.h < maxArea)) {
      hide.push([n.x, n.y, n.w, n.h]);
    }
  }

  const line = s => (!on ? s : money ? maskMoney(maskNumbers(s)) : maskNumbers(s));
  raw.title = line(raw.title);
  raw.tabs = raw.tabs.map(t => ({ ...t, name: line(t.name) }));
  return { money, hide };
}

/** Last pass over everything sent to the model, including error messages. */
function cleanOutput(text, money, env = process.env) {
  if (env.MASK === "off") return String(text);
  return money ? maskMoney(maskNumbers(text)) : maskNumbers(text);
}

module.exports = { SENSITIVE, maskSnapshot, cleanOutput, maskNumbers };
