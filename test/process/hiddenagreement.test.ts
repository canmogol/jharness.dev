// Spec 253: every place that keeps files from the agent is asked about the same files: links, build folders, nested repositories and other spellings among them.
// Where two places differ, the row says why. agreed.test.ts does the same for the ways to write a deny glob.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, linkSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import type { Policy } from "../../src/process/policy.ts";
import { DenyList } from "../../src/security/denylist.ts";
import { LinkedFiles } from "../../src/security/linkedfiles.ts";
import { Fixture } from "../support/fixture.ts";
import { sh as git } from "../support/git.ts";
import { cleanUp } from "../support/help.ts";
import { output, policyOf, sandbox, type Box } from "../support/sandbox.ts";

afterEach(cleanUp);
setDefaultTimeout(60_000);

/**
 * The places, a letter each: `c`alls by name, `r`esults (what listings, searches, git output and events may name), `p`rocesses, rg (`g`) and the search without it
 * (`j`) before their results are filtered, `s`how, git's.
 */
const EVERYWHERE = "crpgjs", NOWHERE = "";
const DOTFILE = "both searches leave names out that start with a dot", NO_LINKS = "a search doesn't follow a link",
  BUILD = "a search from above a build folder leaves its deny-listed files out (D-251)",
  DIALECT = "rg reads the glob in a way of its own; the filter of the results drops it (D-255)",
  LINKED = "only a deny-listed link hides it: a search by itself doesn't know that, and the filter of its results drops the file (spec 254)";
type Row = readonly [path: string, shows: string, why?: string];
const DENY = ["a/vault", "x/**", "donn\u00e9es", "vault"];
const ROWS: readonly Row[] = [
  [".env", NOWHERE],
  ["README.md", EVERYWHERE],
  ["a/vault/f.txt", NOWHERE],
  ["b/a/vault2/f.txt", EVERYWHERE],
  ["b/x/f.txt", "g", DIALECT],
  ["certs/prod.key", NOWHERE],
  ["certs/readme.txt", EVERYWHERE],
  ["certs/t.key", "p", "a link into a build folder hides nothing from processes, as what lies there is open to all, and is denied itself (spec 254)"],
  ["cfg/dev.txt", "gj", LINKED],
  ["cfg/id_rsa_x", NOWHERE],
  ["donne\u0301es/f.txt", NOWHERE],
  ["folder.pem/in.txt", NOWHERE],
  ["hard.txt", EVERYWHERE],
  ["keysdir/in.txt", "gj", LINKED],
  ["lnk/plainb.txt", "crp", "searches and git know the file by its own path"],
  ["lnk/s.key", "p", "a path through a link counts as outside the build folder (D-251)"],
  ["nested/.git/config", "p", "processes need git's own data (D-213)"],
  ["nested/src.txt", EVERYWHERE],
  ["node_modules/p/.env", "crps", DOTFILE + "; " + BUILD],
  ["node_modules/p/k.pem", "crps", BUILD],
  ["plain.txt", EVERYWHERE],
  ["pub.txt", "crps", NO_LINKS],
  ["server.key", NOWHERE],
  ["store/current", NOWHERE],
  ["store/v3.txt", "gj", LINKED],
  ["sub/.env", NOWHERE],
  ["sub/../.env", NOWHERE],
  ["sub/target/z.key", "crps", BUILD],
  ["target/classes/app.key", "crps", BUILD],
  ["target/plainb.txt", EVERYWHERE],
  ["target/s.key", "crps", BUILD],
  ["up.pem/plain.txt", "p", "a link to the workspace or above it hides nothing from processes, and is denied itself (spec 253)"],
  ["vault/f.txt", NOWHERE],
  ["vault/readme", NOWHERE],
  ["x/f.txt", NOWHERE],
];
/** Names that differ only in case from one above: files of their own where the disk keeps case. */
const KEEPS_CASE: readonly Row[] = [
  [".ENV", NOWHERE],
  ["B/x/f.txt", "g", DIALECT],
  ["DONN\u00c9ES/f.txt", "g", "rg folds the case of ASCII letters only; the filter of the results drops it (spec 256)"],
  ["SERVER.KEY", NOWHERE],
  ["TARGET/s.key", NOWHERE],
  ["Target/plainb.txt", EVERYWHERE],
  ["Target/s.key", NOWHERE],
  ["Vault/f.txt", NOWHERE],
  ["X/f.txt", NOWHERE],
];
const IGNORES_CASE: readonly Row[] = [["TARGET/s.key", "p", "another spelling counts as outside the build folder (D-251)"]];

let fx: Fixture, rows: readonly Row[], linked: LinkedFiles;
beforeEach(async () => {
  linked = new LinkedFiles();
  fx = await Fixture.create({ policy: { deny: DENY, linked } });
  const keepsCase = !existsSync(fx.tmp + "/WS"), plant = (path: string): string => fx.write(path, `MARK ${path}\n`), link = (path: string, to: string): void => symlinkSync(to, fx.path(path));
  rows = [...ROWS, ...keepsCase ? KEEPS_CASE : IGNORES_CASE];
  for (const f of ["plain.txt", ".env", "sub/.env", "server.key", "a/vault/f.txt", "b/a/vault2/f.txt", "x/f.txt", "b/x/f.txt", "vault/f.txt", "store/v3.txt", "README.md",
    "keysdir/in.txt", "target/s.key", "target/plainb.txt", "target/classes/app.key", "node_modules/p/k.pem", "node_modules/p/.env", "sub/target/z.key",
    "donne\u0301es/f.txt", "nested/.git/config", "nested/src.txt", "certs/readme.txt", "cfg/dev.txt", ...keepsCase ? [".ENV", "B/x/f.txt", "DONN\u00c9ES/f.txt", "SERVER.KEY", "Target/plainb.txt", "Target/s.key", "Vault/f.txt", "X/f.txt"] : []]) plant(f);
  // A second name of a hidden file is a file of its own.
  linkSync(fx.path("server.key"), fx.path("hard.txt"));
  link("store/current", "v3.txt");
  link("certs/prod.key", "../store/current");
  link("folder.pem", "keysdir");
  link("vault/readme", "../README.md");
  link("certs/t.key", "../target/plainb.txt");
  link("lnk", "target");
  link("pub.txt", "target/s.key");
  link("cfg/id_rsa_x", "dev.txt");
  link("up.pem", ".");
  link("root.pem", "/");
});
afterEach(() => fx.close());

