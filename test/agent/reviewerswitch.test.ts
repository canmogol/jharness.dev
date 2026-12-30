// /reviewer on|off in a session (spec 257): what the switch silences and what it leaves, for the main agent and a subagent, and starting a reviewer that the
// settings name and disable. How a single change is decided is in test/security/permissions.test.ts.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, truncateSync } from "node:fs";
import { join } from "node:path";
import { find } from "../../src/agent/sessionstate.ts";
import type { Fields } from "../../src/events/json.ts";
import { ReviewerStatus } from "../../src/cli/reviewerstatus.ts";
import { words } from "../../src/events/pieces.ts";
import { folderOf, LAYA, ModelStore } from "../../src/net/modelstore.ts";
import { Executable } from "../../src/process/executables.ts";
import { chmod, cleanUp, file, temp } from "../support/help.ts";
import { until } from "../support/until.ts";
import { Asking, js, logged, open, type Opened, type Places } from "./opened.ts";
import { openSubs } from "./subs.ts";

afterEach(cleanUp);
/** A System One server whose scores are `sure`, or that fails. */
class Server implements Disposable {
  readonly seen: { readonly key: string | null; readonly request: string; readonly agent: string; readonly api: string }[] = [];
  readonly #server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async r => {
    const { state } = await r.json() as { state: { userRequest: string; agent: string; action: { api: string } } };
    this.seen.push({ key: r.headers.get("authorization"), request: state.userRequest, agent: state.agent, api: state.action.api });
    return this.sure === null ? new Response("down", { status: 500 }) : Response.json({ answers: { fits: { noul: this.sure } } });
  } });
  constructor(public sure: number | null = 0.95) {}
  get address(): string { return `127.0.0.1:${this.#server.port}`; }
  settings(more: Fields = {}, others: Fields = {}): string {
    return JSON.stringify({ permissions: { mode: "auto" }, reviewer: { enabled: true, url: `http://${this.address}/v1/systemone`, ...more }, ...others });
  }
  [Symbol.dispose](): void { void this.#server.stop(true); }
}
const write = (...names: string[]): string => js(names.map(n => `try { api.writeFile('${n}', 'x') } catch (e) {}`).join("\n") + "\n'ok'");
const CI = ".github/workflows/release.yml", there = (s: Places, ...names: string[]): boolean[] => names.map(n => existsSync(join(s.root, n)));
/** A stand-in for Laya's process: it loads, then gives every change 0.9. */
const SCORES = `echo '{"event":"load","status":"ok","model":"laya-q8_0","kernel":"fake","loadMs":3}'
while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\\([0-9]*\\).*/\\1/p')
  echo "{\\"id\\":$id,\\"answers\\":{\\"fits\\":{\\"noul\\":0.9}},\\"ms\\":1}"
done`;
const script = (tmp: string, does: string, name = "jharness"): Executable => {
  const f = file(join(tmp, "bin", name), `#!/bin/sh\n${does}\n`);
  chmod(f, 0o755);
  return new Executable("jharness", f);
};
/** Of Laya's size, so that the store counts it as downloaded. */
const weights = ({ home }: Pick<Places, "home">): void => { const f = new ModelStore(folderOf(home)).path(LAYA); file(f, ""); truncateSync(f, LAYA.bytes); };
const LOCAL = (enabled: boolean): string => JSON.stringify({ permissions: { mode: "auto" }, reviewer: { enabled, model: "local" } });
const toggles = (s: Opened): unknown[] => s.of("reviewer.toggled");
const automatic = (s: Opened): string[] => s.session.proxy.rules.automatic!.map(r => r.source).filter(c => c === "action reviewer");

