"use strict";

const { truncate, redactUrl } = require("./util");

// Block 0 — context header: always present, 2-3 lines.
function headerBlock(snap, state, hasOutcome) {
  const lines = [`page: "${truncate(snap.title, 60)}" | url: ${redactUrl(snap.url)}${snap.scroll != null ? ` | scroll: ${snap.scroll}%` : ""}`];
  if (state && state.task) {
    const t = state.task;
    lines.push(`task: "${truncate(t.label, 40)}" | step ${t.step}${t.total ? "/" + t.total : ""}`);
  }
  if (!hasOutcome && state && state.lastAction && state.outcome) {
    const o = state.outcome;
    const bits = [`last: ${state.lastAction}`, `→ ${o.result}`];
    if (o.signals.length) bits.push(truncate(o.signals.join("; "), 160));
    if (o.http.length) bits.push(o.http.join(", "));
    bits.push(`conf: ${o.confidence}`);
    lines.push(bits.join(" "));
  }
  return lines.join("\n");
}

// Block 2 — interpreted outcome.
function outcomeBlock(state) {
  const o = state.outcome;
  const lines = [`action: ${state.lastAction}`, `result: ${o.result}`];
  for (const s of o.signals) lines.push(`signal: ${s}`);
  for (const h of o.http) lines.push(`http: ${redactUrl(h)}`);
  lines.push(`confidence: ${o.confidence}`);
  return lines.join("\n");
}

// Block 3 — semantic delta: ref-level value diffs + ref additions/removals
// + region-level text changes, all labeled semantically. All lists capped.
function computeDelta(prev, curr) {
  const changed = [], added = [], removed = [], regionChanges = [];
  const pv = prev ? prev.values : {};
  for (const [ref, v] of Object.entries(curr.values)) {
    if (!(ref in pv)) added.push(ref);
    else if (pv[ref] !== v) changed.push([ref, pv[ref], v]);
  }
  for (const ref of Object.keys(pv)) if (!(ref in curr.values)) removed.push(ref);
  const pr = prev ? prev.regionTexts : {};
  for (const [r, t] of Object.entries(curr.regionTexts)) {
    if (r in pr && pr[r] !== t) regionChanges.push([r, t]);
  }
  const nonEmpty = changed.length + added.length + removed.length + regionChanges.length > 0;
  return { changed, added, removed, regionChanges, nonEmpty };
}

function deltaBlock(delta, snap) {
  const MAX = Number(process.env.DELTA_MAX || 12);
  const disp = (ref, v) => {
    const m = snap.refIndex.get(ref);
    return m && m.sensitive ? "•••" : `"${truncate(v, 40)}"`;
  };
  const lines = [];
  lines.push(delta.changed.length
    ? "changed:\n" + delta.changed.slice(0, MAX).map(([ref, a, b]) => `  ${ref}: ${disp(ref, a)} → ${disp(ref, b)}`).join("\n")
      + (delta.changed.length > MAX ? `\n  … +${delta.changed.length - MAX} more` : "")
    : "changed: none");
  lines.push(delta.added.length
    ? "new: " + delta.added.slice(0, MAX).map(ref => {
        const m = snap.refIndex.get(ref);
        return m ? `[ref=${ref}] ${m.role} "${truncate(m.name, 40)}"` : `[ref=${ref}]`;
      }).join("; ") + (delta.added.length > MAX ? ` … +${delta.added.length - MAX} more` : "")
    : "new: none");
  lines.push("removed: " + (delta.removed.length
    ? delta.removed.slice(0, MAX).join(", ") + (delta.removed.length > MAX ? ` … +${delta.removed.length - MAX} more` : "")
    : "none"));
  if (delta.regionChanges.length) {
    lines.push("regions: " + delta.regionChanges.slice(0, 6).map(([r]) => r).join(", ")
      + (delta.regionChanges.length > 6 ? ` … +${delta.regionChanges.length - 6} more` : ""));
  }
  return lines.filter(l => !/^(changed|new|removed): none$/.test(l)).join("\n");
}

/**
 * Assemble the briefing. Blocks:
 *   0 context  — always
 *   1 actions  — always
 *   2 outcome  — only after an action
 *   3 delta    — only if something changed
 *   4 outline  — on navigation / failure / request
 */
function buildBriefing({ snapshot, state = null, delta = null, includeOutcome = false, showOutline = false, outline = null, compact = false }) {
  const parts = [];
  parts.push("── context ──\n" + headerBlock(snapshot, state, includeOutcome));
  if (!compact) parts.push("── actions ──\n" + snapshot.surfaceText); // else: only what changed
  if (includeOutcome && state && state.outcome) {
    parts.push("── outcome ──\n" + outcomeBlock(state));
  }
  if (delta && delta.nonEmpty) {
    parts.push("── delta ──\n" + deltaBlock(delta, snapshot));
  }
  if (showOutline && outline) {
    parts.push("── outline ──\n" + outline);
  }
  return parts.join("\n\n");
}

module.exports = { buildBriefing, computeDelta };
