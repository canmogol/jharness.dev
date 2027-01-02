// Spec 079: api.functions, api.saveFunction and api.deleteFunction. A request is checked first, as loading would, so the user is asked only about a change that
// can be made. A project function is decided like a file write; a user function always asks (`user` in the detail says which).
import type { EventBus, Origin } from "../events/bus.ts";
import { utf8, write } from "../events/json.ts";
import * as P from "../events/paths.ts";
import { inSlices } from "../events/slices.ts";
import { unified } from "../host/diffs.ts";
import { asText } from "../net/jsonfields.ts";
import { Caller, type PermissionGate } from "../security/permissions.ts";
import { ask, checkCode, HIDES, hidesUsers, unchanged, type Asked } from "./askedchange.ts";
import { refuse, type Definitions } from "./denieddefinitions.ts";
import { defaultScope, folder, forChange, isFile, notOther, putAll, request, scopeOf, was, writable, type Scope, type Was } from "./extensionfiles.ts";
import { MAX_FILE_BYTES, MAX_FUNCTIONS, NAME, parse, path, type FunctionLibrary } from "./functionlibrary.ts";

/** Runs a function's code once, with every change refused and its other calls through the caller's gate, and gives `typeof NAME`; throws why it can't. */
export type Checker = (name: string, code: string, gate: PermissionGate) => Promise<string>;

/** A checked change. */
export interface Change extends Asked {
  readonly name: string;
  readonly scope: Scope;
  /** The new text; null for a delete. */
  readonly text: string | null;
  readonly before: Was;
  /** What is done to what. */
  readonly what: string;
}
const FOLDER = [".jharness", "functions"];

export class FunctionStore {
  constructor(private readonly at: Definitions, private readonly library: FunctionLibrary, private readonly checker: Checker, private readonly bus: EventBus,
    private readonly origin: () => Origin) {}
  #base(scope: Scope): string { return scope === "user" ? this.at.home : this.at.workspace; }

  /** api.functions(). */
  async list(): Promise<string> {
    const { found, errors } = await this.library.read();
    return write({
      functions: [...found.values()].map(f => ({ name: f.name, scope: f.scope, description: f.description, signature: f.signature, path: path(f) })),
      errors: [...errors].map(([path, error]) => ({ path, error })),
    });
  }

  /**
   * Checks a save or delete request; throws for a bad one.
   *
   * @param run whether the code is run: not for a second check of the same one
   */
  async check(json: string | null, remove: boolean, gate: PermissionGate, run = true): Promise<Change> {
    const q = await request(json, remove ? '{name: "files"}' : '{name: "files", description: "…", code: "function files(glob) {…}"}',
      remove ? ["name", "scope"] : ["name", "description", "code", "scope"], false);
    const name = asText(q["name"]).replace(/^fn\./, ""), file = name + ".js";
    if (!NAME.test(name)) throw new Error('"name" is a lower-case letter, then letters and digits, at most 40 (it becomes fn.NAME)');
    const denied = (scope: Scope): Promise<string | null> => inSlices(this.at.deny.names("functions", scope, file));
    const scope = scopeOf(this.at, "functions", asText(q["scope"], defaultScope(this.at, remove, await denied("project") !== null,
      base => isFile(P.resolve(folder(base, "functions"), file))))), shown = path({ name, scope });
    refuse(await denied(scope), "function", name);
    const before = ((): Was => {
      using dir = forChange(this.#base(scope), FOLDER, false);
      return was(dir, file);
    })(), there = before.text !== null || before.why !== null;
    if (remove) {
      if (!there) throw new Error(`there is no ${"scope" in q ? scope + " " : ""}function ${name}`);
      const what = `delete fn.${name} (${shown})`;
      return { name, scope, text: null, before, what, ...await ask([{ path: shown, before, after: null }], what, "", scope) };
    }
    const description = P.strip(asText(q["description"])), code = q["code"];
    if (description === "" || description.includes("\n")) throw new Error('"description" is one line that says what the function does and returns');
    if (typeof code !== "string" || P.isBlank(code)) throw new Error(`"code" declares function ${name}(…)`);
    const text = `// ${writable("description", description)}\n${P.strip(writable("code", code))}\n`;
    if (utf8(text).length > MAX_FILE_BYTES) throw new Error("the function is larger than 16 KB");
    const { found } = await this.library.read();
    if (!there && found.size >= MAX_FUNCTIONS && !found.has(name)) throw new Error(`there are already ${MAX_FUNCTIONS} functions; delete one first`);
    checkCode(file, text);
    let type = "function";
    try {
      parse(name, scope, text);
      if (run) type = await this.checker(name, text, gate);
    } catch (e) { throw new Error("the function wouldn't load: " + (e as Error).message); }
    if (type !== "function") throw new Error(`the code doesn't declare function ${name}(…)`);
    const what = `${there ? "replace" : "save"} fn.${name} (${shown})`, hides = !there && scope === "project" && await hidesUsers(this.at, "functions", [[file, () => denied("user")]]);
    return { name, scope, text, before, what, ...await ask([{ path: shown, before, after: text }], what, `${hides ? HIDES : ""}, whose code runs in each block that calls fn.${name}`, scope, scope === "project") };
  }

  /** After the gate's yes: makes the change and says what happened, as JSON. */
  async apply(c: Change): Promise<string> {
    const { name, scope, text, before } = c, file = name + ".js";
    let change = "deleted";
    {
      using dir = forChange(this.#base(scope), FOLDER, text !== null);
      unchanged(f => was(dir, f), new Map([[file, before]]));
      if (text === null) {
        if (dir === null) throw new Error("there is no function " + name);
        dir.deleteFile(file);
      } else {
        change = notOther(dir!, file) ? "replaced" : "saved";
        putAll(dir!, new Map([[file, text]]));
      }
    }
    // As the one who saved it, so that it shows where what that one writes does, and not again after a question that showed it.
    this.bus.publish({ agent: Caller.current(), turn: this.origin().turn }, "function.changed", { name, scope, change,
      // Decided like a write, perhaps without a question: then the views show it as they show one.
      ...scope === "project" && { path: path(c), diff: await unified(path(c), before.text, text), ...text === null && { deleted: true } } });
    const error = (await this.library.read()).errors.get(path(c));
    return write({ function: "fn." + name, change, path: path(c), error });
  }
}
