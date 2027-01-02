// Hooks that the settings name, as newer gits have them: the agent's git runs none, whoever set it.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, chmodSync, existsSync, rmSync } from "node:fs";
import type { Fields } from "../../src/events/json.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { bareGit } from "../support/baregit.ts";
import { commitFile, GIT, holds, HOST_ENV, identity, ok, repository, sh } from "../support/git.ts";
import { GitServer } from "../support/gitserver.ts";
import { cleanUp, file, temp } from "../support/help.ts";

setDefaultTimeout(120_000);
afterEach(cleanUp);
const NONE = (): boolean => false, URL = "https://git.test/x.git";
const EVENTS = ["post-checkout", "post-commit", "post-index-change", "post-merge", "post-rewrite", "pre-auto-gc", "pre-commit", "prepare-commit-msg", "commit-msg", "pre-merge-commit",
  "pre-push", "reference-transaction"];
/** Settings with a hook for each event, which leaves the file `mark` when it runs. Not in a remote that is a folder here, as its git has settings of its own. */
function hook(at: string, mark: string): string {
  const program = file(at, `#!/bin/sh\ncase "$PWD" in */x.git) ;; *) echo ran >> '${mark}' ;; esac\n`);
  chmodSync(program, 0o755);
  return `[hook "x"]\n\tcommand = ${program}\n${EVENTS.map(e => `\tevent = ${e}\n`).join("")}`;
}
const said = (call: Promise<{ exitCode: number; output: string }>): Promise<string> => call.then(r => `exit ${r.exitCode}`, (e: Error) => {
  if (!(e instanceof OperationException)) throw e;
  return e.message;
});

describe("a hook in the settings", () => {
  let tmp: string, ws: string, mark: string, settings: string;
  beforeEach(() => {
    tmp = temp();
    ws = repository(tmp + "/ws");
    mark = tmp + "/ran";
    settings = hook(tmp + "/program", mark);
    commitFile(ws, "a.txt");
    sh(tmp, "clone", "-q", "--bare", ws, tmp + "/x.git");
    for (const b of ["up", "behind"]) sh(ws, "branch", b);
    for (const [k, v] of [["remote.origin.url", URL], ["remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"], ["branch.behind.remote", "origin"], ["branch.behind.merge", "refs/heads/behind"]] as const)
      sh(ws, "config", k, v);
    commitFile(ws, "b.txt");
    sh(ws, "update-ref", "refs/remotes/origin/behind", "main");
    file(ws + "/a.txt", "changed\n");
    file(ws + "/new.txt");
  });
  const CALLS: readonly Fields[] = [{ op: "status" }, { op: "diff" }, { op: "log" }, { op: "show", rev: "HEAD" }, { op: "show", rev: "HEAD:a.txt" }, { op: "branch" }, { op: "add", paths: ["new.txt"] },
    { op: "restore", staged: true, paths: ["new.txt"] }, { op: "restore", paths: ["a.txt"] }, { op: "add", paths: ["new.txt"] }, { op: "commit", message: "m" }, { op: "push", ref: "main" },
    { op: "switch", branch: "behind", update: true }, { op: "switch", branch: "up" }, { op: "switch", branch: "made", create: true }, { op: "fetch" }, { op: "pull", ref: "main" },
    { op: "clone", url: URL, dir: "new" }];

  const [major = 0, minor = 0] = Bun.spawnSync([GIT.path, "--version"]).stdout.toString().split(" ")[2]!.split(".").map(Number);
  // That one version has such hooks and no switch for them.
  test.skipIf(major === 2 && minor === 54)("of the user's own runs in none of the agent's calls", async () => {
    const user = file(tmp + "/gitconfig", settings), b = bareGit(ws, { far: tmp, user });
    for (const req of CALLS) expect([await said(b.git.run(req, NONE)), existsSync(mark)], JSON.stringify(req)).toEqual(["exit 0", false]);
    // By hand it does, where git knows such hooks.
    Bun.spawnSync([GIT.path, "branch", "by-hand"], { cwd: ws, env: { ...HOST_ENV, GIT_CONFIG_GLOBAL: user } });
    expect(existsSync(mark), `git ${major}.${minor}`).toBe(major > 2 || minor > 54);
  });
  test("of the repository's is refused before git does anything, wherever it stands", async () => {
    for (const where of ["config", "config.worktree", "more"]) {
      if (where === "config.worktree") sh(ws, "config", "extensions.worktreeConfig", "true");
      if (where === "more") sh(ws, "config", "include.path", "more");
      const at = `${ws}/.git/${where}`, before = existsSync(at) ? await Bun.file(at).text() : "";
      appendFileSync(at, settings);
      const b = bareGit(ws, { far: tmp });
      for (const req of CALLS) {
        const r = await said(b.git.run(req, NONE)), reads = ["branch", "clone"].includes(String(req["op"]));
        // A list of branches starts no hook of any kind, and a clone doesn't read the settings of the repository around it.
        if (reads) expect(r).toBe("exit 0"); else expect(r, `${where} ${JSON.stringify(req)}`).toContain("the repository's own config sets hook.x.");
        expect(existsSync(mark), `${where} ${JSON.stringify(req)}`).toBeFalse();
      }
      rmSync(ws + "/new", { recursive: true });
      if (where === "config") file(at, before); else rmSync(at);
      if (where === "more") sh(ws, "config", "--unset", "include.path");
    }
  });
});

