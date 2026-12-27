import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { isNotFound } from "./files.ts";
import { parse, write } from "./json.ts";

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
/** Writes a file only the user can read, in one step, in folders only the user can enter, up to the .jharness one. */
export function writeJson(file: string, value: unknown): void {
  const dir = dirname(file), tmp = join(dir, `.${basename(file)}-${crypto.randomUUID()}.tmp`);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (let at = dir; ; at = dirname(at)) {
      chmodSync(at, 0o700);
      if (basename(at) === ".jharness" || dirname(at) === at) break;
    }
    try {
      writeFileSync(tmp, write(value) + "\n", { mode: 0o600, flag: "wx" });
      renameSync(tmp, file);
    } catch (e) {
      rmSync(tmp, { force: true });
      throw e;
    }
  } catch (e) { throw new Error("cannot write " + file, { cause: e }); }
}
