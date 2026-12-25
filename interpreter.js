"use strict";

const { truncate, redactUrl } = require("./util");

/**
 * Turn what changed on screen into a verdict, so the model never has to guess.
 * (The Windows UI tree has no HTTP status codes or JavaScript errors, so those
 * signals from the Playwright version are gone.)
 */
function interpret({ events = {}, urlBefore, urlAfter, delta, error, pageText = "" }) {
  if (error) {
    return { result: "failed", signals: [`exception: ${truncate(error.message, 300)}`], http: [], confidence: "high" };
  }
  const signals = [...(events.notes || [])];
  const done = (result, confidence) => ({ result, signals, http: [], confidence });
  if (events.dialog) signals.push(`browser popup/dialog appeared: "${truncate(events.dialog, 120)}"`);
  for (const t of events.newTabs || []) signals.push(`new tab: "${truncate(t, 80)}"`);
  for (const f of events.downloads || []) signals.push(`new file in Downloads: ${truncate(f, 80)}`);

  if (urlAfter !== urlBefore) {
    const code = pageText.length < 2000 && pageText.match(/\bERR_[A-Z0-9_]{4,}\b|HTTP ERROR \d{3}/);
    if (code) { signals.push(`browser error page: ${code[0]}`); return done("failed", "high"); }
    signals.push(`navigated → ${truncate(redactUrl(urlAfter), 110)}`);
    return done("success", "high");
  }
  if (events.dialog) return done("partial", "medium");
  if ((events.newTabs || []).length || (events.downloads || []).length) return done("success", "medium");
  if (delta && delta.nonEmpty) { signals.push("page updated"); return done("success", "medium"); }
  signals.push("no visible change — check with browser_find");
  return done("uncertain", "low");
}

module.exports = { interpret };
