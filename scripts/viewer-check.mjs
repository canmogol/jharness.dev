#!/usr/bin/env node
// Manual browser check of the web session viewer (spec 053, D-083). Not run in CI: browsers add minutes per run.
// Run it after any change to the viewer (jharness-web) and before each release; docs/manual-checks.md says how.
//
// Usage:
//   node scripts/viewer-check.mjs path/to/jharness                       # chromium, firefox, webkit
//   node scripts/viewer-check.mjs path/to/jharness --browsers webkit,safari --out target/viewer-check
//
// It records a session whose reply has Markdown (bold, a code block, a list, a table, a link), starts
// `jharness view` on it and opens the address in each browser. For each one it waits for "live", then checks:
//   - the page loaded its scripts and stylesheet;
//   - no console errors, page errors or CSP violations;
//   - no response of 400 or more (the favicon included) and no failed request;
//   - the reply rendered as Markdown: <strong>, <pre>, <li>, <table>, and <a> with an https href;
//   - the step's routine lines (spec 126) are hidden until "details" is checked, which the browser remembers;
//   - the menu's edge (spec 130) resizes it by mouse and keyboard, within its limits, remembered, reset by a double-click;
// and saves a screenshot. It also checks that `jharness view` printed the events in the terminal.
// "safari" drives the real Safari through safaridriver (macOS, "Allow Remote Automation" on); WebDriver has no
// console or network log, so for Safari only the page, CSP violations seen by the page, and Markdown are checked.
//
// Exits 0 if every check passes, 1 if any fails, 2 for bad arguments or a missing tool (Playwright, safaridriver).
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";

const ROOT = path.dirname(path.dirname(new URL(import.meta.url).pathname));
const PLAYWRIGHT_BROWSERS = ["chromium", "firefox", "webkit"];
const REPLY = [
  "The viewer check: **bold text** and `inline code`.",
  "",
  "```java",
  "int answer = 42;",
  "```",
  "",
  "- first item",
  "- second item",
  "",
  "| Name | Value |",
  "| --- | --- |",
  "| alpha | 1 |",
  "",
  "See [the docs](https://example.com/docs).",
].join("\n");
const STEP = "```js\napi.readFile(\"note.txt\");\napi.git({op: \"status\"});\n\"read\"\n```";
const TERMINAL_EVENTS = ["session.started", "turn.started", "model.completed", "turn.completed"];

function usage(msg) {
  if (msg) console.error("viewer-check: " + msg);
  console.error("usage: node scripts/viewer-check.mjs JHARNESS [--browsers chromium,firefox,webkit,safari] [--out DIR] [--timeout SECONDS]");
  process.exit(2);
}

function parseArgs(argv) {
  const a = { browsers: PLAYWRIGHT_BROWSERS, out: path.join(ROOT, "target", "viewer-check"), timeout: 20 };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i];
    if (v === "--browsers") a.browsers = String(argv[++i] || "").split(",").filter(Boolean);
    else if (v === "--out") a.out = path.resolve(String(argv[++i] || ""));
    else if (v === "--timeout") a.timeout = Number(argv[++i]);
    else if (v === "-h" || v === "--help") usage();
    else if (v.startsWith("-")) usage("unknown option " + v);
    else rest.push(v);
  }
  if (rest.length !== 1) usage("give one jharness binary");
  a.bin = path.resolve(rest[0]);
  if (!fs.existsSync(a.bin)) usage(a.bin + " doesn't exist");
  const bad = a.browsers.filter(b => ![...PLAYWRIGHT_BROWSERS, "safari"].includes(b));
  if (!a.browsers.length || bad.length) usage("browsers are chromium, firefox, webkit and safari");
  if (!(a.timeout > 0)) usage("--timeout must be a positive number");
  return a;
}

// Playwright from this folder's node_modules or the global ones (npm install -g playwright).
function loadPlaywright() {
  const roots = [process.cwd(), ROOT];
  const g = spawnSync("npm", ["root", "-g"], { encoding: "utf8" });
  if (g.status === 0) roots.push(g.stdout.trim());
  for (const r of roots) {
    try {
      return createRequire(path.join(r, "noop.js"))("playwright");
    } catch {
      // Try the next place.
    }
  }
  return null;
}

