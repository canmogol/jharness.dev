#!/usr/bin/env node
// Manual browser check of the web session viewer (spec 053, D-083). Not run in CI: browsers add minutes per run.
// Run it after any change to the viewer (assets/web, src/web) and before each release; docs/testing/manual-checks.md says how.
//
// Usage:
//   node scripts/viewer-check.mjs path/to/jharness                       # chromium, firefox, webkit
//   node scripts/viewer-check.mjs path/to/jharness --browsers webkit,safari --out work/viewer-check
//   node scripts/viewer-check.mjs path/to/jharness --browsers safari --safaridriver-url http://127.0.0.1:4444
//
// It records a session whose reply has Markdown (bold, a code block, a list, a table, a link), starts
// `jharness view` on it and opens the address in each browser. For each one it waits for "live", then checks:
//   - the page loaded its scripts and stylesheet;
//   - no console errors, page errors or CSP violations;
//   - no response of 400 or more (the favicon included) and no failed request;
//   - the reply rendered as Markdown: <strong>, <pre>, <li>, <table>, and <a> with an https href;
//   - the step's routine lines (spec 126) are hidden until Events is "details" (spec 176), which the browser remembers;
//   - the menu's edge (spec 130) resizes it by mouse and keyboard, within its limits, remembered, reset by a double-click;
//   - the token leaves the address bar after load, and a reload reopens the page with it through the token-less page (spec 186);
// and saves a screenshot. It also checks that `jharness view` printed the events in the terminal.
// Spec 131: it then runs a live session in tmux (its own server) whose main agent starts a subagent that finishes and a
// background one that waits on a question, opens `/view`'s control link and checks the menu's agent cards: the order, the
// name, the status pill with its icon, the steps, the elapsed time, the task clamped to two lines with "more", the reply
// preview, the current question and Stop; it saves screenshots of the menu in a dark and a light theme. Spec 140: each card's
// second row starts with the model the subagent runs (a replay session's model id, "replay"), with the name in its tooltip.
// Spec 128: a live session with the example plugin (examples/.jharness/plugins/changes): on the control link the plugins
// pane opens and closes from the header, its left edge drags and takes keys and its width is remembered after a reload;
// the section shows the line, the rows, the pill and the calls; "Review changes" fills the message box and sends nothing;
// "Turn off" turns it off; screenshots of the pane in a dark and a light theme. Spec 179 (plugins-empty): a session with no
// plugin, one per browser: the control link's pane shows "No plugins loaded." and Reload plugins; the example plugin is
// copied into the home, the click loads it, its section appears and the terminal notes it; screenshots of the empty pane.
// Spec 133: a second live session, whose replay streams long replies a line every 25 ms ("deltaMs"), checks that the page
// follows the conversation: on the control link in a wide window and the watch link in a narrow one with the menu open over
// it, the reply's newest line stays in view while it streams; a wheel or PageUp stops following and the page stays put while
// the reply grows; "Jump to latest" shows, is pressed with the keyboard and resumes following; End resumes it too. It saves
// the jump button in Dracula and Solarized Light.
// Spec 137: the header shows the workspace with its git branch, on the watch link from the log and on the control link
// after a switch made outside JHarness.
// Spec 139: a replayed session whose reply calls api.todos with done, in-progress and pending items (one long), in an 1100 px window with the menu open: the stream
// shows a "todos (N/M done)" header and one row per item with its mark, the long item wraps under its text (not under the
// mark), done rows are dimmed; screenshots of the list in Dracula and Solarized Light.
// Spec 142: on a view of its own of the first session, each Font, Size and Line spacing choice gives the reply's prose the
// font family, size and line height it names while the code block stays monospace and follows the size and spacing; a reload
// keeps the choice and a stored value that isn't an option gets the default; at the largest size nothing overflows a 390 px
// window (the watch link with the menu open, and the plugins check's control link); screenshots at the smallest and largest
// size in Dracula and Solarized Light.
// Spec 198: every built-in theme in the Theme select paints the page in its file's background, text and keyword colors,
// and its text is at least 4.5:1 on its card; screenshots of SynthWave '84, Poimandres, GitHub Light and Gruvbox Material Light.
// Spec 146: theme, font, size and line spacing are in the Settings panel (the checks above open it from the gear to pick
// them). On a view of its own of the first session: the menu keeps its working controls; the gear (named "Settings") opens
// a modal dialog with focus on its first setting; Tab and Shift+Tab go round inside it; Esc, a backdrop click and Close
// close it and focus returns to the gear; Reset to defaults gives back the defaults (only the panel's keys; Events and the
// menu width stay) and Reset widths the menu's 280 px, both after a reload; at Largest in a 390 px window the panel fits and
// scrolls; screenshots of the panel in Dracula and Solarized Light and at the phone width.
// Spec 174: every menu section (View and Session too) and each plugin's section is closed until opened, so the checks above
// open the one they use first (openSection). On a live session of its own: the control link's menu shows only the titles at
// first, with "idle" in the header; Tab goes from title to title, Enter and Space open them; the open ones are remembered
// after a reload and Reset to defaults closes them; everything open fits a 390 px window at Largest; the watch link shows
// only View; the dictation key is in Settings (the dictation check); screenshots of the menu closed and open in Dracula and
// Solarized Light, the header's gear included.
// Spec 176: on a view of its own of the first session's log with every "level" taken out (a log from before levels): the
// View's Events select has none, steps, details and all; at each one the lines shown are exactly those whose host-stamped
// level it includes (an event line per event only at all); the choice is remembered after a reload; the Agent select is
// main, each subagent, all. The agents check also wants the Agent select to be main, sub-1, sub-2, all, as /follow's Tab offers.
// Spec 269: that log gets two turns with subagents' replies, the second as JHarness 0.0.9 wrote it: with main and all, at every
// level, the lines name them, and only the failed one's part is red.
// Spec 196 (target): a live session whose main agent starts the custom agent adversarial-reviewer as sub-1 and a default
// subagent as sub-2: on the control link the message box's To select and the View's Agent select both name them
// "adversarial-reviewer (sub-1)" and "sub-2", the options' values stay main, sub-1 and sub-2, and the placeholder names
// the picked one, "Message adversarial-reviewer (sub-1) (⌘+Enter sends)", or "the main agent"; screenshots of the box.
// Spec 263 (waits): a live session whose main agent ran eight subagents, one of them out of steps, and waits for two in the
// background, one of which asks something. On the control link: the row above the message box, its seconds, the header, both in
// a 390 px window too; the menu's filter, its counts, the search, that a reload keeps the choice and Reset to defaults clears it.
// The last browser stops one of the two: the row names the other, and its Show button filters the timeline.
// Spec 263 (ended): a session per browser whose main agent waits for a subagent. While the state polls fail, and once the session
// has ended with the page open, the row and the header's words are gone and the card's clock stands still; a good poll brings
// them back.
// Spec 261 (note): on a live session's two links in one browser: the line that says which link it is closes by click and by key, for
// each link by itself, and stays closed after a reload; Reset to defaults brings both back, in the other page too; the header's
// label stays, also at 390 px and the largest text; the focus goes on behind the line, where the next Tab scrolls nothing, and the
// message box and the panes don't move; with a long path the header stays under half of a narrow window, in "ended" too; an odd stored value counts as open, and without localStorage the button works all the same.
// Spec 226 (stop): on a live session's control link, a message sent while a reply streams is queued; Stop ends that reply, and
// the queued message's reply comes next.
// "safari" drives the real Safari through safaridriver (macOS, "Allow Remote Automation" on); WebDriver has no
// console or network log, so for Safari only the page, CSP violations seen by the page, and Markdown are checked.
// It starts its own safaridriver on a free port and stops it after. With --safaridriver-url (spec 199) it uses a
// safaridriver that is already listening there instead (one started with `safaridriver -p PORT`, kept running in the
// logged-in desktop session), and neither starts nor stops one; if nothing answers there, Safari's check fails with how
// to start one.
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
// Spec 196: the main agent starts the custom agent adversarial-reviewer as sub-1, then a default subagent as sub-2.
const TARGET_AGENT = "adversarial-reviewer";
const TARGET_REPLIES = [
  "```js\napi.spawnAgent({agent: " + JSON.stringify(TARGET_AGENT) + ", task: 'Review note.txt'});\napi.spawnAgent({task: 'Read note.txt'});\n'started'\n```",
  "Reviewed it.",
  "Read it.",
  "Started them.",
];
// Spec 131: the main agent starts sub-1 (which replies at once) and sub-2 (in the background, which waits on a question).
const AGENT_TASK = "Read note.txt and every file next to it, list what each one says, then compare them with the README and say "
  + "which notes are out of date, which are missing, and what you would change first, with file paths.";
const AGENT_REPLIES = [
  "```js\napi.spawnAgent({task: " + JSON.stringify(AGENT_TASK) + "});\napi.spawnAgent({task: 'Save c.txt', background: true});\n"
    // Not by a clock: agent code sees whole seconds only. The counting keeps its api calls few.
    + "while (JSON.parse(api.agents())[1].status !== 'waiting') { for (let i = 0, n = 0; i < 1e7; i++) n ^= i; }\n"
    + "JSON.parse(api.agents())[1].status\n```",
  "## Found three notes in note.txt\n\nThe second one is out of date.",
  "```js\napi.writeFile('c.txt', 'saved')\n```",
  "Started them.",
];
// Spec 263: eight subagents one after another, the last one out of steps; then sub-9 asks, and sub-10 works until it is stopped. A loop would be ended after
// 30 s of CPU time (sandbox.MaxCPUTime), so sub-10 loops only until main's turn is over, and then writes a reply of 15 minutes, a line a second. Replies come one
// at a time, in this order, so it must not begin before main has its last one.
const WAITS_REPLIES = [
  "```js\nconst until = ok => { while (!ok(JSON.parse(api.agents()).at(-1))) { for (let i = 0, n = 0; i < 1e7; i++) n ^= i; } };\n"
    + "for (let i = 1; i <= 7; i++) api.spawnAgent({task: 'Check part ' + i + ' of the notes'});\n"
    + "api.spawnAgent({task: 'Check them all', maxSteps: 1});\n"
    + "api.spawnAgent({task: 'Save c.txt', background: true});\nuntil(a => a.status === 'waiting');\n"
    + "api.spawnAgent({task: 'Watch the build', background: true});\nuntil(a => a.steps > 0);\n'started'\n```",
  ...[1, 2, 3, 4, 5, 6, 7].map(i => "Part " + i + " is fine."),
  "```js\n1\n```",
  "```js\n2\n```",
  "```js\napi.writeFile('c.txt', 'saved')\n```",
  "```js\nwhile (!JSON.parse(api.stat('started.txt')).exists) { for (let i = 0, n = 0; i < 1e7; i++) n ^= i; }\n```",
  "Started them.",
].map(reply => ({ reply })).concat([{ reply: "Watching.\n" + "\n".repeat(900), deltaMs: 1000 }]);
// Its subagent asks something, which takes no CPU time however long it lasts.
const ENDED_REPLIES = [
  "```js\napi.spawnAgent({task: 'Save c.txt', background: true});\n"
    + "while (JSON.parse(api.agents())[0].status !== 'waiting') { for (let i = 0, n = 0; i < 1e7; i++) n ^= i; }\n'started'\n```",
  "```js\napi.writeFile('c.txt', 'saved')\n```",
  "Started it.",
].map(reply => ({ reply }));
// Spec 133: long replies streamed a line at a time, three per browser (A and B check following, C the jump button's looks).
const FOLLOW_PACE_MS = 25;
function streamedReply(tag, lines) {
  const out = ["## Streamed reply " + tag, ""];
  for (let i = 1; i <= lines; i++) {
    out.push("Line " + i + " of streamed reply " + tag + ": the browser view keeps the newest line in sight while it arrives.", "");
    if (i % 40 === 20) out.push("```java", "int line = " + i + ";", "```", "");
  }
  out.push("End of streamed reply " + tag + ".");
  return out.join("\n");
}
// Spec 139: a todo list with every status; the long item wraps in the check's narrow window.
const TODO_ITEMS = [
  { text: "Read context: the roadmap, the decisions and the constitution", status: "done" },
  { text: "Create branch for spec 001", status: "in_progress" },
  { text: "Write specs/001-first-feature/spec.md with the user stories, the acceptance criteria and the out-of-scope list, "
    + "then check every criterion against the roadmap item it comes from", status: "pending" },
  { text: "Review, commit and push", status: "pending" },
];
const TODO_ITEMS_TEXT = TODO_ITEMS.map(i => i.text).join("|");
const TODO_REPLIES = ["```js\napi.todos(" + JSON.stringify(TODO_ITEMS) + ");\n\"listed\"\n```", "Listed the steps."];
const TERMINAL_EVENTS = ["session.started", "turn.started", "model.completed", "turn.completed"];

function usage(msg) {
  if (msg) console.error("viewer-check: " + msg);
  console.error("usage: node scripts/viewer-check.mjs JHARNESS [--browsers chromium,firefox,webkit,safari] [--out DIR] [--timeout SECONDS] [--only viewer,todos,text,settings,menu,agents,note,waits,target,plugins,plugins-empty,follow,ended,stop,dictation,events] [--safaridriver-url http://127.0.0.1:PORT]");
  console.error("  --safaridriver-url URL  use the safaridriver already listening at URL for safari, instead of starting one");
  process.exit(2);
}

function parseArgs(argv) {
  const a = { browsers: PLAYWRIGHT_BROWSERS, out: path.join(ROOT, "work", "viewer-check"), timeout: 20, only: null,
    safaridriverUrl: null };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i];
    if (v === "--browsers") a.browsers = String(argv[++i] || "").split(",").filter(Boolean);
    else if (v === "--out") a.out = path.resolve(String(argv[++i] || ""));
    else if (v === "--timeout") a.timeout = Number(argv[++i]);
    else if (v === "--only") a.only = String(argv[++i] || "").split(",").filter(Boolean);
    else if (v === "--safaridriver-url") a.safaridriverUrl = driverUrl(String(argv[++i] || ""));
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
  if (a.safaridriverUrl && !a.browsers.includes("safari")) usage("--safaridriver-url is for --browsers safari");
  return a;
}

// --safaridriver-url: an http address with no path, query or user part, such as http://127.0.0.1:4444.
function driverUrl(v) {
  let u;
  try {
    u = new URL(v);
  } catch {
    usage("--safaridriver-url needs an address such as http://127.0.0.1:4444, not \"" + v + "\"");
  }
  if (u.protocol !== "http:" || u.username || u.password || u.search || u.hash || (u.pathname !== "/" && u.pathname !== "")) {
    usage("--safaridriver-url needs an address such as http://127.0.0.1:4444, not \"" + v + "\"");
  }
  return u.origin;
}

// Spec 186 (D-222): a reload asks for the address without its token, which the viewer refuses (403) with the page that
// reopens it from the tab's storage. That refusal and the console line browsers log for it are expected.
function isReopen(r) {
  const u = new URL(r.url());
  return r.status() === 403 && u.pathname === "/" && !u.searchParams.has("t");
}

function consoleError(m) {
  if (m.type() !== "error") return false;
  const at = (m.location() || {}).url || "";
  try {
    const u = new URL(at);
    if (/\b403\b/.test(m.text()) && u.pathname === "/" && !u.searchParams.has("t")) return false;
  } catch {
    // No address: a real error.
  }
  return true;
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
  spawnSync("git", ["init", "-q", "-b", "viewcheck", ws]);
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
    // Spec 126: routine lines are there but hidden until Events is details (spec 176); the step lines show.
    details: document.querySelectorAll(".step[data-level=details]").length,
    detailsShown: [...document.querySelectorAll(".step[data-level=details]")].filter(e => !e.classList.contains("hidden")).length,
    stepsShown: [...document.querySelectorAll(".step:not([data-level=details])")].filter(e => !e.classList.contains("hidden")).length,
    detailsBox: (document.getElementById("events") || {}).value === "details",
    badShown: [...document.querySelectorAll(".step.bad")].filter(e => !e.classList.contains("hidden")).map(e => e.textContent),
    // Spec 127: the java block's "int" is a keyword span, in the user theme's step color (it gives no syntax colors).
    keyword: (() => { const k = md && md.querySelector("pre .tok-keyword"); return k ? k.textContent + " " + getComputedStyle(k).color : ""; })(),
    background: getComputedStyle(document.body).backgroundColor,
    csp: window.__cspViolations || [],
    where: (document.getElementById("where") || {}).textContent || "",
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
  // Said on a machine without a systemd user session, such as a container; it is meant to stand out.
  for (const b of f.badShown) if (!/no systemd user session|has no memory limit of its own/.test(b)) fails.push("a failure shown for a step that went fine: " + b);
  if (f.keyword !== "int rgb(23, 146, 153)") fails.push("the java block's keyword isn't highlighted in the theme's color (" + f.keyword + ")");
  for (const v of f.csp) fails.push("CSP violation: " + v);
  if (!/\/ws \(viewcheck\) · /.test(f.where)) fails.push("the header doesn't show the branch: " + JSON.stringify(f.where));
  return fails;
}

// Spec 174: the menu's sections are closed until opened; a check that uses one opens it first, by its title.
async function openSection(page, id) {
  if (!await page.evaluate(i => document.getElementById(i).open, id)) await page.click("#" + id + " > summary");
}

// Spec 146: theme, font, size and line spacing are in the Settings panel: open it from the header's gear, pick, close it.
async function pickSetting(page, sel, value) {
  await page.click("#settingsBtn");
  await page.selectOption(sel, value);
  await page.click("#settingsClose");
}

// Spec 198: the theme files the picker's entries must match, and the four themes photographed.
const THEME_DIR = path.join(ROOT, "assets/themes");
const THEME_SHOTS = ["synthwave-84", "poimandres", "github-light", "gruvbox-material-light"];

function rgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return "rgb(" + (n >> 16) + ", " + ((n >> 8) & 255) + ", " + (n & 255) + ")";
}

async function everyTheme(page) {
  const fails = [];
  const options = await page.evaluate(() => [...document.querySelectorAll("#theme option")].map(o => o.value).filter(v => v && v !== "default"));
  const files = fs.readdirSync(THEME_DIR).filter(f => f.endsWith(".json")).map(f => f.slice(0, -5)).sort();
  if ([...options].sort().join() !== files.join()) fails.push("the picker's themes " + options.join() + " aren't the theme files " + files.join());
  for (const theme of options) {
    const c = JSON.parse(fs.readFileSync(path.join(THEME_DIR, theme + ".json"), "utf8")).colors;
    await pickSetting(page, "#theme", theme);
    const f = await page.evaluate(() => [document.body.dataset.theme, getComputedStyle(document.body).backgroundColor,
      getComputedStyle(document.body).color, getComputedStyle(document.querySelector("pre .tok-keyword")).color]);
    const want = [theme, rgb(c.background), rgb(c.text), rgb(c.keyword)];
    if (f.join() !== want.join()) fails.push("theme " + theme + " gave " + f.join(", ") + ", not " + want.join(", "));
    // Review R4: the page shows text on the card (code blocks, the message box, the menu's selects): 4.5:1 there too.
    const card = await page.evaluate(() => getComputedStyle(document.body).getPropertyValue("--card").trim());
    const ratio = contrast(c.text, card);
    if (!(ratio >= 4.5)) fails.push("theme " + theme + ": text " + c.text + " on the card " + card + " is " + ratio.toFixed(2) + ":1, under 4.5:1");
  }
  return fails;
}

// WCAG 2's contrast ratio of two #rrggbb colors.
function contrast(a, b) {
  const lum = h => {
    const v = [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

// Taken after the page is judged, as WebKit's screenshot style is refused by the CSP (see withPlaywright).
async function themeShots(page, name, out) {
  for (const theme of THEME_SHOTS) {
    await pickSetting(page, "#theme", theme);
    await page.screenshot({ path: path.join(out, "theme-" + name + "-" + theme + "-" + os.platform() + ".png"), caret: "initial" });
  }
  await pickSetting(page, "#theme", "");
}

async function withPlaywright(pw, name, url, shot, timeout) {
  const fails = [];
  const browser = await pw[name].launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
    await page.addInitScript(CSP_WATCH);
    page.on("console", m => {
      if (consoleError(m)) fails.push("console error: " + m.text());
    });
    page.on("pageerror", e => fails.push("page error: " + e.message));
    page.on("requestfailed", r => {
      // The event stream is cut when the page closes; that isn't a failure.
      if (!r.url().includes("/events?")) fails.push("request failed: " + r.url().replace(/t=[^&]+/, "t=…") + " " + (r.failure() || {}).errorText);
    });
    const loaded = new Set();
    let reopened = 0;
    // Spec 186 (review R1): every navigation with the token is a visit with it in the browser's history; only the first.
    let tokenVisits = 0;
    page.on("framenavigated", f => {
      if (f === page.mainFrame() && new URL(f.url()).searchParams.has("t")) tokenVisits++;
    });
    page.on("response", r => {
      const u = new URL(r.url());
      // Spec 186: a reload of the page, whose address no longer has the token, gets the 403 page that reopens it.
      if (isReopen(r)) reopened++;
      else if (r.status() >= 400 && !isReopen(r)) fails.push(r.status() + " for " + u.pathname);
      else loaded.add(u.pathname);
    });
    await page.goto(url);
    await page.waitForFunction(() => document.getElementById("status")?.textContent === "live", null, { timeout: timeout * 1000 });
    await page.waitForSelector(".reply .md table", { timeout: timeout * 1000 });
    // Spec 186 (D-222): the token leaves the address bar once the page loaded.
    if (new URL(page.url()).searchParams.has("t")) fails.push("the token is still in the address bar: " + page.url().replace(/t=[^&]+/, "t=…"));
    await page.waitForTimeout(1500); // late requests, such as a favicon
    for (const f of ["/app.css", "/app.js", "/markdown.js", "/highlight.js"]) {
      if (!loaded.has(f)) fails.push(f + " not loaded");
    }
    fails.push(...judge(await page.evaluate(pageFacts)));
    // Spec 121: the menu's theme picker; the choice is this browser's.
    await pickSetting(page, "#theme", "dracula");
    const picked = await page.evaluate(() => [document.body.dataset.theme, getComputedStyle(document.body).backgroundColor,
      getComputedStyle(document.querySelector("pre .tok-keyword")).color]);
    if (picked[0] !== "dracula" || picked[1] !== "rgb(40, 42, 54)" || picked[2] !== "rgb(255, 121, 198)") {
      fails.push("picking Dracula gave " + picked.join(", "));
    }
    // Spec 198: every built-in theme in the picker paints the page in its file's colors; screenshots of two dark and two light.
    fails.push(...await everyTheme(page));
    await pickSetting(page, "#theme", "");
    // Spec 126: "details" shows the routine lines at once, and the browser remembers it after a reload.
    await openSection(page, "pView");
    await page.selectOption("#events", "details");
    const on = await page.evaluate(() => [...document.querySelectorAll(".step[data-level=details]")].filter(e => e.classList.contains("hidden")).length);
    if (on) fails.push("details on left " + on + " routine lines hidden");
    fails.push(...await lookupsOpen(page));
    // Spec 130: the menu's edge, dragged before this reload and checked after it. One reload for both: the server takes
    // 8 viewers, and the streams of a finished session's closed pages are only noticed when it writes again.
    const resize = await dragMenu(page);
    await page.reload();
    await page.waitForSelector(".reply .md table", { timeout: timeout * 1000 });
    // Spec 186: the reload went through the page that reopens with the tab's token, and the token left the address again.
    await page.waitForFunction(() => document.getElementById("status")?.textContent === "live", null, { timeout: timeout * 1000 });
    if (reopened !== 1) fails.push("the reload didn't go through the reopening page once (" + reopened + ")");
    if (new URL(page.url()).searchParams.has("t")) fails.push("after the reload the token is in the address bar again");
    if (tokenVisits !== 1) fails.push("the token was in " + tokenVisits + " visits' addresses, want only the link opened");
    const kept = await page.evaluate(() => [document.getElementById("events").value === "details",
      [...document.querySelectorAll(".step[data-level=details]")].filter(e => !e.classList.contains("hidden")).length]);
    if (!kept[0] || !kept[1]) fails.push("details wasn't remembered after a reload (" + kept.join(", ") + ")");
    await page.selectOption("#events", "steps");
    fails.push(...await afterReload(page, resize));
    // Playwright's WebKit screenshot injects a <style> (to hide the caret) that the page's CSP refuses, which would show
    // as a console error; the page is judged before the screenshot.
    const judged = [...fails];
    await page.screenshot({ path: shot, fullPage: true, caret: "initial" });
    await themeShots(page, name, path.dirname(shot));
    return { version: browser.version(), fails: judged };
  } finally {
    await browser.close();
  }
}

// Spec 176: a copy of a recorded session's home whose logs have no "level" field, as a log from before levels.
function withoutLevels(s, tmp) {
  const home = path.join(tmp, "home-old-levels");
  fs.cpSync(s.home, home, { recursive: true });
  let lines = 0;
  const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).forEach(d => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) walk(p);
    else if (d.name.endsWith(".jsonl")) {
      fs.writeFileSync(p, fs.readFileSync(p, "utf8").split("\n").map(l => {
        if (!l.trim()) return l;
        const o = JSON.parse(l);
        if ("level" in o) lines++;
        delete o.level;
        return JSON.stringify(o);
      }).join("\n"));
      fs.appendFileSync(p, finishedEvents(JSON.parse(fs.readFileSync(p, "utf8").trim().split("\n").at(-1))));
    }
  });
  walk(path.join(home, ".jharness", "sessions"));
  if (!lines) throw new Error("the recorded log had no level fields to take out");
  return { home, ws: s.ws };
}