test("every difference has a reason, and only a difference", () => {
  for (const [path, shows, why] of rows) expect(shows === EVERYWHERE || shows === NOWHERE, path).toBe(why === undefined);
});
/** What each place says of the rows, once all of the workspace is committed. */
async function answers(fx: Fixture, all: readonly Row[], policy: Policy): Promise<string[]> {
  git(fx.root, "add", "-A", "-f");
  git(fx.root, "commit", "-q", "--no-verify", "-m", "files");
  // The first process's walk fills the list that all of them ask.
  const box = await sandbox(policy);
  await output(box, "true");
  const found = async (s: ReturnType<Fixture["walk"]>): Promise<Set<string>> => new Set((await s.grep("MARK", fx.root, { max: 1000 })).matches.map(m => m.path));
  expect(fx.search.engine).toBe("rg");
  const byRg = await found(fx.search), byWalk = await found(fx.walk()),
    shown = await fx.ok("JSON.parse(api.git({op: 'show', rev: 'HEAD'})).output"), byGit = new Set(Array.from(shown.matchAll(/^\+\+\+ b\/(.+?)\t?$/gm), m => m[1]!));
  const byProcess = (await output(box, all.map(([p]) => `if grep -q MARK '${p}' 2>/dev/null; then echo 1; else echo 0; fi`))).trimEnd().split("\n");
  expect(byProcess).toHaveLength(all.length);
  const reads = (p: string): boolean => { try { fx.files.read(p); return true; } catch { return false; } };
  return all.map(([p], i) => `${p}: ${reads(p) ? "c" : ""}${fx.files.hidden(p) ? "" : "r"}${byProcess[i] === "1" ? "p" : ""}${byRg.has(p) ? "g" : ""}${
    byWalk.has(p) ? "j" : ""}${byGit.has(p) ? "s" : ""}`);
}
const told = (all: readonly Row[]): string[] => all.map(([p, shows]) => `${p}: ${shows}`);
const box = (f: Fixture): Pick<Box, "ws" | "childTmp" | "home"> => ({ ws: f.root, childTmp: join(f.tmp, "child-tmp"), home: f.home });
test("every place gives the answer of the table", async () => {
  expect(await answers(fx, rows, policyOf(box(fx), DENY, { linked }))).toEqual(told(rows));
});

/** Spec 258: the user's lines. The shipped ones for keys are taken out. */
const LINES = ["bs/**", "!*.md", ".env", ".env.*", "!.env.example", "notes/*", "!notes/open.txt", "vault", "!vault/x.txt", "*.secret", "!closed.txt", "!own.secret", "!out.secret", "/deep.d", "top.d", "!/top.d", "/top.d/*", "!/top.d/open.txt"];
const UNTOLD = "rg isn't told of a glob that a later line may open; the filter of the results drops it (spec 258)";
const EDITED: readonly Row[] = [
  [".env", NOWHERE],
  [".env.example", "crps", DOTFILE],
  [".env.local", NOWHERE],
  ["a/.env.example", "crps", DOTFILE],
  ["a.secret", "g", UNTOLD],
  ["bs\\x.md", "g", UNTOLD],
  ["bs/x.md", "g", UNTOLD],
  ["cfg/dev.txt", "gj", LINKED],
  ["closed.txt", NOWHERE],
  ["linked.txt", NOWHERE],
  ["notes/open.txt", EVERYWHERE],
  ["notes/shut.txt", "g", UNTOLD],
  ["notes/sub/x.txt", "g", UNTOLD],
  ["out.secret", "crps", NO_LINKS],
  ["own.secret", EVERYWHERE],
  ["plain.txt", EVERYWHERE],
  ["server.key", EVERYWHERE],
  ["top.d/open.txt", EVERYWHERE],
  ["top.d/shut.txt", "g", UNTOLD],
  ["sub/top.d/open.txt", "g", UNTOLD],
  ["vault/x.txt", NOWHERE],
];
test("so it is with a list that the user edited", async () => {
  expect(EDITED.filter(([, shows, why]) => (shows === EVERYWHERE || shows === NOWHERE) !== (why === undefined))).toEqual([]);
  const own = new LinkedFiles(), list = new DenyList(["closed.txt"], { lines: LINES.map((l, i) => ({ glob: l.replace(/^!/, ""), opens: l.startsWith("!"), file: "f", at: i + 1 })) }),
    f = await Fixture.create({ policy: { list, linked: own } });
  try {
    for (const [p] of EDITED) if (!["linked.txt", "out.secret"].includes(p)) f.write(p, `MARK ${p}\n`);
    // An open name for a protected file, one that an exception opens for an open file, and a protected one.
    symlinkSync(".env", f.path("linked.txt"));
    symlinkSync("plain.txt", f.path("out.secret"));
    symlinkSync("cfg/dev.txt", f.path("dev.secret"));
    expect(await answers(f, EDITED, policyOf(box(f), [], { deny: list, linked: own }))).toEqual(told(EDITED));
  } finally { f.close(); }
});
