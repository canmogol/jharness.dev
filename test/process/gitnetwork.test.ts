import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import type { Fields } from "../../src/events/json.ts";
import { basic, kind, toJson, type CredentialHint, type GitOperations } from "../../src/process/gitoperations.ts";
import type { Left } from "../../src/process/gitclosing.ts";
import { Cancel, Interrupted } from "../../src/process/cancel.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { within, type ProcessResult, type Waiting } from "../../src/process/runner.ts";
import * as Spelling from "../../src/security/spelling.ts";
import { boxOf, commitFile, GIT, gitIn, holds, identity, noTimeFor, ok, outOfTimeAt, refusal, repository, sh, stub, type Setup } from "../support/git.ts";
import { GitServer, HOST, TOKEN } from "../support/gitserver.ts";
import { cleanUp, dir, file } from "../support/help.ts";
import { failure, processesWith } from "../support/sandbox.ts";
import { until } from "../support/until.ts";

setDefaultTimeout(180_000);
let srv: GitServer, ws: string;
beforeEach(async () => { srv = await GitServer.open(); ws = srv.ws; });
afterEach(() => { srv.close(); cleanUp(); });

const PULL = { op: "pull", ref: "main" }, PUSH = { op: "push", ref: "main" };
const said = (): string => JSON.stringify(srv.events.map(e => [e.type, e.body]));
/** A clone in the workspace, whose own settings name who commits. */
async function clone(name: string, o: Setup = {}, path = "repo.git"): Promise<string> {
  await ok(await srv.ops(ws, o), { op: "clone", url: srv.url(path), dir: name });
  identity(`${ws}/${name}`);
  return `${ws}/${name}`;
}

