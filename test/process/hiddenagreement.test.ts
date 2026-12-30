// Spec 253: every place that keeps files from the agent is asked about the same files: links, build folders, nested repositories and other spellings among them.
// Where two places differ, the row says why. agreed.test.ts does the same for the ways to write a deny glob.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, linkSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { LinkedFiles } from "../../src/security/linkedfiles.ts";
import { Fixture } from "../support/fixture.ts";
import { sh as git } from "../support/git.ts";
import { cleanUp } from "../support/help.ts";
import { output, policyOf, sandbox } from "../support/sandbox.ts";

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
test("every place gives the answer of the table", async () => {
  git(fx.root, "add", "-A", "-f");
  git(fx.root, "commit", "-q", "--no-verify", "-m", "files");
  // The first process's walk fills the list that all of them ask.
  const box = await sandbox(policyOf({ ws: fx.root, childTmp: join(fx.tmp, "child-tmp"), home: fx.home }, DENY, { linked }));
  await output(box, "true");
  const found = async (s: ReturnType<Fixture["walk"]>): Promise<Set<string>> => new Set((await s.grep("MARK", fx.root, { max: 1000 })).matches.map(m => m.path));
  expect(fx.search.engine).toBe("rg");
  const byRg = await found(fx.search), byWalk = await found(fx.walk()),
    shown = await fx.ok("JSON.parse(api.git({op: 'show', rev: 'HEAD'})).output"), byGit = new Set(Array.from(shown.matchAll(/^\+\+\+ b\/(.+?)\t?$/gm), m => m[1]!));
  const byProcess = (await output(box, rows.map(([p]) => `if grep -q MARK '${p}' 2>/dev/null; then echo 1; else echo 0; fi`))).trimEnd().split("\n");
  expect(byProcess).toHaveLength(rows.length);
  const reads = (p: string): boolean => { try { fx.files.read(p); return true; } catch { return false; } };
  const answers = rows.map(([p], i) => `${p}: ${reads(p) ? "c" : ""}${fx.files.hidden(p) ? "" : "r"}${byProcess[i] === "1" ? "p" : ""}${byRg.has(p) ? "g" : ""}${
    byWalk.has(p) ? "j" : ""}${byGit.has(p) ? "s" : ""}`);
  expect(answers).toEqual(rows.map(([p, shows]) => `${p}: ${shows}`));
});
