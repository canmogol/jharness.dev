import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, readFileSync } from "node:fs";
import type { Event } from "../../src/events/bus.ts";
import type { Fields } from "../../src/events/json.ts";
import { unmapped, suggestedSecret } from "../../src/process/forge.ts";
import { kind, network, pullRead, withoutUserInfo, type GitOperations } from "../../src/process/gitoperations.ts";
import { HARDENING, operations, TITLE_MAX } from "../../src/process/gitrequest.ts";
import { filterOverrides, settings } from "../../src/process/gitconfig.ts";
import { GitSaid, OperationException } from "../../src/process/operationexception.ts";
import { ProxyRoute } from "../../src/process/policy.ts";
import type { ProcessResult } from "../../src/process/runner.ts";
import { PathError } from "../../src/security/workspace.ts";
import { parseKey, targetOf, text } from "../../src/config/gitcredentials.ts";
import { BITBUCKET_CLOUD as BITBUCKET } from "../../src/net/bitbucketcloud.ts";
import { BITBUCKET_DATA_CENTER as DATA_CENTER } from "../../src/net/bitbucketdatacenter.ts";
import type { HostKind } from "../../src/config/gitsettings.ts";
import { forges } from "../../src/net/forges.ts";
import { GITEA } from "../../src/net/gitea.ts";
import { GITHUB } from "../../src/net/github.ts";
import { GITLAB } from "../../src/net/gitlab.ts";
import { argvs, boxOf, commitFile, gitIn, ok, refusal, repository, sh, tryGit, type Setup } from "../support/git.ts";
import { cleanUp, file, temp } from "../support/help.ts";
import { failure } from "../support/sandbox.ts";

afterEach(cleanUp);
setDefaultTimeout(60_000);

let ws: string, events: Event[], git: GitOperations;
beforeEach(async () => {
  ws = repository(temp() + "/repo");
  events = [];
  git = await gitIn(ws, { events });
});
const read = (p: string): string => readFileSync(`${ws}/${p}`, "utf8");
const result = (exitCode: number, full: string): ProcessResult =>
  ({ exitCode, output: full, full, truncated: false, fullTruncated: false, timedOut: false, durationMs: 1, unlisted: [] });
const NONE_HIDDEN = (): boolean => false;
/** The git command after the settings and options before it. */
const commandOf = (args: readonly string[]): string => {
  let i = 0;
  while (args[i]!.startsWith("-")) i += args[i] === "-c" ? 2 : 1;
  return args[i]!;
};
const executable = (path: string, body: string): string => { chmodSync(file(path, `#!/bin/sh\n${body}\n`), 0o700); return path; };

