// Spec 254 (D-257): the walk puts what deny-listed links lead to on the session's list, and hides from processes what is on it, whatever became of the link.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { atOnce } from "../../src/events/slices.ts";
import { deniedInWorkspace } from "../../src/process/hiding.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { DENIED_FILES, grants, MAX_HIDDEN_FILES, sessionPolicy, type Policy } from "../../src/process/policy.ts";
import { findLinks, workspaceHides } from "../../src/process/workspacehides.ts";
import { DenyList } from "../../src/security/denylist.ts";
import { FilePolicy } from "../../src/security/filepolicy.ts";
import { Workspace } from "../../src/security/workspace.ts";
import { cleanUp, dir, file } from "../support/help.ts";
import { MAC, output, outsideTmp, sandbox } from "../support/sandbox.ts";

afterEach(cleanUp);
setDefaultTimeout(60_000);

let base: string, home: string, ws: string, p: Policy;
beforeEach(() => {
  base = outsideTmp();
  home = dir(base, "home");
  ws = dir(home, "src/ws");
  p = sessionPolicy(ws, dir(base, "t"), home, ["vault"]);
});
const at = (rel: string): string => join(ws, rel);
const plant = (...files: string[]): void => { for (const f of files) file(at(f), `TEXT ${f}\n`); };
const link = (rel: string, to: string): void => { mkdirSync(dirname(at(rel)), { recursive: true }); symlinkSync(to, at(rel)); };
const short = (paths: readonly string[]): string[] => paths.map(x => x.startsWith(ws + "/") ? x.slice(ws.length + 1) : x).sort();
/** What the walk hides, and what is on the list then. */
const walk = (reads: string[] = []): { hide: string[]; back: string[]; list: string[] } => {
  const { hide, readOnly } = deniedInWorkspace(p, reads);
  return { hide: short(hide), back: short(readOnly), list: list() };
};
const list = (): string[] => short(p.linked.all().map(l => l.path));
const refusal = (): string => {
  try { deniedInWorkspace(p); }
  catch (e) {
    expect(e).toBeInstanceOf(OperationException);
    return (e as Error).message;
  }
  throw new Error("the walk refused nothing");
};
/** Whether the agent may read it, by the session's file policy. */
const open = (path: string, mounts: string[] = []): boolean => {
  const files = new FilePolicy(new Workspace(ws), { deny: ["vault"], home, mounts, linked: p.linked });
  try { files.read(path); }
  catch { return false; }
  return !files.hidden(path);
};
const seen = async (files: string[], reads: string[] = []): Promise<string> =>
  output(await sandbox(p), `cat ${files.join(" ")} 2>/dev/null; echo end`, { grants: grants({ reads: { home: [], workspace: reads, deniedFiles: false } }) });

describe("what goes on the list", () => {
  test("of a walk during which the deny list was replaced only what the new one says too (spec 258)", () => {
    plant("a/one.txt", "b/two.txt");
    link("x.key", "a/one.txt");
    link("x.pem", "b/two.txt");
    const deny = { now: new DenyList([]) }, work = workspaceHides({ ...p, deny }, [], [], []);
    deny.now = new DenyList(["*.pem"], { lines: [] });
    // This run goes on with the list it began with.
    expect(short(atOnce(work).hide)).toEqual(["a/one.txt", "b/two.txt"]);
    expect(list()).toEqual(["b/two.txt"]);
  });
  test("where a link leads, each link on the way, and a folder; with the link's name", () => {
    plant("config/dev.txt", "keysdir/in/a.txt", "other/b.txt");
    link(".env", "middle");
    link("middle", "lnk/../config/second");
    link("config/second", "dev.txt");
    link("lnk", "other");
    link("sub/x.key", "../keysdir");
    expect(walk()).toEqual({ hide: ["config/dev.txt", "keysdir"], back: [], list: ["config/dev.txt", "config/second", "keysdir", "middle"] });
    expect(p.linked.over(at("config/dev.txt"))?.link).toBe(".env");
    expect(p.linked.over(at("keysdir/in/a.txt"))?.link).toBe("sub/x.key");
    expect(["config/dev.txt", "config/second", "middle", "keysdir/in/a.txt", "other/b.txt", "lnk/b.txt"].map(f => open(f))).toEqual([false, false, false, false, true, true]);
  });
  test("what lies in the host's /tmp is on it, for a mount, though no process sees it", () => {
    const docs = dir(dirname(dir(file(join(outsideTmp(), "x")), "..")), "docs");
    expect(existsSync(docs)).toBeTrue();
    const tmp = realpathSync(mkdirSync(`/tmp/jh-linked-${process.pid}`, { recursive: true }) ?? `/tmp/jh-linked-${process.pid}`);
    try {
      const f = file(join(tmp, "dev.txt"));
      link(".env", f);
      expect(walk()).toEqual({ hide: MAC ? [f] : [], back: [], list: [f] });
      expect(open(f, [tmp])).toBeFalse();
    } finally { rmSync(tmp, { recursive: true }); }
  });
  test("a link that leads nowhere has nothing to hide, until something is there", () => {
    link(".env", "config/dev.txt");
    expect(walk()).toEqual({ hide: [], back: [], list: [] });
    plant("config/dev.txt");
    expect(walk()).toEqual({ hide: ["config/dev.txt"], back: [], list: ["config/dev.txt"] });
  });
});