// Spec 269: two turns with the replies of subagents that finished, as lines of the log that ends with `last`.
function finishedEvents({ session, ts }) {
  let n = 0;
  const line = (agent, turn, type, body) => JSON.stringify({ id: "finished-" + ++n, ts, session, agent, turn, source: "host", type, ...body }) + "\n";
  const sub = (k, customAgent, stopReason, steps) => line("sub-" + k, 1, "subagent.started", { task: "t", customAgent, maxSteps: 9, background: true })
    + line("sub-" + k, 1, "subagent.completed", { stopReason, steps, durationMs: 5 });
  return sub(1, "jack", "error", 0) + sub(2, "default", "done", 14) + line("main", 8, "turn.started", { prompt: "auto", auto: true })
    + line("main", 8, "subagent.delivered", { agents: ["sub-2", "sub-1"], ended: [{ agent: "sub-2", status: "done", steps: 14 }, { agent: "sub-1", status: "error", steps: 0 }] })
    + sub(3, "default", "done", 2) + line("main", 9, "turn.started", { prompt: "and?" }) + line("main", 9, "subagent.delivered", { level: "all", agents: ["sub-3"] });
}
const FINISHED = ["▸ sub-2 (done, 14 steps) and jack (failed) finished; the main agent goes on with their replies", "▸ sub-3 finished; the main agent reads its reply with your message"];

// Runs in the page: the lines that show of them, and the parts in another color than their line.
function finishedFacts() {
  const all = [...document.querySelectorAll("#log .step")].filter(e => e.textContent.includes(" finished; the main agent ") && e.checkVisibility());
  return { lines: all.map(e => e.textContent), red: all.flatMap(e => [...e.querySelectorAll("span")].filter(s => getComputedStyle(s).color !== getComputedStyle(e).color).map(s => s.textContent)) };
}

// Spec 262: JHarness's own lookups around a git call are one closed line, which opens to them by a click and by Enter.
async function lookupsOpen(page) {
  const facts = () => page.evaluate(() => {
    const d = document.querySelector("#log details.lookups"), each = d ? [...d.querySelectorAll("div.step")] : [];
    return { line: d ? d.querySelector("summary").innerText.trim() : "none", open: !!d && d.open, each: each.length, shown: each.filter(e => e.checkVisibility()).length,
      inside: each.every(e => e.getBoundingClientRect().right <= window.innerWidth), names: each.every(e => /^\u25b8? ?git [a-z-]+/.test(e.textContent)) };
  });
  const fails = [], line = page.locator("#log details.lookups summary").first(), closed = await facts();
  if (!/^git status: \d+ checks, \d+ ms$/.test(closed.line) || closed.open || closed.shown || closed.each < 2) return ["the lookups' line: " + JSON.stringify(closed)];
  await line.click();
  const open = await facts();
  if (!open.open || open.shown !== open.each || !open.inside || !open.names) fails.push("the lookups opened: " + JSON.stringify(open));
  await line.press("Enter");
  const again = await facts();
  if (again.open || again.shown) fails.push("Enter didn't close the lookups: " + JSON.stringify(again));
  return fails;
}

// Runs in the page: for one Events choice, the lines that show and hide, by their level; event lines apart.
function levelFacts() {
  const rank = l => ["none", "steps", "details", "all"].indexOf(l);
  const choice = document.getElementById("events").value;
  const nodes = [...document.querySelectorAll("#log [data-agent]")].filter(n => !n.classList.contains("think"));
  const shown = n => !n.classList.contains("hidden");
  return {
    choice,
    options: [...document.querySelectorAll("#events option")].map(o => o.value).join(","),
    agents: [...document.querySelectorAll("#agent option")].map(o => o.textContent).join(","),
    unlevelled: nodes.filter(n => rank(n.dataset.level) < 0).length,
    wrong: nodes.filter(n => shown(n) !== (rank(n.dataset.level) <= rank(choice))).map(n => n.dataset.level + ": " + n.textContent.slice(0, 60)),
    counts: ["none", "steps", "details", "all"].map(l => nodes.filter(n => n.dataset.level === l && shown(n)).length),
    raw: nodes.filter(n => n.classList.contains("raw") && shown(n)).length,
    checkboxes: !!document.getElementById("details") || !!document.getElementById("raw"),
    stored: localStorage.getItem("jharness.events"),
    csp: window.__cspViolations || [],
  };
}

async function checkEvents(pw, name, url, out, timeout) {
  const fails = [];
  const browser = await pw[name].launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
    await page.addInitScript(CSP_WATCH);
    page.on("console", m => { if (consoleError(m)) fails.push("console error: " + m.text()); });
    page.on("pageerror", e => fails.push("page error: " + e.message));
    await page.goto(url);
    await page.waitForFunction(() => document.getElementById("status")?.textContent === "live", null, { timeout: timeout * 1000 });
    await page.waitForSelector(".reply .md table", { timeout: timeout * 1000 });
    await openSection(page, "pView");
    let f = await page.evaluate(levelFacts);
    if (f.options !== "none,steps,details,all") fails.push("Events offers " + f.options);
    if (f.choice !== "steps") fails.push("Events starts at " + f.choice + ", not steps");
    if (f.checkboxes) fails.push("the details or every-event checkbox is still there");
    if (f.agents !== "main,jack (sub-1),sub-2,sub-3,all") fails.push("the Agent select offers " + f.agents + ", want main, jack (sub-1), sub-2, sub-3, all");
    if (f.unlevelled) fails.push(f.unlevelled + " lines have no level: the feed didn't stamp the old log");
    const counts = {};
    for (const level of ["none", "steps", "details", "all"]) {
      await page.selectOption("#events", level);
      f = await page.evaluate(levelFacts);
      counts[level] = f.counts;
      for (const w of f.wrong.slice(0, 5)) fails.push(level + ": shown wrongly: " + w);
      if ((level === "all") !== (f.raw > 0)) fails.push(level + ": " + f.raw + " event lines shown");
      if (f.stored !== level) fails.push(level + ": stored " + f.stored);
      for (const agent of ["main", ""]) {
        await page.selectOption("#agent", agent);
        const said = await page.evaluate(finishedFacts);
        if (said.lines.join("|") !== FINISHED.join("|") || said.red.join("|") !== "jack (failed)") fails.push(level + ", " + (agent || "all") + ": who finished: " + JSON.stringify(said));
      }
    }
    // Each level shows something more than the one before.
    if (!(counts.steps[1] > 0 && counts.details[2] > 0 && counts.all[3] > 0 && counts.none[0] > 0)) fails.push("counts per level " + JSON.stringify(counts));
    await page.selectOption("#events", "details");
    await page.reload();
    await page.waitForSelector(".reply .md table", { timeout: timeout * 1000 });
    f = await page.evaluate(levelFacts);
    if (f.choice !== "details" || f.wrong.length) fails.push("after a reload: " + f.choice + ", " + f.wrong.length + " shown wrongly");
    for (const v of f.csp) fails.push("CSP violation: " + v);
    // WebKit's screenshot adds a style the page's CSP refuses (a console error): the page is judged first.
    const judged = [...new Set(fails)];
    for (const level of ["none", "details"]) {
      await page.selectOption("#events", level);
      await page.screenshot({ path: path.join(out, "viewer-" + name + "-events-" + level + ".png"), fullPage: true, caret: "initial" });
    }
    return { version: browser.version(), fails: judged };
  } finally {
    await browser.close();
  }
}

// Spec 139: a replayed session whose reply sets a todo list.
function recordTodos(bin, tmp) {
  const home = path.join(tmp, "home-todos");
  const ws = path.join(tmp, "ws-todos");
  fs.mkdirSync(home);
  fs.mkdirSync(ws);
  const replay = path.join(tmp, "replay-todos.jsonl");
  fs.writeFileSync(replay, TODO_REPLIES.map(reply => JSON.stringify({ reply })).join("\n") + "\n");
  const p = spawnSync(bin, ["--home", home, "--cwd", ws, "--replay", replay, "-p", "Plan the steps."],
    { encoding: "utf8", env: { ...process.env, NO_COLOR: "1" }, timeout: 60_000 });
  if (p.status !== 0) throw new Error("the todo replay session failed (exit " + p.status + ")\n" + p.stdout + p.stderr);
  return { home, ws };
}

// Runs in the page: the stream's todo list (spec 139).
function todoFacts() {
  const box = document.querySelector(".step.todos");
  if (!box) return null;
  const rows = [...box.querySelectorAll(".todo-rows > li")];
  const lines = node => {
    const r = document.createRange();
    r.selectNodeContents(node);
    return [...r.getClientRects()].filter(c => c.width > 0);
  };
  const long = rows.find(li => lines(li.querySelector(".todo-text")).length > 1);
  const color = e => getComputedStyle(e).color;
  return {
    header: box.querySelector(".todo-head").textContent,
    marks: rows.map(li => li.querySelector(".todo-mark").textContent),
    classes: rows.map(li => li.className),
    texts: rows.map(li => li.querySelector(".todo-text").textContent),
    // The long item's wrapped lines start where its first line's text starts, right of the mark.
    wrapped: long ? lines(long.querySelector(".todo-text")).map(c => Math.round(c.left)) : [],
    markRight: long ? Math.round(long.querySelector(".todo-mark").getBoundingClientRect().right) : 0,
    textLefts: rows.map(li => Math.round(lines(li.querySelector(".todo-text"))[0].left)),
    colors: rows.map(color),
    headColor: color(box.querySelector(".todo-head")),
    // The terminal's roles: done dims (the dim role), in progress takes the accent, pending the text color.
    dim: color(document.querySelector("#meta")),
    shown: !box.classList.contains("hidden") && box.getBoundingClientRect().height > 0,
    csp: window.__cspViolations || [],
  };
}

function judgeTodos(f) {
  if (!f) return ["no todo list in the stream"];
  const fails = [];
  if (f.header !== "▸ todos (1/4 done)") fails.push("header " + JSON.stringify(f.header));
  if (f.marks.join("") !== "✓▸☐☐") fails.push("marks " + f.marks.join(""));
  if (f.classes.join(",") !== "todo done,todo doing,todo pending,todo pending") fails.push("classes " + f.classes.join(","));
  if (f.texts.join("|") !== TODO_ITEMS_TEXT) fails.push("texts " + JSON.stringify(f.texts));
  if (f.wrapped.length < 2) fails.push("the long item didn't wrap");
  else if (new Set(f.wrapped).size !== 1 || f.wrapped[0] < f.markRight) {
    fails.push("no hanging indent: line lefts " + f.wrapped.join(",") + ", mark ends at " + f.markRight);
  }
  if (new Set(f.textLefts).size !== 1) fails.push("the items' text doesn't line up: " + f.textLefts.join(","));
  if (f.colors[0] !== f.dim) fails.push("the done row isn't dimmed: " + f.colors[0] + " vs " + f.dim);
  if (f.colors[1] === f.dim || f.colors[2] === f.dim || f.colors[1] === f.colors[2]) fails.push("row colors " + f.colors.join(" | "));
  if (!f.shown) fails.push("the todo list is hidden");
  for (const v of f.csp) fails.push("CSP violation: " + v);
  return fails;
}

async function checkTodos(pw, name, url, out, timeout) {
  const fails = [];
  const shots = [];
  const browser = await pw[name].launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
    await page.addInitScript(CSP_WATCH);
    page.on("console", m => {
      if (consoleError(m)) fails.push("console error: " + m.text());
    });
    page.on("pageerror", e => fails.push("page error: " + e.message));
    await page.goto(url);
    await page.waitForSelector(".step.todos .todo-rows li", { timeout: timeout * 1000 });
    await page.waitForTimeout(500);
    for (const theme of ["dracula", "solarized-light"]) {
      await pickSetting(page, "#theme", theme);
      const f = await page.evaluate(todoFacts);
      fails.push(...judgeTodos(f).map(x => theme + ": " + x));
    }
    // Element screenshots add a style WebKit's CSP refuses; the checks end before them, as for the cards.
    const judged = [...new Set(fails)];
    for (const theme of ["dracula", "solarized-light"]) {
      await pickSetting(page, "#theme", theme);
      const shot = path.join(out, "todos-" + name + "-" + theme + "-" + os.platform() + ".png");
      await page.locator(".step.todos").screenshot({ path: shot });
      shots.push(shot);
    }
    return { version: browser.version(), fails: judged, shots };
  } finally {
    await browser.close();
  }
}

// Spec 142: the menu's Font, Size and Line spacing. The values the page should compute for each choice (app.js's
// jharnessTextStyle has them too; ViewerTextStyleTest checks that function).
const TEXT_FONTS = { system: "system-ui", helvetica: "Helvetica", georgia: "Georgia", verdana: "Verdana", mono: "ui-monospace" };
const TEXT_SIZES = { small: 13, medium: 15, large: 17, larger: 19, largest: 21 };
const TEXT_SPACINGS = { compact: [1.3, 1.3], normal: [1.5, 1.45], relaxed: [1.75, 1.6] };

// Spec 174: the text width's maximum for each choice, in px ("none" for Full).
const TEXT_WIDTHS = { narrow: 760, normal: 980, wide: 1280, full: "none" };

// Spec 174: runs in the page: the conversation's and the message box's maximum width, the conversation's width and the room
// beside the menu.
function widthFacts() {
  const main = document.querySelector("main");
  return { chosen: document.getElementById("width").value, max: getComputedStyle(main).maxWidth,
    controlMax: getComputedStyle(document.getElementById("control")).maxWidth, main: Math.round(main.getBoundingClientRect().width),
    room: Math.round(document.querySelector(".content").getBoundingClientRect().width) };
}

// Runs in the page: the reply's prose and code block, as computed.
function textFacts() {
  const s = e => { const c = getComputedStyle(e); return { family: c.fontFamily, size: parseFloat(c.fontSize), lh: parseFloat(c.lineHeight) }; };
  return {
    prose: s(document.querySelector(".reply .md p")), code: s(document.querySelector(".reply .md pre")),
    chosen: ["font", "size", "spacing"].map(id => document.getElementById(id).value).join(","),
    stored: ["font", "size", "spacing"].map(k => localStorage.getItem("jharness." + k)).join(","),
    csp: window.__cspViolations || [],
  };
}

// Runs in the page: nothing wider than the window; the header, the menu, the message box, the plugins pane and the jump
// button (shown for the measure) each fit their own box.
function fitFacts() {
  const over = [];
  const doc = document.documentElement;
  if (doc.scrollWidth > doc.clientWidth + 1) over.push("page " + doc.scrollWidth + " > " + doc.clientWidth);
  for (const sel of ["header", "#menu", "#control", "#plugins", "main"]) {
    const e = document.querySelector(sel);
    if (e && e.getClientRects().length && e.scrollWidth > e.clientWidth + 1) over.push(sel + " " + e.scrollWidth + " > " + e.clientWidth);
  }
  const jump = document.getElementById("jump");
  const hidden = jump.classList.contains("hidden");
  jump.classList.remove("hidden");
  const r = document.getElementById("jumpBtn").getBoundingClientRect();
  if (r.left < 0 || r.right > doc.clientWidth + 1) over.push("jump button " + Math.round(r.left) + ".." + Math.round(r.right));
  if (hidden) jump.classList.add("hidden");
  return over;
}

function judgeText(f, font, size, spacing, what) {
  const fails = [];
  const near = (a, b) => Math.abs(a - b) < 0.05;
  if (!f.prose.family.includes(TEXT_FONTS[font])) fails.push("prose font " + f.prose.family);
  if (!/^ui-monospace\b/.test(f.code.family)) fails.push("code font " + f.code.family);
  const px = TEXT_SIZES[size];
  if (!near(f.prose.size, px)) fails.push("prose size " + f.prose.size + ", want " + px);
  if (!near(f.code.size, px * 12.5 / 15)) fails.push("code size " + f.code.size + ", want " + px * 12.5 / 15);
  const [lh, code] = TEXT_SPACINGS[spacing];
  if (!near(f.prose.lh, px * lh)) fails.push("prose line height " + f.prose.lh + ", want " + px * lh);
  if (!near(f.code.lh, px * 12.5 / 15 * code)) fails.push("code line height " + f.code.lh + ", want " + px * 12.5 / 15 * code);
  if (f.chosen !== [font, size, spacing].join(",")) fails.push("the menu shows " + f.chosen);
  for (const v of f.csp) fails.push("CSP violation: " + v);
  return fails.map(x => what + ": " + x);
}

async function checkText(pw, name, url, out, timeout) {
  const fails = [];
  const shots = [];
  const browser = await pw[name].launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
    await page.addInitScript(CSP_WATCH);
    page.on("console", m => { if (consoleError(m)) fails.push("console error: " + m.text()); });
    page.on("pageerror", e => fails.push("page error: " + e.message));
    await page.goto(url);
    await page.waitForSelector(".reply .md pre", { timeout: timeout * 1000 });
    fails.push(...judgeText(await page.evaluate(textFacts), "system", "medium", "normal", "defaults"));
    for (const font of Object.keys(TEXT_FONTS)) {
      await pickSetting(page, "#font", font);
      fails.push(...judgeText(await page.evaluate(textFacts), font, "medium", "normal", font));
    }
    await pickSetting(page, "#font", "system");
    for (const size of Object.keys(TEXT_SIZES)) {
      await pickSetting(page, "#size", size);
      fails.push(...judgeText(await page.evaluate(textFacts), "system", size, "normal", size));
    }
    for (const spacing of Object.keys(TEXT_SPACINGS)) {
      await pickSetting(page, "#spacing", spacing);
      fails.push(...judgeText(await page.evaluate(textFacts), "system", "largest", spacing, spacing));
    }
    // Spec 174: the text width: each choice sets the conversation's and the message box's maximum (in px, whatever the size),
    // measured in a 1800 px window; Wide is kept by the reload below (one reload: the server takes 8 viewers per session).
    await page.setViewportSize({ width: 1800, height: 800 });
    for (const [width, max] of Object.entries(TEXT_WIDTHS)) {
      await pickSetting(page, "#width", width);
      const w = await page.evaluate(widthFacts);
      const want = max === "none" ? w.room : max;
      if (w.max !== (max === "none" ? "none" : max + "px") || w.controlMax !== w.max || Math.abs(w.main - want) > 1) {
        fails.push("width " + width + ": " + JSON.stringify(w) + ", want " + want + " px");
      }
    }
    await pickSetting(page, "#width", "wide");
    await page.setViewportSize({ width: 1100, height: 800 });
    // A reload keeps the choice; a stored value that isn't an option gets the default.
    await pickSetting(page, "#font", "georgia");
    await pickSetting(page, "#spacing", "relaxed");
    const stored = (await page.evaluate(textFacts)).stored;
    if (stored !== "georgia,largest,relaxed") fails.push("stored " + stored);
    await page.evaluate(() => localStorage.setItem("jharness.spacing", "huge"));
    await page.reload();
    await page.waitForSelector(".reply .md pre", { timeout: timeout * 1000 });
    fails.push(...judgeText(await page.evaluate(textFacts), "georgia", "largest", "normal", "after a reload"));
    if ((await page.evaluate(widthFacts)).chosen !== "wide") fails.push("a reload forgot Wide");
    // Largest and Full: nothing overflows, wide or at 390 px (where every width uses the whole window).
    await pickSetting(page, "#width", "full");
    await page.setViewportSize({ width: 1100, height: 800 });
    await page.waitForTimeout(200);
    fails.push(...(await page.evaluate(fitFacts)).map(x => "Largest, Full: " + x));
    // The largest size in a phone-width window, with the menu open over the page.
    await page.setViewportSize({ width: 390, height: 800 });
    await page.waitForTimeout(200);
    fails.push(...(await page.evaluate(fitFacts)).map(x => "390 px wide: " + x));
    await page.click("#menuBtn");
    await page.waitForTimeout(200);
    fails.push(...(await page.evaluate(fitFacts)).map(x => "390 px wide, menu open: " + x));
    await page.click("#menuBtn");
    await page.setViewportSize({ width: 1100, height: 800 });
    // Screenshots add a style WebKit's CSP refuses; the checks end before them, as for the cards.
    const judged = [...fails];
    await page.setViewportSize({ width: 1600, height: 800 });
    for (const theme of ["dracula", "solarized-light"]) {
      await pickSetting(page, "#theme", theme);
      const shot = path.join(out, "text-" + name + "-largest-full-" + theme + "-" + os.platform() + ".png");
      await page.screenshot({ path: shot, caret: "initial" });
      shots.push(shot);
    }
    await page.setViewportSize({ width: 1100, height: 800 });
    await pickSetting(page, "#width", "normal");
    await pickSetting(page, "#font", "system");
    for (const size of ["small", "largest"]) {
      await pickSetting(page, "#size", size);
      for (const theme of ["dracula", "solarized-light"]) {
        await pickSetting(page, "#theme", theme);
        const shot = path.join(out, "text-" + name + "-" + size + "-" + theme + "-" + os.platform() + ".png");
        await page.screenshot({ path: shot, caret: "initial" });
        shots.push(shot);
      }
    }
    return { version: browser.version(), fails: judged, shots };
  } finally {
    await browser.close();
  }
}

