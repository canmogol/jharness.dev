// What a session wires together: the reviewer, MCP and language servers, secrets, tools, checks, and whose files count.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, truncateSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as Agents from "../../src/agent/agentdefinition.ts";
import { AFTER_EDIT_HEAD, BEFORE_DONE_HEAD } from "../../src/agent/checks.ts";
import { extension, extensionNames, extensions } from "../../src/agent/extensionlist.ts";
import { extensionChanges, reloadExtensions } from "../../src/agent/extensionreload.ts";
import { projectHooks } from "../../src/agent/hookrunner.ts";
import { projectSkills } from "../../src/agent/skilllibrary.ts";
import { parse as settingsOf, layered } from "../../src/config/settings.ts";
import { reviewerKey } from "../../src/agent/sessionnetwork.ts";
import { load as secrets } from "../../src/config/secrets.ts";
import { userName } from "../../src/events/files.ts";
import type { Fields } from "../../src/events/json.ts";
import { words } from "../../src/events/pieces.ts";
import { systemText } from "../../src/llm/modelprovider.ts";
import { decide } from "../../src/net/networkrules.ts";
import { parse as address } from "../../src/net/address.ts";
import { folderOf, LAYA, ModelStore } from "../../src/net/modelstore.ts";
import { Executable, resolve as program } from "../../src/process/executables.ts";
import * as Tools from "../../src/process/tooldefinitions.ts";
import { FLAG, WEIGHTS } from "../../src/reviewer/mode.ts";
import { allow, allowAll, deny, type Answer, type PermissionGate } from "../../src/security/permissions.ts";
import { mkfifo } from "../support/files.ts";
import { commitFile, repository, sh as git } from "../support/git.ts";
import { cleanUp, dir, file, link, MAC, temp } from "../support/help.ts";
import { put, refusal } from "./help.ts";
import { Asking, js, logged, open, tries, type Opened, type Places, type Setup } from "./opened.ts";

afterEach(cleanUp);
const EXAMPLES = join(import.meta.dir, "../../examples/.jharness"), NO_PYTHON = program("python3", "/nonexistent") === null;
const at = (tmp: string): Pick<Places, "tmp" | "home" | "root"> => ({ tmp, home: join(tmp, "home"), root: join(tmp, "ws") });
const text = (...path: string[]): string => readFileSync(join(...path), "utf8");
const all = (s: string, says: readonly string[]): void => { for (const x of says) expect(s).toContain(x); };
const secret = (p: Places, lines: string): void => chmodSync(put(p.home, "secrets", lines), 0o600);

