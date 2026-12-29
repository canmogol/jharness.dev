// What a script of the page reads of events: each `ev.FIELD`, with the event types of the `case` of a `switch (ev.type)` that it stands under. A plugin of
// `bun lint` as scripts/modules.ts is, for the syntax tree.
import { node, nodes, told, type Context, type Tree } from "../../scripts/modules.ts";

/** `types` is empty where any event may come: outside of such a switch, and in its default. */
export interface Read { readonly types: readonly string[]; readonly field: string; readonly line: number }

const isEvent = (v: unknown): boolean => node(v)?.type === "Identifier" && node(v)!["name"] === "ev";
const keyOf = (n: Tree, key: string): string => { const k = node(n[key])!; return n["computed"] !== true ? k["name"] as string ?? k["value"] : k.type === "Literal" ? k["value"] as string : "[…]"; };
const isType = (v: unknown): boolean => node(v)?.type === "MemberExpression" && isEvent(node(v)!["object"]) && keyOf(node(v)!, "property") === "type";
/** Whether a case's code goes on into the next one's. */
function goesOn(c: Tree): boolean {
  let last = nodes(c["consequent"]).at(-1);
  while (last?.type === "BlockStatement") last = nodes(last["body"]).at(-1);
  return last === undefined || !/^(Break|Return|Throw|Continue)Statement$/.test(last.type);
}
/** The types that a place is read for, by the nearest such switch around it. */
function typesAt(n: Tree): string[] {
  for (let at: Tree | undefined = n; at?.parent; at = at.parent) {
    const s: Tree = at.parent;
    if (at.type !== "SwitchCase" || !isType(s["discriminant"])) continue;
    const cases = nodes(s["cases"]), out: string[] = [];
    for (let i = cases.indexOf(at); i >= 0 && (cases[i] === at || goesOn(cases[i]!)); i--) {
      const test = node(cases[i]!["test"]);
      if (test === null) return [];
      out.unshift(String(test["value"]));
    }
    return out;
  }
  return [];
}
function create(c: Context): Record<string, (n: Tree) => void> {
  const reads: Read[] = [], read = (n: Tree, field: string): void => { reads.push({ types: typesAt(n), field, line: n.loc.start.line }); };
  return {
    MemberExpression(n) { if (isEvent(n["object"]) && !isType(n)) read(n, keyOf(n, "property")); },
    VariableDeclarator(n) { if (isEvent(n["init"]) && node(n["id"])!.type === "ObjectPattern") for (const p of nodes(node(n["id"])!["properties"])) read(p, p.type === "Property" ? keyOf(p, "key") : "..."); },
    "Program:exit"(n) { c.report({ node: n, message: JSON.stringify(reads) }); },
  };
}
export default { meta: { name: "page" }, rules: { list: { create } } };

export const pageReads = (root: string, file: string): readonly Read[] => told({ name: "page", path: import.meta.path }, root, [file]).get(file) as Read[];
