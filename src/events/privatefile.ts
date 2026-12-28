// Files that several sessions change: the user's answers, rules and settings. Who changes one reads it, changes what it read and writes it, all while no other
// JHarness changes a file in that folder; else the later of two answers would take the other away, or bring back one that was taken back.
import { chmodSync, closeSync, constants, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { isNotFound } from "./files.ts";
import { parse, write } from "./json.ts";
import { lock } from "./libc.ts";

/**
 * How long to wait for another change, which takes some milliseconds: longer only when its program was stopped in the middle. The second is for who can't let
 * others go on meanwhile, the prompt among them.
 */
const WAIT_MS = 2000, HOLD_MS = 200;
const open = (folder: string): number => openSync(folder, constants.O_RDONLY | constants.O_DIRECTORY);
const busy = (folder: string): Error => new Error(`another jharness is changing files in ${folder}; nothing was written`);
/**
 * Runs `body`, which waits for nothing, while no other JHarness does so for this folder. The lock is on the folder, as its files are replaced, and goes with this
 * program however it ends. Where the file system has no locks, `body` still runs: it reads right before it writes. When nobody has the lock it has run once this
 * returns.
 */
export async function alone<T>(folder: string, body: () => T): Promise<T> {
  const fd = open(folder);
  try {
    for (const end = performance.now() + WAIT_MS; lock(fd) === "taken"; await Bun.sleep(5)) if (performance.now() > end) throw busy(folder);
    return body();
  } finally { closeSync(fd); }
}
/** The same without letting others go on, for a command that the user typed, who can type it again. */
export function aloneNow<T>(folder: string, body: () => T): T {
  const fd = open(folder);
  try {
    for (const end = performance.now() + HOLD_MS; lock(fd) === "taken"; Bun.sleepSync(2)) if (performance.now() > end) throw busy(folder);
    return body();
  } finally { closeSync(fd); }
}

/** The JSON in a file, or null when there is none. What it throws is a plain Error that names the file: the user can mend that, so it is no crash. */
export function readJson(file: string): unknown {
  let text: string;
  try { text = readFileSync(file, "utf8"); }
  catch (e) {
    if (isNotFound(e)) return null;
    throw new Error("cannot read " + file, { cause: e });
  }
  try { return parse(text); }
  catch (e) { throw new Error(`${file}: ${(e as Error).message}`); }
}
/**
 * Changes a file of JSON that only the user can read, in one step, in folders only the user can enter, up to the .jharness one. `change` gets what the file holds
 * now, null when there is none, and gives what it shall hold, or undefined to leave it. A file that can't be read is left as it is: the error names it.
 */
export async function changeJson(file: string, change: (now: unknown) => unknown): Promise<void> {
  const dir = dirname(file), cannot = (cause: unknown): Error => new Error("cannot write " + file, { cause });
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (let at = dir; ; at = dirname(at)) {
      chmodSync(at, 0o700);
      if (basename(at) === ".jharness" || dirname(at) === at) break;
    }
  } catch (e) { throw cannot(e); }
  await alone(dir, () => {
    const next = change(readJson(file)), tmp = join(dir, `.${basename(file)}-${crypto.randomUUID()}.tmp`);
    if (next === undefined) return;
    try {
      writeFileSync(tmp, write(next) + "\n", { mode: 0o600, flag: "wx" });
      renameSync(tmp, file);
    } catch (e) {
      rmSync(tmp, { force: true });
      throw cannot(e);
    }
  });
}