function record(bin, tmp) {
  const home = path.join(tmp, "home");
  const ws = path.join(tmp, "ws");
  fs.mkdirSync(home);
  fs.mkdirSync(ws);
  // Spec 121: a user theme the page must follow: its colors come as data and are set as custom properties.
  fs.mkdirSync(path.join(home, ".jharness", "themes"), { recursive: true });
  fs.writeFileSync(path.join(home, ".jharness", "themes", "viewcheck.json"), JSON.stringify({
    name: "viewcheck", kind: "light", colors: { background: "#fafaf0", text: "#202020" } }));
  fs.writeFileSync(path.join(home, ".jharness", "settings.json"), JSON.stringify({ ui: { theme: "viewcheck" } }));
  // Spec 126: a step first, whose read and git run give routine lines (an allowed decision, git's exit 0, ok api calls).
  spawnSync("git", ["init", "-q", ws]);
  fs.writeFileSync(path.join(ws, "note.txt"), "note\n");
  const replay = path.join(tmp, "replay.jsonl");
  fs.writeFileSync(replay, JSON.stringify({ reply: STEP }) + "\n" + JSON.stringify({ reply: REPLY }) + "\n");
  const p = spawnSync(bin, ["--home", home, "--cwd", ws, "--replay", replay, "-p", "Show some Markdown."],
    { encoding: "utf8", env: { ...process.env, NO_COLOR: "1" }, timeout: 60_000 });
  if (p.status !== 0) {
    console.error("viewer-check: the replay session failed (exit " + p.status + ")\n" + p.stdout + p.stderr);
    process.exit(1);
  }
  return { home, ws };
}

// Starts `jharness view`; resolves with the address once printed. out() is everything it printed so far.
function startView(bin, s, timeout) {
  const child = spawn(bin, ["view", "--home", s.home, "--cwd", s.ws], { env: { ...process.env, NO_COLOR: "1" } });
  let text = "";
  child.stdout.on("data", d => { text += d; });
  child.stderr.on("data", d => { text += d; });
  const url = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("jharness view printed no address:\n" + text)), timeout * 1000);
    const look = () => {
      const m = /^Open (http\S+)/m.exec(text);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    };
    child.stdout.on("data", look);
    child.on("exit", code => reject(new Error("jharness view exited " + code + ":\n" + text)));
  });
  return { child, url, out: () => text };
}

