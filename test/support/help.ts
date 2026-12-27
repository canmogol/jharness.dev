import { expect } from "bun:test";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import type { BuildFolder } from "../../src/security/denylist.ts";
import type { FilePolicy, Target } from "../../src/security/filepolicy.ts";
import * as P from "../../src/events/paths.ts";
import * as RealPath from "../../src/events/realpath.ts";
import { PathError } from "../../src/security/workspace.ts";
import { Gen } from "./gen.ts";

export { Gen };

export const MAC = process.platform === "darwin";
const temps: string[] = [];
/** Removes `d` in the next `cleanUp`. */
export const goesAfterTheTest = (d: string): void => void temps.push(d);
/** For each test file's afterEach: a hook made in a file that is only imported holds for the first test file alone. */
export const cleanUp = (): void => temps.splice(0).forEach(removed);
// What a file without that hook leaves goes at the end: thousands of runs once used up the files that /tmp can hold.
process.on("exit", cleanUp);
// So also when a time limit ends the run.
for (const s of ["SIGTERM", "SIGINT"] as const) process.once(s, () => process.exit(1));
/** Also one that a test made unreadable. */
function removed(d: string): void {
  try { rmSync(d, { recursive: true, force: true }); }
  catch {
    Bun.spawnSync(["/bin/chmod", "-R", "u+rwx", d], { env: {}, stderr: "ignore" });
    rmSync(d, { recursive: true, force: true });
  }
}
/** A folder of its own, by its real path, gone after the test. */
export function temp(under = tmpdir()): string {
  const d = realpathSync(mkdtempSync(join(under, "bjh-")));
  goesAfterTheTest(d);
  return d;
}

export function dir(...parts: string[]): string {
  const d = join(...parts);
  mkdirSync(d, { recursive: true });
  return d;
}
export function file(path: string, text = "x"): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}
export function link(path: string, to: string): string { symlinkSync(to, path); return path; }
export const mode = (path: string): string => (statSync(path).mode & 0o777).toString(8);
export { chmodSync as chmod, existsSync as exists };

/** The message of the refusal that a call must end in. */
export function refusal(call: () => unknown, what: string): string {
  try { call(); }
  catch (e) {
    if (e instanceof PathError && e.message !== "") return e.message;
    throw new Error(`${what}: not a refusal`, { cause: e });
  }
  throw new Error(what + " was not refused");
}
export const refused = (call: () => unknown, what: string, says = ""): void => expect(refusal(call, what), what).toContain(says);
export const CALLS = ["read", "write", "stage", "delete"] as const;
export const ask = (p: FilePolicy, call: typeof CALLS[number], x: string): Target => p[call](x);
export const everyCallRefused = (p: FilePolicy, x: string, says = ""): void => { for (const c of CALLS) refused(() => ask(p, c, x), `${c} ${x}`, says); };
export const all: BuildFolder = () => true;
export const none: BuildFolder = () => false;

/**
 * Shows the folders of `top` at `top/vol` too, as macOS shows those of its data volume. The files there are hard links to the
 * ones in `top`, made by `show`; `same` takes two paths for one folder when both exist. Close it, as it counts for the process.
 */
export class SecondPath {
  readonly volume: string;
  /** @param known whether RealPath knows the second paths; else only the disk says that two are one */
  constructor(readonly top: string, known = true) {
    this.volume = dir(top, "vol");
    RealPath.forTests({
      top, volume: known ? this.volume : join(top, "no-volume"),
      same: (a, b) => existsSync(a) && existsSync(b) && realpathSync(b) === b,
      key: p => !existsSync(p) ? null : P.startsWith(p, this.volume) ? P.resolve(top, P.relativize(this.volume, p)) : p,
    });
  }
  of(p: string): string { return P.resolve(this.volume, relative(this.top, p)); }
  show(at = this.top): void {
    dir(this.of(at));
    for (const e of readdirSync(at, { withFileTypes: true })) {
      const p = join(at, e.name);
      if (e.isDirectory()) { if (p !== this.volume) this.show(p); }
      else if (e.isFile() && !existsSync(this.of(p))) linkSync(p, this.of(p));
    }
  }
  close(): void { RealPath.forTests(null); }
}

/** Checks a property on every edge case, then on `tries` made values; a failure names the try, the seed and the input. */
export function forAll(tries: number, edges: readonly string[], make: (g: Gen) => string, check: (v: string) => void): void {
  const seed = Number(process.env["JHARNESS_SEED"] ?? 1212), g = new Gen(seed);
  for (let i = 0; i < edges.length + tries; i++) {
    const v = edges[i] ?? make(g);
    try { check(v); }
    catch (e) { throw new Error(`try ${i + 1}, seed ${seed}, input ${JSON.stringify(v)}: ${(e as Error).message}`, { cause: e }); }
  }
}
