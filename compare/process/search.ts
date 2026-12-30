// Asks this port and JHarness's own Java classes for the same searches of random folders: without rg, through rg in the real sandbox, and, for searches where
// both should find the same, this port without rg against the original through rg. compare/process/run.sh runs both sides and compares them.
import { chmodSync, existsSync, lstatSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EventBus } from "../../src/events/bus.ts";
import * as P from "../../src/events/paths.ts";
import { ChildSandbox } from "../../src/process/childsandbox.ts";
import { resolve } from "../../src/process/executables.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { sessionPolicy } from "../../src/process/policy.ts";
import { ProcessRunner } from "../../src/process/runner.ts";
import { clip, RipgrepSearch, type GrepOptions, type Search } from "../../src/process/search.ts";
import { WalkSearch } from "../../src/process/walksearch.ts";
import { DenyList } from "../../src/security/denylist.ts";
import { Workspace } from "../../src/security/workspace.ts";
import { Gen } from "../../test/support/gen.ts";

const [given = "", seed = "1", size = "1"] = process.argv.slice(2), g = new Gen(Number(seed)), k = Number(size);
mkdirSync(given, { recursive: true });
const out = realpathSync(given), work = join(out, "tree");
if (existsSync(work)) Bun.spawnSync(["/bin/chmod", "-R", "u+rwx", work]);
rmSync(work, { recursive: true, force: true });
for (const d of ["home", "tmp"]) mkdirSync(join(work, d), { recursive: true });
const times = <T>(n: number, f: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => f(i)), chance = (one: number): boolean => g.below(one) === 0;
const questions: unknown[] = [], what: string[] = [], answers: unknown[] = [], counts = new Map<string, [number, number, number]>();
async function ask(q: { kind: string }, f: () => Promise<unknown>): Promise<void> {
  let a: unknown;
  try { a = await f(); }
  catch (e) { a = (e instanceof OperationException ? "refused: " : "error: ") + (e as Error).message; }
  if (typeof a === "string" && a.includes("which the search doesn't take where rg isn't installed")) return;
  const c = counts.get(q.kind) ?? [0, 0, 0], s = JSON.stringify(a);
  counts.set(q.kind, [c[0] + 1, c[1] + (typeof a === "string" ? 1 : 0), c[2] + (s.split("\"line\":").length - 1)]);
  questions.push(q);
  what.push(JSON.stringify(q));
  answers.push(a);
}

const NAMES = ["a", "b", "c.txt", "App.java", "x.key", "server.pem", ".env", ".hidden", "node_modules", "target", "vault", "é.txt", "\uff5e", "😀.md", "a b",
  "A", "-x", "secrets", "d", "d", "src", "[x]", "a.b.c"];
const WORDS = ["TODO", "todo", "foo", "bar", "a", "b", "ab", "1", "42", " ", " ", "\t", ".", "é", "É", "ß", "😀", "K", "_", "-", "(", "x".repeat(490), "\u0085",
  "\u2028", "\ufeff", "class App {"];
const line = (): string => times(g.below(7), () => g.of(WORDS)).join("");
/** @param odd also bytes and line ends that rg and the original's walk don't take alike */
function content(odd: boolean): Buffer {
  const text = times(g.below(8), () => line() + (odd ? g.of(["\n", "\n", "\n", "\r\n", "\r", "\r\r\n", ""]) : "\n")).join(""),
    b = Buffer.from(text.replace(odd ? /$^/ : /[\ufeff\u0085\u2028]/g, ""));
  if (!odd) return b;
  const at = g.below(b.length + 1), put = (...x: number[]): Buffer => Buffer.concat([b.subarray(0, at), Buffer.from(x), b.subarray(at)]);
  switch (g.below(12)) {
    case 0: return put(0);
    case 1: return put(0xe9);
    case 2: return put(0xff, 0xfe);
    case 3: return Buffer.from("\ufeff" + text, "utf16le");
    case 4: return Buffer.from("\ufeff" + text, "utf16le").swap16();
    case 5: return Buffer.concat([Buffer.from("\ufeffx" + text, "utf16le"), Buffer.from([0x41])]);
    case 6: return Buffer.concat([Buffer.from("x".repeat(8191) + "\n"), put(0)]);
    default: return b;
  }
}
const PATTERNS = ["TODO", "todo", "a", "b$", "^a", "^$", ".", "\\d+", "\\w+\\s\\w+", "(foo|bar)", "é", "[A-Z]{2,}", "(?i)todo", "\\bab\\b", "x{3}", "a.b",
  "\\(", "ß", "K", "(", "[", "*", "a{2,1}", "\\s+$", "(?:a|b)+1?", "42", "\\.", "[^a-z]", "\\p{Lu}", "\\u0041"];
/** What means the same in both kinds of pattern. */
const SAME = ["TODO", "todo", "foo|bar", "[A-Z]{2,}", "a", "^a", "b$", "x{3}", "42", "(foo|bar) ?1", "\\(", "é", "ab+", "[0-9]"];
const GLOBS = [null, null, null, "*.txt", "*.java", "!*.txt", "*", "**/*", "src/**", "{a,b}", "*.{txt,md}", "a/*", "**/a", "[ab]", "?", "\\[x\\]", "[", "{a",
  "!", "", "node_modules/**", "*.key", "é*", ".env", "/a"];
const DENY = ["vault", "secrets/**", "*.md", "/b", "d/", "**/src", "b/*", "node_modules/d"],
  /** In another case than the names, or than one of them. The original's rg gets them as -g and still finds such files, which its file policy then drops; so only the searches without rg are asked with them. */
  OTHER_CASE = ["C.TXT", "*.Java", "/a", "A/**", "/D"];

