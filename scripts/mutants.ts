#!/usr/bin/env bun
// Would the tests notice a fault? This plants small ones in a file of src, one at a time in a copy of the repository, runs the tests that load the file, and
// names each fault that none of them noticed (docs/testing/property-fuzz-mutation.md):
//
//   bun scripts/mutants.ts [--jobs N] [--within SECONDS] [--at LINE[:COLUMN]] [--json FILE] src/FILE_OR_FOLDER...
//
// The places come from the linter's syntax tree, so this file is a plugin of `bun lint` too, as modules.ts is.
import {
  chmodSync, chownSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { availableParallelism, userInfo } from "node:os";
import { basename, dirname, join, normalize, relative } from "node:path";
import { as, bounded, renew, tidy, users, type User } from "./fault-users.ts";
import { modules, node, nodes, told, type Context, type Module, type Tree } from "./modules.ts";

// ---- Where a fault may be planted

/** Where a run happens: in a wall of bubblewrap's, or as a user of its own (fault-users.ts) on a machine of CI's that is thrown away afterwards. */
type Where = "wall" | "ci";
export interface Machine { readonly platform: string; readonly env: Readonly<Record<string, string | undefined>>; readonly bwrap: string | null }
const HERE: Machine = { platform: process.platform, env: process.env, bwrap: Bun.which("bwrap") };

/** A runner of our own may be somebody's computer, so only GitHub's count. */
const onCi = (m: Machine): boolean => m.env["GITHUB_ACTIONS"] === "true" && m.env["RUNNER_ENVIRONMENT"] === "github-hosted";
/**
 * Where faults in this file may be planted; it throws when they may not. One wrong sign in the code that ends processes can end every process of the user
 * (`kill(-1)`), so faults in what may start or end one are planted on CI only, and no option changes that.
 */
export function where(file: string, ends: boolean, m: Machine = HERE): Where {
  if (!/^src\/[^/].*\.(ts|js)$/.test(file) || normalize(file) !== file) throw new Error(`${file} is no file of src`);
  if (onCi(m)) return "ci";
  if (ends || /^src\/(process|engine)\//.test(file)) throw new Error(`${file} may start or end processes: a fault there could end all of yours, so it is planted on CI only`);
  if (m.platform !== "linux" || m.bwrap === null) throw new Error("outside CI faults are planted only behind a wall of bubblewrap's, on Linux");
  return "wall";
}

// ---- The places of a file

export interface Place {
  readonly line: number;
  readonly column: number;
  readonly start: number;
  readonly end: number;
  readonly code: string;
  readonly fault: string;
  /** Its first line with the code between « and », and the classes and functions around it, as reasons name it: "EgressProxy.#plain". */
  readonly within: string;
  readonly in: string;
}
/** What the plugin says of a file: its places, and whether it names a way to start or end a process. */
interface Told { readonly places: readonly Omit<Place, "code" | "within">[]; readonly ends: boolean }

const TURNED: Readonly<Record<string, string>> = { "<": "<=", "<=": "<", ">": ">=", ">=": ">", "===": "!==", "!==": "===", "==": "!=", "!=": "==", "+": "-", "-": "+",
  "&&": "||", "||": "&&", "??": "&&" };
const ENDS = /^(kill|killpg|spawn|spawnSync|dlopen|\$|getBuiltinModule|binding|_linkedBinding)$/, LIBRARIES = /^(node:)?(child_process|cluster)$|^bun:ffi$/;
/** The two that hold ways to start or end a process under names of their own. */
const HOLDERS = /^(process|Bun)$/, HOLDING = /^((node:)?process|bun)$/;
/** A name written as such or as a text; null when it is worked out. */
function spelled(n: Tree | null): string | null {
  if (n === null) return "";
  if (n.type === "TemplateLiteral") return nodes(n["expressions"]).length > 0 ? null : (nodes(n["quasis"])[0]!["value"] as { cooked: string }).cooked;
  return n.type === "Literal" || n.type === "Identifier" || n.type === "PrivateIdentifier" ? `${(n["name"] ?? n["value"]) as string}` : null;
}
/** What it is called whose name this is part of the way to: the function or class that a node is, or the member or variable that holds one. */
function called(n: Tree): string {
  const key = node(n["key"]) ?? node(n["id"]), value = node(n["value"]) ?? node(n["init"]);
  const holds = /^(MethodDefinition|ClassDeclaration|ClassExpression|FunctionDeclaration|FunctionExpression)$/.test(n.type)
    || /^(PropertyDefinition|Property|VariableDeclarator)$/.test(n.type) && /Function/.test(value?.type ?? "");
  return !holds || key === null ? "" : (key.type === "PrivateIdentifier" ? "#" : "") + (spelled(key) ?? "");
}
function around(n: Tree): string {
  const out: string[] = [];
  for (let p: Tree | null = n.parent; p !== null; p = node(p.parent)) { const name = called(p); if (name !== "") out.unshift(name); }
  return out.join(".");
}

function create(c: Context & { readonly sourceCode: { readonly text: string } }): Record<string, (n: Tree) => void> {
  const { text } = c.sourceCode, places: Omit<Place, "code" | "within">[] = [];
  let ends = false;
  const of = (n: Tree): string => text.slice(n.start, n.end);
  const add = (n: Tree, fault: string): void => {
    places.push({ line: n.loc.start.line, column: n.start - text.lastIndexOf("\n", n.start - 1), start: n.start, end: n.end, in: around(n), fault });
  };
  const operator = (n: Tree): void => {
    const o = TURNED[n["operator"] as string];
    // In parentheses, as `??` may not stand beside `&&` without.
    if (o !== undefined) add(n, `((${of(node(n["left"])!)}) ${o} (${of(node(n["right"])!)}))`);
  };
  /** A module that holds a way, all of whose names are taken, or one whose name is worked out. */
  const all = (n: Tree): void => { const from = spelled(node(n["source"])); if (from === null || HOLDING.test(from)) ends = true; };
  const some = (n: Tree): void => { if (ENDS.test(spelled(node(n["imported"]) ?? node(n["local"])) ?? "")) ends = true; };
  /** A text that names such a module, whoever is given it: `import`, `require` or `getBuiltinModule`. */
  const text1 = (n: Tree): void => { if (LIBRARIES.test(spelled(n) ?? "")) ends = true; };
  return {
    BinaryExpression: operator, LogicalExpression: operator,
    UnaryExpression(n) { if (n["operator"] === "!") add(n, `(!!(${of(node(n["argument"])!)}))`); },
    Literal(n) { text1(n); if (typeof n["value"] === "boolean" && n.parent.type !== "TSLiteralType") add(n, String(!n["value"])); },
    // The condition is still worked out, for what else it does, and its answer isn't looked at.
    IfStatement(n) { const t = node(n["test"])!; for (const answer of ["true", "false"]) add(t, `((${of(t)}), ${answer})`); },
    TemplateLiteral: text1,
    MemberExpression(n) {
      const property = node(n["property"])!, name = spelled(property) ?? "", of1 = node(n["object"])!["name"] as string | undefined ?? "";
      const worked = n["computed"] === true && property.type !== "Literal";
      if (ENDS.test(name) || HOLDERS.test(name) && of1 === "globalThis" || worked && HOLDERS.test(of1)) ends = true;
    },
    ObjectPattern(n) { if (nodes(n["properties"]).some(p => p.type === "Property" && ENDS.test(spelled(node(p["key"])) ?? "$"))) ends = true; },
    // Under another name nobody sees what is asked of it.
    Identifier(n) {
      const p = n.parent, owner = p.type === "MemberExpression" && (p["object"] === n || p["property"] === n && p["computed"] !== true);
      const key = p.type.startsWith("TS")
        || /^(Property|PropertyDefinition|MethodDefinition)$/.test(p.type) && p["key"] === n && p["shorthand"] !== true && p["computed"] !== true;
      if (HOLDERS.test(n["name"] as string) && !owner && !key) ends = true;
    },
    ImportDeclaration(n) { if (HOLDING.test(spelled(node(n["source"])) ?? "") && nodes(n["specifiers"]).some(s => s.type !== "ImportSpecifier")) ends = true; },
    ImportSpecifier: some, ExportSpecifier: some, ImportExpression: all, ExportAllDeclaration: all,
    "Program:exit"(n) { c.report({ node: n, message: JSON.stringify({ places, ends } satisfies Told) }); },
  };
}
export default { meta: { name: "mutants" }, rules: { list: { create } } };

/** The line that a place begins in, with its code marked. */
function marked(text: string, start: number, end: number): string {
  const from = text.lastIndexOf("\n", start - 1) + 1, nl = text.indexOf("\n", start), to = nl < 0 ? text.length : nl;
  return `${text.slice(from, start)}«${text.slice(start, Math.min(end, to))}${end > to ? "…»" : "»" + text.slice(end, to)}`.trim();
}
/** The places of these files, and whether each may end processes. It only reads them, so any may be asked for: to count them, and to look at the reasons. */
export function listed(root: string, files: readonly string[]): Map<string, { readonly places: Place[]; readonly ends: boolean }> {
  const all = told({ name: "mutants", path: import.meta.path }, root, files) as Map<string, Told>;
  return new Map(files.map(f => {
    const t = all.get(f)!, text = readFileSync(join(root, f), "utf8");
    const at = t.places.map(p => ({ ...p, code: text.slice(p.start, p.end), within: marked(text, p.start, p.end) }));
    return [f, { ends: t.ends, places: at.sort((a, b) => a.start - b.start || a.end - b.end) }];
  }));
}
/** The places of files to plant faults in, by path from `root`; it throws when that may not be done in one of them. */
export function places(root: string, files: readonly string[], m: Machine = HERE): Map<string, { readonly places: Place[]; readonly where: Where }> {
  // Links and `..` are gone before a path is looked at. The first look is at the name alone, before anything reads the file.
  const top = realpathSync(root), real = [...new Set(files.map(f => relative(top, realpathSync(join(top, f)))))];
  for (const f of real) where(f, false, m);
  return new Map([...listed(top, real)].map(([f, { places: all, ends }]) => [f, { places: all, where: where(f, ends, m) }]));
}

// ---- The tests of a file

/** The test files that load each file of src, and over how many imports: 1 for one that names it itself. */
export function testsOf(files: ReadonlyMap<string, Module>): Map<string, Map<string, number>> {
  const out = new Map<string, Map<string, number>>();
  for (const test of files.keys()) if (test.endsWith(".test.ts")) {
    const far = new Map([[test, 0]]);
    // A map goes on with what is added to it meanwhile, so the nearest come first.
    for (const [f, n] of far) {
      const m = files.get(f);
      for (const { from } of m === undefined ? [] : [...m.imports, ...m.passes]) {
        const to = normalize(join(dirname(f), from));
        if (from.startsWith(".") && !far.has(to)) far.set(to, n + 1);
      }
      if (f.startsWith("src/") && m !== undefined) out.set(f, (out.get(f) ?? new Map<string, number>()).set(test, n));
    }
  }
  return out;
}

/** What a test file is taken for that CI hasn't measured yet. */
export const UNKNOWN_MS = 3000;
/** How long a test file may take without a fault: far more than CI measured. One that it hasn't measured yet may be a long one, and gets as much as those do. */
export const plainLimit = (known: number | undefined): number => known === undefined ? 5 * 60_000 : 10_000 + 5 * Math.max(5000, known);
/** Tests that can't run beside another run of themselves, and why. They would fail without a fault, so none is tried with them. */
export const NOT_BESIDE: ReadonlyMap<string, string> = new Map([
  ["test/process/memoryend.test.ts", "it counts what every JHarness on the machine holds, that of the run beside it too"]]);
/**
 * Those of a file's tests that a fault in it is tried with: the nearest first, then the fastest, as many as fit into this time. One that doesn't fit leaves its
 * room to the next.
 */
export function chosen(far: ReadonlyMap<string, number>, known: ReadonlyMap<string, number>, withinMs: number): string[] {
  const time = (t: string): number => known.get(t) ?? UNKNOWN_MS;
  let left = withinMs;
  return [...far.keys()].sort((a, b) => far.get(a)! - far.get(b)! || time(a) - time(b)).filter(t => {
    const ms = time(t);
    if (ms > left || NOT_BESIDE.has(t)) return false;
    left -= ms;
    return true;
  });
}

/**
 * The file's own tests that aren't in `near`: those that import it, that are named for it, and the suites of its folder, which attack it from outside. They
 * have their turn with what survived the others, however long they take.
 */
export function second(file: string, far: ReadonlyMap<string, number>, near: readonly string[]): string[] {
  const name = basename(file).replace(/\.\w+$/, ""), suites = `test/${file.split("/")[1]!}/`;
  const own = (t: string): boolean => far.get(t) === 1 || basename(t).startsWith(name + ".") || t.startsWith(suites) && t.endsWith("suite.test.ts");
  return [...far.keys()].filter(t => own(t) && !near.includes(t) && !NOT_BESIDE.has(t)).sort();
}

// ---- One run

interface Run {
  /** Whether Bun's test program came to say its name. When it didn't, the run says nothing: not even that the tests failed. */
  readonly started: boolean;
  readonly timedOut: boolean;
  readonly ok: boolean;
  readonly passed: number;
  readonly failed: ReadonlySet<string>;
  readonly ms: number;
  /** Of each file, by path, its lines with code and whether the run came by; null when that wasn't counted. */
  readonly lines: ReadonlyMap<string, ReadonlyMap<number, boolean>> | null;
}
interface How { readonly change?: { readonly file: string; readonly text: string }; readonly bail?: boolean; readonly count?: boolean }
/** What `systemd-run --user` needs, and no more: whoever starts this may have keys in the environment, and a run can read that of the processes above it. */
const launcher = (): Record<string, string | undefined> =>
  Object.fromEntries(["PATH", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"].filter(k => process.env[k] !== undefined).map(k => [k, process.env[k]]));
/** How often a run is tried that never starts. */
const TRIES = 3;
const MEMORY = "3G", CAPPED = join(import.meta.dir, "capped.sh");
/** What a copy shares with the repository, as no fault changes it. */
const SHARED = ["node_modules", "tools", "bin", "third_party"];

/**
 * Everything can be read, and nothing written but an empty home and /tmp that go with the run; no process, socket or network of the machine is there.
 * `counts` is a folder that a run without a fault leaves its counts in.
 */
export function wall(bwrap: string, root: string, copy: string, counts: string | null = null): string[] {
  const home = userInfo().homedir, bun = dirname(process.execPath), keep = [...SHARED.map(s => join(root, s)).filter(existsSync), bun, copy];
  return [bwrap, "--die-with-parent", "--new-session", "--unshare-user", "--unshare-pid", "--unshare-net", "--unshare-ipc", "--unshare-uts", "--unshare-cgroup",
    "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", ...["/run", "/tmp", "/var/tmp", "/home", home].filter(existsSync).flatMap(d => ["--tmpfs", d]),
    ...keep.flatMap(k => ["--ro-bind", k, k]), ...counts === null ? [] : ["--bind", counts, counts], "--clearenv", ...Object.entries({ PATH: `${bun}:/usr/local/bin:/usr/bin:/bin`, HOME: home, LANG: "C.UTF-8", TMPDIR: "/tmp" }).flatMap(e => ["--setenv", ...e]),
    "--chdir", copy, "--"];
}
/** A copy of the repository, for one run at a time: behind the wall, or on CI as `user`, who can only read it, as root made it. */
class Copy {
  constructor(private readonly root: string, readonly path: string, private readonly user: User | null) {
    const to = path;
    mkdirSync(to, { recursive: true });
    const p = Bun.spawnSync(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, env: { PATH: process.env["PATH"] } });
    if (p.exitCode !== 0) throw new Error("git ls-files: " + p.stderr.toString());
    for (const f of p.stdout.toString().split("\0")) if (f !== "" && !f.startsWith("work/") && existsSync(join(root, f))) cpSync(join(root, f), join(to, f), { recursive: true, verbatimSymlinks: true });
    for (const s of SHARED) if (existsSync(join(root, s)) && !existsSync(join(to, s))) symlinkSync(join(root, s), join(to, s));
    this.#newWork();
  }
  /** The tests make their folders outside of /tmp in work/. It is all of the copy that a user can write to, and new for each run. Behind the wall nobody can. */
  #newWork(): void {
    if (this.user === null) return;
    const work = join(this.path, "work");
    rmSync(work, { recursive: true, force: true });
    mkdirSync(work);
    chownSync(work, this.user.id, this.user.id);
  }
  /** Runs a test file without a fault, and counts what it comes by. Counting makes it slower, which a test may not stand. */
  async plain(test: string, limitMs: number): Promise<Run> {
    const counted = await this.run(test, limitMs, { count: true });
    if (counted.ok) return counted;
    const run = await this.run(test, limitMs);
    return same(counted, run) ? { ...run, lines: counted.lines } : run;
  }
  /**
   * Runs a test file, with `text` in the place of one file's when it is given; `bail` ends it with the first test that fails. A run that never started is tried
   * again, on CI in a new session. When it stays so the machine is broken, and nothing more is said of any fault.
   */
  async run(test: string, limitMs: number, how: How = {}): Promise<Run> {
    for (let i = 1; ; i++) {
      const { run, said } = await this.#once(test, limitMs, how);
      if (run.started) return run;
      if (i === TRIES) throw new Error(`the tests can't be started here: ${said.trim().slice(-500) || "they say nothing"}`);
      if (this.user !== null) await renew(this.user); else await Bun.sleep(200);
    }
  }
  async #once(test: string, limitMs: number, { change, bail = false, count = false }: How): Promise<{ run: Run; said: string }> {
    const target = change && join(this.path, change.file), before = target === undefined ? "" : readFileSync(target, "utf8");
    if (target !== undefined) writeFileSync(target, change!.text);
    try {
      const counts = count && change === undefined ? this.path + "-counts" : null;
      if (counts !== null) {
        rmSync(counts, { recursive: true, force: true });
        mkdirSync(counts);
        if (this.user !== null) chownSync(counts, this.user.id, this.user.id);
      }
      const counting = counts === null ? [] : ["--coverage", "--coverage-reporter=lcov", "--coverage-dir=" + counts];
      const own = [process.execPath, "test", "./" + test, ...bail ? ["--bail"] : [], ...counting], start = performance.now();
      const walled = this.user === null ? wall(HERE.bwrap!, this.root, this.path, counts) : [];
      const p = Bun.spawn([...this.user === null ? [] : as(this.user), CAPPED, MEMORY, ...walled, ...own],
        { cwd: this.path, env: launcher(), stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: Math.ceil(limitMs), killSignal: "SIGKILL" });
      const texts = Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]), code = await p.exited, ms = performance.now() - start;
      // Before the end of its output is waited for: what the run left behind may hold that open.
      if (this.user !== null) { await tidy(this.user); this.#newWork(); }
      const said = (await texts).join("");
      const run: Run = { started: /^bun test v\d/m.test(said), ok: code === 0, timedOut: code !== 0 && ms >= limitMs, ms,
        passed: Number(/^ (\d+) pass$/m.exec(said)?.[1] ?? 0), failed: new Set([...said.matchAll(/^\(fail\) (.*?)(?: \[[\d.]+m?s\])?$/gm)].map(x => x[1]!)),
        lines: counts === null ? null : linesOf(join(counts, "lcov.info")) };
      return { run, said };
    } finally { if (target !== undefined) writeFileSync(target, before); }
  }
}

