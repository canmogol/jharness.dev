// The words of /agents, /checks, /lsp, /network, /plugins, /processes, /reviewer, /usage and /view, each output once and whole, on a terminal without colors. The golden files
// were written by the code before these commands had colors (spec 243). commandcolors.test.ts compares colored output with plain, so a word or a space that
// changes in both shows only here.
import { afterEach, test } from "bun:test";
import { join } from "node:path";
import type { PluginInfo, SessionPlugins } from "../../src/agent/sessionparts.ts";
import type { Viewer } from "../../src/cli/seams.ts";
import type { Fields } from "../../src/events/json.ts";
import { js, type Setup } from "../agent/opened.ts";
import * as Golden from "../support/golden.ts";
import { cleanUp, file } from "../support/help.ts";
import { AGENTS } from "./agentrows.ts";
import { Ui, type UiOptions } from "./ui.ts";

afterEach(cleanUp);
/** What each input printed, set apart by a line of three dashes. */
const same = (name: string, ...outputs: readonly string[]): void =>
  Golden.check(join(import.meta.dir, "golden/commands"), name.slice(1) + ".txt", outputs.join("\n---\n") + "\n");
/** What each of these inputs printed, not wrapped, as a folder's length differs too, and without what differs from run to run: folders and times. */
async function printed(input: readonly string[], { viewer, plugins, agents, more = {}, ...setup }: Omit<Setup, "plugins"> & Pick<UiOptions, "viewer"> &
  { readonly plugins?: Partial<SessionPlugins>; readonly more?: Fields; readonly agents?: typeof AGENTS } = {}): Promise<string[]> {
  const u = new Ui({ input: [...input, "/exit", ""].join("\n"), columns: 0, ...viewer && { viewer } });
  const sc = await u.run({ trusted: true, ...setup, settings: JSON.stringify({ permissions: { mode: "auto" }, ...more }) }, { before: ({ session }) => {
    if (agents) session.subagents!.list = () => [...agents];
    if (plugins) session.plugins = { list: () => [], errors: new Map(), pending: async () => [], held: () => [], owns: () => false, awaitIdle: async () => true,
      close: async () => {}, ...plugins } as SessionPlugins;
  } });
  return sc.replace(/\/\S*\/(home|ws)\b/g, "/$1").replace(/\d+\.\d s at \d\d:\d\d(:\d\d)?/g, "TIME").replace(/\b\d+s( +\|)/g, "0s$1")
    .split(/^> /m).slice(1, -1).map(s => s.slice(s.indexOf("\n") + 1).trimEnd());
}
const tool = (executable: string, ...args: string[]): string => JSON.stringify({ description: "d", executable, proxy: "none", operations: { run: { args } } });
const withTools = ({ home }: { readonly home: string }): void => {
  for (const [name, text] of Object.entries({ good: tool("true", "x"), bad: tool("false", "x"),
    nap: tool("sleep", "60") })) file(join(home, `.jharness/tools/${name}.json`), text);
};