for (let n = 0; n < 60 * k; n++) {
  const root = join(work, "t" + n), at = join(root, "ws"), mount = join(root, "mnt"), folders = [at, mount], odd = !chance(3), names = chance(4)
    ? [...NAMES, "a\nb"] : NAMES;
  for (const d of folders) mkdirSync(d, { recursive: true });
  for (let i = 0; i < 25; i++) {
    const p = join(g.of(folders), g.of(names));
    try {
      if (chance(3)) { mkdirSync(p); folders.push(p); }
      else if (odd && chance(12)) symlinkSync(g.of([g.of(folders), "a", "nowhere", join(at, "c.txt")]), p);
      else writeFileSync(p, content(odd), { flag: "wx" });
    } catch { /* it is there already */ }
  }
  // A build folder with a deny-listed file, whose names show there alone.
  for (const f of ["node_modules/pkg/server.key", "node_modules/pkg/c.txt"]) try {
    const p = join(at, f);
    mkdirSync(P.parent(p)!, { recursive: true });
    writeFileSync(p, content(false), { flag: "wx" });
    folders.push(P.parent(p)!);
  } catch { /* a file has the folder's name, or it is there already */ }
  if (chance(4)) writeFileSync(join(at, ".gitignore"), g.of(["*.txt\n", "d/\n", "/a\n!b\n"]));
  const ignored = existsSync(join(at, ".gitignore")), plain = times(g.below(3), () => g.of(DENY)), deny = chance(2) ? [...plain, g.of(OTHER_CASE)] : plain, ws = new Workspace(at), list = new DenyList(deny),
    walk = new WalkSearch(ws, 60_000, list, () => [mount]);
  const locked = odd && chance(2) && folders.some(d => d.startsWith(at + "/")) ? g.of(folders.filter(d => d.startsWith(at + "/"))) : null;
  const box = await ChildSandbox.detect(sessionPolicy(at, join(work, "tmp"), join(work, "home"), plain)),
    rg = new RipgrepSearch(new ProcessRunner(new EventBus("s"), () => ({ agent: "main", turn: 1 }), 30_000, box), resolve("rg", at)!, ws, 60_000, new DenyList(plain));
  if (locked) chmodSync(locked, 0);
  // Here ** goes on past a line break, as in rg and unlike in the JDK.
  const globs = names === NAMES ? GLOBS : GLOBS.filter(x => !x?.includes("**"));
  const one = async (kind: string, s: Search, dirs: readonly string[], patterns: readonly string[], globs: readonly (string | null)[]): Promise<void> => {
    const dir = g.of(dirs), pattern = g.of(patterns), glob = g.of(globs), max = kind === "cross" ? 1000 : g.of([1, 3, 1000, 1000]), ignoreCase = chance(4),
      givenInBuildFolder = chance(2), o: GrepOptions = { glob, max, ignoreCase, givenInBuildFolder };
    const q = { kind, root: at, mount, deny: kind === "walk" ? deny : plain, dir, pattern, glob, max, ignoreCase, given: givenInBuildFolder }, folder = folders.includes(dir);
    const what = g.below(5);
    if (kind !== "cross" && what === 0) { const skip = times(g.below(3), () => g.of(NAMES));
      await ask({ ...q, call: "outside", folders: skip } as { kind: string }, () => s.grepOutside(pattern, skip, max)); }
    else if (what < 3 || !folder) await ask({ ...q, call: "grep" } as { kind: string }, async () => {
      const { unsearched, ...r } = await s.grep(pattern, dir, o);
      // rg orders names within their folder, which differs for a character below '/'.
      if (kind === "cross") r.matches.sort((a, b) => a.path === b.path ? a.line - b.line : a.path < b.path ? -1 : 1);
      return kind === "walk" ? { ...r, unsearched: unsearched ?? null } : r;
    });
    else await ask({ ...q, call: "list" } as { kind: string }, async () => {
      const r = await s.listFiles(dir, o);
      if (kind === "cross") r.files.sort();
      return r;
    });
  };
  const inWs = folders.filter(d => P.startsWith(d, at) && d !== locked),
    files = ["c.txt", "a", "App.java"].map(f => join(at, f)).filter(f => existsSync(f) && !lstatSync(f).isSymbolicLink() && !folders.includes(f));
  for (let i = 0; i < 60; i++) await one("walk", walk, [...folders, ...files], PATTERNS, globs);
  for (let i = 0; i < 8; i++) await one("rg", rg, [at, ...inWs], PATTERNS, globs);
  if (!odd && !ignored) for (let i = 0; i < 6; i++) await one("cross", new WalkSearch(ws, 60_000, new DenyList(plain.filter(d => !d.includes("/")))), [at], SAME,
    [null, null, "*.txt", "*.java"]);
}
for (let i = 0; i < 2000; i++) { const s = times(g.below(6), () => g.of(["\r", "\n", "x", "y".repeat(498), "😀"])).join("");
  await ask({ kind: "clip", text: s } as { kind: string }, async () => clip(s)); }

writeFileSync(join(out, "questions.json"), JSON.stringify({ home: join(work, "home"), tmp: join(work, "tmp"), questions }));
writeFileSync(join(out, "bun"), answers.map(a => JSON.stringify(a)).join("\n") + "\n");
writeFileSync(join(out, "what"), what.join("\n") + "\n");
console.log([...counts].map(([kind, [asked, refused, lines]]) => `${asked} ${kind} (${refused} refused, ${lines} lines found)`).join(", "));
process.exit(0);