// Spec 146: runs in the page: the Settings panel's state, its focus and its selects, and what the browser stores.
function settingsFacts() {
  const d = document.getElementById("settings");
  const a = document.activeElement;
  const prose = document.querySelector(".reply .md p");
  return {
    open: d.open, modal: d.matches(":modal"), active: a ? a.id || a.tagName : "", inside: d.contains(a),
    chosen: ["theme", "font", "size", "spacing", "width"].map(id => document.getElementById(id).value).join(","),
    stored: ["theme", "font", "size", "spacing", "width", "menuWidth", "events"].map(k => String(localStorage.getItem("jharness." + k))).join(","),
    theme: document.body.dataset.theme || "", size: prose ? parseFloat(getComputedStyle(prose).fontSize) : 0,
    family: prose ? getComputedStyle(prose).fontFamily : "",
    menu: Math.round(document.getElementById("menu").getBoundingClientRect().width),
    csp: window.__cspViolations || [],
  };
}

// Runs in the page: the open panel fits the window, and its box scrolls when it is taller.
function settingsFit() {
  const r = document.getElementById("settings").getBoundingClientRect();
  const box = document.querySelector(".settings-box");
  return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, w: window.innerWidth, h: window.innerHeight,
    scrolls: box.scrollHeight > box.clientHeight + 1 && getComputedStyle(box).overflowY === "auto",
    over: box.scrollWidth > box.clientWidth + 1 };
}

async function checkSettings(pw, name, url, out, timeout) {
  const fails = [];
  const shots = [];
  const browser = await pw[name].launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
    await page.addInitScript(CSP_WATCH);
    page.on("console", m => { if (consoleError(m)) fails.push("console error: " + m.text()); });
    page.on("pageerror", e => fails.push("page error: " + e.message));
    await page.goto(url);
    await page.waitForFunction(() => document.getElementById("status")?.textContent === "live", null, { timeout: timeout * 1000 });
    await page.waitForSelector(".reply .md pre", { timeout: timeout * 1000 });
    const facts = () => page.evaluate(settingsFacts);
    // The menu keeps its working controls; the panel's settings aren't in it.
    const inMenu = await page.evaluate(() => ["agent", "events", "theme", "font"].map(id => !!document.querySelector("#menu #" + id)).join());
    if (inMenu !== "true,true,false,false") fails.push("menu holds agent, events, theme, font: " + inMenu);
    if (await page.getByRole("button", { name: "Settings", exact: true }).count() !== 1) fails.push("no single button named Settings");
    // A working setting (Events) and a width the reset must and mustn't touch.
    await openSection(page, "pView");
    await page.selectOption("#events", "details");
    await page.locator("#menu + .resizer").focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    // The gear opens a modal dialog named Settings, with focus inside.
    await page.click("#settingsBtn");
    let f = await facts();
    if (!f.open || !f.modal) fails.push("the gear didn't open a modal dialog (open " + f.open + ", modal " + f.modal + ")");
    if (!f.inside || f.active !== "theme") fails.push("focus didn't move into the panel's first setting: " + f.active);
    if (!await page.getByRole("dialog", { name: "Settings" }).isVisible()) fails.push("no visible dialog named Settings");
    // Tab and Shift+Tab stay inside, round both ends.
    const seen = [];
    for (let i = 0; i < 9; i++) {
      await page.keyboard.press("Tab");
      f = await facts();
      seen.push(f.active);
      if (!f.inside) { fails.push("Tab left the panel after " + seen.join(",")); break; }
    }
    const order = "font,size,spacing,width,resetPrefs,resetWidths,settingsClose,theme,font";
    if (seen.join() !== order) fails.push("Tab order " + seen.join() + ", want " + order);
    await page.focus("#settingsClose");
    await page.keyboard.press("Shift+Tab");
    if ((await facts()).active !== "resetWidths") fails.push("Shift+Tab from Close didn't go round to Reset widths");
    // Esc closes it and focus goes back to the gear.
    await page.keyboard.press("Escape");
    f = await facts();
    if (f.open || f.active !== "settingsBtn") fails.push("Esc: open " + f.open + ", focus on " + f.active);
    // A click inside keeps it open; a click on the backdrop closes it.
    await page.click("#settingsBtn");
    await page.click("#settingsTitle");
    if (!(await facts()).open) fails.push("a click inside the panel closed it");
    await page.mouse.click(8, 790);
    f = await facts();
    if (f.open || f.active !== "settingsBtn") fails.push("backdrop click: open " + f.open + ", focus on " + f.active);
    // Close closes it.
    await page.click("#settingsBtn");
    await page.click("#settingsClose");
    if ((await facts()).open) fails.push("Close didn't close the panel");
    // Pick, then reset: back to the defaults, only the panel's keys; the width only with its own button.
    await page.click("#settingsBtn");
    for (const [sel, v] of [["#theme", "dracula"], ["#font", "georgia"], ["#size", "large"], ["#spacing", "relaxed"], ["#width", "wide"]]) await page.selectOption(sel, v);
    f = await facts();
    if (f.theme !== "dracula" || f.size !== 17 || f.stored !== "dracula,georgia,large,relaxed,wide,312,details") fails.push("picked: " + JSON.stringify(f));
    await page.click("#resetPrefs");
    f = await facts();
    if (f.chosen !== ",system,medium,normal,normal" || f.stored !== "null,null,null,null,null,312,details" || f.theme !== "custom" || f.size !== 15
        || !f.family.includes("system-ui") || f.menu !== 312 || !f.open) {
      fails.push("Reset to defaults: " + JSON.stringify(f));
    }
    if (!/back to their defaults/.test(await page.textContent("#resetMsg"))) fails.push("no reset message");
    await page.click("#resetWidths");
    f = await facts();
    if (f.menu !== 280 || f.stored !== "null,null,null,null,null,null,details") fails.push("Reset widths: " + JSON.stringify(f));
    await page.keyboard.press("Escape");
    await page.reload();
    await page.waitForSelector(".reply .md pre", { timeout: timeout * 1000 });
    f = await facts();
    if (f.chosen !== ",system,medium,normal,normal" || f.theme !== "custom" || f.size !== 15 || f.menu !== 280 || f.stored !== "null,null,null,null,null,null,details") {
      fails.push("after a reload: " + JSON.stringify(f));
    }
    // A phone-width window at the largest size: the panel fits the screen and scrolls.
    await page.setViewportSize({ width: 390, height: 600 });
    await page.click("#settingsBtn");
    await page.selectOption("#size", "largest");
    await page.waitForTimeout(200);
    const fit = await page.evaluate(settingsFit);
    if (fit.left < 0 || fit.right > fit.w + 1 || fit.top < 0 || fit.bottom > fit.h + 1 || fit.over) fails.push("390 px wide: the panel doesn't fit " + JSON.stringify(fit));
    if (!fit.scrolls) fails.push("390 px wide at Largest: the panel's box doesn't scroll");
    fails.push(...(await page.evaluate(fitFacts)).map(x => "390 px wide, panel open: " + x));
    for (const v of (await facts()).csp) fails.push("CSP violation: " + v);
    // Screenshots add a style WebKit's CSP refuses; the checks end before them, as for the cards.
    const judged = [...new Set(fails)];
    let shot = path.join(out, "settings-" + name + "-phone-" + os.platform() + ".png");
    await page.screenshot({ path: shot, caret: "initial" });
    shots.push(shot);
    await page.selectOption("#size", "medium");
    await page.setViewportSize({ width: 1100, height: 800 });
    for (const theme of ["dracula", "solarized-light"]) {
      await page.selectOption("#theme", theme);
      shot = path.join(out, "settings-" + name + "-" + theme + "-" + os.platform() + ".png");
      await page.screenshot({ path: shot, caret: "initial" });
      shots.push(shot);
    }
    return { version: browser.version(), fails: judged, shots };
  } finally {
    await browser.close();
  }
}

// Spec 131: a live session in tmux, on a server of its own, answered by the replay lines given; `prompt` (if any) is sent and
// `until` waited for before `/view`. Resolves with `/view`'s watch and control links.
function startLive(bin, tmp, timeout, tag, lines, prompt, until, opts = {}) {
  const home = path.join(tmp, "home-" + tag);
  const ws = path.join(tmp, "ws-" + tag, opts.folder || "");
  fs.mkdirSync(home);
  fs.mkdirSync(ws, { recursive: true });
  if (opts.setup) opts.setup(home);
  fs.writeFileSync(path.join(ws, "note.txt"), "note\n");
  spawnSync("git", ["init", "-q", "-b", "live-check", ws]);
  const replay = path.join(tmp, tag + ".jsonl");
  fs.writeFileSync(replay, lines.map(l => JSON.stringify(l)).join("\n") + "\n");
  const sock = "jharness-viewer-check-" + tag + "-" + process.pid;
  const name = "vc" + tag + process.pid;
  const tmux = (...a) => spawnSync("tmux", ["-u", "-L", sock, "-f", "/dev/null", ...a], { encoding: "utf8" });
  const screen = () => tmux("capture-pane", "-p", "-J", "-t", "=" + name + ":").stdout || "";
  const waitFor = async (text) => {
    const end = Date.now() + timeout * 1000;
    while (Date.now() < end) {
      if (screen().includes(text)) return true;
      await new Promise(r => setTimeout(r, 200));
    }
    return false;
  };
  const stop = () => tmux("kill-server");
  const urls = (async () => {
    const r = tmux("new-session", "-d", "-s", name, "-x", "220", "-y", "50", "env", "TERM=xterm-256color", "NO_COLOR=1", ...(opts.env || []), bin,
      "--home", home, "--cwd", ws, "--replay", replay);
    if (r.status !== 0) throw new Error("tmux couldn't start the session: " + (r.stderr || r.error));
    if (!await waitFor("[y] trust")) throw new Error("no trust question:\n" + screen().trim().slice(-400));
    tmux("send-keys", "-t", "=" + name + ":", "n", "Enter");
    if (!await waitFor("/help for commands")) throw new Error("no banner");
    if (prompt) {
      tmux("send-keys", "-t", "=" + name + ":", prompt, "Enter");
      if (!await waitFor(until)) throw new Error("the main agent didn't finish its turn:\n" + screen().trim().slice(-600));
      if (opts.started) opts.started(ws);
    }
    tmux("send-keys", "-t", "=" + name + ":", "/view", "Enter");
    if (!await waitFor("Control: http")) throw new Error("/view printed no control link:\n" + screen().trim().slice(-400));
    const text = screen();
    return { watch: /Watch: +(http\S+)/.exec(text)[1], control: /Control: (http\S+)/.exec(text)[1] };
  })();
  return { urls, stop, ws, screen };
}

// Spec 128: a live session with the example plugin; the agent changes a.txt (auto mode, so nothing asks). Spec 179: with
// empty, no plugin at the start and no turn; tag keeps each browser's session apart.
const EXAMPLE_PLUGIN = path.join(ROOT, "examples", ".jharness", "plugins", "changes");
function startLivePlugins(bin, tmp, timeout, empty = false, tag = "") {
  const home = path.join(tmp, "home-plugins" + tag);
  const ws = path.join(tmp, "ws-plugins" + tag);
  fs.mkdirSync(path.join(home, ".jharness", "plugins"), { recursive: true });
  if (!empty) fs.cpSync(EXAMPLE_PLUGIN, path.join(home, ".jharness", "plugins", "changes"), { recursive: true });
  fs.mkdirSync(ws);
  fs.writeFileSync(path.join(ws, "a.txt"), "old\n");
  const replay = path.join(tmp, "plugins" + tag + ".jsonl");
  fs.writeFileSync(replay, ["```js\napi.writeFile('a.txt', 'new');\n'ok'\n```", "Changed a.txt."].map(r => JSON.stringify({ reply: r })).join("\n") + "\n");
  const sock = "jharness-viewer-plugins" + tag + "-" + process.pid;
  const name = "vp" + tag + process.pid;
  const tmux = (...a) => spawnSync("tmux", ["-u", "-L", sock, "-f", "/dev/null", ...a], { encoding: "utf8" });
  const screen = () => tmux("capture-pane", "-p", "-J", "-S", "-", "-t", "=" + name + ":").stdout || "";
  const waitFor = async (text) => {
    const end = Date.now() + timeout * 1000;
    while (Date.now() < end) {
      if (screen().includes(text)) return true;
      await new Promise(r => setTimeout(r, 200));
    }
    return false;
  };
  const stop = () => tmux("kill-server");
  const url = (async () => {
    const r = tmux("new-session", "-d", "-s", name, "-x", "220", "-y", "50", "env", "TERM=xterm-256color", "NO_COLOR=1", bin,
      "--home", home, "--cwd", ws, "--replay", replay, "--mode", "auto");
    if (r.status !== 0) throw new Error("tmux couldn't start the session: " + (r.stderr || r.error));
    if (!await waitFor("[y] trust")) throw new Error("no trust question:\n" + screen().trim().slice(-400));
    tmux("send-keys", "-t", "=" + name + ":", "n", "Enter");
    if (!await waitFor("/help for commands")) throw new Error("no banner");
    if (!empty) {
      tmux("send-keys", "-t", "=" + name + ":", "change a.txt", "Enter");
      if (!await waitFor("Changed a.txt.")) throw new Error("the agent didn't answer:\n" + screen().trim().slice(-600));
    }
    tmux("send-keys", "-t", "=" + name + ":", "/view", "Enter");
    if (!await waitFor("Control: http")) throw new Error("/view printed no control link:\n" + screen().trim().slice(-400));
    return /Control: (http\S+)/.exec(screen())[1];
  })();
  return { url, stop, screen, home };
}

// Spec 179: with no plugin loaded, the control link's pane says so and offers Reload plugins; a plugin copied in after the
// start loads with a click and its section appears; the terminal notes it.
async function checkPluginsEmpty(pw, name, url, home, out, timeout, screen) {
  const fails = [];
  const browser = await pw[name].launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    await page.addInitScript(CSP_WATCH);
    // WebKit logs the style that Playwright's element screenshots add as a CSP error; those, while shooting, are left out.
    let shooting = false;
    page.on("console", m => {
      if (consoleError(m) && !(shooting && /Content Security Policy/.test(m.text()))) fails.push("console error: " + m.text());
    });
    page.on("pageerror", e => fails.push("page error: " + e.message));
    page.on("response", r => { if (r.status() >= 400 && !isReopen(r)) fails.push(r.status() + " for " + new URL(r.url()).pathname); });
    await page.goto(url);
    await page.waitForFunction(() => document.getElementById("status")?.textContent === "live", null, { timeout: timeout * 1000 });
    try {
      await page.waitForFunction(() => document.querySelector("#plugins button.reload"), null, { timeout: timeout * 1000 });
    } catch {
      throw new Error("no Reload plugins with no plugin loaded; the pane has " + JSON.stringify(await page.evaluate(() => document.getElementById("plugins").textContent)));
    }
    const facts = await page.evaluate(() => ({
      pane: !document.getElementById("plugins").classList.contains("hidden"),
      button: !document.getElementById("pluginsBtn").classList.contains("hidden"),
      none: (document.querySelector("#plugins .none") || {}).textContent || "",
      sections: document.querySelectorAll("#plugins details.plugin").length,
      reload: document.querySelector("#plugins button.reload").getBoundingClientRect().height > 0,
    }));
    if (!facts.pane) fails.push("the plugins pane is hidden with no plugin loaded");
    if (!facts.button) fails.push("the header's Plugins button is hidden with no plugin loaded");
    if (facts.none !== "No plugins loaded. Add one to .jharness/plugins/ or ~/.jharness/plugins/, then reload.") fails.push("the line is " + JSON.stringify(facts.none));
    if (facts.sections) fails.push(facts.sections + " plugin sections before any plugin loaded");
    if (!facts.reload) fails.push("Reload plugins isn't visible");
    fails.push(...(await page.evaluate(fitFacts)).map(x => "no plugins: " + x));
    // Playwright's element screenshots add a style WebKit's CSP refuses: the violations they cause are left out.
    const cspBefore = await page.evaluate(() => (window.__cspViolations || []).length);
    const shots = [];
    shooting = true;
    for (const theme of ["dracula", "solarized-light"]) {
      await pickSetting(page, "#theme", theme);
      const shot = path.join(out, "plugins-empty-" + name + "-" + theme + "-" + os.platform() + ".png");
      await page.locator("#plugins").screenshot({ path: shot });
      shots.push(shot);
    }
    await pickSetting(page, "#theme", "");
    await page.waitForTimeout(200);
    shooting = false;
    const cspAfterShots = await page.evaluate(() => (window.__cspViolations || []).length);
    // A plugin copied in while JHarness runs; the click loads it.
    fs.cpSync(EXAMPLE_PLUGIN, path.join(home, ".jharness", "plugins", "changes"), { recursive: true });
    await page.click("#plugins button.reload");
    try {
      await page.waitForFunction(() => {
        const s = document.querySelector("#plugins details.plugin > summary");
        return s && s.firstChild.textContent === "changes";
      }, null, { timeout: timeout * 1000 });
    } catch {
      fails.push("after Reload plugins no section for changes; the pane has " + JSON.stringify(await page.evaluate(() => document.getElementById("plugins").textContent)));
    }
    if (await page.evaluate(() => document.querySelector("#plugins .none"))) fails.push("the no-plugins line stayed after the plugin loaded");
    if (!await page.evaluate(() => document.querySelector("#plugins button.reload"))) fails.push("Reload plugins went away after the plugin loaded");
    const end = Date.now() + timeout * 1000;
    while (!/from the browser: +new plugin changes \(user\), loaded/.test(screen()) && Date.now() < end) await page.waitForTimeout(200);
    if (!/from the browser: +new plugin changes \(user\), loaded/.test(screen())) fails.push("the terminal didn't note the load: " + screen().trim().slice(-300));
    const csp = await page.evaluate(() => window.__cspViolations || []);
    for (const v of csp.slice(0, cspBefore).concat(csp.slice(cspAfterShots))) fails.push("CSP violation: " + v);
    return { version: browser.version(), fails, shots };
  } finally {
    await browser.close();
  }
}

async function checkPlugins(pw, name, url, out, timeout, screen, last) {
  const fails = [];
  const browser = await pw[name].launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    await page.addInitScript(CSP_WATCH);
    page.on("console", m => { if (consoleError(m)) fails.push("console error: " + m.text()); });
    page.on("pageerror", e => fails.push("page error: " + e.message));
    page.on("response", r => { if (r.status() >= 400 && !isReopen(r)) fails.push(r.status() + " for " + new URL(r.url()).pathname); });
    await page.goto(url);
    await page.waitForFunction(() => document.getElementById("status")?.textContent === "live", null, { timeout: timeout * 1000 });
    try {
      await page.waitForFunction(() => /1 file changed/.test((document.querySelector("#plugins details.plugin .line") || {}).textContent || ""),
        null, { timeout: timeout * 1000 });
    } catch {
      throw new Error("no \"1 file changed\" line; the pane has " + JSON.stringify(await page.evaluate(() => document.getElementById("plugins").textContent)));
    }
    const facts = await page.evaluate(() => {
      const sec = document.querySelector("#plugins details.plugin");
      return {
        closed: !sec.open, // spec 174: closed until opened, its pill on the title
        visible: !document.getElementById("plugins").classList.contains("hidden"),
        name: sec.querySelector("summary").firstChild.textContent,
        pill: (sec.querySelector(".pill") || {}).textContent || "",
        line: sec.querySelector(".line").textContent,
        rows: [...sec.querySelectorAll(".prow")].map(r => r.textContent + "|" + r.className),
        calls: [...sec.querySelectorAll(".pcall")].map(r => r.textContent),
        buttons: [...sec.querySelectorAll("button")].map(b => b.textContent),
        conversationSteps: [...document.querySelectorAll("#log .step")].filter(s => /plugin-/.test(s.textContent)).length,
      };
    });
    if (!facts.visible) fails.push("the plugins pane is hidden");
    if (!facts.closed) fails.push("the plugin's section was open at first");
    await page.click("#plugins details.plugin > summary");
    if (facts.name !== "changes") fails.push("the section's name is " + JSON.stringify(facts.name));
    if (facts.pill !== "on") fails.push("the pill is " + JSON.stringify(facts.pill));
    if (!/ · 1 file changed$/.test(facts.line)) fails.push("the line is " + JSON.stringify(facts.line));
    if (facts.rows.join() !== "a.txt|prow tone-accent") fails.push("the rows are " + facts.rows.join(", "));
    if (!facts.calls.some(c => /^git/.test(c))) fails.push("no git call in the section: " + facts.calls.join(", "));
    if (facts.buttons.join() !== "Review changes,Refresh,Turn off") fails.push("the buttons are " + facts.buttons.join(","));
    if (facts.conversationSteps) fails.push("plugin steps in the conversation: " + facts.conversationSteps);
    // A send action fills the message box and sends nothing.
    const prompts = await page.evaluate(() => document.querySelectorAll("#log .prompt").length);
    await page.click("#plugins details.plugin button:text('Review changes')");
    await page.waitForFunction(() => document.getElementById("message").value.startsWith("Review the changed files"), null, { timeout: timeout * 1000 });
    await page.waitForTimeout(1500);
    if (await page.evaluate(() => document.querySelectorAll("#log .prompt").length) !== prompts) fails.push("the send action sent a message");
    if (!screen().includes("from the browser: /plugins changes review")) fails.push("the terminal didn't note the pick");
    await page.evaluate(() => { document.getElementById("message").value = ""; });
    // The header button closes and opens the pane, remembered.
    await page.click("#pluginsBtn");
    if (!await page.evaluate(() => document.getElementById("plugins").classList.contains("hidden"))) fails.push("the button didn't close the pane");
    await page.click("#pluginsBtn");
    if (await page.evaluate(() => document.getElementById("plugins").classList.contains("hidden"))) fails.push("the button didn't open the pane");
    // The left edge: a drag to the left widens it; keys move it; a reload keeps the width.
    const width = () => page.evaluate(() => Math.round(document.getElementById("plugins").getBoundingClientRect().width));
    const edge = page.locator("#plugins").locator("xpath=preceding-sibling::div[contains(@class,'resizer')][1]");
    const b = await edge.boundingBox();
    if (!b) throw new Error("the plugins pane has no edge");
    await page.mouse.move(b.x + b.width / 2, b.y + 200);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2 - 60, b.y + 200, { steps: 4 });
    await page.mouse.move(b.x + b.width / 2 - 120, b.y + 200, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(100);
    if (Math.abs(await width() - 400) > 2) fails.push("after dragging the edge 120 px left the pane is " + await width() + " px, want 400");
    await edge.focus();
    await page.keyboard.press("ArrowLeft");
    await page.waitForTimeout(100);
    if (Math.abs(await width() - 416) > 2) fails.push("ArrowLeft made it " + await width() + " px, want 416");
    await page.reload();
    await page.waitForFunction(() => document.querySelector("#plugins details.plugin"), null, { timeout: timeout * 1000 });
    if (Math.abs(await width() - 416) > 2) fails.push("after a reload the pane is " + await width() + " px, want 416");
    if (!await page.evaluate(() => document.querySelector("#plugins details.plugin").open)) fails.push("a reload closed the plugin's section");
    // Spec 175: the pane's Reload reads the plugin folders again; nothing changed, so the plugin keeps running.
    const reloads = (screen().match(/from the browser: \/plugins reload: nothing changed/g) || []).length;
    await page.click("#plugins button.reload");
    const end = Date.now() + timeout * 1000;
    while ((screen().match(/from the browser: \/plugins reload: nothing changed/g) || []).length === reloads && Date.now() < end) await page.waitForTimeout(200);
    if ((screen().match(/from the browser: \/plugins reload: nothing changed/g) || []).length === reloads) fails.push("Reload plugins didn't reach the terminal");
    if (!await page.evaluate(() => document.querySelector("#plugins details.plugin"))) fails.push("after Reload plugins the section is gone");
    // Turn off, in the last browser only: the browsers share the session, and turning it back on starts it afresh.
    if (last) {
      await page.click("#plugins details.plugin button:text('Turn off')");
      await page.waitForFunction(() => (document.querySelector("#plugins .pill") || {}).textContent === "off", null, { timeout: timeout * 1000 });
    }
    // Spec 142: the control link at the largest size: the header, message box and plugins pane fit, wide and phone-width.
    await pickSetting(page, "#size", "largest");
    await page.waitForTimeout(200);
    fails.push(...(await page.evaluate(fitFacts)).map(x => "largest size: " + x));
    await page.setViewportSize({ width: 390, height: 800 });
    await page.waitForTimeout(200);
    fails.push(...(await page.evaluate(fitFacts)).map(x => "largest size, 390 px wide: " + x));
    await page.setViewportSize({ width: 1200, height: 900 });
    await pickSetting(page, "#size", "medium");
    const csp = await page.evaluate(() => window.__cspViolations || []);
    for (const v of csp) fails.push("CSP violation: " + v);
    // Playwright's element screenshots add a style WebKit's CSP refuses; the checks end before them, as for the cards.
    const judged = [...fails];
    const shots = [];
    for (const theme of ["dracula", "solarized-light"]) {
      await pickSetting(page, "#theme", theme);
      const shot = path.join(out, "plugins-" + name + "-" + theme + "-" + os.platform() + ".png");
      await page.locator("#plugins").screenshot({ path: shot });
      shots.push(shot);
    }
    await pickSetting(page, "#theme", "");
    return { version: browser.version(), fails: judged, shots };
  } finally {
    await browser.close();
  }
}