test("/checks", async () => {
  const [before, , after, , off] = await printed(["/checks", "go", "/checks", "/checks off", "/checks"], { before: withTools,
    replies: [js("api.writeFile('a.txt', 'new')"), "Done."], more: { checks: { afterEdit: [{ tool: "good", op: "run", paths: ["*.txt"] }],
      beforeDone: [{ tool: "bad", op: "run" }, { tool: "nosuch", op: "run" }], maxContinues: 0 } } });
  same("/checks", before!, after!, off!, ...await printed(["/checks", "/checks no"]));
});
test("/lsp", async () => {
  const off = { enabled: false }, more = { languageServers: { java: off, typescript: off, go: off, python: off,
    fake: { command: "no-such-program-243", files: ["*.fake"] }, idle: { command: "sleep", files: ["*.idle"] } } };
  same("/lsp", ...await printed(["/lsp", "/lsp off", "/lsp", "/lsp on", "/lsp no"], { more }), ...await printed(["/lsp", "/lsp on"], { more, trusted: false }));
});
test("/network", async () => {
  same("/network", ...await printed(["/network", "/network allow a.example.com", "/network remove a.example.com", "/network remove a.example.com",
    "/network allow bad!", "/network allow x.org --project", "/network reload", "/network no", "/network deny"], { trusted: false, before: ({ home, root }) => {
    file(join(home, ".jharness/network.rules"), "default ask\nallow good.example.com:443\ndeny *.ads.example.com\n");
    file(join(root, ".jharness/network.rules"), "default deny\nallow p.example.com\n");
  } }), ...await printed(["/network"]));
});
test("/plugins", async () => {
  const note: PluginInfo = { name: "note", scope: "user", description: "notes", status: "on", tools: ["git"], events: ["turn.completed", "file.changed"],
    runs: 3, allowed: 2, asked: 1, refused: 0, calls: [{ api: "git", summary: "git status", status: "ok" }], waiting: "git push", line: "ready",
    rows: [{ text: "one" }],
    actions: [{ id: "ask", label: "Ask", kind: "send" }, { id: "redo", label: "Redo" }], error: "boom" },
    quiet: PluginInfo = { ...note, name: "quiet", status: "off", tools: [], calls: [], waiting: "", actions: [] };
  same("/plugins", ...await printed(["/plugins", "/plugins note", "/plugins quiet", "/plugins nope", "/plugins off note", "/plugins note redo", "/plugins off"],
    { plugins: { list: () => [note, quiet], toggle: () => {}, pick: () => null } }), ...await printed(["/plugins"]));
});
test("/processes", async () => {
  const [none, , ...rest] = await printed(["/processes", "go", "/processes", "/processes stop p1", "/processes stop p9", "/processes stop all",
    "/processes no", "/processes stop"], { before: withTools, replies: [js("api.tool('nap', {op: 'run', background: true})"), "Done."] });
  same("/processes", none!, ...rest);
});
test("/reviewer", async () => {
  const local = (enabled: boolean): Fields => ({ reviewer: { enabled, model: "local" } });
  same("/reviewer", ...await printed(["/reviewer"], { more: local(true) }), ...await printed(["/reviewer"]),
    // Since spec 257.
    ...await printed(["/reviewer off", "/reviewer", "/reviewer off", "/reviewer on", "/reviewer no"], { more: local(true) }),
    ...await printed(["/reviewer", "/reviewer on"], { more: local(false) }), ...await printed(["/reviewer on"]));
});
/** These two were written by the code from before spec 259. */
test("/agents", async () => {
  same("/agents", ...await printed(["/agents", "/agents sub-1", "/agents sub-99"], { agents: AGENTS }), ...await printed(["/agents", "/agents sub-1"]));
});
test("/usage", async () => {
  const price = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75, cacheWrite1h: 6, tiers: [] }, asked = { inputTokens: 1_000_000, outputTokens: 100_000 };
  const [none, , one] = await printed(["/usage", "go", "/usage"], { claims: { price }, replies: [{ reply: "Hi.", ...asked, cacheReadTokens: 400_000 }] }),
    [, two] = await printed(["go", "/usage"], { replies: [{ reply: js("api.spawnAgent('one')"), ...asked }, "One done.", "Done."] });
  same("/usage", none!, one!, two!);
});
test("/view", async () => {
  const remote = { remote: { path: "/j", url: "https://box.example/j/?t=w", controlUrl: "https://box.example/j/?t=c" } };
  const viewer = (o: Partial<Viewer>) => async (): Promise<Viewer> => ({ port: 5123, url: "http://127.0.0.1:5123/?t=w",
    controlUrl: "http://127.0.0.1:5123/?t=c", remote: null, pair: () => ({ url: "https://box.example/j/?p=p", code: "[code]\n" }), close: () => {}, ...o }),
    out: string[] = [];
  for (const o of [{}, { controlUrl: null }, remote])
    out.push(...await printed(["/view"], { viewer: viewer(o) }));
  same("/view", ...out, ...await printed(["/view"]));
});
