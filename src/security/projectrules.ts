// "Always for this project" approvals (D-040), in <home>/.jharness/projects/<project-hash>/permissions.json. Only this file
// adds allow rules; nothing in the repository can.
import { join } from "node:path";
import type { Fields, Kind, Operation } from "./operation.ts";
import { projectFolder } from "../events/sessionlog.ts";
import { changeJson, readJson } from "../events/privatefile.ts";

/** The field a rule's key is in: the path for writes and deletes, else the git operation, "<tool> <op>" or "<METHOD> <host>". */
const FIELD: Partial<Record<Kind, "path" | "op">> =
  { "write": "path", "delete": "path", "git-write": "op", "build": "op", "http-write": "op", "mcp": "op" };
export interface Rule { readonly kind: Kind; readonly key: string }
export const ruleJson = (r: Rule): Fields => ({ kind: r.kind, [FIELD[r.kind]!]: r.key });

const object = (v: unknown): v is Fields => typeof v === "object" && v !== null;
/** A field of the call as text, or null when it isn't there. */
const text = (op: Operation, name: string): string | null => {
  const v = op.detail?.[name];
  return v === undefined || v === null ? null : `${v as string}`;
};
/** Spec 079: api.moveFile, whose detail has the source as `from` and the target as `path`. */
const moves = (op: Operation): boolean => op.kind === "write" && text(op, "from") !== null && text(op, "path") !== null;

/** The rule that would cover this operation, or null if it can't be made permanent. */
export function ruleFor(op: Operation): Rule | null {
  const field = FIELD[op.kind];
  // Spec 079: a move changes two paths, so no single rule covers it, and an "always" saves none.
  if (field === undefined || moves(op)) return null;
  const key = text(op, field);
  return key === null ? null : { kind: op.kind, key };
}

export class ProjectRules {
  readonly #file: string;
  readonly #rules: Rule[] = [];
  private constructor(file: string) { this.#file = file; }

  static fileFor(home: string, workspace: string): string {
    return join(home, ".jharness", "projects", projectFolder(workspace), "permissions.json");
  }
  static load(home: string, workspace: string): ProjectRules {
    const r = new ProjectRules(ProjectRules.fileFor(home, workspace));
    r.#rules.push(...rulesIn(r.#file, readJson(r.#file)));
    return r;
  }
  #has(kind: Kind, key: unknown): boolean { return this.#rules.some(r => r.kind === kind && r.key === key); }

  allows(op: Operation): boolean {
    const paths = op.detail?.["paths"];
    // Spec 180: an api.code edit of several files is allowed only when a saved rule allows writing each of them.
    if (op.kind === "write" && text(op, "path") === null && Array.isArray(paths) && paths.length > 0)
      return paths.every(p => this.#has("write", p));
    // Saved rules allow a move only when they allow writing both paths.
    if (moves(op)) return this.#has("write", text(op, "path")) && this.#has("write", text(op, "from"));
    const r = ruleFor(op);
    return r !== null && this.#has(r.kind, r.key);
  }
  /**
   * Adds the rule here at once, and in the file to those that other sessions saved; a rule that somebody took out of the file since stays out. When the file
   * can't be changed it says why, and the rule counts for this session only: whoever calls tells the user.
   */
  async add(rule: Rule): Promise<void> {
    if (this.#has(rule.kind, rule.key)) return;
    this.#rules.push(rule);
    await changeJson(this.#file, root => {
      const now = rulesIn(this.#file, root);
      return now.some(r => r.kind === rule.kind && r.key === rule.key) ? undefined : { allow: [...now, rule].map(ruleJson) };
    });
  }
}
/** The rules in the file's JSON; one that isn't known is an error, so that nobody takes the file for a shorter one. */
function rulesIn(file: string, root: unknown): Rule[] {
  const allow = object(root) ? root["allow"] : null;
  return (object(allow) ? Object.values(allow) : []).map(n => {
    const kind = object(n) ? n["kind"] as Kind : null, field = kind !== null && Object.hasOwn(FIELD, kind) ? FIELD[kind] : undefined;
    const key = field && (n as Fields)[field];
    if (typeof key !== "string") throw new Error(`${file}: unknown rule ${JSON.stringify(n)}`);
    return { kind: kind!, key };
  });
}