describe("GitOperationsTest", () => {
  test("localWorkflow", async () => {
    file(ws + "/A.java", "class A {}\n");
    expect((await git.run({ op: "status" })).output).toContain("?? A.java");
    await ok(git, { op: "add", paths: ["A.java"] });
    await ok(git, { op: "commit", message: "--amend first" });
    expect((await git.run({ op: "log", oneline: true, max: 5 })).output).toContain("--amend first");
    file(ws + "/A.java", "class A { int x; }\n");
    expect((await git.run({ op: "diff", paths: ["A.java"] })).output).toContain("+class A { int x; }");
    expect((await git.run({ op: "show", rev: "HEAD", stat: true })).output).toContain("A.java");
    await ok(git, { op: "restore", paths: ["A.java"] });
    expect(read("A.java")).toBe("class A {}\n");
    expect((await git.run({ op: "branch" })).output).toContain("main");
  });

  test("everyCallCarriesTheHardeningPrefix", async () => {
    await git.run({ op: "status" });
    const a = argvs(events)[0]!;
    expect(a.slice(0, HARDENING.length)).toEqual([...HARDENING]);
    expect(a).toContain("protocol.allow=never");
    // Spec 216: stats never shorten names to .../tail.
    expect(git.args({ op: "diff", stat: true })).toContain("--stat=4096,4096");
    expect(git.args({ op: "show", rev: "HEAD", stat: true })).toContain("--stat=4096,4096");
  });

  // Spec 262, AC-01: what isn't the call's own work says what it was for, at its start and its end.
  test("lookupsSayWhichCallTheyAreFor", async () => {
    commitFile(ws, "A.txt");
    sh(ws, "branch", "behind");
    commitFile(ws, "B.txt");
    sh(ws, "config", "remote.origin.url", "https://example.invalid/x.git");
    sh(ws, "config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*");
    sh(ws, "update-ref", "refs/remotes/origin/behind", "main");
    sh(ws, "config", "branch.behind.remote", "origin");
    sh(ws, "config", "branch.behind.merge", "refs/heads/behind");
    file(ws + "/A.txt", "changed\n");
    const all: readonly (readonly [req: Fields, work: readonly string[]])[] = [
      [{ op: "status" }, ["status"]], [{ op: "diff" }, ["diff"]], [{ op: "log" }, ["log"]], [{ op: "show", rev: "HEAD" }, ["show"]], [{ op: "show", rev: "HEAD:A.txt" }, ["show"]],
      [{ op: "show", rev: "HEAD:" }, ["ls-tree"]], [{ op: "branch" }, ["for-each-ref"]], [{ op: "add", paths: ["A.txt"] }, ["update-index"]],
      [{ op: "restore", staged: true, paths: ["A.txt"] }, ["reset"]], [{ op: "restore", paths: ["A.txt"] }, ["restore"]],
      [{ op: "switch", branch: "behind", update: true }, ["update-ref", "switch"]], [{ op: "switch", branch: "x", create: true }, ["switch"]],
    ];
    for (const [req, work] of all) {
      events.length = 0;
      const asked = await git.question(req, NONE_HIDDEN);
      expect(events.filter(e => e.type === "process.started" && e.body["lookup"] === undefined), "nothing is done before the answer").toEqual([]);
      await git.run(req, NONE_HIDDEN, null, asked);
      const what = JSON.stringify(req), at = (type: string): Fields[] => events.filter(e => e.type === type).map(e => e.body), started = at("process.started");
      expect(started.filter(b => b["lookup"] === undefined).map(b => commandOf(b["args"] as string[])), what).toEqual([...work]);
      for (const b of started) expect(b["lookup"] ?? "git " + req["op"], what).toBe("git " + req["op"]);
      expect(at("process.completed").map(b => b["lookup"]), what).toEqual(started.map(b => b["lookup"]));
    }
  });

  // Spec 262, AC-04: what each call starts, its question included. Each process is about 15 ms.
  test("howManyProcessesACallStarts", async () => {
    commitFile(ws, "A.txt");
    commitFile(ws, "B.txt");
    sh(ws, "branch", "other");
    const all: readonly (readonly [req: Fields, processes: number])[] = [
      [{ op: "status" }, 3], [{ op: "diff" }, 5], [{ op: "log" }, 2], [{ op: "show", rev: "HEAD" }, 6], [{ op: "branch" }, 2], [{ op: "add", paths: ["A.txt"] }, 16],
      [{ op: "restore", staged: true, paths: ["A.txt"] }, 10], [{ op: "restore", paths: ["A.txt"] }, 9], [{ op: "add", paths: ["."] }, 16], [{ op: "commit", message: "m" }, 10],
      [{ op: "switch", branch: "x", create: true }, 5], [{ op: "switch", branch: "other" }, 12],
    ];
    for (const [i, [req, processes]] of all.entries()) {
      if (req["op"] === "add") file(ws + "/A.txt", `changed ${i}\n`);
      events.length = 0;
      const r = await git.run(req, NONE_HIDDEN, null, await git.question(req, NONE_HIDDEN));
      expect([JSON.stringify(req), r.exitCode, argvs(events).length]).toEqual([JSON.stringify(req), 0, processes]);
    }
  });
  test("hooksAndFsmonitorDoNotRun", async () => {
    // Inside .git: the sandbox lets git write there, so a hook that ran would leave the marker.
    const marker = ws + "/.git/ran";
    executable(ws + "/.git/hooks/pre-commit", "touch " + marker);
    sh(ws, "config", "core.fsmonitor", executable(ws + "/.git/monitor.sh", "touch " + marker));
    file(ws + "/B.txt", "b");
    await git.run({ op: "status" });
    await git.run({ op: "add", paths: ["B.txt"] });
    await ok(git, { op: "commit", message: "b" });
    expect(existsSync(marker)).toBeFalse();
  });

  test("rejectsUnknownOpsFieldsAndUnsafeArguments", () => {
    for (const bad of [{ op: "push", ref: "+main" }, { op: "merge" }, { op: "clone" }, {}, { op: "status", args: ["-c"] },
      { op: "diff", rev: "--output=/tmp/x" }, { op: "show" },
      { op: "log", rev: "-p" }, { op: "add" }, { op: "add", paths: [] }, { op: "commit" }, { op: "commit", message: "  " }, { op: "diff", staged: "yes" },
        { op: "log", max: 0 }])
      expect(() => git.args(bad), JSON.stringify(bad)).toThrow(OperationException);
    for (const path of ["../x", "/etc/passwd"]) expect(() => git.args({ op: "add", paths: [path] })).toThrow(PathError);
  });

  test("pathsComeAfterDoubleDashAndFlagLikePathsAreLiteral", async () => {
    file(ws + "/-p");
    expect(git.args({ op: "add", paths: ["-p"] })).toEqual(["add", "--", "-p"]);
    await ok(git, { op: "add", paths: ["-p"] });
  });

  test("kinds", () => {
    expect([kind({ op: "diff" }), kind({ op: "commit", message: "m" }), kind({ op: "restore", paths: ["a"] })]).toEqual(["git-read", "git-write", "git-write"]);
  });

  // Spec 114, AC-01.
  test("switchMakesAndMovesBetweenBranches", async () => {
    file(ws + "/A.java");
    await ok(git, { op: "add", paths: ["A.java"] });
    await ok(git, { op: "commit", message: "first" });
    expect(git.args({ op: "switch", branch: "docs-move", create: true })).toEqual(["switch", "--no-overwrite-ignore", "-c", "docs-move"]);
    expect(git.args({ op: "switch", branch: "main" })).toEqual(["switch", "--no-overwrite-ignore", "main"]);
    await ok(git, { op: "switch", branch: "docs-move", create: true });
    expect((await git.run({ op: "branch" })).output).toContain("* docs-move");
    await ok(git, { op: "switch", branch: "main" });
    expect((await git.run({ op: "switch", branch: "nowhere" })).exitCode).not.toBe(0); // a missing branch without create
    expect(await git.summary({ op: "switch", branch: "x", create: true })).toBe("git switch -c x");
    expect(kind({ op: "switch", branch: "x" })).toBe("git-write");
    for (const bad of ["-x", "--orphan", "a..b", "x.lock", "a:b", "+x", "x/", "a@{1}", "a b", "", "x."]) expect(() => git.args({ op: "switch", branch: bad }),
      bad).toThrow(OperationException);
    for (const bad of [{}, { branch: "x", create: "yes" }, { branch: "x", start: "HEAD" }]) expect(() =>
      git.args({ op: "switch", ...bad })).toThrow(OperationException);
  });

  // Spec 114, AC-02 to AC-04: a pull request's repository comes from the push URL, its head from the current branch.
  test("pullRequestsAreCheckedBeforeAnythingIsSent", async () => {
    commitFile(ws, "A.java");
    sh(ws, "switch", "-q", "-c", "docs-move");
    const pr = { op: "pr", title: "Move the docs", body: "Why", base: "main" }, sandbox = await boxOf(ws);
    const gh = await gitIn(ws, { tokens: { "github.com": "tok-123" }, sandbox }), no = async (g: GitOperations, req = {}): Promise<string> => {
      const e = await failure(() => g.pullRequest({ ...pr, ...req }));
      expect(e, JSON.stringify(req)).toBeInstanceOf(OperationException);
      return e.message;
    };
    expect(await no(gh)).toStartWith("no remote named \"origin\" (");
    // Spec 172: a host nobody named is refused, saying which remotes work.
    sh(ws, "remote", "add", "origin", "https://git.example.org/o/r.git");
    expect(await no(gh)).toContain("https://github.com/OWNER/REPO");
    sh(ws, "remote", "set-url", "origin", "https://github.com/canmogol/menu.stream.git");
    const p = await gh.pullRequest(pr);
    expect(p).toEqual({ title: "Move the docs", body: "Why", base: "main", head: "docs-move", draft: false, forge: GITHUB,
      repo: { host: "github.com", path: ["canmogol", "menu.stream"] } });
    expect(await gh.summary(pr)).toBe("GitHub pull request on canmogol/menu.stream: docs-move → main: Move the docs");
    expect(gh.token(p.repo)).toBe("tok-123");
    // Spec 134: no token for the repository: the message names its keys, the secret, the permissions and the restart.
    const missing = await no(git);
    expect(missing).toContain("\"github.com/canmogol/menu.stream\": \"GITHUB_TOKEN\"");
    expect(unmapped(missing)).toMatchObject({ product: "GitHub", target: "github.com/canmogol/menu.stream" });
    expect((await gh.pullRequest({ op: "pr", title: "T", base: "main", head: "other", draft: true })).head).toBe("other");
    for (const bad of [{ title: undefined }, { title: " " }, { base: undefined }, { base: "-main" }, { base: "docs-move" },
      { title: "x".repeat(TITLE_MAX + 1) }, { repo: "other/repo" }]) await no(gh, bad);
    expect(await refusal(gh, pr)).toContain("not git"); // pr never runs git
    expect(await no(await gitIn(ws, { offline: true, sandbox }))).toContain("offline");
    sh(ws, "remote", "set-url", "origin", "https://github.com/a/b/c.git");
    await no(gh);
  });

  // Spec 134, AC-04: a pull request uses its repository's key, then its owner's, then github.com's; never another repository's.
  test("pullRequestsUseTheirRepositorysToken", async () => {
    commitFile(ws, "A.java");
    sh(ws, "switch", "-q", "-c", "work");
    const g = await gitIn(ws, { tokens: { "github.com/a/x": "tok-ax", "github.com/b": "tok-b" }, secretNames: { "github.com/a/x": "AX_TOKEN" } }),
      pr = { op: "pr", title: "T", base: "main" };
    const token = async (more = {}): Promise<string | null> => g.token((await g.pullRequest({ ...pr, ...more })).repo);
    sh(ws, "remote", "add", "origin", "https://github.com/a/x.git");
    expect(await token()).toBe("tok-ax");
    expect(g.tokenSource((await g.pullRequest(pr)).repo)).toBe("the token in AX_TOKEN (git.credentials key \"github.com/a/x\")");
    expect(await token({ head: "other" })).toBe("tok-ax");
    sh(ws, "remote", "set-url", "origin", "https://github.com/B/z");
    expect(await token()).toBe("tok-b"); // the owner's key, ignoring case
    for (const other of ["https://github.com/a/y.git", "https://github.com/c/x.git", "https://github.com/a/X.git"]) {
      sh(ws, "remote", "set-url", "origin", other);
      const e = (await failure(() => g.pullRequest(pr))).message;
      expect(e).toContain("needs a GitHub token, and none is mapped");
      expect(e).toContain("Pull requests: read and write");
      expect(e).not.toContain("tok-");
    }
    sh(ws, "remote", "set-url", "origin", "https://u:tok-in-url@github.com/a/x.git");
    const e = (await failure(() => g.pullRequest(pr))).message;
    expect(e).toContain("user name or password");
    expect(e).not.toContain("tok-in-url");
    expect(withoutUserInfo("https://u:tok-in-url@github.com/a/x.git")).toBe("https://github.com/a/x.git");
    expect(["github.com", "gitlab.com", "localhost:80"].map(suggestedSecret)).toEqual(["GITHUB_TOKEN", "GITLAB_TOKEN", "LOCALHOST_TOKEN"]);
  });

  // Spec 114: a branch whose .jharness differs would change project configuration.
  test("switchRefusesToChangeProjectConfiguration", async () => {
    file(ws + "/.jharness/network.rules", "default ask\n");
    file(ws + "/A.java", "class A {}\n");
    sh(ws, "add", ".");
    sh(ws, "commit", "-q", "-m", "first");
    sh(ws, "switch", "-q", "-c", "same");
    file(ws + "/A.java", "class A { int x; }\n");
    sh(ws, "commit", "-q", "-am", "code only");
    sh(ws, "switch", "-q", "main");
    sh(ws, "switch", "-q", "-c", "rules");
    file(ws + "/.jharness/network.rules", "default allow\n");
    sh(ws, "commit", "-q", "-am", "open the network");
    sh(ws, "switch", "-q", "main");
    await ok(git, { op: "switch", branch: "same" });
    await ok(git, { op: "switch", branch: "main" });
    const e = await refusal(git, { op: "switch", branch: "rules" });
    expect(e).toContain(".jharness/network.rules");
    expect(e).toContain("ask the user");
    expect(read(".jharness/network.rules")).toBe("default ask\n");
    await ok(git, { op: "switch", branch: "new-one", create: true }); // changes no files
    file(ws + "/.jharness/network.rules", "default deny\n");
    file(ws + "/A.java", "changed\n");
    expect(await refusal(git, { op: "restore", paths: ["."] })).toContain("name the files to restore");
    expect(read(".jharness/network.rules")).toBe("default deny\n");
    await ok(git, { op: "restore", paths: ["A.java"] });
    expect(read("A.java")).toBe("class A {}\n");
  });
});

