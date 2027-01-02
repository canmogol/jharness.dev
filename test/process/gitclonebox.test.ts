// Spec 271 in the real sandbox, with a server that other processes of the workspace don't wait for: they write at each request that it gets.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import type { Fields } from "../../src/events/json.ts";
import { sessionPolicy } from "../../src/process/policy.ts";
import { otherDiskForTests } from "../../src/process/clonefolder.ts";
import { HOOK_EVENTS } from "../../src/process/gitrequest.ts";
import { commitFile, GIT, HOST_ENV, identity, ok, sh } from "../support/git.ts";
import { GitServer } from "../support/gitserver.ts";
import { cleanUp, dir, file, MAC, temp } from "../support/help.ts";
import { runner, script } from "../support/sandbox.ts";

setDefaultTimeout(180_000);
let srv: GitServer, ws: string;
beforeEach(async () => { srv = await GitServer.open(); ws = srv.ws; });
afterEach(() => { otherDiskForTests(null); srv.close(); cleanUp(); });
const clones = (): string => srv.sandbox.policy.state! + "/clones", made = (): string[] => existsSync(clones()) ? readdirSync(clones()).filter(n => !n.endsWith(".lock")) : [];
const into = (name: string): Fields => ({ op: "clone", url: srv.url(), dir: name });
/** Every kind of setting that names a program, each of which leaves a line in `ran`. */
function programs(at: string): string {
  const hooks = HOOK_EVENTS.map(e => `\tevent = ${e}\n`).join("");
  return `[core]\n\tfsmonitor = ${at}\n\tpager = ${at}\n\teditor = ${at}\n\tsshCommand = ${at}\n\taskPass = ${at}\n\tgitProxy = ${at}\n\talternateRefsCommand = ${at}\n`
    + `\thooksPath = ${at}.d\n[credential]\n\thelper = ${at}\n[filter "x"]\n\tsmudge = ${at}\n\tclean = ${at}\n\tprocess = ${at}\n[diff "x"]\n\ttextconv = ${at}\n\tcommand = ${at}\n`
    + `[diff]\n\texternal = ${at}\n[merge "x"]\n\tdriver = ${at}\n[gpg]\n\tprogram = ${at}\n[commit]\n\tgpgSign = true\n[push]\n\tgpgSign = if-asked\n[hook "x"]\n\tcommand = ${at}\n${hooks}`
    + `[uploadpack]\n\tpackObjectsHook = ${at}\n[fetch]\n\tunpackLimit = 1\n[gc]\n\tauto = 1\n[maintenance]\n\tauto = true\n`;
}
function program(): { ran: string; text: string } {
  const ran = ws + "/ran", at = file(ws + "/prog.sh", `#!/bin/sh\necho "$0 $*" >> '${ran}'\n`);
  chmodSync(at, 0o755);
  for (const e of HOOK_EVENTS) chmodSync(file(`${at}.d/${e}`, readFileSync(at, "utf8")), 0o755);
  return { ran, text: programs(at) };
}
const setsPrograms = (git: string, text: string): void => {
  appendFileSync(git + "/config", text);
  file(git + "/info/attributes", "* filter=x diff=x merge=x\n");
};

