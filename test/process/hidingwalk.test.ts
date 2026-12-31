// What the walk that hides deny-listed files does at the edges: names that aren't text, folders that change or can't be read while it runs, its limit, its
// pauses. What it hides by the globs is in workspacehides.test.ts, and where links lead in linkedfiles.test.ts.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, type Dirent, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { atOnce } from "../../src/events/slices.ts";
import * as RealPath from "../../src/events/realpath.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { MAX_HIDDEN_FILES, sessionPolicy, type Policy } from "../../src/process/policy.ts";
import { findLinks, workspaceHides, type Listed } from "../../src/process/workspacehides.ts";
import { LinkedFiles } from "../../src/security/linkedfiles.ts";
import { mkfifo } from "../support/files.ts";
import { cleanUp, dir, file, goesAfterTheTest } from "../support/help.ts";
import { LINUX, outsideTmp } from "../support/sandbox.ts";

afterEach(cleanUp);
setDefaultTimeout(60_000);

let base: string, home: string, ws: string, p: Policy;
const session = (deny: string[], project: string[] = []): Policy => sessionPolicy(ws, dir(base, "t"), home, [...deny, ...project], undefined, project);
beforeEach(() => {
  base = outsideTmp();
  home = dir(base, "home");
  ws = dir(home, "src/ws");
  p = session(["vault"]);
});
const at = (rel: string): string => join(ws, rel);
const plant = (...files: string[]): void => { for (const f of files) file(at(f)); };
const link = (rel: string, to: string): void => { mkdirSync(dirname(at(rel)), { recursive: true }); symlinkSync(to, at(rel)); };
/** A path whose last name isn't valid text: `name` has a byte 0xff for each `?`. */
const odd = (folder: string, name: string): Buffer => Buffer.concat([Buffer.from(folder + "/"), Buffer.from(name.replaceAll("?", "\xff"), "latin1")]);
const short = (paths: readonly string[]): string[] => paths.map(x => x.startsWith(ws + "/") ? x.slice(ws.length + 1) : x).sort();
type Names = (dir: string) => readonly Listed[];
const listing = (d: string): Dirent[] => readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1);
interface Found { readonly hide: string[]; readonly back: string[]; readonly list: string[] }
const walk = ({ names = listing, reads = [], of = p }: { names?: Names; reads?: string[]; of?: Policy } = {}): Found => {
  const { hide, readOnly } = atOnce(workspaceHides(of, reads, of.hidden, [], names));
  return { hide: short(hide), back: short(readOnly), list: list() };
};
const list = (): string[] => short(p.linked.all().map(l => l.path));
const refusal = (o: Parameters<typeof walk>[0] = {}): string => {
  try { walk(o); }
  catch (e) {
    expect(e).toBeInstanceOf(OperationException);
    return (e as Error).message;
  }
  throw new Error("the walk refused nothing");
};
/** While nobody may do with the folders what `mode` leaves out. */
const closed = (mode: number, folders: string[], call: () => void): void => {
  for (const d of folders) chmodSync(d, mode);
  try { call(); }
  finally { for (const d of folders) chmodSync(d, 0o700); }
};
const NOTHING: Found = { hide: [], back: [], list: [] };