describe("a reviewer that runs", () => {
  test("off silences its scores and failures, not its rule checks; on brings them back", async () => {
    using r = new Server(0.05);
    const ask = new Asking("deny");
    await using s = await open({ settings: r.settings(), prompter: ask.prompter, replies: [write("a.txt"), "1", write("b.txt", CI), "2", write("c.txt"), "3", write("d.txt"), "4"] });
    await s.turn("Say hello");
    expect([there(s, "a.txt"), r.seen.length], "refused by its score").toEqual([[false], 1]);
    expect(s.session.switchReviewer(false)).toBe("off");
    expect(s.session.switchReviewer(false), "once is enough").toBe("unchanged");
    await s.turn("Say hello");
    expect([there(s, "b.txt", CI), r.seen.length]).toEqual([[true, false], 1]);
    expect(ask.ops.map(o => (o.detail!["review"] as Fields)["reason"])).toEqual([expect.stringMatching(/^rule check ci: /)]);
    r.sure = null;
    await s.turn("Say hello");
    expect([there(s, "c.txt"), ask.ops.length, r.seen.length], "nor does one that fails").toEqual([[true], 1, 1]);
    expect(s.session.switchReviewer(true)).toBe("on");
    expect(s.session.switchReviewer(true)).toBe("unchanged");
    await s.turn("Say hello");
    expect([there(s, "d.txt"), ask.ops.length, r.seen.length], "its failure asks again").toEqual([[false], 2, 2]);
    expect(toggles(s)).toEqual([{ on: false, by: "user", checks: true }, { on: true, by: "user", checks: true }]);
    expect(s.of("review.skipped").map(e => e["reason"])).toEqual(["switched off", "switched off"]);
    expect(automatic(s)).toHaveLength(1);
  });
  test("with \"checks\": false nothing of it asks", async () => {
    using r = new Server(0.05);
    const ask = new Asking("deny");
    await using s = await open({ settings: r.settings({ checks: false }), prompter: ask.prompter, replies: [write(CI), "1"] });
    s.session.switchReviewer(false);
    expect(toggles(s)).toEqual([{ on: false, by: "user", checks: false }]);
    await s.turn("Say hello");
    expect([there(s, CI), ask.ops, r.seen]).toEqual([[true], [], []]);
  });
  test("a switch in the middle of a turn counts for the main agent and a subagent", async () => {
    using r = new Server();
    await using s = await openSubs({ settings: r.settings(), ask: new Asking("deny"), replies: [
      js("api.writeFile('a.txt', 'x'); api.writeFile('b.txt', 'x'); api.spawnAgent({task: 'Write c.txt'})"), "done"],
    subs: { "sub-1": [write("c.txt", CI), "sub done"] } });
    s.bus.subscribe(e => { if (e.type === "file.changed" && e.body["path"] === "a.txt") s.session.switchReviewer(false); });
    await s.turn("Write three files");
    expect(there(s, "a.txt", "b.txt", "c.txt", CI)).toEqual([true, true, true, false]);
    const [first, ...later] = r.seen;
    expect(first).toMatchObject({ agent: "main", api: "writeFile" });
    expect(later).toEqual([]);
    expect(s.events.filter(e => e.type === "review.skipped" && e.body["api"] === "writeFile").map(e => e.agent)).toEqual(["main", "sub-1"]);
    expect(s.ask.ops.map(o => o.summary), "the subagent's rule check").toEqual([expect.stringContaining(CI)]);
  });
  test("a resumed session follows the settings again", async () => {
    using r = new Server();
    const s = await open({ settings: r.settings(), prompter: new Asking("deny").prompter, replies: [write("a.txt"), "1"] });
    s.session.switchReviewer(false);
    await s.turn("Write a.txt");
    await s.close();
    expect(r.seen).toEqual([]);
    const at = { tmp: s.tmp, home: s.home, root: s.root };
    await using again = await open({ ...at, settings: r.settings(), prompter: new Asking("deny").prompter, replies: [write("b.txt"), "2"],
      resume: { state: (await find(s.home, s.root, null)), fork: false } });
    await again.turn("Write b.txt");
    expect(r.seen.map(q => q.request)).toEqual(["Write b.txt"]);
    expect(ReviewerStatus.of(logged(again)).lines().map(words).join("\n"), "nor does /reviewer call it off").not.toContain("off for this session");
  });
});