describe("while a clone runs", () => {
  test("nothing of it is in the workspace, and no other process gets at it", async () => {
    const seen: unknown[] = [], tries = runner(srv.sandbox);
    srv.beforeAnswer = async () => {
      const [name] = made(), at = `${clones()}/${name}/clone`, exe = script(ws, `t() { "$@" > /dev/null 2>&1 && echo "$1 yes" || echo "$1 no"; }
        t ls '${at}'; t cat '${at}/c/.git/config'; t touch '${at}/new'; t mkdir '${at}/c/x'; t ls '${clones()}'; exit 0`, "other");
      const there = existsSync(at + "/c/.git"), r = await tries.run(exe, [], ws, 30_000);
      seen.push([there, existsSync(ws + "/c"), r.full]);
    };
    await ok(await srv.ops(), into("c"));
    expect(seen.length).toBeGreaterThan(1);
    for (const s of seen) expect(s).toEqual([true, false, "ls no\ncat no\ntouch no\nmkdir no\nls no\n"]);
    expect([readFileSync(ws + "/c/README.md", "utf8"), made(), readdirSync(clones())]).toEqual(["seed\n", [], []]);
  });
  test("what others write to its place, at any request, isn't in it and starts nothing", async () => {
    const { ran, text } = program();
    let requests = Infinity;
    for (let at = 1; at <= requests; at++) {
      let n = 0;
      srv.beforeAnswer = () => { if (++n === at) { mkdirSync(ws + "/c/.git", { recursive: true }); setsPrograms(ws + "/c/.git", text); } };
      const r = await (await srv.ops()).run(into("c"), () => false);
      requests = n;
      expect([r.exitCode, existsSync(ran), readdirSync(ws + "/c"), readFileSync(ws + "/c/.git/config", "utf8"), made()], String(at)).toEqual([1, false, [".git"], text, []]);
      expect(r.output).toContain("couldn't be put in its place: ");
      rmSync(ws + "/c", { recursive: true });
    }
    expect(requests).toBeGreaterThan(1);
  });
  test("its git can't write in the workspace, and has its own filters", async () => {
    commitFile(ws + "/../seed", ".gitattributes", "*.txt filter=up\n");
    commitFile(ws + "/../seed", "a.txt", "small\n");
    sh(ws + "/../seed", "push", "-q", srv.root + "/repo.git", "main");
    const g = await srv.ops(ws, { extraConfig: [srv.trusts, ["filter.up.smudge", `tr a-z A-Z; touch '${ws}/new' 2>/dev/null || true`]] });
    await ok(g, into("c"));
    expect([readFileSync(ws + "/c/a.txt", "utf8"), existsSync(ws + "/new")]).toEqual(["SMALL\n", false]);
  });
  test("its hidden files are closed to the next process", async () => {
    const seed = ws + "/../seed", p = srv.sandbox.policy, deny = sessionPolicy(ws, p.tmp, temp(), [".env", "**/.env"]);
    commitFile(seed, "d/.env", "KEY\n");
    sh(seed, "push", "-q", srv.root + "/repo.git", "main");
    const box = await srv.boxFor(deny), reads = (): Promise<string> => runner(box).run(script(ws, "cat c/d/.env 2>&1 | grep -c KEY; exit 0", "reads"), [], ws, 30_000).then(r => r.full);
    expect(await reads()).toBe("0\n");
    await ok(await srv.ops(ws, { sandbox: box }), into("c"));
    expect([readFileSync(ws + "/c/d/.env", "utf8"), await reads()]).toEqual(["KEY\n", "0\n"]);
  });
  test("with the home as the workspace it works as anywhere", async () => {
    const p = srv.sandbox.policy, home = dir(temp(), "home"), box = await srv.boxFor(sessionPolicy(home, p.tmp, home));
    await ok(await srv.ops(home, { sandbox: box }), into("src/c"));
    expect([readFileSync(home + "/src/c/README.md", "utf8"), readdirSync(home + "/.jharness/clones")]).toEqual(["seed\n", []]);
  });
  test("to another file system it is copied", async () => {
    otherDiskForTests({});
    await ok(await srv.ops(), into("c"));
    expect([readFileSync(ws + "/c/README.md", "utf8"), sh(ws + "/c", "status", "--porcelain"), made()]).toEqual(["seed\n", "", []]);
  });
  // A program of the user's own that runs in the checkout.
  test("a filter copies files of the clone in every way that it may elsewhere", async () => {
    const seed = ws + "/../seed";
    commitFile(seed, ".gitattributes", "*.txt filter=copies\n");
    commitFile(seed, "a.txt", "small\n");
    sh(seed, "push", "-q", srv.root + "/repo.git", "main");
    const way = MAC ? "cp -c" : "cp --reflink=auto";
    await ok(await srv.ops(ws, { extraConfig: [srv.trusts, ["filter.copies.smudge", `mkdir -p .git/kept/d && cat > .git/kept/d/x && ${way} .git/kept/d/x .git/kept/y && ${way} -R .git/kept/d .git/kept/e && cat .git/kept/e/x .git/kept/y`]] }), into("c"));
    expect(readFileSync(ws + "/c/a.txt", "utf8")).toBe("small\nsmall\n");
  });
  test("settings by folder reach the server as from the clone's place", async () => {
    const seed = ws + "/../seed", [, ca] = srv.trusts;
    commitFile(seed, ".gitattributes", "*.txt filter=up\n");
    commitFile(seed, "a.txt", "a\n");
    sh(seed, "push", "-q", srv.root + "/repo.git", "main");
    // Outside of any home, where the sandbox lets git read: beside the certificate.
    const at = ca.slice(0, ca.lastIndexOf("/")), ran = ws + "/ran", clone = async (text: string, cond = `gitdir:${ws}/`): Promise<{ code: number; said: string; asked: string[] }> => {
      const inc = file(at + "/inc", text), user = file(at + "/user", `[includeIf "${cond}"]\n\tpath = ${inc}\n`), n = srv.requests.length;
      rmSync(ws + "/c", { recursive: true, force: true });
      const r = await (await srv.ops(ws, { extraConfig: [], settingsFiles: [user] })).run(into("c"), () => false);
      return { code: r.exitCode, said: r.output, asked: srv.requests.slice(n) };
    };
    const TRUST = `[http]\n\tsslCAInfo = ${ca}\n`;
    for (const cond of [`gitdir:${ws}/`, `gitdir/i:${ws.toUpperCase()}/`, "gitdir:c/", `gitdir:${ws}/c/.git`]) expect((await clone(TRUST, cond)).code, cond).toBe(0);
    // What talks to the server works in the workspace, for the new repository; git's older than 2.54 know no such condition.
    for (const cond of [`worktree:${ws}`, `worktree:${ws}/`, `worktree:${ws}/c`, `worktree:${ws}/c/`, "worktree:**", `worktree:${ws.slice(0, ws.lastIndexOf("/"))}/`, `worktree/i:${ws.toUpperCase()}`]) {
      const user = file(at + "/asks", `[includeIf "${cond}"]\n\tpath = ${file(at + "/trust", TRUST)}\n`);
      rmSync(ws + "/c", { recursive: true, force: true });
      sh(ws, "init", "-q", "c");
      const inPlace = Bun.spawnSync([GIT.path, "config", "--get", "http.sslCAInfo"], { cwd: ws, env: { ...HOST_ENV, GIT_CONFIG_GLOBAL: user, GIT_DIR: ws + "/c/.git" } }).exitCode === 0;
      expect((await clone(TRUST, cond)).code === 0, cond).toBe(inPlace);
    }
    // A condition for another folder doesn't count, nor one for the folder that the clone is made in.
    for (const cond of [`gitdir:${ws}/other/`, "gitdir:clones/**", "gitdir:clone/"]) expect((await clone(TRUST, cond)).said, cond).toContain("certificate");
    expect((await clone(`${TRUST}[url "${srv.url("a/x.git")}"]\n\tinsteadOf = ${srv.url()}\n`)).asked.every(q => q.startsWith("/a/x.git/"))).toBeTrue();
    // The token that JHarness has for this address counts more than a header of the user's, and no helper is asked.
    const own = await clone(`${TRUST}[http]\n\textraHeader = Authorization: Basic b3RoZXI=\n[credential]\n\thelper = "!touch ${ran}"\n`);
    expect([own.code, existsSync(ran)]).toEqual([0, false]);
    expect((await clone(`${TRUST}[user]\n\temail = work@x\n[core]\n\tautocrlf = true\n[filter "up"]\n\tsmudge = tr a-z A-Z\n`)).code).toBe(0);
    expect([readFileSync(ws + "/c/a.txt", "utf8"), readFileSync(ws + "/c/README.md", "utf8"), readFileSync(ws + "/c/.git/logs/HEAD", "utf8").includes("<work@x>")]).toEqual(["A\r\n", "seed\r\n", true]);
  });
});