/** An lcov file's lines. */
function linesOf(path: string): Run["lines"] {
  if (!existsSync(path)) return null;
  return new Map(readFileSync(path, "utf8").split("end_of_record").flatMap(r => {
    const file = /^SF:(.*)$/m.exec(r)?.[1];
    return file === undefined ? [] : [[file, new Map([...r.matchAll(/^DA:(\d+),(\d+)/gm)].map(m => [Number(m[1]), m[2] !== "0"] as const))] as const];
  }));
}
/** Whether a test may notice a fault here: not when it came by none of its lines. A line that isn't counted says nothing. */
function reaches(run: Run, file: string, p: Place): boolean {
  if (run.lines === null) return true;
  const lines = run.lines.get(file), own = Array.from({ length: p.code.split("\n").length }, (_, i) => lines?.get(p.line + i)).filter(l => l !== undefined);
  return lines === undefined ? false : own.length === 0 || own.includes(true);
}

// ---- A file's faults

/** `spent` is the time that its runs with faults took, and `found` how many of them it noticed. */
export interface Ready { readonly test: string; readonly run: Pick<Run, "ms">; readonly near: boolean; readonly found: number; readonly spent: number }
/**
 * How soon a test has its turn: by how many faults it notices in a second. So a slow one waits when a faster one notices as much. As long as it had no turn,
 * one that imports the file is taken for one that notices every second fault, and another for one in ten.
 */
