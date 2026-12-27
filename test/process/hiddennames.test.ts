// Ours: ways a hidden file's name, or that it is there, came out of git's messages and searches though specs 220 and 233 leave them out. Several are in the original too
// (product/differences.md).
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, readFileSync, rmSync, writeFileSync, readdirSync } from "node:fs";
import * as Timeouts from "../../src/config/timeouts.ts";
import type { Event } from "../../src/events/bus.ts";
import type { Fields } from "../../src/events/json.ts";
import { Executable, resolve } from "../../src/process/executables.ts";
import type { GitOperations } from "../../src/process/gitoperations.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { RipgrepSearch, search, type Search } from "../../src/process/search.ts";
import { WalkSearch } from "../../src/process/walksearch.ts";
import { FilePolicy } from "../../src/security/filepolicy.ts";
import { Workspace } from "../../src/security/workspace.ts";
import { boxOf, commitFile, gitIn, holds, outOfTimeAt, policyFor, repository, sh, stub, type Setup } from "../support/git.ts";
import { cleanUp, dir, file, temp } from "../support/help.ts";
import { longestWait } from "../support/holds.ts";
import { box, failure, policyOf, runner, sandbox } from "../support/sandbox.ts";

afterEach(cleanUp);
setDefaultTimeout(120_000);