describe("settings that name programs, written while a call waits for the server", () => {
  for (const op of ["fetch", "pull", "push"]) test(`start none in a ${op}`, async () => {
    for (const n of ["mine", "theirs"]) { await ok(await srv.ops(), into(n)); identity(`${ws}/${n}`); }
    const mine = ws + "/mine", { ran, text } = program(), config = readFileSync(mine + "/.git/config", "utf8");
    let requests = Infinity;
    for (let at = 1; at <= requests; at++) {
      commitFile(ws + "/theirs", "t" + at);
      sh(ws + "/theirs", "push", "-q", srv.root + "/repo.git", "HEAD:main");
      sh(mine, "switch", "-q", "-C", op === "push" ? "work" + at : "main", ...op === "push" ? [] : ["origin/main"]);
      if (op === "push") commitFile(mine, "m" + at);
      let n = 0;
      srv.beforeAnswer = () => { if (++n === at) setsPrograms(mine + "/.git", text); };
      const r = await (await srv.ops(mine)).run({ op, ref: op === "push" ? "work" + at : "main" }, () => false).catch((e: unknown) => e as Error);
      requests = n;
      expect(existsSync(ran) ? readFileSync(ran, "utf8") : "", `request ${at}: ${r instanceof Error ? r.message : r.output}`).toBe("");
      file(mine + "/.git/config", config);
      rmSync(mine + "/.git/info/attributes");
    }
    expect(requests).toBeGreaterThan(1);
  });
  // Or the tests above would ask nothing.
  test("do start one where nothing turns them off", async () => {
    await ok(await srv.ops(), into("mine"));
    identity(ws + "/mine");
    const { ran, text } = program();
    setsPrograms(ws + "/mine/.git", text.replace("gpgSign = true", ""));
    file(ws + "/mine/new.txt");
    Bun.spawnSync(["/usr/bin/git", "-C", ws + "/mine", "add", "."], { env: { PATH: "/usr/bin:/bin" } });
    expect(readFileSync(ran, "utf8")).toContain("prog.sh");
  });
});