// Runs in the page: what loaded and what rendered.
function pageFacts() {
  const mds = document.querySelectorAll(".reply .md");
  const md = mds[mds.length - 1]; // the last reply: the first is the step's (spec 126)
  const a = md && md.querySelector("a");
  const header = document.querySelector("header");
  return {
    status: (document.getElementById("status") || {}).textContent || "",
    styled: !!header && getComputedStyle(header).position === "sticky",
    markdownScript: typeof JHarnessMarkdown === "object",
    appScript: !!document.querySelector(".turn"),
    strong: !!(md && md.querySelector("strong")),
    pre: !!(md && md.querySelector("pre")),
    li: md ? md.querySelectorAll("li").length : 0,
    table: !!(md && md.querySelector("table")),
    link: a ? a.href : "",
    rawMarkdownLeft: md ? /\*\*|```/.test(md.textContent) : true,
    theme: document.body.dataset.theme || "",
    // Spec 126: routine lines are there but hidden until "details" is on; the step lines show.
    details: document.querySelectorAll(".step.detail").length,
    detailsShown: [...document.querySelectorAll(".step.detail")].filter(e => !e.classList.contains("hidden")).length,
    stepsShown: [...document.querySelectorAll(".step:not(.detail)")].filter(e => !e.classList.contains("hidden")).length,
    detailsBox: !!(document.getElementById("details") || {}).checked,
    badShown: [...document.querySelectorAll(".step.bad")].filter(e => !e.classList.contains("hidden")).map(e => e.textContent),
    // Spec 127: the java block's "int" is a keyword span, in the user theme's step color (it gives no syntax colors).
    keyword: (() => { const k = md && md.querySelector("pre .tok-keyword"); return k ? k.textContent + " " + getComputedStyle(k).color : ""; })(),
    background: getComputedStyle(document.body).backgroundColor,
    csp: window.__cspViolations || [],
  };
}

const CSP_WATCH = "window.__cspViolations = []; document.addEventListener('securitypolicyviolation', e => "
  + "window.__cspViolations.push(e.violatedDirective + ' ' + (e.blockedURI || '')));";

function judge(f) {
  const fails = [];
  if (!f.styled) fails.push("app.css not applied");
  if (!f.markdownScript) fails.push("markdown.js not loaded");
  if (!f.appScript) fails.push("app.js showed no turn");
  if (!f.strong) fails.push("no <strong>");
  if (!f.pre) fails.push("no <pre>");
  if (f.li < 2) fails.push("no list items");
  if (!f.table) fails.push("no <table>");
  if (!/^https:\/\/example\.com\/docs$/.test(f.link)) fails.push("no <a> to https://example.com/docs (" + (f.link || "none") + ")");
  if (f.rawMarkdownLeft) fails.push("raw ** or ``` left in the reply");
  if (f.theme !== "custom" || f.background !== "rgb(250, 250, 240)") {
    fails.push("the page didn't follow the terminal's user theme (" + f.theme + ", " + f.background + ")");
  }
  if (!f.details || f.detailsShown || f.detailsBox || f.stepsShown < 3) {
    fails.push("details: " + f.details + " routine lines, " + f.detailsShown + " shown, " + f.stepsShown + " step lines shown, box "
      + (f.detailsBox ? "on" : "off") + "; want some, none shown, at least 3 step lines, off");
  }
  // git's config query that finds nothing exits 1 with no output: not a failure to show.
  for (const b of f.badShown) fails.push("a failure shown for a step that went fine: " + b);
  if (f.keyword !== "int rgb(23, 146, 153)") fails.push("the java block's keyword isn't highlighted in the theme's color (" + f.keyword + ")");
  for (const v of f.csp) fails.push("CSP violation: " + v);
  return fails;
}

async function withPlaywright(pw, name, url, shot, timeout) {
  const fails = [];
  const browser = await pw[name].launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
    await page.addInitScript(CSP_WATCH);
    page.on("console", m => {
      if (m.type() === "error") fails.push("console error: " + m.text());
    });
    page.on("pageerror", e => fails.push("page error: " + e.message));
    page.on("requestfailed", r => {
      // The event stream is cut when the page closes; that isn't a failure.
      if (!r.url().includes("/events?")) fails.push("request failed: " + r.url().replace(/t=[^&]+/, "t=…") + " " + (r.failure() || {}).errorText);
    });
    const loaded = new Set();
    page.on("response", r => {
      const u = new URL(r.url());
      if (r.status() >= 400) fails.push(r.status() + " for " + u.pathname);
      else loaded.add(u.pathname);
    });
    await page.goto(url);
    await page.waitForFunction(() => document.getElementById("status").textContent === "live", null, { timeout: timeout * 1000 });
    await page.waitForSelector(".reply .md table", { timeout: timeout * 1000 });
    await page.waitForTimeout(1500); // late requests, such as a favicon
    for (const f of ["/app.css", "/app.js", "/markdown.js", "/highlight.js"]) {
      if (!loaded.has(f)) fails.push(f + " not loaded");
    }
    fails.push(...judge(await page.evaluate(pageFacts)));
    // Spec 121: the menu's theme picker; the choice is this browser's.
    await page.selectOption("#theme", "dracula");
    const picked = await page.evaluate(() => [document.body.dataset.theme, getComputedStyle(document.body).backgroundColor,
      getComputedStyle(document.querySelector("pre .tok-keyword")).color]);
    if (picked[0] !== "dracula" || picked[1] !== "rgb(40, 42, 54)" || picked[2] !== "rgb(255, 121, 198)") {
      fails.push("picking Dracula gave " + picked.join(", "));
    }
    await page.selectOption("#theme", "");
    // Spec 126: "details" shows the routine lines at once, and the browser remembers it after a reload.
    await page.check("#details");
    const on = await page.evaluate(() => [...document.querySelectorAll(".step.detail")].filter(e => e.classList.contains("hidden")).length);
    if (on) fails.push("details on left " + on + " routine lines hidden");
    // Spec 130: the menu's edge, dragged before this reload and checked after it. One reload for both: the server takes
    // 8 viewers, and the streams of a finished session's closed pages are only noticed when it writes again.
    const resize = await dragMenu(page);
    await page.reload();
    await page.waitForSelector(".reply .md table", { timeout: timeout * 1000 });
    const kept = await page.evaluate(() => [document.getElementById("details").checked,
      [...document.querySelectorAll(".step.detail")].filter(e => !e.classList.contains("hidden")).length]);
    if (!kept[0] || !kept[1]) fails.push("details wasn't remembered after a reload (" + kept.join(", ") + ")");
    await page.uncheck("#details");
    fails.push(...await afterReload(page, resize));
    // Playwright's WebKit screenshot injects a <style> (to hide the caret) that the page's CSP refuses, which would show
    // as a console error; the page is judged before the screenshot.
    const judged = [...fails];
    await page.screenshot({ path: shot, fullPage: true, caret: "initial" });
    return { version: browser.version(), fails: judged };
  } finally {
    await browser.close();
  }
}

