"use strict";

const fs = require("fs");
const path = require("path");
const { log } = require("./util");

const MAX_MACRO_STEPS = 50;
const MAX_MACRO_NAME = 64;
// heuristic shapes of literal secrets — reject them at define time
const SECRET_SHAPE_RE = /^(sk|pk|rk)[-_](live|test)?[-_]?[A-Za-z0-9]{10,}|^xox[baprs]-[A-Za-z0-9-]{10,}|^AKIA[A-Z0-9]{16}|^eyJ[A-Za-z0-9_-]{10,}\.|^[A-Za-z0-9+/]{48,}={0,2}$/;

const ALLOWED_ACTIONS = new Set([
  "navigate", "click", "type", "select", "check",
  "press", "wait", "wait_for", "scroll", "hover", "hold",
  "double_click", "drag", "upload", "back", "forward", "reload",
]);

class MacroRegistry {
  constructor(dir) {
    this.dir = dir;
    this.macros = new Map();
  }

  load() {
    fs.mkdirSync(this.dir, { recursive: true });
    for (const f of fs.readdirSync(this.dir).filter(f => f.endsWith(".json"))) {
      try {
        const defs = JSON.parse(fs.readFileSync(path.join(this.dir, f), "utf8"));
        for (const [name, def] of Object.entries(defs)) this.macros.set(name, this.validate(name, def));
      } catch (e) {
        log(`skipping macro file ${f}: ${e.message}`);
      }
    }
    log(`loaded ${this.macros.size} macro(s) from ${this.dir}`);
  }

  validate(name, def) {
    if (!def || !Array.isArray(def.steps) || def.steps.length === 0) {
      throw new Error(`macro "${name}": non-empty steps[] required`);
    }
    if (String(name).length > MAX_MACRO_NAME) throw new Error(`macro name too long (max ${MAX_MACRO_NAME})`);
    if (!/^[a-z0-9_-]+$/i.test(name)) throw new Error(`macro name "${name}" may only contain a-z 0-9 _ -`); // no traversal, defense in depth
    if (def.steps.length > MAX_MACRO_STEPS) throw new Error(`macro "${name}": too many steps (max ${MAX_MACRO_STEPS})`);
    for (const s of def.steps) {
      if (!s || typeof s.action !== "string" || !ALLOWED_ACTIONS.has(s.action)) {
        throw new Error(`macro "${name}": invalid action ${JSON.stringify(s && s.action)}`);
      }
      // a secret in a url (or anywhere but typed text) could be sent to any server
      for (const [k, v] of Object.entries(s)) {
        if (/\$\{\{\s*secrets\./i.test(JSON.stringify(v)) && !(s.action === "type" && k === "text")) {
          throw new Error(`macro "${name}": secrets are only allowed in the "text" of a type step`);
        }
      }
    }
    return { description: def.description || "", steps: def.steps };
  }

  define(name, def) {
    this.validate(name, def);
    if (process.env.ALLOW_LITERAL_SECRETS !== "true") {
      def.steps.forEach((s, i) => {
        for (const k of ["text", "value", "url"]) {
          const v = s && s[k];
          if (typeof v === "string" && SECRET_SHAPE_RE.test(v.trim())) {
            throw new Error(`macro "${name}" step ${i + 1}: "${k}" looks like a literal secret — use \${{secrets.NAME}} (BROWSER_SECRET_* env) instead, or set ALLOW_LITERAL_SECRETS=true to override`);
          }
        }
      });
    }
    fs.mkdirSync(this.dir, { recursive: true });
    this.macros.set(name, { description: def.description || "", steps: def.steps });
    const file = path.join(this.dir, `${name}.json`);
    fs.writeFileSync(file, JSON.stringify({ [name]: def }, null, 2));
    return file;
  }

  get(name) {
    const m = this.macros.get(name);
    if (!m) {
      throw new Error(`unknown macro "${name}" — available: ${[...this.macros.keys()].join(", ") || "(none)"}`);
    }
    return m;
  }

  list() {
    return [...this.macros.entries()].map(([name, d]) => ({ name, description: d.description, steps: d.steps.length }));
  }
}

// Only ${{args.NAME}} is filled in here. ${{secrets.NAME}} stays a placeholder
// until the last moment, where policy.js checks the website first.
function substitute(value, args = {}) {
  return String(value).replace(/\$\{\{\s*args\.([A-Za-z0-9_]+)\s*\}\}/gi, (_m, key) => {
    if (args[key] === undefined) throw new Error(`macro substitution failed: args.${key} is not defined`);
    return String(args[key]);
  });
}

async function runMacro(manager, registry, name, args = {}) {
  const def = registry.get(name);
  const lines = [`macro ${name} — ${def.steps.length} step(s)`];
  let lastBriefing = "";
  for (let i = 0; i < def.steps.length; i++) {
    const step = def.steps[i];
    const params = {};
    for (const [k, v] of Object.entries(step)) {
      if (k === "action" || k === "continueOnError") continue;
      params[k] = typeof v === "string" ? substitute(v, args) : v;
    }
    lastBriefing = await manager.act(step.action, params);
    // read the real verdict, not the text (page text could imitate "result: success")
    const res = manager.state.outcome.result;
    lines.push(`  ${i + 1}. ${step.action} → ${res}`);
    if (res === "failed" && step.continueOnError !== true) {
      lines.push("  aborted at this step (set continueOnError:true on the step to override)");
      break;
    }
  }
  return lines.join("\n") + "\n\n── step briefing (last action) ──\n" + lastBriefing;
}

module.exports = { MacroRegistry, runMacro, substitute };