describe("git's names of hidden files", () => {
  let ws: string, home: string, at: Setup["sandbox"];
  beforeEach(async () => {
    const tmp = temp();
    [ws, home] = [repository(tmp + "/repo"), dir(tmp, "home")];
    at = await boxOf(ws, home);
    commitFile(ws, "a.txt", "one\n");
  });
  const git = (): Promise<GitOperations> => gitIn(ws, { sandbox: at! });
  /** What a call tells, an error too. */
  const told = async (req: Fields, ...deny: string[]): Promise<string> => {
    const hidden = policyFor(ws, home, deny), g = await git();
    let out = "";
    for (const f of [() => g.summary(req, hidden), async () => (await g.run(req, hidden)).full]) {
      try { out += await f() + "\n"; }
      catch (e) { if (!(e instanceof OperationException)) throw e; out += e.message + "\n"; }
    }
    return out;
  };

  // M1: the policy was asked about the rest of a name behind each of its line breaks, all in one go.
  test("a name of thousands of line breaks doesn't hold the thread", async () => {
    const parts = Array.from({ length: 1900 }, () => "\n").join("");
    // Such a path can't be made on the disk, but a commit can hold it.
    const name = `x/${"y\n".repeat(120)}/${parts.slice(0, 240)}z/.jharness/s.json`.replaceAll("\n\n", "\nq\n"), blob = sh(ws, "hash-object", "-w", "a.txt");
    const long = Array.from({ length: 120 }, () => name.slice(0, 250)).join("/") + "/.jharness/s.json", index = sh(ws, "write-tree");
    const p = Bun.spawnSync(["/usr/bin/git", "update-index", "--add", "-z", "--index-info"], { cwd: ws, env: { PATH: "/usr/bin:/bin" }, stdin: Buffer.from(`100644 ${blob}\t${long}\0`) });
    expect(p.exitCode, p.stderr.toString()).toBe(0);
    sh(ws, "branch", "other", sh(ws, "commit-tree", sh(ws, "write-tree"), "-p", "HEAD", "-m", "x"));
    sh(ws, "read-tree", index);
    let said = "";
    const { longest } = await longestWait(async () => { said = await told({ op: "switch", branch: "other" }); });
    expect(said).toContain("would change .jharness/ (a file hidden from the agent)");
    expect(said.length).toBeLessThan(2000);
    expect(longest).toBeLessThan(400);
  });

  // M3: a name with a backslash was asked about as if it were a path only.
  test("a name with a backslash is asked about as it is too", async () => {
    file(ws + "/prod\\eu.env", "K=canary\n");
    sh(ws, "add", "-A");
    sh(ws, "commit", "-q", "-m", "more");
    commitFile(ws, "b.txt", "x\n");
    file(ws + "/prod\\eu.env", "K=canary2\n");
    for (const req of [{ op: "show", rev: "HEAD~1" }, { op: "show", rev: "HEAD~1", stat: true }, { op: "show", rev: "HEAD:" }, { op: "diff" }, { op: "diff", rev: "HEAD~2..HEAD" }, { op: "status" }])
      expect(await told(req, "prod*.env"), JSON.stringify(req)).not.toMatch(/eu\.env|canary/);
    // And read as a path it is hidden as before.
    expect(await told({ op: "status" }, "prod/**")).not.toContain("eu.env");
  });

  // M4: git writes such names with escapes, which no glob matches.
  test("commit, switch and pull name no hidden file whose name git writes with escapes", async () => {
    const names = ["m\u00fcsteri/plan.txt", "tab\there.txt", "q\"uote.txt", "back\\slash.txt"], deny = ["m\u00fcsteri/**", "tab*", "q*", "back*"], leaks = /plan|here|uote|slash/;
    sh(ws, "switch", "-q", "-c", "other");
    for (const n of names) file(`${ws}/${n}`, "x\n");
    file(ws + "/ok.txt", "x\n");
    sh(ws, "add", "-A");
    const said = await told({ op: "commit", message: "m" }, ...deny);
    expect(said).toContain("create mode 100644 ok.txt");
    expect(said).not.toMatch(leaks);
    sh(ws, "mv", "m\u00fcsteri/plan.txt", "seen \u00fc.txt");
    expect(await told({ op: "commit", message: "a rename" }, ...deny)).not.toMatch(leaks);
    // Changes that a switch takes along are listed as "M\tNAME".
    sh(ws, "branch", "third");
    for (const n of names.slice(1)) file(`${ws}/${n}`, "y\n");
    const switched = await told({ op: "switch", branch: "third" }, ...deny);
    expect(switched).toContain("Switched to branch 'third'");
    expect(switched).not.toMatch(leaks);
  });

  // L1: in git's list of what a switch would overwrite, a name goes on behind its line break as if another began.
  test("a name with a line break is one name in a refused switch", async () => {
    sh(ws, "switch", "-q", "-c", "other");
    for (const n of ["first\nplan.txt", "tabbed\n\tplan.txt", "ok.txt"]) commitFile(ws, n, "x\n");
    sh(ws, "switch", "-q", "main");
    for (const n of ["first\nplan.txt", "tabbed\n\tplan.txt", "ok.txt"]) file(`${ws}/${n}`, "mine\n");
    const said = await told({ op: "switch", branch: "other" }, "first*", "tabbed*");
    expect(said).toContain("\tok.txt\n");
    expect(said).toContain("overwritten by checkout");
    expect(said).toContain("\t(a file hidden from the agent)\n");
    expect(said).not.toMatch(/plan|first|tabbed/);
  });

  // L2: why a listing failed went by an older check, which knew a name in quotes or as one word, and no escapes.
  test("a failed status, diff or show names no hidden file", async () => {
    const config = ws + "/.git/config", own = readFileSync(config, "utf8");
    for (const f of ["vault/my plan", ".git/modules/vault/x/config", "my plan.txt", "\\\"m\\\\303\\\\274-plan.txt\\\""]) for (const [op, command] of [["status", "status -z"], ["diff", "diff --name-only"], ["show", "show --format="]] as const) {
      writeFileSync(config, own);
      const g = await gitIn(ws, { sandbox: at!, exe: stub(ws, command, `echo "fatal: bad config line 1 in file ${f}" >&2; exit 128`) });
      const e = await failure(() => g.run({ op, ...op === "show" && { rev: "HEAD" } }, policyFor(ws, home, ["vault/**", "my plan.txt", "m\u00fc-*.txt"])));
      expect(e.message, `${op} ${f}`).toContain(`git ${op} failed (exit 128)`);
      expect(e.message, `${op} ${f}`).not.toMatch(/vault|plan/);
    }
  });

  // L3: the agent knows the name that it gave.
  test("a message keeps a name that the call gave", async () => {
    expect(await told({ op: "log", rev: "release-9" }, "release*")).toContain("release-9");
    expect(await told({ op: "log", rev: "main..release-9" }, "release*")).toContain("release-9");
    expect(await told({ op: "switch", branch: "release-9" }, "release*")).toContain("invalid reference: release-9");
    // In a message of several lines too.
    const g = await gitIn(ws, { sandbox: at!, exe: stub(ws, "switch", "printf '%b' \"fatal: ambiguous argument 'release-9': unknown\\nUse '--' to separate them\\n\" >&2; exit 128") });
    expect((await g.run({ op: "switch", branch: "release-9" }, policyFor(ws, home, ["release*"]))).full).toContain("'release-9': unknown\nUse '--'");
    // But not one that only holds it.
    commitFile(ws, "plan b.key", "x\n");
    expect(await told({ op: "log", rev: "plan" }, "plan*")).not.toContain("plan b");
  });

  // L5: the answer told whether a hidden path was ever committed.
  test("log takes commits only, as diff does", async () => {
    commitFile(ws, "vault/k.txt", "x\n");
    const answers = await Promise.all(["HEAD:vault/k.txt", "HEAD:vault/none.txt", "HEAD~1..HEAD:vault/k.txt", "HEAD:a.txt", "HEAD^{/a}:a.txt"].map(rev => told({ op: "log", rev }, "vault/**")));
    for (const a of answers) expect(a).toContain("\"rev\" must name commits");
    expect(new Set(answers.slice(0, 2).map(a => a.replaceAll("none", "k"))).size).toBe(1);
    // Nor is a file's own name a path here, though git would take it for one where the file is there.
    expect(await told({ op: "log", rev: "vault/k.txt" }, "vault/**")).not.toMatch(/Author|commit [0-9a-f]{7}/);
    expect(await told({ op: "log", rev: "HEAD~1..HEAD" })).toContain("vault/k.txt");
    expect(await told({ op: "log", rev: "HEAD^{/a}" })).toContain("a.txt");
  });

  // N5: git names a file as it is in an error, so a name goes on behind its line break, and a control character is a '?'.
  test("an error about a hidden name of several lines, or with a control character, shows none of it", async () => {
    const say = async (command: string, text: string, req: Fields, ...deny: string[]): Promise<string> => {
      const g = await gitIn(ws, { sandbox: at!, exe: stub(ws, command, `printf '%b' "${text.replaceAll("\\", "\\\\").replaceAll("\n", "\\n").replaceAll('"', '\\"')}" >&2; exit 128`) });
      try { return (await g.run(req, policyFor(ws, home, deny))).full; }
      catch (e) { if (!(e instanceof OperationException)) throw e; return e.message; }
    };
    for (const [text, deny] of [
      ["error: open(\"a.txt\nzz-hid.txt\"): Permission denied\nerror: unable to index file 'a.txt\nzz-hid.txt'\nfatal: adding files failed\n", "a.txt\nzz-*"],
      ["error: open(\"a.txt\n\tzz-hid.txt\"): Permission denied\nfatal: adding files failed\n", "a.txt\n\tzz-*"],
      ["error: open(\"a.txt\nPlease zz-hid.txt\"): Permission denied\nfatal: adding files failed\n", "a.txt\nPlease zz-*"],
      [`error: open("a.txt${"\nq".repeat(9)}\nzz-hid.txt"): Permission denied\nfatal: adding files failed\n`, "a.txt\nq*"],
      ["error: open(\"zz?hid.txt\"): Permission denied\nfatal: adding files failed\n", "zz\x01hid.txt"],
      ["warning: adding embedded git repository: a.txt\nzz-hid\nfatal: adding files failed\n", "a.txt\nzz-*"],
    ] as const) for (const [command, req] of [["add", { op: "add", paths: ["."] }], ["switch", { op: "switch", branch: "main" }], ["status", { op: "status" }]] as const) {
      const said = await say(command, text, req, deny);
      expect(said, `${command} ${JSON.stringify(text)}`).not.toMatch(/zz|q\n/);
      if (command !== "status") expect(said, command).toContain("fatal: adding files failed");
    }
    // The others stay whole.
    const plain = "error: open(\"b\nc.txt\"): Permission denied\nerror: 'x y' is odd\nfatal: adding files failed\n";
    expect(await say("switch", plain, { op: "switch", branch: "main" }, "zz*")).toContain(plain);
    const asks = "error: pathspec 'nope' did not match any file(s) known to git\nDid you forget to 'git add'?\n";
    expect(await say("switch", asks, { op: "switch", branch: "main" }, "zz*")).toContain(asks);
    // What git prints next isn't a part of the message, so a hidden file there takes no other line along.
    const said = await say("switch", "warning: in the working copy of 'a.txt', LF will be replaced\n[main 1234567] m\n 2 files changed, 2 insertions(+)\n create mode 100644 zz-hid.txt\n create mode 100644 b.txt\n", { op: "switch", branch: "main" }, "zz*");
    for (const l of ["warning: in the working copy of 'a.txt'", "[main 1234567] m\n 2 files changed", " create mode 100644 b.txt\n"]) expect(said).toContain(l);
    expect(said).not.toContain("zz");
    // One that never closes its quote goes up to the next message.
    expect(await say("switch", "error: open(\"b\n\nzz-hid.txt\nfatal: adding files failed\n", { op: "switch", branch: "main" }, "b*")).toContain("hidden from the agent)\nfatal: adding files failed\n");
  });
  test("add stages the rest when only a hidden name of several lines can't be read", async () => {
    file(ws + "/ok.txt", "x\n");
    chmodSync(file(ws + "/a.txt\nzz-hid.txt", "x\n"), 0);
    const r = await (await git()).run({ op: "add", paths: ["."] }, policyFor(ws, home, ["a.txt\nzz-*"]));
    expect(r.full).not.toContain("zz-hid");
    expect(sh(ws, "diff", "--cached", "--name-only")).toBe("ok.txt");
  });
  test("a listed hidden name whose first line is a file too shows nothing", async () => {
    for (const rest of ["\n\tzz-hid.txt", "\n\nzz-hid.txt", "\nPlease zz-hid.txt", "\nerror: zz-hid.txt", "\nq".repeat(9) + "\nzz-hid.txt", "\n\tq".repeat(9) + "\n\tzz-hid.txt", "\x01zz-hid.txt"]) {
      const name = "b.txt" + rest, sort = "c-ok.txt";
      sh(ws, "switch", "-q", "-C", "other", "main");
      for (const n of ["b.txt", name, sort]) file(`${ws}/${n}`, "x\n");
      sh(ws, "add", "-A");
      sh(ws, "commit", "-q", "-m", "more");
      sh(ws, "switch", "-q", "main");
      for (const n of ["b.txt", name, sort]) file(`${ws}/${n}`, "mine\n");
      const said = await told({ op: "switch", branch: "other" }, "b.txt?*");
      expect(said, JSON.stringify(rest)).toContain("overwritten by checkout");
      expect(said, JSON.stringify(rest)).toContain("\tc-ok.txt\n");
      expect(said, JSON.stringify(rest)).not.toMatch(/zz|^\tq|^q/m);
      for (const n of ["b.txt", name, sort]) rmSync(`${ws}/${n}`);
    }
  });
  // P2: files that aren't on the disk any more were taken for parts of other names.
  test("ordinary files that are gone from the disk keep their names in a refused switch", async () => {
    const some = (n: number): string[] => Array.from({ length: n }, (_, i) => `gone${i}.txt`), all = [...some(12), "what?.txt", "two\nlines.txt", "stays.txt", "zz-hid.txt"];
    const start = async (names: readonly string[], index: boolean): Promise<void> => {
      sh(ws, "switch", "-q", "-f", "main");
      for (const v of ["1", "2"]) {
        for (const n of names) file(`${ws}/${n}`, v + "\n");
        sh(ws, "add", "-A");
        sh(ws, "commit", "-q", "-m", v);
        if (v === "1") sh(ws, "branch", "-f", "older");
      }
      for (const n of names) {
        file(`${ws}/${n}`, "3\n");
        if (n === "stays.txt") continue;
        if (index) sh(ws, "add", "--", n); else sh(ws, "rm", "-q", "--cached", "--", n);
        rmSync(`${ws}/${n}`);
      }
    };
    for (const index of [false, true]) {
      await start(all, index);
      const said = await told({ op: "switch", branch: "older" }, "zz*");
      for (const n of all) if (n !== "zz-hid.txt") expect(said, `${index} ${n}`).toContain(`\t${n}\n`);
      expect(said.match(/hidden from the agent/g), String(index)).toHaveLength(1);
      expect(said).not.toContain("zz");
    }
    // git is asked only when something in the list could be hidden.
    await start([...some(5), "stays.txt"], false);
    for (const [deny, asks] of [["zz*", 0], ["gone1.txt?gone2.txt", 0], ["gone1.txt??gone2.txt", 3]] as const) {
      const events: Event[] = [], g = await gitIn(ws, { sandbox: at!, events });
      expect((await g.run({ op: "switch", branch: "older" }, policyFor(ws, home, [deny]))).full, deny).toContain("\tgone1.txt\n\tgone2.txt\n");
      expect(events.filter(e => e.type === "process.started" && /:\(top,literal\)gone|--full-tree/.test(String(e.body["args"]))), deny).toHaveLength(asks);
    }
  });
  test("a hidden name that git cut off with the end of its message comes out in no part", async () => {
    const secret = "m-secret-merger-with-acme-corp-in-march.txt", far = Array.from({ length: 7 }, (_, i) => `${`${i}`.repeat(180)}/${"d".repeat(180)}/${"e".repeat(199)}/f${i}.txt`), names = [...far, secret];
    for (const v of ["1", "2"]) {
      for (const n of names) file(`${ws}/${n}`, v + "\n");
      sh(ws, "add", "-A");
      sh(ws, "commit", "-q", "-m", v);
      if (v === "1") sh(ws, "branch", "-f", "older");
    }
    for (const n of names) file(`${ws}/${n}`, "3\n");
    const said = await told({ op: "switch", branch: "older" }, secret);
    expect(said).toContain("overwritten by checkout");
    // git's words stop where its buffer of 4,096 characters is full.
    expect(said).toContain("Aborting");
    expect(said).not.toContain("Please commit");
    expect(said).not.toContain("m-secret");
  });
  // A git that is killed, or whose time is up, stops anywhere: the rest of a name is missing then, and no glob matches what is there.
  test("a hidden name that the end of git cut off comes out in no part", async () => {
    const reached = ws + "/.git/reached", stops = (words: string, how: string): string => `printf '%b' "${words}" >&2; ${how}`;
    sh(ws, "branch", "other");
    file(ws + "/b.txt", "b\n");
    for (const [how, waiting] of [["kill -9 $$", undefined], [`: > '${reached}'; exec sleep 60`, true]] as const) for (const [req, command, words] of [
      [{ op: "switch", branch: "other" }, "switch --no-overwrite-ignore", "error: ok\nerror: open(plan-of-t"], [{ op: "commit", message: "m" }, "commit --no-verify", "error: ok\nerror: open(plan\nof-t"],
      [{ op: "status" }, "status -z", "error: open(plan-of-t"], [{ op: "add", paths: ["b.txt"] }, "add --dry-run", "error: ok\nerror: open(plan-of-t"],
      [{ op: "restore", staged: true, paths: ["b.txt"] }, "ls-files --error-unmatch", "error: ok\nerror: open(plan-of-t"],
      [{ op: "log" }, "log", "error: open(plan-of-t"], [{ op: "switch", branch: "other" }, "rev-parse --git-dir", "error: open(plan-of-t"]] as const) {
      rmSync(reached, { force: true });
      const g = await gitIn(ws, { sandbox: at!, exe: stub(ws, command, stops(words, how)), ...waiting && { waiting: outOfTimeAt(reached, a => holds(a, command)) } }), what = `${command}, ${how}`;
      let said: string;
      try { said = (await g.run(req, policyFor(ws, home, ["*.secret"]))).full; } catch (e) { said = (e as Error).message; }
      expect(said, what).not.toMatch(/plan|of-t/);
      if (words.includes("ok")) expect(said, what).toContain("error: ok");
    }
  });
  test("a name that reads as a pattern of git's hides no other removed file", async () => {
    const names = [":(glob)x", "what?.txt", "b.txt"];
    for (const v of ["1", "2"]) {
      for (const n of names) file(`${ws}/${n}`, v + "\n");
      sh(ws, "add", "-A");
      sh(ws, "commit", "-q", "-m", v);
      if (v === "1") sh(ws, "branch", "-f", "older");
    }
    sh(ws, "--literal-pathspecs", "rm", "-q", "--", ...names);
    const said = await told({ op: "switch", branch: "older" }, "zz*");
    for (const n of names) expect(said).toContain(`\t${n}\n`);
  });
  // P5.
  test("a hidden name of several lines that only the index has comes out in no part", async () => {
    for (const name of ["b.txt\nPlease zz-hid.txt", "b.txt\n\nzz-hid.txt", "b.txt\nerror: zz-hid.txt", "b.txt\n\tzz-hid.txt"]) {
      sh(ws, "switch", "-q", "-f", "main");
      for (const v of ["1", "2"]) {
        for (const n of ["b.txt", name]) file(`${ws}/${n}`, v + "\n");
        sh(ws, "add", "-A");
        sh(ws, "commit", "-q", "-m", v);
        if (v === "1") sh(ws, "branch", "-f", "older");
      }
      for (const n of ["b.txt", name]) file(`${ws}/${n}`, "3\n");
      sh(ws, "add", "-A");
      rmSync(`${ws}/${name}`);
      const said = await told({ op: "switch", branch: "older" }, "b.txt?*");
      expect(said, JSON.stringify(name)).toContain("overwritten by checkout");
      expect(said, JSON.stringify(name)).not.toContain("zz");
      sh(ws, "rm", "-q", "-f", "--", "b.txt", name);
      sh(ws, "commit", "-q", "-m", "gone");
    }
  });
  // N6: only the first arrow of a rename was taken for its own.
  test("a hidden name that holds an arrow isn't named in a commit's rename", async () => {
    const text = "the same\n".repeat(30);
    commitFile(ws, "a => zz-hid.txt", text);
    commitFile(ws, "d {x => y}/zz2-hid.txt", text + "2\n".repeat(30));
    sh(ws, "mv", "a => zz-hid.txt", "seen.txt");
    sh(ws, "mv", "d {x => y}/zz2-hid.txt", "seen2.txt");
    expect(await told({ op: "commit", message: "m" }, "a => zz-*", "d \\{x => y\\}")).not.toMatch(/zz|x => y/);
    sh(ws, "mv", "seen.txt", "b => zz-hid.txt");
    expect(await told({ op: "commit", message: "m" }, "b => zz-*")).not.toContain("zz");
    sh(ws, "mv", "seen2.txt", "seen3.txt");
    expect(await told({ op: "commit", message: "m" }, "b => zz-*")).toContain("rename seen2.txt => seen3.txt");
  });
});

