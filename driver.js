"use strict";

// Builds and runs the Windows helper, and passes JSON lines to and from it.
const fs = require("fs");
const path = require("path");
const { spawn, execFileSync } = require("child_process");
const { log } = require("./util");

const SOURCE = path.join(__dirname, "helper", "uia-helper.cs");
const EXE = path.join(__dirname, "bin", "uia-helper.exe");

function build(force = false) {
  if (!force && fs.existsSync(EXE) && fs.statSync(EXE).mtimeMs >= fs.statSync(SOURCE).mtimeMs) return EXE;
  if (process.platform !== "win32") throw new Error("this server drives Windows UI Automation and only runs on Windows");
  const win = process.env.WINDIR || "C:\\Windows";
  const csc = ["Framework64", "Framework"]
    .map(f => path.join(win, "Microsoft.NET", f, "v4.0.30319", "csc.exe"))
    .find(fs.existsSync);
  if (!csc) throw new Error("csc.exe not found (.NET Framework 4 compiler)");
  fs.mkdirSync(path.dirname(EXE), { recursive: true });
  try {
    execFileSync(csc, ["/nologo", "/optimize+", "/target:winexe", `/out:${EXE}`, "/r:System.Core.dll", "/r:System.Drawing.dll",
      "/r:System.Management.dll", "/r:System.Web.Extensions.dll", SOURCE], { stdio: "pipe" });
  } catch (e) {
    throw new Error("helper build failed:\n" + String(e.stdout || e.message));
  }
  log("built", EXE);
  return EXE;
}

class Driver {
  constructor({ env = process.env } = {}) {
    this.env = env;
    this.proc = null;
    this.seq = 0;
    this.pending = new Map();
    this.onExit = () => {};
  }

  start() {
    // UIA_HELPER_CMD exists so the tests can plug in a fake helper
    const override = this.env.UIA_HELPER_CMD ? JSON.parse(this.env.UIA_HELPER_CMD) : null;
    const [cmd, ...args] = override || [build()];
    const proc = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"] });
    let buf = "";
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", chunk => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) this.receive(line);
      }
    });
    proc.stderr.on("data", d => log("helper:", String(d).trim()));
    const dead = why => {
      if (this.proc !== proc) return;
      this.proc = null;
      for (const p of this.pending.values()) p.reject(new Error(`helper stopped: ${why}`));
      this.pending.clear();
      this.onExit();
    };
    proc.on("error", e => dead(e.message));
    proc.on("exit", code => dead(`exit code ${code}`));
    proc.stdin.on("error", () => {});
    this.proc = proc;
  }

  receive(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return log("bad line from helper"); }
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    if (msg.ok) {
      const d = msg.data;
      // Expand compact positional rows emitted by the helper's fast JSON writer.
      if (d && Array.isArray(d.rows)) {
        d.nodes = d.rows.map(r => ({
          id: r[0], p: r[1], t: r[2], n: r[3], ar: r[4],
          x: r[5], y: r[6], w: r[7], h: r[8], v: r[9], k: r[10], lm: r[11], hl: r[12],
        }));
        delete d.rows;
        if (Array.isArray(d.tabs) && d.tabs.length && Array.isArray(d.tabs[0])) {
          d.tabs = d.tabs.map(t => ({ id: t[0], name: t[1], selected: !!t[2] }));
        }
      }
      p.resolve(d);
    } else p.reject(new Error(msg.error));
  }

  call(cmd, args = {}, { timeout = 20000 } = {}) {
    if (!this.proc) this.start();
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.kill(); // a frozen UI Automation call cannot be cancelled any other way
        reject(new Error(`helper timed out on "${cmd}" and was restarted`));
      }, timeout);
      this.pending.set(id, {
        resolve: v => { clearTimeout(timer); resolve(v); },
        reject: e => { clearTimeout(timer); reject(e); },
      });
      this.proc.stdin.write(JSON.stringify({ id, cmd, args }) + "\n");
    });
  }

  kill() {
    const proc = this.proc;
    if (!proc) return;
    this.proc = null;
    for (const p of this.pending.values()) p.reject(new Error("helper stopped"));
    this.pending.clear();
    proc.kill();
    this.onExit();
  }
}

module.exports = { Driver, build };
if (require.main === module) console.log(build(true));