// Runs in the page: the agent cards (spec 131).
function cardFacts() {
  return [...document.querySelectorAll("#agents .agent-card")].map(c => {
    const task = c.querySelector(".card-task");
    const more = c.querySelector(".card-more");
    const pill = c.querySelector(".pill");
    return {
      name: (c.querySelector(".card-name") || {}).textContent || "",
      pill: pill ? pill.textContent : "",
      pillColor: pill ? getComputedStyle(pill).color : "",
      meta: (c.querySelector(".card-meta") || {}).textContent || "",
      modelTitle: (c.querySelector(".card-model") || {}).title || "",
      clamp: task ? getComputedStyle(task).webkitLineClamp || getComputedStyle(task).getPropertyValue("-webkit-line-clamp") : "",
      overflows: task ? task.scrollHeight > task.clientHeight + 1 : false,
      lines: task ? Math.round(task.clientHeight / parseFloat(getComputedStyle(task).lineHeight || "18")) : 0,
      more: more && !more.classList.contains("hidden") ? more.textContent : "",
      now: (c.querySelector(".card-now") || {}).textContent || "",
      reply: (c.querySelector(".card-reply") || {}).textContent || "",
      buttons: [...c.querySelectorAll(".card-buttons button")].map(b => b.textContent),
    };
  });
}

function judgeCards(cards) {
  const fails = [];
  if (cards.length !== 2) return ["want 2 agent cards, got " + cards.length];
  const [live, done] = cards;
  if (live.name !== "sub-2" || done.name !== "sub-1") fails.push("order: " + live.name + ", " + done.name + "; want the waiting sub-2 first");
  if (!/^\?\s*waiting$/.test(live.pill)) fails.push("sub-2's pill is " + JSON.stringify(live.pill) + ", not ? waiting");
  if (!/^✓\s*done$/.test(done.pill)) fails.push("sub-1's pill is " + JSON.stringify(done.pill) + ", not ✓ done");
  if (live.pillColor === done.pillColor) fails.push("waiting and done pills have the same color");
  // A reply without code is the agent's answer, not a step: the replayed sub-1 ends after 0 steps, at once.
  // Spec 140: the model first; the replay session has no profile, so its provider's model id, as the header names it.
  // Spec 148: an earlier browser may have closed sub-1 already; then it says closed and has no Close.
  const closed = / · closed · /.test(done.meta);
  if (!/^replay · 0 steps · (closed · )?\d+(s|m)$/.test(done.meta)) fails.push("sub-1's second row is " + JSON.stringify(done.meta) + ", not \"replay · 0 steps · Ns\"");
  if (!/^replay · \d+ steps? · \d+(s|m)$/.test(live.meta)) fails.push("sub-2's second row is " + JSON.stringify(live.meta));
  for (const c of cards) if (c.modelTitle !== "model: replay") fails.push(c.name + "'s model tooltip is " + JSON.stringify(c.modelTitle));
  if (String(done.clamp) !== "2" || !done.overflows || done.more !== "more") {
    fails.push("sub-1's long task isn't clamped to 2 lines with more (clamp " + done.clamp + ", overflows " + done.overflows + ", more "
      + JSON.stringify(done.more) + ")");
  }
  if (done.reply !== "Found three notes in note.txt") fails.push("sub-1's reply preview is " + JSON.stringify(done.reply));
  if (done.now) fails.push("a finished agent shows a current step: " + done.now);
  if (!/^Asks: write c\.txt/.test(live.now)) fails.push("sub-2's current step is " + JSON.stringify(live.now) + ", not its question");
  if (live.reply) fails.push("a waiting agent shows a reply: " + live.reply);
  if (live.buttons.join() !== "Show,Stop") fails.push("sub-2's buttons are " + live.buttons.join() + ", not Show,Stop");
  const want = closed ? "Show" : "Show,Close";
  if (done.buttons.join() !== want) fails.push("sub-1's buttons are " + done.buttons.join() + ", not " + want);
  return fails;
}

async function checkCards(pw, name, url, out, timeout, ws) {
  const fails = [];
  const browser = await pw[name].launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
    await page.addInitScript(CSP_WATCH);
    page.on("console", m => { if (consoleError(m)) fails.push("console error: " + m.text()); });
    page.on("pageerror", e => fails.push("page error: " + e.message));
    page.on("response", r => { if (r.status() >= 400 && !isReopen(r)) fails.push(r.status() + " for " + new URL(r.url()).pathname); });
    await page.goto(url);
    await page.waitForFunction(() => document.getElementById("status")?.textContent === "live", null, { timeout: timeout * 1000 });
    await page.click("#pAgents > summary");
    await page.waitForFunction(() => document.querySelectorAll("#agents .agent-card").length === 2, null, { timeout: timeout * 1000 });
    await page.waitForTimeout(300);
    fails.push(...judgeCards(await page.evaluate(cardFacts)));
    // Spec 176: the Agent select offers what /follow's Tab does: main, each subagent, all.
    const agentChoices = await page.evaluate(() => [...document.querySelectorAll("#agent option")].map(o => o.textContent + "=" + o.value).join(","));
    if (agentChoices !== "main=main,sub-1=sub-1,sub-2=sub-2,all=") fails.push("the Agent select offers " + agentChoices + ", want main, sub-1, sub-2, all");
    // Spec 140: the log's started lines (the watch link's too) name the model from subagent.started.
    const started = await page.evaluate(() => document.getElementById("log") ? document.getElementById("log").textContent : document.body.textContent);
    if (!started.includes("started on replay: Read note.txt") || !started.includes("started in the background on replay: Save c.txt")) {
      fails.push("the log's started lines don't name the model replay");
    }
    // "more" shows the whole task, "less" clamps it again.
    const t0 = await page.evaluate(() => document.querySelector("#agents .agent-card[data-agent=sub-1] .card-task").clientHeight);
    await page.click("#agents .agent-card[data-agent=sub-1] .card-more");
    const opened = await page.evaluate(() => {
      const c = document.querySelector("#agents .agent-card[data-agent=sub-1]");
      return [c.querySelector(".card-task").clientHeight, c.querySelector(".card-more").textContent];
    });
    if (!(opened[0] > t0) || opened[1] !== "less") fails.push("more didn't show the whole task (" + t0 + " → " + opened.join(", ") + ")");
    // The waiting agent's clock ticks between polls.
    const before = await page.evaluate(() => document.querySelector("#agents .agent-card[data-agent=sub-2] .card-time").textContent);
    await page.waitForTimeout(2200);
    const after = await page.evaluate(() => document.querySelector("#agents .agent-card[data-agent=sub-2] .card-time").textContent);
    if (before === after) fails.push("the waiting agent's elapsed time didn't change (" + before + ")");
    await page.click("#agents .agent-card[data-agent=sub-1] .card-more"); // "less": the screenshots show the clamp
    // Spec 141: "main" shows main's own lines, each subagent's start line and sub-2's waiting question; no subagent's steps.
    await openSection(page, "pView");
    await page.selectOption("#agent", "main");
    const onMain = await page.evaluate(() => [...document.querySelectorAll("#log [data-agent]")]
      .filter(n => !n.classList.contains("hidden") && n.dataset.agent !== "main").map(n => n.textContent.trim()));
    if (!onMain.some(t => /^\[sub-1\]▸ started( on \S+)?: /.test(t) && t.includes("(Agent: sub-1 shows its steps)"))) fails.push("main doesn't show sub-1's start line: " + JSON.stringify(onMain));
    if (!onMain.some(t => t.startsWith("[sub-2]▸ is waiting for you: "))) fails.push("main doesn't show sub-2's question: " + JSON.stringify(onMain));
    const extra = onMain.filter(t => !/^\[sub-\d\]▸ (started|continued|is waiting for you|asked|no one answered)/.test(t));
    if (extra.length) fails.push("main shows a subagent's other lines: " + JSON.stringify(extra));
    await page.selectOption("#agent", "sub-1");
    const sub1 = await page.evaluate(() => [...document.querySelectorAll("#log [data-agent]")].filter(n => !n.classList.contains("hidden")).length);
    if (sub1 < 2) fails.push("sub-1's filter shows " + sub1 + " lines");
    await page.selectOption("#agent", "");
    // Spec 148: Close on the finished sub-1 closes it; its card stays, marked closed, without Close.
    if (await page.locator("#agents .agent-card[data-agent=sub-1] .card-buttons button", { hasText: "Close" }).count()) {
      await page.locator("#agents .agent-card[data-agent=sub-1] .card-buttons button", { hasText: "Close" }).click();
      try {
        await page.waitForFunction(() => {
          const c = document.querySelector("#agents .agent-card[data-agent=sub-1]");
          return c && / · closed · /.test(c.querySelector(".card-meta").textContent)
            && [...c.querySelectorAll(".card-buttons button")].map(b => b.textContent).join() === "Show";
        }, null, { timeout: 8000 });
      } catch {
        fails.push("Close didn't mark sub-1 closed: " + JSON.stringify(await page.evaluate(cardFacts)));
      }
    }
    // Spec 174: the Todos panel: a list per running agent, main's open, the others closed and remembered; the Agent filter;
    // icon buttons found by their names. Items added here are removed after the screenshots (the browsers share the session).
    const todos = await checkTodoPanel(page, name, timeout);
    fails.push(...todos.fails);
    // Spec 137: the header names the branch, and follows a switch made outside JHarness within a few seconds.
    const where = await page.evaluate(() => document.getElementById("where").textContent);
    if (!/\/ws-agents \([^)]+\) · /.test(where)) fails.push("the header doesn't show the branch: " + JSON.stringify(where));
    spawnSync("git", ["-C", ws, "symbolic-ref", "HEAD", "refs/heads/view-" + name]);
    try {
      await page.waitForFunction(b => document.getElementById("where").textContent.includes("(" + b + ")"), "view-" + name, { timeout: 8000 });
    } catch {
      fails.push("the header didn't follow an outside switch to view-" + name + ": "
        + JSON.stringify(await page.evaluate(() => document.getElementById("where").textContent)));
    }
    const csp = await page.evaluate(() => window.__cspViolations || []);
    for (const v of csp) fails.push("CSP violation: " + v);
    const judged = [...fails];
    const shots = [];
    for (const theme of ["dracula", "solarized-light"]) {
      await pickSetting(page, "#theme", theme);
      const shot = path.join(out, "agents-" + name + "-" + theme + "-" + os.platform() + ".png");
      await page.locator("#menu").screenshot({ path: shot });
      shots.push(shot);
      const todoShot = path.join(out, "todo-panel-" + name + "-" + theme + "-" + os.platform() + ".png");
      await page.locator("#pTodos").screenshot({ path: todoShot });
      shots.push(todoShot);
    }
    await pickSetting(page, "#theme", "");
    // Remove this browser's items: Remove item 2, then item 1 (judged from the page's state, not the console).
    judged.push(...await todos.cleanUp());
    return { version: browser.version(), fails: judged, shots };
  } finally {
    await browser.close();
  }
}

// Spec 263: a time as the page writes it, in seconds: "45s", "1m", "1m 5s", "1h 5m"; NaN for anything else.
function secondsOf(time) {
  const [all, h, m, s] = /^(?:(\d+)h ?)?(?:(\d+)m ?)?(?:(\d+)s)?$/.exec(time || "") || [];
  return all ? (Number(h) || 0) * 3600 + (Number(m) || 0) * 60 + (Number(s) || 0) : NaN;
}

// Spec 263: runs in the page: the row, the header, the filter and the cards that show.
function waitsFacts() {
  const shows = e => e.getClientRects().length > 0, at = id => document.getElementById(id), box = id => at(id).getBoundingClientRect();
  const line = parseFloat(getComputedStyle(at("waitsText")).fontSize);
  return {
    row: shows(at("waits")) ? at("waitsText").textContent : null, next: at("waitsNext").textContent, show: shows(at("waitsShow")), sign: at("waits").querySelector(".waits-sign").textContent,
    lines: box("waitsText").height / line, right: box("waits").right, width: innerWidth, over: document.documentElement.scrollWidth > innerWidth,
    order: box("questions").bottom <= box("waits").top + 1 && box("waits").bottom <= box("message").top + 1,
    busy: at("busy").textContent, status: at("statusLine").textContent, title: at("nAgents").textContent,
    buttons: [...at("agentFilter").children].filter(shows).map(b => (b.ariaPressed === "true" ? "*" : "") + b.textContent).join(" · "),
    search: shows(at("agentSearch")), cards: [...document.querySelectorAll("#agents .agent-card")].map(c => c.dataset.agent).join(" "),
    none: [...document.querySelectorAll("#agents > .dim")].map(e => e.textContent).join(), stored: localStorage.getItem("jharness.agents"), agent: at("agent").value,
  };
}
async function checkWaits(pw, name, url, out, timeout, last) {
  const fails = [], shots = [];
  const browser = await pw[name].launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
    await page.addInitScript(CSP_WATCH);
    page.on("console", m => { if (consoleError(m)) fails.push("console error: " + m.text()); });
    page.on("pageerror", e => fails.push("page error: " + e.message));
    const live = async () => {
      await page.waitForFunction(() => document.getElementById("status")?.textContent === "live" && document.querySelectorAll("#agents .agent-card").length > 0, null, { timeout: timeout * 1000 });
    };
    const facts = () => page.evaluate(waitsFacts), want = (what, got, wanted) => { if (got !== wanted) fails.push(what + ": " + JSON.stringify(got) + ", want " + JSON.stringify(wanted)); };
    const pick = text => page.locator("#agentFilter button", { hasText: text }).click();
    await page.goto(url);
    await live();
    let f = await facts();
    const ROW = /^main waits for 2 subagents: sub-9 \((?:\d+m )?\d+s, waits for you\) · sub-10 \((?:\d+m )?\d+s\)$/;
    if (!ROW.test(f.row || "")) fails.push("the row says " + JSON.stringify(f.row));
    want("the row's sign", f.sign, "⧗");
    want("the row's next step and Show", f.next + f.show, "false");
    if (!f.order) fails.push("the row isn't between the questions and the message box");
    want("the header", f.busy, "waiting for 2 subagents");
    if (/waiting for|running/.test(f.status)) fails.push("the header says it twice: " + f.status);
    await page.waitForTimeout(2200);
    const later = await facts();
    if (later.row === f.row) fails.push("the row's seconds don't go on: " + f.row);
    // The filter.
    await openSection(page, "pAgents");
    f = await facts();
    want("the buttons", f.buttons, "*All 10 · Active 2 · Done 7 · Failed 1");
    want("the title", f.title, "10, 2 running, 1 waiting");
    want("the search field", f.search, true);
    want("all cards", f.cards, "sub-10 sub-9 sub-8 sub-7 sub-6 sub-5 sub-4 sub-3 sub-2 sub-1");
    // A click draws the cards anew, long after their last change; no clock goes back.
    const seconds = async () => secondsOf(await page.textContent("#agents .agent-card[data-agent=sub-10] .card-time"));
    const before = await seconds();
    await pick("Active");
    if (!(await seconds() >= before)) fails.push("a click set sub-10's clock back from " + before + "s to " + await seconds() + "s");
    await pick("Failed");
    f = await facts();
    want("Failed shows, with the one that asks", f.cards, "sub-9 sub-8");
    want("the pressed button", f.buttons, "All 10 · Active 2 · Done 7 · *Failed 1");
    await page.reload();
    await live();
    f = await facts();
    want("after a reload", f.cards + " " + f.stored, "sub-9 sub-8 failed");
    await pick("Done");
    await page.fill("#agentSearch", "PART 3");
    f = await facts();
    want("the search in Done", f.cards, "sub-9 sub-3");
    await page.fill("#agentSearch", "nowhere");
    f = await facts();
    want("a search without a result", f.none + "|" + f.cards, "No subagent found|sub-9");
    await page.click("#settingsBtn");
    await page.click("#resetPrefs");
    await page.click("#settingsClose");
    f = await facts();
    want("after Reset", [f.stored, f.cards.split(" ").length, f.buttons.split(" · ")[0]].join(), ",10,*All 10");
    // A phone's width: one line, inside the window.
    await page.setViewportSize({ width: 390, height: 700 });
    await page.waitForTimeout(300);
    f = await facts();
    if (!(f.lines < 2) || f.right > f.width + 1 || f.over) fails.push("390 px wide: the row doesn't fit on a line " + JSON.stringify(f));
    fails.push(...(await page.evaluate(fitFacts)).map(x => "390 px wide: " + x));
    for (const v of await page.evaluate(() => window.__cspViolations || [])) fails.push("CSP violation: " + v);
    await page.setViewportSize({ width: 1100, height: 900 });
    if (last) {
      await openSection(page, "pAgents");
      await page.locator("#agents .agent-card[data-agent=sub-10] button", { hasText: "Stop" }).click();
      try {
        await page.waitForFunction(() => /^main waits for sub-9 · .* · it waits for you$/.test(document.getElementById("waitsText").textContent), null, { timeout: 8000 });
      } catch {
        fails.push("with one stopped the row says " + JSON.stringify((await facts()).row));
      }
      await page.click("#waitsShow");
      want("Show", (await facts()).agent, "sub-9");
      want("the header with one", (await facts()).busy, "waiting for 1 subagent");
      await openSection(page, "pView");
      await page.selectOption("#agent", "");
    }
    const judged = [...fails];
    for (const theme of ["dracula", "solarized-light"]) {
      await pickSetting(page, "#theme", theme);
      await openSection(page, "pAgents");
      const shot = path.join(out, "waits-" + name + "-" + theme + "-" + os.platform() + ".png");
      await page.screenshot({ path: shot, caret: "initial" });
      shots.push(shot);
    }
    await page.setViewportSize({ width: 390, height: 700 });
    // The plugins pane would lie over the page there.
    if (await page.evaluate(() => !document.getElementById("plugins").classList.contains("hidden"))) await page.click("#pluginsBtn");
    const phone = path.join(out, "waits-" + name + "-phone-" + os.platform() + ".png");
    await page.screenshot({ path: phone, caret: "initial" });
    shots.push(phone);
    return { version: browser.version(), fails: judged, shots };
  } finally {
    await browser.close();
  }
}

