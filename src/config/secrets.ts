// Secret lookup (D-042): the environment first, then ~/.jharness/secrets with NAME=value lines. The file is read only if it
// is a regular file owned by the user with mode 0600. Values are never logged, shown or put in an error message.
import { constants, lstatSync, type Stats } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import * as F from "../events/files.ts";
import { isBlank } from "../events/paths.ts";
import { ConfigError, fail, strip } from "./check.ts";
import { readText, reason } from "../events/readtext.ts";

export type Lookup = (name: string) => string | null | undefined;
interface Me { readonly uid: number; readonly username: string }
export const fileFor = (home: string): string => join(home, ".jharness", "secrets");

export class Secrets {
  readonly #env: Lookup;
  readonly #file: ReadonlyMap<string, string>;
  constructor(env: Lookup, file: ReadonlyMap<string, string>) {
    this.#env = env;
    this.#file = file;
  }
  /** The secret, or null. */
  get(name: string): string | null {
    const v = this.#env(name) ?? "";
    return isBlank(v) ? this.#file.get(name) ?? null : v;
  }
  /** The file's value when it doesn't count, as the environment has one; else null. */
  overruled(name: string): string | null { return isBlank(this.#env(name) ?? "") ? null : this.#file.get(name) ?? null; }
  /** The names in the file only, for whatever prints it. */
  toString(): string { return `Secrets[${[...this.#file.keys()].join(", ")}]`; }
  toJSON(): string { return this.toString(); }
  [Symbol.for("nodejs.util.inspect.custom")](): string { return this.toString(); }
}

/** @param me the user the file must belong to */
export function load(home: string, env: Lookup, me: Me = userInfo()): Secrets {
  const f = fileFor(home), check = (s: Stats): void => checkFile(f, s, me);
  if (!F.isThere(f)) return new Secrets(env, new Map());
  let text: string;
  // Checked on what is opened, never through a link, so that no other file is read than the one that was looked at.
  try { text = readText(f, { check, flags: constants.O_NOFOLLOW }); }
  catch (e) {
    if (e instanceof ConfigError) throw e;
    // What can't be opened is mostly a link, a socket, or a file with another mode or owner.
    if (F.isThere(f)) check(lstatSync(f));
    fail(`cannot read ${f}: ${reason(e, f)}`);
  }
  const file = new Map<string, string>(), lines = text.split(/\r\n|\r|\n/);
  for (const [i, line] of lines.entries()) {
    const t = strip(line), eq = t.indexOf("="), name = strip(t.slice(0, Math.max(eq, 0)));
    if (t === "" || t.startsWith("#")) continue;
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) fail(`${f} line ${i + 1}: expected NAME=value`);
    file.set(name, strip(t.slice(eq + 1)));
  }
  return new Secrets(env, file);
}
function checkFile(f: string, s: Stats, me: Me): void {
  if (!s.isFile()) fail(f + " must be a regular file, not a link or folder");
  if (s.uid !== me.uid) fail(`${f} is owned by ${F.userName(s.uid)}, not ${me.username}`);
  const mode = [..."rwxrwxrwx"].map((c, i) => s.mode >> (8 - i) & 1 ? c : "-").join("");
  if (mode !== "rw-------") fail(`${f} has mode ${mode}; secrets must be readable by you only: chmod 600 ${f}`);
}