export const worth = ({ run, near, found, spent }: Ready): number => (found + (near ? 0.5 : 0.1)) / (spent + run.ms + 300);

/**
 * Whether a control follows: the same test in the same copy, with the place's own code in parentheses, which changes nothing. A test that fails there fails by
 * chance. The first fault that it notices in a file has one, then every fifth, or every second when the test is quick. After 22, which find a test that fails
 * in one of ten runs in nine of ten cases (1 - 0.9 ** 22), every tenth. So they lie all over the night, beside the same other runs as the faults.
 */
export const controlled = (found: number, ms: number, controls: number): boolean =>
  found === 1 || found % (controls >= CONTROLS ? 10 : ms < 3000 ? 2 : 5) === 0;
export const CONTROLS = 22;
/** How many controls a test had, and how many of them it failed. */
export interface Counted { readonly failed: number; readonly of: number }
/**
 * `by` is the test file that noticed it, and `tried` how many had their turn: none when no test comes by the place. `reason` says of one that survived why it
 * changes nothing for anyone.
 */
export interface Fault extends Place {
  readonly result: "noticed" | "timed out" | "survived";
  readonly by: string | null;
  readonly tried: number;
  readonly reason: string | null;
}
export interface FileResult {
  readonly file: string;
  /** How many places it has. There are fewer faults when only a piece was asked for, or the time was over. */
  readonly places: number;
  readonly faults: Fault[];
  /** Tests that fail here without a fault, as those that need our own sandbox do behind the wall, by "FILE" or "FILE: NAME". */
  readonly leftOut: string[];
  /** The test files that a fault here was tried with, those of the second round among them, and those that load the file too and were never tried. */
  readonly tests: string[];
  readonly notRun: string[];
  /** The file's own tests that had their turn in the second round, with how many faults each noticed that no other did. */
  readonly alone: Readonly<Record<string, number>>;
  /** The controls that each test had here, and the tests that would have had a turn and fail by chance, as a control showed. */
  readonly controls: Readonly<Record<string, Counted>>;
  readonly without: readonly string[];
  /** What its runs took together, one after the other. */
  readonly seconds: number;
}
/** Every fault whose number, divided by `of`, leaves one of `mine`: a large file is shared out among machines so. */
export interface Piece { readonly of: number; readonly mine: readonly number[] }
export interface Options {
  readonly jobs?: number;
  /** How long the tests may take that a fault is tried with, in milliseconds, by their time without one. The nearest to the file are taken first. */
  readonly withinMs?: number;
  readonly only?: (p: Place) => boolean;
  readonly pieces?: ReadonlyMap<string, Piece>;
  /** No run begins after this time, by Date.now(). */
  readonly until?: number;
  /** No run with a fault goes on after this time, by Date.now(). One that is cut off by it says nothing, and its fault counts as not tried. */
  readonly end?: number;
  /** Tries no fault that has its reason in the list. Such a one costs the most, as every test has its turn. */
  readonly trusting?: boolean;
  /** Behind the wall on CI too. */
  readonly walled?: boolean;
  /** Gets each file's result when it is there, so that it isn't lost when a later one fails. */
  readonly done?: (r: FileResult) => void;
  readonly say?: (line: string) => void;
}
export const WITHIN_MS = 60_000;
/** With less time than this left nothing is begun: a run ended before Bun has started looks like one that can't start here, which stops the job. */
const LEAST_MS = 2000;