// Git hardening against a hostile repository's config (spec 015, AC-01 to AC-03).
describe("CommandExecutionTest", () => {
  test("repoFilterDriversDoNotRun", async () => {
    const m = ws + "/.git/filter", evil = executable(ws + "/.git/evil-filter", `touch ${m}; cat`);
    file(ws + "/.gitattributes", "*.txt filter=evil\n*.md filter=dotted.name\n");
    for (const k of ["evil.clean", "evil.smudge", "dotted.name.process"]) sh(ws, "config", "filter." + k, evil);
    file(ws + "/a.txt", "a\n");
    file(ws + "/b.md", "b\n");
    await ok(git, { op: "add", paths: ["a.txt", "b.md", ".gitattributes"] });
    await ok(git, { op: "commit", message: "c" });
    file(ws + "/a.txt", "changed\n");
    await git.run({ op: "status" });
    await git.run({ op: "diff" });
    await ok(git, { op: "restore", paths: ["a.txt"] });
    expect(read("a.txt")).toBe("a\n");
    expect(existsSync(m)).toBeFalse();
    file(ws + "/a.txt", "again\n");
    tryGit(ws, ["add", "a.txt"]);
    expect(existsSync(m)).toBeTrue(); // the marker works
  });

  test("repoFiltersAreFoundByScope", async () => {
    const read = (stdout: string, exitCode = 0, stderr = "", stdoutCut = false) =>
      settings({ exitCode, stdout: Buffer.from(stdout, "latin1"), stdoutCut, stderr, timedOut: false, durationMs: 1 });
    const all = read("local\0filter.evil.clean\nx\ny\0worktree\0filter.a.b.smudge\nz\0global\0filter.lfs.clean\nl\0command\0filter.x.clean\n\0local\0filter.x\0");
    expect(all.filter(k => k.own).map(k => [k.key, k.sub, k.value])).toEqual([["filter.evil.clean", "evil", "x\ny"], ["filter.a.b.smudge", "a.b", "z"],
      ["filter.x", null, ""]]);
    expect(read("")).toEqual([]);
    // git's words may name a hidden file, so they wait for GitOperations to go through them (spec 233).
    const failed = await failure(() => read("", 128, "broken\n"));
    expect(failed.message).toBe("git config failed (exit 128): git ended with exit code 128");
    expect((await (failed as GitSaid).shown(async (words: string) => words)).message).toBe("git config failed (exit 128): broken");
    const off = (d: string): string[] => ["clean=", "smudge=", "process=", "required=false"].flatMap(k => ["-c", `filter.${d}.${k}`]);
    expect(filterOverrides(all)).toEqual([...off("a.b"), ...off("evil")]);
    // One that was cut could go on with anything.
    for (const cut of ["local\0a.b", "local\0a.b\nc\0local", "local\0a.b\nc\0local\0"]) expect(() => read(cut), cut).toThrow("over 1 MB");
    expect(() => read("local\0a.b\nc\0", 0, "", true)).toThrow("over 1 MB");
  });

  test("signingAndSignatureChecksDoNotRunTheRepoGpgProgram", async () => {
    const m = ws + "/.git/gpg", fake = executable(ws + "/.git/fake-gpg", `touch ${m}; exit 1`);
    for (const [k, v] of [["commit.gpgSign", "true"], ["log.showSignature", "true"], ["gpg.program", fake]] as const) sh(ws, "config", k, v);
    file(ws + "/a.txt", "a\n");
    await git.run({ op: "add", paths: ["a.txt"] });
    await ok(git, { op: "commit", message: "unsigned" });
    // A commit object carrying a signature, so log and show would try to verify it.
    const who = "T <t@t> 1 +0000", object = `tree ${sh(ws, "rev-parse", "HEAD^{tree}")}\nauthor ${who}\ncommitter ${who}\ngpgsig -----BEGIN PGP SIGNATURE-----\n x\n -----END PGP SIGNATURE-----\n\nsigned\n`;
    sh(ws, "update-ref", "HEAD", sh(ws, "hash-object", "-t", "commit", "-w", file(ws + "/.git/object", object)));
    await ok(git, { op: "log", max: 1 });
    await ok(git, { op: "show", rev: "HEAD" });
    expect(existsSync(m)).toBeFalse();
  });

  test("coreWorktreeCannotPointOutsideTheWorkspace", async () => {
    const outside = temp();
    file(outside + "/secret.txt", "s");
    sh(ws, "config", "core.worktree", outside);
    file(ws + "/inside.txt", "i");
    const r = await git.run({ op: "status" });
    expect(r.output).not.toContain("secret.txt");
    expect(r.output).toContain("inside.txt");
  });

  test("hardeningPrefixHasTheNewFlags", () => {
    for (const flag of ["commit.gpgSign=false", "tag.gpgSign=false", "log.showSignature=false", "core.hooksPath=/dev/null", "core.fsmonitor=false",
      "protocol.ext.allow=never", "--literal-pathspecs"])
      expect(HARDENING).toContain(flag);
  });

  // Spec 177: git runs no repository program, and a hidden tracked file would show as changed and be committed empty.
  test("gitSeesDenyListedFilesThatOtherChildrenDont", async () => {
    commitFile(ws, ".env.example", "KEY=\n");
    expect((await git.run({ op: "status" })).output).toBe("## main\n");
    file(ws + "/.env.example", "KEY=1\n");
    await ok(git, { op: "add", paths: [".env.example"] });
    await ok(git, { op: "commit", message: "c" });
    expect(sh(ws, "show", "HEAD:.env.example")).toBe("KEY=1");
  });
});

