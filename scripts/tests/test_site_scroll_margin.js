#!/usr/bin/env node
// Nav anchors must land below the sticky header, not under it.
// Drives headless Chromium over CDP, clicks each nav anchor at four
// viewports, and checks the target top against the header bottom.
"use strict";
const { spawn, spawnSync } = require("node:child_process");
const { mkdtempSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..", "..");
const URL = "file://" + path.join(ROOT, "site", "index.html");
const TARGETS = ["presets", "results", "summaries"];
const VIEWPORTS = [
  { width: 320, height: 568 }, // narrow phone: nav wraps, header is taller
  { width: 340, height: 568 }, // inside the same two-row band
  { width: 412, height: 840 },
  { width: 1280, height: 800 },
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getWsUrl(port) {
  for (let i = 0; i < 50; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const tabs = await res.json();
      const page = tabs.find((t) => t.type === "page");
      if (page && page.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch (_) {}
    await sleep(200);
  }
  throw new Error("chromium did not expose a debuggable page");
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      }
    });
  }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const { result, exceptionDetails } = await this.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.text || "evaluate failed");
    return result.value;
  }
}

async function clickAnchor(cdp, id) {
  const rect = await cdp.evaluate(
    `(() => { const r = document.querySelector('nav a[href="#${id}"]').getBoundingClientRect();
       return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height }; })()`
  );
  if (!rect || rect.w === 0) throw new Error(`nav link for #${id} not visible`);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: rect.x, y: rect.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: rect.x, y: rect.y, button: "left", clickCount: 1 });
}

async function main() {
  const profile = mkdtempSync(path.join(tmpdir(), "scroll-margin-"));
  // Pick a free port first; this Chromium build writes no DevToolsActivePort.
  const { createServer } = require("node:net");
  const port = await new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => { const p = srv.address().port; srv.close(() => resolve(p)); });
  });
  const proc = spawn("chromium", [
    "--headless=new", "--no-sandbox", "--disable-gpu",
    `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "about:blank",
  ], { stdio: "ignore" });
  const failures = [];
  try {
    const ws = new WebSocket(await getWsUrl(port));
    await new Promise((res, rej) => { ws.addEventListener("open", res, { once: true }); ws.addEventListener("error", rej, { once: true }); });
    const cdp = new Cdp(ws);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");

    for (const vp of VIEWPORTS) {
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: vp.width, height: vp.height, deviceScaleFactor: 1, mobile: vp.width < 600 });
      await cdp.send("Page.navigate", { url: URL });
      for (let i = 0; i < 50; i++) {
        if ((await cdp.evaluate("document.readyState")) === "complete") break;
        await sleep(200);
      }
      const headerH = await cdp.evaluate("document.querySelector('header').getBoundingClientRect().height");
      for (const id of TARGETS) {
        await clickAnchor(cdp, id);
        await sleep(700); // smooth scroll settles
        const m = await cdp.evaluate(`(() => {
          const h = document.querySelector('header').getBoundingClientRect();
          const t = document.querySelector('#${id}').getBoundingClientRect();
          const s = document.querySelector('#search');
          return { headerBottom: h.bottom, top: t.top,
                   searchTop: s ? s.getBoundingClientRect().top : null };
        })()`);
        const ok = m.top >= m.headerBottom - 0.5;
        const searchOk = id !== "results" || m.searchTop === null || m.searchTop >= m.headerBottom - 0.5;
        console.log(`${vp.width}x${vp.height} #${id}: targetTop=${m.top.toFixed(1)} headerBottom=${m.headerBottom.toFixed(1)} (header ${headerH.toFixed(1)}px)${m.searchTop !== null ? ` searchTop=${m.searchTop.toFixed(1)}` : ""} ${ok && searchOk ? "OK" : "UNDER HEADER"}`);
        if (!ok) failures.push(`${vp.width}x${vp.height} #${id} top ${m.top.toFixed(1)} < header bottom ${m.headerBottom.toFixed(1)}`);
        if (!searchOk) failures.push(`${vp.width}x${vp.height} #results search box top ${m.searchTop.toFixed(1)} < header bottom ${m.headerBottom.toFixed(1)}`);
      }
    }
    ws.close();
  } finally {
    proc.kill();
  }
  if (failures.length) {
    console.error("FAIL:\n" + failures.map((f) => " - " + f).join("\n"));
    process.exit(1);
  }
  console.log("PASS: all nav anchors land below the sticky header");
}

if (spawnSync("chromium", ["--version"]).error) {
  console.log("SKIPPED: this test needs chromium on the PATH");
} else {
  main().catch((e) => { console.error(e); process.exit(1); });
}