// Spec 261: runs in the page: the line, its label, and where things are.
function noteFacts() {
  const at = id => document.getElementById(id), box = e => { const r = e.getBoundingClientRect(); return r.width ? [r.left, r.top, r.width, r.height].map(Math.round).join() : "none"; };
  const label = at("linkLabel").getBoundingClientRect(), a = document.activeElement;
  return {
    beside: at("noteClose").getBoundingClientRect().left >= at("noteText").getBoundingClientRect().right,
    line: at("note").getClientRects().length ? at("noteText").textContent : "", button: box(at("noteClose")), label: at("linkLabel").textContent, title: at("linkKind").title, spoken: at("linkText").textContent,
    inside: label.width > 0 && label.left >= 0 && label.right <= innerWidth && label.top >= 0 && label.bottom <= document.querySelector("header").getBoundingClientRect().bottom,
    whole: at("linkKind").scrollWidth <= at("linkKind").clientWidth + 1, focus: a.id || a.tagName,
    still: ["#menu", "#message", "header"].map(s => box(document.querySelector(s))).join(" "), stored: ["control", "watch"].map(k => localStorage.getItem("jharness.line." + k)).join(),
  };
}
// Spec 261: a path that no narrow window has room for.
const LONG_FOLDER = "a-company-with-many-teams/and-a-monorepo/of-some-age/services/customer-portal-frontend";
// Runs in the page: whether the header is under half of the window, with the label, the start of the session's state, the folder's name, the branch and the
// trust in it.
function headerFacts() {
  const out = [], h = document.querySelector("header").getBoundingClientRect(), size = innerWidth + "x" + innerHeight + ": ";
  if (h.top !== 0 || h.height > innerHeight / 2) out.push(size + "the header is " + Math.round(h.height) + " px high, from " + Math.round(h.top));
  const head = document.querySelector(".head").getBoundingClientRect();
  for (const [id, words] of [["linkLabel", /^.+/], ["status", /^\S+/], ["wherePath", /customer-portal-frontend$/], ["whereRest", /^ \(live-check\) · not trusted$/]]) {
    const range = document.createRange(), text = document.getElementById(id).firstChild, found = words.exec(text.data);
    if (!found) { out.push(size + id + " says " + JSON.stringify(text.data)); continue; }
    range.setStart(text, found.index);
    range.setEnd(text, found.index + found[0].length);
    const r = range.getBoundingClientRect(), box = id === "status" ? h : head;
    if (!r.width || r.left < 0 || r.right > innerWidth + 1 || r.top < box.top - 1 || r.bottom > box.bottom + 1) out.push(size + id + " isn't in sight: " + [r.left, r.top, r.right, r.bottom].map(Math.round).join());
  }
  const path = document.getElementById("wherePath");
  if (innerWidth < 600 && !path.textContent.startsWith("…/") || new Set([...path.getClientRects()].map(r => Math.round(r.bottom))).size > 2) out.push(size + "the path is " + path.textContent);
  // What a screen reader gets: the whole path, once.
  const cut = path.textContent.startsWith("…"), spoken = document.getElementById("whereSpoken").textContent, whole = document.getElementById("where").title;
  if (cut !== (path.ariaHidden === "true") || (cut ? !/^\/.*customer-portal-frontend$/.test(spoken) || !whole.startsWith(spoken + " (") : spoken !== "")) {
    out.push(size + "a screen reader gets " + JSON.stringify([path.textContent, path.ariaHidden, spoken]));
  }
  return out;
}
// Spec 261: a path with names that are written from right to left fits as any other does.
async function checkRightToLeft(pw, name, bin, tmp, timeout) {
  const live = startLive(bin, tmp, timeout, "rtl-" + name, [{ reply: "Nothing to do." }], null, null, { folder: "עבודה/shop" }), browser = await pw[name].launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 700 } });
    await page.goto((await live.urls).watch);
    await page.waitForFunction(() => document.getElementById("status")?.textContent === "live" && document.getElementById("where").title, null, { timeout: timeout * 1000 });
    // As wide as it takes for the whole path on two lines, and no wider.
    for (let width = 860; width >= 330; width -= 10) {
      await page.setViewportSize({ width, height: 700 });
      await page.waitForTimeout(60);
      const f = await page.evaluate(() => {
        const path = document.getElementById("wherePath"), form = path.textContent, whole = document.getElementById("whereSpoken").textContent || form;
        path.textContent = whole;
        const lines = new Set([...path.getClientRects()].map(r => Math.round(r.bottom))).size, boxes = path.getClientRects().length;
        path.textContent = form;
        return { form, lines, boxes };
      });
      if (f.lines <= 2 !== f.form.startsWith("/")) return [width + " px wide a path of " + f.lines + " lines in " + f.boxes + " boxes shows as " + f.form];
    }
    return [];
  } finally {
    live.stop();
    await browser.close();
  }
}
async function checkNote(pw, name, urls, out, timeout) {
  const fails = [], shots = [];
  const browser = await pw[name].launch();
  const CONTROL = "Control link: this page can message the agent and answer its questions. Share the watch link instead.", WATCH = "Read-only: this page shows the session and can't change it.";
  const want = (what, got, wanted) => { if (got !== wanted) fails.push(what + ": " + JSON.stringify(got) + ", want " + JSON.stringify(wanted)); };
  const live = page => page.waitForFunction(() => document.getElementById("status")?.textContent === "live", null, { timeout: timeout * 1000 });
  const open = async (context, url) => {
    const page = await context.newPage();
    await page.addInitScript(CSP_WATCH);
    page.on("console", m => { if (consoleError(m)) fails.push("console error: " + m.text()); });
    page.on("pageerror", e => fails.push("page error: " + e.message));
    await page.goto(url);
    await live(page);
    return page;
  };
  const hears = async (what, page, line) => {
    try { await page.waitForFunction(l => (document.getElementById("note").getClientRects().length > 0) === l, line, { timeout: 5000 }); } catch { fails.push(what); }
  };
  try {
    const context = await browser.newContext({ viewport: { width: 1100, height: 800 } });
    const watch = await open(context, urls.watch), control = await open(context, urls.control), second = await open(context, urls.control);
    for (const [page, text, label] of [[watch, WATCH, "Read-only"], [control, CONTROL, "Control link"]]) {
      const f = await page.evaluate(noteFacts);
      want("the line", f.line, text);
      want("the label, its tooltip and what is spoken", [f.label, f.title, f.spoken].join("|"), [label, text, text].join("|"));
      want("the button's size", f.button.split(",").slice(2).join(), "24,24");
      if (!f.beside) fails.push("the button isn't at the line's end");
      if (!f.inside || !f.whole) fails.push("the label isn't whole in the header: " + JSON.stringify(f));
    }
    want("the button's name", await control.getByRole("button", { name: "Close this line" }).count(), 1);
    // By key on the watch link; the control link's line stays.
    await watch.focus("#noteClose");
    await watch.keyboard.press("Enter");
    let f = await watch.evaluate(noteFacts);
    want("closed by Enter", [f.line, f.label, f.focus, f.stored].join("|"), "|Read-only|noteEnd|,closed");
    // The conversation is long and has a link at its top: a focus before the line would take the reader there.
    const y = await watch.evaluate(() => scrollY);
    if (!(y > 500)) fails.push("the conversation is too short to show a jump: " + y);
    await watch.keyboard.press("Tab");
    await watch.waitForTimeout(200);
    const tab = await watch.evaluate(() => ({ y: scrollY, inLog: document.getElementById("log").contains(document.activeElement) }));
    if (Math.abs(tab.y - y) > 40 || tab.inLog) fails.push("Tab after Enter goes from " + y + " to " + JSON.stringify(tab));
    want("the control link's line", (await control.evaluate(noteFacts)).line, CONTROL);
    const before = (await control.evaluate(noteFacts)).still;
    await control.click("#noteClose");
    f = await control.evaluate(noteFacts);
    want("closed by a click", [f.line, f.label, f.focus, f.stored].join("|"), "|Control link|noteEnd|closed,closed");
    await control.waitForTimeout(200);
    want("what stays where it was", (await control.evaluate(noteFacts)).still, before);
    await control.keyboard.press("Tab");
    if (!await control.evaluate(() => document.getElementById("control").contains(document.activeElement))) fails.push("Tab after the click goes to " + (await control.evaluate(noteFacts)).focus);
    await hears("the other open page kept the line", second, false);
    for (const page of [watch, control]) {
      await page.reload();
      await live(page);
      const g = await page.evaluate(noteFacts);
      if (g.line || !g.label) fails.push("after a reload: " + JSON.stringify(g));
    }
    // Narrow windows, the largest text and a long path.
    await pickSetting(watch, "#size", "largest");
    want("the path's tooltip", await watch.evaluate(() => document.getElementById("where").title === document.getElementById("where").textContent && document.getElementById("where").title.length > 10), true);
    // A long model name and many items: whatever the session says, the header has a limit.
    await watch.evaluate(() => { document.getElementById("statusLine").textContent = "a-long-model-name · ".repeat(12) + "turn 3"; });
    for (const [width, height] of [[320, 600], [390, 700], [600, 400], [860, 600]]) {
      await watch.setViewportSize({ width, height });
      await watch.waitForTimeout(150);
      fails.push(...await watch.evaluate(headerFacts));
    }
    await watch.setViewportSize({ width: 1100, height: 800 });
    await watch.waitForTimeout(200);
    want("the whole path in a wide window", await watch.evaluate(() => document.getElementById("where").textContent === document.getElementById("where").title), true);
    // A phone's width and the largest text.
    await control.setViewportSize({ width: 390, height: 700 });
    await pickSetting(control, "#size", "largest");
    f = await control.evaluate(noteFacts);
    if (!f.inside || !f.whole) fails.push("390 px wide at Largest the label isn't whole in the header: " + JSON.stringify(f));
    fails.push(...(await control.evaluate(fitFacts)).map(x => "390 px wide: " + x));
    await control.setViewportSize({ width: 1100, height: 800 });
    await control.click("#settingsBtn");
    await control.click("#resetPrefs");
    await control.click("#settingsClose");
    f = await control.evaluate(noteFacts);
    want("after Reset", f.line + f.stored, CONTROL + ",");
    for (const width of [390, 860, 1100]) {
      await control.setViewportSize({ width, height: 700 });
      if (!(await control.evaluate(noteFacts)).beside) fails.push(width + " px wide the button isn't at the line's end");
      fails.push(...(await control.evaluate(fitFacts)).map(x => width + " px wide: " + x));
    }
    await hears("Reset didn't bring the watch page's line back", watch, true);
    await control.evaluate(() => localStorage.setItem("jharness.line.control", "true"));
    await control.reload();
    await live(control);
    want("with an odd stored value", (await control.evaluate(noteFacts)).line, CONTROL);
    for (const page of [watch, control]) for (const v of await page.evaluate(() => window.__cspViolations || [])) fails.push("CSP violation: " + v);
    // A window that stores nothing.
    const none = await browser.newContext({ viewport: { width: 1100, height: 800 } });
    await none.addInitScript(() => { for (const m of ["getItem", "setItem", "removeItem"]) Storage.prototype[m] = () => { throw new DOMException("no storage", "SecurityError"); }; });
    const bare = await open(none, urls.watch), shows = () => bare.evaluate(() => document.getElementById("note").getClientRects().length > 0);
    if (!await shows()) fails.push("without storage there is no line");
    await bare.click("#noteClose");
    if (await shows()) fails.push("without storage the line doesn't close");
    const judged = [...fails];
    for (const [page, what] of [[control, "control"], [watch, "watch"]]) {
      await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
      const shot = path.join(out, "note-" + name + "-" + what + "-" + os.platform() + ".png");
      await page.screenshot({ path: shot, caret: "initial" });
      shots.push(shot);
    }
    await control.setViewportSize({ width: 390, height: 700 });
    if (await control.evaluate(() => !document.getElementById("plugins").classList.contains("hidden"))) await control.click("#pluginsBtn");
    const phone = path.join(out, "note-" + name + "-phone-" + os.platform() + ".png");
    await control.screenshot({ path: phone, caret: "initial" });
    shots.push(phone);
    return { version: browser.version(), fails: judged, shots };
  } finally {
    await browser.close();
  }
}

// Spec 263: what the page says when nobody tells it any more what main does.
async function checkEnded(pw, name, live, timeout) {
  const fails = [];
  const browser = await pw[name].launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
    page.on("pageerror", e => fails.push("page error: " + e.message));
    await page.goto((await live.urls).control);
    const facts = () => page.evaluate(() => ({
      row: document.getElementById("waits").classList.contains("hidden") ? "" : document.getElementById("waitsText").textContent,
      busy: document.getElementById("busy").textContent, status: document.getElementById("status").textContent,
      time: (document.querySelector("#agents .card-time") || {}).textContent,
    }));
    const until = async (what, ok) => {
      const end = Date.now() + timeout * 1000;
      let f = await facts();
      while (!ok(f) && Date.now() < end) { await page.waitForTimeout(100); f = await facts(); }
      if (!ok(f)) fails.push(what + ": " + JSON.stringify(f));
      return f;
    };
    const says = f => /^main waits for sub-1 · /.test(f.row) && f.busy === "waiting for 1 subagent", silent = f => f.row === "" && f.busy === "";
    const still = async when => {
      const { time } = await facts();
      await page.waitForTimeout(2300);
      const f = await facts();
      if (!silent(f)) fails.push(when + " the page speaks again: " + JSON.stringify(f));
      if (Number.isNaN(secondsOf(time)) || f.time !== time) fails.push(when + " the card's clock goes on from " + time + " to " + f.time);
    };
    await until("no row at first", says);
    const narrow = async when => {
      await pickSetting(page, "#size", "largest");
      for (const [width, height] of [[320, 600], [390, 700], [600, 400], [860, 600]]) {
        await page.setViewportSize({ width, height });
        await page.waitForTimeout(150);
        fails.push(...(await page.evaluate(headerFacts)).map(x => when + ", " + x));
      }
      await page.setViewportSize({ width: 1100, height: 900 });
      await pickSetting(page, "#size", "medium");
    };
    await narrow("live");
    await page.route("**/control/state", r => r.abort());
    await until("with failing polls the page still says what main does", silent);
    await still("with failing polls");
    await page.unroute("**/control/state");
    await until("a good poll doesn't bring the row back", says);
    live.stop();
    const f = await until("after the end the page still says what main does", f => silent(f) && /^disconnected/.test(f.status));
    if (silent(f)) await still("after the end");
    await narrow("disconnected");
    return { version: browser.version(), fails };
  } finally {
    await browser.close();
  }
}

// Spec 196: the message box's To select and placeholder name a custom agent as the Agent select does; values stay names.
async function checkTarget(pw, name, url, out, timeout) {
  const fails = [];
  const browser = await pw[name].launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
    await page.addInitScript(CSP_WATCH);
    page.on("console", m => { if (m.type() === "error") fails.push("console error: " + m.text()); });
    page.on("pageerror", e => fails.push("page error: " + e.message));
    await page.goto(url);
    await page.waitForFunction(() => document.getElementById("status").textContent === "live", null, { timeout: timeout * 1000 });
    const choices = sel => page.evaluate(s => [...document.querySelectorAll(s + " option")].map(o => o.textContent + "=" + o.value).join(","), sel);
    const label = TARGET_AGENT + " (sub-1)";
    try {
      await page.waitForFunction(() => document.querySelectorAll("#to option").length === 3, null, { timeout: timeout * 1000 });
    } catch {
      fails.push("the To select never had three choices: " + await choices("#to"));
    }
    const to = await choices("#to");
    if (to !== "main=main," + label + "=sub-1,sub-2=sub-2") fails.push("the To select offers " + to + ", want main, " + label + ", sub-2");
    if (await page.evaluate(() => document.getElementById("toLabel").classList.contains("hidden"))) fails.push("the To select is hidden");
    await openSection(page, "pView");
    const agent = await choices("#agent");
    if (agent !== "main=main," + label + "=sub-1,sub-2=sub-2,all=") fails.push("the Agent select offers " + agent + ", want main, " + label + ", sub-2, all");
    const hint = () => page.evaluate(() => document.getElementById("message").placeholder);
    const keys = "(?:⌘|Ctrl)\\+Enter";
    const shots = [];
    for (const [value, want] of [["sub-1", "Message " + label.replace(/[\\()]/g, "\\$&") + " \\(" + keys + " sends\\)"],
      ["sub-2", "Message sub-2 \\(" + keys + " sends\\)"], ["main", "Message the main agent \\(" + keys + " sends\\)"]]) {
      await page.selectOption("#to", value);
      const h = await hint();
      if (!new RegExp("^" + want + "$").test(h)) fails.push("with " + value + " the placeholder says " + JSON.stringify(h));
      if (await page.evaluate(() => document.getElementById("to").value) !== value) fails.push("the To select's value isn't " + value);
    }
    await page.selectOption("#to", "sub-1");
    const csp = await page.evaluate(() => window.__cspViolations || []);
    for (const v of csp) fails.push("CSP violation: " + v);
    const judged = [...fails];
    for (const theme of ["dracula", "solarized-light"]) {
      await pickSetting(page, "#theme", theme);
      const shot = path.join(out, "target-" + name + "-" + theme + "-" + os.platform() + ".png");
      await page.locator("#control").screenshot({ path: shot });
      shots.push(shot);
    }
    await pickSetting(page, "#theme", "");
    return { version: browser.version(), fails: judged, shots };
  } finally {
    await browser.close();
  }
}

// Spec 174: runs in the page: each todo list's agent, title and state, and its icon buttons' names and looks.
function todoPanelFacts() {
  return {
    lists: [...document.querySelectorAll("#todos > details")].map(d => ({ agent: d.dataset.agent, title: d.querySelector("summary").textContent, open: d.open })),
    buttons: [...document.querySelectorAll("#todos .icon-btn")].map(b => {
      const r = b.getBoundingClientRect();
      const text = b.closest(".item").querySelector(".todo-text");
      return { name: b.ariaLabel, title: b.title, color: getComputedStyle(b).color, h: r.height,
        font: parseFloat(getComputedStyle(text).fontSize), deny: b.classList.contains("deny") };
    }),
    del: getComputedStyle(document.body).getPropertyValue("--del").trim(),
    stored: localStorage.getItem("jharness.sections"),
  };
}

async function checkTodoPanel(page, name, timeout) {
  const fails = [];
  const facts = () => page.evaluate(todoPanelFacts);
  const titles = async want => {
    try {
      await page.waitForFunction(w => [...document.querySelectorAll("#todos > details > summary")].map(s => s.textContent).join("|") === w, want, { timeout: 8000 });
    } catch {
      fails.push("todo lists " + JSON.stringify((await facts()).lists.map(l => l.title)) + ", want " + want);
    }
  };
  const main = "#todos > details[data-agent=main]";
  await openSection(page, "pTodos");
  // main's list (open) and the waiting sub-2's (closed, empty); the finished sub-1 has none.
  await titles("main · no todo items|sub-2 · no todo items");
  let f = await facts();
  if (f.lists.map(l => l.agent + ":" + l.open).join() !== "main:true,sub-2:false") fails.push("lists at first: " + JSON.stringify(f.lists));
  for (const text of ["todo check " + name + " one", "todo check " + name + " two"]) {
    await page.selectOption("#todoAgent", "main");
    await page.fill("#todoText", text);
    await page.getByRole("button", { name: "Add the item", exact: true }).click();
    await page.waitForFunction(() => document.getElementById("todoText").value === "", null, { timeout: 8000 }).catch(() => {});
  }
  await titles("main · 0/2|sub-2 · no todo items");
  await page.locator(main).getByRole("button", { name: "Mark item 1 done", exact: true }).click();
  await titles("main · 1/2|sub-2 · no todo items");
  f = await facts();
  const names = f.buttons.map(b => b.name).join();
  if (names !== "Remove item 1,Mark item 2 done,Remove item 2") fails.push("icon buttons " + names);
  for (const b of f.buttons) {
    if (b.title !== b.name) fails.push(b.name + ": title " + JSON.stringify(b.title));
    if (b.h > b.font * 2.2 || b.h < b.font * 1.4) fails.push(b.name + ": " + b.h + " px high for " + b.font + " px text");
  }
  const remove = f.buttons.find(b => b.deny);
  const mark = f.buttons.find(b => !b.deny);
  if (!remove || !mark || remove.color === mark.color) fails.push("Remove isn't in its own color: " + JSON.stringify([remove, mark]));
  // Collapse: main closed, sub-2 opened, both remembered after a reload.
  await page.click(main + " > summary");
  await page.click("#todos > details[data-agent=sub-2] > summary");
  await page.waitForTimeout(100);
  f = await facts();
  const stored = JSON.parse(f.stored || "[]");
  if (!stored.includes("-todo:main") || !stored.includes("todo:sub-2")) fails.push("stored " + f.stored);
  // The Agent filter: sub-2 shows only sub-2's list; all shows every list.
  await openSection(page, "pView");
  await page.selectOption("#agent", "sub-2");
  await titles("sub-2 · no todo items");
  await page.selectOption("#agent", "");
  await titles("main · 1/2|sub-2 · no todo items");
  await page.reload();
  await page.waitForFunction(() => document.getElementById("status")?.textContent === "live", null, { timeout: timeout * 1000 });
  await titles("main · 1/2|sub-2 · no todo items");
  f = await facts();
  if (f.lists.map(l => l.agent + ":" + l.open).join() !== "main:false,sub-2:true") fails.push("after a reload: " + JSON.stringify(f.lists));
  await page.click(main + " > summary"); // open again, for the screenshots
  const cleanUp = async () => {
    const out = [];
    for (const n of ["2", "1"]) await page.locator(main).getByRole("button", { name: "Remove item " + n, exact: true }).click();
    try {
      await page.waitForFunction(() => (document.querySelector("#todos > details[data-agent=main] > summary") || {}).textContent === "main · no todo items",
        null, { timeout: 8000 });
    } catch {
      out.push("Remove left " + JSON.stringify((await page.evaluate(todoPanelFacts)).lists));
    }
    return out;
  };
  return { fails, cleanUp };
}

// Spec 133: runs in the page once the frame being drawn is done (a rendered chunk and the scroll that follows it): where the
// page is, and how far reply TAG has got.
async function followFacts(tag) {
  await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
  const md = [...document.querySelectorAll(".reply .md")].find(m => m.textContent.includes("Streamed reply " + tag));
  const el = document.scrollingElement;
  const footer = document.getElementById("control");
  const limit = footer && !footer.classList.contains("hidden") ? footer.getBoundingClientRect().top : window.innerHeight;
  const jump = document.getElementById("jump");
  const btn = document.getElementById("jumpBtn").getBoundingClientRect();
  return {
    lines: md ? (md.textContent.match(/Line \d+ of streamed/g) || []).length : 0,
    done: !!md && md.textContent.includes("End of streamed reply " + tag),
    gap: Math.round(el.scrollHeight - window.innerHeight - window.scrollY),
    y: Math.round(window.scrollY),
    tall: el.scrollHeight > window.innerHeight + 100,
    // The reply's last line is above the message box (or the window's bottom on a watch link).
    lastSeen: md ? md.getBoundingClientRect().bottom <= limit + 1 && md.getBoundingClientRect().bottom > 0 : false,
    jump: !jump.classList.contains("hidden"),
    jumpInView: !jump.classList.contains("hidden") && btn.top >= 0 && btn.bottom <= limit + 1 && btn.height >= 24,
    // Where the menu, the plugins pane and the message box stand, to a hundredth of a pixel.
    still: [["menu", "top"], ["plugins", "top"], ["control", "bottom"]].map(([id, edge]) => [id, document.getElementById(id).getBoundingClientRect()[edge]])
      .map(([id, at]) => id + " " + at.toFixed(2)).join(", "),
  };
}

// Samples page until reply TAG has `until` lines (or is done): each sample is followFacts plus the time.
async function sample(page, tag, until, timeout, enough = Infinity) {
  const out = [];
  const end = Date.now() + timeout * 1000;
  while (Date.now() < end) {
    const f = await page.evaluate(followFacts, tag);
    out.push(f);
    if (f.done || f.lines >= until || out.filter(f => f.lines > 0 && f.tall).length >= enough) break;
    await page.waitForTimeout(80);
  }
  return out;
}

// While a reply streams, every sample of a page taller than the window must show the reply's newest line, and all but one
// must be at the very bottom: WebKit, on a long page, now and then samples a frame whose scroll comes a frame late (the
// newest line in view, the page's last few pixels of padding not).
function judgePinned(samples, what) {
  const fails = [];
  const mid = samples.filter(f => f.lines > 0 && !f.done && f.tall);
  const unseen = mid.filter(f => !f.lastSeen);
  const off = mid.filter(f => f.gap > 2);
  if (mid.length < 5) fails.push(what + ": only " + mid.length + " samples while the reply streamed");
  if (unseen.length || off.length > 1) fails.push(what + ": of " + mid.length + " samples while it streamed, " + unseen.length
    + " didn't show the newest line and " + off.length + " weren't at the bottom (gaps " + off.slice(0, 5).map(f => f.gap).join(", ") + ")");
  const ys = mid.map(f => f.y);
  if (ys.length > 1 && !(ys[ys.length - 1] > ys[0])) fails.push(what + ": the page didn't move down while the reply streamed");
  if (mid.some(f => f.jump)) fails.push(what + ": the jump button showed while following");
  // A page whose height ends in a fraction of a pixel once moved them with every line.
  const places = [...new Set(mid.map(f => f.still))];
  if (places.length > 1) fails.push(what + ": the panes or the message box moved while it streamed: " + places.slice(0, 3).join(" | "));
  return fails;
}