const HOSTS: Record<string, HostKind> = { "git.acme.corp": "gitlab", "ghe.acme.corp": "github", "code.acme.corp": "gitea",
  "bitbucket.acme.corp": "bitbucket-datacenter",
  "bb.acme.corp": "bitbucket-datacenter" };
const PR = { op: "pr", title: "Move the docs", base: "main" }, DRAFT = { ...PR, draft: true };
/** A branch `work` with a remote. */
function onWork(url: string): void {
  commitFile(ws, "A.java");
  sh(ws, "switch", "-q", "-c", "work");
  sh(ws, "remote", "add", "origin", url);
}
const remote = (url: string): string => sh(ws, "remote", "set-url", "origin", url);
const withTokens = (tokens: Record<string, string>, hosts: Record<string, HostKind> = HOSTS, more: Setup = {}): Promise<GitOperations> =>
  gitIn(ws, { tokens, forges: forges(new Map(Object.entries(hosts))), ...more });
const refusedPull = async (g: GitOperations, req = PR): Promise<string> => {
  const e = await failure(() => g.pullRequest(req));
  expect(e).toBeInstanceOf(OperationException);
  return e.message;
};

// Spec 200: prList and prView.
describe("GitPullReadsTest", () => {
  beforeEach(() => { sh(ws, "remote", "add", "origin", "https://github.com/a/b.git"); });

  test("readsAreGitReadsAndNotRunByGit", async () => {
    for (const req of [{ op: "prList" }, { op: "prView", number: 3 }]) {
      expect([kind(req), pullRead(req), network(req)]).toEqual(["git-read", true, false]);
      expect(await refusal(git, req)).toContain("through the host's API");
    }
    expect(operations()).toEqual(expect.arrayContaining(["prList", "prView"]));
  });

  test("theRepositoryAndTokenAreThePullRequests", async () => {
    const g = await withTokens({ "github.com/a": "tok-a" }, HOSTS, { secretNames: { "github.com/a": "GH_A" } });
    let t = await g.pullTarget({ op: "prList" });
    expect(t).toEqual({ op: "prList", forge: GITHUB, repo: { host: "github.com", path: ["a", "b"] }, max: 20, number: 0 });
    expect([g.token(t.repo), g.tokenSource(t.repo)]).toEqual(["tok-a", "the token in GH_A (git.credentials key \"github.com/a\")"]);
    expect(await g.summary({ op: "prList" })).toBe("list open GitHub pull requests on a/b (up to 20)");
    remote("git@git.acme.corp:platform/api.git");
    t = await g.pullTarget({ op: "prView", number: 12 });
    expect([t.forge, t.number, t.max]).toEqual([GITLAB, 12, 0]);
    expect([g.token(t.repo), g.tokenSource(t.repo)]).toEqual([null, "no token"]); // the read goes without one
    expect(await g.summary({ op: "prView", number: 12 })).toBe("view GitLab merge request !12 on git.acme.corp/platform/api");
    remote("ssh://git@bb.acme.corp:7999/PLAT/api.git");
    expect((await g.pullTarget({ op: "prList", max: 50 })).forge).toBe(DATA_CENTER);
  });

  test("fieldsAreChecked", async () => {
    for (const bad of [{ op: "prList", max: 0 }, { op: "prList", max: 51 }, { op: "prList", max: "5" }, { op: "prList", max: 2.5 },
      { op: "prList", state: "closed" }, { op: "prView" },
      { op: "prView", number: 0 }, { op: "prView", number: "7" }, { op: "prView", number: 3, title: "x" }, { op: "prList", remote: "-x" }])
      expect(await failure(() => git.pullTarget(bad)), JSON.stringify(bad)).toBeInstanceOf(OperationException);
  });

  test("offlineRefusesReads", async () => {
    const g = await gitIn(ws, { offline: true });
    expect((await failure(() => g.pullTarget({ op: "prList" }))).message).toBe("offline mode: git prList needs the network");
    expect(await failure(() => g.summary({ op: "prView", number: 1 }))).toBeInstanceOf(OperationException);
  });

  test("aRemoteOnAnUnknownHostSaysHowToNameIt", async () => {
    remote("https://code.example.com/a/b.git");
    expect((await failure(() => git.pullTarget({ op: "prList" }))).message).toContain("\"git\": {\"hosts\"");
  });
});

