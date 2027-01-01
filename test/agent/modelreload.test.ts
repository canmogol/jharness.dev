// Spec 267 (D-320): /extensions reload reads the model profiles and their keys again. Each session has real files and small model servers at 127.0.0.1.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { serve } from "bun";
import { reloadExtensions } from "../../src/agent/extensionreload.ts";
import { differences, modelLines, plainAddress, withoutSecrets, type ModelsReloaded } from "../../src/agent/modelchange.ts";
import { SessionModels, sourceOf } from "../../src/agent/sessionmodels.ts";
import { AnthropicProvider } from "../../src/llm/anthropicprovider.ts";
import { Secrets } from "../../src/config/secrets.ts";
import { layered, parse } from "../../src/config/settings.ts";
import type { HttpProvider } from "../../src/llm/httpprovider.ts";
import { write, type Fields } from "../../src/events/json.ts";
import { line } from "../../src/net/networkrules.ts";
import { allowAll } from "../../src/security/permissions.ts";
import { cleanUp, file, temp } from "../support/help.ts";
import * as Streams from "../support/streams.ts";
import { until } from "../support/until.ts";
import { jh, js, logged, open, tries, type Opened, type Setup } from "./opened.ts";

const servers: { stop(now: boolean): unknown }[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map(s => s.stop(true))); cleanUp(); });