describe("what doesn't", () => {
  const nothing = (to: string, by = "a.pem"): void => {
    symlinkSync(to, at(by));
    expect(walk(), `${by} to ${to}`).toEqual({ hide: [], back: [], list: [] });
    rmSync(at(by));
  };
  test("the workspace, the home and what holds them", () => { for (const to of [".", "..", ws, home, base, "/"]) nothing(to); });
  test("a device, and the session's temp folder", () => { for (const to of ["/dev/null", "/dev/zero", p.tmp]) nothing(to); });
  test("the system's programs", () => { for (const to of ["/usr", "/bin", "/usr/bin", "/usr/lib", ...MAC ? ["/System/Library"] : []]) nothing(to); });
  test("the system's certificates, wherever their files really lie; but not what a private key may lie in", async () => {
    const places = ["/etc/ssl/certs/ca-certificates.crt", "/etc/ssl/certs/ca-bundle.crt", "/etc/ssl/cert.pem", "/etc/pki/tls/certs/ca-bundle.crt", "/etc/ssl/certs",
      "/opt/homebrew/etc/ca-certificates/cert.pem", "/opt/homebrew/etc/openssl@3/cert.pem", "/usr/local/etc/openssl@3/cert.pem"].filter(f => existsSync(f));
    expect(places.length).toBeGreaterThan(0);
    for (const to of places) nothing(to);
    const bundle = places.find(f => !f.endsWith("certs"))!;
    link("ca.pem", bundle);
    // A process reads all of it, and so do programs that check whom they talk to.
    expect((await output(await sandbox(p), `wc -c < ${bundle}`)).trim()).toBe(String(readFileSync(bundle).length));
    rmSync(at("ca.pem"));
    link("ssl.pem", "/etc/ssl");
    expect(walk().hide).toEqual([realpathSync("/etc/ssl")]);
  });
  test("where a link leads that is denied only because its folder is", () => {
    plant("README.md", "vault/x", "shared/a.txt");
    link("vault/readme", "../README.md");
    link("vault/a.key", "../shared/a.txt");
    expect(walk()).toEqual({ hide: ["shared/a.txt", "vault"], back: [], list: ["shared/a.txt"] });
    // Read back by a tool, its links count for that run alone: the agent's README stays open.
    expect(walk(["vault"])).toMatchObject({ list: ["shared/a.txt"] });
    expect(open("README.md")).toBeTrue();
  });
  test("a real build folder, and what it holds", () => {
    plant("target/plain.txt", "web/node_modules/p/plain.txt", "elsewhere/plain.txt", "vault/target/x.txt");
    link("a.pem", "target/plain.txt");
    link("b.pem", "web/node_modules/p");
    link("c.pem", "target");
    link("app/target", "../elsewhere"); // not a real one
    link("d.pem", "app/target/plain.txt");
    expect(walk()).toEqual({ hide: ["elsewhere/plain.txt", "vault"], back: [], list: ["elsewhere/plain.txt"] });
    expect(["target/plain.txt", "web/node_modules/p/plain.txt", "elsewhere/plain.txt"].map(f => open(f))).toEqual([true, true, false]);
  });
});