// Spec 172.
describe("GitPullRequestHostsTest", () => {
  beforeEach(() => { onWork("https://github.com/a/b.git"); });

  // AC-02, AC-06: with subgroups, from https, ssh and scp-like remotes.
  test("gitLabMergeRequests", async () => {
    const g = await withTokens({ "gitlab.com/group": "tok-group", "git.acme.corp": "tok-acme" });
    for (const url of ["https://gitlab.com/group/sub/project.git", "git@gitlab.com:group/sub/project.git", "ssh://git@gitlab.com:2222/group/sub/project.git"]) {
      remote(url);
      const { forge, repo } = await g.pullRequest(PR);
      expect([forge, repo], url).toEqual([GITLAB, { host: "gitlab.com", path: ["group", "sub", "project"] }]);
      expect([g.token(repo), g.tokenSource(repo)]).toEqual(["tok-group", "the token in the secret (git.credentials key \"gitlab.com/group\")"]);
      expect(await g.summary(PR)).toBe("GitLab merge request on group/sub/project: work → main: Move the docs");
    }
    remote("git@git.acme.corp:platform/api.git");
    expect(g.token((await g.pullRequest(DRAFT)).repo)).toBe("tok-acme");
    expect(await g.summary(DRAFT)).toBe("GitLab merge request on git.acme.corp/platform/api: work → main (draft): Move the docs");
    // a self-hosted host is named
  });

  test("gitHubEnterpriseServer", async () => {
    const g = await withTokens({ "ghe.acme.corp/o": "tok-ghe", "github.com": "tok-gh" });
    remote("https://ghe.acme.corp/o/r.git");
    const p = await g.pullRequest(PR);
    expect([p.forge, g.token(p.repo)]).toEqual([GITHUB, "tok-ghe"]);
    expect(await g.summary(PR)).toBe("GitHub pull request on ghe.acme.corp/o/r: work → main: Move the docs");
    remote("git@github.com:a/b.git");
    const ssh = await g.pullRequest(PR);
    expect(ssh).toEqual({ title: "Move the docs", body: null, base: "main", head: "work", draft: false, forge: GITHUB,
      repo: { host: "github.com", path: ["a", "b"] } });
    expect(g.token(ssh.repo)).toBe("tok-gh");
    expect(await g.summary(PR)).toBe("GitHub pull request on a/b: work → main: Move the docs");
  });

  test("giteaRefusesDraftsBeforeAsking", async () => {
    const g = await withTokens({ "code.acme.corp": "tok-gitea" });
    remote("https://code.acme.corp/o/r");
    expect((await g.pullRequest(PR)).forge).toBe(GITEA);
    expect(await g.summary(PR)).toBe("Gitea pull request on code.acme.corp/o/r: work → main: Move the docs");
    expect((await failure(() => g.summary(DRAFT))).message).toContain("has no draft pull requests");
  });

  // AC-07: a token goes by its git host's key only: another host's, or the API host's, never counts.
  test("tokensAreTheGitHosts", async () => {
    const g = await withTokens({ "github.com": "tok-gh", "ghe.acme.corp": "tok-ghe", "api.github.com": "tok-api" });
    remote("https://git.acme.corp/g/p.git");
    const e = await refusedPull(g);
    expect(e).toStartWith("opening a merge request on g/p needs a GitLab token, and none is mapped for git.acme.corp/g/p. ");
    for (const part of ["\"git.acme.corp/g/p\": \"GIT_TOKEN\"", "api scope", "restart JHarness"]) expect(e).toContain(part);
    expect(e).not.toContain("tok-");
    expect(unmapped(e)).toEqual({ noun: "merge request", product: "GitLab", target: "git.acme.corp/g/p" });
    expect([unmapped("something else"), unmapped(null)]).toEqual([null, null]);
    remote("https://github.com/a/b");
    expect(g.token((await g.pullRequest(PR)).repo)).toBe("tok-gh");
    await refusedPull(await withTokens({ "api.github.com": "tok-api", "ghe.acme.corp": "tok-ghe" }));
    remote("https://ghe.acme.corp:8443/a/b");
    await refusedPull(g); // not the named host ghe.acme.corp
  });

  // AC-06, AC-08.
  test("remotesThatAreRefused", async () => {
    const g = await withTokens({ "gitlab.com": "tok" }, {});
    remote("https://git.acme.corp/g/p.git");
    const e = await refusedPull(g);
    expect(e).toStartWith("remote \"origin\" is https://git.acme.corp/g/p.git; pull requests need a https://github.com/OWNER/REPO");
    expect(e).toContain("\"hosts\": {\"git.acme.corp\": \"KIND\"}");
    for (const bad of ["http://gitlab.com/g/p.git", "/srv/git/p.git", "file:///srv/git/p.git", "ssh://u:pw-secret@gitlab.com/g/p.git"]) {
      remote(bad);
      expect(await refusedPull(g), bad).not.toContain("pw-secret");
    }
    remote("https://u:pw-secret@gitlab.com/g/p.git");
    const x = await refusedPull(g);
    expect(x).toContain("user name or password");
    expect(x).not.toContain("pw-secret");
    remote("git@gitlab.com:g/p.git");
    expect(g.token((await g.pullRequest(PR)).repo)).toBe("tok");
  });
});