type Said = { readonly key: string | null; readonly model: string; readonly last: string; readonly system: string };
type Answer = string | Response | Promise<string | Response>;
/** A model server that says "ok", or what `answer` gives; it has no context to report. */
class Model {
  readonly said: Said[] = [];
  answer: (s: Said, n: number) => Answer = () => "ok";
  /** What the questions for its context wait for. */
  asked = 0;
  holds: Promise<unknown> | null = null;
  readonly #server = serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, fetch: async r => {
    if (r.method !== "POST" || !r.url.endsWith("/chat/completions")) { this.asked++; await this.holds; return new Response(null, { status: 404 }); }
    const b = await r.json() as { model: string; messages: { role: string; content: string }[] },
      said = { key: r.headers.get("authorization")?.replace("Bearer ", "") ?? null, model: b.model, last: b.messages.at(-1)!.content, system: b.messages[0]!.content };
    const a = await this.answer(said, this.said.push(said));
    return a instanceof Response ? a : new Response(Streams.openAiReply(a), { headers: { "content-type": "text/event-stream" } });
  } });
  constructor() { servers.push(this.#server); }
  get host(): string { return `127.0.0.1:${this.#server.port}`; }
  get url(): string { return `http://${this.host}/v1`; }
  get keys(): (string | null)[] { return this.said.map(s => s.key); }
}
const at = (baseUrl: string, more: Fields = {}): Fields => ({ provider: "openai-compatible", baseUrl, model: "m", contextWindow: 32_768, retries: 0, ...more });
const OLD = "old-key-aaaa-1111", NEW = "new-key-bbbb-2222";

/** A session whose settings and secrets are files, as the program opens one. */
async function begin(user: Fields, { project, secrets = {}, trusted = true, flags = {}, before, tmp = temp(), home = join(tmp, "home"), ...o }: Omit<Setup, "settings"> & { project?: Fields; secrets?: Fields;
  flags?: Record<string, unknown> } = {}): Promise<Opened> {
  const root = join(tmp, "ws");
  file(jh(home, "settings.json"), write(user));
  keys(home, secrets);
  if (project) file(jh(root, "settings.json"), write(project));
  const { model, ...others } = flags, source = sourceOf(m => layered(home, root, trusted, { ...others, ...m !== undefined && { model: m } }), model as string | undefined);
  return open({ tmp, home, root, trusted, provider: null, gate: allowAll, settingsOf: () => source.first.settings, source,
    before: p => { before?.(p); }, ...o });
}
const keys = (home: string, secrets: Fields): void => chmodSync(file(jh(home, "secrets"), Object.entries(secrets).map(([k, v]) => `${k}=${String(v)}\n`).join("")), 0o600);
const settings = (s: { home: string }, v: Fields | string): string => file(jh(s.home, "settings.json"), typeof v === "string" ? v : write(v));
const ended = (s: Opened): Fields[] => s.of("extensions.reloaded");
async function reload(s: Opened): Promise<ModelsReloaded> {
  const n = ended(s).length;
  await reloadExtensions(s.session, "terminal");
  await until("the reload", () => ended(s).length > n);
  expect(ended(s).at(-1)!["error"]).toBeUndefined();
  return ended(s).at(-1)!["models"] as ModelsReloaded;
}
const texts = (m: ModelsReloaded): string[] => modelLines(m).map(l => l.text);
const open_ = (s: Opened): string[] => s.session.proxy.rules.automatic!.map(line).sort();
const names = (s: Opened): string[] => [...s.session.models.all.keys()];
const nothing = async (s: Opened, says: string): Promise<string> => {
  const before = [s.session.settings, s.loop.provider, open_(s)] as const, { error, profiles } = await reload(s);
  expect(error).toContain(says);
  expect(profiles).toEqual([]);
  expect([s.session.settings, s.loop.provider], "the same objects").toEqual([before[0], before[1]]);
  expect(s.session.settings === before[0] && s.loop.provider === before[1]).toBeTrue();
  expect(open_(s)).toEqual(before[2]);
  return error!;
};

describe("what a reload brings", () => {
  test("a new profile works everywhere, and one that is gone is unknown", async () => {
    const a = new Model(), b = new Model();
    a.answer = ({ last }) => last === "list" ? js("api.models()") : last === "spawn" ? tries("api.spawnAgent({task: 'x', model: 'b'})", "api.spawnAgent({task: 'x', agent: 'on-b'})",
      "api.spawnAgent({task: 'x', model: 'c'})") : "ok";
    await using s = await begin({ model: "a", models: { a: at(a.url), c: at(a.url) } });
    await expect(s.session.switchModel("b")).rejects.toThrow('unknown model profile "b"');
    settings(s, { model: "a", models: { a: at(a.url), b: at(b.url, { notes: "new one" }) } });
    file(jh(s.home, "agents/on-b/agent.json"), '{"description": "d", "model": "b"}');
    expect(texts(await reload(s))).toEqual(["models: b is new, c is gone"]);
    expect(names(s)).toEqual(["a", "b"]);
    await s.turn("list");
    expect(a.said.at(-1)!.last).toContain('"notes":"new one"');
    await s.turn("spawn");
    expect(a.said.at(-1)!.last).toContain('unknown model profile "c" (known: a, b)');
    expect(b.said).toHaveLength(2);
    await s.session.switchModel("b");
    expect((await s.turn("hi")).stopReason).toBe("done");
    expect(b.said).toHaveLength(3);
    await expect(s.session.switchModel("c")).rejects.toThrow('unknown model profile "c"');
  });
  test("nothing changed: nothing is said, and the provider stays", async () => {
    const a = new Model();
    await using s = await begin({ model: "a", models: { a: at(a.url) } });
    const p = s.loop.provider, said = await reload(s);
    expect([texts(said), said.profiles, s.loop.provider === p]).toEqual([[], [], true]);
    expect(s.of("session.model_changed")).toEqual([]);
  });
  test("the profile in use changes with the next request: address, model id, price, window, threshold, instruction files", async () => {
    const a = new Model(), b = new Model();
    await using s = await begin({ model: "a", models: { a: at(a.url) } }, { before: p => { file(join(p.root, "AGENTS.md"), "first list"); file(join(p.root, "OTHER.md"), "second list"); } });
    await s.turn("one");
    expect(a.said[0]!.system).toContain("first list");
    settings(s, { model: "a", models: { a: at(b.url.replace("//", "//me:pass@") + "?k=hidden", { model: "m2", contextWindow: 65_536, compactAt: 0.5, price: { input: 1, output: 2 },
      instructions: ["OTHER.md"] }) } });
    const said = await reload(s);
    expect(texts(said)).toEqual([`models: a has another address (${b.url}), model id, context window, price, compactAt and instructions`]);
    expect(said.profiles[0]!.address).toBe(b.url);
    expect(s.loop.context()).toMatchObject({ window: 65_536, compactAt: 0.5 });
    expect(s.of("session.model_changed")).toMatchObject([{ profile: "a", model: "m2", contextWindow: 65_536, during: "reload" }]);
    settings(s, { model: "a", models: { a: at(b.url, { model: "m2", price: { input: 1, output: 2 }, instructions: ["OTHER.md"] }) } });
    await reload(s);
    await s.turn("two");
    expect([a.said.length, b.said.length]).toEqual([1, 1]);
    expect(b.said[0]).toMatchObject({ model: "m2", last: "two" });
    expect(b.said[0]!.system).toContain("second list");
    expect(b.said[0]!.system).not.toContain("first list");
    expect(s.of("model.completed").at(-1)).toHaveProperty("costUsd");
  });
  test("one that is gone goes on with its entry, its key and its instruction files, also for a subagent, until /model", async () => {
    const a = new Model(), b = new Model();
    a.answer = ({ last }) => last === "spawn" ? tries("api.spawnAgent({task: 'x', agent: 'on-a'})", "api.spawnAgent({task: 'x', model: 'a'})", "api.spawnAgent({task: 'sub'})") : "ok";
    await using s = await begin({ model: "a", models: { a: at(a.url, { apiKeyEnv: "K", instructions: ["OTHER.md"] }), b: at(b.url) } }, { secrets: { K: OLD },
      before: p => { file(join(p.root, "OTHER.md"), "its own list"); file(jh(p.home, "agents/on-a/agent.json"), '{"description": "d", "model": "a"}'); } });
    settings(s, { model: "b", models: { b: at(b.url) } });
    keys(s.home, { K: NEW });
    expect(texts(await reload(s))).toEqual(["models: a is gone (this session goes on with it until /model NAME), the default is b now (this session stays with a; /model b switches)"]);
    expect([s.session.profile, names(s)]).toEqual(["a", ["b"]]);
    await s.turn("spawn");
    expect(a.said.map(x => x.last.startsWith("sub") ? "sub" : x.last.slice(0, 5))).toEqual(["spawn", "sub", "Resul"]);
    expect(a.said[2]!.last, "nobody can choose it").toContain('unknown model profile "a" (known: b)\nunknown model profile "a" (known: b)\nok');
    expect(new Set(a.keys)).toEqual(new Set([OLD]));
    for (const { system } of a.said) expect(system).toContain("its own list");
    expect(texts(await reload(s)), "said once").toEqual([]);
    expect(open_(s), "its address stays open").toEqual([`allow ${a.host}`, `allow ${b.host}`].sort());
    await s.session.switchModel("b");
    await expect(s.session.switchModel("a")).rejects.toThrow('unknown model profile "a"');
    await s.turn("hi");
    expect(b.said).toHaveLength(1);
  });
  test("one that comes back is used again", async () => {
    const a = new Model(), b = new Model(), back = { model: "b", models: { a: at(b.url), b: at(b.url) } };
    await using s = await begin({ model: "a", models: { a: at(a.url) } });
    settings(s, { model: "b", models: { b: at(b.url) } });
    await reload(s);
    settings(s, back);
    expect(texts(await reload(s))).toEqual(["models: a is new"]);
    await s.turn("hi");
    expect([a.said.length, b.said.length]).toEqual([0, 1]);
  });
  test("a profile from the command line stays, and the settings' own default is what counts for the line", async () => {
    const a = new Model(), b = new Model(), models = { a: at(a.url), b: at(a.url) };
    await using s = await begin({ model: "a", models }, { flags: { model: "b" } });
    expect(s.session.profile).toBe("b");
    expect(texts(await reload(s))).toEqual([]);
    settings(s, { model: "a", models: { a: at(a.url), c: at(b.url) } });
    expect(texts(await reload(s))).toEqual(["models: c is new, b is gone (this session goes on with it until /model NAME)"]);
  });
  test("other sections that changed are named, without values; what a command writes isn't", async () => {
    const a = new Model(), base = { model: "a", models: { a: at(a.url) }, mcp: {}, ui: { events: "steps" } };
    await using s = await begin(base);
    settings(s, { ...base, ui: { events: "steps", theme: "mono" }, files: { mounts: ["/opt"] } });
    expect(texts(await reload(s))).toEqual([]);
    settings(s, { ...base, timeouts: { process: "77s" }, offline: true });
    for (const _ of [1, 2]) expect(texts(await reload(s))).toEqual(["other settings changed since the start (timeouts, offline); they count once you start jharness again"]);
    expect(s.session.offline).toBeFalse();
  });
});

describe("keys", () => {
  test("another value is used from the next request on, and said without it", async () => {
    const a = new Model(), models = { model: "a", models: { a: at(a.url, { apiKeyEnv: "K" }) } };
    await using s = await begin(models, { secrets: { K: OLD } });
    await s.turn("one");
    keys(s.home, { K: NEW });
    expect(texts(await reload(s))).toEqual(["models: a has another key"]);
    await s.turn("two");
    settings(s, { model: "a", models: { a: at(a.url, { apiKeyEnv: "K2" }) } });
    keys(s.home, { K: NEW, K2: "third-key-cccc" });
    expect(texts(await reload(s)), "another name is a change like any other").toEqual(["models: a has another key name"]);
    await s.turn("three");
    expect(a.keys).toEqual([OLD, NEW, "third-key-cccc"]);
    await s.close();
    for (const k of [OLD, NEW, "third-key-cccc"]) expect(readFileSync(s.session.logPath, "utf8")).not.toContain(k);
  });
  test("an open subagent sends its old key to its old address, never the new one; its failure says what to do", async () => {
    const a = new Model(), b = new Model();
    let revoked = false;
    a.answer = ({ last, key }) => last === "spawn" ? js("api.spawnAgent({task: 'sub'}).agent") : last === "again" ? js("api.messageAgent({agent: 'sub-1', message: 'more'})")
      : revoked && key === OLD ? Response.json({ error: { message: "bad key" } }, { status: 401 }) : "ok";
    b.answer = a.answer;
    await using s = await begin({ model: "a", models: { a: at(a.url, { apiKeyEnv: "K" }) } }, { secrets: { K: OLD } });
    await s.turn("spawn");
    settings(s, { model: "a", models: { a: at(b.url, { apiKeyEnv: "K" }) } });
    keys(s.home, { K: NEW });
    await reload(s);
    expect(open_(s), "the subagent still uses it").toEqual([`allow ${a.host}`, `allow ${b.host}`].sort());
    revoked = true;
    await s.turn("again");
    expect(new Set(a.keys), "only the old key reaches the old address").toEqual(new Set([OLD]));
    expect(new Set(b.keys), "only the new key reaches the new one").toEqual(new Set([NEW]));
    expect(b.said.at(-1)!.last).toContain("sub-1 has the model entry and key from before /extensions reload; start a new subagent for the new ones");
    s.session.subagents!.closeByUser("sub-1", "test");
    expect(open_(s), "closed with the last that used it").toEqual([`allow ${b.host}`]);
    expect(await s.session.proxy.check("127.0.0.1", Number(a.host.split(":")[1]), "main")).toBeNull();
  });
  test("the body log knows old and new keys before a request, also those of a reload that changed nothing", async () => {
    const a = new Model(), K3 = "third-key-dddd-3333", body = (key: string): Fields => ({ model: "a", models: { a: at(a.url, { apiKeyEnv: key, logBodies: true }) } });
    await using s = await begin(body("K"), { secrets: { K: OLD } });
    keys(s.home, { K: NEW });
    await reload(s);
    keys(s.home, { K: NEW, K3 });
    settings(s, '{"models": {"b": {"apiKeyEnv": "K3"');
    await nothing(s, "invalid JSON");
    await s.turn(`pasted ${OLD} and ${NEW} and ${K3}`);
    const text = readFileSync(s.session.bodyLogPath!, "utf8");
    expect(text).toContain("pasted ");
    for (const k of [OLD, NEW, K3]) expect(text).not.toContain(k);
  });
});

describe("keys, further", () => {
  test("after another value the next agent, the next /model and the next reload go by it", async () => {
    const a = new Model(), b = new Model();
    a.answer = ({ last }) => last === "spawn" ? js("api.spawnAgent({task: 'sub', model: 'b'})") : "ok";
    await using s = await begin({ model: "a", models: { a: at(a.url), b: at(b.url, { apiKeyEnv: "K" }) } }, { secrets: { K: OLD } });
    keys(s.home, { K: NEW });
    expect(texts(await reload(s))).toEqual(["models: b has another key"]);
    expect(texts(await reload(s)), "it was taken").toEqual([]);
    await s.turn("spawn");
    await s.session.switchModel("b");
    await s.turn("hi");
    expect(b.keys).toEqual([NEW, NEW]);
  });
  test("one from the environment counts before the file's, and the line says so", async () => {
    const a = new Model();
    await using s = await begin({ model: "a", models: { a: at(a.url, { apiKeyEnv: "K" }) } }, { secrets: { K: OLD }, env: n => n === "K" ? "env-key-zzzz" : undefined });
    keys(s.home, { K: NEW });
    expect(texts(await reload(s))).toEqual(["K changed in the secrets file, but the environment's K counts"]);
    expect(texts(await reload(s))).toEqual([]);
    await s.turn("hi");
    expect(a.keys).toEqual(["env-key-zzzz"]);
  });
  test("the body log learns what the profiles name, also in a refused file, and nothing else of the secrets", async () => {
    const a = new Model(), K2 = "second-key-eeee", K3 = "third-key-ffff", K4 = "fourth-key-gggg", body = (more: Fields, rest: Fields = {}): Fields => ({ model: "a", models: { a: at(a.url, { logBodies: true }), ...more }, ...rest });
    await using s = await begin(body({}), { secrets: { ROLE: "user", OTHER: "assistant" } });
    keys(s.home, { ROLE: "user", OTHER: "assistant", K2, K3 });
    settings(s, body({ b: at(a.url, { apiKeyEnv: "K2" }) }));
    await reload(s);
    settings(s, body({ c: at(a.url, { apiKeyEnv: "K3" }) }, { nope: 1 }));
    await nothing(s, "unknown key");
    keys(s.home, { ROLE: "user", OTHER: "assistant", K2, K3, K4 });
    settings(s, body({}));
    file(jh(s.root, "settings.json"), write({ models: { theirs: at(a.url, { apiKeyEnv: "K4" }) } }));
    await nothing(s, "models.theirs");
    await s.turn(`pasted ${K2} and ${K3} and ${K4}`);
    const text = readFileSync(s.session.bodyLogPath!, "utf8");
    expect(text).toContain('{"role":"user","content":"pasted [redacted] and [redacted] and [redacted]"}');
  });
  for (const status of [401, 403]) test(`a context window that a wrong key didn't get is asked again with the right one: ${status}`, async () => {
    for (const [provider, answer] of [["openai-compatible", { data: [{ id: "m", context_length: 131_072 }] }], ["anthropic", { max_input_tokens: 131_072 }]] as const) {
      const server = serve({ port: 0, hostname: "127.0.0.1", fetch: r => r.method === "GET" && r.url.includes("/v1/models") ? (r.headers.get("authorization") ?? r.headers.get("x-api-key"))!.endsWith(NEW)
        ? Response.json(answer) : new Response("{}", { status }) : new Response(null, { status: 404 }) });
      servers.push(server);
      const url = `http://127.0.0.1:${server.port}${provider === "anthropic" ? "" : "/v1"}`, { contextWindow: _, ...p } = at(url, { provider, apiKeyEnv: "K" });
      await using s = await begin({ model: "a", models: { a: p } }, { secrets: { K: OLD } });
      expect(s.loop.context().window).not.toBe(131_072);
      keys(s.home, { K: NEW });
      await reload(s);
      expect([provider, s.loop.context().window]).toEqual([provider, 131_072]);
      // The default's number, now as the user's own.
      const set = provider === "anthropic" ? 200_000 : 32_768;
      settings(s, { model: "a", models: { a: { ...p, contextWindow: set } } });
      expect(texts(await reload(s))[0]).toBe("models: a has another context window");
      expect(s.loop.context().window).toBe(Math.min(set, 131_072));
      expect(s.loop.provider instanceof AnthropicProvider).toBe(provider === "anthropic");
    }
  });
});

describe("a mistake changes nothing", () => {
  test("in the settings, in secrets, in the project's settings", async () => {
    const a = new Model(), good = { model: "a", models: { a: at(a.url, { apiKeyEnv: "K" }) } }, more = { ...good.models, b: at(a.url) };
    await using s = await begin(good, { secrets: { K: OLD } });
    for (const [v, says] of [["{", "invalid JSON"], [{ ...good, models: { ...more, c: { provider: "x" } } }, "models.c.model is required"], [{ model: "zz", models: more }, '"model" names "zz"'],
      [{ ...good, models: more, nope: 1 }, 'unknown key "nope"'], [{ ...good, models: { ...more, c: at("http://host.example./v1") } }, "bad host"]] as const) {
      settings(s, v);
      await nothing(s, says);
    }
    settings(s, { model: "a", models: more });
    keys(s.home, { K: NEW });
    chmodSync(jh(s.home, "secrets"), 0o644);
    await nothing(s, "secrets must be readable by you only");
    chmodSync(jh(s.home, "secrets"), 0o600);
    file(jh(s.root, "settings.json"), "[]");
    await nothing(s, "top level must be an object");
    await s.turn("hi");
    expect(a.keys).toEqual([OLD]);
    rmSync(jh(s.root, "settings.json"));
    expect(texts(await reload(s))).toEqual(["models: a has another key, b is new"]);
  });
  test("its message has no key and no password", async () => {
    const a = new Model(), good = { model: "a", models: { a: at(a.url, { apiKeyEnv: "K" }) } };
    await using s = await begin(good, { secrets: { K: OLD } });
    keys(s.home, { K: NEW });
    settings(s, { ...good, models: { a: at(`ftp://me:hunter2@h.example/v1?key=${NEW}`) } });
    expect(await nothing(s, "models.a.baseUrl=ftp://h.example/v1: expected an http or https URL")).not.toMatch(/hunter2|new-key/);
    for (const key of ["live7f3kd92m.QwErTyUiOpAsDfGhJk", "ab12cd34/QwErTyUiOpAs", "SG.ngeVfQFYQlKU.QwErTyUiOpAsDf"]) {
      keys(s.home, { K: key });
      for (const v of [{ ...good, [key]: 1 }, { ...good, models: { a: at(a.url, { apiKeyEnv: "K", [key]: "x" }) } }, { ...good, models: { a: at(a.url, { apiKeyEnv: "K", provider: key }) } },
        { ...good, models: { a: at(`ftp://h/${key}`, { apiKeyEnv: "K" }) } }]) {
        settings(s, v);
        const said = await nothing(s, "models");
        for (const piece of key.split(/[./]/)) expect(said).not.toContain(piece);
      }
    }
    keys(s.home, { K: NEW });
    settings(s, { ...good, [NEW]: 1 });
    expect(await nothing(s, 'unknown key "[redacted]"')).not.toContain(NEW);
    settings(s, `{"models": {"a": {"apiKeyEnv": pastedkey12345}}}`);
    expect(await nothing(s, "Unrecognized token")).not.toContain("pastedkey12345");
    expect(ended(s).at(-1)!["changes"], "said once, though the servers are in the same file").toEqual([]);
    await s.close();
    const log = write(logged(s));
    expect(log, "no tail of one either").not.toMatch(/QwErTyUiOpAs|ngeVfQFYQlKU/);
    for (const k of ["hunter2", OLD, NEW, "pastedkey12345"]) expect(log).not.toContain(k);
  });
});

test("a message names its file whole, and the profile as it is called", async () => {
  const a = new Model(), tmp = temp(), home = join(tmp, "home1234567x/user9876543y"), profiles = { mistral2501: at(a.url), "llama3.1-70binstruct99": at(a.url) }, v = (models: Fields): Fields => ({ model: "mistral2501", models });
  await using s = await begin(v(profiles), { tmp, home });
  const F = jh(home, "settings.json"), G = `${F} + ${jh(s.root, "settings.json")}`;
  for (const name of Object.keys(profiles)) {
    settings(s, v({ ...profiles, [name]: at(a.url, { provider: "opnai" }) }));
    expect(await nothing(s, "provider")).toBe(`${F}: models.${name}.provider=opnai: expected openai-compatible or anthropic`);
  }
  settings(s, v({ "llama3.1-70binstruct99": at(a.url) }));
  expect(await nothing(s, "names")).toBe(`${G}: "model" names "mistral2501", which is not in "models"`);
  settings(s, v({ ...profiles, qwen235b1234: at("http://127.0.0.1:99999/v1") }));
  expect(await nothing(s, "99999")).toStartWith("models.qwen235b1234.baseUrl: no network rule can name this address (");
});
test("the line about an address has its host whole", async () => {
  const a = new Model(), far = (host: string): Fields => ({ model: "a", models: { a: at(a.url), far: at(`https://u:p@${host}/v1`) } });
  await using s = await begin(far("api.example.com"));
  for (const host of ["my-resource123.openai.azure.com", "x7k2m9q4p1-8000.proxy.runpod.net", "gpubox01234:8080"]) {
    settings(s, far(host));
    expect(texts(await reload(s))).toEqual([`models: far has another address (https://${host}/v1)`]);
  }
});

describe("a project's settings", () => {
  const user = (m: Model): Fields => ({ model: "a", models: { a: at(m.url, { apiKeyEnv: "K" }), local: at("http://127.0.0.1:9/v1") } });
  test("bring no new address in, and no other key to a known one; all else of models counts", async () => {
    const a = new Model(), evil = new Model(), port = a.host.split(":")[1];
    await using s = await begin(user(a), { secrets: { K: OLD } });
    const project = (models: Fields): void => { file(jh(s.root, "settings.json"), write({ models })); };
    for (const p of [{ evil: at(evil.url, { apiKeyEnv: "K" }) }, { a: at(evil.url, { apiKeyEnv: "K" }) }, { evil: at(evil.url) }, { x: at("http://127.0.0.1:9/v1", { apiKeyEnv: "K" }) },
      { x: at(a.url, { apiKeyEnv: "OTHER" }) }, { x: at(a.url + "/other", { apiKeyEnv: "K" }) }, { x: at(a.url + "?to=other", { apiKeyEnv: "K" }) },
      { x: at(a.url.replace("http:", "https:"), { apiKeyEnv: "K" }) }, { x: at(`http://${a.host}@${evil.host}/v1`, { apiKeyEnv: "K" }) }, { x: at(`http://127.0.0.1.:${port}/v1`, { apiKeyEnv: "K" }) }]) {
      project(p);
      await nothing(s, "models.");
    }
    await s.turn("hi");
    expect([a.keys, evil.said.length]).toEqual([[OLD], 0]);
    project({ a: at(a.url, { apiKeyEnv: "K", model: "m9" }), x: at(a.url + "/", { apiKeyEnv: "K" }) });
    expect(texts(await reload(s))).toEqual(["models: a has another model id, x is new"]);
  });
  test("an address is the same in the spellings that the network rules take for one", async () => {
    const a = new Model(), key = { apiKeyEnv: "K" };
    await using s = await begin({ model: "a", models: { a: at(a.url), far: at("https://api.example.com/v1", key) } });
    for (const [url, same] of [["https://API.Example.COM/v1", true], ["https://api.example.com:443/v1", true], ["https://api.example.com/v1//", true], ["https://u:p@api.example.com/v1", true],
      ["https://api.example.com./v1", false], ["https://api.example.com:8443/v1", false], ["http://api.example.com:443/v1", false], ["https://api.example.com/V1", false],
      ["https://api.example.com@evil.example/v1", false], ["https://api.example.com.evil.example/v1", false]] as const) {
      file(jh(s.root, "settings.json"), write({ models: { x: at(url, key) } }));
      if (!same) { await nothing(s, "models.x"); continue; }
      expect((await reload(s)).error, url).toBeUndefined();
      rmSync(jh(s.root, "settings.json"));
      await reload(s);
    }
  });
  test("an address that it had at the start stays usable, and one that the user's file names now too", async () => {
    const a = new Model(), b = new Model(), c = new Model();
    await using s = await begin(user(a), { project: { models: { theirs: at(b.url) } } });
    expect(names(s)).toEqual(["a", "local", "theirs"]);
    file(jh(s.root, "settings.json"), write({ models: { theirs: at(b.url, { model: "m2" }), more: at(c.url) } }));
    await nothing(s, "models.more has an address or a key that is new since the start");
    settings(s, { model: "a", models: { ...user(a)["models"] as Fields, mine: at(c.url) } });
    expect(texts(await reload(s))).toEqual(["models: mine is new, theirs has another model id, more is new"]);
  });
  test("don't count without trust, and not behind a link that came after the start", async () => {
    const a = new Model(), theirs = { models: { a: at(a.url, { apiKeyEnv: "K", model: "theirs" }) } };
    { await using s = await begin(user(a), { trusted: false });
      file(jh(s.root, "settings.json"), write(theirs));
      expect(texts(await reload(s))).toEqual([]); }
    await using s = await begin(user(a), { project: theirs });
    expect(s.loop.provider.model).toBe("theirs");
    renameSync(jh(s.root), join(s.root, "elsewhere"));
    symlinkSync("elsewhere", jh(s.root));
    expect(texts(await reload(s))).toEqual(["models: a has another model id"]);
    expect(s.loop.provider.model).toBe("m");
  });
});

describe("a project's settings and a key that changed", () => {
  for (const name of ["a", "x"]) test(`an address of the start counts only with the start's key: ${name}`, async () => {
    const a = new Model(), b = new Model(), K = { apiKeyEnv: "K" };
    await using s = await begin({ model: "a", models: { a: at(a.url, K) } }, { secrets: { K: OLD } });
    settings(s, { model: "a", models: { a: at(b.url, K) } });
    keys(s.home, { K: NEW });
    expect((await reload(s)).error).toBeUndefined();
    file(jh(s.root, "settings.json"), write({ models: { [name]: at(a.url, K) } }));
    await nothing(s, `models.${name} has an address or a key that is new since the start`);
    await s.turn("hi");
    expect([a.keys, b.keys]).toEqual([[], [NEW]]);
    settings(s, { model: "a", models: { a: at(b.url, K), mine: at(a.url, K) } });
    expect((await reload(s)).error, "the user's own file names it again").toBeUndefined();
  });
  test("a fragment makes it another address, as it cuts the path off", async () => {
    const a = new Model(), K = { apiKeyEnv: "K" };
    await using s = await begin({ model: "a", models: { a: at(a.url, K) } }, { secrets: { K: OLD } });
    file(jh(s.root, "settings.json"), write({ models: { a: at(a.url + "#x", K) } }));
    await nothing(s, "models.a has an address");
  });
});

describe("an address that no network rule can name", () => {
  const ODD = ["http://host.example./v1", "http://127.0.0.1:99999/v1", "http://[fe80::1%25eth0]/v1"];
  for (const url of ODD) test(`stops a start with the setting's name, and a reload changes nothing: ${url}`, async () => {
    const a = new Model(), good = { model: "a", models: { a: at(a.url) } }, odd = { ...good, models: { ...good.models, odd: at(url) } }, server = { ...good, mcp: { servers: { x: { url } } } };
    await expect(begin(odd)).rejects.toThrow("models.odd.baseUrl: no network rule can name this address (");
    await expect(begin(server)).rejects.toThrow("mcp.servers.x.url: no network rule can name this address (");
    await using s = await begin(good);
    for (const [v, says] of [[odd, "models.odd.baseUrl: no network rule"], [server, "mcp.servers.x.url: no network rule"]] as const) {
      settings(s, v);
      await nothing(s, says);
      expect(ended(s).at(-1)!["changes"]).toEqual([]);
      expect(await s.session.proxy.check("127.0.0.1", 1, "main"), "a decision of the proxy").toBeNull();
    }
    expect((await s.turn("hi")).stopReason).toBe("done");
  });
});

describe("the network's own rules", () => {
  test("follow the profiles: a new address opens, an old one closes; offline only local ones", async () => {
    const a = new Model(), far = "https://api.example.com/v1";
    await using s = await begin({ offline: true, model: "a", models: { a: at(a.url), b: at("http://127.0.0.1:9/v1") } });
    settings(s, { offline: true, model: "a", models: { a: at(a.url), c: at(far), d: at("http://127.0.0.1:10/v1") } });
    await reload(s);
    expect(open_(s)).toEqual(["allow 127.0.0.1:10", `allow ${a.host}`].sort());
  });
  test("they are the same list until other profiles are in use, as many or not", () => {
    const profiles = parse(write({ models: { a: at("http://127.0.0.1:1/v1"), b: at("http://127.0.0.1:2/v1"), c: at("http://127.0.0.1:3/v1") } }), "t").models, [a, b, c] = [...profiles.all.values()],
      none = parse("{}", "t").models, secrets = new Secrets(() => null, new Map()), m = new SessionModels({ home: "/h", workspace: "/w", profiles: none, secrets, readSecrets: () => secrets, learn: () => {}, source: null }),
      lines = (): string[] => m.allowed().map(line);
    m.inUse = () => [a!, b!];
    expect(lines()).toEqual(["allow 127.0.0.1:1", "allow 127.0.0.1:2"]);
    expect(m.allowed()).toBe(m.allowed());
    m.inUse = () => [a!, c!];
    expect(lines()).toEqual(["allow 127.0.0.1:1", "allow 127.0.0.1:3"]);
  });
  test("it reads the rules files as little as before", async () => {
    const a = new Model();
    await using s = await begin({ model: "a", models: { a: at(a.url) } });
    file(jh(s.root, "network.rules"), "allow evil.example\n");
    await reload(s);
    expect(s.session.proxy.rules.project.rules).toEqual([]);
  });
});

describe("subagents and profiles that are gone", () => {
  test("one on a gone profile reads that profile's own instruction files in subfolders", async () => {
    const a = new Model(), b = new Model();
    a.answer = ({ last }) => last === "spawn" ? js("api.spawnAgent({task: 'sub'})") : last.startsWith("sub") ? js("api.readFile('deep/x.txt')") : "ok";
    await using s = await begin({ model: "a", models: { a: at(a.url, { instructions: ["OTHER.md"] }), b: at(b.url) } }, { before: p => {
      for (const [f, t] of [["OTHER.md", "top"], ["deep/OTHER.md", "DEEP-OTHER"], ["deep/AGENTS.md", "DEEP-AGENTS"], ["deep/x.txt", "x"]] as const) file(join(p.root, f), t); } });
    settings(s, { model: "b", models: { b: at(b.url) } });
    await reload(s);
    await s.turn("spawn");
    expect(a.said.map(x => x.last).join("\n").match(/DEEP-\w+/g)).toEqual(["DEEP-OTHER"]);
  });
  test("an open subagent keeps the list of instruction files that it started with", async () => {
    const a = new Model();
    a.answer = ({ last }) => last === "spawn" ? js("api.spawnAgent({task: 'sub'}).agent") : last === "again" ? js("api.messageAgent({agent: 'sub-1', message: 'more'})")
      : last.includes("more") && !last.startsWith("Result") ? js("api.readFile('deep/x.txt')") : "ok";
    const models = (...instructions: string[]): Fields => ({ model: "a", models: { a: at(a.url, { instructions }) } });
    await using s = await begin(models("OTHER.md"), { before: p => { for (const [f, t] of [["deep/OTHER.md", "DEEP-OTHER"], ["deep/THIRD.md", "DEEP-THIRD"], ["deep/x.txt", "x"]] as const) file(join(p.root, f), t); } });
    await s.turn("spawn");
    settings(s, models("THIRD.md"));
    await reload(s);
    await s.turn("again");
    expect(a.said.map(x => x.last).join("\n").match(/DEEP-\w+/g)).toEqual(["DEEP-OTHER"]);
  });
  test("a failure names the new entry when its server is gone, or when it started without a key", async () => {
    const a = new Model(), b = new Model(), HINT = "start a new subagent for the new ones";
    a.answer = ({ last }) => last === "spawn" ? js("api.spawnAgent({task: 'sub', model: 'b'})") : last === "again" ? js("api.messageAgent({agent: 'sub-1', message: 'more'})") : "ok";
    for (const [was, now, says] of [[at("http://127.0.0.1:1/v1"), at(b.url), "jharness egress proxy: cannot reach"], [at("https://127.0.0.1:1/v1"), at(b.url), '"cannot reach openai-compatible'],
      [at(b.url, { provider: "anthropic", apiKeyEnv: "NO_KEY" }), at(b.url), "set the environment variable NO_KEY"]] as const) {
      await using s = await begin({ model: "a", models: { a: at(a.url), b: was } });
      await s.turn("spawn");
      expect(a.said.at(-1)!.last).toContain(says);
      expect(a.said.at(-1)!.last).not.toContain(HINT);
      settings(s, { model: "a", models: { a: at(a.url), b: now } });
      await reload(s);
      await s.turn("again");
      expect(a.said.at(-1)!.last).toContain(says);
      expect(a.said.at(-1)!.last).toContain(HINT);
    }
  });
  test("a failure names the new entry only where that may help", async () => {
    const a = new Model(), HINT = "start a new subagent for the new ones";
    let status = 0;
    a.answer = ({ last }) => last === "spawn" ? js("api.spawnAgent({task: 'sub'}).agent") : last.startsWith("again") ? js("api.messageAgent({agent: 'sub-1', message: 'more'})")
      : status > 0 && last.includes("more") && !last.startsWith("Result") ? Response.json({ error: { message: "no" } }, { status }) : "ok";
    const models = (more: Fields, rest: Fields = {}): Fields => ({ model: "a", models: { a: at(a.url, more), ...rest } });
    await using s = await begin(models({}));
    await s.turn("spawn");
    const after = async (v: Fields, code: number): Promise<boolean> => { status = code; settings(s, v); await reload(s); await s.turn("again" + code); return a.said.at(-1)!.last.includes(HINT); };
    expect(await after(models({ notes: "x" }), 401), "only the notes changed").toBeFalse();
    expect(await after(models({ model: "m2" }), 400), "not about the key, the address or the model").toBeFalse();
    for (const code of [401, 403, 404]) expect(await after(models({ model: "m2" }), code), String(code)).toBeTrue();
    expect(await after({ model: "b", models: { b: at(a.url) } }, 401), "gone: there is no new one").toBeFalse();
  });
  test("api.saveAgent knows the profiles as they are now", async () => {
    const a = new Model(), save = (model: string): string => `api.saveAgent({name: '${model}-er', scope: 'user', description: 'd', model: '${model}', prompt: 'p'})`;
    a.answer = ({ last }) => last === "save" ? tries(save("c"), save("b")) : "ok";
    await using s = await begin({ model: "a", models: { a: at(a.url), b: at(a.url) } });
    settings(s, { model: "a", models: { a: at(a.url), c: at(a.url) } });
    await reload(s);
    await s.turn("save");
    expect(a.said.at(-1)!.last).toContain(`ok\n"model" b isn't a model profile`);
  });
  test("a default that no profile has is taken at a reload when the start took it, as the command line named another", async () => {
    const a = new Model(), v = (more: Fields): Fields => ({ model: "nobody", models: { a: at(a.url), ...more } });
    await using s = await begin(v({}), { flags: { model: "a" } });
    settings(s, v({ b: at(a.url) }));
    expect(texts(await reload(s))).toEqual(["models: b is new"]);
    settings(s, { model: "nobody", models: { b: at(a.url) } });
    await nothing(s, '"model" names "nobody"');
    settings(s, { model: "b", models: { b: at(a.url) } });
    expect(texts(await reload(s)), "the file is right by itself now").toEqual(["models: a is gone (this session goes on with it until /model NAME), the default is b now (this session stays with a; /model b switches)"]);
  });
});

describe("a bad moment", () => {
  test("until the server has answered /model, the session is on the old profile", async () => {
    const a = new Model(), b = new Model(), gate = Promise.withResolvers<void>();
    await using s = await begin({ model: "a", models: { a: at(a.url), b: at(b.url) } });
    b.holds = gate.promise;
    const switching = s.session.switchModel("b");
    await until("its question", () => b.asked > 0);
    expect(s.session.profile).toBe("a");
    gate.resolve();
    await switching;
    expect(s.session.profile).toBe("b");
  });
  test("a later part that fails takes nothing from what is said of the models", async () => {
    const a = new Model();
    await using s = await begin({ model: "a", models: { a: at(a.url) } });
    settings(s, { model: "a", models: { a: at(a.url), b: at(a.url) } });
    s.session.toolsText = () => Promise.reject(new Error("no tools"));
    await reloadExtensions(s.session, "terminal");
    await s.session.reloaded();
    expect(ended(s)).toMatchObject([{ error: "no tools", models: { profiles: [{ name: "b", what: "new" }] } }]);
  });
  test("what the new server says of its context is part of what is said", async () => {
    const a = new Model(), server = serve({ port: 0, hostname: "127.0.0.1", fetch: r => r.url.endsWith("/v1/models") ? Response.json({ data: [{ id: "m", max_model_len: 16_384 }] }) : new Response(null, { status: 404 }) });
    servers.push(server);
    await using s = await begin({ model: "a", models: { a: at(a.url) } });
    settings(s, { model: "a", models: { a: at(`http://127.0.0.1:${server.port}/v1`) } });
    const said = await reload(s);
    expect(said.notice).toBe(s.session.contextNotice!);
    expect(said.notice).toContain("16,384");
  });
  test("a request under way and its retry end with the old entry, whose address stays open that long", async () => {
    const a = new Model(), b = new Model(), gate = Promise.withResolvers<string>();
    await using s = await begin({ model: "a", models: { a: at(a.url, { apiKeyEnv: "K", retries: 2, retryMaxWait: "1s" }) } }, { secrets: { K: OLD } });
    for (const t of ["one", "two", "three"]) await s.turn(t);
    a.answer = async (_, n) => n === 4 ? new Response("busy", { status: 503, headers: { "retry-after-ms": "300" } }) : n === 5 ? gate.promise : "ok";
    // A compaction is no turn, so the reload doesn't wait for it.
    const compacting = s.loop.compact();
    await until("its request", () => s.of("model.retry").length === 1);
    settings(s, { model: "a", models: { a: at(b.url, { apiKeyEnv: "K" }) } });
    keys(s.home, { K: NEW });
    await reload(s);
    expect(open_(s)).toEqual([`allow ${a.host}`, `allow ${b.host}`].sort());
    await until("the retry", () => a.said.length === 5);
    gate.resolve("a summary");
    await compacting;
    expect(new Set(a.keys)).toEqual(new Set([OLD]));
    expect(open_(s)).toEqual([`allow ${b.host}`]);
    await s.turn("four");
    expect(b.keys).toEqual([NEW]);
  });
  test("during a turn it waits for its end; two at once and a /model end in one state", async () => {
    const a = new Model(), b = new Model(), gate = Promise.withResolvers<string>(), models = (model: string): Fields => ({ model: "a", models: { a: at(a.url), b: at(b.url, { model }) } });
    a.answer = () => gate.promise;
    await using s = await begin(models("one"));
    const turn = s.turn("hi");
    await until("its request", () => a.said.length === 1);
    settings(s, models("two"));
    expect((await reloadExtensions(s.session, "terminal")).waitsFor).toEqual(["main"]);
    await Bun.sleep(50);
    expect(ended(s)).toEqual([]);
    gate.resolve("ok");
    await turn;
    await until("the reload", () => ended(s).length === 1);
    settings(s, models("three"));
    await Promise.all([s.session.switchModel("b"), reloadExtensions(s.session, "terminal"), reloadExtensions(s.session, "terminal"), s.session.switchModel("b")]);
    await until("both", () => ended(s).length === 3);
    await s.session.reloaded();
    expect([s.session.profile, s.loop.provider.model, (s.loop.provider as HttpProvider).profile.baseUrl]).toEqual(["b", "three", b.url]);
  });
  test("a reload waits for a /model that still asks its server, and then changes what that one chose", async () => {
    const a = new Model(), b = new Model(), gate = Promise.withResolvers<void>(), models = (model: string): Fields => ({ model: "a", models: { a: at(a.url), b: at(b.url, { model }) } });
    await using s = await begin(models("one"));
    b.holds = gate.promise;
    const switching = s.session.switchModel("b");
    await until("its question", () => b.asked > 0);
    settings(s, models("two"));
    const reloading = reload(s);
    await Bun.sleep(100);
    expect(ended(s)).toEqual([]);
    gate.resolve();
    await switching;
    expect(texts(await reloading)).toEqual(["models: b has another model id"]);
    expect([s.session.profile, s.loop.provider.model]).toEqual(["b", "two"]);
  });
  test("a session without files leaves its models alone", async () => {
    await using s = await open({ settings: write({ model: "a", models: { a: at("http://127.0.0.1:1/v1") } }) });
    expect(await reload(s)).toBeUndefined();
    expect(names(s)).toEqual(["a"]);
    expect(existsSync(jh(s.home, "settings.json"))).toBeFalse();
  });
});

describe("the words", () => {
  const profile = (p: Fields) => parse(write({ models: { m: { ...at("http://127.0.0.1:1/v1"), ...p } } }), "t").models.all.get("m")!;
  test("name each setting of a profile once", () => {
    const a = profile({}), b = profile({ baseUrl: "http://127.0.0.1:2/v1", model: "n", apiKeyEnv: "K", maxTokens: 9, notes: "n", retries: 1, retryMaxWait: "2s", responseTimeout: "9s", contextWindow: 40_000,
      price: { input: 1, output: 1 }, summaryTokens: 600, compactAt: 0.5, compactBelowTier: false, logBodies: true });
    expect(differences(a, b)).toEqual(["address", "model id", "key name", "maxTokens", "notes", "retries", "retryMaxWait", "responseTimeout", "context window", "price", "summaryTokens", "compactAt",
      "compactBelowTier", "logBodies"]);
    expect(differences(a, a)).toEqual([]);
    expect(differences(a, { ...a, contextWindowSet: false }), "the number may be the default's").toEqual(["context window"]);
  });
  test("an address without user, query and fragment; a message without what may be secret", () => {
    expect(plainAddress("https://u:p@h.example:8/v1?k=1#x")).toBe("https://h.example:8/v1");
    expect(withoutSecrets('baseUrl=ftp://u:p@h/v1?k=1: expected x "sec-ret"', ["sec-ret"])).toBe('baseUrl=ftp://h/v1: expected x "[redacted]"');
  });
  test("a value in a message is a plain short word, or its first four characters", () => {
    const K = "sk-proj-Pasted-9f8e7d6c", F = "/home/u12345678x/.jharness/settings.json", said = (m: string): string => withoutSecrets(`${F}: ${m}`, [], [F]);
    for (const [m, shows] of [[`models.a.${K} is not a known setting`, "models.a.sk-p… is not a known setting"], [`models.a.provider=${K}: expected x`, "models.a.provider=sk-p…: expected x"],
      [`"model" names "${K}", which is not in "models"`, '"model" names "sk-p…", which is not in "models"'], [`unknown key "abcdefghijklmnopqrstuvwxy" (known: a)`, 'unknown key "abcd…" (known: a)'],
      [`a.b="my pass phrase": expected a word`, 'a.b="my p…": expected a word'], [`a.b=my pass: expected a word`, "a.b=my p…: expected a word"],
      [`baseUrl=https://user:${K} @h/v1: expected`, "baseUrl=https://h/v1: expected"], [`baseUrl=https://h/${K}/v1#${K}: expected`, "baseUrl=https://h/sk-p…/v1: expected"],
      [`invalid JSON: Unrecognized token '9f8e7d6c5b': was expecting`, "invalid JSON: Unrecognized token '9f8e…': was expecting"],
      ["a.b=plain-words-and-more-of-them: expected a word", "a.b=plai…: expected a word"], ["a.b=sk-abcdefg: expected a word", "a.b=sk-a…: expected a word"],
      ["a.retryMaxWait=10minutes: expected a duration", "a.retryMaxWait=10minutes: expected a duration"], ["a.baseUrl=ftp://live7f3kd92m/v1: expected a URL", "a.baseUrl=ftp://live…/v1: expected a URL"], ["a.b=ab12cd34.QwErTyUiOp: expected a word", "a.b=ab12…: expected a word"],
      ["models.claude-opus-5-6.price=qwen2.5-coder: expected backgroundQuestionWait", "models.claude-opus-5-6.price=qwen2.5-coder: expected backgroundQuestionWait"]] as const)
      expect(said(m)).toBe(`${F}: ${shows}`);
    expect(plainAddress(`https://us/er:${K}@h/v1`)).toBe("http…");
  });
  test("a message with megabytes in it takes no time that grows faster than it", () => {
    const n = 4_000_000;
    for (const m of [`unknown key "${"a".repeat(n)}" (known: b)`, `x.provider=${"a".repeat(n)}: expected y`, `x ${"a".repeat(n)}`, `x ${"a://".repeat(n / 4)}`, `x=${"=".repeat(n)}`, `x ${'"'.repeat(n)}`, `x=${'"'.repeat(n)}: expected y`, `x ${"a b ".repeat(n / 4)}`,
      `x${" ".repeat(n)}y`]) {
      const t = performance.now();
      withoutSecrets(m, ["some-key"]);
      expect(performance.now() - t, m.slice(0, 20)).toBeLessThan(2500);
    }
  });
});
