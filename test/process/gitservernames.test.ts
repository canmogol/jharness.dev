// Ours: hidden files' names in what git and the server say of a push, a fetch and a clone, and of files that are unstaged. The original shows them.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync } from "node:fs";
import type { Fields } from "../../src/events/json.ts";
import { pullRead } from "../../src/process/gitoperations.ts";
import { boxOf, commitFile, gitIn, noTimeFor, ok, policyFor, repository, sh, stub } from "../support/git.ts";
import { GitServer } from "../support/gitserver.ts";
import { cleanUp, dir, file, temp } from "../support/help.ts";
import { failure } from "../support/sandbox.ts";

setDefaultTimeout(120_000);
const HIDDEN = "a file hidden from the agent";

describe("hidden names in what a git server says", () => {
  let srv: GitServer, ws: string, home: string;
  beforeEach(async () => {
    [srv, home] = [await GitServer.open(), dir(temp(), "home")];
    ws = srv.ws + "/r";
    await ok(await srv.ops(), { op: "clone", url: srv.url(), dir: "r" });
    sh(ws, "config", "user.email", "t@example.invalid");
    sh(ws, "config", "user.name", "T");
    // What git changes in a checkout is a folder of the workspace's own here.
    commitFile(ws, "ok.txt", "x\n");
  });
  afterEach(() => { srv.close(); cleanUp(); });

  /** What a push says to which the server's hook answers this, and refuses it. */
  async function pushed(answer: string, ...deny: string[]): Promise<string> {
    const hook = file(srv.root + "/repo.git/hooks/pre-receive", `#!/bin/sh\ncat > /dev/null\nprintf '%b' '${answer.replaceAll("'", "'\\''")}' >&2\nexit 1\n`);
    chmodSync(hook, 0o755);
    const r = await (await srv.ops(ws)).run({ op: "push" }, policyFor(ws, home, deny));
    expect(r.exitCode).not.toBe(0);
    expect(r.output).toBe(r.full);
    expect(r.full, "that it was refused").toContain(" ! [remote rejected] main -> main (pre-receive hook declined)");
    return r.full;
  }
  const BIG = " is 120.00 MB; this exceeds GitHub's file size limit of 100.00 MB";

  test("a push that is refused says why, without the name", async () => {
    for (const [name, ...deny] of [["ops/customer-list.csv", "ops/**"], ["ops/customer list.csv", "ops/**"], ["customer list is.csv", "customer*.csv"], ["l\\ncustomer.odd", "l*.odd"]] as const) {
      const said = await pushed(`error: Trace: 0a1b\\nerror: See https://gh.io/lfs for more information.\\nerror: File ${name}${BIG}\\nerror: GH001: Large files detected.\\n`, ...deny);
      expect(said, name).not.toMatch(/customer|ops|list|csv|odd/);
      for (const line of ["error: See https://gh.io/lfs for more information.", `error: File (${HIDDEN})${BIG}`, "error: GH001: Large files detected."])
        expect(said, name).toContain("remote: " + line);
    }
    // An ordinary file's name stays, and what is told in other words is still told of.
    const said = await pushed(`error: File big.bin${BIG}\\nerror: GH013: Repository rule violations found.\\n  path: ops/customer-list.csv:3\\n`, "ops/**");
    expect(said).toContain(`remote: error: File big.bin${BIG}`);
    expect(said).toContain("GH013: Repository rule violations found.");
    expect(said).toContain("(a line about a file hidden from the agent)");
    expect(said).not.toContain("customer");
  });
  // A package of a larger repository: each name counts from the repository's top and from the workspace.
  test("a hook that says much is read to its end, also below the repository's top", async () => {
    const says = ["The subject is longer than 72 characters, so it can't be read in a list.", "Branches start with the number of the ticket they belong to, such as ABC-123.",
      "Every commit needs a line that says who signed it off, with name and address.", "Put it under the heading Unreleased and say what a user has to do about it.",
      "Write what the change does in a few words and leave the rest for the body.", "For older commits use git rebase and the branch that you started from."];
    const words = says.join(" ").split(" "), text = Array.from({ length: 8 }, (_, i) =>
      `error: check ${i} of the commit failed\n${[0, 1, 2].map(k => words.slice((i * 9 + k * 13) % 60).concat(words).slice(0, 13 + k).join(" ")).join("\n")}\n`).join("");
    commitFile(ws, "sub/pkg/ok.txt", "x\n");
    file(srv.root + "/repo.git/hooks/said", text);
    chmodSync(file(srv.root + "/repo.git/hooks/pre-receive", "#!/bin/sh\ncat > /dev/null\ncat hooks/said >&2\nexit 1\n"), 0o755);
    for (const at of [ws, ws + "/sub/pkg"]) {
      const said = (await (await srv.ops(at)).run({ op: "push" }, policyFor(at, home))).full;
      for (const line of text.trimEnd().split("\n")) expect(said, at).toContain(`remote: ${line}`);
      expect(said, at).toContain(" ! [remote rejected] main -> main (pre-receive hook declined)\nerror: failed to push some refs to");
    }
  });
  test("a name over several of a server's lines comes out in no part", async () => {
    const said = await pushed("error: cannot take first\\ncustomer.odd\\nerror: ask the owner\\n", "first*.odd");
    expect(said).not.toMatch(/first|customer/);
    expect(said).toContain("remote: error: ask the owner");
  });
  test("a quoted name over several lines of a server's plain words comes out in no part", async () => {
    const said = await pushed("file \"first\\ncustomer.odd\" is not allowed\\nask the owner, don't wait\\n", "first*.odd");
    expect(said).not.toMatch(/first|customer/);
    expect(said).toContain("remote: ask the owner, don't wait");
  });
  // The words that stand for a line are longer than some lines.
  test("what is told in place of many lines is no longer than any output", async () => {
    const g = await srv.ops(ws, { exe: stub(ws, "push", "i=0; while [ $i -lt 6000 ]; do echo \"remote: ops/$i\"; i=$((i+1)); done >&2; echo 'fatal: the end' >&2; exit 1") });
    const r = await g.run({ op: "push" }, policyFor(ws, home, ["ops/**"]));
    expect(r.output.length).toBeLessThanOrEqual(30_000);
    expect(r).toMatchObject({ truncated: true });
    expect(r.output).toEndWith("(a line about a file hidden from the agent)\nfatal: the end\n");
    expect(r.output, "it starts with a line").toStartWith("remote: (a line about");
  });
  // The agent and the user know them, and the link is what they need next.
  test("a link to the pushed branch stays, whatever the branch and the repository are called", async () => {
    sh(ws, "switch", "-q", "-c", "fix/id_rsa");
    const at = "https://github.test/acme/keys.pem", g = await srv.ops(ws, { exe: stub(ws, "push", `printf 'remote: \\nremote: Create a pull request on GitHub by visiting:        \\nremote:      ${at}/pull/new/fix/id_rsa        \\nremote:      ${at}/blob/main/prod.key\\n' >&2`) });
    sh(ws, "remote", "set-url", "origin", at + ".git");
    const said = (await g.run({ op: "push" }, policyFor(ws, home))).full;
    expect(said).toContain(`remote:      ${at}/pull/new/fix/id_rsa`);
    expect(said, "another file's link").not.toContain("prod.key");
  });
  test("the reason for a refused branch names no hidden file", async () => {
    const g = await srv.ops(ws, { exe: stub(ws, "push", "printf '%b' \"To https://x.example/r.git\\n ! [remote rejected] main -> main (ops/customer-list.csv is too large)\\n\" >&2; exit 1") });
    const said = (await g.run({ op: "push" }, policyFor(ws, home, ["ops/**"]))).full;
    expect(said).not.toContain("customer");
    expect(said).toContain(`To https://x.example/r.git\n ! [remote rejected] main -> main (for a reason that names ${HIDDEN})\n`);
  });
  test("a server's own answer to a fetch or a clone names no hidden file", async () => {
    srv.failure = "ops/customer-list.csv is missing\nask the owner\n";
    for (const [g, at, req] of [[await srv.ops(ws), ws, { op: "fetch" }], [await srv.ops(), srv.ws, { op: "clone", url: srv.url(), dir: "c" }]] as const) {
      const r = await g.run(req, policyFor(at, home, ["ops/**", "c/ops/**"]));
      expect(r.exitCode).not.toBe(0);
      expect(r.full).not.toContain("customer");
      expect(r.full).toContain("remote: ask the owner");
      expect(r.full, "which server").toContain(srv.url());
    }
  });

  // Their names count from the new folder: a deny list may name one by its place in the workspace.
  test("a clone whose files can't all be written names no hidden one", async () => {
    const bare = srv.root + "/repo.git", blob = sh(ws, "hash-object", "-w", "ok.txt"), first = sh(ws, "rev-parse", "HEAD");
    for (const [i, [name, hidden]] of ([["customer".repeat(40) + ".pem", true], ["keys/" + "customer".repeat(40), true], ["customer".repeat(40), false]] as const).entries()) {
      sh(ws, "reset", "-q", first);
      sh(ws, "update-index", "--add", "--cacheinfo", `100644,${blob},${name}`);
      sh(ws, "commit", "-q", "-m", "a long name");
      sh(ws, "push", "-q", "-f", bare, "main");
      const r = await (await srv.ops()).run({ op: "clone", url: srv.url(), dir: "c" + i }, policyFor(srv.ws, home, [`c${i}/keys/**`]));
      expect(r.exitCode, name).not.toBe(0);
      if (hidden) expect(r.full, name).not.toContain("customer");
      expect(r.full, name).toContain(hidden ? "(a line about a file hidden from the agent)" : `${name}': File name too long`);
      for (const line of [`Cloning into 'c${i}'...`, "warning: Clone succeeded, but checkout failed."]) expect(r.full, name).toContain(line);
    }
  });
  // A wrong token is told by git's words, whatever the list hides.
  test("a refused token is still told", async () => {
    const g = await srv.ops(ws, { tokens: { [srv.hostKey]: "wrong" } }), req: Fields = { op: "push" }, r = await g.run(req, policyFor(ws, home, ["**/repo*", "https*"]));
    expect(r.full).toContain("'https://" + srv.hostKey);
    expect((await g.credentialHint(req, r))?.refused).toBeTrue();
  });
});

