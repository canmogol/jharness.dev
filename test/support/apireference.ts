// Spec 065: builds docs/api.md from api.d.ts, the file the model gets, so the reference can't drift from it. ApiReferenceTest compares
// the two. To write the file: scripts/api-reference.sh
import { declaration } from "../../src/host/apidocs.ts";

/** The place the original has it, which the document names. */
const SOURCE = "assets/api.d.ts";
/** A top-level type or interface: its name and its source text, comment included. */
interface Type { name: string; text: string }
/** A member of `declare const api`; `doc` is its comment as prose. */
interface Method { name: string; params: string; result: string; doc: string }
interface Parsed { overview: string; types: Type[]; methods: Method[] }

export function parse(dts: string): Parsed {
  // Spec 086: the @help tag only keeps a type out of the system prompt; the reference shows it as written.
  const lines = dts.replaceAll("/** @help\n", "/**\n").replaceAll("/** @help ", "/** ").split("\n"), types: Type[] = [], methods: Method[] = [];
  let overview: string | null = null, comment = "", i = 0;
  /** The lines from i to `end`, past which i goes on. */
  const take = (end: number): string => { const text = lines.slice(i, end + 1).join("\n") + "\n"; i = end + 1; return text; };
  const commentEnd = (): number => { let end = i; while (!lines[end]!.includes("*/")) end++; return end; };
  while (i < lines.length) {
    const line = lines[i]!, type = /^(type|interface)\s+(\w+)/.exec(line);
    if (line.trim().startsWith("/**")) {
      comment = take(commentEnd());
      if (overview === null) {
        overview = prose(comment);
        comment = "";
      }
    } else if (type !== null) {
      types.push({ name: type[2]!, text: (comment + take(type[1] === "interface" ? closing(lines, i) : typeEnd(lines, i))).trimEnd() });
      comment = "";
    } else if (line.startsWith("declare const api")) {
      let doc = "";
      for (i++; !lines[i]!.startsWith("};");) {
        const member = lines[i]!;
        if (member.trim().startsWith("/**")) { doc = prose(take(commentEnd())); continue; }
        const m = /^\s+(\w+)\((.*)\):\s*(.+);\s*$/.exec(member);
        if (m !== null) methods.push({ name: m[1]!, params: m[2]!.trim(), result: m[3]!.trim(), doc });
        else if (member.trim() !== "") throw new Error(`api.d.ts: can't read the api member line "${member}"`);
        if (m !== null) doc = "";
        i++;
      }
      i++;
    } else if (line.trim() !== "") throw new Error(`api.d.ts: can't read the line "${line}"`);
    else i++;
  }
  return { overview: overview ?? "", types, methods };
}
/** The line of the } that closes the interface starting at `start`. */
function closing(lines: string[], start: number): number {
  const end = lines.indexOf("}", start);
  if (end < 0) throw new Error(`api.d.ts: interface at line ${start + 1} never closes`);
  return end;
}
/** The line that ends the type alias starting at `start`: a ; outside brackets, strings and comments. */
function typeEnd(lines: string[], start: number): number {
  let depth = 0, inComment = false;
  for (let n = start; n < lines.length; n++)
    for (const [part] of lines[n]!.matchAll(/\/\*|\*\/|"[^"]*"|[({[\])};]/g)) {
      if (part === "*/") inComment = false;
      else if (inComment) continue;
      else if (part === "/*") inComment = true;
      else if ("({[".includes(part)) depth++;
      else if (")}]".includes(part)) depth--;
      else if (part === ";" && depth === 0) return n;
    }
  throw new Error(`api.d.ts: type at line ${start + 1} never ends`);
}
/** A doc comment as one paragraph. */
export const prose = (comment: string): string =>
  comment.split("\n").map(l => l.trim().replace(/^\/\*\*/, "").replace(/\*\/$/, "").trim().replace(/^\*\s?/, "").trim()).filter(s => s !== "").join(" ");
/** `path: string, part?: ReadPart` becomes `path, part?`. */
export function paramNames(params: string): string {
  const names: string[] = [];
  let depth = 0, current = "";
  for (const ch of params === "" ? "" : params + ",") {
    if ("({[".includes(ch)) depth++;
    else if (")}]".includes(ch)) depth--;
    if (ch !== "," || depth > 0) current += ch;
    else {
      names.push(current.split(":")[0]!.trim());
      current = "";
    }
  }
  return names.join(", ");
}
export const firstSentence = (doc: string): string => { const m = /\.(\s|$)/.exec(doc); return m === null ? doc : doc.slice(0, m.index + 1); };

export function render(dts: string): string {
  const { overview, types, methods } = parse(dts), known = new Set(types.map(t => t.name));
  const row = (m: Method): string => `| [\`${m.name}(${paramNames(m.params)})\`](#${m.name.toLowerCase()}) | ${firstSentence(m.doc).replaceAll("|", "\\|")} |\n`;
  const section = (m: Method): string => {
    const refs = [...new Set(`${m.params} ${m.result}`.match(/\b[A-Z]\w*\b/g))].filter(n => known.has(n)).map(n => `[\`${n}\`](#${n.toLowerCase()})`);
    return `\n### ${m.name}\n\n\`\`\`ts\napi.${m.name}(${m.params}): ${m.result}\n\`\`\`\n\n${m.doc}\n${refs.length === 0 ? "" : `\nTypes: ${refs.join(", ")}\n`}`;
  };
  return `# The \`api\` reference

<!-- Generated from ${SOURCE} by scripts/api-reference.sh; ApiReferenceTest checks it. Don't edit it by hand. -->

Agent code reaches the project only through \`api\`. The model gets the same declarations in its system prompt. Each method is listed below, then the types they take and return.

${overview}

## Methods

| Method | What it does |
| --- | --- |
${methods.map(row).join("")}${methods.map(section).join("")}
## Types

As declared. Results named \`...Json\` are JSON strings: call \`JSON.parse\` on them.
${types.map(t => `\n### ${t.name}\n\n\`\`\`ts\n${t.text}\n\`\`\`\n`).join("")}`;
}

export const DOC = import.meta.dir + "/../../docs/api.md";
if (import.meta.main) await Bun.write(DOC, render(declaration));