describe("what is on it stays hidden", () => {
  const FILES = ["config/dev.txt", "plain.txt"], ONLY_PLAIN = "TEXT plain.txt\nend\n";
  beforeEach(() => {
    plant(...FILES, "other.txt");
    link(".env", "middle");
    link("middle", "config/dev.txt");
  });
  const isHidden = async (): Promise<void> => {
    expect(await seen(FILES)).toBe(ONLY_PLAIN);
    expect(open("config/dev.txt")).toBeFalse();
  };
  test("when a process removes the link", async () => {
    expect(await output(await sandbox(p), "rm .env middle; ls -A; cat config/dev.txt 2>/dev/null; echo end")).not.toMatch(/\.env|middle|TEXT/);
    expect(existsSync(at(".env"))).toBeFalse();
    await isHidden();
  });
  test("when the link gets another name, leads elsewhere, or its folder is closed", async () => {
    walk();
    renameSync(at(".env"), at("env-old"));
    await isHidden();
    rmSync(at("env-old"));
    link(".env", "other.txt");
    await isHidden();
    expect(open("other.txt")).toBeFalse();
    mkdirSync(at("shut"));
    renameSync(at(".env"), at("shut/.env"));
    chmodSync(at("shut"), 0);
    try { await isHidden(); }
    finally { chmodSync(at("shut"), 0o700); }
  });
  test("and so does what is put in the place of a link on the way", async () => {
    walk();
    rmSync(at(".env"));
    rmSync(at("middle"));
    plant("middle");
    expect(await seen(["middle", "plain.txt"])).toBe(ONLY_PLAIN);
    rmSync(at("middle"));
    link("middle", "other.txt");
    expect(await seen(["middle", "other.txt", "plain.txt"])).toBe(ONLY_PLAIN);
    expect(open("other.txt")).toBeFalse();
  });
  test("another session starts with an empty list", () => {
    walk();
    rmSync(at(".env"));
    p = sessionPolicy(ws, dir(base, "t"), home, []);
    expect(walk()).toEqual({ hide: [], back: [], list: [] });
  });
  test("what is gone, or lay where a file is now, hides nothing", () => {
    walk();
    rmSync(at(".env"));
    rmSync(at("config"), { recursive: true });
    expect(walk().hide).toEqual([]);
    plant("config");
    expect(walk().hide).toEqual([]);
  });
  test("one outside the workspace whose folder was closed is hidden with that folder", () => {
    const far = file(join(base, "far/deep/a.txt"));
    link("x.key", far);
    expect(walk().hide).toEqual([far, "config/dev.txt"].sort());
    rmSync(at("x.key"));
    chmodSync(join(base, "far"), 0);
    try { expect(walk().hide).toEqual([join(base, "far"), "config/dev.txt"].sort()); }
    finally { chmodSync(join(base, "far"), 0o700); }
  });
});

describe("a walk that has to refuse the run still has the whole list", () => {
  beforeEach(() => {
    plant("zz/dev.txt");
    link("zz.env/x.key", "../zz/dev.txt"); // looked at last
  });
  test("with more deny-listed files than the sandbox can hide", () => {
    for (let i = 0; i <= MAX_HIDDEN_FILES; i++) writeFileSync(at(`c${i}.pem`), "");
    expect(refusal()).toMatch(/more than 2000 files on the deny list.*nothing runs/);
    expect(list()).toEqual(["zz/dev.txt"]);
    expect([open("zz/dev.txt"), open("c1.pem")]).toEqual([false, false]);
    expect(refusal()).toContain("more than 2000");
  });
  test("with too many files that links led to earlier, which says what helps", () => {
    for (let i = 0; i <= MAX_HIDDEN_FILES; i++) { writeFileSync(at(`f${i}.txt`), ""); symlinkSync(`f${i}.txt`, at(`l${i}.key`)); }
    expect(refusal()).not.toContain("start JHarness again");
    for (let i = 0; i <= MAX_HIDDEN_FILES; i++) rmSync(at(`l${i}.key`));
    expect(refusal()).toMatch(/2001 of them are hidden because a deny-listed link led to them earlier in this session: if the links are gone, start JHarness again$/);
  });
  test("with a listing that stops half-way", () => {
    plant("a/in");
    const names = (d: string): string[] => {
      const all = readdirSync(d);
      if (all.includes("in")) throw new Error("Input/output error");
      return all;
    };
    expect(() => atOnce(workspaceHides(p, [], [], [], names))).toThrow(/Input\/output error.*nothing runs/);
    expect(list()).toEqual(["zz/dev.txt"]);
  });
  test("with a folder that can't be opened, which only hides that folder", () => {
    plant("a/b.txt");
    chmodSync(at("a"), 0);
    try { expect(walk()).toEqual({ hide: ["a", "zz/dev.txt"], back: [], list: ["zz/dev.txt"] }); }
    finally { chmodSync(at("a"), 0o700); }
  });
  test("a folder that became a link or a file since it was listed is no reason to refuse", () => {
    plant("a/b.txt", "c/d.txt", "secret.txt");
    const names = (d: string): ReturnType<typeof readdirSync> => {
      const all = readdirSync(d, { withFileTypes: true });
      if (existsSync(at("a/b.txt"))) {
        for (const x of ["a", "c"]) rmSync(at(x), { recursive: true });
        plant("c");
        link("a", "zz");
      }
      return all as never;
    };
    expect(short(atOnce(workspaceHides(p, [], [], [], names as never)).hide)).toEqual(["zz/dev.txt"]);
  });
});