// Spec 130: the menu's edge. A mouse drag changes the width between 160 px and half the window, selects no text and is
// remembered after a reload; the arrow keys, Home and End move it too; a smaller window narrows it until the window grows
// back; a double-click goes back to 280 px.
function menuHelpers(page, fails) {
  const menuWidth = () => page.evaluate(() => Math.round(document.getElementById("menu").getBoundingClientRect().width));
  // The window's resize event, and a drag's last move, may land a frame later: wait up to a second for the width.
  async function near(want, what) {
    let got = await menuWidth();
    for (let i = 0; i < 20 && Math.abs(got - want) > 2; i++) {
      await page.waitForTimeout(50);
      got = await menuWidth();
    }
    if (Math.abs(got - want) > 2) fails.push("menu width " + what + ": " + got + ", want " + want);
  }
  const edge = () => page.locator("#menu + .resizer");
  // A drag of dx pixels, kept inside the window (a pointer outside it is reported differently by each browser).
  async function drag(dx) {
    const b = await edge().boundingBox();
    if (!b) throw new Error("the menu has no edge to drag");
    const x = b.x + b.width / 2, y = b.y + b.height / 2;
    dx = Math.max(5 - x, Math.min(page.viewportSize().width - 5 - x, dx));
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx / 2, y, { steps: 4 });
    await page.mouse.move(x + dx, y, { steps: 4 });
    await page.mouse.up();
  }
  return { menuWidth, near, edge, drag };
}

async function dragMenu(page) {
  const fails = [];
  const { near, edge, drag } = menuHelpers(page, fails);
  const half = Math.floor(page.viewportSize().width / 2);
  await near(280, "at first");
  const aria = await edge().evaluate(e => [e.role, e.ariaOrientation, e.ariaValueMin, e.ariaValueMax, e.tabIndex]);
  if (aria.join() !== ["separator", "vertical", "160", String(half), 0].join()) fails.push("the edge's ARIA: " + aria.join(", "));
  await drag(120);
  await near(400, "after dragging 120 px right");
  if (await page.evaluate(() => String(window.getSelection())) !== "") fails.push("dragging selected text");
  await drag(2000);
  await near(half, "dragged to the window's right edge");
  await drag(-2000);
  await near(160, "dragged to the window's left edge");
  await drag(200);
  await near(360, "dragged back");
  return fails;
}

async function afterReload(page, before) {
  const fails = [...before];
  const { near, edge } = menuHelpers(page, fails);
  const half = Math.floor(page.viewportSize().width / 2);
  await near(360, "after a reload");
  const saved = await page.evaluate(() => window.localStorage.getItem("jharness.menuWidth"));
  if (saved !== "360") fails.push("jharness.menuWidth is " + saved + ", want 360");
  await edge().focus();
  await page.keyboard.press("ArrowRight");
  await near(376, "after ArrowRight");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await near(344, "after ArrowLeft twice");
  await page.keyboard.press("End");
  await near(half, "after End");
  const size = page.viewportSize();
  await page.setViewportSize({ width: 1000, height: size.height });
  await near(500, "in a 1000 px window");
  await page.setViewportSize(size);
  await near(half, "with the window back");
  await page.keyboard.press("Home");
  await near(160, "after Home");
  await edge().dblclick();
  await near(280, "after a double-click");
  const reset = await page.evaluate(() => window.localStorage.getItem("jharness.menuWidth"));
  if (reset !== null) fails.push("a double-click left jharness.menuWidth at " + reset);
  return fails;
}

