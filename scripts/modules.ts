// What each file imports and exports, read from its syntax tree: `modules(root, folders)`. The tree is the linter's, so this file is also a plugin of
// `bun lint`, with one rule that reports a file's list as its message.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

/** Names that a file takes from another; "*" is every one, where nobody can tell which. */
export interface Import { readonly from: string; readonly names: readonly string[]; readonly dynamic: boolean }
/** A name that a file declares itself; `own` says whether the file uses it too, outside of what declares it. */
export interface Export { readonly name: string; readonly line: number; readonly own: boolean }
export interface Module {
  readonly imports: readonly Import[];
  readonly exports: readonly Export[];
  /** Those it hands on: `name` of the other file as `as`; "*" as "*" for `export * from`. */
  readonly passes: readonly { readonly from: string; readonly name: string; readonly as: string }[];
}

/** A node of the tree, as far as it is looked at here. */
export interface Tree {
  readonly type: string;
  readonly parent: Tree;
  readonly start: number;
  readonly end: number;
  readonly loc: { readonly start: { readonly line: number } };
  readonly [field: string]: unknown;
}
interface Variable { readonly name: string; readonly references: readonly { readonly identifier: Tree }[]; readonly defs: readonly { readonly node: Tree }[] }
export interface Context {
  readonly sourceCode: { getDeclaredVariables(n: Tree): readonly Variable[] };
  report(o: { node: Tree; message: string }): void;
}
export const node = (v: unknown): Tree | null => (v as Tree | null | undefined) ?? null, nodes = (v: unknown): readonly Tree[] => (v as readonly Tree[] | undefined) ?? [];
/** A name in an import or an export, which may be written as text. */
const nameOf = (v: unknown): string => { const n = v as { name?: string; value?: unknown }; return n.name ?? `${n.value as string}`; };

/** The part of a whole module that is taken where it is used as `n`. */
function part(n: Tree): string {
  const p = n.parent;
  if (p.type === "MemberExpression" && p["object"] === n && (p["computed"] !== true || node(p["property"])!.type === "Literal")) return nameOf(p["property"]);
  return p.type === "TSQualifiedName" && p["left"] === n ? nameOf(p["right"]) : "*";
}
const ofVariable = (vs: readonly Variable[]): string[] => vs.flatMap(v => v.references.map(r => r.identifier).filter(i => i.parent.type !== "VariableDeclarator" || i.parent["id"] !== i).map(part));
const usedAt = (v: Variable): boolean => v.references.some(r => !v.defs.some(d => r.identifier.start >= d.node.start && r.identifier.end <= d.node.end));
/** What is taken of an import(), when it is awaited where it stands. */
function awaited(n: Tree, c: Context): string[] {
  const a = n.parent, p = a.parent;
  if (a.type !== "AwaitExpression") return ["*"];
  if (p.type !== "VariableDeclarator") return [part(a)];
  const id = node(p["id"])!;
  if (id.type === "Identifier") return ofVariable(c.sourceCode.getDeclaredVariables(p));
  return id.type === "ObjectPattern" ? nodes(id["properties"]).map(x => x.type === "Property" && x["computed"] !== true ? nameOf(x["key"]) : "*") : ["*"];
}

function create(c: Context): Record<string, (n: Tree) => void> {
  const imports: Import[] = [], exports: Export[] = [], passes: { from: string; name: string; as: string }[] = [];
  const source = (n: Tree): string => node(n["source"])!["value"] as string, take = (from: string, names: readonly string[], dynamic = false): void => { imports.push({ from, names: [...new Set(names)], dynamic }); };
  return {
    ImportDeclaration(n) {
      take(source(n), nodes(n["specifiers"]).flatMap(s => s.type === "ImportSpecifier" ? [nameOf(s["imported"])] : s.type === "ImportDefaultSpecifier" ? ["default"]
        : ofVariable(c.sourceCode.getDeclaredVariables(s))));
    },
    ImportExpression(n) {
      const from = node(n["source"])!;
      if (from.type === "Literal") take(source(n), awaited(n, c), true);
    },
    TSImportType(n) {
      const from = node(n["source"]) ?? node(node(n["argument"])!["literal"])!, q = node(n["qualifier"]);
      let first = q;
      while (first?.type === "TSQualifiedName") first = node(first["left"]);
      take(from["value"] as string, [first === null ? "*" : nameOf(first)]);
    },
    ExportAllDeclaration(n) {
      const as = node(n["exported"]);
      if (as === null) passes.push({ from: source(n), name: "*", as: "*" });
      else { exports.push({ name: nameOf(as), line: n.loc.start.line, own: false }); take(source(n), ["*"]); }
    },
    ExportDefaultDeclaration(n) { exports.push({ name: "default", line: n.loc.start.line, own: false }); },
    ExportNamedDeclaration(n) {
      const d = node(n["declaration"]), { line } = n.loc.start;
      if (d?.type === "VariableDeclaration") exports.push(...c.sourceCode.getDeclaredVariables(d).map(v => ({ name: v.name, line, own: usedAt(v) })));
      else if (d !== null) { const name = nameOf(d["id"]); exports.push({ name, line, own: c.sourceCode.getDeclaredVariables(d).some(v => v.name === name && usedAt(v)) }); }
      for (const s of nodes(n["specifiers"])) {
        if (node(n["source"]) !== null) passes.push({ from: source(n), name: nameOf(s["local"]), as: nameOf(s["exported"]) });
        else exports.push({ name: nameOf(s["exported"]), line: s.loc.start.line, own: false });
      }
    },
    "Program:exit"(n) { c.report({ node: n, message: JSON.stringify({ imports, exports, passes }) }); },
  };
}
export default { meta: { name: "modules" }, rules: { list: { create } } };

/** What a plugin's rule `list` says of each file, by its path from `root`. Neither the settings there nor a comment has a say. */
export function told(plugin: { readonly name: string; readonly path: string }, root: string, files: readonly string[]): Map<string, unknown> {
  const own = mkdtempSync(join(tmpdir(), "modules-")), config = join(own, "bunfig.toml"), rule = plugin.name + "/list";
  try {
    writeFileSync(config, `[lint]\nplugins = [${JSON.stringify(plugin.path)}]\n[lint.rules]\n"${rule}" = "error"\n`);
    const p = Bun.spawnSync([process.execPath, `--config=${config}`, "lint", "--no-inline-config", "--no-ignore", "--all", "-f", "json", ...files],
      { cwd: root, stdout: "pipe", stderr: "pipe", env: { PATH: process.env["PATH"] } });
    if (p.exitCode !== 1) throw new Error(`bun lint ended with ${p.exitCode}: ${p.stderr.toString()}`);
    const all = JSON.parse(p.stdout.toString()) as { filePath: string; messages: { ruleId: string | null; message: string }[] }[];
    return new Map(all.map(({ filePath, messages }) => {
      const list = messages.find(m => m.ruleId === rule);
      if (list === undefined) throw new Error(`${filePath} can't be read: ${messages[0]?.message}`);
      return [relative(root, filePath), JSON.parse(list.message)];
    }));
  } finally { rmSync(own, { recursive: true, force: true }); }
}
/** The files with code in these folders. */
export const modules = (root: string, folders: readonly string[]): Map<string, Module> => told({ name: "modules", path: import.meta.path }, root, folders) as Map<string, Module>;