async function send(page, text) {
  await page.fill("#message", text);
  await page.click("#sendBtn");
}

async function waitReply(page, tag, lines, timeout) {
  await named("line " + lines + " of reply " + tag, page.waitForFunction(([t, n]) => [...document.querySelectorAll(".reply .md")].some(m => m.textContent.includes("Streamed reply " + t)
    && ((m.textContent.match(/Line \d+ of streamed/g) || []).length >= n || m.textContent.includes("End of streamed reply " + t))),
  [tag, lines], { timeout: timeout * 1000 }));
}
// What a wait was for, when it ends without it.
async function named(what, wait) {
  try { return await wait; } catch (e) { throw new Error("never came: " + what + " (" + String(e.message).split("\n")[0] + ")"); }
}

// The reader stops following with `leave`, then must stay put while the reply grows, with the jump button in view.
async function stopsFollowing(page, tag, leave, what) {
  const fails = [];
  await leave();
  await page.waitForTimeout(400);
  const a = await page.evaluate(followFacts, tag);
  await page.waitForTimeout(1000);
  const b = await page.evaluate(followFacts, tag);
  if (b.done) fails.push(what + ": the reply ended before the check (make it longer)");
  if (!(a.gap > 100)) fails.push(what + ": the page is still at the bottom (gap " + a.gap + ")");
  if (Math.abs(b.y - a.y) > 1) fails.push(what + ": the page moved from " + a.y + " to " + b.y + " after the reader scrolled up");
  if (!(b.lines > a.lines)) fails.push(what + ": the reply didn't grow meanwhile (" + a.lines + " → " + b.lines + " lines)");
  return { fails, jump: b.jumpInView };
}

// Runs in the page, on a copy of what happened in WebKit: content that grows in each frame, and a reader who acts between two frames. By chance a run meets
// these moments now and then only; here each time, in every browser.
async function followOrder() {
  const log = document.getElementById("log"), el = document.scrollingElement, out = [], frame = () => new Promise(requestAnimationFrame), gap = () => Math.round(el.scrollHeight - innerHeight - scrollY);
  const grow = () => { const d = document.createElement("div"); d.className = "grown"; d.textContent = "A line more."; log.appendChild(d); };
  // After the paint of the frame that is being made.
  const painted = () => new Promise(r => requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); }));
  const key = k => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
  const settle = async () => { key("End"); for (let i = 0; i < 4; i++) await painted(); };
  for (let i = 0; i < 80; i++) grow();
  await settle();
  if (el.scrollHeight < innerHeight + 700 || gap() > 2) out.push("the page doesn't follow at first: gap " + gap());
  // A smooth scroll's first steps: right after a scroll of the page's own, whose event is still to come, and within a line of the bottom.
  for (const first of [1, 2, 12, 21, 38]) {
    await settle();
    grow();
    await new Promise(r => { const o = new ResizeObserver(() => { o.disconnect(); setTimeout(r, 0); }); o.observe(document.querySelector(".content")); });
    key("PageUp");
    for (const step of [first, 30, 60, 120, 200]) { scrollBy({ top: -step, behavior: "instant" }); await frame(); grow(); }
    for (let i = 0; i < 5; i++) { await frame(); grow(); }
    await painted();
    if (gap() < 300) out.push("after a first step of " + first + " px up the page went back: gap " + gap());
  }
  // Back to the end by key and by button, in a frame that brings a line itself; and one in each of the next.
  for (const how of ["End", "jump"]) {
    key("PageUp");
    scrollBy({ top: -500, behavior: "instant" });
    for (let i = 0; i < 3; i++) await painted();
    await frame();
    if (how === "End") key("End"); else document.getElementById("jumpBtn").click();
    grow();
    let behind = 0;
    for (let i = 0; i < 30; i++) {
      await new Promise(r => requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = () => { if (gap() > 2) behind++; r(); }; grow(); c.port2.postMessage(0); }));
    }
    if (behind > 3) out.push("after " + how + " the page was behind in " + behind + " of 30 frames");
  }
  // A page that gets shorter while it follows is moved up by the browser, not by a reader; the event of that comes when more has grown.
  await settle();
  const extra = document.createElement("div");
  extra.className = "grown";
  extra.style.height = "30px";
  log.appendChild(extra);
  for (let i = 0; i < 3; i++) await painted();
  extra.remove();
  await new Promise(r => { const o = new ResizeObserver(() => { o.disconnect(); setTimeout(r, 0); }); o.observe(document.querySelector(".content")); });
  for (let i = 0; i < 6; i++) { grow(); await painted(); }
  if (gap() > 2) out.push("a page that got shorter isn't followed any more: gap " + gap());
  // A played sign; a wheel has all that a real one has, such as how far it goes sideways.
  const at = (e, type, more) => e.dispatchEvent(type === "wheel" ? new WheelEvent(type, { bubbles: true, cancelable: true, ...more }) : Object.assign(new Event(type, { bubbles: true }), more));
  // Up and down again: whoever comes back to the end is followed again, and whoever only went up isn't, by key, wheel, finger and scroll bar.
  const send = (type, more) => at(document.body, type, more), step = async y => { scrollBy({ top: y, behavior: "instant" }); await frame(); };
  let finger = 0;
  const drag = async by => { finger -= by; send("touchmove", { touches: [{ clientY: finger }] }); await step(by); };
  const ways = {
    "PageUp, then down": { up: async () => { key("PageUp"); for (const y of [3, 40, 300]) await step(-y); }, down: async () => { key("PageDown"); for (const y of [40, 200, 400]) await step(y); } },
    "ArrowUp, then down": { up: async () => { key("ArrowUp"); for (const y of [1, 9, 30]) await step(-y); }, down: async () => { for (const y of [10, 60]) { key("ArrowDown"); await step(y); } } },
    "Home, then down": { up: async () => { key("Home"); await step(-2); scrollTo({ top: 0, behavior: "instant" }); await frame(); }, down: async () => { scrollTo({ top: el.scrollHeight, behavior: "instant" }); await frame(); } },
    "Shift+Space, then down": { up: async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: " ", shiftKey: true, bubbles: true })); for (const y of [2, 300]) await step(-y); }, down: async () => { for (const y of [100, 400]) await step(y); } },
    "wheel, then down by steps under a pixel at first": { up: async () => { send("wheel", { deltaY: -3 }); for (const y of [2, 3, 20]) await step(-y); }, down: async () => { send("wheel", { deltaY: 1 }); for (let i = 0; i < 6; i++) await step(0.6); await step(60); } },
    "a finger with momentum, then down": { up: async () => { finger = 300; send("touchstart", { touches: [{ clientY: finger }] }); for (const y of [2, 3, 6, 20]) await drag(-y); send("touchend", { touches: [] }); for (const y of [60, 30, 9, 2]) await step(-y); },
      down: async () => { finger = 500; send("touchstart", { touches: [{ clientY: finger }] }); for (const y of [40, 60, 100]) await drag(y); send("touchend", { touches: [] }); } },
    "a finger that turns": { up: async () => { finger = 300; send("touchstart", { touches: [{ clientY: finger }] }); for (const y of [6, 30, 60]) await drag(-y); }, down: async () => { for (const y of [20, 50, 60]) await drag(y); send("touchmove", { touches: [{ clientY: finger }] }); } },
    "the scroll bar by 5 px": { up: async () => { await step(-5); }, down: async () => { await step(90); } },
  };
  for (const [way, { up, down }] of Object.entries(ways)) {
    await settle();
    await up();
    for (let i = 0; i < 6; i++) { grow(); await painted(); }
    if (gap() < 60) out.push(way + ": the page went back to the end: gap " + gap());
    // The way back is measured from near the end, as nothing grows meanwhile.
    scrollTo({ top: scrollY, behavior: "instant" });
    const near = el.scrollHeight - innerHeight - 90;
    if (scrollY < near) { scrollTo({ top: near, behavior: "instant" }); await painted(); }
    await down();
    await painted();
    for (let i = 0; i < 6; i++) { grow(); await painted(); }
    if (gap() > 2) out.push(way + ": back at the end, the page isn't followed: gap " + gap());
  }
  // A sign that isn't meant for the page, or that moves nothing: followed at once where that is known, else after a moment. And a sign down at the end.
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const stays = async (what, act, ms = 0) => {
    await settle();
    await act();
    for (let i = 0; i < 3; i++) { grow(); await painted(); }
    if (ms) await wait(ms);
    if (gap() > 2) out.push(what + ": the page isn't followed any more, gap " + gap());
    if (!document.getElementById("jump").classList.contains("hidden")) out.push(what + ": the jump button shows");
  };
  const inner = document.createElement("div"), settings = document.getElementById("settings"), think = document.getElementById("thinking");
  inner.className = "grown";
  inner.style.cssText = "height: 60px; overflow-y: auto";
  inner.appendChild(document.createElement("div")).style.height = "300px";
  log.appendChild(inner);
  inner.scrollTop = 100;
  await stays("a wheel in something that scrolls", () => at(inner, "wheel", { deltaY: -40 }));
  inner.scrollTop = 0;
  inner.style.overscrollBehavior = "contain";
  await stays("a wheel in something at its own top that keeps it, as the menu does", () => at(inner, "wheel", { deltaY: -40 }));
  await stays("a wheel in Settings", async () => { settings.showModal(); await frame(); at(settings.querySelector("h2"), "wheel", { deltaY: -40 }); settings.close(); });
  await stays("two fingers that change the size", () => at(log, "wheel", { deltaY: -40, ctrlKey: true }));
  await stays("a wheel with Shift, which goes sideways", () => at(log, "wheel", { deltaY: -40, shiftKey: true }));
  await stays("a wheel sideways", () => at(log, "wheel", { deltaX: 40, deltaY: 0 }));
  // A sign that moved nothing, then the scroll bar down to the end.
  await stays("the scroll bar to the end after a wheel that moved nothing", async () => {
    at(log, "wheel", { deltaY: -40 });
    for (let i = 0; i < 6; i++) { grow(); await painted(); }
    if (gap() < 100) out.push("a wheel that moved nothing: the page went on, gap " + gap());
    at(document.documentElement, "pointerdown", { clientX: el.clientWidth });
    await step(5000);
  });
  await stays("a tap that slips", () => { at(log, "touchstart", { touches: [{ clientY: 300 }] }); at(log, "touchmove", { touches: [{ clientY: 306 }] }); at(log, "touchend", { touches: [] }); });
  await stays("a wheel up that moves nothing, then down", () => { at(log, "wheel", { deltaY: -1 }); at(log, "wheel", { deltaY: 40 }); });
  await stays("a finger up and down at the end", () => { at(log, "touchstart", { touches: [{ clientY: 300 }] }); at(log, "touchmove", { touches: [{ clientY: 330 }] }); at(log, "touchmove", { touches: [{ clientY: 290 }] }); });
  // Small steps: a trackpad's, of half a pixel, where the screen has two for each of the page's; and ones that are far apart. Nothing takes the reader back.
  for (const [what, by, times, ms] of [["ten wheels of half a pixel", 0.5, 10, 80], ["four wheels of a pixel, far apart", 1, 4, 700]]) {
    await settle();
    for (let i = 0; i < times; i++) { at(log, "wheel", { deltaY: -by }); scrollBy({ top: -by, behavior: "instant" }); await wait(ms); }
    const from = scrollY;
    await wait(700);
    for (let i = 0; i < 6; i++) { grow(); await painted(); }
    if (gap() < 100 || scrollY > from + 1) out.push(what + ": the page went back to the end, gap " + gap());
  }
  // The other order: the page has scrolled when the wheel is told of, and nothing comes after.
  await settle();
  scrollBy({ top: -200, behavior: "instant" });
  at(log, "wheel", { deltaY: -200 });
  grow();
  await wait(1200);
  if (gap() < 150) out.push("a wheel told of after its scroll: the page went back to the end, gap " + gap());
  // As a mouse wheel in Safari on a Mac that turns once: the page goes up, a scroll of its own in the same frame takes it down again, and only then it hears of the
  // wheel. Nothing moves after that, but the reader has said it.
  for (const [what, tell] of [["wheel", () => at(log, "wheel", { deltaY: -200 })], ["slanted wheel", () => at(log, "wheel", { deltaX: 240, deltaY: -200 })], ["PageUp", () => key("PageUp")]]) {
    await settle();
    // In the frame, behind its scroll events and before the page's own scroll.
    await frame();
    grow();
    scrollBy({ top: -200, behavior: "instant" });
    await new Promise(r => { const o = new ResizeObserver(() => { o.disconnect(); setTimeout(r, 0); }); o.observe(document.querySelector(".content")); });
    if (gap() > 2) out.push("the page didn't undo the reader's move, so the " + what + " proves nothing: gap " + gap());
    tell();
    await wait(1200);
    for (let i = 0; i < 6; i++) { grow(); await painted(); }
    if (gap() < 100) out.push("a " + what + " whose move the page undid: the page went on to the end, gap " + gap());
  }
  // Lines that come above what one reads take the page down, in browsers that keep the text in its place: no way back, neither between a wheel and its scroll nor
  // after a way up without a sign.
  const above = async () => { const d = document.createElement("div"); d.className = "grown"; d.textContent = "A line above."; log.prepend(d); await painted(); await painted(); };
  await settle();
  at(log, "wheel", { deltaY: -200 });
  await above();
  // The scroll is still to come; whoever is followed now is taken back when it does.
  for (let i = 0; i < 6; i++) { grow(); await painted(); }
  if (gap() < 100) out.push("a line above between a wheel and its scroll: the page is followed again, gap " + gap());
  await settle();
  await step(-20);
  await above();
  for (let i = 0; i < 6; i++) { grow(); await painted(); }
  if (gap() < 100) out.push("a line above after 20 px up by the scroll bar: the page went back to the end, gap " + gap());
  const box0 = document.getElementById("message"), text = box0.value;
  box0.value = "A line of a long message.\n".repeat(60);
  box0.scrollTop = 200;
  if (box0.getClientRects().length) await stays("a wheel in a long message", () => at(box0, "wheel", { deltaY: -40 }));
  box0.value = text;
  await stays("PageUp in the message box", () => at(document.getElementById("message"), "keydown", { key: "PageUp" }));
  await settle();
  at(think, "keydown", { key: "PageUp" });
  for (const y of [2, 40, 300]) { await step(-y); grow(); }
  for (let i = 0; i < 4; i++) { grow(); await painted(); }
  if (gap() < 300) out.push("PageUp on a check box: the page went back to the end, gap " + gap());
  // The message box grows and shrinks.
  const box = document.getElementById("message"), was = box.style.height;
  await settle();
  for (const h of ["200px", "80px", was]) { box.style.height = h; grow(); await painted(); await painted(); if (gap() > 2) out.push("a message box of " + (h || "its own height") + ": gap " + gap()); }
  document.querySelectorAll(".grown").forEach(e => e.remove());
  await settle();
  return out;
}

async function checkFollow(pw, name, urls, n, out, timeout) {
  const fails = [];
  const browser = await pw[name].launch();
  try {
    const ctx = await browser.newContext();
    const open = async (url, size, from = ctx) => {
      const page = await from.newPage();
      await page.setViewportSize(size);
      await page.addInitScript(CSP_WATCH);
      page.on("console", m => { if (consoleError(m)) fails.push("console error: " + m.text()); });
      page.on("pageerror", e => fails.push("page error: " + e.message));
      page.on("response", r => { if (r.status() >= 400 && !isReopen(r)) fails.push(r.status() + " for " + new URL(r.url()).pathname); });
      await page.goto(url);
      await page.waitForFunction(() => document.getElementById("status")?.textContent === "live", null, { timeout: timeout * 1000 });
      return page;
    };
    // The control link in a wide window with the menu beside it; the watch link in a narrow one with the menu over it.
    const control = await open(urls.control, { width: 1100, height: 700 });
    // On a screen with two pixels for each of the page's.
    const watch = await open(urls.watch, { width: 800, height: 700 }, await browser.newContext({ deviceScaleFactor: 2 }));
    await watch.click("#menuBtn");
    if (!await watch.evaluate(() => document.body.classList.contains("menu-open"))) fails.push("the narrow window's menu didn't open");
    // A: both pages follow a long reply while it streams, not only at its end.
    const A = n + "A", B = n + "B", C = n + "C";
    await send(control, "Stream " + A);
    await waitReply(control, A, 1, timeout);
    const [sc, sw] = await Promise.all([sample(control, A, 1e9, timeout), sample(watch, A, 1e9, timeout)]);
    fails.push(...judgePinned(sc, "control, reply " + A), ...judgePinned(sw, "watch, reply " + A));
    for (const [p, w] of [[control, "control"], [watch, "watch"]]) {
      const f = await p.evaluate(followFacts, A);
      if (!f.done || f.gap > 2 || !f.lastSeen) fails.push(w + ": not at the end of reply " + A + " once it ended (gap " + f.gap + ")");
    }
    // B again: real slanted wheels while it streams, each from the end: the page's, and the menu's, which leaves the page alone.
    const slanted = async () => {
      for (const [times, dx, dy] of [[4, 12, -10], [3, 60, -50], [1, 130, -120]]) for (const over of ["page", "menu"]) {
        await control.keyboard.press("End");
        await control.waitForTimeout(300);
        const at = await control.evaluate(() => { const b = document.getElementById("menu").getBoundingClientRect(); return [b.left + b.width / 2, b.bottom - 60]; });
        await control.mouse.move(...(over === "page" ? [600, 300] : at));
        for (let i = 0; i < times; i++) await control.mouse.wheel(dx, dy);
        await control.waitForTimeout(900);
        const f = await control.evaluate(followFacts, B), what = times + " wheels of " + dx + ", " + dy + " over the " + over;
        if (f.done) fails.push(what + ": the reply ended before the check (make it longer)");
        if (over === "page" ? f.gap < 60 : f.gap > 80) fails.push("control, " + what + (over === "page" ? ": the reader is taken back" : ": the page isn't followed any more") + ", gap " + f.gap);
      }
    };
    // B: the control link's reader wheels up, the watch link's presses PageUp; each page stays put while the reply grows.
    await control.waitForTimeout(500);
    await send(control, "Stream " + B);
    await waitReply(control, B, 15, timeout);
    await control.mouse.move(600, 300);
    await watch.evaluate(() => document.activeElement && document.activeElement.blur());
    const [wc, ww] = await Promise.all([
      stopsFollowing(control, B, () => control.mouse.wheel(0, -600), "control, wheel up"),
      stopsFollowing(watch, B, () => watch.keyboard.press("PageUp"), "watch, PageUp"),
    ]);
    fails.push(...wc.fails, ...ww.fails);
    if (!wc.jump) fails.push("control: no Jump to latest in view after scrolling up while the reply grew");
    if (!ww.jump) fails.push("watch: no Jump to latest in view after scrolling up while the reply grew");
    // The control link's reader Tabs to the button and presses Enter; the watch link's presses End. Both follow again.
    await control.focus("#jumpBtn");
    await control.keyboard.press("Enter");
    await watch.keyboard.press("End");
    const [rc, rw] = await Promise.all([sample(control, B, 1e9, timeout, 15), sample(watch, B, 1e9, timeout, 15)]);
    fails.push(...judgePinned(rc, "control, after Jump to latest"), ...judgePinned(rw, "watch, after End"));
    for (const [p, w] of [[control, "control"], [watch, "watch"]]) {
      const f = await p.evaluate(followFacts, B);
      if (f.jump) fails.push(w + ": the jump button still shows once following again");
    }
    await control.evaluate(() => document.activeElement && document.activeElement.blur());
    await slanted();
    // B is long, so that there are enough samples however slow the machine is.
    await control.evaluate(() => { if (!document.getElementById("stopBtn").disabled) document.getElementById("stopBtn").click(); });
    // The turn's end still draws the reply once more, and lines that come above what one reads move the page too.
    await named("the end of the turn", control.waitForFunction(() => document.getElementById("busy").textContent === "idle", null, { timeout: timeout * 1000 }));
    await control.waitForTimeout(1000);
    for (const [p, w] of [[control, "control"], [watch, "watch"]]) {
      fails.push(...(await p.evaluate(followOrder)).map(x => w + ", " + x));
      const size = p.viewportSize();
      // A wheel in Settings moves neither the page behind it nor what it follows.
      if (w === "control") {
        await p.click("#settingsBtn");
        const y = await p.evaluate(() => scrollY), box = await p.locator("#settings h2").boundingBox();
        await p.mouse.move(box.x + 10, box.y + 5);
        await p.mouse.wheel(0, -300);
        await p.waitForTimeout(700);
        const moved = await p.evaluate(y => scrollY - y, y);
        if (moved) fails.push("a wheel in Settings scrolls the page behind it by " + moved + " px");
        await p.click("#settingsClose");
      }
      // Each new size is there once the page says so and has drawn it.
      const resize = async (width, height) => {
        await p.setViewportSize({ width, height });
        await named("a window of " + width + "x" + height, p.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height], { timeout: timeout * 1000 }));
        await p.evaluate(async () => { for (let i = 0; i < 2; i++) await new Promise(r => requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); })); });
      };
      const lines = (n, first) => p.evaluate(async ([n, first]) => {
        const painted = () => new Promise(r => requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); }));
        if (first) { scrollBy({ top: first, behavior: "instant" }); await painted(); }
        for (let i = 0; i < n; i++) { const d = document.createElement("div"); d.className = "grown"; d.textContent = "A line more."; document.getElementById("log").appendChild(d); await painted(); }
        await painted();
        const gap = Math.round(document.scrollingElement.scrollHeight - innerHeight - scrollY);
        document.querySelectorAll(".grown").forEach(e => e.remove());
        document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
        await painted();
        return gap;
      }, [n, first]);
      // What scrolls inside a panel keeps the wheel: a process's output, up, down and sideways; and Settings themselves in a low window.
      if (w === "control") {
        const at = await p.evaluate(() => {
          const d = document.createElement("details"), pre = document.createElement("pre"), procs = document.getElementById("pProcs");
          procs.dataset.was = procs.open ? "open" : "";
          procs.open = d.open = true;
          d.id = "grownProc";
          d.className = "proc";
          pre.textContent = Array.from({ length: 80 }, (_, i) => "Line " + (i + 1) + " of the output: " + "long ".repeat(40)).join("\n");
          d.appendChild(pre);
          procs.appendChild(d);
          pre.scrollIntoView({ block: "center" });
          const b = pre.getBoundingClientRect();
          return [b.left + b.width / 2, b.top + b.height / 2];
        });
        await p.waitForTimeout(200);
        await p.mouse.move(...at);
        const place = () => p.evaluate(() => { const e = document.querySelector("#grownProc pre"); return [e.scrollTop, e.scrollLeft, scrollY, document.getElementById("menu").scrollTop].map(Math.round); });
        // The last one leaves it at the top, with room to the sides only.
        for (const [what, dx, dy, shift] of [["down", 0, 120], ["up", 0, -60], ["sideways", 90, 0], ["sideways and a little down", 60, 10], ["sideways with Shift", 0, 50, true], ["slanted", -40, -30]]) {
          const from = await place();
          if (shift) await p.keyboard.down("Shift");
          await p.mouse.wheel(dx, dy);
          if (shift) await p.keyboard.up("Shift");
          await p.waitForTimeout(600);
          const to = await place(), by = to.map((v, i) => v - from[i]);
          const right = shift ? by[0] !== 0 || by[1] !== 0 : dx ? Math.sign(by[1]) === Math.sign(dx) : Math.sign(by[0]) === Math.sign(dy);
          if (!right || by[2] || by[3]) fails.push("a wheel " + what + " in a process's output moves it by " + by.slice(0, 2).join(", ") + ", the page by " + by[2] + " and the menu by " + by[3]);
        }
        await p.evaluate(() => { document.getElementById("grownProc").remove(); const e = document.getElementById("pProcs"); e.open = e.dataset.was === "open"; delete e.dataset.was; });
        await resize(size.width, 420);
        await p.click("#settingsBtn");
        const box = await p.locator("#settings h2").boundingBox();
        await p.mouse.move(box.x + 10, box.y + 5);
        const top = async dy => { await p.mouse.wheel(0, dy); await p.waitForTimeout(500); return p.evaluate(() => document.querySelector(".settings-box").scrollTop); };
        const down = await top(150), up = await top(-60);
        if (!(down > 50 && up < down)) fails.push("Settings in a low window don't scroll by wheel: " + down + ", " + up);
        await p.click("#settingsClose");
        await resize(size.width, size.height);
      }
      // A wheel over the menu and the plugins with nothing to scroll there: the page stays, and is followed.
      if (w === "control") for (const id of ["menu", "plugins"]) {
        const box = await p.evaluate(id => { const e = document.getElementById(id), b = e.getBoundingClientRect(); return b.width && e.scrollHeight <= e.clientHeight ? [b.left + b.width / 2, b.bottom - 60] : null; }, id);
        if (!box) { fails.push("the " + id + " can't be tried: hidden, or it scrolls"); continue; }
        await lines(0);
        const y = await p.evaluate(() => scrollY);
        await p.mouse.move(...box);
        await p.mouse.wheel(0, -300);
        await p.mouse.wheel(130, -120);
        await p.waitForTimeout(700);
        const by = await p.evaluate(y => scrollY - y, y);
        if (by) fails.push("a wheel over the " + id + " scrolls the page by " + by + " px");
        const left = await lines(3);
        if (left > 2) fails.push("a wheel over the " + id + " ends following, gap " + left);
      }
      // The window gets taller between a wheel and its scroll: the reader's way up holds.
      await resize(size.width, 600);
      await lines(0);
      await p.evaluate(() => { document.body.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -200 })); });
      await resize(size.width, 640);
      const held = await lines(6);
      if (held < 100) fails.push(w + ": a window that gets taller between a wheel and its scroll follows again, gap " + held);
      // A wider window makes the page shorter and puts the reader at its end: that is no way back.
      await resize(420, 640);
      await lines(0);
      await p.evaluate(() => scrollBy({ top: -30, behavior: "instant" }));
      await p.waitForTimeout(200);
      await resize(size.width, 640);
      const wider = await lines(6);
      if (wider < 100) fails.push(w + ": a wider window takes the reader back, gap " + wider);
      // A small way up, then a taller window, as when a phone's keyboard closes: the end is in sight again, and followed.
      await resize(size.width, 600);
      await p.evaluate(() => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
        document.body.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -60 })); scrollBy({ top: -60, behavior: "instant" }); });
      // The page hears of the way up before the window changes.
      await p.evaluate(async () => { for (let i = 0; i < 3; i++) await new Promise(r => requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); })); });
      await resize(size.width, 900);
      const left = await p.evaluate(async () => {
        for (let i = 0; i < 8; i++) { const d = document.createElement("div"); d.className = "grown"; d.textContent = "A line more."; document.getElementById("log").appendChild(d); await new Promise(r => setTimeout(r, 40)); }
        for (let i = 0; i < 2; i++) await new Promise(r => requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); }));
        const gap = Math.round(document.scrollingElement.scrollHeight - innerHeight - scrollY);
        document.querySelectorAll(".grown").forEach(e => e.remove());
        document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
        return gap;
      });
      if (left > 2) fails.push(w + ": after a small way up and a taller window the end isn't followed, gap " + left);
      for (const height of [500, size.height]) {
        await resize(size.width, height);
        const f = await p.evaluate(followFacts, B);
        if (f.gap > 2) fails.push(w + ": in a window of " + height + " px the end isn't in sight, gap " + f.gap);
      }
    }
    // C: the jump button's looks, in a dark and a light theme, judged first (WebKit's screenshot trips the CSP).
    await control.waitForTimeout(500);
    await send(control, "Stream " + C);
    await waitReply(control, C, 10, timeout);
    await control.mouse.move(600, 300);
    await control.mouse.wheel(0, -500);
    await named("the jump button", control.waitForFunction(() => !document.getElementById("jump").classList.contains("hidden"), null, { timeout: timeout * 1000 }));
    for (const p of [control, watch]) for (const v of await p.evaluate(() => window.__cspViolations || [])) fails.push("CSP violation: " + v);
    const judged = [...fails];
    const shots = [];
    for (const theme of ["dracula", "solarized-light"]) {
      await pickSetting(control, "#theme", theme);
      const shot = path.join(out, "follow-" + name + "-" + theme + "-" + os.platform() + ".png");
      await control.screenshot({ path: shot });
      shots.push(shot);
    }
    await pickSetting(control, "#theme", "");
    // C is long, so that there is something new after the wheel however slow the browser is; the next browser wants a session at rest.
    await control.evaluate(() => { if (!document.getElementById("stopBtn").disabled) document.getElementById("stopBtn").click(); });
    await named("the end of reply " + C, control.waitForFunction(() => document.getElementById("busy").textContent === "idle", null, { timeout: timeout * 1000 }));
    return { version: browser.version(), fails: judged, shots };
  } finally {
    await browser.close();
  }
}