describe("a remote that is a folder", () => {
  let srv: GitServer, ws: string, home: string;
  beforeEach(async () => {
    [srv, home] = [await GitServer.open(), dir(temp(), "home")];
    ws = repository(srv.ws + "/r");
    commitFile(ws, "a.txt");
  });
  afterEach(() => { srv.close(); cleanUp(); });
  const REQUESTS: readonly Fields[] = [{ op: "fetch" }, { op: "push", ref: "main" }, { op: "pull", ref: "main" }, { op: "pr", title: "t", base: "x" }, { op: "prList" }, { op: "prView", number: 1 }];
  /** All that these operations say of a remote with this address, to the question and to the call. */
  async function said(address: string, hidden: ((p: string) => boolean) | null): Promise<string[]> {
    sh(ws, "config", "remote.other.url", address);
    const g = await srv.ops(ws), out: string[] = [];
    for (const r of REQUESTS) {
      const req = { ...r, remote: "other" }, calls: (() => Promise<unknown>)[] = [() => g.question(req, hidden),
        () => r["op"] === "pr" ? g.pullRequest(req, hidden) : pullRead(req) ? g.pullTarget(req, hidden) : g.run(req, hidden)];
      for (const call of calls) out.push(JSON.stringify(req) + " " + (await failure(call)).message);
    }
    return out;
  }
  test("isn't named when it is hidden, by any operation that takes a remote", async () => {
    const hidden = policyFor(ws, home, ["vault"]);
    for (const address of [ws + "/vault/r.git", "../vault/r.git", "file://" + ws + "/vault/r.git", "file://" + ws + "/v%61ult/r.git", "vault/a b", ws + "/vault/../r.git"]) for (const s of await said(address, hidden)) {
      expect(s, address).toContain('remote "other" is a place hidden from the agent; ');
      expect(s, address).not.toMatch(/vault|v%61ult|r\.git|a b/);
    }
    for (const address of [ws + "/seen/r.git", "ssh://git.test/a/vault.git", "http://git.test/vault/r.git", "git.test:vault/r.git"])
      for (const s of await said(address, hidden)) expect(s, address).toContain(`remote "other" is ${address}; `);
    // Pushing to several names each.
    sh(ws, "config", "--add", "remote.other.pushurl", "https://git.test/a.git");
    sh(ws, "config", "--add", "remote.other.pushurl", ws + "/vault/r.git");
    expect((await failure(async () => (await srv.ops(ws)).run({ op: "push", remote: "other", ref: "main" }, hidden))).message)
      .toContain("has 2 URLs to push to (https://git.test/a.git, a place hidden from the agent); ");
  });
  // Whoever forgets to ask learns less.
  test("isn't in a refusal that nobody checked", async () => {
    sh(ws, "config", "remote.other.url", "/srv/seen/r.git");
    const e = await failure(async () => (await srv.ops(ws)).remoteUrl("other", false, 10_000));
    expect(e.message).toBe('remote "other" is another place; git network operations use https:// remotes only');
  });
});