/**
 * Why faults that no test can notice change nothing (scripts/mutant-reasons.json). A place is named by its line's text and what is around it, as lines move,
 * and where a function has several alike, by which of how many: "2 of 2". So one more or one less makes the entry an error, and not another place's.
 */
interface Reason { readonly file: string; readonly in: string; readonly within: string; readonly fault: string; readonly nth?: string; readonly reason: string }
export const oneLine = (s: string): string => s.replace(/\s+/g, " ");
export function reasonsOf(root: string): Reason[] {
  const f = join(root, "scripts/mutant-reasons.json");
  return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) as Reason[] : [];
}
/** The one place that an entry names, or null when it names none, or more than one. */
function placeOf(r: Reason, all: readonly Place[]): Place | null {
  const alike = all.filter(p => r.in === p.in && r.within === p.within && r.fault === oneLine(p.fault));
  return (alike.length === 1 ? r.nth === undefined ? alike[0] : null : alike.find((_, i) => r.nth === `${i + 1} of ${alike.length}`)) ?? null;
}
/** Entries that don't name exactly one place of these files, or give no reason. */
export function stale(reasons: readonly Reason[], found: ReadonlyMap<string, { readonly places: readonly Place[] }>): string[] {
  return reasons.filter(r => found.has(r.file) && (r.reason.trim() === "" || placeOf(r, found.get(r.file)!.places) === null))
    .map(r => `${r.file}: ${r.in}: ${r.within} → ${r.fault}`);
}