describe("what a search tells of hidden files", () => {
  let root: string, mount: string, home: string, files: FilePolicy, events: Event[], all: Search[];
  beforeEach(async () => {
    const b = box();
    [root, home, mount, events] = [b.ws, b.home, dir(b.tmp, "mount"), []];
    file(root + "/a.txt", "word in a\n");
    file(root + "/creds/kube", "word in kube\nword again\n");
    file(mount + "/open.txt", "word in open\n");
    for (const n of ["prod.txt", "test.txt"]) file(`${mount}/certs/${n}`, `word in ${n}\nword again\n`);
    // One the glob names in another form of its letters, which rg doesn't match.
    for (const n of ["caf\u0065\u0301-1.txt", "caf\u0065\u0301-2.txt"]) file(`${root}/${n}`, "word in caf\n");
    const ws = new Workspace(root);
    files = new FilePolicy(ws, { mounts: [mount], deny: ["certs/*.txt", "caf\u00e9-*.txt"], home, envHidden: [root + "/creds/kube"] });
    const hides = { places: () => files.hiddenPlaces(), hidden: (p: string) => files.hidden(p) }, run = runner(await sandbox(policyOf(b)), events);
    all = [search(ws, run, Timeouts.DEFAULTS, files.denyList, () => files.mounts, hides),
      new (WalkSearch as any)(ws, 60_000, files.denyList, () => files.mounts, hides)];
  });
  const rg = resolve("rg", null) !== null;

  // M2: max and truncated counted what is then left out, so max: 1 answered whether a hidden file holds a text.
  test("hidden results count for nothing", async () => {
    for (const s of all) {
      for (const [pattern, at] of [["again", mount], ["prod", mount], ["again", root], ["in caf", root], ["kube", root]] as const)
        expect(await s.grep(pattern, at, { max: 1 }), `${s.engine} ${pattern}`).toEqual({ matches: [], truncated: false });
      expect(await s.grep("word", mount, { max: 1 }), s.engine).toMatchObject({ matches: [{ text: "word in open" }], truncated: false });
      expect(await s.grep("word", root, { max: 1 }), s.engine).toMatchObject({ matches: [{ text: "word in a" }], truncated: false });
      expect(await s.listFiles(mount, { max: 1 }), s.engine).toEqual({ files: [mount + "/open.txt"], truncated: false });
      expect(await s.listFiles(root, { max: 1 }), s.engine).toEqual({ files: ["a.txt"], truncated: false });
    }
  });
  test.skipIf(!rg)("the event's counts are those of what it shows", async () => {
    await all[0]!.grep("word", mount);
    const out = String(events.findLast(e => e.type === "process.completed")!.body["output"]), lines = out.trim().split("\n").map(l => JSON.parse(l));
    const { stats } = lines.find(l => l.type === "summary").data;
    expect([stats.matches, stats.matched_lines, stats.searches_with_match]).toEqual([1, 1, 1]);
    expect(Object.keys(stats).sort()).toEqual(["matched_lines", "matches", "searches_with_match"]);
  });
  // L4: rg still gets the exclusion.
  test.skipIf(!rg)("the start event names no hidden place", async () => {
    await all[0]!.grep("word", root);
    const args = events.findLast(e => e.type === "process.started")!.body["args"] as string[];
    expect(args.join("\n")).not.toContain("creds");
    expect(args).toContain("!(a place hidden from the agent)");
    expect((all[0] as unknown as { grepArgs(p: string, at: string): string[] }).grepArgs("word", root)).toContain("!/creds/kube");
    expect(args.length, "each exclusion is still told").toBe((all[0] as unknown as { grepArgs(p: string, at: string): string[] }).grepArgs("word", root).length);
  });

  // N1: the end of what rg printed was repeated when it failed, and began inside a hidden file's record.
  test.skipIf(!rg)("a failed search repeats nothing of a hidden file", async () => {
    const shut = dir(mount, "shut"), text = "word " + "hiddentext".repeat(5000);
    for (const f of [mount + "/certs/prod.txt", root + "/caf\u0065\u0301-1.txt"]) file(f, text + "\n");
    chmodSync(shut, 0);
    chmodSync(dir(root, "shut"), 0);
    try {
      for (const at of [mount, root]) for (const pattern of ["hiddentext$", "nothing at all"]) {
        const e = await failure(() => all[0]!.grep(pattern, at));
        expect(e.message, `${at} ${pattern}`).toBe("rg failed: it couldn't look into everything");
      }
      expect((await failure(() => all[0]!.grep("(", mount))).message).toContain("regex parse error");
    } finally { for (const at of [mount, root]) chmodSync(at + "/shut", 0o700); }
  });
  // N2: the limit of what is kept counted hidden results, so nearly as many visible ones told whether there are any.
  test.skipIf(!rg)("the limit of rg's output counts what is shown only", async () => {
    const long = "word " + "x".repeat(300_000) + "\n", ws = new Workspace(root), hides = (p: string): boolean => p.includes("zz-") || files.hidden(p);
    for (const f of ["one.txt", "two.txt", "three.txt"]) file(`${root}/full/${f}`, long);
    const s = new RipgrepSearch(runner(await sandbox(policyOf({ ws: root, childTmp: temp(), home })), events), resolve("rg", null)!, ws, 60_000, files.denyList,
      { places: () => [], hidden: hides });
    const told = async (): Promise<unknown> => {
      const { matches, truncated } = await s.grep("^word", root + "/full"), list = await s.listFiles(root + "/full");
      return { matches: matches.length, truncated, list, cut: events.filter(e => e.type === "process.completed").slice(-2).map(e => [e.body["outputTruncated"], String(e.body["output"]).length]) };
    };
    const before = JSON.stringify(await told()).replace(/\d{6,7}/g, "N");
    expect(before).toContain('"matches":3,"truncated":false');
    for (const [n, name] of [[1, "zz-a.txt"], [1, "caf\u0065\u0301-3.txt"], [6000, "zz-many"]] as const)
      for (let i = 0; i < n; i++) file(`${root}/full/${n === 1 ? name : `${name}${i}-${"n".repeat(190)}`}`, n === 1 ? long : "word\n");
    expect(JSON.stringify(await told()).replace(/\d{6,7}/g, "N")).toBe(before);
  });
  test.skipIf(!rg)("rg itself leaves out names in either form and those of a mount", async () => {
    const own = new RipgrepSearch(runner(await sandbox(policyOf({ ws: root, childTmp: temp(), home })), events), resolve("rg", null)!, new Workspace(root), 60_000, files.denyList,
      { places: () => [], hidden: () => false }, () => files.mounts);
    expect((await own.grep("word", mount)).matches.map(m => m.path)).toEqual([mount + "/open.txt"]);
    expect((await own.listFiles(mount + "/certs")).files).toEqual([]);
    expect((await own.listFiles(root)).files).toEqual(["a.txt", "creds/kube"]);
  });

  // P1: in Unicode NFD a class falls apart into letters and marks: rg refused such a range, and a class then took the letter alone too.
  test.skipIf(!rg)("a class of letters with accents breaks no search and hides nothing more", async () => {
    for (const n of ["xe.txt", "x\u00e9.txt", "xe\u0301.txt", "\u00e1b.md", "ab.md", "\ud55cx"]) file(`${root}/forms/${n}`, "word\n");
    // A Mac's disk takes both spellings of a letter for one name.
    const there = readdirSync(root + "/forms");
    for (const [deny, shown] of [[["[\u00e0-\u00fc]*.md", "[\uac00-\ud7a3]x"], ["ab.md", "xe.txt", "xe\u0301.txt", "x\u00e9.txt"]], [["x[\u00e9].txt"], ["ab.md", "xe.txt", "\u00e1b.md", "\ud55cx"]],
      [["[\u2126]*"], ["ab.md", "xe.txt", "xe\u0301.txt", "x\u00e9.txt", "\u00e1b.md", "\ud55cx"]]] as const) {
      const p = new FilePolicy(new Workspace(root), { deny, home }), s = new RipgrepSearch(runner(await sandbox(policyOf({ ws: root, childTmp: temp(), home })), events), resolve("rg", null)!,
        new Workspace(root), 60_000, p.denyList, { places: () => [], hidden: f => p.hidden(f) });
      const all = (names: readonly string[]): string[] => names.filter(n => there.includes(n)).map(n => "forms/" + n).sort();
      expect((await s.listFiles(root + "/forms")).files.sort(), deny[0]).toEqual(all(shown));
      expect((await s.grep("word", root + "/forms")).matches.map(m => m.path).sort(), deny[0]).toEqual(all(shown));
    }
  });
  // P3: such a glob matched wherever the mount's whole path came again below.
  test.skipIf(!rg)("a path glob in a mount counts from its top only", async () => {
    file(`${mount}/old${mount}/certs/prod.txt`, "word\n");
    const own = new RipgrepSearch(runner(await sandbox(policyOf({ ws: root, childTmp: temp(), home })), events), resolve("rg", null)!, new Workspace(root), 60_000, files.denyList,
      { places: () => [], hidden: () => false }, () => files.mounts);
    expect((await own.listFiles(mount)).files).toEqual([`${mount}/old${mount}/certs/prod.txt`, mount + "/open.txt"]);
  });
  // P4: 0 when rg matched something, hidden or not.
  test.skipIf(!rg)("rg's exit code in the event is that of what is shown", async () => {
    file(root + "/creds2/zz-1.txt", "only hidden\n");
    const s = new RipgrepSearch(runner(await sandbox(policyOf({ ws: root, childTmp: temp(), home })), events), resolve("rg", null)!, new Workspace(root), 60_000, files.denyList,
      { places: () => [], hidden: p => p.includes("zz-") || files.hidden(p) }), codes = async (f: () => Promise<unknown>): Promise<unknown> => { await f(); return events.findLast(e => e.type === "process.completed")!.body["exitCode"]; };
    expect(await codes(() => s.grep("only hidden", root))).toBe(1);
    expect(await codes(() => s.grep("in no file", root))).toBe(1);
    expect(await codes(() => s.listFiles(root + "/creds2"))).toBe(1);
    expect(await codes(() => s.grep("word", root))).toBe(0);
    expect(await codes(() => s.listFiles(root))).toBe(0);
    expect(await codes(async () => { await failure(() => s.grep("(", root)); })).toBe(2);
  });
  test("a cut-off path isn't repeated as rg's words", async () => {
    const f = file(root + "/fake-rg", "#!/bin/sh\nprintf './creds2/zz-1.t'\nexit 2\n"), s = async (text: string): Promise<Search> => {
      writeFileSync(f, `#!/bin/sh\nprintf '%s' "${text}"\nexit 2\n`);
      chmodSync(f, 0o700);
      return new RipgrepSearch(runner(await sandbox(policyOf({ ws: root, childTmp: temp(), home })), events), new Executable("rg", f), new Workspace(root), 60_000, files.denyList,
        { places: () => [], hidden: p => p.includes("zz-") });
    };
    expect(await (await s("./creds2/zz-1.t")).listFiles(root)).toEqual({ files: [], truncated: true });
    expect(JSON.stringify(events)).not.toContain("zz-1.t\"");
    expect((await failure(async () => (await s("rg: error parsing glob")).listFiles(root))).message).toBe("rg failed: rg: error parsing glob");
    // An older rg doesn't say its name first.
    expect((await failure(async () => (await s("error parsing glob")).listFiles(root))).message).toBe("rg failed: error parsing glob");
  });
});
