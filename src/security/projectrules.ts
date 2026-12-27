// "Always for this project" approvals (D-040), in <home>/.jharness/projects/<project-hash>/permissions.json. Only this file
// adds allow rules; nothing in the repository can.
import { join } from "node:path";
import type { Fields, Kind, Operation } from "./operation.ts";
import { projectFolder } from "../events/sessionlog.ts";
import { readJson, writeJson } from "../events/privatefile.ts";

/** The field a rule's key is in: the path for writes and deletes, else the git operation, "<tool> <op>" or "<METHOD> <host>". */
const FIELD: Partial<Record<Kind, "path" | "op">> =
  { "write": "path", "delete": "path", "git-write": "op", "build": "op", "http-write": "op", "mcp": "op" };
export interface Rule { readonly kind: Kind; readonly key: string }
export const ruleJson = (r: Rule): Fields => ({ kind: r.kind, [FIELD[r.kind]!]: r.key });

const object = (v: unknown): v is Fields => typeof v === "object" && v !== null;
/** A field of the call as text, or null when it isn't there. */
const text = (op: Operation, name: string): string | null => {
  const v = op.detail?.[name];
  return v === undefined || v === null ? null : String(v);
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
    const r = new ProjectRules(ProjectRules.fileFor(home, workspace)), root = readJson(r.#file);
    const allow = object(root) ? root["allow"] : null;
    for (const n of object(allow) ? Object.values(allow) : []) {
      const kind = object(n) ? n["kind"] as Kind : null, field = kind !== null && Object.hasOwn(FIELD, kind) ? FIELD[kind] : undefined;
      const key = field && (n as Fields)[field];
      if (typeof key !== "string") throw new Error(`${r.#file}: unknown rule ${JSON.stringify(n)}`);
      r.#rules.push({ kind: kind!, key });
    }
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
  /** Adds the rule and writes the file (0700 folders, 0600 file, written atomically). */
  add(rule: Rule): void {
    if (this.#has(rule.kind, rule.key)) return;
    this.#rules.push(rule);
    writeJson(this.#file, { allow: this.#rules.map(ruleJson) });
  }
}