/** Work that `n` do side by side, each with what is its own. */
async function shared<T, W>(workers: readonly W[], work: readonly T[], one: (w: W, t: T) => Promise<void>): Promise<void> {
  const left = [...work], wrong: unknown[] = [];
  await Promise.all(workers.map(async w => {
    for (let t = left.shift(); t !== undefined; t = left.shift()) try { await one(w, t); } catch (e) { wrong.push(e); left.length = 0; }
  }));
  // Once all have stopped, so that none is still at work in what is cleared away now.
  if (wrong.length > 0) throw wrong[0];
}
export async function mutants(root: string, files: readonly string[], o: Options = {}): Promise<FileResult[]> {
  const top = realpathSync(root), { say = (): void => {}, withinMs = WITHIN_MS, until = Infinity, end = Infinity } = o;
  const found = places(top, files, o.walled === true ? { ...HERE, env: {} } : HERE);
  const tests = testsOf(modules(top, ["src", "test"])), base = join(top, "work"), out: FileResult[] = [];
  const reasons = reasonsOf(top), old = stale(reasons, found);
  if (old.length > 0) throw new Error(`scripts/mutant-reasons.json: no reason, or not exactly one such place: ${old.join("; ")}`);
  mkdirSync(base, { recursive: true });
  // On CI each run is another user's, and before anything is planted these are asked what they can reach.
  const n = o.jobs ?? 4, ci = [...found.values()].some(f => f.where === "ci") ? await users(n) : null;
  if (ci !== null) bounded(ci);
  const folder = mkdtempSync(join(base, "mutants-"));
  if (ci !== null) chmodSync(folder, 0o755);
  const copies = Array.from({ length: n }, (_, i) => new Copy(top, join(folder, String(i)), ci?.[i] ?? null));
  const known = timesOf(top);
  /** What each test file does without a fault. */
  const plain = new Map<string, Promise<Run>>();
  /** The controls of each test so far, and those that failed one. Nothing they say counts any more. */
  const asked = new Map<string, Counted>(), unsteady = new Set<string>();
  try {
    for (const [file, { places: all }] of found) {
      const piece = o.pieces?.get(file);
      const far = tests.get(file) ?? new Map<string, number>(), near = chosen(far, known, withinMs), own = second(file, far, near);
      const excused = new Map(reasons.filter(r => r.file === file).map(r => [placeOf(r, all)!, r.reason]));
      const tested = [...near, ...own].sort(), leftOut: string[] = [], text = readFileSync(join(top, file), "utf8"), faults = new Map<Place, Fault>();
      let ms = 0;
      const controls = new Map<string, Counted>(), without = new Set<string>();
      /** Tries these places with these tests. Of one whose time is over before all had their turn, nothing is said. */
      const round = async (left: readonly Place[], names: readonly string[]): Promise<void> => {
        const ready: (Ready & { readonly run: Run; found: number; spent: number })[] = [];
        await shared(copies, names, async (copy, test) => {
          if (Date.now() > until) return;
          const first = !plain.has(test), run = plain.get(test) ?? copy.plain(test, plainLimit(known.get(test)));
          plain.set(test, run);
          const r = await run;
          if (first) ms += r.ms;
          if (r.ok || r.passed > 0 && r.failed.size > 0) ready.push({ test, run: r, near: far.get(test) === 1, found: 0, spent: 0 });
          leftOut.push(...r.ok ? [] : r.passed === 0 || r.failed.size === 0 ? [test] : [...r.failed].map(f => `${test}: ${f}`));
        });
        const one = async (copy: Copy, p: Place): Promise<void> => {
          const planted = (code: string): How["change"] => ({ file, text: text.slice(0, p.start) + code + text.slice(p.end) }), reason = excused.get(p) ?? null;
          let result: Fault["result"] = "survived", by: string | null = null, tried = faults.get(p)?.tried ?? 0;
          const turns = o.trusting === true && reason !== null ? [] : ready.filter(t => reaches(t.run, file, p)).sort((x, y) => worth(y) - worth(x));
          for (let i = 0; i <= turns.length; i++) {
            if (Date.now() > until) { faults.delete(p); return; }
            const r = turns[i];
            if (r === undefined) break;
            if (unsteady.has(r.test)) { without.add(r.test); continue; }
            // The first test that fails says enough, unless some fail without a fault.
            // Four run side by side, and one that keeps all processors busy by itself takes up to four times as long then.
            const room = (): number => Math.min(5000 + 4 * r.run.ms, end - Date.now()), cut = (x: Run): boolean => x.timedOut && Date.now() >= end;
            const limit = room();
            if (limit < LEAST_MS) { faults.delete(p); return; }
            const run = await copy.run(r.test, limit, { change: planted(p.fault), bail: r.run.ok });
            tried++;
            ms += run.ms;
            r.spent += run.ms;
            if (cut(run)) { faults.delete(p); return; }
            if (same(run, r.run)) continue;
            r.found++;
            if (controlled(r.found, r.run.ms, asked.get(r.test)?.of ?? 0)) {
              const left = room();
              if (left < LEAST_MS) { faults.delete(p); return; }
              const control = await copy.run(r.test, left, { change: planted(`(${p.code})`), bail: r.run.ok }), failed = !same(control, r.run);
              ms += control.ms;
              if (cut(control)) { faults.delete(p); return; }
              for (const m of [asked, controls]) {
                const c = m.get(r.test) ?? { failed: 0, of: 0 };
                m.set(r.test, { failed: c.failed + (failed ? 1 : 0), of: c.of + 1 });
              }
              if (failed) {
                unsteady.add(r.test);
                console.error(`${r.test} failed with nothing changed${control.timedOut ? ", at its time limit" : ""}: ${[...control.failed].filter(f => !r.run.failed.has(f)).join("; ") || "no test named"}`);
              }
            }
            // Found out just now, or meanwhile beside this run.
            if (unsteady.has(r.test)) { without.add(r.test); continue; }
            [result, by] = [run.timedOut ? "timed out" : "noticed", r.test];
            break;
          }
          faults.set(p, { ...p, result, by, tried, reason: result === "survived" ? reason : null });
        };
        // What a test noticed before it was found to fail by chance has to be noticed by another.
        for (let next = left; next.length > 0; next = next.filter(p => unsteady.has(faults.get(p)?.by ?? ""))) await shared(copies, next, one);
      };
      const mine = all.filter((p, i) => (piece === undefined || piece.mine.includes(i % piece.of)) && (o.only?.(p) ?? true));
      await round(mine, near);
      const left = mine.filter(p => faults.get(p)?.result === "survived" && !(o.trusting === true && excused.has(p)));
      if (own.length > 0 && left.length > 0) await round(left, own);
      const alone = Object.fromEntries(own.map(t => [t, left.filter(p => faults.get(p)?.by === t).length]).filter(([, k]) => k !== 0)) as Record<string, number>;
      const r: FileResult = { file, places: all.length, faults: mine.flatMap(p => faults.get(p) ?? []), leftOut: leftOut.sort(), tests: tested,
        notRun: [...far.keys()].filter(t => !tested.includes(t)).sort(), alone,
        controls: Object.fromEntries([...controls].sort()), without: [...without].sort(), seconds: Math.round(ms / 100) / 10 };
      o.done?.(r);
      out.push(r);
      say(told1(r));
    }
  } finally { rmSync(folder, { recursive: true, force: true }); }
  return out;
}
/** Whether a run did no worse than the one without a fault: tests that failed then too may fail. */
const same = (run: Run, plain: Run): boolean => !run.timedOut && run.passed >= plain.passed && (run.ok || run.failed.size > 0 && [...run.failed].every(f => plain.failed.has(f)));
/** What CI measured of each test file, in milliseconds. */
export function timesOf(root: string): Map<string, number> {
  const f = join(root, "scripts/test-times-Linux.json");
  return new Map(existsSync(f) ? Object.entries((JSON.parse(readFileSync(f, "utf8")) as { files: Record<string, number> }).files) : []);
}
const short = (s: string): string => { const one = oneLine(s); return one.length > 90 ? one.slice(0, 88) + "…" : one; };
function told1({ file, faults, leftOut, notRun, controls }: FileResult): string {
  const n = (is: (f: Fault) => boolean): number => faults.filter(is).length, open = (f: Fault): boolean => f.result === "survived" && f.reason === null;
  return [`${file}: ${faults.length} faults, ${n(open)} survived, ${n(f => f.reason !== null)} more change nothing, ${n(f => f.result === "timed out")} timed out${leftOut.length ? `; left out, as they fail without a fault too: ${leftOut.length}` : ""}${
    notRun.length ? `; never tried, as they take too long and aren't its own: ${notRun.length} test files` : ""}`,
  ...Object.entries(controls).filter(([, c]) => c.failed > 0).map(([t, c]) =>
     `  ${t} fails by chance, in ${c.failed} of ${c.of} runs where nothing was changed: it doesn't count`),
  ...faults.filter(open).map(f => `  ${file}:${f.line}:${f.column} ${short(f.code)} → ${short(f.fault)}${f.tried === 0 ? " (no test comes by)" : ""}`)].join("\n");
}