// Spec 017: over HTTPS through a proxy and the real OS sandbox.
describe("GitNetworkTest", () => {
  // Spec 230: nor does a pull put a file in the place of one the disk takes for the same name.
  test("aPullLosesNothingToAnotherSpelling", async () => {
    const b = await clone("b"), f = file(b + "/docs/a.txt", "committed\n");
    sh(b, "add", "docs");
    sh(b, "commit", "-q", "-m", "docs");
    const at = sh(b, "rev-parse", "HEAD");
    sh(b, "update-index", "--add", "--cacheinfo", `100644,${sh(b, "hash-object", "-w", "README.md")},DOCS`);
    sh(b, "commit", "-q", "-m", "a file");
    await ok(await srv.ops(b), PUSH);
    sh(b, "update-ref", "refs/heads/main", at);
    sh(b, "read-tree", "HEAD");
    file(f, "mine\n");
    const no = await refusal(await srv.ops(b, existsSync(b + "/.GIT") ? {} : { samePlace: Spelling.same }), PULL);
    expect(no).toContain("pulling from origin would put DOCS in the place of docs,");
    expect(no).toContain("ask the user to pull");
    expect([readFileSync(f, "utf8"), sh(b, "rev-parse", "HEAD")]).toEqual(["mine\n", at]);
  });

  // Spec 229: a pull whose check gets no answer, or that would replace a nested repository, merges nothing.
  test("aPullIsCheckedOrRefused", async () => {
    const b = await clone("b"), nested = repository(b + "/nested");
    commitFile(nested, "n.txt", "n\n");
    commitFile(nested, "lib/deep.txt", "deep\n");
    sh(b, "-c", "advice.addEmbeddedRepo=false", "add", "nested");
    sh(b, "commit", "-q", "-m", "nested");
    await ok(await srv.ops(b), PUSH);
    const at = sh(b, "rev-parse", "HEAD"), blob = sh(b, "hash-object", "-w", "README.md"), back = (to: string): void =>
      { sh(b, "update-ref", "refs/heads/main", to); sh(b, "read-tree", "HEAD"); };
    // What is pushed has a file in its place, or in that of a folder in it.
    for (const place of ["nested/lib", "nested"]) {
      sh(b, "rm", "-q", "-r", "--cached", "nested");
      sh(b, "update-index", "--add", "--cacheinfo", `100644,${blob},${place}`);
      sh(b, "commit", "-q", "-m", "a file");
      await ok(await srv.ops(b), PUSH);
      const pushed = sh(b, "rev-parse", "HEAD");
      back(at);
      const no = await refusal(await srv.ops(b), PULL);
      for (const part of ["nested", "repository of its own", "ask the user to pull"]) expect(no, place).toContain(part);
      expect(readFileSync(nested + "/lib/deep.txt", "utf8")).toBe("deep\n");
      if (place === "nested/lib") back(pushed); // the next push builds on this one
    }
    for (const command of ["rev-parse --git-path", "rev-parse --verify --quiet HEAD^{commit}", "diff --name-only", "ls-files", "diff --cached"])
      expect(await refusal(await srv.ops(b, { exe: stub(b, command, "echo broken >&2; exit 1") }), PULL),
        command).toContain("couldn't check that .jharness/ stays as it is");
    expect([readFileSync(nested + "/n.txt", "utf8"), sh(b, "rev-parse", "HEAD")]).toEqual(["n\n", at]);
  });

  function emptyClone(): string {
    const a = repository(ws + "/empty");
    sh(a, "remote", "add", "origin", srv.url());
    return a;
  }

  // Into a branch without a commit git's merge would overwrite ignored files without a word.
  test("aPullIntoAnEmptyBranchKeepsIgnoredFiles", async () => {
    const b = await clone("b"), a = emptyClone(), hidden = (p: string): boolean => p.endsWith(".env"), read = (p: string): string =>
      readFileSync(`${a}/${p}`, "utf8");
    commitFile(b, ".env", "theirs\n");
    commitFile(b, "local.txt", "theirs\n");
    await ok(await srv.ops(b), PUSH);
    file(a + "/.git/info/exclude", ".env\nlocal.txt\n");
    file(a + "/.env", "mine\n");
    file(a + "/local.txt", "mine\n");
    const g = await srv.ops(a), kept = await g.run(PULL, hidden);
    expect([read(".env"), read("local.txt")]).toEqual(["mine\n", "mine\n"]);
    expect(kept.exitCode).not.toBe(0);
    expect(kept.output).toContain("local.txt");
    expect(kept.output).not.toContain(".env");
    // With something staged too.
    file(a + "/staged.txt", "mine\n");
    await ok(g, { op: "add", paths: ["staged.txt"] });
    expect((await g.run(PULL, hidden)).exitCode).not.toBe(0);
    expect(read(".env")).toBe("mine\n");
    rmSync(a + "/.env");
    rmSync(a + "/local.txt");
    await ok(g, PULL, hidden);
    expect(read("local.txt")).toBe("theirs\n");
    expect((await ok(g, { op: "status" })).output).toMatch(/^## main[^]*A {2}staged\.txt/);
  });

  // Without "ref" git fetches every branch and marks none to merge, unless the branch names its upstream.
  test("aPullIntoAnEmptyBranchNeedsToKnowWhichBranch", async () => {
    const b = await clone("b"), a = emptyClone(), g = await srv.ops(a);
    sh(b, "switch", "-q", "-c", "alpha");
    commitFile(b, "alpha.txt");
    await ok(await srv.ops(b), { op: "push", ref: "alpha" });
    expect(await refusal(g, { op: "pull" })).toContain("\"ref\"");
    expect([existsSync(a + "/alpha.txt"), existsSync(a + "/README.md")]).toEqual([false, false]);
    sh(a, "config", "branch.main.remote", "origin");
    sh(a, "config", "branch.main.merge", "refs/heads/main");
    await ok(g, { op: "pull" });
    expect([existsSync(a + "/alpha.txt"), existsSync(a + "/README.md")]).toEqual([false, true]);
  });

  // A server can send any amount of text; checking it for hidden names keeps to the call's time, and the rest isn't shown.
  test("aServersLongMessageIsCheckedInTimeOrNotShown", async () => {
    const b = await clone("b"), g = await srv.ops(b), t0 = performance.now();
    srv.failure = `look at vault.key first\n${Array.from({ length: 300 }, (_, i) => "a b c d e f g h i j k l m n o p ".replaceAll(" ", i + " ") + "\n").join("")}and vault.key\n`;
    // A look at the disk takes some time.
    const r = await g.run({ ...PULL, timeoutMs: 4000 }, p => { Bun.sleepSync(1); return p.endsWith(".key"); });
    expect(r.exitCode).not.toBe(0);
    expect(performance.now() - t0).toBeLessThan(12_000);
    expect(r.full + r.output).not.toContain("vault.key");
    expect(r.output).toContain("not shown");
  });

  // A branch can name two upstreams; the commit that is checked for project configuration is the one that is merged.
  test("aPullMergesOnlyTheCommitItChecked", async () => {
    const a = await clone("a"), b = await clone("b");
    sh(b, "switch", "-q", "-c", "zeta");
    commitFile(b, ".jharness/config.json", "{}\n");
    await ok(await srv.ops(b), { op: "push", ref: "zeta" });
    sh(a, "config", "--add", "branch.main.merge", "refs/heads/zeta");
    const before = sh(a, "rev-parse", "HEAD");
    expect(await refusal(await srv.ops(a), { op: "pull" })).toContain("\"ref\"");
    expect([existsSync(a + "/.jharness"), sh(a, "rev-parse", "HEAD")]).toEqual([false, before]);
    // One upstream, or a ref: as before.
    sh(a, "config", "--replace-all", "branch.main.merge", "refs/heads/main");
    sh(b, "switch", "-q", "main");
    commitFile(b, "new.txt");
    await ok(await srv.ops(b), PUSH);
    await ok(await srv.ops(a), { op: "pull" });
    expect(existsSync(a + "/new.txt")).toBeTrue();
  });

  // A commit made while the pull runs stays the branch's.
  test("aPullIntoAnEmptyBranchMovesNoBranchThatGotACommit", async () => {
    const a = emptyClone();
    let mine = "";
    const events = { push(...es: typeof srv.events) {
      for (const e of es) {
        seen ||= JSON.stringify(e.body).includes("symbolic-ref");
        if (mine !== "" || !seen || e.type !== "process.completed") continue;
        commitFile(a, "mine.txt");
        mine = sh(a, "rev-parse", "main");
      }
      return 0;
    } } as typeof srv.events;
    let seen = false;
    const r = await (await srv.ops(a, { events })).run(PULL);
    expect(mine).not.toBe("");
    expect(r.exitCode).not.toBe(0);
    expect(sh(a, "rev-parse", "main")).toBe(mine);
  });

  test("cloneFetchPullAndPushThroughTheProxy", async () => {
    const top = await srv.ops(), read = (p: string): string => readFileSync(`${ws}/${p}`, "utf8");
    expect(await top.summary({ op: "clone", url: srv.url() })).toBe(`git clone ${srv.url()} into repo`);
    await ok(top, { op: "clone", url: srv.url() });
    const a = ws + "/repo", b = await clone("b"), ga = await srv.ops(a), gb = await srv.ops(b);
    expect(read("repo/README.md")).toBe("seed\n");
    expect(srv.events.some(e => e.type === "network.allowed" && e.body["host"] === HOST)).toBeTrue(); // through the proxy
    expect(srv.events.some(e => e.type === "process.started" && e.body["network"] === true)).toBeTrue();
    commitFile(b, "B.txt", "from b\n", "add B");
    expect(await gb.summary(PUSH)).toBe("git push origin main → " + srv.url());
    await ok(gb, PUSH);
    expect(srv.log()).toContain("add B");
    await ok(ga, { op: "fetch", prune: true });
    expect((await ok(ga, { op: "status" })).output).toContain("behind 1");
    // Spec 227: a file git ignores here is kept, not overwritten by the one the pull brings.
    file(a + "/.git/info/exclude", "B.txt\n");
    file(a + "/B.txt", "mine\n");
    const kept = await ga.run(PULL);
    expect(kept.exitCode).not.toBe(0);
    expect(kept.output).toContain("B.txt");
    expect(read("repo/B.txt")).toBe("mine\n");
    rmSync(a + "/B.txt");
    await ok(ga, PULL);
    expect(read("repo/B.txt")).toBe("from b\n");
    // Spec 114: a pull that would change project configuration is refused, and leaves the workspace as it was.
    commitFile(b, ".jharness/network.rules", "default allow\n");
    await ok(gb, PUSH);
    const no = await refusal(ga, PULL);
    expect(no).toContain(".jharness/network.rules");
    expect(no).toContain("ask the user to pull");
    expect(existsSync(a + "/.jharness/network.rules")).toBeFalse();
    // Spec 228: nor under another spelling of the folder, which macOS takes for the same one.
    sh(b, "switch", "-q", "-c", "other", "HEAD~1");
    commitFile(b, ".JHARNESS/network.rules", "default allow\n");
    await ok(gb, { op: "push", ref: "other" });
    expect(await refusal(ga, { op: "pull", ref: "other" })).toContain("ask the user to pull");
    expect(existsSync(a + "/.JHARNESS")).toBeFalse();
    for (const secret of [TOKEN, basic(TOKEN), srv.proxy.password]) expect(said()).not.toContain(secret);
    expect([...new Set(srv.authorizations)]).toEqual(["Basic " + basic(TOKEN)]);
  });

  test("tokensGoOnlyToTheirHost", async () => {
    const tokens = { "other.test": TOKEN }, a = await clone("repo", { tokens });
    commitFile(a, "C.txt", "c\n", "add C");
    expect((await (await srv.ops(a, { tokens })).run({ op: "push" })).exitCode).not.toBe(0);
    expect(srv.authorizations).toEqual([]);
    expect(srv.log()).not.toContain("add C");
  });

  test("deniedHostsFailAtTheProxy", async () => {
    expect((await (await srv.ops()).run({ op: "clone", url: "https://denied.test/x.git" })).exitCode).not.toBe(0);
    expect(existsSync(ws + "/x")).toBeFalse();
    expect(srv.events.some(e => e.type === "network.blocked" && e.body["host"] === "denied.test")).toBeTrue();
  });

  test("onlyHttpsRemotes", async () => {
    const a = await clone("repo"), g = await srv.ops(a);
    for (const url of [`http://${srv.hostKey}/repo.git`, "git@github.com:a/b.git", "ssh://git@github.com/a/b.git", srv.root + "/repo.git", "ext::sh -c touch% /tmp/pwned"]) {
      sh(a, "remote", "set-url", "origin", url);
      expect(await refusal(g, { op: "fetch" }), url).toContain("https:// remotes only");
    }
    sh(a, "remote", "set-url", "origin", srv.url());
    sh(a, "remote", "set-url", "--push", "origin", `http://${srv.hostKey}/repo.git`);
    await expect(g.summary({ op: "push" })).rejects.toThrow(OperationException); // the push URL is checked too
    expect(await refusal(g, { op: "fetch", remote: "upstream" })).toContain("no remote named \"upstream\"");
  });

  test("riskyRepositoryConfigIsRefused", async () => {
    const a = await clone("repo"), marker = a + "/.git/pwned";
    for (const [k, v] of [["credential.helper", "!touch " + marker], [`credential.https://${HOST}.helper`, "!touch " + marker], ["core.askPass", marker], ["core.sshCommand", "touch " + marker], ["protocol.file.allow", "always"],
      ["http.cookieFile", "/etc/passwd"], ["remote.origin.uploadpack", "touch " + marker]] as const) {
      sh(a, "config", k, v);
      expect(await refusal(await srv.ops(a), { op: "fetch" }), k).toStartWith("the repository's own config sets " + k.split(".")[0]);
      sh(a, "config", "--unset", k);
    }
    expect(existsSync(marker)).toBeFalse();
    await ok(await srv.ops(a), { op: "fetch" });
  });

  test("offlineAndNoProxyRefuseAtOnce", async () => {
    const off = await srv.ops(ws, { offline: true, tokens: {} }), clone = { op: "clone", url: srv.url() };
    for (const req of [clone, { op: "fetch" }, { op: "pull" }, { op: "push" }]) expect(await refusal(off, req)).toStartWith("offline mode: git ");
    await expect(off.summary(clone)).rejects.toThrow(OperationException);
    expect(await refusal(await gitIn(ws, { sandbox: await boxOf(ws) }), clone)).toContain("needs the egress proxy");
  });

  test("requestsAreChecked", async () => {
    const g = await srv.ops();
    dir(ws, "taken");
    for (const [req, message] of [[{ op: "fetch", ref: "+main" }, "\"ref\""], [{ op: "push", ref: "main:main" }, "\"ref\""], [{ op: "push", ref: "--force" }, "\"ref\""], [{ op: "push", remote: "-o" }, "\"remote\""],
      [{ op: "push", force: true }, "does not take \"force\" (takes: ref, remote, setUpstream, timeoutMs)"], [{ op: "clone", url: "http://example.com/a.git" }, "https://"], [{ op: "clone", url: "https://u:p@example.com/a.git" }, "user name"],
      [{ op: "clone", url: "https://example.com/a.git", dir: "taken" }, "already exists"], [{ op: "clone", url: "https://example.com/a.git", dir: "../out" }, ""], [{ op: "clone" }, "needs a \"url\""]] as [Fields, string][])
      expect(() => g.args(req), JSON.stringify(req)).toThrow(message);
    expect(g.args({ op: "push", ref: "feature/x", setUpstream: true })).toEqual(["push", "--no-verify", "--set-upstream", "origin", "feature/x"]);
    expect(g.args({ op: "pull" })).toEqual(["pull", "--ff-only", "--no-verify-signatures", "--no-rebase", "--no-recurse-submodules", "--no-edit", "origin"]);
    expect(g.args({ op: "clone", url: "https://example.com/a/./b/../lib.git" })).toEqual(["clone", "--no-recurse-submodules", "--", "https://example.com/a/lib.git", "lib"]);
    expect(["fetch", "pull", "push", "clone"].map(op => kind({ op }))).toEqual(["git-read", "git-write", "git-write", "git-write"]);
  });

  // Spec 232: what is asked before git reaches the remote may run out of time too, and is no answer then.
  test("aLookupBeforeTheNetworkThatRunsOutOfTimeStopsTheCall", async () => {
    const b = await clone("b"), before = srv.requests.length;
    for (const command of ["get-url", "--name-only --list", "--get-regexp"]) for (const op of ["fetch", "pull", "push"]) {
      const what = `${op} ${command}`, no = await refusal(await srv.ops(b, { waiting: noTimeFor(command) }), { op, ref: "main" });
      expect(no, what).toContain("ran out of time");
      expect(no, what).not.toMatch(/no remote named|failed/);
    }
    expect(srv.requests.length, "nothing reached the remote").toBe(before);
  });

  // Spec 232: with the network git runs under one more program in the sandbox, and is still the one that is asked.
  test("aStoppedCloneIsRemovedByGit", async () => {
    const reached = ws + "/reached", ended = Promise.withResolvers<void>();
    srv.beforeAnswer = () => { file(reached); return ended.promise; };
    const c = await (await srv.ops(ws, { waiting: outOfTimeAt(reached, a => a.includes("clone")) })).run({ op: "clone", url: srv.url(), dir: "c" });
    ended.resolve();
    expect(c.timedOut).toBeTrue();
    expect(existsSync(ws + "/c"), "git removed what it had made").toBeFalse();
    expect(c.output).toContain("Time ran out");
    expect(c.output).toContain("c isn't there: nothing was cloned.");
  });

  // Spec 234: a pull stopped in its fetch, or after it, merges nothing, but the remote's branches may have moved.
  test("aStoppedPullSaysThatItMayHaveFetched", async () => {
    const a = await clone("a"), b = await clone("b"), old = sh(a, "rev-parse", "HEAD"), reached = a + "/.git/reached";
    file(b + "/README.md", "new\n");
    sh(b, "commit", "-q", "-am", "new");
    await ok(await srv.ops(b), PUSH);
    const said = "Nothing was merged; the fetch may have updated the remote's branches.", FETCH = "fetch --no-recurse-submodules";
    // Right after the last lookup before the fetch, during it, and after it.
    for (const [command, instead, says] of [["--name-only --list", "exec sleep 60", null], [FETCH, "exec sleep 60", said], ["rev-parse --git-path FETCH_HEAD", "exec sleep 60", said]] as const) {
      rmSync(reached, { force: true });
      const exe = stub(a, command, `: > '${reached}'; ${instead}`), stop = new AbortController(), left: Left[] = [];
      const g = await srv.ops(a, { exe }), thrown = Cancel.by(stop.signal, () => failure(() => g.run(PULL, () => false, null, null, l => { left.push(l); })));
      await until(command, () => existsSync(reached));
      stop.abort();
      expect(await thrown, command).toBeInstanceOf(Interrupted);
      expect(left, command).toEqual([{ op: "pull", stopped: true, files: false, user: says ?? "", agent: says ?? "Nothing was changed.",
        ...says === null && { later: "Nothing was changed." } }]);
      expect(sh(a, "rev-parse", "HEAD"), command).toBe(old);
    }
  });

  // Later git has several processes of its own, one of them in the middle of the pack that never ends.
  test("a clone that waits for the rest of the pack leaves nothing when it is stopped, by its time or by Esc", async () => {
    const reached = ws + "/reached", ended = Promise.withResolvers<void>();
    srv.beforeAnswer = () => {
      if (!srv.requests.at(-1)!.includes("/git-upload-pack ")) return;
      file(reached);
      return ended.promise;
    };
    const CLONE = { op: "clone", url: srv.url(), dir: "c" }, late = await srv.ops(ws, { waiting: outOfTimeAt(reached, a => a.includes("clone")) });
    expect((await late.run(CLONE)).output).toContain("c isn't there: nothing was cloned.");
    expect(await processesWith(srv.hostKey)).toEqual([]);
    rmSync(reached);
    const stop = new AbortController(), g = await srv.ops(ws), thrown = Cancel.by(stop.signal, () => failure(() => g.run(CLONE)));
    await until("the clone", () => existsSync(reached));
    expect((await processesWith(srv.hostKey)).length, "or this asks nothing").toBeGreaterThan(1);
    stop.abort();
    expect(await thrown).toBeInstanceOf(Interrupted);
    ended.resolve();
    expect(existsSync(ws + "/c")).toBeFalse();
    expect(await processesWith(srv.hostKey)).toEqual([]);
  });

  /** Runs the call with a git that does `instead` for this command, until it has made the file REACHED. */
  async function outOfTime(root: string, command: string, instead: string, req: Fields, waiting?: (at: Waiting) => Waiting): Promise<ProcessResult> {
    // Where every program in the sandbox may write, a clone's git too.
    const reached = srv.sandbox.policy.tmp + "/reached", at = outOfTimeAt(reached, a => holds(a, command));
    rmSync(reached, { force: true });
    const exe = stub(root, command, instead.replaceAll("REAL", `'${GIT.path}'`).replaceAll("REACHED", `: > '${reached}'`) + "; exec sleep 60");
    const r = await (await srv.ops(root, { exe, waiting: waiting?.(at) ?? at })).run(req, () => false);
    expect(r.timedOut, r.output).toBeTrue();
    expect(r.output).toContain("Time ran out (60000 ms), so git was stopped.");
    return r;
  }

  // Spec 232: each call to a remote says what it knows once its time is out.
  test("aNetworkCallOutOfTimeSaysWhatItLeft", async () => {
    const a = await clone("a"), b = await clone("b"), old = sh(a, "rev-parse", "HEAD");
    file(b + "/README.md", "new\n");
    sh(b, "commit", "-q", "-am", "new");
    const pushed = sh(b, "rev-parse", "HEAD");
    expect((await outOfTime(b, "push --no-verify", "REAL \"$@\"; REACHED", PUSH)).output).toContain("The remote may have taken the push: fetch before you push again.");
    expect(srv.log(), "it had").toContain("new");

    const FETCH = "fetch --no-recurse-submodules", MERGE = "merge --ff-only";
    expect((await outOfTime(a, FETCH, "REACHED", { op: "fetch" })).output).toBe("Time ran out (60000 ms), so git was stopped.\n");
    expect((await outOfTime(a, FETCH, "REACHED", PULL)).output).toContain("Nothing was merged; the fetch may have updated the remote's branches.");
    expect((await outOfTime(a, MERGE, "echo half > README.md; REACHED", PULL)).output).toContain("HEAD is on main, and files may be half changed");
    expect(sh(a, "rev-parse", "HEAD")).toBe(old);
    sh(a, "checkout", "-q", "README.md");
    expect((await outOfTime(a, MERGE, "REAL \"$@\"; REACHED", PULL)).output).toContain("HEAD is on main, so the pull is done.");
    expect(sh(a, "rev-parse", "HEAD")).toBe(pushed);

    const c = await outOfTime(a, "clone --no-recurse-submodules", "mkdir c; REACHED", { op: "clone", url: srv.url(), dir: "c" });
    expect(c.output).toContain("c isn't there: nothing was cloned.");
    expect(existsSync(a + "/c"), "what git didn't get far with stays away from the workspace").toBeFalse();
  });

  // Spec 232: git keeps a clone it is stopped in while it checks out the files, and a complete one is no rubbish.
  test("aCloneThatStaysIsToldByItsState", async () => {
    const b = await clone("b"), into = (dir: string): Fields => ({ op: "clone", url: srv.url(), dir }), CLONE = "clone --no-recurse-submodules";
    file(b + "/.gitattributes", "*.slow filter=slow\n");
    file(b + "/z.slow", "text\n");
    sh(b, "add", ".");
    sh(b, "commit", "-q", "-m", "slow");
    await ok(await srv.ops(b), PUSH);

    const part = await outOfTime(b, CLONE, "exec REAL -c \"filter.slow.smudge=REACHED; exec sleep 60\" \"$@\"", into("part"));
    expect([existsSync(b + "/part/.git"), existsSync(b + "/part/.git/index")], "git keeps it").toEqual([true, false]);
    expect(part.output).toContain("part is there with its commits, but not all its files are checked out");
    expect(part.output).not.toContain("delete");
    sh(b + "/part", "reset", "-q", "--hard");
    expect(readFileSync(b + "/part/z.slow", "utf8"), "what the text says to run helps").toBe("text\n");

    // The clone's own settings run nothing while it is looked at.
    const whole = await outOfTime(b, CLONE, "REAL \"$@\"; REAL -C whole config core.fsmonitor 'touch ../ran'; REAL -C whole config diff.external 'touch ../ran'; REACHED",
      into("whole"));
    expect(whole.output).toContain("whole is there and complete");
    expect(whole.output).not.toMatch(/delete|unfinished/);
    expect(existsSync(b + "/ran")).toBeFalse();
    expect((await outOfTime(b, CLONE, "REAL init -q none; REACHED", into("none"))).output).toContain("none isn't there: nothing was cloned.");
    const any = await outOfTime(b, CLONE, "REAL \"$@\"; REACHED", into("any"),
      at => async (ended, args, ms) => !args.includes("diff-index") && at(ended, args, ms));
    expect(any.output).toContain("any is there; it may be complete or unfinished");
  });

  // Spec 232: a pull's fetch has the call's time, and the merge that changes files at least the default.
  test("aShortTimeIsForThePullsFetchOnly", async () => {
    const a = await clone("a"), b = await clone("b"), given: string[] = [], pull = { ...PULL, timeoutMs: 7 };
    file(b + "/README.md", "new\n");
    sh(b, "commit", "-q", "-am", "new");
    await ok(await srv.ops(b), PUSH);
    await ok(await srv.ops(a, { waiting: (ended, args, ms) => {
      for (const step of ["fetch", "merge"]) if (args.includes(step)) given.push(`${step} ${ms}`);
      return within(ended, 60_000);
    } }), pull, () => false);
    expect(given).toEqual(["fetch 7", "merge 60000"]);
    expect(readFileSync(a + "/README.md", "utf8")).toBe("new\n");
    const r = await (await srv.ops(a, { waiting: async (ended, args) => !args.includes("fetch") && within(ended, 60_000) })).run(pull, () => false);
    expect(r.timedOut).toBeTrue();
    expect(r.output).toContain("Time ran out (7 ms), so git was stopped. Nothing was merged;");
  });

  // The upstream is set by a git of its own here, once the push is done: whatever becomes of that one, the push isn't said to have failed.
  test("a push whose upstream isn't set in time says that it is done", async () => {
    const b = await clone("b");
    for (const [i, command] of ["--set-upstream-to=origin/main", "--name-only --list"].entries()) {
      commitFile(b, "f" + i, "x\n", "push " + i);
      let pushed = false;
      const late = noTimeFor(command);
      const g = await srv.ops(b, { waiting: async (ended, args, ms) => {
        const inTime = await (pushed ? late(ended, args, ms) : within(ended, ms));
        pushed ||= args.includes("push");
        return inTime;
      } });
      const r = await g.run({ ...PUSH, setUpstream: true });
      expect(r.exitCode, r.output).toBe(0);
      expect(srv.log()).toContain("push " + i);
      expect(r.output).toContain(i === 0 ? "set up to track 'origin/main'" : "The push is done, but its upstream couldn't be set: git ran out of time");
    }
  });
});

// Spec 134 (AC-03, AC-04, AC-08): a token mapped to HOST/OWNER/REPO or HOST/OWNER is sent only for requests to that repository or owner.
describe("GitTokenScopeTest", () => {
  const TA = "tok_repo_a_x_0123456789", TY = "tok_owner_a_0123456789", TH = "tok_host_0123456789";
  type Tokens = Record<string, string>;
  beforeEach(() => { for (const [r, t] of [["/a/x.git", TA], ["/a/y.git", TY], ["/b/x.git", TH]] as const) srv.repoTokens.set(r, t); });
  const key = (path: string): string => srv.hostKey + (path && "/" + path);
  const ops = (at: string, tokens: Tokens): Promise<GitOperations> =>
    srv.ops(at, { tokens, secretNames: Object.fromEntries(Object.keys(tokens).map(k => [k, "TOKEN_FOR_" + k.replace(/[^A-Za-z0-9]/g, "_").toUpperCase()])) });
  /** Clones it and commits a file there, ready to push. */
  async function withCommit(tokens: Tokens, path: string, name: string): Promise<string> {
    const at = await clone(name, { tokens }, path);
    commitFile(at, name + ".txt");
    return at;
  }
  const push = async (at: string, tokens: Tokens): Promise<number> => (await (await ops(at, tokens)).run(PUSH)).exitCode;
  /** Every request to the prefix carried exactly this. */
  function onlySent(prefix: string, token: string | null): void {
    expect([...new Set(srv.requestsTo(prefix).map(r => r.slice(r.indexOf(" ") + 1)))], prefix).toEqual([token === null ? "-" : "Basic " + basic(token)]);
  }

  test("aRepositoryTokenGoesOnlyToThatRepository", async () => {
    const tokens = { [key("a/x")]: TA }, [ax, ay, bx] = [await withCommit(tokens, "a/x.git", "ax"), await withCommit(tokens, "a/y.git", "ay"), await withCommit(tokens, "b/x.git", "bx")];
    expect(await push(ax, tokens)).toBe(0);
    expect(await push(ay, tokens)).not.toBe(0);
    expect(await push(bx, tokens)).not.toBe(0);
    onlySent("/a/x.git/", TA);
    onlySent("/a/y.git/", null);
    onlySent("/b/x.git/", null);
    for (const t of [TA, basic(TA)]) expect(said()).not.toContain(t);
  });

  test("theMostSpecificKeyWins", async () => {
    const tokens = { [key("")]: TH, [key("a/x")]: TA, [key("a")]: TY };
    for (const [path, name, token] of [["a/x.git", "ax", TA], ["a/y.git", "ay", TY], ["b/x.git", "bx", TH]] as const) {
      expect(await push(await withCommit(tokens, path, name), tokens), path).toBe(0);
      onlySent(`/${path}/`, token);
    }
  });

  test("aRemoteWithAUserNameOrPasswordIsRefused", async () => {
    const tokens = { [key("a/x")]: TA }, ax = await withCommit(tokens, "a/x.git", "ax"), g = await ops(ax, tokens), before = srv.requests.length;
    sh(ax, "remote", "set-url", "origin", `https://someone:pw-in-url-123@${srv.hostKey}/a/x.git`);
    for (const req of [{ op: "fetch" }, PUSH, { op: "pull" }]) {
      const no = await refusal(g, req);
      expect(no).toContain("user name or password");
      expect(no + (await failure(() => g.summary(req))).message).not.toContain("pw-in-url-123");
    }
    expect(srv.requests.length).toBe(before); // git never connected
  });

  test("anEncodedPathMatchesHostKeysOnly", async () => {
    const tokens = { [key("a/x")]: TA }, ax = await withCommit(tokens, "a/x.git", "ax");
    sh(ax, "remote", "set-url", "origin", srv.url("a/%78.git"));
    srv.requests.length = 0;
    await push(ax, tokens);
    onlySent("/a/", null);
  });

  test("aRemoteChangedMidSessionUsesItsNewKey", async () => {
    const tokens = { [key("a/x")]: TA }, ax = await withCommit(tokens, "a/x.git", "ax"), g = await ops(ax, tokens);
    await ok(g, PUSH);
    sh(ax, "remote", "set-url", "origin", srv.url("b/x.git"));
    expect((await g.run(PUSH)).exitCode).not.toBe(0); // the same object, the new remote
    onlySent("/b/x.git/", null);
  });

  test("otherRemotesAndSubmodulesGetNoOtherRepositorysToken", async () => {
    const tokens = { [key("a/x")]: TA }, ax = await withCommit(tokens, "a/x.git", "ax");
    sh(ax, "remote", "add", "upstream", srv.url("b/x.git"));
    await ok(await ops(ax, tokens), { op: "fetch", remote: "upstream" });
    onlySent("/b/x.git/", null);
    // A submodule in a/x that points at b/x: a clone of a/x never fetches it, so b/x sees nothing.
    const head = sh(ax, "rev-parse", "HEAD");
    file(ax + "/.gitmodules", `[submodule "sub"]\n\tpath = sub\n\turl = ${srv.url("b/x.git")}\n`);
    sh(ax, "add", ".gitmodules");
    sh(ax, "update-index", "--add", "--cacheinfo", `160000,${head},sub`);
    sh(ax, "commit", "-q", "-m", "submodule");
    expect(await push(ax, tokens)).toBe(0);
    srv.requests.length = 0;
    await clone("again", { tokens }, "a/x.git");
    expect(srv.requestsTo("/b/")).toEqual([]);
  });

  test("aRedirectNeverCarriesTheToken", async () => {
    const tokens = { [key("moved/x")]: TA, [key("a/x")]: TA }, ax = await withCommit(tokens, "a/x.git", "ax");
    srv.redirects.set("/moved/", "/b/");
    sh(ax, "remote", "set-url", "origin", srv.url("moved/x.git"));
    srv.requests.length = 0;
    expect(await push(ax, tokens)).not.toBe(0);
    expect(srv.requestsTo("/b/")).toEqual([]);
    expect(srv.requestsTo("/moved/")).not.toEqual([]);
  });

  // AC-05: which key to add, where the secret goes, the permissions and the restart.
  test("aMissingTokenSaysHowToMapOne", async () => {
    const tokens = { [key("b")]: TH }, ax = await withCommit(tokens, "a/x.git", "ax"), g = await ops(ax, tokens), r = await g.run(PUSH);
    expect(r.exitCode).not.toBe(0);
    expect(r.output).toContain("could not read Username");
    const h = (await g.credentialHint(PUSH, r)) as CredentialHint;
    expect(h).toMatchObject({ op: "push", refused: false, key: null, secret: null, target: key("a/x") });
    for (const part of [`"git": {"credentials": {"${key("a/x")}": "GIT_TOKEN"}}`, "~/.jharness/settings.json", `"${key("a")}"`, `"${key("")}"`,
      "~/.jharness/secrets (mode 0600)", "environment", "restart JHarness", "only at start",
      "Contents: read and write", "Pull requests: read and write", "not the agent"]) expect(h.message).toContain(part);
    expect(h.notice).toContain(key("a/x"));
    expect(h.notice).toContain("restart");
    expect(h.message + h.notice + r.output).not.toContain(TH);
    expect(await g.credentialHint({ op: "status" }, r)).toBeNull(); // only network ops
    const other: ProcessResult = { ...r, exitCode: 1, full: "error: failed to push some refs (non-fast-forward)" };
    expect(await g.credentialHint(PUSH, other)).toBeNull();
  });

  test("aRefusedTokenNamesItsSecretNeverItsValue", async () => {
    const wrong = "tok_wrong_9876543210", tokens = { [key("a")]: wrong }, ax = await withCommit(tokens, "a/x.git", "ax"), g = await ops(ax, tokens),
      r = await g.run(PUSH);
    expect(r.exitCode).not.toBe(0);
    const h = (await g.credentialHint(PUSH, r)) as CredentialHint, name = `TOKEN_FOR_GIT_TEST_${srv.port}_A`;
    expect(h).toMatchObject({ refused: true, key: key("a"), secret: name });
    for (const part of [name, `key "${key("a")}"`, "restarts JHarness", "Contents: read and write"]) expect(h.message).toContain(part);
    for (const t of [wrong, basic(wrong)]) expect(h.message + h.notice + r.output + said()).not.toContain(t);
    expect(JSON.parse(toJson(r, h.message))).toEqual({ exitCode: r.exitCode, output: r.output, truncated: false, timedOut: false, durationMs: r.durationMs,
      hint: h.message });
    expect(toJson(r)).not.toContain("hint");
  });
});

// Spec 193 (D-225, T-08): a cloned repository whose own config, directly or through an include of a file in the workspace, names programs for git to
// run. Every git operation, local and over the network, runs none of them: each program would leave a marker.
describe("GitHostileConfigTest", () => {
  /** Setup's own git, with the repository's fsmonitor, hooks and pager off, so it runs nothing either. */
  const git = (repo: string, ...args: string[]): string =>
    sh(repo, ...["core.fsmonitor=false", "core.hooksPath=/dev/null", "core.pager=cat", "merge.verifySignatures=false", "gpg.program=", "gpg.ssh.program=",
      "gpg.x509.program="].flatMap(c => ["-c", c]), ...args);
  /** A program the repository ships, which leaves .git/ran-NAME when anything runs it. */
  function program(repo: string, name: string): string {
    const f = file(`${repo}/tools/${name}`, `#!/bin/sh\ntouch '${repo}/.git/ran-${name}'\nexit 0\n`);
    chmodSync(f, 0o700);
    return f;
  }
  const ran = (repo: string): string[] => readdirSync(repo + "/.git").filter(n => n.startsWith("ran-")).sort();
  /** Keys a local operation could run. */
  const localKeys = (a: string): [string, string][] => [
    ["diff.external", program(a, "diff-external")], ["diff.ev.textconv", program(a, "textconv")], ["diff.ev.command", program(a, "diff-command")],
      ["merge.ev.driver", program(a, "merge-driver") + " %O %A %B"],
    ["merge.verifySignatures", "true"], ["gpg.program", program(a, "gpg")], ["gpg.ssh.program", program(a, "gpg-ssh")],
      ["gpg.x509.program", program(a, "gpg-x509")],
    // Options a merge reads like its own arguments, formats that verify signatures, a sort by them.
    ["branch.main.mergeOptions", "--verify-signatures"], ["branch.up.mergeOptions", "--verify-signatures"], ["format.pretty", "sig"],
      ["pretty.sig", "format:%h %G? %s"], ["branch.sort", "signature"],
    ["push.gpgSign", "if-asked"], ["core.editor", program(a, "editor")], ["sequence.editor", program(a, "sequence-editor")],
      ["core.fsmonitor", program(a, "fsmonitor")], ["core.pager", program(a, "pager")],
  ];

  /** A commit on the server that carries a signature, so a merge that verifies signatures would run gpg.program. */
  async function signedUpstream(): Promise<void> {
    const b = await clone("b"), who = "T <t@t> 1 +0000";
    commitFile(b, "a.txt", "upstream\n");
    const object = `tree ${sh(b, "rev-parse", "HEAD^{tree}")}\nparent ${sh(b, "rev-parse", "HEAD")}\nauthor ${who}\ncommitter ${who}\ngpgsig -----BEGIN PGP SIGNATURE-----\n x\n -----END PGP SIGNATURE-----\n\nsigned\n`;
    sh(b, "update-ref", "HEAD", sh(b, "hash-object", "-t", "commit", "-w", file(b + "/.git/object", object)));
    await ok(await srv.ops(b), PUSH);
  }
  async function hostile(name = "repo"): Promise<string> {
    const a = await clone(name);
    file(a + "/.gitattributes", "* diff=ev merge=ev\n");
    return a;
  }

  async function everyOperation(a: string): Promise<void> {
    const g = await srv.ops(a), all = async (...reqs: Fields[]): Promise<void> => { for (const r of reqs) await ok(g, r); };
    file(a + "/a.txt", "changed\n");
    file(a + "/new.txt", "new\n");
    await all({ op: "status" }, { op: "diff" }, { op: "diff", stat: true }, { op: "add", paths: ["a.txt", "new.txt"] }, { op: "diff", staged: true },
      { op: "commit", message: "local" }, { op: "diff", rev: "HEAD~1" },
      { op: "log", max: 5 }, { op: "show", rev: "HEAD" }, { op: "show", rev: "HEAD", stat: true }, { op: "show", rev: "origin/main" },
        { op: "log", max: 5, oneline: true }, { op: "branch" });
    file(a + "/a.txt", "again\n");
    await all({ op: "restore", paths: ["a.txt"] }, { op: "switch", branch: "side", create: true }, { op: "switch", branch: "main" },
      { op: "push", ref: "side" }, { op: "fetch" });
    // The signed upstream commit reaches main through pull, and the current branch through switch's update: both are fast-forward merges.
    git(a, "reset", "-q", "--hard", "origin/main~2");
    await all(PULL);
    expect(git(a, "log", "-1", "--format=%s")).toBe("signed");
    git(a, "switch", "-q", "-C", "up", "origin/main~2");
    git(a, "branch", "-q", "--set-upstream-to=origin/main");
    await all({ op: "switch", branch: "up", update: true });
    expect(git(a, "log", "-1", "--format=%s")).toBe("signed");
    await all({ op: "switch", branch: "main" });
    expect(ran(a)).toEqual([]);
    // The markers work: git without JHarness's flags runs the repository's diff program.
    git(a, "diff", "HEAD~2");
    expect(ran(a)).toEqual(["ran-diff-command"]);
  }

  test("noOperationRunsAProgramTheRepositoryConfigNames", async () => {
    await signedUpstream();
    const a = await hostile();
    for (const [k, v] of localKeys(a)) git(a, "config", k, v);
    await everyOperation(a);
  });

  // The included files are in the workspace, where the agent can write.
  test("noOperationRunsAProgramAnIncludedWorkspaceFileNames", async () => {
    await signedUpstream();
    const a = await hostile(), included = a + "/included.cfg", conditional = a + "/conditional.cfg";
    localKeys(a).forEach(([k, v], i) => git(a, "config", "-f", i % 2 === 0 ? included : conditional, k, v));
    git(a, "config", "include.path", included);
    git(a, "config", `includeIf.gitdir:${a}/.git.path`, conditional);
    // git shows an included key with the scope of the file that includes it.
    for (const key of ["diff.external", "gpg.program"]) expect(sh(a, "config", "--show-scope", "--get-regexp",
      `^${key.replace(".", "\\.")}$`)).toStartWith("local\t");
    await everyOperation(a);
  });

  // A format the repository sets directly, not through an alias.
  test("logAndShowVerifyNoSignatureWhateverFormatTheRepositorySets", async () => {
    await signedUpstream();
    const a = await hostile();
    git(a, "config", "gpg.program", program(a, "gpg"));
    for (const format of ["format:%h %G?", "tformat:%GS", "%GK"]) {
      git(a, "config", "format.pretty", format);
      const g = await srv.ops(a);
      for (const req of [{ op: "log", max: 3 }, { op: "log", max: 3, oneline: true }, { op: "show", rev: "HEAD" }]) await ok(g, req);
      expect(ran(a), format).toEqual([]);
    }
    sh(a, "-c", "core.pager=cat", "log", "-1");
    expect(ran(a)).toEqual(["ran-gpg"]); // the marker works
  });

  // branch.sort by signature is dropped, not just followed by JHarness's own sort (with no program to run, git would print "cannot run" lines).
  test("theBranchListIgnoresTheRepositorysSortOrder", async () => {
    await signedUpstream();
    const a = await hostile();
    git(a, "branch", "signed", "origin/main");
    git(a, "config", "gpg.program", program(a, "gpg"));
    git(a, "config", "branch.sort", "signature");
    expect((await ok(await srv.ops(a), { op: "branch" })).full).toBe("* main\n  signed\n");
    expect(ran(a)).toEqual([]);
  });

  test("theBranchListReadsAsGitsOwnOnABranchAndDetachedAndRunsNothing", async () => {
    await signedUpstream();
    const plain = await hostile("plain"), listed = async (at: string): Promise<string> => (await ok(await srv.ops(at), { op: "branch" })).full,
      own = (): string => git(plain, "branch", "--list", "--no-color") + "\n";
    git(plain, "branch", "signed", "origin/main");
    git(plain, "worktree", "add", "-q", ws + "/plain-wt", "-b", "elsewhere");
    expect(await listed(plain)).toBe(own());
    expect(own()).toContain("+ elsewhere\n");
    git(plain, "switch", "-q", "--detach", git(plain, "rev-parse", "HEAD~1"));
    expect(await listed(plain)).toBe(own());
    expect(own()).toStartWith(`* (HEAD detached at ${git(plain, "rev-parse", "--short", "HEAD")})\n`);
    const a = await hostile();
    git(a, "branch", "signed", "origin/main");
    for (const [k, v] of localKeys(a)) git(a, "config", k, v);
    for (const lines of [2, 3]) {
      if (lines === 3) git(a, "switch", "-q", "--detach", git(a, "rev-parse", "HEAD~1"));
      const out = await listed(a);
      expect(out).not.toMatch(/cannot run|error/);
      expect(out.trimEnd().split("\n")).toHaveLength(lines);
    }
    expect(ran(a)).toEqual([]);
  });

  test("keysOnlyANetworkOperationRunsAreRefusedDirectlyAndThroughAnInclude", async () => {
    const a = await hostile(), other = await clone("other"), included = a + "/included.cfg";
    // Fetch negotiation runs core.alternateRefsCommand for each alternate object store; the repository can add one.
    file(a + "/.git/objects/info/alternates", other + "/.git/objects\n");
    for (const through of [false, true]) for (const [k, v] of [["core.alternateRefsCommand", program(a, "alternate-refs")], ["remote.origin.vcs", "evil"],
      ["core.gitProxy", program(a, "git-proxy")]] as const) {
      if (through) {
        rmSync(included, { force: true });
        git(a, "config", "-f", included, k, v);
        git(a, "config", "include.path", included);
      } else git(a, "config", k, v);
      for (const op of ["fetch", "pull", "push"]) expect(await refusal(await srv.ops(a), { op, ref: "main" }),
        `${k} ${op}`).toContain("the repository's own config sets");
      git(a, "config", "--unset-all", through ? "include.path" : k);
    }
    await ok(await srv.ops(a), { op: "fetch" });
    expect(ran(a)).toEqual([]);
  });
});
