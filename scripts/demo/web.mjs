#!/usr/bin/env node
// The Web UI take of the demo video (spec 208, D-237). Run by scripts/demo/make.sh, never on its own: make.sh prepares
// the clean setting, the project copy in /tmp/jharness-demo/shop and JHARNESS.
//
//   node scripts/demo/web.mjs OUT_DIR
//
// It starts JHarness in a tmux session of its own (through scripts/demo/clean-env.sh), runs /view there and opens the
// control link in Chromium at 960x600, recording only the page (no address bar, so the link's token never shows). On
// the page it types the prompt "fix the failing test" in the message box, answers the edit's question with Once, waits
// for the test to pass in the OS sandbox and the turn to end, shows Last diff, then Undo turn. It writes OUT_DIR/web-raw.webm,
// OUT_DIR/web-poster.png (the question) and OUT_DIR/web-take.json ({"start": seconds of page loading to cut}).
// Every wait has a time limit; exits 1 with the reason if one runs out.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const PROJECT = "/tmp/jharness-demo/shop";
const PROMPT = "fix the failing test";
const WIDTH = 960;
const HEIGHT = 600;
const TURN_LIMIT_MS = 240000;

function loadPlaywright() {
  const roots = [];
  if (process.env.PLAYWRIGHT_DIR) roots.push(path.dirname(process.env.PLAYWRIGHT_DIR));
  roots.push(process.cwd());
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

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function main() {
  const out = process.argv[2];
  if (!out) {
    console.error("usage: node scripts/demo/web.mjs OUT_DIR");
    process.exit(2);
  }
  if (!process.env.JHARNESS) {
    console.error("web.mjs: JHARNESS isn't set; run scripts/demo/make.sh");
    process.exit(2);
  }
  const pw = loadPlaywright();
  if (!pw) {
    console.error("web.mjs: Playwright not found (npm install -g playwright && npx playwright install chromium)");
    process.exit(2);
  }
  fs.mkdirSync(out, { recursive: true });

  const sock = "jharness-demo-" + process.pid;
  const name = "demo" + process.pid;
  const tmux = (...a) => spawnSync("tmux", ["-u", "-L", sock, "-f", "/dev/null", ...a], { encoding: "utf8" });
  const screen = () => tmux("capture-pane", "-p", "-J", "-t", "=" + name + ":").stdout || "";
  const waitScreen = async (text, ms) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (screen().includes(text)) return;
      await sleep(200);
    }
    throw new Error("the terminal never showed \"" + text + "\"");
  };

  let browser;
  try {
    const r = tmux("new-session", "-d", "-s", name, "-x", "160", "-y", "50", "-c", PROJECT,
      path.join(HERE, "clean-env.sh"), "sh", "-c", 'cd "$1" && exec "$JHARNESS" --no-plugins', "sh", PROJECT);
    if (r.status !== 0) throw new Error("tmux couldn't start the session: " + (r.stderr || r.error));
    await waitScreen("/help for commands", 60000);
    tmux("send-keys", "-t", "=" + name + ":", "/view", "Enter");
    await waitScreen("Control: http", 20000);
    const control = /Control: (http\S+)/.exec(screen())[1];

    browser = await pw.chromium.launch();
    const context = await browser.newContext({
      viewport: { width: WIDTH, height: HEIGHT },
      deviceScaleFactor: 1,
      colorScheme: "light",
      recordVideo: { dir: out, size: { width: WIDTH, height: HEIGHT } },
    });
    // The page's own per-browser choices: event details (as the terminal take's "ui.events"), the Session section open.
    await context.addInitScript(() => {
      localStorage.setItem("jharness.events", "details");
      localStorage.setItem("jharness.sections", JSON.stringify(["session"]));
    });
    const t0 = Date.now();
    const page = await context.newPage();
    page.on("dialog", d => d.accept());
    await page.goto(control);
    await page.locator("#message").waitFor({ state: "visible", timeout: 20000 });
    await page.getByText("live", { exact: true }).waitFor({ timeout: 20000 });
    const start = (Date.now() - t0) / 1000;
    await sleep(1500);

    await page.locator("#message").click();
    await page.locator("#message").pressSequentially(PROMPT, { delay: 60 });
    await sleep(700);
    await page.locator("#sendBtn").click();

    const question = page.locator("#questions").getByText(/editFile|writeFile/);
    await question.first().waitFor({ timeout: TURN_LIMIT_MS });
    await sleep(2500);
    await page.screenshot({ path: path.join(out, "web-poster.png") });
    await page.locator("#questions").getByRole("button", { name: "Once" }).first().click();

    await page.locator("#log").getByText(/npm exited 0/).first().waitFor({ timeout: TURN_LIMIT_MS });
    await page.locator("#stopBtn").and(page.locator(":disabled")).waitFor({ timeout: TURN_LIMIT_MS });
    await sleep(3500);

    await page.locator("#diffBtn").click();
    await page.locator("#diffOut").waitFor({ state: "visible", timeout: 20000 });
    await sleep(4000);

    await page.locator("#undoBtn").click();
    await page.getByText(/Undid turn 1/).first().waitFor({ timeout: 30000 });
    await sleep(3500);

    const video = page.video();
    await context.close();
    fs.renameSync(await video.path(), path.join(out, "web-raw.webm"));
    fs.writeFileSync(path.join(out, "web-take.json"), JSON.stringify({ start }) + "\n");
  } finally {
    if (browser) await browser.close();
    tmux("kill-server");
  }
}

main().catch(e => {
  console.error("web.mjs: " + e.message);
  process.exit(1);
});