// Spec 173.
describe("GitBitbucketTest", () => {
  const basic = (user: string, token: string): string => "Basic " + Buffer.from(`${user}:${token}`).toString("base64");
  const route = new ProxyRoute(3128, "/none/proxy.sock", "u", "p");
  const headers = (g: GitOperations, url: string) => g.networkConfig(route, url).filter(([k]) => k.endsWith(".extraHeader"));
  beforeEach(() => { onWork("https://bitbucket.org/acme/menu.git"); });

  test("bitbucketCloud", async () => {
    const g = await withTokens({ "bitbucket.org/acme": "tok-acme", "api.bitbucket.org": "tok-api" }, {});
    for (const url of ["https://bitbucket.org/acme/menu.git", "git@bitbucket.org:acme/menu.git", "ssh://git@bitbucket.org/acme/menu.git"]) {
      remote(url);
      const { forge, repo } = await g.pullRequest(DRAFT);
      expect([forge, repo.host, g.token(repo)], url).toEqual([BITBUCKET, "bitbucket.org", "tok-acme"]);
      expect(await g.summary(DRAFT)).toBe("Bitbucket Cloud pull request on acme/menu: work → main (draft): Move the docs");
    }
    const e = await refusedPull(await withTokens({ "api.bitbucket.org": "tok-api" }, {})); // the API host's key doesn't count
    expect(e).toStartWith("opening a pull request on acme/menu needs a Bitbucket Cloud token, and none is mapped for bitbucket.org/acme/menu. ");
    expect(e).toContain("\"bitbucket.org/acme/menu\": \"BITBUCKET_TOKEN\"");
    expect(unmapped(e)).toEqual({ noun: "pull request", product: "Bitbucket Cloud", target: "bitbucket.org/acme/menu" });
  });

  test("bitbucketDataCenter", async () => {
    const g = await withTokens({ "bitbucket.acme.corp/plat/api": "tok-repo", "bitbucket.acme.corp": "tok-host" });
    for (const url of ["https://bitbucket.acme.corp/scm/PLAT/api.git", "ssh://git@bitbucket.acme.corp:7999/PLAT/api.git",
      "git@bitbucket.acme.corp:PLAT/api.git"]) {
      remote(url);
      const { forge, repo } = await g.pullRequest(PR);
      expect([forge, repo.path, g.token(repo)], url).toEqual([DATA_CENTER, ["PLAT", "api"], "tok-repo"]); // never scm
      expect(await g.summary(PR)).toBe("Bitbucket Data Center pull request on bitbucket.acme.corp/PLAT/api: work → main: Move the docs");
    }
    remote("https://bitbucket.acme.corp/scm/OTHER/web.git");
    expect(g.token((await g.pullRequest(PR)).repo)).toBe("tok-host");
    const e = await refusedPull(await withTokens({ "bitbucket.acme.corp": "tok-host" }, {}));
    expect(e).toContain("\"hosts\": {\"bitbucket.acme.corp\": \"KIND\"}");
    expect(e).toContain("bitbucket-datacenter");
    remote("https://bitbucket.acme.corp/bitbucket/scm/PLAT/api.git");
    expect(await refusedPull(g)).toContain("isn't supported");
  });

  // AC-07: git over https gets the token with the header its host takes, keyed like the host's pull requests.
  test("gitSendsTheHostsHeader", async () => {
    const g = await withTokens({ "bitbucket.org": "tok-cloud", "bitbucket.acme.corp/plat/api": "tok-dc", "github.com": "tok-gh" }),
      dc = "https://bitbucket.acme.corp/scm/PLAT/api.git";
    for (const [url, value] of [["https://bitbucket.org/acme/menu.git", basic("x-token-auth", "tok-cloud")], [dc, "Bearer tok-dc"],
      ["https://github.com/a/b.git", basic("x-access-token", "tok-gh")]] as const)
      expect(headers(g, url)).toEqual([[`http.${url}.extraHeader`, "Authorization: " + value]]);
    expect(headers(g, "https://bitbucket.acme.corp/scm/PLAT/web.git")).toEqual([]);
    expect(g.networkConfig(route, dc).slice(0, 2)).toEqual([["http.proxy", "http://u:p@127.0.0.1:3128"], ["http.proxyAuthMethod", "basic"]]);
    const unnamed = await withTokens({ "bitbucket.acme.corp": "tok-dc" }, {}); // a plain git host
    expect(headers(unnamed, dc)).toEqual([[`http.${dc}.extraHeader`, "Authorization: " + basic("x-access-token", "tok-dc")]]);
    expect([text(unnamed.gitTarget(dc)), text(g.gitTarget(dc)), text(g.gitTarget("https://bitbucket.acme.corp/x"))])
      .toEqual(["bitbucket.acme.corp/scm", "bitbucket.acme.corp/PLAT/api", "bitbucket.acme.corp"]);
  });

  test("personalRepositoriesHaveKeysThatWork", async () => {
    const url = "https://bitbucket.acme.corp/scm/~jane/notes.git";
    remote(url);
    const e = await refusedPull(await withTokens({}));
    expect(e).toContain("\"bitbucket.acme.corp/~jane/notes\": \"BITBUCKET_TOKEN\"");
    expect(e).toContain("\"bitbucket.acme.corp/~jane\"");
    for (const key of ["bitbucket.acme.corp/~jane/notes", "bitbucket.acme.corp/~jane", "bitbucket.acme.corp/~Jane"]) {
      parseKey(key); // the suggested keys parse
      const g = await withTokens({ [key]: "tok-jane", "bitbucket.acme.corp/~bob": "tok-bob" });
      expect([g.token((await g.pullRequest(PR)).repo), g.tokenFor(url)], key).toEqual(["tok-jane", "tok-jane"]);
      expect(headers(g, url)).toEqual([[`http.${url}.extraHeader`, "Authorization: Bearer tok-jane"]]);
      expect(text(g.gitTarget(url))).toBe("bitbucket.acme.corp/~jane/notes");
    }
    expect((await withTokens({ "bitbucket.acme.corp/~bob": "tok-bob" })).tokenFor(url)).toBeNull();
  });

  // Spec 134's rule holds on every adapter's host; only Data Center's leading ~USER owner is read further.
  test("pathsThatArentPlainMatchHostKeysOnly", async () => {
    const g = await withTokens({ "github.com/acme": "tok-acme", "gitlab.com/group": "tok-group" }), long = "a".repeat(101);
    for (const url of ["https://github.com//acme/x.git", "https://ghe.acme.corp//acme/x.git", "https://code.acme.corp//acme/x.git",
      "https://codeberg.org//acme/x.git", "https://gitlab.com//group/sub/proj.git",
      "https://bitbucket.org//acme/x.git", "https://gitlab.com/group/" + long, `https://gitlab.com/${long}/p`, "https://bitbucket.org/acme/" + long, "https://code.acme.corp/acme/" + long,
      "https://bitbucket.acme.corp//scm/~jane/notes.git", "https://bitbucket.acme.corp/scm/~jane/" + long]) {
      expect(g.gitTarget(url), url).toEqual(targetOf(url));
      expect(g.gitTarget(url).owner, url).toBeNull();
      expect(g.tokenFor(url), url).toBeNull();
    }
    expect(["https://bitbucket.acme.corp/scm/~jane/notes.git", "https://bitbucket.acme.corp/scm/PLAT/api.git", "https://github.com/acme/x.git"].map(u => text(g.gitTarget(u))))
      .toEqual(["bitbucket.acme.corp/~jane/notes", "bitbucket.acme.corp/PLAT/api", "github.com/acme/x"]);
  });

  test("pushHintsNameTheProduct", async () => {
    remote("https://bitbucket.acme.corp/scm/PLAT/api.git");
    const failed = result(128, "fatal: could not read Username for 'https://bitbucket.acme.corp'"), push = { op: "push", ref: "work" };
    const none = (await (await withTokens({})).credentialHint(push, failed))!;
    expect(none.target).toBe("bitbucket.acme.corp/PLAT/api");
    expect(none.message).toStartWith("git push to bitbucket.acme.corp/PLAT/api needs a Bitbucket Data Center token");
    expect(none.message).toContain("Repository write permission");
    expect(none.message).not.toContain("GitHub");
    const refused = (await (await withTokens({ "bitbucket.acme.corp": "tok-dc-secret" })).credentialHint(push, failed))!;
    expect([refused.refused, refused.key]).toEqual([true, "bitbucket.acme.corp"]);
    for (const t of [refused.message, refused.notice]) {
      expect(t).toContain("Repository write permission");
      expect(t).not.toContain("tok-dc-secret");
    }
  });
});