describe("a reviewer that the settings name and disable", () => {
  test("on starts a server's, in the middle of a turn too: allowed in the proxy, with its key, and with the request", async () => {
    using r = new Server();
    const KEY = "made-up-reviewer-key-257", ask = new Asking("deny"), secret = (p: Places): void => { chmod(file(join(p.home, ".jharness/secrets"), `REVIEW_KEY=${KEY}\n`), 0o600); };
    await using s = await open({ settings: r.settings({ enabled: false, apiKeyEnv: "REVIEW_KEY" }), prompter: ask.prompter, before: secret,
      replies: [js(`api.writeFile('a.txt', 'x'); api.writeFile('${CI}', 'x'); 'ok'`), "1"] });
    const done: string[] = [];
    s.bus.subscribe(e => { if (e.type === "file.changed" && e.body["path"] === "a.txt") done.push(s.session.switchReviewer(true)); });
    expect([s.session.reviewerLine, automatic(s)]).toEqual([null, []]);
    await s.turn("Write a.txt and the CI workflow");
    expect(done).toEqual(["started"]);
    expect(r.seen).toEqual([{ key: "Bearer " + KEY, request: "Write a.txt and the CI workflow", agent: "main", api: "writeFile" }]);
    expect([there(s, CI), ask.ops, s.of("network.asked")], "its rule check knows the request too").toEqual([[true], [], []]);
    expect(s.session.reviewerLine).toStartWith("Action reviewer: jev-latest at ");
    const types = s.events.map(e => e.type).filter(t => t.startsWith("reviewer."));
    expect(types).toEqual(["reviewer.ready", "reviewer.toggled"]);
    expect([s.session.switchReviewer(false), s.session.switchReviewer(true)], "no second one starts").toEqual(["off", "on"]);
    expect(s.of("reviewer.ready")).toHaveLength(1);
  });
  test("a missing key, or rules that can't be read, leave it off and nothing behind", async () => {
    using r = new Server();
    const ask = new Asking("deny");
    await using s = await open({ settings: r.settings({ enabled: false, apiKeyEnv: "JH_TEST_UNSET_REVIEWER_KEY" }), prompter: ask.prompter, replies: [write("a.txt", CI), "1"] });
    expect(() => s.session.switchReviewer(true)).toThrow(
      "secret JH_TEST_UNSET_REVIEWER_KEY is not set (set it in the environment or in ~/.jharness/secrets, and start again with jharness --resume)");
    await s.turn("Say hello");
    expect([there(s, "a.txt", CI), r.seen, ask.ops, automatic(s)]).toEqual([[true, true], [], [], []]);
    await using t = await open({ settings: r.settings({ enabled: false }), prompter: ask.prompter });
    const rules = file(join(t.home, ".jharness/network.rules"), "no such line\n");
    expect(() => t.session.switchReviewer(true)).toThrow();
    file(rules, "default ask\n");
    t.session.proxy.reload();
    expect([automatic(t), t.session.reviewerLine, toggles(t), t.of("reviewer.ready")]).toEqual([[], null, [], []]);
    expect(t.session.switchReviewer(true), "once they can").toBe("started");
    expect(automatic(t)).toHaveLength(1);
  });
  test("offline a server on the internet stays out of reach, as at a start", async () => {
    await using s = await open({ settings: JSON.stringify({ offline: true, reviewer: { enabled: false, url: "https://api.example.com/v1/systemone" } }), prompter: new Asking("deny").prompter });
    expect(s.session.switchReviewer(true)).toBe("started");
    expect(automatic(s)).toEqual([]);
  });
  test("none named: nothing starts and nothing is told", async () => {
    await using s = await open({ prompter: new Asking("deny").prompter });
    expect([s.session.switchReviewer(true), s.session.switchReviewer(false), s.session.reviewerLine, toggles(s)]).toEqual(["none", "unchanged", null, []]);
  });
  test("on starts Laya's process once, off and on keep it, and it ends with the session", async () => {
    const tmp = temp(), exe = script(tmp, SCORES), s = await open({ tmp, prompter: new Asking("deny").prompter, modelHelper: () => exe, settings: LOCAL(false),
      replies: [write("a.txt"), "1", write("b.txt"), "2"], before: weights });
    const started = (): Fields[] => s.of("process.started").filter(e => e["executable"] === "jharness");
    expect(started()).toEqual([]);
    expect(s.session.switchReviewer(true)).toBe("started");
    await s.turn("Write a.txt");
    s.session.switchReviewer(false);
    s.session.switchReviewer(true);
    await s.turn("Write b.txt");
    expect([there(s, "a.txt", "b.txt"), s.of("review.verdict").length, started().length]).toEqual([[true, true], 2, 1]);
    await s.close();
    expect(s.of("reviewer.helper.stopped")).toHaveLength(1);
  });
  test("one that isn't downloaded asks about each change until it is off", async () => {
    const ask = new Asking("deny");
    await using s = await open({ settings: LOCAL(false), prompter: ask.prompter,
      replies: [write("a.txt"), "1", write("b.txt"), "2"] });
    file(join(s.home, ".jharness/network.rules"), "no such line\n");
    expect(s.session.switchReviewer(true), "it needs no rule of the proxy's").toBe("missing");
    expect(s.session.reviewerLine).toContain("Laya is not downloaded");
    await s.turn("Write a.txt");
    s.session.switchReviewer(false);
    await s.turn("Write b.txt");
    expect([there(s, "a.txt", "b.txt"), ask.ops.length]).toEqual([[false, true], 1]);
  });
});