describe.if(LINUX)("a name that isn't valid text", () => {
  test("hides the folder it is in only for itself, and the others there are decided one by one", () => {
    plant("d/ok.txt", "d/x.pem");
    writeFileSync(odd(at("d"), "a?.txt"), "");
    expect(walk()).toEqual({ ...NOTHING, hide: ["d/x.pem"] });
    writeFileSync(odd(at("d"), "a?.pem"), "");
    expect(walk().hide).toContain("d");
  });
  test("in a folder that is hidden as a whole hides nothing more", () => {
    plant("vault/x");
    writeFileSync(odd(at("vault"), "a?.pem"), "");
    expect(walk()).toEqual({ ...NOTHING, hide: ["vault"] });
  });
  test("of a folder counts for what a glob says of the path below it", () => {
    p = session(["d/*/in.txt"]);
    mkdirSync(odd(dir(at("d")), "a?"));
    writeFileSync(odd(at("d"), "a?/out.txt"), "");
    expect(walk()).toEqual(NOTHING);
    writeFileSync(odd(at("d"), "a?/in.txt"), "");
    expect(walk().hide).toEqual(["d"]);
  });
  test("of a folder that nobody can look into hides the folder it is in", () => {
    const shut = odd(dir(at("d")), "a?");
    mkdirSync(shut);
    chmodSync(shut, 0);
    try { expect(walk().hide).toEqual(["d"]); }
    finally { chmodSync(shut, 0o700); }
  });
  test("of a denied folder counts nothing for where its links lead, unless a glob names them too", () => {
    plant("README.md", "secret.txt");
    p = session(["odd*/**"]);
    mkdirSync(odd(dir(at("d")), "odd?"));
    symlinkSync("../../README.md", odd(at("d"), "odd?/readme"));
    symlinkSync("../../secret.txt", odd(at("d"), "odd?/x.key"));
    expect(walk()).toEqual({ hide: ["d", "secret.txt"], back: [], list: ["secret.txt"] });
  });
  test("of a link counts nothing in a denied folder either, unless a glob names it too", () => {
    plant("README.md", "secret.txt", "vault/in/x");
    p = session(["vault/**"]);
    symlinkSync("../../README.md", odd(at("vault/in"), "a?"));
    symlinkSync("../../secret.txt", odd(at("vault/in"), "b?.key"));
    expect(walk()).toEqual({ hide: ["secret.txt", "vault"], back: [], list: ["secret.txt"] });
  });
  test("of a link that leads to what every run needs, or into the denied folder that it is in, hides nothing", () => {
    symlinkSync("..", odd(dir(at("d")), "a?.pem"));
    symlinkSync("/dev/null", odd(at("d"), "b?.pem"));
    expect(walk()).toEqual(NOTHING);
    plant("k/vault/in/x");
    for (const [i, to] of [".", "..", "../..", "../../.."].entries()) symlinkSync(to, odd(at("k/vault/in"), `${i}?.pem`));
    expect(walk()).toEqual({ ...NOTHING, hide: ["k/vault"] });
  });
  test("of where a link leads refuses the run, and the rest is still looked at", () => {
    plant("d/secret.txt", "e/secret.txt");
    writeFileSync(odd(base, "s?"), "");
    // By a name that is text, and by one that isn't.
    symlinkSync(odd(base, "s?"), at("a.pem"));
    link("b.pem", "d/secret.txt");
    expect(refusal()).toMatch(/s\ufffd is where the deny-listed link a\.pem leads, and its name isn't valid Unicode/);
    expect(list()).toEqual(["d/secret.txt"]);
    rmSync(at("a.pem"));
    symlinkSync(odd(base, "s?"), odd(at("e"), "a?.pem"));
    link("e/b.pem", "secret.txt");
    expect(refusal()).toMatch(/is where the deny-listed link e\/a\ufffd\.pem leads/);
    expect(list()).toEqual(["d/secret.txt", "e/secret.txt"]);
  });
});

// As macOS keeps names for itself; here for the test's own temp folder.
test("a place that can't be compared refuses the run in its own words, whatever the link is named", () => {
  p = { ...p, tmp: "/.vol/1/2" };
  RealPath.forTests({ top: "/", volume: "/no-volume", same: () => false, key: () => null });
  try {
    plant("a.txt");
    link("d/x.key", "../a.txt");
    const says = "the OS sandbox can't hide or open /.vol/1/2: ";
    expect(() => walk()).toThrow(says);
    if (!LINUX) return;
    rmSync(at("d/x.key"));
    mkdirSync(odd(at("d"), "a?"));
    symlinkSync("../../a.txt", odd(at("d"), "a?/x.key"));
    expect(refusal()).toStartWith(says);
  } finally { RealPath.forTests(null); }
});

describe("where a denied link leads", () => {
  test("is found by the path that the link says, from the top of the disk too", () => {
    plant("other.txt");
    link("etc", "other.txt");
    link("x.key", "/etc");
    const { list } = walk();
    expect(list).toContain("/etc");
    expect(list.filter(f => !f.endsWith("/etc"))).toEqual([]);
    expect(list).not.toContain("etc");
  });
  test("doesn't put a link on the way on the list that lies in a build folder", () => {
    plant("secret.txt", "target/a.txt");
    link("target/way", "../secret.txt");
    link("x.key", "target/way");
    expect(walk()).toEqual({ hide: ["secret.txt"], back: [], list: ["secret.txt"] });
  });
  test.if(LINUX)("goes through a link whose name isn't valid text, and no other file is taken for that one", () => {
    plant("ok.txt");
    symlinkSync("ok.txt", odd(ws, "m?"));
    symlinkSync(odd(".", "m?"), at("x.key"));
    // Bun shows that link's name as this one's.
    plant("m\ufffd");
    expect(walk()).toEqual({ hide: ["ok.txt"], back: [], list: ["ok.txt"] });
  });
  test("is read back by a tool's globs, but for the links in it, also those that can't be followed", () => {
    plant("docs/real.md", "shut/x.md");
    link("docs/a.md", "nowhere");
    link("docs/b.md", "../shut/x.md");
    link("docs/c.md", "real.md");
    link("l.key", "docs");
    closed(0, [at("shut")], () => { expect(walk({ reads: ["docs/*.md"] })).toEqual({ hide: ["docs", "shut"], back: ["docs/real.md"], list: ["docs"] }); });
  });
  test("counts for a pipe as for a file", () => {
    mkfifo(at("pipe"));
    link("x.key", "pipe");
    expect(walk().hide).toEqual(["pipe"]);
  });
  test.if(LINUX)("is no secret where the system keeps its libraries", () => {
    const places = ["/lib", "/lib64", "/usr/lib64", "/usr/lib/x86_64-linux-gnu", "/usr/lib/aarch64-linux-gnu", "/nix/store",
      // And what Debian, Fedora and SUSE have for certificates beside /etc/ssl.
      "/etc/ca-certificates", "/etc/pki/ca-trust", "/usr/share/pki", "/var/lib/ca-certificates"].filter(f => existsSync(f));
    expect(places.length).toBeGreaterThan(1);
    for (const [i, to] of places.entries()) link(`l${i}.key`, to);
    expect(walk()).toEqual(NOTHING);
  });
  // By the calls of the agent it is asked in test/host/denyanycase.test.ts.
  test("may be the folder that holds the denied one only when another case of a glob names that, and never the denied one or what it holds", () => {
    const leads = (deny: string[], rel: string, to: string, project: string[] = []): string[] => {
      rmSync(at("a"), { recursive: true, force: true });
      plant("a/open.txt", "a/other/b.txt");
      link(rel, to);
      p = session(deny, project);
      const { list } = walk();
      p = session(deny, project);
      expect(atOnce(findLinks(p))).toBeNull();
      expect(short(p.linked.all().map(l => l.path)), `a search for links only, ${rel}`).toEqual(list);
      return list;
    };
    for (const name of ["vault", "x.key"]) expect(leads(["vault"], `a/Vault/${name}`, ".."), name).toEqual(["a"]);
    expect(leads([], "a/Vault/vault", "..", ["vault"]), "a project's glob").toEqual(["a"]);
    for (const rel of ["a/vault/x.key", "a/.ENV/X.PEM"]) expect(leads(["vault"], rel, ".."), rel).toEqual([]);
    for (const folder of ["vault", "Vault"]) {
      expect(leads(["vault"], `a/${folder}/in/x.key`, "."), folder).toEqual([]);
      expect(leads(["vault"], `a/${folder}/in/x.key`, ".."), folder).toEqual([]);
      expect(leads(["vault"], `a/${folder}/in/x.key`, "../../other"), folder).toEqual(["a/other"]);
    }
  });
  test("stays hidden when a build folder is made there, and what is put there may be a link to what every run needs", () => {
    plant("web/target", "config/dev.txt");
    link("x.key", "web/target");
    link("y.key", "middle");
    link("middle", "config/dev.txt");
    expect(walk().list).toEqual(["config/dev.txt", "middle", "web/target"]);
    for (const f of ["x.key", "y.key", "web/target", "middle"]) rmSync(at(f));
    plant("web/target/a.txt");
    link("middle", ".");
    expect(walk()).toEqual({ hide: ["config/dev.txt", "web/target"], back: [], list: ["config/dev.txt", "middle", "web/target"] });
  });
  test("refuses the run when only a folder that every run needs could be hidden in its place", () => {
    symlinkSync(file(join(p.tmp, "in/a.txt")), at("x.key"));
    expect(walk().list).toEqual([join(p.tmp, "in/a.txt")]);
    closed(0, [p.tmp], () => {
      expect(refusal()).toStartWith(`cannot look into ${p.tmp} for a file that is hidden from processes, and the OS sandbox can't hide that folder itself, so nothing runs.`);
    });
    expect(walk().hide).toEqual([join(p.tmp, "in/a.txt")]);
  });
});

describe("what is left alone", () => {
  test("a .git that is a file, which git reads, also when a glob names it", () => {
    p = session([".git"]);
    plant(".git", "sub/.git/config");
    expect(walk()).toEqual(NOTHING);
  });
  test("the links in a build folder that a glob names", () => {
    p = session(["target"]);
    plant("target/a.txt", "b.txt");
    link("target/x.key", "../b.txt");
    expect(walk()).toEqual({ ...NOTHING, hide: ["target"] });
  });
});

describe("a listing", () => {
  /** An entry as a file system gives it that doesn't say what its entries are. */
  const unsaid: Names = d => listing(d).map(({ name }) => {
    const no = (): boolean => false;
    return { name, isFile: no, isDirectory: no, isSymbolicLink: no } as unknown as Listed;
  });
  test("that doesn't say what the entries are hides the same", () => {
    plant("a/b/x.pem", "a/b/y.txt", "vault/z", "secret.txt");
    link("a/l.key", "../secret.txt");
    const said = walk();
    expect(said).toEqual({ hide: ["a/b/x.pem", "secret.txt", "vault"], back: [], list: ["secret.txt"] });
    expect(walk({ names: unsaid })).toEqual(said);
    expect(walk({ names: d => listing(d).map(e => e.name) })).toEqual(said);
  });
  test("with a name that is gone by now is nothing to refuse or hide for", () => {
    plant("a/x.txt");
    expect(walk({ names: d => [...listing(d), "gone.pem", "gone"] })).toEqual(NOTHING);
  });
  test("of a folder whose entries can't be looked at hides the folder for a denied one, and for none else", () => {
    plant("d/a.txt", "e/a.pem", "f/target/a.txt", "vault/shut/a.txt");
    closed(0o400, ["d", "e", "f", "vault/shut"].map(at), () => { expect(walk().hide).toEqual(["e", "f", "vault"]); });
  });
  test("of a folder in a hidden one that can't be opened hides nothing more", () => {
    plant("vault/shut/a.txt");
    closed(0, [at("vault/shut")], () => { expect(walk()).toEqual({ ...NOTHING, hide: ["vault"] }); });
  });
  test.if(LINUX)("is that of the folder that was opened, though a link had its place meanwhile", () => {
    plant("a/x.pem", "other/plain.txt");
    let swapped = 0;
    const names: Names = d => {
      if (realpathSync(d) !== at("a")) return listing(d);
      swapped++;
      renameSync(at("a"), at("was"));
      link("a", "other");
      try { return listing(d); }
      finally {
        rmSync(at("a"));
        renameSync(at("was"), at("a"));
      }
    };
    expect(walk({ names }).hide).toEqual(["a/x.pem"]);
    expect(swapped).toBe(1);
  });
  /** Lists `a`, and puts a link to `to` in its place then. */
  const replaced = (to: string): Names => d => {
    const all = listing(d);
    if (!all.some(e => e.name === "x.pem") || existsSync(at("was"))) return all;
    renameSync(at("a"), at("was"));
    symlinkSync(to, at("a"));
    return all;
  };
  test("of a folder that a link took the place of hides where the file is now, unless no process sees that place", () => {
    const seen = file(join(base, "far/x.pem"));
    plant("a/x.pem");
    expect(walk({ names: replaced(dirname(seen)) }).hide).toEqual([seen]);
    rmSync(at("a"));
    renameSync(at("was"), at("a"));
    const unseen = realpathSync(mkdtempSync("/tmp/jh-hiding-"));
    goesAfterTheTest(unseen);
    file(join(unseen, "x.pem"));
    expect(walk({ names: replaced(unseen) }).hide).toEqual(LINUX ? [] : [join(unseen, "x.pem")]);
  });
  test("of the workspace is refused when a link or a file has its place", () => {
    renameSync(ws, join(home, "was"));
    symlinkSync(join(home, "was"), ws);
    expect(refusal()).toMatch(/^cannot list .*, and the OS sandbox can't hide the workspace itself, so nothing runs/);
    rmSync(ws);
    file(ws);
    expect(refusal()).toMatch(/can't hide the workspace itself/);
  });
});

describe("how much is hidden", () => {
  test("may be as much as the sandbox takes, what is read back with it, and no more", () => {
    const back = 700;
    for (let i = 0; i < MAX_HIDDEN_FILES - back; i++) plant(`f${i}.pem`);
    for (let i = 0; i < back; i++) plant(`back/f${i}.pem`);
    const { hide, back: given } = walk({ reads: ["back/*.pem"] });
    expect([hide.length, given.length]).toEqual([MAX_HIDDEN_FILES - back, back]);
    plant("one.pem");
    expect(refusal({ reads: ["back/*.pem"] })).toContain("more than 2000 files on the deny list");
  });
  test("is as much in a run however long a project's globs take, which only the search for links cuts short", () => {
    // Far longer than a search for links gives them.
    const slow = Array.from({ length: 30 }, (_, i) => "a/" + "{?,*,/}".repeat(60) + `{\u00e9,z}${i}/**`), long = "bcdefghi".repeat(20);
    p = session([], [...slow, "*.mine"]);
    for (let i = 0; i < 400; i++) mkdirSync(at(`a/${long}${i}`), { recursive: true });
    const theirs = Array.from({ length: 10 }, (_, i) => `k${i}/x.mine`);
    plant(...theirs);
    expect(atOnce(findLinks(p))).toContain("takes too long to match");
    expect(walk().hide).toEqual(expect.arrayContaining(theirs));
  });
});

describe("a search for links says what it missed", () => {
  test("where the workspace can't be listed", () => {
    closed(0, [ws], () => { expect(atOnce(findLinks(p))).toMatch(/^cannot list .* for its deny-listed files/); });
  });
  test("and nothing when all were found, though they are too many for a run", () => {
    for (let i = 0; i <= MAX_HIDDEN_FILES; i++) { plant(`f${i}.txt`); link(`l${i}.key`, `f${i}.txt`); }
    expect(atOnce(findLinks(p))).toBeNull();
    expect(list()).toHaveLength(MAX_HIDDEN_FILES + 1);
    expect(refusal()).toContain("more than 2000 files");
  });
  test("and takes no error of its own for a refusal", () => {
    const linked = new LinkedFiles();
    linked.all = () => { throw new TypeError("a mistake"); };
    expect(() => atOnce(findLinks({ ...p, linked }))).toThrow(new TypeError("a mistake"));
  });
});

describe("the walk pauses", () => {
  const pauses = (reads: string[] = [], names: Names = listing): number => {
    const work = workspaceHides(p, reads, p.hidden, [], names);
    for (let n = 0; ; n++) if (work.next().done) return n;
  };
  // Too seldom holds the prompt up, and a pause costs more than most entries.
  test("once for every 64 entries, and for every 64 files that links lead to or a tool reads", () => {
    for (let i = 0; i < 640; i++) plant(`f${i}.txt`);
    expect(pauses()).toBe(10);
    expect(pauses(["*.txt"])).toBe(20);
    expect(pauses(["*.log"])).toBe(10);
    for (let i = 0; i < 640; i++) link(`l${i}.key`, `f${i}.txt`);
    expect(pauses()).toBe(30);
  });
  test("for each glob of a long list, once, where a link in a denied folder is asked about by each", () => {
    const globs = Array.from({ length: 500 }, (_, i) => `no${i}`), nameOnly: Names = d => listing(d).map(e => e.name);
    p = session(["vault", ...globs]);
    plant("vault/x", "a.txt");
    link("b", "a.txt");
    expect(pauses()).toBe(0);
    link("vault/l", "../a.txt");
    const one = pauses();
    expect(one).toBeGreaterThan(500);
    link("vault/m", "../a.txt");
    expect([pauses(), pauses([], nameOnly)]).toEqual([one, one]);
  });
});