if (import.meta.main) {
  const args = process.argv.slice(2), files: string[] = [], root = join(import.meta.dir, "..");
  const value = (name: string): string | undefined => { const i = args.indexOf(name); return i < 0 ? undefined : args.splice(i, 2)[1]; };
  const jobs = Number(value("--jobs") ?? Math.max(1, availableParallelism() - 2)), within = Number(value("--within") ?? WITHIN_MS / 1000), json = value("--json"), at = value("--at");
  for (const a of args) files.push(...statSync(join(root, a)).isDirectory() ? [...new Bun.Glob("**/*.{ts,js}").scanSync(join(root, a))].sort().map(f => normalize(join(a, f))) : [normalize(a)]);
  if (files.length === 0 || args.some(a => a.startsWith("-"))) {
    console.error("usage: bun scripts/mutants.ts [--jobs N] [--within SECONDS] [--at LINE[:COLUMN]] [--json FILE] src/FILE_OR_FOLDER...");
    process.exit(2);
  }
  const all = await mutants(root, files, { jobs, withinMs: within * 1000, say: l => console.log(l), ...at !== undefined && { only: p => at === `${p.line}:${p.column}` || at === String(p.line) } });
  if (json !== undefined) writeFileSync(json, JSON.stringify(all, null, 1) + "\n");
}
