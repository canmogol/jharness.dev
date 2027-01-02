// Spec 069: api.commands, api.saveCommand and api.deleteCommand. A request is checked first, so the user is asked only about a change that can be made; the
// change is made after the gate's yes (a config change: always asked). The project's commands are saved only in a trusted project, since an untrusted one
// doesn't load them.
import type { EventBus, Origin } from "../events/bus.ts";
import { utf8, write } from "../events/json.ts";
import * as P from "../events/paths.ts";
import { inSlices } from "../events/slices.ts";
import { asText } from "../net/jsonfields.ts";
import type { PermissionGate } from "../security/permissions.ts";
import { ask, checkCode, HIDES, hidesUsers, unchanged, type Asked } from "./askedchange.ts";
import { MAX_FILE_BYTES, NAME, type Command, type CommandRunner } from "./commandrunner.ts";
import { refuse, type Definitions } from "./denieddefinitions.ts";
import { folder, forChange, isFile, look, notOther, putAll, request, scopeOf, shown, was, writable, type Scope, type Was } from "./extensionfiles.ts";

/** A checked change. */
export interface Change extends Asked {
  readonly name: string;
  readonly kind: Command["kind"];
  readonly scope: Scope;
  readonly text: string;
  readonly remove: boolean;
  /** What is done to what. */
  readonly what: string;
  readonly path: string;
  readonly before: Was;
}
const FOLDER = [".jharness", "commands"], KINDS = ["md", "js"] as const;

export class CommandStore {
  /**
   * @param runner the loaded commands now
   * @param reload loads them again, after a change
   */
  constructor(private readonly at: Definitions,
    private readonly runner: () => CommandRunner | Promise<CommandRunner>, private readonly reload: () => Promise<void>,
    private readonly bus: EventBus,
    private readonly origin: () => Origin) {}
  #base(scope: Scope): string { return scope === "user" ? this.at.home : this.at.workspace; }

  /** api.commands(): every loaded command, and apart from them (spec 079) the files that didn't load, so that the model can fix them. */
  async list(): Promise<string> {
    const { commands, errors } = await this.runner();
    return write({
      commands: [...commands.values()].map(c => ({ name: c.name, command: "/c-" + c.name, kind: c.kind, source: c.source, description: c.description })),
      errors: [...errors].map(([path, error]) => ({ path, error })),
    });
  }

  /** Why a command's file doesn't load when a deny list names it. */
  #denied(scope: Scope, file: string): Promise<string | null> { return inSlices(this.at.deny.names("commands", scope, file)); }
  /**
   * The scope of a call that gives none: the project, but for a delete where only the user has one. A project's own on the deny list is left out, so that the
   * user's of the same name can be saved and deleted.
   */
  async #defaultScope(name: string, saved: string, remove: boolean): Promise<Scope> {
    const { home, workspace, trusted } = this.at, there = (base: string, file: string): boolean => isFile(P.resolve(folder(base, "commands"), file));
    if (!remove && await this.#denied("project", `${name}.${saved}`) === null) return "project";
    for (const file of KINDS.map(k => `${name}.${k}`)) {
      if (remove && trusted && there(workspace, file) && await this.#denied("project", file) === null) return "project";
      if (there(home, file)) return "user";
    }
    return trusted || !remove ? "project" : "user";
  }

  /**
   * Checks a save or delete request; throws for a bad one.
   *
   * @param run whether a script is run: not for a second check of the same text
   */
  async check(json: string | null, remove: boolean, gate: PermissionGate, run = true): Promise<Change> {
    const q = await request(json, '{name: "review", text: "…"}', remove ? ["name", "scope"] : ["name", "text", "kind", "scope"], false),
      name = asText(q["name"]).replace(/^c-/, "");
    if (!NAME.test(name)) throw new Error("\"name\" uses lower-case letters, digits and '-', starting with a letter, at most 40 (it becomes /c-NAME)");
    const scope = scopeOf(this.at, "commands", asText(q["scope"], await this.#defaultScope(name, asText(q["kind"], "md"), remove))),
      path = (kind: string): string => `${shown(scope, "commands")}${name}.${kind}`;
    // One that the deny list names is as if it weren't there: it doesn't load.
    const denied = { md: await this.#denied(scope, name + ".md"), js: await this.#denied(scope, name + ".js") };
    if (remove) {
      using dir = forChange(this.#base(scope), FOLDER, false);
      refuse(denied.md && denied.js, "command", name);
      const kind = KINDS.find(k => denied[k] === null && dir !== null && look(dir, `${name}.${k}`)?.isFile);
      if (kind === undefined) throw new Error(`there is no ${"scope" in q ? scope + " " : ""}command ${name}`);
      const before = was(dir, `${name}.${kind}`), what = `delete /c-${name} (${path(kind)})`;
      return { name, kind, scope, text: before.text ?? "", remove, what, path: path(kind), before, ...await ask([{ path: path(kind), before, after: null }], what, "", scope) };
    }
    forChange(this.#base(scope), FOLDER, false)?.close();
    const kind = asText(q["kind"], "md"), { text } = q, file = `${name}.${kind}`, other = `${name}.${kind === "md" ? "js" : "md"}`;
    if (kind !== "md" && kind !== "js") throw new Error('"kind" is md (a prompt) or js (a run(args) function)');
    refuse(denied[kind], "command", name);
    if (typeof text !== "string" || P.isBlank(text)) throw new Error('"text" is the command file\'s content');
    if (utf8(writable("text", text)).length > MAX_FILE_BYTES) throw new Error('"text" is larger than 64 KB');
    if (kind === "js") checkCode(file, text);
    const now = (): Was => {
      using dir = forChange(this.#base(scope), FOLDER, false);
      // A message about the other file would tell that there is one; a hidden one doesn't load beside this.
      if (dir && denied[kind === "md" ? "js" : "md"] === null && look(dir, other)) throw new Error(`${other} already defines /c-${name}; delete it first`);
      return was(dir, file);
    };
    now();
    if (run) try { await (await this.runner()).check(name, kind, file, text, gate); }
    catch (e) { throw new Error("the command wouldn't load: " + (e as Error).message); }
    const before = now(), there = before.text !== null || before.why !== null, what = `${there ? "replace" : "save"} /c-${name} (${path(kind)})`, hides = !there && scope === "project"
      && await hidesUsers(this.at, "commands", KINDS.map(k => [`${name}.${k}`, f => this.#denied("user", f)]));
    const then = (hides ? HIDES : "") + (kind === "md" ? `, which goes to the agent as your words when you type /c-${name}` : `, whose code runs when you type /c-${name}`);
    return { name, kind, scope, text, remove, what, path: path(kind), before, ...await ask([{ path: path(kind), before, after: text }], what, then, scope) };
  }

  /** After the user's yes: makes the change, reloads the commands and says what happened, as JSON. */
  async apply({ name, kind, scope, text, remove, path, before }: Change): Promise<string> {
    const file = `${name}.${kind}`;
    let change = "deleted";
    {
      using dir = forChange(this.#base(scope), FOLDER, !remove);
      unchanged(f => was(dir, f), new Map([[file, before]]));
      if (remove) {
        if (dir === null) throw new Error("there is no command " + name);
        dir.deleteFile(file);
      } else {
        change = notOther(dir!, file) ? "replaced" : "saved";
        putAll(dir!, new Map([[file, text]]));
      }
    }
    await this.reload();
    this.bus.publish(this.origin(), "command.changed", { name, scope, kind, change });
    return write({ command: "/c-" + name, change, path, error: (await this.runner()).errors.get(path) });
  }
}