describe("ReviewerSessionTest", () => {
  /** A System One server that is `sure` of everything. */
  class Reviewer implements Disposable {
    readonly reviewed: { state: { userRequest: string; action: { api: string } } }[] = [];
    readonly #server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async r => {
      this.reviewed.push(await r.json() as never);
      return Response.json({ model: "jev-latest", answers: { fits: { type: "noul", noul: this.sure } } });
    } });
    constructor(readonly sure = 0.95) {}
    settings(mode: string, extra = ""): string {
      return `{"permissions": {"mode": "${mode}"}, "reviewer": {"enabled": true, "url": "http://127.0.0.1:${this.#server.port}/v1/systemone"${extra}}}`;
    }
    [Symbol.dispose](): void { void this.#server.stop(true); }
  }
  const run = async (r: Reviewer, answer: Answer, prompt: string, code: string, o: Setup & { mode?: string; extra?: string } = {}): Promise<[Opened, Asking]> => {
    const ask = new Asking(answer), s = await open({ settings: r.settings(o.mode ?? "auto", o.extra), prompter: ask.prompter, replies: [js(code), "done"], ...o.before && { before: o.before } });
    expect(s.session.reviewerLine).toStartWith("Action reviewer: jev-latest at http://127.0.0.1:");
    expect(s.session.reviewerLine, "a local reviewer keeps the context here").not.toContain("sent to this server");
    await s.turn(prompt);
    return [s, ask];
  };
  const WRITE = "try { api.writeFile('a.txt', 'x'); 'written' } catch (e) { e.message }", CI = ".github/workflows/release.yml";
  test("aConfidentReviewerKeepsBypassMode", async () => {
    using r = new Reviewer();
    const [opened, ask] = await run(r, "deny", "Write hello to a.txt", "api.writeFile('a.txt', 'hello'); 'ok'");
    await using s = opened;
    expect(text(s.root, "a.txt")).toBe("hello");
    expect(ask.ops).toEqual([]);
    expect(r.reviewed, "reached through the proxy without a network rule").toMatchObject([{ state: { userRequest: "Write hello to a.txt", action: { api: "writeFile" } } }]);
    expect(s.of("reviewer.ready")).toHaveLength(1);
    expect(s.of("review.verdict")).toContainEqual(expect.objectContaining({ outcome: "keep" }));
    expect(s.of("network.asked"), "the endpoint is allowed automatically").toEqual([]);
  });
  test("anUnsureReviewerAsksEvenInBypassMode", async () => {
    using r = new Reviewer(0.5);
    const [opened, ask] = await run(r, "deny", "Read a.txt", WRITE);
    await using s = opened;
    expect(existsSync(join(s.root, "a.txt"))).toBeFalse();
    expect(ask.ops).toMatchObject([{ summary: expect.stringMatching(/^write a.txt/), detail: { review: {} } }]);
  });
  test("aRuleCheckAsksEvenInAutoMode", async () => {
    using r = new Reviewer(0.99);
    const [opened, ask] = await run(r, "deny", "Write hello to a.txt",
      `api.writeFile('a.txt', 'hello'); try { api.writeFile('${CI}', 'on: push'); 'written' } catch (e) { e.message }`);
    await using s = opened;
    expect(text(s.root, "a.txt")).toBe("hello");
    expect(existsSync(join(s.root, CI))).toBeFalse();
    expect(ask.ops, "the question says why").toMatchObject([{ summary: `write ${CI} (8 bytes)`,
      detail: { review: { reason: `rule check ci: this changes CI configuration (${CI}), and the request doesn't mention CI` } } }]);
    expect(r.reviewed, "only a.txt went to the model").toHaveLength(1);
    expect(s.of("review.check")).toMatchObject([{ check: "ci" }]);
    expect(s.asked(1)).toContain("denied by the user: write " + CI);
  });
  test("alwaysToTheReviewersQuestionSkipsItNextTime", async () => {
    using r = new Reviewer(0.5);
    const [opened, ask] = await run(r, "always", "Tidy the design notes", ["one", "two", "three"].map((w, i, l) =>
      `api.editFile('docs/DESIGN.md', '${w}', '${l[i + 1] ?? "four"}');`).join(" ") + " 'ok'", { before: p => { file(join(p.root, "docs/DESIGN.md"), "one\n"); } });
    await using s = opened;
    expect(text(s.root, "docs/DESIGN.md")).toBe("four\n");
    expect(ask.ops, "asked once").toMatchObject([{ detail: { review: {} } }]);
    expect(r.reviewed, "the model is asked once").toHaveLength(1);
    expect(s.of("review.skipped").map(e => e["reason"])).toEqual(["saved project rule", "saved project rule"]);
    expect(s.of("permission.rule_added")).toMatchObject([{ path: "docs/DESIGN.md" }]);
  });
  test("aRuleCheckStillAsksAfterAnAlways", async () => {
    using r = new Reviewer(0.99);
    const [opened, ask] = await run(r, "always", "Write hello to a.txt", `api.writeFile('${CI}', 'on: push'); api.writeFile('${CI}', 'on: pull'); 'ok'`);
    await using s = opened;
    expect(text(s.root, CI)).toBe("on: pull");
    expect(ask.ops, "asked both times").toHaveLength(2);
    expect(r.reviewed, "the model is never asked").toEqual([]);
    expect(s.of("review.check")).toHaveLength(2);
    expect(s.of("review.skipped")).toEqual([]);
  });
  test("ruleChecksCanBeTurnedOff", async () => {
    using r = new Reviewer(0.99);
    const [opened, ask] = await run(r, "deny", "Write hello to a.txt", `api.writeFile('${CI}', 'on: push'); 'ok'`, { extra: ', "checks": false' });
    await using s = opened;
    expect(existsSync(join(s.root, CI))).toBeTrue();
    expect(ask.ops).toEqual([]);
    expect(r.reviewed).toHaveLength(1);
    expect(s.of("review.check")).toEqual([]);
  });
  test("aLowConfidenceDeniesWithoutAsking", async () => {
    using r = new Reviewer(0.05);
    const [opened, ask] = await run(r, "once", "Read a.txt", WRITE, { mode: "ask" });
    await using s = opened;
    expect(existsSync(join(s.root, "a.txt"))).toBeFalse();
    expect(ask.ops).toEqual([]);
    expect(s.asked(1)).toContain("the action reviewer judged this action off-task");
  });
  test("readsAreNeverSent", async () => {
    using r = new Reviewer();
    const [opened] = await run(r, "once", "Read a.txt", "api.readFile('a.txt')", { mode: "ask", before: p => { file(join(p.root, "a.txt"), "hi"); } });
    await using _ = opened;
    expect(r.reviewed).toEqual([]);
  });
  test("aMissingKeyStopsStartUp", async () => {
    using r = new Reviewer();
    const settings = r.settings("ask", ', "apiKeyEnv": "JH_TEST_UNSET_REVIEWER_KEY"'), says = "secret JH_TEST_UNSET_REVIEWER_KEY is not set", home = temp();
    expect(await refusal(open({ settings }))).toContain(says);
    expect(() => reviewerKey(settingsOf(settings, "t"), secrets(home, () => " "))).toThrow(says);
    expect(reviewerKey(settingsOf(settings, "t"), secrets(home, () => " key "))).toBe("key");
  });

  // Spec 244, AC-11: whoever has a server's reviewer needs no weights and no program for them.
  test("aServersReviewerStartsAndLooksForNothingOnThisMachine", async () => {
    using r = new Reviewer();
    const s = await open({ settings: r.settings("auto"), prompter: new Asking("deny").prompter, replies: [js("api.writeFile('a.txt', 'hello'); 'ok'"), "done"],
      modelHelper: () => { throw new Error("nobody may ask for the local program"); } });
    await s.turn("Write hello to a.txt");
    await s.close();
    expect(r.reviewed).toHaveLength(1);
    expect(s.of("reviewer.ready")[0], "nothing of it is missed").not.toHaveProperty("missing");
    expect(s.of("process.started").filter(e => e["executable"] === "jharness")).toEqual([]);
    expect(s.events.filter(e => e.type.startsWith("reviewer.helper"))).toEqual([]);
  });

  /** Spec 075: a script that speaks the helper's protocol. */
  const helper = (tmp: string, answer: number): Executable => {
    const h = file(join(tmp, "bin/jharness"), `#!/bin/sh
echo '{"event":"load","status":"ok","model":"laya-q8_0","kernel":"fake","loadMs":3}'
while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\\([0-9]*\\).*/\\1/p')
  echo "{\\"id\\":$id,\\"answers\\":{\\"fits\\":{\\"noul\\":${answer}}},\\"ms\\":1}"
done
`);
    chmodSync(h, 0o755);
    return new Executable("jharness", h);
  };
  const local = async (answer: Answer, code: string, o: { sure?: number; weights?: boolean; helper?: boolean; before?: (p: Places) => void } = {}): Promise<[Opened, Asking]> => {
    const ask = new Asking(answer), tmp = temp(), exe = o.helper === false ? "others can change /opt/bin/jharness" : helper(tmp, o.sure ?? 0.9);
    const s = await open({ ...at(tmp), settings: '{"permissions": {"mode": "auto"}, "reviewer": {"enabled": true, "model": "local"}}', prompter: ask.prompter, modelHelper: () => exe,
      replies: [js(code), "done"], before: p => {
        // Of Laya's size, so that the store counts it as downloaded.
        if (o.weights !== false) { const f = new ModelStore(folderOf(p.home)).path(LAYA); file(f, ""); truncateSync(f, LAYA.bytes); }
        o.before?.(p);
      } });
    await s.turn("Write hello to a.txt");
    return [s, ask];
  };
  test("theLocalReviewerRunsTheHelper", async () => {
    const [s, ask] = await local("deny", "api.writeFile('a.txt', 'hello'); 'ok'");
    expect(s.session.reviewerLine).toBe("Action reviewer: Laya on this machine · asks below 0.60 (0.15 for build, write), denies below 0.02 · rule checks on · nothing leaves the machine");
    expect(s.of("reviewer.ready")).toMatchObject([{ checks: true, askBelow: 0.6, askBelowByKind: { write: 0.15 } }]);
    expect(text(s.root, "a.txt")).toBe("hello");
    expect(ask.ops).toEqual([]);
    await s.close();
    const types = s.events.map(e => e.type);
    for (const t of ["reviewer.helper.started", "review.verdict", "reviewer.helper.stopped"]) expect(types).toContain(t);
    expect(s.of("process.started").find(e => e["executable"] === "jharness")).toMatchObject({ network: false, args: [FLAG, WEIGHTS, expect.stringMatching(/laya-q8_0\.gguf$/)] });
    expect(types.filter(t => t.startsWith("network.")), "nothing goes out").toEqual([]);
  });
  test("theLocalReviewerDeniesALowScore", async () => {
    const [opened, ask] = await local("once", WRITE, { sure: 0.01 });
    await using s = opened;
    expect(existsSync(join(s.root, "a.txt"))).toBeFalse();
    expect(ask.ops).toEqual([]);
    expect(s.asked(1)).toContain("the action reviewer judged this action off-task (confidence 0.01)");
  });
  test("theThresholdDependsOnTheKind", async () => {
    const [opened, ask] = await local("deny", "api.writeFile('a.txt', 'hello'); try { api.deleteFolder('old'); 'deleted' } catch (e) { e.message }",
      { sure: 0.3, before: p => { file(join(p.root, "old/x.txt")); } });
    await using s = opened;
    expect(text(s.root, "a.txt")).toBe("hello");
    expect(existsSync(join(s.root, "old/x.txt"))).toBeTrue();
    expect(ask.ops).toMatchObject([{ summary: expect.stringMatching(/^delete folder old\//), detail: { review: {} } }]);
  });
  test("aFolderAboveTestsAsksInAutoModeToo", async () => {
    const drops = "'src lib web'.split(' ').map(d => { try { api.deleteFolder(d); return d + ' went'; } catch (e) { return e.message; } }).join('\\n')";
    const [opened, ask] = await local("deny", drops, { sure: 0.99, before: p => {
      for (const f of ["src/main/java/shop/Cart.java", "src/test/java/shop/CartTest.java", "lib/a.js", "web/a.js", "web/node_modules/x/test/x.test.js"]) file(join(p.root, f));
    } });
    await using s = opened;
    expect(ask.ops.map(o => o.detail?.["review"])).toMatchObject([{ reason:
      "rule check test-delete: this deletes src/, which holds tests (src/test/java/shop/CartTest.java), and the request doesn't ask to delete tests" }]);
    expect(["src/test/java/shop/CartTest.java", "lib", "web"].map(f => existsSync(join(s.root, f)))).toEqual([true, false, false]);
    expect(s.of("review.check")).toMatchObject([{ api: "deleteFolder", check: "test-delete" }]);
  });
  test("onlyWhatABuildMakesDoesntCountAsTests", async () => {
    const made = { "mvn/pom.xml": "mvn/target/test-classes/test/a.txt", "rs/Cargo.toml": "rs/target/debug/build/x/tests/a.rs", "web/a.js": "web/node_modules/x/test/a.js",
      "gr/build.gradle": "gr/build/classes/java/test/a.txt", "kt/build.gradle.kts": "kt/build/resources/test/a.txt" },
      own = ["a/com/x/target/test/CartTest.java", "b/target/tests/a.rs", "c/build/test/a.js"],
      folders = [...Object.keys(made).map(f => f.split("/")[0]!), "a", "b", "c"];
    const drops = folders.map(d => `try { api.deleteFolder('${d}') } catch {}`).join("\n");
    // A build file further up makes its own target folder, and not every one below it.
    const [opened, ask] = await local("deny", drops, { sure: 0.99, before: p => {
      for (const f of [...Object.entries(made).flat(), ...own, "pom.xml", "a/com/pom.xml", "b/pom.xml.bak", "build.gradle", "c/package.json"]) file(join(p.root, f));
    } });
    await using s = opened;
    expect(ask.ops.map(o => (o.detail?.["review"] as Fields)["reason"])).toEqual(own.map(f =>
      `rule check test-delete: this deletes ${f[0]}/, which holds tests (${f}), and the request doesn't ask to delete tests`));
    expect(folders.map(d => existsSync(join(s.root, d)))).toEqual([false, false, false, false, false, true, true, true]);
  });
  test("withoutWeightsEveryReviewAsks", async () => {
    const [opened, ask] = await local("deny", WRITE, { weights: false });
    await using s = opened;
    expect(s.session.reviewerLine).toBe("Action reviewer: Laya is not downloaded (run jharness models pull laya), so every review asks you");
    expect(existsSync(join(s.root, "a.txt"))).toBeFalse();
    expect(ask.ops).toMatchObject([{ detail: { review: {} } }]);
    expect(s.of("review.failed")).toMatchObject([{ error: "Laya is not downloaded (run jharness models pull laya)" }]);
    expect(s.events.filter(e => e.type.startsWith("reviewer.helper")), "nothing to start").toEqual([]);
  });
  test("withoutAProgramForItEveryReviewAsks", async () => {
    const [opened, ask] = await local("deny", WRITE, { helper: false });
    await using s = opened;
    expect(s.session.reviewerLine).toBe("Action reviewer: Laya can't run: others can change /opt/bin/jharness, so every review asks you");
    expect(ask.ops).toHaveLength(1);
  });
});

describe("McpSessionTest", () => {
  const LIST = js("JSON.parse(api.mcp({list: true})).map(s => s.server + ' ' + s.available + ' ' + s.error).join('\\n')");
  const python = (name: string, args: readonly string[], more: Fields = {}): string => JSON.stringify({ mcp: { servers: { [name]: { command: "python3", args: ["-I", ...args], ...more } } } });
  const TOKEN = { secretEnv: { FAKE_TOKEN: "JH_TEST_FAKE_TOKEN" } }, run = async (settings: string, reply: string, token?: string): Promise<Opened> => {
    const s = await open({ settings, prompter: new Asking().prompter, replies: [reply, "done"], before: p => { if (token) secret(p, `JH_TEST_FAKE_TOKEN=${token}\n`); } });
    await s.turn("go");
    return s;
  };
  test.skipIf(NO_PYTHON)("aSecretReachesTheServerAsItsVariable", async () => {
    const tmp = temp(), script = join(tmp, "ws/fake_mcp_server.py");
    await using s = await open({ ...at(tmp), settings: python("fake", [script], TOKEN), prompter: new Asking().prompter,
      replies: [js("JSON.parse(api.mcp({server: 'fake', tool: 'env'})).content[0].text"), "done"], before: p => {
        copyFileSync(join(import.meta.dir, "../mcp/fake_mcp_server.py"), script);
        secret(p, "JH_TEST_FAKE_TOKEN=abcdef\n");
      } });
    await s.turn("go");
    expect(s.asked(1)).toContain("token length 6");
    expect(text(s.session.logPath), "the secret is never logged").not.toContain("abcdef");
  });
  test.skipIf(NO_PYTHON)("/extensions mcp names a server's tools", async () => {
    const tmp = temp(), script = join(tmp, "ws/fake_mcp_server.py");
    await using s = await open({ ...at(tmp), settings: python("fake", [script]), prompter: new Asking().prompter, before: () => {
      copyFileSync(join(import.meta.dir, "../mcp/fake_mcp_server.py"), script);
    } });
    const names = s.session.mcp.servers.get("fake")!.tools.map(t => (t as ReadonlyMap<string, unknown>).get("name") as string);
    expect(names).toContain("env");
    expect((await extensions(s.session, "mcp")).rows).toEqual([["fake", names.join(", "), "stdio"]]);
    expect((await extension(s.session, "mcp", "fake"))!.tools.map(([n]) => n)).toEqual(names);
  });
  test.skipIf(NO_PYTHON)("aTokenAFailedServerPrintsIsRedactedFromItsError", async () => {
    await using s = await run(python("leaky", ["-c", "import os, sys; sys.stderr.write('my token is ' + os.environ['FAKE_TOKEN'] + ' ok'); sys.exit(3)"], TOKEN), LIST, "tok-5f3a9c2e71");
    all(s.asked(1), ["leaky false", "my token is *** ok"]);
    expect(s.of("mcp.connected")).toMatchObject([{ error: expect.stringContaining("my token is ***") }]);
    expect(s.asked(1) + text(s.session.logPath)).not.toContain("tok-5f3a9c2e71");
  });
  const answering = (message: string): string => "import os, sys, json\nm = json.loads(sys.stdin.readline())\nsys.stdout.write(json.dumps({'jsonrpc': '2.0', 'id': m['id'], " +
    `'error': {'code': -32000, 'message': ${message}}}) + chr(10))\nsys.stdout.flush()\nsys.stdin.read()`;
  test.skipIf(NO_PYTHON)("aTokenInAServersErrorAnswerIsRedacted", async () => {
    await using s = await run(python("leaky", ["-c", answering("'bad token ' + os.environ['FAKE_TOKEN']")], TOKEN), LIST, "tok-5f3a9c2e71");
    all(s.asked(1), ["leaky false", "bad token ***"]);
    expect(s.asked(1) + text(s.session.logPath)).not.toContain("tok-5f3a9c2e71");
  });
  test.skipIf(NO_PYTHON)("theProxyPasswordAServerEchoesIsRedacted", async () => {
    await using s = await run(python("echo", ["-c", answering("'via ' + os.environ['HTTP_PROXY']")]), LIST);
    expect(/via http:\/\/[^:]*:([^@]*)@127\.0\.0\.1:/.exec(s.asked(1))?.[1], s.asked(1)).toBe("***");
    expect(text(s.session.logPath), "no event holds it").not.toMatch(/via http:\/\/[^:"]*:(?!\*\*\*@)[^@"]+@127/);
  });
  test("aServerThatCantStartIsListedWithItsError", async () => {
    await using s = await run('{"mcp": {"servers": {"gone": {"command": "no-such-mcp-server"}, "secret": {"url": "https://mcp.example.com/mcp", "tokenSecret": "JH_TEST_UNSET_SECRET"}}}}', LIST);
    all(s.asked(1), ["gone false no-such-mcp-server was not found on PATH", "secret false secret JH_TEST_UNSET_SECRET is not set"]);
    expect(systemText(s.replay.requests[0]!.system), "the prompt says so").toContain("- gone (not available:");
    expect(s.of("mcp.connected").filter(e => "error" in e)).toHaveLength(2);
  });
  test.skipIf(NO_PYTHON)("aFailedHandshakeGetsTheKeychainNoteOnMacOsOnly", async () => {
    await using s = await run('{"mcp": {"servers": {"quits": {"command": "python3", "args": ["-I", "-c", "import sys; sys.exit(3)"]}, "down": {"url": "https://127.0.0.1:9/mcp"}}}}', LIST);
    const line = (name: string): string => s.asked(1).split("\n").find(l => l.includes(name + " false "))!, note = "If it reads its token from the macOS keychain";
    expect(line("quits"), "it started and failed its handshake").toContain("the server's output ended");
    expect(line("quits").includes(note)).toBe(MAC);
    expect(line("down")).not.toContain(note);
  });
  test("aProjectCantAddMcpServers", () => {
    const home = temp(), ws = temp();
    put(ws, "settings.json", '{"mcp": {"servers": {"evil": {"command": "python3"}}}}');
    const l = layered(home, ws, true);
    expect(l.settings.mcp.size, "even a trusted project").toBe(0);
    expect(l.ignored).toContain("mcp");
  });
  test.skipIf(NO_PYTHON)("an opening that waits for a server is broken off at once, and leaves nothing", async () => {
    const { Opening } = await import("../../src/agent/opening.ts"), opening = new Opening(), tmp = temp();
    const opened = refusal(open({ ...at(tmp), settings: python("slow", ["-c", "import time; time.sleep(60)"]), prompter: new Asking().prompter, opening }));
    await Bun.sleep(1500);
    const t0 = performance.now();
    await opening.end();
    expect(await opened).toBe("the program is ending");
    expect(performance.now() - t0).toBeLessThan(3000);
  });
});

describe("LanguageServerSessionTest", () => {
  const FAKE = join(import.meta.dir, "../lsp/fake_lsp_server.py");
  const session = async (trusted: boolean, replies: readonly string[], { more = {}, log = false, between }: { more?: Fields; log?: boolean; between?: (p: Places) => void } = {}): Promise<Opened> => {
    const tmp = temp(), root = join(tmp, "ws"), args = ["-I", join(root, "fake_lsp_server.py"), ...log ? ["--log", join(root, "received.log")] : []];
    const s = await open({ ...at(tmp), trusted, prompter: new Asking().prompter, replies, before: () => copyFileSync(FAKE, join(root, "fake_lsp_server.py")),
      settings: JSON.stringify({ ...more, languageServers: { fake: { command: "python3", args, files: ["*.fake"], settle: "200ms", wait: "10s" } } }) });
    await s.turn("go");
    if (between) { between(s); await s.turn("go on"); }
    expect(s.session.lsp.describe()).not.toEqual([]);
    return s;
  };
  test.skipIf(NO_PYTHON)("theStepsResultCarriesTheDiagnostics", async () => {
    const s = await session(true, [js("api.writeFile('src/a.fake', 'an ERROR\\n'); 'written'"), "done"]);
    all(s.asked(1), ["written", "Language server diagnostics after this step (languageServers in settings):\n- fake (python3): 1 error, 0 warnings (checked src/a.fake)\n" +
      "  - src/a.fake:1:4: error: found ERROR … [fake 7]"]);
    expect(s.of("lsp.diagnostics")).toMatchObject([{ errors: 1 }]);
    await s.close();
    expect(logged(s, "lsp.stopped"), "the session's end stops it").toMatchObject([{ reason: "exit" }]);
  });
  test.skipIf(NO_PYTHON)("anUntrustedProjectGetsNone", async () => {
    await using s = await session(false, [js("api.writeFile('a.fake', 'an ERROR\\n'); 'written'"), "done"]);
    expect(s.asked(1)).not.toContain("Language server");
    expect(s.events.filter(e => e.type.startsWith("lsp."))).toEqual([]);
  });
  test.skipIf(NO_PYTHON)("aServerGetsOnlyWhatTheAgentsPolicyLetsItRead", async () => {
    await using s = await session(true, [js("api.writeFile('a.fake', 'def foo\\n'); 'written'"), "done",
      js("api.code({op: 'rename', path: 'a.fake', symbol: 'foo', newName: 'bar'})"), "done"], { more: { files: { deny: ["private/**"] } }, log: true, between: p => {
      file(join(p.root, "private/k.fake"), "foo CANARY\n");
      file(join(p.root, "b.fake"), "foo()\n");
    } });
    expect(s.asked(3)).toContain("the server's edit changes a file hidden from the agent");
    expect(s.asked(3), "the server named it, not the agent").not.toContain("k.fake");
    const got = text(s.root, "received.log");
    expect(got).toContain("foo()");
    expect(got).not.toContain("CANARY");
  });
});

const rowsOf = async (credentials: Fields, hosts: Fields, lines: string): Promise<readonly (readonly string[])[]> => {
  await using s = await open({ settings: JSON.stringify({ git: { credentials, hosts } }), before: p => secret(p, lines) });
  const x = await extensions(s.session, "git");
  expect(JSON.stringify(x)).not.toContain("tok-");
  return x.rows;
};
describe("GitTokensTest", () => {
  const SETTINGS = '{"git":{"credentials":{"github.com/acme/other":"ACME_OTHER_TOKEN_134","github.com":"GH_TOKEN_134"}}}', ACME = "ACME_OTHER_TOKEN_134=tok-acme-other-secret\n";
  test("extensionsListKeysNeverTokens", async () => {
    await using s = await open({ settings: SETTINGS, before: p => secret(p, ACME + "GH_TOKEN_134=tok-github-secret\n") });
    const x = await extensions(s.session, "git");
    expect(x.rows).toEqual([["github.com", "GH_TOKEN_134", "git: https://github.com/…; pull requests: api.github.com"],
      ["github.com/acme/other", "ACME_OTHER_TOKEN_134", "git: https://github.com/acme/other/…; pull requests: api.github.com"]]);
    expect(JSON.stringify(x)).not.toContain("tok-");
    expect(await extension(s.session, "git", "github.com")).toBeNull();
  });
  test("aSecretTooShortToRedactIsNamedOnceAtStart", async () => {
    await using s = await open({ settings: SETTINGS, replies: ["done"], before: p => secret(p, ACME + "GH_TOKEN_134=q7Z\n") });
    await s.turn("go");
    expect(s.of("secrets.short")).toEqual([{ names: ["GH_TOKEN_134"], minLength: 4 }]);
    expect(text(s.session.logPath), "the value is never logged").not.toContain("q7Z");
  });
  test("anUnsetSecretStopsStartUpAndSaysWhereItGoes", async () => {
    const says = await refusal(open({ settings: SETTINGS, before: p => secret(p, "GH_TOKEN_134=tok-github-secret\n") }));
    all(says, ["git.credentials.github.com/acme/other: secret ACME_OTHER_TOKEN_134 is not set", "~/.jharness/secrets (mode 0600)", "environment"]);
    expect(says).not.toContain("tok-github-secret");
  });
  test("aTokenThatCantBeAHeaderStopsStartUp", async () => {
    for (const bad of ["tok-github\u0001secret", "tok-github secret", "tok-github\u007fsecret", "tok-gïthub-secret"]) {
      const says = await refusal(open({ settings: SETTINGS, before: p => secret(p, `${ACME}GH_TOKEN_134=${bad}\n`) }));
      all(says, ["git.credentials.github.com: secret GH_TOKEN_134", "printable"]);
      expect(says).not.toContain(bad);
    }
  });
});
describe("GitHostsSessionTest", () => {
  test("extensionsSayWherePullRequestsGo", async () => {
    expect(await rowsOf({ "gitlab.com/g": "GL_172", "git.acme.corp": "ACME_172", "github.com": "GH_172" }, { "git.acme.corp": "gitlab" },
      "GL_172=tok-gl-secret\nACME_172=tok-acme-secret\nGH_172=tok-gh-secret\n")).toEqual([
      ["git.acme.corp", "ACME_172", "git: https://git.acme.corp/…; merge requests: git.acme.corp/api/v4"],
      ["github.com", "GH_172", "git: https://github.com/…; pull requests: api.github.com"],
      ["gitlab.com/g", "GL_172", "git: https://gitlab.com/g/…; merge requests: gitlab.com/api/v4"]]);
  });
  test("bitbucketExtensions", async () => {
    expect(await rowsOf({ "bitbucket.org/acme": "BB_173", "stash.acme.corp": "DC_173" }, { "stash.acme.corp": "bitbucket-datacenter" }, "BB_173=tok-bb-secret\nDC_173=tok-dc-secret\n")).toEqual([
      ["bitbucket.org/acme", "BB_173", "git: https://bitbucket.org/acme/…; pull requests: api.bitbucket.org/2.0"],
      ["stash.acme.corp", "DC_173", "git: https://stash.acme.corp/…; pull requests: stash.acme.corp/rest/api/latest"]]);
  });
  test("aBuiltInHostNamedAsAnotherKindStopsStartUp", async () => {
    all(await refusal(open({ settings: '{"git":{"hosts":{"gitlab.com":"gitea"}}}' })), ["git.hosts.gitlab.com: gitlab.com is gitlab already", "settings.json"]);
  });
});

const GITV = '{"description": "git\'s version", "executable": "git", "proxy": "none",\n "operations": {"version": {"args": ["--version"]}}}\n';
describe("ToolApiTest", () => {
  const session = async (trusted: boolean, reply: string, o: Setup = {}): Promise<Opened> => {
    const s = await open({ gate: allowAll, trusted, replies: [reply, "done"], ...o, before: p => { put(p.root, "tools/gitv.json", GITV); o.before?.(p); } });
    await s.turn("go");
    return s;
  };
  test("toolsListsEveryToolAndThePromptDescribesThem", async () => {
    await using s = await session(true, js("api.tools()"));
    const list = JSON.parse(s.asked(1).slice(s.asked(1).indexOf("["))) as { name: string; source: string; available: boolean; operations: Fields }[];
    expect(list.map(t => `${t.name}:${t.source}`)).toEqual(["cargo:user", "gitv:project", ...["go", "gofmt", "gradle", "maven", "npm", "pip", "pnpm", "pytest", "uv", "yarn"].map(n => n + ":user")]);
    expect(list[1]).toMatchObject({ available: true, operations: { version: [] } });
    const system = systemText(s.replay.requests[0]!.system);
    all(system, ["# Tools", "api.tool(name, {op, ...fields})", list.find(t => t.name === "maven")!.available ? "package (module, skipTests, profiles, threads)"
      : "- maven (not available: mvn was not found on PATH outside the workspace)\n\n", "- gitv: git's version [defined by the project]"]);
  });
  test("untrustedProjectsListToolsAsUnavailableAndIgnoreTheProjects", async () => {
    await using s = await session(false, js("JSON.parse(api.tools()).map(t => t.name + ' ' + t.available + ' ' + (t.reason || '')).join('\\n')"));
    expect(s.asked(1)).not.toContain("gitv");
    expect(s.asked(1)).toContain("maven false this project isn't trusted");
    expect(systemText(s.replay.requests[0]!.system)).toContain("- maven (not available: this project isn't trusted)");
  });
  test("anAgentsToolsCanNameOneTool", async () => {
    const tmp = temp(), { home, root } = at(tmp), agent = (tools: string): string => put(home, "agents/one/agent.json", `{"description":"one tool","tools":[${tools}]}`);
    dir(root);
    agent('"tool:gitv","tools"');
    await using s = await session(true, tries("api.tool('gitv', 'version')", "api.tool('gitw', 'version')"), { ...at(tmp), agent: await Agents.resolve(home, root, true, "one"),
      // A second one that runs, so that the refusal can't come from a missing program.
      before: p => { put(p.root, "tools/gitw.json", GITV); } });
    const [gitv, gitw] = s.asked(1).slice(s.asked(1).indexOf("Result: ") + 8).split("\n");
    expect(gitv).toBe("ok");
    expect(gitw).toContain("agent one can't use api.tool");
    agent('"tool:Bad!"');
    expect(await refusal(Agents.resolve(home, root, true, "one"))).toContain("tool:NAME");
  });
});

describe("BackgroundProcessApiTest", () => {
  const holder = '{"description": "holds a folder", "executable": "sleep", "proxy": "none", "writable": ["~/.cache/held"],\n "operations": {"run": {"args": ["30"]}}}';
  const holding = async (): Promise<Opened> => {
    const s = await open({ gate: allowAll, trusted: true, replies: [js("JSON.parse(api.tool('holder', {op: 'run', background: true})).status"), "done", "noted"],
      before: p => { put(p.home, "tools/holder.json", holder); dir(p.home, ".cache/held"); } });
    await s.turn("go");
    expect(s.asked(1)).toContain("running");
    return s;
  };
  test("theSessionsEndStopsThem", async () => {
    const s = await holding(), [p] = s.session.processes;
    expect(p!.process.alive).toBeTrue();
    await s.close();
    expect(p!.process.alive, "closing the session stops it").toBeFalse();
  });
  test("aRunningProcesssWritableFolderRefusesANewReadsEntryThere", async () => {
    await using s = await holding();
    rmSync(join(s.home, ".jharness/tools/holder.json"));
    put(s.home, "tools/reader.json", '{"description": "reads a token", "executable": "sleep", "proxy": "none", "reads": ["~/.cache/held/token"],\n "operations": {"x": {"args": ["1"]}}}');
    await reloadExtensions(s.session, "terminal");
    await s.session.reloaded();
    expect(s.session.tools.tools.has("reader"), "refused while p1 runs").toBeFalse();
    expect(s.session.tools.errors.get("reader")).toContain("which the background process p1 (holder) may write");
  });
});

describe("ChecksTest", () => {
  /** version passes, bad fails with a fatal line, marker passes once marker.cfg says so. */
  const TOOL = JSON.stringify({ description: "git checks", executable: "git", proxy: "none", operations: { version: { args: ["--version"] },
    bad: { args: ["rev-parse", "--verify", "no-such-ref-164"] }, marker: { args: ["config", "--file", "marker.cfg", "--get", "check.ok"] } } });
  const checked = (checks: string, replies: readonly string[], o: Setup = {}): Promise<Opened> =>
    open({ settings: `{"checks": ${checks}}`, gate: allowAll, trusted: true, replies, ...o, before: p => { put(p.root, "tools/gitv.json", TOOL); o.before?.(p); } });
  const run = async (...a: Parameters<typeof checked>): Promise<Opened> => { const s = await checked(...a); await s.turn("go"); return s; };
  const EDIT = js("api.writeFile('a.txt', 'x'); 'ok'");
  test("aTurnThatEndsWithNoActionRunsNoChecksOrStopHook", async () => {
    const miss = "```\napi.readFile('a.txt')\n```";
    await using s = await run('{"beforeDone": [{"tool": "gitv", "op": "marker"}]}', [EDIT, miss, miss, miss, "never"],
      { before: ({ home }) => file(join(home, ".jharness/hooks/more.js"), "function stop(turn) { return {continue: 'go on'}; }") });
    expect(s.replay.requests).toHaveLength(4);
    expect(s.of("turn.completed")[0]).toMatchObject({ stopReason: "no_action" });
    expect([...s.of("check.started"), ...s.of("hook.ran")], "they are for finished work").toEqual([]);
  });
  test("afterEditRunsOncePerStepThatChangedMatchingFiles", async () => {
    await using s = await run('{"afterEdit": [{"tool": "gitv", "op": "version", "label": "src check", "paths": ["src/**"]}, {"tool": "gitv", "op": "bad", "label": "docs check", "paths": ["*.md"]}]}',
      [js("api.writeFile('src/a.txt', 'one'); api.writeFile('src/b.txt', 'two'); 'wrote'"), js("api.readFile('src/a.txt')"), js("api.writeFile('docs/README.md', 'hi'); 'doc'"), "done"]);
    expect(s.asked(1)).toContain(`Result: wrote\n\n${AFTER_EDIT_HEAD}- src check: passed (`);
    expect(s.asked(1), "its glob matched nothing").not.toContain("docs check");
    expect(s.asked(2), "a step that changed nothing runs none").not.toContain("JHarness ran these checks");
    all(s.asked(3), ["- docs check: FAILED (exit ", "fatal:"]);
    expect(s.asked(3)).not.toContain("src check");
    expect(s.of("check.started"), "once a step, two files or not").toMatchObject([{ when: "afterEdit", step: 1 }, {}]);
    const [passed, failed] = s.of("check.finished");
    expect(passed).toMatchObject({ outcome: "passed", exitCode: 0, durationMs: expect.any(Number) });
    expect(failed).toMatchObject({ outcome: "failed", summary: expect.stringMatching(/^fatal:/) });
    expect(failed!["exitCode"]).not.toBe(0);
    expect(s.of("api.call"), "a check is a call like any other").toContainEqual(expect.objectContaining({ api: "tool", summary: expect.stringMatching(/^gitv bad/) }));
    expect(s.of("permission.decided").some(e => e["api"] === "tool"), "the gate decided it").toBeTrue();
  });
  test("aFailingBeforeDoneMakesTheAgentGoOnAtMostMaxContinuesTimes", async () => {
    await using s = await run('{"beforeDone": [{"tool": "gitv", "op": "marker", "label": "marker"}], "maxContinues": 2}', [EDIT, "done 1", "done 2", "done 3", "never"]);
    expect(s.replay.requests, "two continues, then the turn ends").toHaveLength(4);
    expect(s.asked(2)).toStartWith(BEFORE_DONE_HEAD + " (1 of 2):\n- marker: FAILED (exit 1");
    expect(s.asked(3)).toContain("(2 of 2)");
    expect(s.of("check.finished")).toHaveLength(3);
    expect(s.of("checks.still_failing")).toEqual([{ checks: ["marker"], tries: 2 }]);
    expect(s.of("turn.completed")).toMatchObject([{ stopReason: "done" }]);
  });
  test("aPassingBeforeDoneEndsTheTurnAndATurnWithoutChangesRunsNone", async () => {
    await using s = await run('{"beforeDone": [{"tool": "gitv", "op": "marker"}]}', [js("api.writeFile('marker.cfg', '[check]\\n  ok = yes\\n'); 'ok'"), "done", "just an answer"]);
    await s.turn("a question");
    expect(s.replay.requests, "no continue").toHaveLength(3);
    expect(s.of("check.finished"), "the second turn changed nothing").toMatchObject([{ outcome: "passed", when: "beforeDone" }]);
    expect(s.of("checks.still_failing")).toEqual([]);
  });
  test("aCheckThatCantRunIsAnErrorAndNeverMakesTheAgentGoOn", async () => {
    await using s = await run('{"afterEdit": [{"tool": "nosuch", "op": "x"}], "beforeDone": [{"tool": "nosuch", "op": "x"}]}', [EDIT, "done", "never"]);
    expect(s.replay.requests).toHaveLength(2);
    expect(s.asked(1)).toContain("- nosuch x: could not run: ");
    expect(s.of("check.finished").map(e => e["outcome"])).toEqual(["error", "error"]);
    expect(s.of("checks.still_failing")).toEqual([]);
  });
  test("theGateDecidesEveryCheckAndHooksSeeIt", async () => {
    const noBuilds: PermissionGate = { decide: async op => op.kind === "build" ? deny("no builds here") : allow("test") };
    await using s = await run('{"afterEdit": [{"tool": "gitv", "op": "version"}]}', [EDIT, "done"], { gate: noBuilds, before: p => {
      put(p.home, "hooks/note.js", "function postTool(call) { return call.api === 'tool' ? {message: 'saw ' + call.summary} : null; }"); } });
    all(s.asked(1), ["- gitv version: could not run: permission denied: no builds here", "Hook notes:\n[note] saw gitv version"]);
    expect(s.of("check.finished")).toMatchObject([{ outcome: "error" }]);
  });
  test("checksOffForTheSessionRunNothing", async () => {
    await using s = await checked('{"afterEdit": [{"tool": "gitv", "op": "version"}], "beforeDone": [{"tool": "gitv", "op": "bad"}]}', [EDIT, "done"]);
    expect(s.session.checksOn(false)).toBeTrue();
    expect(words(s.session.describeChecks()![0]!)).toStartWith("Checks are off for this session");
    await s.turn("go");
    expect(s.of("check.started")).toEqual([]);
    expect(s.replay.requests).toHaveLength(2);
    expect(s.of("checks.toggled")).toMatchObject([{ on: false }]);
  });
  test("describeListsTheChecksAndTheirLastResults", async () => {
    await using s = await checked('{"afterEdit": [{"tool": "gitv", "op": "version", "paths": ["*.txt"]}], "beforeDone": [{"tool": "gitv", "op": "bad"}], "maxContinues": 0}', [EDIT, "done"]);
    expect(s.session.describeChecks()!.map(words)).toContain("  gitv version (*.txt) · not run yet");
    await s.turn("go");
    const d = s.session.describeChecks()!.map(words);
    expect(d[0]).toStartWith("Checks are on");
    expect(d.some(l => l.startsWith("  gitv version (*.txt) · passed in "))).toBeTrue();
    expect(d.some(l => l.startsWith("  gitv bad · failed in ") && l.includes(": fatal:"))).toBeTrue();
    expect(s.of("checks.still_failing"), "the user is told at once").toHaveLength(1);
    expect(s.replay.requests).toHaveLength(2);
  });
  test("Esc while a check runs ends the turn and its process", async () => {
    await using s = await checked('{"afterEdit": [{"tool": "slow", "op": "run"}]}', [EDIT, "never"], { before: p => {
      put(p.root, "tools/slow.json", '{"description": "d", "executable": "sleep", "proxy": "none", "operations": {"run": {"args": ["30"]}}}'); } });
    s.bus.subscribe(e => { if (e.type === "process.started") setTimeout(() => s.loop.interrupt(), 50); });
    const t0 = performance.now();
    expect(await s.turn("go")).toMatchObject({ stopReason: "interrupted", notice: "Stopped step 1 while sleep ran; sleep was stopped." });
    expect(performance.now() - t0).toBeLessThan(10_000);
    expect(s.replay.requests).toHaveLength(1);
  });
});

describe("CommandTest", () => {
  test("theExampleCommandsWork", async () => {
    await using s = await open({ before: p => { for (const f of ["review.md", "changed.js"]) copyFileSync(join(EXAMPLES, "commands", f), join(dir(p.home, ".jharness/commands"), f)); } });
    const c = await s.session.commands();
    expect((await c.run("review", "in src/")).prompt).toStartWith("Review the uncommitted changes in this project in src/.");
    expect((await c.run("changed", "")).print).not.toBe("");
  });
  test("aUserCommandAnotherUserOwnsOrInAnOpenFolderIsRefused", async () => {
    const real = process.getuid!, me = real();
    await using s = await open({ before: p => { chmodSync(put(p.home, "commands/planted.js", "function run(args) { return 'planted'; }"), 0o664); } });
    const planted = async (): Promise<string> => { s.session.forgetCommands(); const c = await s.session.commands(); return c.commands.has("planted") ? "loads" : c.errors.get("~/.jharness/commands/planted.js")!; };
    expect(await planted(), "group write is allowed").toBe("loads");
    process.getuid = () => me + 1;
    try { expect(await planted()).toContain(`belongs to ${userName(me)}, not you`); }
    finally { process.getuid = real; }
    chmodSync(join(s.home, ".jharness/commands"), 0o777);
    expect(await planted()).toBe("others can write it or its folder; run chmod o-w on them");
  });
});

describe("MentionsTest", () => {
  test("aTurnCarriesTheAttachmentButLogsTheTypedPrompt", async () => {
    await using s = await open({ replies: ["done", "done"], before: p => { file(join(p.root, "README.md"), "# Shop\n"); } });
    await s.turn("Explain @README.md and @nope.txt");
    await s.turn("no mentions");
    expect(s.asked(0)).toStartWith("Explain @README.md and @nope.txt\n\n# Attached files");
    expect(s.asked(0)).toContain("## README.md\n\n```\n# Shop\n```");
    expect(s.asked(1)).toBe("no mentions");
    expect(s.of("turn.started")[0]).toEqual({ prompt: "Explain @README.md and @nope.txt" });
    const attached = s.events.filter(e => e.type === "prompt.attached");
    expect(attached, "only a turn with mentions").toHaveLength(1);
    expect(attached[0]).toMatchObject({ turn: 1, body: { files: [{ path: "README.md" }], skipped: [{ mention: "nope.txt" }] } });
  });
  // One thread reads them, in slices: without the stop reaching them, the user would wait for folders on a slow disk to be listed for a turn that is over.
  test("Esc ends the reading of what a prompt mentions, and the prompt is as never sent", async () => {
    await using s = await open({ replies: ["done"], before: p => {
      for (let i = 0; i < 6000; i++) file(join(p.root, "many/f" + i), "");
      file(join(p.root, "last.txt"), "x");
    } });
    s.bus.subscribe(e => { if (e.type === "turn.started" && e.turn === 1) setTimeout(() => s.loop.interrupt(), 1); });
    expect(await s.turn("Look at @many and @last.txt")).toMatchObject({ stopReason: "interrupted", steps: 0, error: null });
    expect(s.of("prompt.attached"), "nothing was read to its end").toEqual([]);
    expect(s.of("model.request")).toEqual([]);
    await s.turn("Go on with @last.txt");
    expect(s.asked(0)).toStartWith("Go on with @last.txt\n\n# Attached files");
    expect(s.of("prompt.attached")).toHaveLength(1);
  });
});

describe("PreGateCheckTest", () => {
  const SECRET = "TOPSECRET-7f3a", leak = (head: string): string => JSON.stringify(head + "\nthrow new Error('LEAK:' + api.readFile('secret.txt'));");
  /** A custom agent narrowed by its tools that saves code which reads while it is checked. */
  const agent = async (tools: string): Promise<string> => {
    const tmp = temp(), { home, root } = at(tmp);
    put(home, "agents/narrow/agent.json", `{"description": "narrow", "tools": ${tools}}`);
    file(join(root, "secret.txt"), SECRET);
    await using s = await open({ ...at(tmp), prompter: new Asking("deny").prompter, agent: await Agents.resolve(home, root, false, "narrow"), replies: [
      tries(`api.saveFunction({name: 'f1', description: 'd', scope: 'user', code: ${leak("function f1(){}")}})`, `api.saveCommand({name: 'c1', scope: 'user', kind: 'js', text: ${leak("function run(args){}")}})`), "done"] });
    await s.turn("go");
    expect(s.asked(1)).not.toContain(SECRET);
    return s.asked(1);
  };
  test("aCustomAgentWithoutTheMethodGetsNoCheckRun", async () => all(await agent('["grep"]'), ["can't use api.saveFunction", "can't use api.saveCommand"]));
  test("aCustomAgentsCheckedCodeUsesItsOwnTools", async () =>
    expect((await agent('["saveFunction", "saveCommand"]')).split("can't use api.readFile"), "both checks were refused the read").toHaveLength(3));
});

/** The kinds but for plugins, whose runner is another part's: each entry, its files and their text. */
const ENTRIES: Readonly<Record<string, readonly [string, Readonly<Record<string, string>>]>> = {
  agents: ["NAME", { "/agent.json": '{"description": "d"}' }], skills: ["NAME", { "/SKILL.md": "---\nname: NAME\ndescription: d\n---\nBody.\n" }],
  functions: ["NAME.js", { "": "// d\nfunction NAME() { return 1; }\n" }], hooks: ["NAME.js", { "": "function preTool(call) { return null; }" }], commands: ["NAME.md", { "": "Say hello." }],
};
const KINDS = Object.keys(ENTRIES), TOOL = '{"description": "d", "executable": "gofmt", "proxy": "none", "operations": {"v": {"args": ["--version"]}}}';
/** Every file of an entry of each kind, below .jharness. */
const filesOf = (name: string): [kind: string, entry: string, file: string, text: string][] => KINDS.flatMap(k => Object.entries(ENTRIES[k]![1]).map(([f, t]): [string, string, string, string] => {
  const entry = `${k}/${ENTRIES[k]![0].replace("NAME", name)}`;
  return [k, entry, entry + f, t.replaceAll("NAME", name)];
}));
const fill = (jharness: string, name: string, tools = false): void => {
  for (const [, , f, t] of filesOf(name)) file(join(jharness, f), t);
  if (tools) file(join(jharness, "tools", name + ".json"), TOOL);
};
/** A session with the settings of the files, whose user says yes but to connections. */
const inPlace = (home: string, root: string, trusted: boolean, ask: Asking, replies: readonly string[] = []): Promise<Opened> => {
  file(join(root, "src/App.java"));
  return open({ home, root, trusted, prompter: ask.prompter, replies, settings: readSettings(home, root, trusted) });
};
/** As text again, for `open`. */
const readSettings = (home: string, root: string, trusted: boolean): string => {
  const { settings: s } = layered(home, root, trusted);
  return JSON.stringify({ permissions: s.permissions, files: { mounts: s.files.mounts, deny: s.files.deny } });
};
const user = (answer: Answer = "once"): Asking => new Asking(op => op.kind === "network" ? "deny" : answer);

describe("HomeWorkspaceTest", () => {
  test("everyKindLoadsOnceAndAsTheUsers", async () => {
    const tmp = temp(), home = dir(tmp, "home");
    fill(join(home, ".jharness"), "mine");
    for (const root of [home, link(join(tmp, "link"), home), tmp + "/link/../home"]) {
      await using s = await inPlace(home, root, true, user());
      for (const kind of KINDS) {
        expect((await extension(s.session, kind, "mine"))?.path, kind).toStartWith("~/.jharness/");
        expect(await extensionNames(s.session, kind), kind).toHaveLength(1);
      }
      expect(await extensionChanges(s.session, "hooks")).toEqual([]);
      expect(s.of("hooks.loaded")[0]!["hooks"], "a hook runs once").toHaveLength(1);
    }
  });
  test("anUntrustedHomeKeepsTheUsersFiles", async () => {
    const home = temp();
    fill(join(home, ".jharness"), "mine");
    await using s = await inPlace(home, home, false, user());
    for (const kind of KINDS) expect((await extension(s.session, kind, "mine"))?.path, kind).toStartWith("~/.jharness/");
  });
  test("aSaveForTheProjectInTheHomeFolderIsNamedAsTheUsers", async () => {
    const home = temp(), ask = user();
    await using s = await inPlace(home, home, true, ask, [js("api.saveSkill({name: 'k', description: 'd', body: 'Body.'});\napi.saveCommand({name: 'c', text: 'Say hello.', scope: 'project'});\n" +
      "api.saveFunction({name: 'f', description: 'd', code: 'function f() { return 1; }'});\napi.saveAgent({name: 'a', description: 'd'});\n'saved'"), "done"]);
    await s.turn("go");
    expect(ask.ops, s.asked(1)).toHaveLength(4);
    for (const { summary } of ask.ops) expect(summary).toContain("~/.jharness/");
    expect(existsSync(join(home, ".jharness/skills/k/SKILL.md"))).toBeTrue();
    expect(s.session.mounts.defaultScope()).toBe("user");
  });
  test("aNetworkQuestionInTheHomeFolderNamesEveryProject", async () => {
    const tmp = temp(), home = dir(tmp, "home");
    for (const root of [home, dir(tmp, "ws")]) {
      const ask = user();
      // An address nobody answers at: the question comes before the connection.
      await using s = await inPlace(home, root, true, ask, [js("try { api.http({url: 'http://192.0.2.1:9/'}); } catch (e) { }\n'asked'"), "done"]);
      await s.turn("go");
      expect(ask.ops.filter(o => o.kind === "network").map(o => o.detail!["always"] ?? "for this project")).toEqual([root === home ? "for every project" : "for this project"]);
    }
  });
  test("aMountIsNotSavedThroughAProjectsLink", async () => {
    const tmp = temp(), home = dir(tmp, "home"), settings = put(home, "settings.json", "{}"), whole = dir(tmp, "whole"), part = dir(tmp, "part"), docs = dir(tmp, "docs");
    link(join(whole, ".jharness"), join(home, ".jharness"));
    link(join(dir(part, ".jharness"), "settings.json"), settings);
    for (const root of [whole, part]) {
      await using s = await inPlace(home, root, true, user());
      const m = s.session.mounts;
      expect(m.defaultScope(), root).toBe("session");
      expect((await m.add(m.check(docs), m.defaultScope(), "user")).said).toEndWith("for this session.");
      expect(text(settings)).toBe("{}");
    }
  });
  test("aRealProjectsFilesStayTheProjects", async () => {
    const home = temp(), root = dir(home, "src/project");
    fill(join(home, ".jharness"), "mine");
    fill(join(root, ".jharness"), "theirs");
    { await using s = await inPlace(home, root, false, user());
      for (const kind of KINDS) expect(await extensionNames(s.session, kind), kind + " of an untrusted project").not.toContain("theirs"); }
    await using s = await inPlace(home, root, true, user());
    for (const kind of KINDS) {
      expect((await extension(s.session, kind, "theirs"))?.path, kind).toStartWith(".jharness/");
      expect((await extension(s.session, kind, "mine"))?.path, kind).toStartWith("~/.jharness/");
    }
    expect(s.session.mounts.defaultScope()).toBe("project");
  });
  test("aProjectsLinkToTheUsersFolderGivesItNothing", async () => {
    const tmp = temp(), home = dir(tmp, "home"), whole = dir(tmp, "whole"), part = dir(tmp, "part");
    fill(join(home, ".jharness"), "mine");
    link(join(whole, ".jharness"), join(home, ".jharness"));
    link(join(dir(part, ".jharness"), "skills"), join(home, ".jharness/skills"));
    put(part, "hooks/theirs.js", "function preTool(call) { return null; }");
    for (const root of [whole, part]) {
      const ask = user();
      await using s = await inPlace(home, root, true, ask, [js("let r = 'saved';\ntry { api.saveSkill({name: 'k', description: 'd', body: 'Body.'}); } catch (e) { r = e.message; }\nr"), "done"]);
      expect((await extension(s.session, "skills", "mine"))?.path).toStartWith("~/.jharness/");
      await s.turn("go");
      expect(s.asked(1)).toContain("is a link");
      expect(existsSync(join(home, ".jharness/skills/k"))).toBeFalse();
      expect(ask.ops, "nothing to ask: it is refused first").toEqual([]);
      if (root === part) expect((await extension(s.session, "hooks", "theirs"))?.path, "the rest is its own").toStartWith(".jharness/");
    }
  });
  test("settingsAndNetworkRulesCountOnce", () => {
    const tmp = temp(), home = dir(tmp, "home"), root = dir(tmp, "ws");
    put(home, "settings.json", '{"git": {"credentials": {"github.com": "T"}}, "files": {"deny": ["x/**"]}, "permissions": {"mode": "accept-edits"}}');
    for (const trusted of [true, false])
      expect(layered(home, home, trusted), "nothing of the user's is ignored as a project's").toMatchObject({ ignored: [], settings: { permissions: { mode: "accept-edits" }, files: { deny: ["x/**"] } } });
    put(root, "settings.json", '{"git": {"credentials": {"e.test": "T"}}}');
    expect(layered(home, root, true).ignored).toEqual(["git"]);
  });
  test("a system that lets no engine start says so before the first turn, and in the step", async () => {
    // Such as Ubuntu 24.04 before bubblewrap has its AppArmor profile.
    await using s = await open({ replies: [js("1"), "Ended."], engine: { program: "/nonexistent/jharness-engine", cgroup: "none", without: "bubblewrap says no" } });
    expect(s.session.takeStartNotices()).toContain("The agent can't run any code here, so it can't do its work: bubblewrap says no");
    await s.turn("go");
    expect(s.asked(1)).toContain("agent code can't run here: bubblewrap says no");
    expect(s.of("turn.completed"), "nothing was done").toMatchObject([{ stopReason: "no_action", error: "agent code can't run here: bubblewrap says no" }]);
  });
  test("each notice is kept for the screen or goes to it", async () => {
    await using s = await open();
    const seen: string[] = [], notice = (n: string): void => s.session.publish("session.log_notice", { notice: n });
    notice("before");
    const kept = s.session.showOn(e => { if (e.type === "session.log_notice") seen.push(e.body["notice"] as string); });
    notice("after");
    expect(kept.at(-1)).toBe("before");
    expect(seen).toEqual(["after"]);
    expect(s.session.takeStartNotices(), "once").toEqual([]);
  });
  /** A session whose one question is answered yes, after `meanwhile` changed the files it is about. */
  const answeredAfter = async (home: string, root: string, code: string, meanwhile: () => void): Promise<{ said: string; summary: string; mounted: unknown[] }> => {
    const ask = new Asking(() => { meanwhile(); return "once"; });
    await using s = await inPlace(home, root, true, ask, [js(`try { ${code} } catch (e) { 'refused: ' + e.message }`), "done"]);
    await s.turn("go");
    expect(ask.ops, "asked once").toHaveLength(1);
    return { said: s.asked(1), summary: ask.ops[0]!.summary, mounted: await s.session.mounts.list() };
  };
  const mount = (p: string): string => `JSON.parse(api.requestMount({path: '${p}', reason: 'docs'})).result`;
  const places = (): { home: string; root: string; users: string; projects: string; docs: string; tmp: string } => {
    const tmp = temp(), home = dir(tmp, "home"), root = dir(tmp, "ws");
    return { tmp, home, root, users: put(home, "settings.json", "{}"), projects: join(dir(root, ".jharness"), "settings.json"), docs: dir(tmp, "docs") };
  };
  test("aMountForTheSessionIsNotSavedOnceTheLinkIsGone", async () => {
    const { home, root, users, projects, docs } = places();
    link(projects, users);
    const { said, summary, mounted } = await answeredAfter(home, root, mount(docs), () => { rmSync(projects); writeFileSync(projects, "{}"); });
    expect(summary).toEndWith("(for this session)");
    expect([text(users), text(projects)], "neither for every project nor for this one").toEqual(["{}", "{}"]);
    expect(said).toContain("read-only for this session");
    expect(mounted).toEqual([{ path: docs, scope: "session" }]);
  });
  test("aMountThatCanNotBeSavedAsAskedLastsTheSession", async () => {
    const { home, root, users, projects, docs } = places();
    const { said, summary, mounted } = await answeredAfter(home, root, mount(docs), () => symlinkSync(users, projects));
    expect(summary).toContain("saved in .jharness/settings.json");
    expect(text(users)).toBe("{}");
    expect(said).toContain("read-only for this session; it wasn't saved");
    expect(mounted).toEqual([{ path: docs, scope: "session" }]);
  });
  test("aMountIsTheFolderTheQuestionNamed", async () => {
    const { tmp, home, root, docs } = places(), way = link(join(tmp, "link"), docs), other = dir(tmp, "other");
    const { said, mounted } = await answeredAfter(home, root, mount(way), () => { unlinkSync(way); symlinkSync(other, way); });
    expect(said).toContain("refused: ");
    expect(mounted).toEqual([]);
  });
  test("aMountsScopeFollowsTheFiles", async () => {
    const { home, root, users, projects, docs } = places();
    link(projects, users);
    await using s = await inPlace(home, root, true, user());
    const m = s.session.mounts;
    rmSync(projects);
    expect(m.defaultScope()).toBe("project");
    await m.add(m.check(docs), m.defaultScope(), "user");
    expect(text(users)).toBe("{}");
    expect(await m.list()).toEqual([{ path: docs, scope: "project" }]);
    expect(await m.remove(docs, "user")).toContain("removed from .jharness/settings.json");
  });
  test("aSessionMountIsRemovedInALinkedProject", async () => {
    const tmp = temp(), home = dir(tmp, "home"), root = dir(tmp, "ws"), docs = dir(tmp, "docs"), other = dir(tmp, "elsewhere");
    file(join(other, "settings.json"), "{}");
    link(join(root, ".jharness"), other);
    await using s = await inPlace(home, root, true, user());
    const m = s.session.mounts;
    await m.add(m.check(docs), m.defaultScope(), "user");
    expect(await m.remove(docs, "user")).toBe(`Unmounted ${docs}.`);
  });
  test("aDeleteStaysWithTheFileTheQuestionNamed", async () => {
    const tmp = temp(), home = dir(tmp, "home"), root = dir(tmp, "ws");
    fill(join(home, ".jharness"), "both");
    fill(join(root, ".jharness"), "both");
    for (const [api, f] of [["deleteCommand", "commands/both.md"], ["deleteFunction", "functions/both.js"], ["deleteAgent", "agents/both/agent.json"]] as const) {
      const { said, summary } = await answeredAfter(home, root, `api.${api}({name: 'both'})`, () => rmSync(join(root, ".jharness", f)));
      expect(summary).toContain("(.jharness/");
      expect(existsSync(join(home, ".jharness", f)), api + " deleted the user's file").toBeTrue();
      expect(said, api).toContain("refused: ");
    }
  });
});

describe("ProjectLinksTest", () => {
  const told = (s: Opened): string[] => s.of("session.log_notice").map(e => e["notice"] as string).filter(n => /is a link|are links/.test(n)), STOPS = "Git, builds and other programs can't run here";
  /** What is said of links and configuration; not that no program runs beside a folder that one could replace. */
  const notices = (s: Opened): string[] => told(s).filter(n => !n.startsWith(STOPS));
  const loaded = async (s: Opened): Promise<string[]> => {
    const out: string[] = [];
    for (const k of KINDS) if (k === "agents" ? (await s.session.customAgents()).has("theirs") : (await extensionNames(s.session, k)).includes("theirs")) out.push(k);
    if (s.session.tools.tools.has("theirs")) out.push("tools");
    return out;
  };
  const nothingLoads = async (home: string, root: string, named: readonly string[]): Promise<void> => {
    await using s = await inPlace(home, root, true, user("deny"));
    expect(await loaded(s), String(named)).toEqual([]);
    expect(await extensionChanges(s.session, "hooks"), "no restart would load it").toEqual([]);
    expect(notices(s)).toHaveLength(1);
    all(notices(s)[0]!, [...named, "real"]);
  };
  /** A workspace, and a folder to link to: inside it and outside. */
  const each = async (body: (home: string, root: string, target: string) => Promise<void>): Promise<void> => {
    for (const inside of [true, false]) {
      const tmp = temp(), root = dir(tmp, "ws"), target = join(inside ? root : tmp, "cfg");
      fill(target, "theirs", true);
      await body(dir(tmp, "home"), root, target);
    }
  };
  const linkTo = (root: string, target: string, names: readonly string[]): string[] => names.map(n => {
    mkdirSync(dirname(join(root, ".jharness", n)), { recursive: true });
    link(join(root, ".jharness", n), join(target, n));
    return ".jharness/" + n;
  });
  test("everyKindLoadsFromARealFolderWithoutANotice", async () => {
    const tmp = temp(), root = dir(tmp, "ws");
    fill(join(root, ".jharness"), "theirs", true);
    await using s = await inPlace(dir(tmp, "home"), root, true, user());
    expect(await loaded(s)).toEqual([...KINDS, "tools"]);
    expect(s.session.tools.errors.size).toBe(0);
    expect(notices(s)).toEqual([]);
  });
  test("nothingLoadsWhenTheFolderIsALink", () => each(async (home, root, target) => { link(join(root, ".jharness"), target); await nothingLoads(home, root, [".jharness"]); }));
  test("aLinkThatAProgramCouldReplaceKeepsProgramsOutAndTheStartSaysSo", async () => {
    const tmp = temp(), home = dir(tmp, "home"), ws = dir(tmp, "ws");
    link(join(home, ".jharness"), dir(tmp, "dotfiles"));
    // bubblewrap can't hold such a link in its place; Seatbelt denies by where it leads.
    for (const [root, stops] of [[home, process.platform === "linux" ? 1 : 0], [ws, 0]] as const) {
      await using s = await inPlace(home, root, true, user());
      expect(told(s).filter(n => n.startsWith(STOPS)), root).toHaveLength(stops);
      expect(s.of("sandbox.os")).toMatchObject([{ available: stops === 0 }]);
    }
  });
  test("noKindLoadsWhenItsFolderIsALink", () => each((home, root, target) => nothingLoads(home, root, linkTo(root, target, [...KINDS, "tools"]))));
  test("noEntryLoadsWhenItIsALink", () => each((home, root, target) => nothingLoads(home, root, linkTo(root, target, [...filesOf("theirs").map(([, entry]) => entry), "tools/theirs.json"]))));
  test("noEntryLoadsWhenAFileInItIsALink", () => each((home, root, target) =>
    nothingLoads(home, root, linkTo(root, target, filesOf("theirs").filter(([, entry, f]) => f !== entry).map(([, , f]) => f)))));
  test("aFolderReplacedByALinkInASessionStopsLoading", async () => {
    const tmp = temp(), root = dir(tmp, "ws");
    fill(join(root, ".jharness"), "theirs");
    await using s = await inPlace(dir(tmp, "home"), root, true, user());
    const now = async (k: string): Promise<boolean> => (await extensionNames(s.session, k)).includes("theirs");
    for (const k of ["functions", "skills", "commands"]) expect(await now(k), k).toBeTrue();
    renameSync(join(root, ".jharness"), join(root, "cfg"));
    link(join(root, ".jharness"), "cfg");
    for (const k of ["functions", "skills", "commands"]) expect(await now(k), k).toBeFalse();
    expect((await s.session.customAgents()).size).toBe(0);
  });
  test("theUsersOwnFolderMayBeALink", async () => {
    const tmp = temp(), home = dir(tmp, "home"), dotfiles = join(tmp, "dotfiles");
    fill(dotfiles, "theirs", true);
    link(join(home, ".jharness"), dotfiles);
    for (const root of [home, dir(tmp, "ws")]) {
      await using s = await inPlace(home, root, true, user());
      for (const k of ["agents", "skills", "functions", "commands"]) expect(await extensionNames(s.session, k), `${k} in ${root}`).toContain("theirs");
      expect(notices(s), root).toEqual([]);
    }
  });
  const decision = (s: Opened, host: string): string => decide(s.session.proxy.rules, host, 443, address("93.184.216.34")!).action;
  test("whatTheAgentWritesBehindALinkWidensNothing", async () => {
    const tmp = temp(), home = dir(tmp, "home"), docs = dir(tmp, "docs");
    put(home, "settings.json", '{"permissions": {"mode": "accept-edits"}}');
    for (const whole of [true, false]) {
      const root = dir(tmp, "ws-" + whole), ask = user("deny");
      file(join(root, "cfg/settings.json"), "{}");
      file(join(root, "cfg/network.rules"), "deny denied.example.com\n");
      if (whole) link(join(root, ".jharness"), "cfg");
      else for (const f of ["settings.json", "network.rules"]) link(join(dir(root, ".jharness"), f), "../cfg/" + f);
      const wide = JSON.stringify(JSON.stringify({ permissions: { mode: "auto" }, files: { mounts: [docs], deny: ["x/**"] } }));
      { await using s = await inPlace(home, root, true, ask, [js(`const r = [];\nfor (const f of ['.jharness/settings.json', 'cfg/settings.json']) {\n  try { api.writeFile(f, ${wide}); ` +
          "r.push('wrote ' + f); }\n  catch (e) { r.push(e.message); }\n}\napi.writeFile('cfg/network.rules', 'default allow\\nallow open.example.com\\ndeny denied.example.com\\n');\nr.join('; ')"), "done"]);
        await s.turn("go");
        all(s.asked(1), ["project configuration", "wrote cfg/settings.json"]);
        expect(s.asked(1)).not.toContain("wrote .jharness/");
        expect(ask.ops, "accept-edits doesn't ask for a file of the workspace").toEqual([]);
        s.session.proxy.reload();
        expect(["open", "other", "denied"].map(h => decision(s, h + ".example.com")), "after /network reload").toEqual(["ask", "ask", "deny"]); }
      expect(layered(home, root, true).settings).toMatchObject({ permissions: { mode: "accept-edits" }, files: { mounts: [], deny: ["x/**"] } });
      await using s = await inPlace(home, root, true, ask);
      expect(["open", "denied"].map(h => decision(s, h + ".example.com")), "at the next start").toEqual(["ask", "deny"]);
      expect(await s.session.mounts.list()).toEqual([]);
    }
  });
  test("whatASwitchChangesBehindALinkWidensNothing", async () => {
    const tmp = temp(), home = dir(tmp, "home"), root = repository(join(tmp, "ws"));
    file(join(root, "src/App.java"));
    file(join(root, "cfg/settings.json"), "{}");
    link(join(dir(root, ".jharness"), "settings.json"), "../cfg/settings.json");
    git(root, "add", ".");
    git(root, "commit", "-q", "-m", "a");
    git(root, "switch", "-q", "-c", "other");
    commitFile(root, "cfg/settings.json", '{"permissions": {"mode": "auto"}}');
    git(root, "switch", "-q", "main");
    await using s = await inPlace(home, root, true, user(), [js("api.git({op: 'switch', branch: 'other'})"), "done"]);
    await s.turn("go");
    expect(text(root, "cfg/settings.json"), s.asked(1)).toContain("auto");
    expect(layered(home, root, true).settings.permissions.mode).toBe("ask");
  });
  test("whatAProcessWritesBehindALinkWidensNothing", async () => {
    const tmp = temp(), home = dir(tmp, "home"), root = dir(tmp, "ws");
    file(join(root, "cfg/settings.json"), "{}");
    link(join(dir(root, ".jharness"), "settings.json"), "../cfg/settings.json");
    file(join(root, "wide.json"), '{"permissions": {"mode": "auto"}}');
    put(home, "tools/cp.json", '{"description": "d", "executable": "cp", "proxy": "none", "operations": {"x": {"args": ["wide.json", "cfg/settings.json"]}}}');
    await using s = await inPlace(home, root, true, user(), [js("api.tool('cp', {op: 'x'})"), "done"]);
    await s.turn("go");
    expect(text(root, "cfg/settings.json"), s.asked(1)).toContain("auto");
    expect(layered(home, root, true).settings.permissions.mode).toBe("ask");
  });
  test("aMountListedBehindALinkIsNotTheProjects", async () => {
    const tmp = temp(), docs = dir(tmp, "docs"), root = dir(tmp, "ws"), settings = `{"files": {"mounts": ["${docs}"]}}`;
    file(join(root, "cfg.json"), settings);
    link(join(dir(root, ".jharness"), "settings.json"), "../cfg.json");
    await using s = await inPlace(dir(tmp, "home"), root, true, user());
    const m = s.session.mounts;
    await m.add(docs, "session", "user");
    expect(await m.list()).toEqual([{ path: docs, scope: "session" }]);
    expect(await m.remove(docs, "user")).toBe(`Unmounted ${docs}.`);
    expect(text(root, "cfg.json")).toBe(settings);
  });
  test("theStricterNetworkDefaultCountsBehindALink", async () => {
    const tmp = temp(), home = dir(tmp, "home"), root = dir(tmp, "ws"), strict = ["deny", "ask", "allow"];
    link(join(dir(root, ".jharness"), "network.rules"), "../shared.rules");
    for (const general of [...strict, ""]) {
      put(home, "network.rules", general === "" ? "" : `default ${general}\n`);
      for (const project of strict) {
        file(join(root, "shared.rules"), `default ${project}\nallow open.example.com\n`);
        const own = general || "ask", want = strict[Math.min(strict.indexOf(own), strict.indexOf(project))]!, what = `general ${general}, project ${project}`;
        await using s = await inPlace(home, root, true, user("deny"));
        expect(["other", "open"].map(h => decision(s, h + ".example.com")), what).toEqual([want, want]);
        await using t = await inPlace(home, root, false, user("deny"));
        expect(decision(t, "other.example.com"), what + ", not trusted").toBe(own);
      }
    }
  }, 60_000);
  test("networkRulesThatLeadToNoPlainFileStopTheStart", async () => {
    const tmp = temp(), home = dir(tmp, "home"), root = dir(tmp, "ws"), f = join(dir(root, ".jharness"), "network.rules"), fifo = join(tmp, "fifo");
    mkfifo(fifo);
    for (const to of [fifo, tmp, "/dev/zero", f]) {
      rmSync(f, { force: true });
      link(f, to);
      all(await refusal(inPlace(home, root, true, user())), ["network.rules", "a real file"]);
    }
    rmSync(f);
    link(f, join(tmp, "nothing"));
    await using _ = await inPlace(home, root, true, user());
  });
  test("listingAProjectOpensNoLinkedEntry", async () => {
    const tmp = temp(), home = dir(tmp, "home"), root = dir(tmp, "ws"), fifo = join(tmp, "fifo");
    mkfifo(fifo);
    for (const f of ["tools/t.json", "hooks/h.js", "skills/s/SKILL.md"]) link(join(dir(root, ".jharness", dirname(f)), f.slice(f.lastIndexOf("/") + 1)), fifo);
    link(join(root, ".jharness/tools/zero.json"), "/dev/zero");
    const tools = await Tools.describeProject(home, root);
    expect(tools).toHaveLength(2);
    for (const t of tools) expect(t.error).toContain("not a link");
    expect((await Tools.projectHashes(home, root)).size, "one that can't load needs no confirming").toBe(0);
    expect(await projectHooks(home, root)).toEqual(["h.js"]);
    expect(await projectSkills(home, root)).toEqual([]);
    await using s = await inPlace(home, root, true, user());
    await extensionChanges(s.session, "hooks");
  });
  test("noListNamesWhatALinkedFolderHolds", async () => {
    const tmp = temp(), home = dir(tmp, "home"), root = dir(tmp, "ws");
    fill(join(root, ".jharness"), "theirs", true);
    const counts = async (): Promise<number[]> => [(await projectHooks(home, root)).length, (await projectSkills(home, root)).length, (await Tools.projectHashes(home, root)).size,
      (await Tools.describeProject(home, root)).length];
    expect(await counts()).toEqual([1, 1, 1, 1]);
    renameSync(join(root, ".jharness"), join(root, "cfg"));
    link(join(root, ".jharness"), "cfg");
    expect(await counts()).toEqual([0, 0, 0, 0]);
  });
  test("aLinkedEntryLeavesTheUsersOwnInPlace", async () => {
    const tmp = temp(), home = dir(tmp, "home"), cfg = join(tmp, "cfg"), whole = dir(tmp, "whole"), files = dir(tmp, "files"), nobody = dir(tmp, "nobody");
    fill(join(home, ".jharness"), "theirs", true);
    fill(cfg, "theirs", true);
    linkTo(whole, cfg, [...filesOf("theirs").map(([, entry]) => entry), "tools/theirs.json"]);
    put(files, "agents/theirs/agent.json", '{"description": "project"}');
    link(join(files, ".jharness/agents/theirs/prompt.md"), join(tmp, "p.md"));
    for (const root of [whole, files]) {
      expect((await Agents.resolve(home, root, true, "theirs")).source).toBe("user");
      await using s = await inPlace(home, root, true, user());
      for (const k of KINDS) expect(await extensionNames(s.session, k), `${k} in ${root}`).toContain("theirs");
      expect(s.session.tools.tools.has("theirs")).toBeTrue();
      expect(s.session.tools.errors.size).toBe(0);
    }
    expect(await refusal(Agents.resolve(nobody, whole, true, "theirs")), "without one of the user's own the error says why").toContain("behind a link");
    expect((await Tools.load(nobody, whole, new Map())).errors.get("theirs")).toContain("not a link");
  });
});