describe("a search for links only", () => {
  test("finds what a process's walk finds, without asking about each file", () => {
    plant("config/dev.txt", "vault/x", "a.pem");
    link(".env", "middle");
    link("middle", "config/dev.txt");
    link("vault/b.key", "../plain.txt");
    plant("plain.txt");
    const asked = spyOn(DenyList.prototype, "deniedEntry");
    try {
      expect(atOnce(findLinks(p))).toBeNull();
      expect(asked.mock.calls.map(c => c[0]).filter(f => ["a.pem", "plain.txt", "config/dev.txt", "vault/x"].includes(f))).toEqual([]);
    } finally { asked.mockRestore(); }
    const found = list();
    p = sessionPolicy(ws, p.tmp, home, ["vault"]);
    walk();
    expect(found).toEqual(list());
    expect(found).toEqual(["config/dev.txt", "middle", "plain.txt"]);
  });
  const long = "bcdefghi".repeat(20), SLOW = Array.from({ length: 30 }, (_, i) => "a/" + "{?,*,/}".repeat(60) + `{\u00e9,z}${i}/**`);
  /** What the search ends in, and how often it paused. */
  const search = (): { missed: string | null; pauses: number } => {
    const work = findLinks(p);
    for (let pauses = 0, step = work.next(); ; step = work.next(), pauses++) if (step.done) return { missed: step.value, pauses };
  };
  const TOO_LONG = "files.deny in the project's .jharness/settings.json takes too long to match";
  test("gives a project's slow globs so much time and no more, and asks all others about everything, whatever the project lists", () => {
    for (let i = 0; i < 1000; i++) mkdirSync(at(`a/${long}${i}`), { recursive: true });
    // On all sides of the slow folder, whatever order the disk has.
    const files = Array.from({ length: 20 }, (_, i) => `k${i}/dev.txt`);
    for (const f of files) {
      plant(f);
      link(dirname(f) + "/.env", "dev.txt");
    }
    for (const theirs of [SLOW, [...SLOW, ".env", "*.key"]]) {
      p = sessionPolicy(ws, p.tmp, home, theirs, undefined, theirs);
      const { missed, pauses } = search();
      expect(missed).toBe(TOO_LONG);
      expect(pauses).toBeGreaterThan(20);
      expect(list()).toEqual([...files].sort());
    }
  });
  // Links to a folder above a hidden one: whether they count hangs on what the globs say of the link's folders with case kept, which the project's are asked too.
  test("gives a project's slow globs no more time for links that lead to a folder above", () => {
    plant("k/dev.txt");
    link("k/.env", "dev.txt");
    for (let i = 0; i < 400; i++) link(`a/${long}/.ENV/d${i}/x.key`, "../../..");
    p = sessionPolicy(ws, p.tmp, home, SLOW, undefined, SLOW);
    const asked = spyOn(DenyList.prototype, "denied");
    try {
      expect(search().missed).toBe(TOO_LONG);
      expect(asked.mock.contexts.filter(d => (d as DenyList).globs.includes(SLOW[0]!)).length).toBeLessThan(390);
    } finally { asked.mockRestore(); }
    expect(list(), "with nothing said of the folders, the user's list alone decides").toEqual(["a", "k/dev.txt"]);
  });
  test("lets the user's own slow globs take none of the project's time", () => {
    for (let i = 0; i < 200; i++) mkdirSync(at(`a/${long}${i}`), { recursive: true });
    plant("dev.txt");
    link("k/mine.log", "../dev.txt");
    p = sessionPolicy(ws, p.tmp, home, [...SLOW, "*.log"], undefined, ["*.log"]);
    expect(search().missed).toBeNull();
    expect(list()).toEqual(["dev.txt"]);
  });
  test("counts a project's globs as a process's walk does: for a link in a folder that the user's deny, and for a build folder", () => {
    plant("a.txt", "b.txt", "target/c.txt", "vault/x");
    link("vault/a.mine", "../a.txt");
    link("vault/readme", "../b.txt");
    link("c.pem", "target/c.txt");
    const theirs = ["*.mine", "target"], policy = (): Policy => sessionPolicy(ws, p.tmp, home, ["vault", ...theirs], undefined, theirs);
    p = policy();
    expect(search().missed).toBeNull();
    const found = list();
    p = policy();
    walk();
    expect([found, list()]).toEqual([["a.txt", "target/c.txt"], ["a.txt", "target/c.txt"]]);
  });
  test("asks nothing about where the links lead, and pauses after each", () => {
    for (let i = 0; i < 100; i++) {
      plant(`a/${long}${i}`);
      link(`l${i}.key`, `a/${long}${i}`);
    }
    p = sessionPolicy(ws, p.tmp, home, SLOW, undefined, SLOW);
    const asked = spyOn(DenyList.prototype, "denied");
    try {
      expect(search().pauses).toBeGreaterThan(200);
      expect(asked.mock.calls.filter(c => c[0].startsWith("a/"))).toEqual([]);
    } finally { asked.mockRestore(); }
    expect(list()).toHaveLength(100);
  });
  test.if(!MAC)("pauses in a folder whose name isn't text", () => {
    const odd = Buffer.concat([Buffer.from(ws + "/"), Buffer.from([0x66, 0xff])]);
    mkdirSync(odd);
    for (let i = 0; i < 300; i++) writeFileSync(Buffer.concat([odd, Buffer.from(`/${i}`)]), "");
    expect(search().pauses).toBeGreaterThan(300);
  });
});

