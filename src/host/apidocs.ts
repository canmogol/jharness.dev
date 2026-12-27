// api.d.ts in two forms (spec 086). The system prompt gets it without the types whose doc comment starts with @help;
// api.help(name) gives one method or type in full, with every type it uses.
// @ts-expect-error TS2846: a declaration file, read here as text
import apiDeclaration from "../../assets/api.d.ts" with { type: "text" };
import { strip } from "../events/paths.ts";

/** One top-level type or interface, or one method of `api`: its doc comment and its declaration. */
interface Unit { name: string; doc: string; declaration: string; helpOnly: boolean; method: boolean }
const text = ({ doc, declaration }: Unit): string => doc === "" ? declaration : `${doc.replaceAll("/** @help\n", "/**\n").replaceAll("/** @help ", "/** ")}\n${declaration}`;
/** A method's lines without the two spaces of `declare const api`. */
const unindented = (s: string): string => s.split("\n").map(l => l.startsWith("  ") ? l.slice(2) : l).join("\n");

/** The shipped api.d.ts. */
export const declaration = apiDeclaration as string;

export class ApiDocs {
  readonly #types = new Map<string, Unit>();
  readonly #methods = new Map<string, Unit>();

  constructor(readonly source: string) {
    const lines = source.split("\n");
    let doc = "", inDoc = false, inApi = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!, t = strip(line);
      /** The lines from this one to the first that `ends` it. */
      const through = (ends: (l: string) => boolean): string => {
        const from = i;
        while (!ends(lines[i]!) && i + 1 < lines.length) i++;
        return lines.slice(from, i + 1).join("\n");
      };
      const statement = (l: string): boolean => strip(l).endsWith(";");
      if (inDoc || t.startsWith("/**")) {
        doc = inDoc ? `${doc}\n${line}` : line;
        inDoc = !t.endsWith("*/");
        continue;
      }
      const name = (inApi ? /^  (\w+)\(/ : /^(?:type|interface) (\w+)/).exec(line)?.[1];
      if (inApi) {
        if (name !== undefined) this.#methods.set(name, { name, doc, declaration: through(statement), helpOnly: false, method: true });
        else if (t === "};") inApi = false;
      } else if (line.startsWith("declare const api")) inApi = true;
      else if (name !== undefined) {
        const whole = through(line.startsWith("interface") ? l => l === "}" : statement);
        this.#types.set(name, { name, doc, declaration: whole, helpOnly: doc.startsWith("/** @help"), method: false });
      } else if (t === "") continue; // a doc comment may have a blank line after it
      doc = "";
    }
  }

  /** The types only api.help shows, in file order. */
  helpOnly(): string[] { return [...this.#types.values()].filter(u => u.helpOnly).map(u => u.name); }
  /** Every method of `api`, in file order. */
  methods(): string[] { return [...this.#methods.keys()]; }

  /**
   * The form for the system prompt: the help-only types (each with its doc comment and the blank line after it) are left out, and
   * one comment before `declare const api` names them.
   */
  prompt(): string {
    let out = this.source;
    for (const u of this.#types.values()) {
      if (!u.helpOnly) continue;
      const whole = `${u.doc}\n${u.declaration}\n\n`, at = out.indexOf(whole);
      if (at < 0) throw new Error("api.d.ts: can't leave out " + u.name);
      out = out.slice(0, at) + out.slice(at + whole.length);
    }
    const names = this.helpOnly();
    return names.length === 0 ? out : out.replaceAll("declare const api", () =>
      `/** Described by api.help(NAME), with the methods that use them: ${names.join(", ")}. */\n\ndeclare const api`);
  }

  /**
   * api.help(name): a method or type with every type it uses, in a `ts` block; "jharness" gives the guide.
   * @param guide the commands and options the user types, or null when there is none
   */
  help(name: string | null, guide: string | null): string {
    let n = strip(name ?? "");
    if (n.startsWith("api.")) n = n.slice(4);
    if (n.endsWith("()")) n = n.slice(0, -2);
    if (/^jharness$/i.test(n)) {
      if (guide === null) throw new Error("the JHarness guide isn't available in this session");
      return "What the user can type in JHarness; you can't run these, the user types them.\n\n" + guide;
    }
    const first = this.#methods.get(n) ?? this.#types.get(n);
    if (first === undefined)
      throw new Error(`api.help knows no ${n === "" ? "empty name" : `"${n}"`}: give a method such as "saveAgent", a type such as "AgentRequest", or "jharness" for the user's commands`);
    // Grows while it is gone through: a type's own types come too.
    const seen = new Map([[first.name, first]]);
    for (const u of seen.values()) for (const [word] of `${u.declaration} ${u.doc}`.matchAll(/\b[A-Z]\w+\b/g)) {
      const used = this.#types.get(word);
      if (used !== undefined && !seen.has(word)) seen.set(word, used);
    }
    const all = [...seen.values()].map(u => u.method ? `// api.${u.name}\n${unindented(text(u))}` : text(u)).join("\n\n");
    // Without the white space at the end alone.
    return `\`\`\`ts\n${strip("." + all).slice(1)}\n\`\`\``;
  }
}

let shippedDocs: ApiDocs | null = null;
/** Of the shipped api.d.ts. */
export const shipped = (): ApiDocs => shippedDocs ??= new ApiDocs(declaration);