// Spec 226: Stop on the page keeps the queued message, which goes next.
async function checkStop(pw, name, url, timeout) {
  const fails = [];
  const browser = await pw[name].launch();
  try {
    const page = await browser.newPage();
    page.on("pageerror", e => fails.push("page error: " + e.message));
    await page.goto(url);
    await page.waitForFunction(() => document.getElementById("status")?.textContent === "live", null, { timeout: timeout * 1000 });
    await send(page, "Stream S");
    await waitReply(page, "S", 3, timeout);
    await send(page, "The queued one");
    await page.waitForTimeout(500);
    await page.click("#stopBtn");
    await page.waitForFunction(() => [...document.querySelectorAll(".reply .md")].some(m => m.textContent.includes("Answer to the queued one.")),
      null, { timeout: timeout * 1000 });
    if ((await page.evaluate(followFacts, "S")).done) fails.push("Stop didn't end the streaming reply");
    return { version: browser.version(), fails };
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

// Spec 145: a live session for dictation: a stand-in whisper-cli on PATH that names as many words as the audio it is given
// lasts (two a second, from a fixed list, into the -of file as whisper-cli does), a model file of the right size, and a
// fake microphone: chromium plays a WAV of tone bursts with pauses, firefox its own constant tone.
const DICT_WORDS = "alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec romeo sierra tango";
function dictationSetup(tmp) {
  const bin = path.join(tmp, "bin-dictation");
  fs.mkdirSync(bin);
  const stand = path.join(bin, "whisper-cli");
  fs.writeFileSync(stand, "#!/bin/sh\n# Stand-in whisper-cli for viewer-check (spec 145).\nwav=\nout=\n"
    + "while [ $# -gt 0 ]; do case \"$1\" in -f) wav=$2; shift;; -of) out=$2; shift;; esac; shift; done\n"
    + "bytes=$(wc -c < \"$wav\")\nn=$(( (bytes - 44) / 16000 ))\n[ \"$n\" -lt 1 ] && n=1\n[ \"$n\" -gt 20 ] && n=20\n"
    + "echo 'whisper_init_from_file: loading model' >&2\n"
    + "text=$(echo '" + DICT_WORDS + "' | cut -d ' ' -f 1-$n)\necho \"$text\" > \"$out.txt\"\necho \" $text\"\n");
  fs.chmodSync(stand, 0o755);
  // 16-bit mono 48 kHz: 2.5 s of a warbling tone, then 1.2 s of silence, twice; chromium loops it.
  const rate = 48000;
  const parts = [[2.5, true], [1.2, false], [2.5, true], [1.2, false]];
  const n = parts.reduce((s, p) => s + Math.round(p[0] * rate), 0);
  const wav = Buffer.alloc(44 + n * 2);
  wav.write("RIFF", 0); wav.writeUInt32LE(36 + n * 2, 4); wav.write("WAVE", 8); wav.write("fmt ", 12);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(n * 2, 40);
  let at = 0;
  for (const [secs, loud] of parts) {
    const m = Math.round(secs * rate);
    for (let i = 0; i < m; i++) {
      const t = i / rate;
      const v = loud ? 0.45 * Math.sin(2 * Math.PI * (220 + 80 * Math.sin(2 * Math.PI * 3 * t)) * t) : 0;
      wav.writeInt16LE(Math.round(v * 32767), 44 + 2 * (at + i));
    }
    at += m;
  }
  const wavPath = path.join(tmp, "speech.wav");
  fs.writeFileSync(wavPath, wav);
  return { bin, wavPath, setup(home) {
    const models = path.join(home, ".cache", "jharness", "models");
    fs.mkdirSync(models, { recursive: true });
    const fd = fs.openSync(path.join(models, "ggml-base.en.bin"), "w");
    fs.ftruncateSync(fd, 147964211);
    fs.closeSync(fd);
  } };
}

async function launchWithMic(pw, name, wavPath) {
  if (name === "chromium") {
    return pw.chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
      "--use-file-for-fake-audio-capture=" + wavPath, "--autoplay-policy=no-user-gesture-required"] });
  }
  if (name === "firefox") {
    return pw.firefox.launch({ firefoxUserPrefs: { "media.navigator.streams.fake": true, "media.navigator.permission.disabled": true,
      "media.autoplay.default": 0 } });
  }
  return pw[name].launch();
}

// Runs in the page: the strip and the message box.
function dictFacts() {
  const strip = document.getElementById("dictation");
  const msg = document.getElementById("message");
  return { shown: !strip.classList.contains("hidden"), cls: strip.className, state: document.getElementById("dictState").textContent,
    final: document.getElementById("dictFinal").textContent, draft: document.getElementById("dictDraft").textContent,
    value: msg.value, mic: document.getElementById("micBtn").className, micName: document.getElementById("micBtn").ariaLabel || "",
    time: document.getElementById("micTime").textContent, prompts: document.querySelectorAll("#log .prompt").length,
    draftColor: getComputedStyle(document.getElementById("dictDraft")).color, finalColor: getComputedStyle(document.getElementById("dictFinal")).color };
}

// Samples the strip until want(f) or the time runs out; returns every sample.
async function watchStrip(page, want, ms) {
  const seen = [];
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const f = await page.evaluate(dictFacts);
    seen.push(f);
    if (want(f, seen)) break;
    await page.waitForTimeout(200);
  }
  return seen;
}

async function checkDictation(pw, name, url, out, timeout, wavPath, screen) {
  const fails = [];
  const notes = [];
  const browser = await launchWithMic(pw, name, wavPath);
  try {
    const context = await browser.newContext({ viewport: { width: 1100, height: 900 } });
    if (name === "chromium") await context.grantPermissions(["microphone"]).catch(() => {});
    const page = await context.newPage();
    await page.addInitScript(CSP_WATCH);
    page.on("console", m => { if (consoleError(m)) fails.push("console error: " + m.text()); });
    page.on("pageerror", e => fails.push("page error: " + e.message));
    page.on("response", r => {
      // A refused dictation request says why in the strip; only the page's own files count here.
      if (r.status() >= 400 && !isReopen(r) && !new URL(r.url()).pathname.startsWith("/control/dictation")) fails.push(r.status() + " for " + new URL(r.url()).pathname);
    });
    await page.goto(url);
    await page.waitForFunction(() => document.getElementById("status")?.textContent === "live", null, { timeout: timeout * 1000 });
    const name0 = await page.evaluate(() => document.getElementById("micBtn").ariaLabel || "");
    if (!/^Dictate \(.+\)$/.test(name0)) fails.push("the microphone button's name is " + JSON.stringify(name0));

    // Spec 174: the key field is in the Settings panel, not the menu.
    if (await page.evaluate(() => !!document.querySelector("#menu #dictKey") || !document.querySelector("#setDictation #dictKey"))) {
      fails.push("the dictation key's field isn't in Settings' Dictation section");
    }
    await page.click("#settingsBtn");
    // The key field refuses browser-reserved, editing and bare keys, and takes a good one.
    await page.click("#dictKey");
    // As on macOS, where Safari and WebKit don't focus a clicked button: the keys go to the page, not the field.
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
    // Keys a browser would act on itself (Ctrl+W, Ctrl+T) aren't pressed here; the unit tests refuse those.
    const refusedKeys = ["Control+Enter", "Control+KeyA", "Control+KeyV", "Control+KeyE", "Control+KeyK", "KeyD", "Shift+KeyX", "Control+ArrowUp", "Alt+Enter"];
    for (const k of refusedKeys) {
      await page.keyboard.press(k);
      const m = await page.evaluate(() => [document.getElementById("dictKeyMsg").textContent, document.getElementById("dictKeyMsg").className]);
      if (!m[0].includes("can't be used") || !m[1].includes("bad")) fails.push("the key field didn't refuse " + k + ": " + m[0]);
    }
    await page.keyboard.press("Alt+Shift+KeyK");
    const kept = await page.evaluate(() => [localStorage.getItem("jharness.dictationKey"), document.getElementById("dictKey").textContent]);
    if (kept[0] !== "Alt+Shift+K" || kept[1] !== "Alt+Shift+K") fails.push("the key field didn't take Alt+Shift+K: " + kept.join(", "));
    if (!pageFine(await page.evaluate(() => location.href), url)) fails.push("a refused key left the page");
    // Esc while it takes keys keeps the key and the panel open; Close then closes it.
    await page.click("#dictKey");
    await page.keyboard.press("Escape");
    const esc0 = await page.evaluate(() => [document.getElementById("settings").open, document.getElementById("dictKeyMsg").textContent,
      document.getElementById("dictKey").textContent]);
    if (!esc0[0] || !/^Kept Alt\+Shift\+K/.test(esc0[1]) || esc0[2] !== "Alt+Shift+K") fails.push("Esc in the key field: " + JSON.stringify(esc0));
    await page.click("#settingsClose");

    // Tap the button: the strip shows a draft, then (chromium's pauses) final text, while it records.
    await page.fill("#message", "before after");
    await page.evaluate(() => { const m = document.getElementById("message"); m.focus(); m.setSelectionRange(7, 7); });
    await page.click("#micBtn");
    const first = await watchStrip(page, f => /bad/.test(f.cls) || f.draft || f.final, 12000);
    const last = first[first.length - 1];
    if (/bad/.test(last.cls)) {
      const why = last.state;
      // Playwright's WebKit has no fake microphone, and a headless Firefox on a machine without a sound device never
      // starts an AudioContext: both are said in the strip, and the audio part is skipped there.
      if ((name === "webkit" || name === "firefox") && /microphone|audio didn't start/.test(why)) {
        notes.push("audio skipped: " + why);
        await page.keyboard.press("Escape");
      } else {
        fails.push("dictation failed: " + why);
      }
    } else if (!last.draft && !last.final) {
      fails.push("no live text within 12 s: " + JSON.stringify(last));
    } else {
      if (!/recording/.test(last.mic) || !/^\d:\d\d$/.test(last.time)) fails.push("the button doesn't show recording and the time: " + last.mic + " " + last.time);
      if (!/^Stop dictating/.test(last.micName)) fails.push("the button's name while recording: " + last.micName);
      if (last.draft && last.draftColor === last.finalColor) fails.push("the draft isn't dimmed");
      if (name === "chromium") {
        const fin = await watchStrip(page, f => f.final, 12000);
        const f = fin[fin.length - 1];
        if (!f.final) fails.push("no final text at a pause within 12 s: " + JSON.stringify(f));
        else if (!/^[a-z ]+$/.test(f.final)) fails.push("odd final text: " + f.final);
        // Screenshots of the strip with live text in a dark and a light theme.
        for (const theme of ["dracula", "solarized-light"]) {
          await pickSetting(page, "#theme", theme);
          const shot = path.join(out, "dictation-" + name + "-" + theme + "-" + os.platform() + ".png");
          await page.locator("#control").screenshot({ path: shot });
          notes.push(shot);
        }
        await pickSetting(page, "#theme", "");
      }
      // Stop: one last pass, then the text goes in at the cursor; nothing is sent.
      await page.click("#micBtn");
      const done = await watchStrip(page, f => !f.shown || /bad/.test(f.cls), 20000);
      const d = done[done.length - 1];
      if (d.shown) fails.push("stop didn't insert the text: " + d.state);
      else if (!/^before [a-z]+( [a-z]+)* after$/.test(d.value)) fails.push("not inserted at the cursor: " + JSON.stringify(d.value));
      if (d.prompts) fails.push("something was sent: " + d.prompts + " prompts in the log");
      if (screen().includes("> before")) fails.push("the terminal got a message");

      // Esc discards: the strip goes and the message box stays as it was.
      await page.fill("#message", "keep");
      await page.click("#micBtn");
      await watchStrip(page, f => f.draft || f.final || /bad/.test(f.cls), 12000);
      await page.keyboard.press("Escape");
      const esc = await page.evaluate(dictFacts);
      if (esc.shown || esc.value !== "keep" || /recording/.test(esc.mic)) fails.push("Esc didn't discard: " + JSON.stringify([esc.shown, esc.value, esc.mic]));

      // The key: held, it talks until released, then inserts.
      await page.fill("#message", "");
      await page.keyboard.down("Alt");
      await page.keyboard.down("Shift");
      await page.keyboard.down("KeyK");
      const held = await watchStrip(page, f => f.draft || f.final || /bad/.test(f.cls), 12000);
      await page.keyboard.up("KeyK");
      await page.keyboard.up("Shift");
      await page.keyboard.up("Alt");
      if (!held[held.length - 1].draft && !held[held.length - 1].final) fails.push("holding the key showed no live text");
      const after = await watchStrip(page, f => !f.shown, 20000);
      const a = after[after.length - 1];
      if (a.shown || !/^[a-z]+( [a-z]+)*$/.test(a.value)) fails.push("releasing the key didn't insert the text: " + JSON.stringify([a.state, a.value]));
    }
    // Default, then (spec 174) Reset to defaults puts a taken key back too.
    await page.click("#settingsBtn");
    await page.click("#dictKey");
    await page.click(".dict-key-reset");
    const def = await page.evaluate(() => document.getElementById("dictKey").textContent);
    await page.click("#dictKey");
    await page.keyboard.press("Alt+Shift+KeyK");
    await page.click("#resetPrefs");
    const reset = await page.evaluate(() => [localStorage.getItem("jharness.dictationKey"), document.getElementById("dictKey").textContent,
      document.getElementById("micBtn").ariaLabel]);
    if (reset[0] !== null || reset[1] !== def || reset[2] !== "Dictate (" + def + ")") fails.push("Reset to defaults left the key: " + JSON.stringify(reset));
    await page.click("#settingsClose");
    const csp = await page.evaluate(() => window.__cspViolations || []);
    for (const v of csp) fails.push("CSP violation: " + v);
    return { version: browser.version(), fails, shots: notes };
  } finally {
    await browser.close();
  }
}

// Spec 174: runs in the page: the menu's shown sections, the open ones, what the menu shows as text (closed sections show
// only their titles) and what the browser stores.
function menuFacts() {
  const menu = document.getElementById("menu");
  const secs = [...menu.querySelectorAll(":scope > details[data-section]")].filter(d => d.getClientRects().length);
  const shown = menu.getClientRects().length > 0;
  return {
    shown,
    titles: secs.map(d => d.querySelector("summary").firstChild.textContent.trim()),
    open: secs.filter(d => d.open).map(d => d.dataset.section),
    text: shown ? menu.innerText.split("\n").map(t => t.trim()).filter(Boolean) : [],
    controls: [...menu.querySelectorAll("select, input, button")].filter(e => !e.closest("summary") && e.checkVisibility && e.checkVisibility()).length,
    stored: localStorage.getItem("jharness.sections"),
    busy: document.getElementById("busy").textContent,
    busyInHeader: !!document.querySelector("header #meta #busy"),
    active: document.activeElement ? (document.activeElement.closest("details") || {}).id + ":" + document.activeElement.tagName : "",
    csp: window.__cspViolations || [],
  };
}

const MENU_TITLES = ["View", "Session", "Agents", "Todos", "Commands", "Processes"];