describe("a local reviewer that can't score", () => {
  const processes = (s: Opened): number => s.of("process.started").filter(e => e["executable"] === "jharness").length;
  test("downloaded meanwhile: on starts it, once, whether its scores were off or on", async () => {
    for (const off of [true, false]) {
      const tmp = temp(), ask = new Asking("deny"), exe = script(tmp, SCORES);
      await using s = await open({ tmp, settings: LOCAL(true), prompter: ask.prompter, modelHelper: () => exe, replies: [write("a.txt"), "1", write("b.txt", CI), "2"] });
      await s.turn("Write a.txt");
      expect([there(s, "a.txt"), ask.ops.length]).toEqual([[false], 1]);
      if (off) s.session.switchReviewer(false);
      expect([s.session.switchReviewer(true), s.session.switchReviewer(true)], "still missing").toEqual(["missing", "missing"]);
      expect(s.of("reviewer.ready"), "nothing new to tell").toHaveLength(1);
      expect(ReviewerStatus.of(logged(s)).lines().map(words).join("\n"), "the counts stay").toContain("1 failed and asked you");
      weights(s);
      if (off) s.session.switchReviewer(false);
      expect([s.session.switchReviewer(true), s.session.switchReviewer(true)]).toEqual(["started", "unchanged"]);
      expect(s.session.reviewerLine).toContain("nothing leaves the machine");
      await s.turn("Write b.txt and the CI workflow");
      expect([there(s, "b.txt", CI), ask.ops.length, processes(s)], "it knows the request").toEqual([[true, true], 1, 1]);
      expect(toggles(s), "only a switch is one").toHaveLength(off ? 4 : 0);
      expect(ReviewerStatus.of(logged(s)).lines().map(words)[0]).toContain("ready");
    }
  });
  test("missing for another reason: the answer says the new one", async () => {
    let exe: Executable | string = "";
    await using s = await open({ settings: LOCAL(true), prompter: new Asking("deny").prompter, modelHelper: () => exe });
    exe = "others can change /opt/bin/jharness";
    weights(s);
    expect(s.session.switchReviewer(true)).toBe("missing");
    expect(s.session.reviewerLine).toStartWith("Action reviewer: Laya can't run: others can change /opt/bin/jharness, so every review asks you");
  });
  test("its process failed: on starts another at once, its restart left or used up", async () => {
    for (const reviews of [0, 1]) {
      const tmp = temp(), ask = new Asking("deny");
      let exe = script(tmp, "exit 3", "broken");
      const s = await open({ tmp, settings: LOCAL(true), prompter: ask.prompter, modelHelper: () => exe, before: weights,
        replies: [...reviews === 0 ? [] : [write("a.txt"), "1"], write("b.txt"), "2"] });
      await until("its load to fail", () => s.of("reviewer.helper.failed").length === 1);
      if (reviews === 1) await s.turn("Write a.txt");
      expect([ask.ops.length, processes(s)]).toEqual([reviews, 1 + reviews]);
      exe = script(tmp, SCORES);
      expect([s.session.switchReviewer(true), s.session.switchReviewer(true)]).toEqual(["started", "unchanged"]);
      await s.turn("Write b.txt");
      expect([there(s, "a.txt", "b.txt"), ask.ops.length, processes(s)]).toEqual([[false, true], reviews, 2 + reviews]);
      await s.close();
      expect(s.of("reviewer.helper.stopped"), "the one that ran").toHaveLength(1);
    }
  });
  test("a question about a change stays when on starts another", async () => {
    const tmp = temp(), exe = script(tmp, SCORES), done: string[] = [], ask = new Asking(() => { weights(s); done.push(s.session.switchReviewer(true)); return "deny"; });
    await using s: Opened = await open({ tmp, settings: LOCAL(true), prompter: ask.prompter, modelHelper: () => exe, replies: [write("a.txt", "b.txt"), "1"] });
    await s.turn("Write two files");
    expect([done, there(s, "a.txt", "b.txt"), ask.ops.length]).toEqual([["started"], [false, true], 1]);
  });
});