describe("hidden names when files are unstaged", () => {
  afterEach(cleanUp);
  // What JHarness says itself stays, also when git can't tell in time where the workspace is.
  test("a refused add still says that nothing was staged", async () => {
    const ws = repository(temp() + "/repo"), home = dir(temp(), "home");
    commitFile(ws, "a.txt", "one\n");
    const g = await gitIn(ws, { sandbox: await boxOf(ws, home), waiting: noTimeFor("rev-parse --show-toplevel --show-prefix") });
    const r = await g.run({ op: "add", paths: ["nope"] }, policyFor(ws, home));
    expect(r.full).toBe("fatal: pathspec 'nope' did not match any files\nNothing was staged.\n");
  });
  test("a failure names none", async () => {
    const ws = repository(temp() + "/repo"), home = dir(temp(), "home");
    commitFile(ws, "a.txt", "one\n");
    file(ws + "/a.txt", "two\n");
    sh(ws, "add", "a.txt");
    const g = await gitIn(ws, { sandbox: await boxOf(ws, home), exe: stub(ws, "reset -q --", "echo 'error: unable to read ops/customer-list.csv' >&2; echo 'error: no more' >&2; exit 1") });
    const r = await g.run({ op: "restore", staged: true, paths: ["a.txt"] }, policyFor(ws, home, ["ops/**"]));
    expect(r.exitCode).toBe(1);
    expect(r.full).not.toContain("customer");
    expect(r.full).toContain("(a line about a file hidden from the agent)\nerror: no more\n");
  });
});