async function checkMenu(pw, name, urls, out, timeout) {
  const fails = [];
  const shots = [];
  const browser = await pw[name].launch();
  try {
    const ctx = await browser.newContext({ viewport: { width: 1100, height: 800 } });
    const open = async url => {
      const page = await ctx.newPage();
      await page.addInitScript(CSP_WATCH);
      page.on("console", m => { if (consoleError(m)) fails.push("console error: " + m.text()); });
      page.on("pageerror", e => fails.push("page error: " + e.message));
      page.on("response", r => { if (r.status() >= 400 && !isReopen(r)) fails.push(r.status() + " for " + new URL(r.url()).pathname); });
      await page.goto(url);
      await page.waitForFunction(() => document.getElementById("status")?.textContent === "live", null, { timeout: timeout * 1000 });
      return page;
    };
    const page = await open(urls.control);
    await page.waitForFunction(() => document.getElementById("busy").textContent === "idle", null, { timeout: timeout * 1000 });
    const facts = () => page.evaluate(menuFacts);
    const closedOnly = (f, what) => {
      if (f.titles.join() !== MENU_TITLES.join()) fails.push(what + ": the sections are " + f.titles.join(","));
      if (f.open.length) fails.push(what + ": open " + f.open.join(","));
      if (f.text.join() !== MENU_TITLES.join()) fails.push(what + ": the menu shows " + JSON.stringify(f.text));
      if (f.controls) fails.push(what + ": " + f.controls + " controls shown");
    };
    // First load: only the titles; working or idle in the header.
    let f = await facts();
    closedOnly(f, "first load");
    if (f.stored !== null) fails.push("first load: jharness.sections is " + f.stored);
    if (!f.busyInHeader || f.busy !== "idle") fails.push("the header doesn't say idle: " + JSON.stringify([f.busyInHeader, f.busy]));
    if (await page.getByRole("button", { name: "Settings", exact: true }).count() !== 1) fails.push("no single button named Settings");
    // The keyboard: Tab goes from title to title while they're closed; Enter and Space open them.
    await page.focus("#pView > summary");
    await page.keyboard.press("Tab");
    if ((await facts()).active !== "pSession:SUMMARY") fails.push("Tab from View's title went to " + (await facts()).active);
    await page.focus("#pView > summary");
    await page.keyboard.press("Enter");
    await page.focus("#pSession > summary");
    await page.keyboard.press("Space");
    await page.click("#pAgents > summary");
    await page.waitForTimeout(100);
    f = await facts();
    if (f.open.join() !== "view,session,agents") fails.push("Enter, Space and a click opened " + f.open.join(","));
    if (JSON.stringify(JSON.parse(f.stored || "[]")) !== JSON.stringify(["view", "session", "agents"])) fails.push("stored " + f.stored);
    if (!f.text.includes("Mode") || !f.text.includes("No subagents yet.")) fails.push("open sections don't show their content: " + JSON.stringify(f.text));
    // A click on an open title closes it, and that is remembered too.
    await page.click("#pAgents > summary");
    await page.waitForTimeout(100);
    if ((await facts()).open.join() !== "view,session") fails.push("closing Agents left " + (await facts()).open.join(","));
    await page.reload();
    await page.waitForFunction(() => document.getElementById("status")?.textContent === "live", null, { timeout: timeout * 1000 });
    f = await facts();
    if (f.open.join() !== "view,session") fails.push("after a reload open: " + f.open.join(","));
    // Everything open, at Largest, in a 390 px window with the menu over the page: nothing overflows.
    for (const id of ["pAgents", "pTodos", "pCmds", "pProcs"]) await openSection(page, id);
    await pickSetting(page, "#size", "largest");
    await page.setViewportSize({ width: 390, height: 800 });
    await page.click("#menuBtn");
    await page.waitForTimeout(200);
    fails.push(...(await page.evaluate(fitFacts)).map(x => "390 px, Largest, all open: " + x));
    const menuBox = await page.evaluate(() => { const r = document.getElementById("menu").getBoundingClientRect(); return [r.left, r.right]; });
    if (menuBox[0] < 0 || menuBox[1] > 391) fails.push("390 px: the menu is at " + menuBox.join(".."));
    await page.click("#menuBtn");
    await page.setViewportSize({ width: 1100, height: 800 });
    // Reset to defaults closes them all, stored too, and after a reload.
    await page.click("#settingsBtn");
    await page.click("#resetPrefs");
    await page.click("#settingsClose");
    await page.waitForTimeout(100);
    f = await facts();
    closedOnly(f, "after Reset to defaults");
    if (f.stored !== null) fails.push("Reset to defaults left jharness.sections " + f.stored);
    await page.reload();
    await page.waitForFunction(() => document.getElementById("status")?.textContent === "live", null, { timeout: timeout * 1000 });
    closedOnly(await facts(), "after Reset and a reload");
    // The watch link: only View, closed; no working or idle.
    const watch = await open(urls.watch);
    const w = await watch.evaluate(menuFacts);
    if (w.titles.join() !== "View" || w.open.length || w.text.join() !== "View" || w.controls) fails.push("watch link: " + JSON.stringify(w));
    if (w.busy) fails.push("watch link: the header says " + w.busy);
    await openSection(watch, "pView");
    if (!(await watch.evaluate(menuFacts)).text.some(t => t.startsWith("Events"))) fails.push("watch link: View doesn't open");
    await watch.click("#pView > summary");
    for (const p of [page, watch]) for (const v of await p.evaluate(() => window.__cspViolations || [])) fails.push("CSP violation: " + v);
    // Screenshots add a style WebKit's CSP refuses; the checks end before them. The page's top left: the header with the
    // gear, and the menu closed, then open.
    const judged = [...new Set(fails)];
    for (const state of ["closed", "open"]) {
      if (state === "open") for (const id of ["pView", "pSession", "pAgents", "pTodos", "pCmds", "pProcs"]) await openSection(page, id);
      for (const theme of ["dracula", "solarized-light"]) {
        await pickSetting(page, "#theme", theme);
        const shot = path.join(out, "menu-" + name + "-" + state + "-" + theme + "-" + os.platform() + ".png");
        await page.screenshot({ path: shot, caret: "initial" });
        shots.push(shot);
      }
    }
    await pickSetting(page, "#theme", "");
    return { version: browser.version(), fails: judged, shots };
  } finally {
    await browser.close();
  }
}

function pageFine(href, url) {
  return new URL(href).pathname === new URL(url).pathname;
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

// The real Safari through safaridriver's WebDriver endpoint: one started here on a free port, or with existing (from
// --safaridriver-url) the one already listening there, which is neither started nor stopped.
async function withSafari(url, shot, timeout, existing) {
  let driver = null;
  let driverErr = "";
  let base = existing;
  if (!existing) {
    const which = spawnSync("which", ["safaridriver"], { encoding: "utf8" });
    if (which.status !== 0) {
      return { skipped: "no safaridriver (Safari on macOS only)" };
    }
    const port = await freePort();
    driver = spawn("safaridriver", ["-p", String(port)], { stdio: ["ignore", "pipe", "pipe"] });
    driver.stderr.on("data", d => { driverErr += d; });
    base = "http://127.0.0.1:" + port;
  }
  const call = async (method, p, body) => {
    const r = await fetch(base + p, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json();
    if (!r.ok) throw new Error((j.value && (j.value.message || j.value.error)) || ("HTTP " + r.status));
    return j.value;
  };
  let session = null;
  let version;
  try {
    let answered = false;
    for (let i = 0; i < 50 && !answered; i++) {
      try {
        await call("GET", "/status");
        answered = true;
      } catch {
        await new Promise(r => setTimeout(r, 100));
      }
    }
    if (!answered && existing) {
      return { setup: "no safaridriver answers at " + existing + "/status (--safaridriver-url)."
        + "\n  Start one there and keep it running, in the desktop session of the user Safari runs as: safaridriver -p "
        + (new URL(existing).port || "80") + "\n  (run `safaridriver --enable` once, and turn on Develop > \"Allow Remote Automation\" in Safari),"
        + " or leave out --safaridriver-url to have this script start its own." };
    }
    try {
      const v = await call("POST", "/session", { capabilities: { alwaysMatch: { browserName: "safari" } } });
      session = v.sessionId;
      version = (v.capabilities && v.capabilities.browserVersion) || "";
    } catch (e) {
      return { setup: "safaridriver couldn't start Safari: " + e.message + (driverErr ? " " + driverErr.trim() : "")
        + (existing ? "\n  The safaridriver at " + existing + " runs one session at a time; another check may be using it." : "")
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
    if (driver) driver.kill();
  }
}

/**
 * Removes a folder. A killed `jharness view` or session may still be writing its last file: that must not fail a passed run. Each try is from the start, as
 * Node's own retries only try the folder again, and not what has come into it since.
 */
async function removed(folder) {
  for (let left = 50; ; left--) {
    try { fs.rmSync(folder, { recursive: true, force: true }); return; }
    catch (e) { if (left === 0 || !["ENOTEMPTY", "EBUSY", "EPERM"].includes(e.code)) throw e; }
    await new Promise(r => setTimeout(r, 200));
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const want = check => !args.only || args.only.includes(check);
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
    for (const name of want("viewer") ? args.browsers : []) {
      const shot = path.join(args.out, "viewer-" + name + "-" + os.platform() + ".png");
      let r;
      try {
        r = name === "safari" ? await withSafari(url, shot, args.timeout, args.safaridriverUrl) : await withPlaywright(pw, name, url, shot, args.timeout);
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
    // Spec 139: the stream's todo list, from a replayed session of its own.
    const cardBrowsers = args.browsers.filter(b => PLAYWRIGHT_BROWSERS.includes(b));
    if (cardBrowsers.length && want("todos")) {
      let todoView = null;
      try {
        todoView = startView(args.bin, recordTodos(args.bin, tmp), args.timeout);
        const todoUrl = await todoView.url;
        for (const name of cardBrowsers) {
          let r;
          try {
            r = await checkTodos(pw, name, todoUrl, args.out, args.timeout);
          } catch (e) {
            r = { fails: [String(e.message).split("\n")[0]], shots: [] };
          }
          const ok = r.fails.length === 0;
          failed = failed || !ok;
          console.log("todos " + name + " " + (ok ? "pass" : "fail") + "  " + (r.version || "") + "  screenshots=" + r.shots.join(",")
            + (ok ? "" : "\n  " + r.fails.join("\n  ")));
        }
      } catch (e) {
        console.log("todos fail  " + String(e.message));
        failed = true;
      } finally {
        if (todoView) todoView.child.kill();
      }
    }
    // Spec 142: font, size and line spacing, on a view of its own of the first session (each page and reload is a viewer).
    if (cardBrowsers.length && want("text")) {
      let textView = null;
      try {
        textView = startView(args.bin, s, args.timeout);
        const textUrl = await textView.url;
        for (const name of cardBrowsers) {
          let r;
          try {
            r = await checkText(pw, name, textUrl, args.out, args.timeout);
          } catch (e) {
            r = { fails: [String(e.message).split("\n")[0]], shots: [] };
          }
          const ok = r.fails.length === 0;
          failed = failed || !ok;
          console.log("text " + name + " " + (ok ? "pass" : "fail") + "  " + (r.version || "") + "  screenshots=" + r.shots.join(",")
            + (ok ? "" : "\n  " + r.fails.join("\n  ")));
        }
      } catch (e) {
        console.log("text fail  " + String(e.message));
        failed = true;
      } finally {
        if (textView) textView.child.kill();
      }
    }
    // Spec 176: the Events select, on a view of its own of the first session's log without levels.
    if (cardBrowsers.length && want("events")) {
      let evView = null;
      try {
        evView = startView(args.bin, withoutLevels(s, tmp), args.timeout);
        const evUrl = await evView.url;
        for (const name of cardBrowsers) {
          let r;
          try {
            r = await checkEvents(pw, name, evUrl, args.out, args.timeout);
          } catch (e) {
            r = { fails: [String(e.message).split("\n")[0]] };
          }
          const ok = r.fails.length === 0;
          failed = failed || !ok;
          console.log("events " + name + " " + (ok ? "pass" : "fail") + "  " + (r.version || "") + (ok ? "" : "\n  " + r.fails.join("\n  ")));
        }
      } catch (e) {
        console.log("events fail  " + String(e.message));
        failed = true;
      } finally {
        if (evView) evView.child.kill();
      }
    }
    // Spec 146: the Settings panel, on a view of its own of the first session (each page and reload is a viewer).
    if (cardBrowsers.length && want("settings")) {
      let setView = null;
      try {
        setView = startView(args.bin, s, args.timeout);
        const setUrl = await setView.url;
        for (const name of cardBrowsers) {
          let r;
          try {
            r = await checkSettings(pw, name, setUrl, args.out, args.timeout);
          } catch (e) {
            r = { fails: [String(e.message).split("\n")[0]], shots: [] };
          }
          const ok = r.fails.length === 0;
          failed = failed || !ok;
          console.log("settings " + name + " " + (ok ? "pass" : "fail") + "  " + (r.version || "") + "  screenshots=" + r.shots.join(",")
            + (ok ? "" : "\n  " + r.fails.join("\n  ")));
        }
      } catch (e) {
        console.log("settings fail  " + String(e.message));
        failed = true;
      } finally {
        if (setView) setView.child.kill();
      }
    }
    // Spec 174: the menu's sections, on a live session's control and watch links.
    // A session per browser: each opens four pages, and a session takes 8 viewers.
    for (const name of want("menu") ? cardBrowsers : []) {
      const live = startLive(args.bin, tmp, args.timeout, "menu-" + name, [{ reply: "Nothing to do." }], null, null);
      try {
        let urls = null;
        try {
          urls = await live.urls;
        } catch (e) {
          console.log("menu " + name + " fail  " + String(e.message));
          failed = true;
        }
        if (urls) {
          let r;
          try {
            r = await checkMenu(pw, name, urls, args.out, args.timeout);
          } catch (e) {
            r = { fails: [String(e.message).split("\n")[0]], shots: [] };
          }
          const ok = r.fails.length === 0;
          failed = failed || !ok;
          console.log("menu " + name + " " + (ok ? "pass" : "fail") + "  " + (r.version || "") + "  screenshots=" + r.shots.join(",")
            + (ok ? "" : "\n  " + r.fails.join("\n  ")));
        }
      } finally {
        live.stop();
      }
    }
    // Spec 131: the agent cards, on a live session's control link.
    if (cardBrowsers.length && want("agents")) {
      const live = startLive(args.bin, tmp, args.timeout, "agents", AGENT_REPLIES.map(reply => ({ reply })), "go", "Started them.");
      try {
        let url = null;
        try {
          url = (await live.urls).control;
        } catch (e) {
          console.log("agents fail  " + String(e.message));
          failed = true;
        }
        for (const name of url ? cardBrowsers : []) {
          let r;
          try {
            r = await checkCards(pw, name, url, args.out, args.timeout, live.ws);
          } catch (e) {
            r = { fails: [String(e.message).split("\n")[0]], shots: [] };
          }
          const ok = r.fails.length === 0;
          failed = failed || !ok;
          console.log("agents " + name + " " + (ok ? "pass" : "fail") + "  " + (r.version || "") + "  screenshots=" + r.shots.join(",")
            + (ok ? "" : "\n  " + r.fails.join("\n  ")));
        }
      } finally {
        live.stop();
      }
    }
    // Spec 263: what main waits for, and the filter of the subagents.
    if (cardBrowsers.length && want("waits")) {
      const live = startLive(args.bin, tmp, args.timeout, "waits", WAITS_REPLIES, "go", "Started them.",
        { started: ws => fs.writeFileSync(path.join(ws, "started.txt"), "") });
      try {
        let url = null;
        try {
          url = (await live.urls).control;
        } catch (e) {
          console.log("waits fail  " + String(e.message));
          failed = true;
        }
        for (const [i, name] of (url ? cardBrowsers : []).entries()) {
          let r;
          try {
            r = await checkWaits(pw, name, url, args.out, args.timeout, i === cardBrowsers.length - 1);
          } catch (e) {
            r = { fails: [String(e.message).split("\n")[0]], shots: [] };
          }
          const ok = r.fails.length === 0;
          failed = failed || !ok;
          console.log("waits " + name + " " + (ok ? "pass" : "fail") + "  " + (r.version || "") + "  screenshots=" + r.shots.join(",")
            + (ok ? "" : "\n  " + r.fails.join("\n  ")));
        }
      } finally {
        live.stop();
      }
    }
    // Spec 196: the message box's To select and placeholder, on a live session with a custom agent's subagent.
    if (cardBrowsers.length && want("target")) {
      const live = startLive(args.bin, tmp, args.timeout, "target", TARGET_REPLIES.map(reply => ({ reply })), "go", "Started them.", {
        setup(home) {
          const dir = path.join(home, ".jharness", "agents", TARGET_AGENT);
          fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(path.join(dir, "agent.json"), JSON.stringify({ description: "reviews changes" }));
        },
      });
      try {
        let url = null;
        try {
          url = (await live.urls).control;
        } catch (e) {
          console.log("target fail  " + String(e.message));
          failed = true;
        }
        for (const name of url ? cardBrowsers : []) {
          let r;
          try {
            r = await checkTarget(pw, name, url, args.out, args.timeout);
          } catch (e) {
            r = { fails: [String(e.message).split("\n")[0]], shots: [] };
          }
          const ok = r.fails.length === 0;
          failed = failed || !ok;
          console.log("target " + name + " " + (ok ? "pass" : "fail") + "  " + (r.version || "") + "  screenshots=" + r.shots.join(",")
            + (ok ? "" : "\n  " + r.fails.join("\n  ")));
        }
      } finally {
        live.stop();
      }
    }
    // Spec 128: the plugins pane, on a live session's control link.
    if (cardBrowsers.length && want("plugins")) {
      const live = startLivePlugins(args.bin, tmp, args.timeout);
      try {
        let url = null;
        try {
          url = await live.url;
        } catch (e) {
          console.log("plugins fail  " + String(e.message));
          failed = true;
        }
        for (const name of url ? cardBrowsers : []) {
          let r;
          try {
            r = await checkPlugins(pw, name, url, args.out, args.timeout, live.screen, name === cardBrowsers[cardBrowsers.length - 1]);
          } catch (e) {
            r = { fails: [String(e.message).split("\n")[0]], shots: [] };
          }
          const ok = r.fails.length === 0;
          failed = failed || !ok;
          console.log("plugins " + name + " " + (ok ? "pass" : "fail") + "  " + (r.version || "") + "  screenshots=" + r.shots.join(",")
            + (ok ? "" : "\n  " + r.fails.join("\n  ")));
        }
      } finally {
        live.stop();
      }
    }
    // Spec 179: the plugins pane with no plugin loaded, a session of its own per browser (a click loads the plugin for good).
    if (cardBrowsers.length && want("plugins-empty")) {
      for (const name of cardBrowsers) {
        const live = startLivePlugins(args.bin, tmp, args.timeout, true, "-empty-" + name);
        let r;
        try {
          const url = await live.url;
          r = await checkPluginsEmpty(pw, name, url, live.home, args.out, args.timeout, live.screen);
        } catch (e) {
          r = { fails: [String(e.message).split("\n")[0]], shots: [] };
        } finally {
          live.stop();
        }
        const ok = r.fails.length === 0;
        failed = failed || !ok;
        console.log("plugins-empty " + name + " " + (ok ? "pass" : "fail") + "  " + (r.version || "") + "  screenshots=" + r.shots.join(",")
          + (ok ? "" : "\n  " + r.fails.join("\n  ")));
      }
    }
    // Spec 133: the page follows a streamed reply, on a live session's watch and control links. A session for each browser: with the log of those before it a page
    // gets so long that WebKit stands still for seconds.
    for (const [i, name] of (want("follow") ? cardBrowsers : []).entries()) {
      const replies = [["A", 240], ["B", 900], ["C", 300]].map(([part, lines]) => ({ reply: streamedReply((i + 1) + part, lines), deltaMs: FOLLOW_PACE_MS }));
      const live = startLive(args.bin, tmp, args.timeout, "follow-" + (i + 1), replies, null, null);
      let r;
      try {
        r = await checkFollow(pw, name, await live.urls, i + 1, args.out, args.timeout);
      } catch (e) {
        r = { fails: [String(e.message).split("\n")[0]], shots: [] };
      } finally {
        live.stop();
      }
      const ok = r.fails.length === 0;
      failed = failed || !ok;
      console.log("follow " + name + " " + (ok ? "pass" : "fail") + "  " + (r.version || "") + "  screenshots=" + r.shots.join(",")
        + (ok ? "" : "\n  " + r.fails.join("\n  ")));
    }
    // Spec 261: the line that says which link it is, on both links of one session.
    if (cardBrowsers.length && want("note")) {
      const live = startLive(args.bin, tmp, args.timeout, "note", [{ reply: "See [the docs](https://example.com/docs).\n\n" + "A line.\n\n".repeat(120) + "Nothing to do." }], "go", "Nothing to do.", { folder: LONG_FOLDER });
      try {
        let urls = null;
        try {
          urls = await live.urls;
        } catch (e) {
          console.log("note fail  " + String(e.message));
          failed = true;
        }
        for (const name of urls ? cardBrowsers : []) {
          let r;
          try {
            r = await checkNote(pw, name, urls, args.out, args.timeout);
            r.fails.push(...await checkRightToLeft(pw, name, args.bin, tmp, args.timeout));
          } catch (e) {
            r = { fails: [String(e.message).split("\n")[0]], shots: [] };
          }
          const ok = r.fails.length === 0;
          failed = failed || !ok;
          console.log("note " + name + " " + (ok ? "pass" : "fail") + "  " + (r.version || "") + "  screenshots=" + r.shots.join(",")
            + (ok ? "" : "\n  " + r.fails.join("\n  ")));
        }
      } finally {
        live.stop();
      }
    }
    // Spec 263: the session ends while the page is open; a session per browser, as each ends its own.
    for (const name of want("ended") ? cardBrowsers : []) {
      const live = startLive(args.bin, tmp, args.timeout, "ended-" + name, ENDED_REPLIES, "go", "Started it.", { folder: LONG_FOLDER });
      let r;
      try {
        r = await checkEnded(pw, name, live, args.timeout);
      } catch (e) {
        r = { fails: [String(e.message).split("\n")[0]] };
      } finally {
        live.stop();
      }
      const ok = r.fails.length === 0;
      failed = failed || !ok;
      console.log("ended " + name + " " + (ok ? "pass" : "fail") + "  " + (r.version || "") + (ok ? "" : "\n  " + r.fails.join("\n  ")));
    }
    // Spec 226: Stop with a message queued; a session per browser, as each uses up its replies.
    for (const name of want("stop") ? cardBrowsers : []) {
      const live = startLive(args.bin, tmp, args.timeout, "stop-" + name,
        [{ reply: streamedReply("S", 400), deltaMs: FOLLOW_PACE_MS }, { reply: "Answer to the queued one." }], null, null);
      let r;
      try {
        r = await checkStop(pw, name, (await live.urls).control, args.timeout);
      } catch (e) {
        r = { fails: [String(e.message).split("\n")[0]] };
      } finally {
        live.stop();
      }
      const ok = r.fails.length === 0;
      failed = failed || !ok;
      console.log("stop " + name + " " + (ok ? "pass" : "fail") + "  " + (r.version || "") + (ok ? "" : "\n  " + r.fails.join("\n  ")));
    }
    // Spec 145: dictation on a live session's control link, with a fake microphone and a stand-in whisper-cli.
    if (cardBrowsers.length && want("dictation")) {
      const d = dictationSetup(tmp);
      const live = startLive(args.bin, tmp, args.timeout, "dictation", [{ reply: "Nothing to do." }], null, null,
        { setup: d.setup, env: ["PATH=" + d.bin + ":" + process.env.PATH] });
      try {
        let url = null;
        try {
          url = (await live.urls).control;
        } catch (e) {
          console.log("dictation fail  " + String(e.message));
          failed = true;
        }
        for (const name of url ? cardBrowsers : []) {
          let r;
          try {
            r = await checkDictation(pw, name, url, args.out, args.timeout, d.wavPath, live.screen);
          } catch (e) {
            r = { fails: [String(e.message).split("\n")[0]], shots: [] };
          }
          const ok = r.fails.length === 0;
          failed = failed || !ok;
          console.log("dictation " + name + " " + (ok ? "pass" : "fail") + "  " + (r.version || "") + "  " + r.shots.join(",")
            + (ok ? "" : "\n  " + r.fails.join("\n  ")));
        }
      } finally {
        live.stop();
      }
    }
    const missing = want("viewer") ? TERMINAL_EVENTS.filter(e => !new RegExp("  " + e.replace(".", "\\.") + "\\b").test(view.out())) : [];
    const ok = missing.length === 0;
    failed = failed || !ok;
    console.log("viewer terminal " + (ok ? "pass" : "fail") + "  jharness view printed " + (ok ? TERMINAL_EVENTS.join(", ") : "no " + missing.join(", ")));
  } catch (e) {
    console.log("viewer fail  " + e.message);
    failed = true;
  } finally {
    if (view) view.child.kill();
    await removed(tmp);
  }
  process.exit(failed ? 1 : 0);
}

main();