describe("a tool's reads", () => {
  test("give back a file that only a link hides, read-only", async () => {
    plant("config/dev.txt", "config/more.txt", "keysdir/in.txt", "keysdir/other.txt");
    link(".env", "config/dev.txt");
    link("x.key", "keysdir");
    expect(walk(["config/dev.txt", "keysdir/in.txt"])).toMatchObject({ hide: ["keysdir"], back: ["config/dev.txt", "keysdir/in.txt"] });
    const box = await sandbox(p), reads = { home: [], workspace: ["config/dev.txt", "keysdir/in.txt"], deniedFiles: false };
    expect(await output(box, "cat config/dev.txt keysdir/in.txt keysdir/other.txt 2>/dev/null; for f in config/dev.txt keysdir/in.txt; do echo x > $f; rm -f $f; done 2>/dev/null; echo end",
      { grants: grants({ reads }) })).toBe("TEXT config/dev.txt\nTEXT keysdir/in.txt\nend\n");
    expect([readFileSync(at("config/dev.txt"), "utf8"), readFileSync(at("keysdir/in.txt"), "utf8")]).toEqual(["TEXT config/dev.txt\n", "TEXT keysdir/in.txt\n"]);
    // The next run without them, and the agent, see neither.
    expect(await seen(["config/dev.txt", "keysdir/in.txt"])).toBe("end\n");
    expect(open("config/dev.txt")).toBeFalse();
    // git reads all of them, as it does the deny list's.
    expect(await output(box, "cat config/dev.txt", { grants: grants({ reads: DENIED_FILES }) })).toBe("TEXT config/dev.txt\n");
  });
  test("give back a whole folder as they say it, and nothing that the home hides", () => {
    plant("keysdir/in.txt", "keysdir/.env", "keysdir/vault/a");
    link("x.key", "keysdir");
    expect(walk(["keysdir/in.txt", "nothing"]).back).toEqual(["keysdir/in.txt"]);
    expect(walk(["keysdir"])).toMatchObject({ hide: [], back: ["keysdir", "keysdir/.env", "keysdir/vault"] });
    // A name counts for all below it, as for a folder that the deny list names; a path only for itself, so what is denied in it stays hidden.
    plant("a/keys/in.txt", "a/keys/.env");
    link("y.key", "a/keys");
    expect(walk(["a/keys"])).toMatchObject({ back: ["a/keys"], hide: ["a/keys/.env", "keysdir", "keysdir/.env", "keysdir/vault"] });
    p = { ...sessionPolicy(home, p.tmp, home, []), linked: p.linked };
    const aws = file(join(home, ".aws/credentials")), l = join(home, "y.key");
    symlinkSync(aws, l);
    expect(deniedInWorkspace(p, [".aws/credentials"]).readOnly).toEqual([]);
  });
});
