// Spec 079: the functions the model writes, NAME.js in ~/.jharness/functions/ and, in a trusted project, .jharness/functions/. A file's first line is a //
// description; the rest declares `function NAME(…)`. A project function hides a user one of the same name. The folders are read again when a file in them
// changed, so a function saved or edited by hand is in the next block.
import * as ProjectFolder from "../config/projectfolder.ts";
import type { Source } from "../engine/wire.ts";
import * as P from "../events/paths.ts";
import * as UserFiles from "../security/userfiles.ts";
import type { DefinitionDeny, Definitions } from "./denieddefinitions.ts";
import { folder, entries, look, open, shown, stamping, text, Watched, type Loaded, type Scope } from "./extensionfiles.ts";
import { cut, sorted, WS } from "./javatext.ts";

export const NAME = /^[a-z][A-Za-z0-9]{0,39}$/;
export const MAX_FILE_BYTES = 16 * 1024, MAX_FUNCTIONS = 50;
const MAX_DESCRIPTION = 200;

/** One loaded function. */
export interface SavedFunction {
  readonly name: string;
  readonly scope: Scope;
  readonly description: string;
  /** Its `function NAME(…)` line. */
  readonly signature: string;
  readonly code: string;
}
/** The path as the model and the user see it. */
export const path = (f: Pick<SavedFunction, "scope" | "name">): string => `${shown(f.scope, "functions")}${f.name}.js`;
/** Spec 081: the call, fn.files(glob). */
export function call({ name, signature }: SavedFunction): string {
  const params = signature.slice(signature.indexOf("(")), close = params.indexOf(")");
  return `fn.${name}${close >= 0 ? params.slice(0, close + 1) : "()"}`;
}
/** How the system prompt shows it: fn.files(glob) — Lists files. */
export const line = (f: SavedFunction): string => `${call(f)} — ${f.description}`;

/** Checks a function file's shape; an Error says what is wrong. */
export function parse(name: string, scope: Scope, content: string): SavedFunction {
  if (!NAME.test(name)) throw new Error("the name must be a lower-case letter, then letters and digits, at most 40");
  const code = content.replaceAll("\r\n", "\n"), first = P.strip(code.split("\n", 1)[0]!);
  if (!first.startsWith("//") || P.isBlank(first.slice(2))) throw new Error("the first line must be a // comment that describes the function");
  // At the start of a line, white space aside. Looked for backwards from the word, as from each line's start it would take the square of the blank lines.
  const m = new RegExp(`(?<=(?:^|[\\n\\r\\u0085\\u2028\\u2029])[${WS}]*)function[${WS}]+${name}[${WS}]*\\([^\\n]*`).exec(code);
  if (m === null) throw new Error(`it doesn't declare function ${name}(…)`);
  const all = P.strip(m[0]), brace = all.indexOf("{");
  return { name, scope, description: cut(P.strip(first.slice(2)), MAX_DESCRIPTION), signature: brace > 0 ? P.strip(all.slice(0, brace)) : all, code };
}

export class FunctionLibrary {
  readonly #files: Watched<SavedFunction>;
  readonly #home: string;
  readonly #deny: DefinitionDeny;
  /** The workspace, when its functions may load. */
  readonly #project: string | null;

  constructor({ home, workspace, trusted, deny }: Definitions) {
    this.#home = home;
    this.#deny = deny;
    this.#project = trusted && !ProjectFolder.isUsers(home, workspace, "functions") ? workspace : null;
    this.#files = new Watched(this.#stamp.bind(this), this.#load.bind(this));
  }
  *#stamp(): Generator<void, string> {
    return (yield* stamping("user", this.#home, "functions", false)) +
      (this.#project === null ? "" : "\n\n" + (yield* stamping("project", this.#project, "functions", false))) + this.#deny.version;
  }
  *#load(): Generator<void, Loaded<SavedFunction>> {
    const found = new Map<string, SavedFunction>(), errors = new Map<string, string>(), denied = new Map<string, string>();
    yield* read("user", this.#home, this.#deny, found, errors, denied);
    // Nothing in a folder behind a link loads.
    if (this.#project !== null) yield* read("project", this.#project, this.#deny, found, errors, denied);
    const all = [...sorted(found)];
    for (const [, f] of all.slice(MAX_FUNCTIONS)) errors.set(path(f), `more than ${MAX_FUNCTIONS} functions; this one isn't loaded`);
    return { found: new Map(all.slice(0, MAX_FUNCTIONS)), errors: sorted(errors), denied: sorted(denied) };
  }

  /** The loaded functions by name, and why other files didn't load, by shown path; the folders are read again if a file changed. */
  read(): Promise<Loaded<SavedFunction>> { return this.#files.read(); }
  /** What every block gets as `fn`: the functions as they were read last, so `read` comes before each block. */
  readonly sources = (): Source[] => [...this.#files.last.found.values()].map(({ name, code }) => ({ name, code }));
  /** The system prompt's section. */
  async prompt(): Promise<string> {
    const { found } = await this.read();
    return "\n# Your functions\n\nFunctions you or the user saved earlier. Every block has them as fn.NAME(...); they return plain values, so chain them " +
      "with each other and with array "
      + "methods. Use one before writing the same code again, and save code worth reusing with api.saveFunction. api.functions() lists them with " +
        "their files.\n\n"
      + (found.size === 0 ? "None saved yet.\n" : [...found.values()].map(f => `- ${line(f)}\n`).join(""));
  }
  /** Lines for /extensions functions. */
  async describe(): Promise<string[]> { return [...(await this.read()).found.values()].map(f => `  ${line(f)}  (${path(f)})`); }
}

function* read(scope: Scope, base: string, deny: DefinitionDeny, found: Map<string, SavedFunction>, errors: Map<string, string>,
  denied: Map<string, string>): Generator<void, void> {
  const at = folder(base, "functions");
  try {
    using dir = open(scope, base, "functions");
    if (dir === null) return;
    for (const file of yield* entries(scope, base, "functions", dir)) {
      yield;
      if (look(dir, file) === null) continue; // gone meanwhile
      const why = yield* deny.names("functions", scope, file);
      if (why !== null) { denied.set(shown(scope, "functions") + file, why); continue; }
      const name = file.slice(0, -3);
      try {
        const t = text(dir, file, MAX_FILE_BYTES, { irregular: "isn't a regular file", large: "is larger than 16 KB" });
        // Spec 177: a function another user could change would run in every block.
        if (scope === "user") UserFiles.check([at, P.resolve(at, file)]);
        found.set(name, parse(name, scope, t));
      } catch (e) { errors.set(shown(scope, "functions") + file, (e as Error).message); }
    }
  } catch (e) { errors.set(at, "can't be read: " + (e as Error).message); }
}