describe("a hook that comes into the settings", () => {
  let s: GitServer, mine: string, mark: string, settings: string;
  const calls: Readonly<Record<string, Fields>> = { fetch: { op: "fetch" }, pull: { op: "pull", ref: "main" }, push: { op: "push", ref: "work" }, switch: { op: "switch", branch: "work" } };
  beforeEach(async () => {
    s = await GitServer.open();
    for (const n of ["mine", "theirs"]) { await ok(await s.ops(), { op: "clone", url: s.url(), dir: n }); identity(`${s.ws}/${n}`); }
    mine = s.ws + "/mine";
    // Where git may write in each of the calls.
    mark = mine + "/.git/ran";
    settings = hook(mine + "/.git/program", mark);
    commitFile(s.ws + "/theirs", "t.txt");
    sh(s.ws + "/theirs", "push", "-q", s.root + "/repo.git", "main");
    sh(mine, "branch", "work");
  });
  afterEach(() => { s.close(); });

  for (const [op, req] of Object.entries(calls)) test(`after any look at them stops a ${op}, or has come too late for it`, async () => {
    const before = await Bun.file(mine + "/.git/config").text(), refused: string[] = [];
    for (let last = 1, more = true; more; last++) {
      let lists = 0;
      const g = await s.ops(mine, { runner: r => {
        const apart = r.runSeparate.bind(r);
        r.runSeparate = async (...a) => { const x = await apart(...a); if (holds(a[1], "--name-only --list") && ++lists === last) appendFileSync(mine + "/.git/config", settings); return x; };
      } });
      const r = await said(g.run(req, NONE));
      more = lists >= last;
      if (more) refused.push(r);
      else expect(r).toBe("exit 0");
      expect(existsSync(mark), `${r} after look ${last}`).toBeFalse();
      file(mine + "/.git/config", before);
    }
    expect(refused.length).toBeGreaterThan(1);
    for (const r of refused) expect(r).toMatch(/^the repository's (own config sets hook\.x\.|settings changed while JHarness looked at it, so git didn't start; run it again$)/);
  });
  test("while the remote answers changes nothing of a fetch or push", async () => {
    const before = await Bun.file(mine + "/.git/config").text();
    for (const op of ["fetch", "push"]) for (const at of [1, 2]) {
      let n = 0;
      s.beforeAnswer = () => { if (++n === at) appendFileSync(mine + "/.git/config", settings); };
      expect([await said((await s.ops(mine)).run(calls[op]!, NONE)), n >= at, existsSync(mark)], `${op}, request ${at}`).toEqual(["exit 0", true, false]);
      s.beforeAnswer = () => {};
      file(mine + "/.git/config", before);
      if (op === "push") sh(s.root + "/repo.git", "update-ref", "-d", "refs/heads/work");
      sh(mine, "update-ref", "-d", "refs/remotes/origin/main");
    }
  });
});