async function freePort() {
  return new Promise(resolve => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

// The real Safari through safaridriver's WebDriver endpoint.
async function withSafari(url, shot, timeout) {
  const which = spawnSync("which", ["safaridriver"], { encoding: "utf8" });
  if (which.status !== 0) {
    return { skipped: "no safaridriver (Safari on macOS only)" };
  }
  const port = await freePort();
  const driver = spawn("safaridriver", ["-p", String(port)], { stdio: ["ignore", "pipe", "pipe"] });
  let driverErr = "";
  driver.stderr.on("data", d => { driverErr += d; });
  const base = "http://127.0.0.1:" + port;
  const call = async (method, p, body) => {
    const r = await fetch(base + p, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json();
    if (!r.ok) throw new Error((j.value && (j.value.message || j.value.error)) || ("HTTP " + r.status));
    return j.value;
  };
  let session = null;
  let version = "";
  try {
    for (let i = 0; i < 50; i++) {
      try {
        await call("GET", "/status");
        break;
      } catch {
        await new Promise(r => setTimeout(r, 100));
      }
    }
    try {
      const v = await call("POST", "/session", { capabilities: { alwaysMatch: { browserName: "safari" } } });
      session = v.sessionId;
      version = (v.capabilities && v.capabilities.browserVersion) || "";
    } catch (e) {
      return { setup: "safaridriver couldn't start Safari: " + e.message + (driverErr ? " " + driverErr.trim() : "")
        + "\n  Turn on Safari > Settings > Advanced > \"Show features for web developers\", then Develop > \"Allow Remote Automation\","
        + " and run `safaridriver --enable` once." };
    }
    const s = "/session/" + session;
    await call("POST", s + "/url", { url });
    await call("POST", s + "/execute/sync", { script: CSP_WATCH, args: [] });
    const end = Date.now() + timeout * 1000;
    let facts = null;
    while (Date.now() < end) {
      facts = await call("POST", s + "/execute/sync", { script: "return (" + pageFacts.toString() + ")()", args: [] });
      if (facts.status === "live" && facts.table) break;
      await new Promise(r => setTimeout(r, 200));
    }
    await new Promise(r => setTimeout(r, 1500));
    facts = await call("POST", s + "/execute/sync", { script: "return (" + pageFacts.toString() + ")()", args: [] });
    const fails = facts.status === "live" ? [] : ["status is \"" + facts.status + "\", not live"];
    fails.push(...judge(facts));
    fs.writeFileSync(shot, Buffer.from(await call("GET", s + "/screenshot"), "base64"));
    return { version: "Safari " + version, fails, note: "WebDriver has no console or network log; CSP checked from the page after load" };
  } finally {
    if (session) await call("DELETE", "/session/" + session).catch(() => {});
    driver.kill();
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const needsPw = args.browsers.some(b => PLAYWRIGHT_BROWSERS.includes(b));
  const pw = needsPw ? loadPlaywright() : null;
  if (needsPw && !pw) {
    console.error("viewer-check: Playwright isn't installed. Install it and its browsers (not part of the build or CI):\n"
      + "  npm install -g playwright\n"
      + "  npx playwright install chromium firefox webkit\n"
      + "  # Linux may also need the browsers' system libraries: sudo \"$(command -v npx)\" playwright install-deps");
    process.exit(2);
  }
  fs.mkdirSync(args.out, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jharness-viewer-check-"));
  let failed = false;
  let view = null;
  try {
    const s = record(args.bin, tmp);
    view = startView(args.bin, s, args.timeout);
    const url = await view.url;
    for (const name of args.browsers) {
      const shot = path.join(args.out, "viewer-" + name + "-" + os.platform() + ".png");
      let r;
      try {
        r = name === "safari" ? await withSafari(url, shot, args.timeout) : await withPlaywright(pw, name, url, shot, args.timeout);
      } catch (e) {
        r = { fails: [String(e.message).split("\n")[0]] };
      }
      if (r.skipped) {
        console.log("viewer " + name + " skipped  " + r.skipped);
        continue;
      }
      if (r.setup) {
        console.log("viewer " + name + " fail  " + r.setup);
        failed = true;
        continue;
      }
      const ok = r.fails.length === 0;
      failed = failed || !ok;
      console.log("viewer " + name + " " + (ok ? "pass" : "fail") + "  " + (r.version || "") + "  screenshot=" + shot
        + (r.note ? "  (" + r.note + ")" : "") + (ok ? "" : "\n  " + r.fails.join("\n  ")));
    }
    const missing = TERMINAL_EVENTS.filter(e => !new RegExp("  " + e.replace(".", "\\.") + "\\b").test(view.out()));
    const ok = missing.length === 0;
    failed = failed || !ok;
    console.log("viewer terminal " + (ok ? "pass" : "fail") + "  jharness view printed " + (ok ? TERMINAL_EVENTS.join(", ") : "no " + missing.join(", ")));
  } catch (e) {
    console.log("viewer fail  " + e.message);
    failed = true;
  } finally {
    if (view) view.child.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  process.exit(failed ? 1 : 0);
}

main();
