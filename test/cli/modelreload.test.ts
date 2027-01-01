// Spec 267 (D-320): a model added to the settings while the program runs, as the user sees it, and as the program reads its files and flags.
import { afterEach, expect, test } from "bun:test";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import type { Fields } from "../../src/events/json.ts";
import { LogFormat } from "../../src/cli/logformat.ts";
import { TrustStore } from "../../src/security/truststore.ts";
import { cleanUp, file } from "../support/help.ts";
import { until } from "../support/until.ts";
import { reloadExtensions } from "../../src/agent/extensionreload.ts";
import { BrowserControl } from "../../src/cli/browsercontrol.ts";
import { argChoices } from "../../src/cli/completion.ts";
import { layered } from "../../src/config/settings.ts";
import { Cli } from "./help.ts";
import { event, Fake, Ui } from "./ui.ts";

afterEach(cleanUp);
const at = (model: string, more: Fields = {}): Fields => ({ provider: "openai-compatible", baseUrl: "http://127.0.0.1:1/v1", model, contextWindow: 32_768, retries: 0, ...more });

/** The program at a dumb terminal; `steps` types lines and waits for what they bring. */
async function program(c: Cli, args: string[], steps: (type: (line: string, shows: string) => Promise<void>, text: () => string) => Promise<void>): Promise<string> {
  const terminal = new Fake(true), ran = c.bare(["--home", c.home, "--cwd", c.ws, ...args], { terminal });
  const type = async (line: string, shows: string): Promise<void> => {
    const from = terminal.text.length;
    terminal.input.type(line + "\n");
    await until(() => `"${shows}" after ${line}: ${terminal.text.slice(from)}`, () => terminal.text.slice(from).includes(shows));
  };
  try { await steps(type, () => terminal.text); }
  finally { terminal.input.type("/exit\n"); terminal.input.end(); }
  expect(await ran, c.err).toBe(0);
  return terminal.text;
}

test("the program reads its files again, with its trust and its flags", async () => {
  const c = new Cli(), KEY = "made-up-key-123456", secrets = (v: string): void => chmodSync(file(join(c.home, ".jharness/secrets"), v), 0o600);
  await TrustStore.load(c.home).record(c.ws, true);
  c.settings({ model: "a", models: { a: at("m-a"), b: at("m-b") } });
  const text = await program(c, ["--model", "b", "--offline", "--log-model-bodies"], async type => {
    await type("/model", "* b  openai-compatible  m-b  bodies logged");
    c.settings({ model: "a", models: { a: at("m-a", { price: { input: 1, output: 2 } }), c: at("m-c", { apiKeyEnv: "K" }) }, timeouts: { process: "99s" } });
    secrets(`K=${KEY}\n`);
    file(join(c.ws, ".jharness/settings.json"), JSON.stringify({ models: { a: { ...at("m-a"), notes: "theirs" } } }));
    await type("/extensions reload", "once you start jharness again");
    await type("/model", "* b  gone from the settings; in use until /model NAME");
    await type("/model c", "Model: c");
    await type("/model", "* c  openai-compatible  m-c  bodies logged");
    c.settings("{");
    await type("/extensions reload", "▸ models: nothing changed: ");
  });
  expect(text).toContain("Protected files, models, MCP servers, tools and instruction files: reloading; a line says what changed.");
  expect(text).toContain("▸ models: a has another notes and price, c is new, b is gone (this session goes on with it until /model NAME)");
  expect(text).toContain("▸ other settings changed since the start (timeouts); they count once you start jharness again");
  expect(text).not.toContain(KEY);
  expect(text).not.toContain("Models, MCP servers, tools and instruction files: nothing changed");
  const [said] = c.logged("extensions.reloaded");
  expect(said).toMatchObject({ models: { profiles: [{ name: "a", what: "changed", differs: ["notes", "price"] }, { name: "c", what: "new" }, { name: "b", what: "gone" }], inUse: "b", kept: true, others: ["timeouts"] } });
  expect(JSON.stringify(c.logged())).not.toContain(KEY);
});

test("a project that isn't trusted brings no models in at a reload either", async () => {
  const c = new Cli();
  await TrustStore.load(c.home).record(c.ws, false);
  c.settings({ model: "a", models: { a: at("m-a") } });
  const text = await program(c, [], async type => {
    file(join(c.ws, ".jharness/settings.json"), JSON.stringify({ models: { a: at("m-theirs") } }));
    await type("/extensions reload", "nothing changed since they loaded");
    await type("/model", "* a  openai-compatible  m-a");
  });
  expect(text).not.toContain("m-theirs");
});

test("the lines of a reload, in the terminal and in jharness log", async () => {
  const u = new Ui({ input: "/exit\n" });
  await u.run();
  const body = { by: "terminal", prompt: false, changes: [] }, lines = (models: Fields): string[] => { const from = u.screen.length; u.event("main", "extensions.reloaded", { ...body, models }); return u.screen.slice(from).trim().split("\n"); };
  expect(lines({ profiles: [] })).toEqual(["▸ Models, MCP servers, tools and instruction files: nothing changed since they loaded"]);
  expect(lines({ profiles: [], others: ["ui"] })).toEqual(["▸ other settings changed since the start (ui); they count once you start jharness again",
    "▸ Models, MCP servers, tools and instruction files: nothing changed since they loaded"]);
  expect(lines({ profiles: [{ name: "a", what: "new" }], notice: "The server says so." })).toEqual(["▸ models: a is new", "▸ The server says so."]);
  expect(lines({ profiles: [], inUse: "a", default: "b" })).toEqual(["▸ models: the default is b now (this session stays with a; /model b switches)"]);
  expect(lines({ profiles: [], error: "bad\x1b[2J" })).toEqual(["▸ models: nothing changed: bad\\e[2J"]);
  const { type, agent, turn, ts } = event("main", "extensions.reloaded");
  expect(new LogFormat({ utc: true }).line({ ts, agent, turn, type, ...body, models: { profiles: [{ name: "a", what: "new" }] } })).toContain('models={"profiles":[{"name":"a","what":"new"}]}');
});

test("Tab and the browser's menu have the new profiles; the menu keeps the one in use that is gone", async () => {
  const c = new Cli(), read = () => layered(c.home, c.ws, false);
  c.settings({ model: "a", models: { a: at("m-a"), b: at("m-b") } });
  const first = read(), u = new Ui({ input: "/exit\n" });
  await u.run({ tmp: c.tmp, home: c.home, root: c.ws, provider: null, settingsOf: () => first.settings, source: { first, again: read } }, { after: async ({ session }) => {
    c.settings({ model: "b", models: { b: at("m-b"), c: at("m-c") } });
    await reloadExtensions(session, "terminal");
    await session.reloaded();
    expect(await argChoices("/model", [], { session })).toEqual(["b", "c"]);
    const page = new BrowserControl(u.tui, session), state = JSON.parse(await page.state()) as Fields;
    expect([state["model"], state["models"]]).toEqual(["a", ["b", "c", "a"]]);
    expect(JSON.parse(await session.subagents!.models())).toMatchObject({ current: "a", models: [{ name: "b" }, { name: "c" }] });
    page.close();
  } });
});
