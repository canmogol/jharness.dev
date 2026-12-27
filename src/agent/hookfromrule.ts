// Spec 167 (D-203): a rule written in an instruction file, turned into a hook the host enforces. This finds the rules, writes the model's prompt, reads its
// reply and runs the drafted hook against the reply's test cases; the session publishes the events and writes the file only after the user's yes.
//
// Instruction files are a stranger's and may have a megabyte in one line, so the original's patterns are taken apart where they would go over it again and
// again.
import type { RunResult } from "../engine/agentengine.ts";
import { type Fields, isObject, parse as parseJson, parseInSlices, utf8, write } from "../events/json.ts";
import * as P from "../events/paths.ts";
import { inSlices } from "../events/slices.ts";
import { asText, at } from "../net/jsonfields.ts";
import * as Hook from "./hookcode.ts";
import { due, LINE_ENDS, lines, oneLine, WS } from "./javatext.ts";
import type { InstructionFile } from "./systemprompt.ts";

/** A rule found in an instruction file: its text and the file it came from. */
export interface Rule { readonly text: string; readonly file: string }
/** One test case from the model: a call the hook must refuse (block) or let through (allow). */
export interface Case { readonly expect: "block" | "allow"; readonly api: string; readonly kind: string; readonly summary: string; readonly detail: Fields }
/** How one case went: `error` when the hook threw, `limit` for a sandbox limit, `skipped` when it wasn't run after one. */
export interface CaseResult { readonly c: Case; readonly outcome: "block" | "allow" | "error" | "limit" | "skipped"; readonly reason: string | null;
  readonly passed: boolean }
/** The model's reply, read: a hook and its cases, or why the rule can't be one, or what was wrong with the reply. */
export type Reply = { readonly name: string; readonly source: string;
  readonly cases: readonly Case[] } | { readonly cannot: string } | { readonly problem: string };
/** A drafted hook after its test, for the user to save or not. */
export interface Draft {
  readonly rule: string;
  readonly name: string | null;
  readonly source: string | null;
  readonly scope: "user" | "project";
  readonly path: string | null;
  /** The path as the user reads it: ~/.jharness/hooks/NAME.js or .jharness/hooks/NAME.js. */
  readonly shown: string | null;
  readonly results: readonly CaseResult[];
  readonly cannot: string | null;
  /** Why it can't be saved (the reply, the hook's load, a failed case), or null when it can. */
  readonly problem: string | null;
}
/** Whether the user may be asked to save it: it ran, and every case passed. */
export const ready = (d: Draft): boolean => d.cannot === null && d.problem === null;
export const passed = (d: Draft): number => d.results.filter(r => r.passed).length;

/** At most this many rules are listed; a longer rule is cut. */
export const MAX_RULES = 40, RULE_CHARS = 300;
/** The cases one draft may have. */
const MAX_CASES = 20;

const HAS_LINE_END = new RegExp(`[${LINE_ENDS}]`);
/** A line that opens or closes a fenced block. */
function fenceOf(line: string): { fence: string; info: string } | null {
  const m = FENCE.exec(line);
  return m === null || HAS_LINE_END.test(line.slice(m[0].length)) ? null : { fence: m[1]!, info: m[2]! };
}
const FENCE = new RegExp(`^[ \\t]{0,3}(\`{3,}|~{3,})[ \\t]*([^${WS}\`]*)`);
const closes = (f: { fence: string; info: string } | null, open: string): boolean => f !== null && f.fence[0] === open[0] && f.fence.length >= open.length &&
  f.info === "";
/** A list item's mark and the white space after it. */
const MARKER = new RegExp(`^[${WS}]*(?:[-*+]|\\d{1,3}[.)])[${WS}]+`);
/** Words that make a sentence a rule: at its start, or anywhere in it. */
const START = /^(?:never|always|don['’]t|do not|avoid|only|no|must)\b/i, INSIDE = /\b(?:must|must not|never|always|don['’]t|do not|shall not)\b/i;
const SENTENCE_END = /(?<=[.!?]) (?=[A-Z`*])/;

/**
 * The imperative rules in instruction files, in file order: list items and sentences that start with or contain never, always, must, don't or do not (or start
 * with only, avoid or no). Code blocks, tables, headings and HTML comments are skipped; Markdown emphasis is dropped; a rule found twice is listed once.
 * @param files each file's name (as /context names it) and text
 */
export const rules = (files: readonly InstructionFile[]): Promise<Rule[]> => inSlices((function* () {
  const out: Rule[] = [], seen = new Set<string>();
  let i = 0;
  for (const f of files) for (const item of items(f.text)) {
    if (due(i++)) yield;
    if (item !== null) for (const s of plain(item).split(SENTENCE_END)) {
      const t = P.strip(s), text = t.length > RULE_CHARS ? t.slice(0, RULE_CHARS - 1) + "…" : t, key = text.toLowerCase();
      if (due(i++)) yield;
      if (t.length <= 8 || !START.test(t) && !INSIDE.test(t) || seen.has(key)) continue;
      seen.add(key);
      if (out.push({ text, file: f.name }) === MAX_RULES) return out;
    }
  }
  return out;
})());
/** The text as list items and paragraphs, each on one line; null for a line that ends none, where its reader may pause. */
function* items(text: string): Generator<string | null> {
  let parts: string[] = [], inList = false, fence: string | null = null, comment = false;
  const flush = function* (): Generator<string> { if (parts.length > 0) yield parts.join(" "); parts = []; };
  for (const raw of lines(text)) {
    yield null;
    const line = P.strip("." + raw).slice(1), f = fenceOf(line);
    if (fence !== null) { if (closes(f, fence)) fence = null; continue; }
    if (f !== null) { yield* flush(); fence = f.fence; continue; }
    if (comment) { comment = !line.includes("-->"); continue; }
    const t = P.strip(line);
    if (t.startsWith("<!--")) { yield* flush(); comment = !t.includes("-->"); continue; }
    if (t === "" || /^[#|]/.test(t) || /^[-=*_]{3,}$/.test(t)) { yield* flush(); inList = false; continue; }
    const m = MARKER.exec(line), item = m === null ? null : line.slice(m[0].length);
    if (item !== null && !HAS_LINE_END.test(item)) {
      yield* flush();
      parts.push(P.strip(item));
      inList = true;
      continue;
    }
    // A paragraph right after a list starts its own item.
    if (inList && !P.isBlank(raw[0]!)) { yield* flush(); inList = false; }
    parts.push(t.replace(new RegExp(`^>+[${WS}]*`), ""));
  }
  yield* flush();
}
/** Markdown emphasis and links dropped: `**Never** push` reads `Never push`. */
const plain = (s: string): string => P.strip(oneLine(unlinked(s.replace(/\*\*|__/g, "").replace(EMPHASIS, ""))));
const EMPHASIS = new RegExp(`(?<![\\w*])\\*(?=[^${WS}])|(?<=[^${WS}])\\*(?![\\w*])`, "g");
/** Each [text](address) as its text. */
function unlinked(s: string): string {
  let out = "", from = 0;
  for (let open = s.indexOf("["); open >= 0; open = s.indexOf("[", from)) {
    const close = s.indexOf("]", open), linked = s[close + 1] === "(", end = linked ? s.indexOf(")", close + 2) : close;
    if (close < 0 || end < 0) break;
    // Without an address after it, this `]` ends no link, whichever bracket before it is taken for its start.
    out += linked ? s.slice(from, open) + s.slice(open + 1, close) : s.slice(from, close + 1);
    from = end + 1;
  }
  return out + s.slice(from);
}

/** The prompt of the turn that drafts the hook. */
export function prompt(text: string, file: string | null): string {
  const rule = P.strip(text).replaceAll("\n", "\n    "), from = file === null || P.isBlank(file) ? "" : `\n\n    (from ${file})`;
  return `[/hook-from-rule] Turn this rule into a JHarness hook, if a program can check it:

    ${rule}${from}

A hook is a JavaScript file that defines preTool(call). JHarness runs it in its own sandbox before every api call of every agent, with call = {agent, api, \
kind, summary, detail}. detail holds the call's arguments: for api.writeFile(path, text) and api.editFile it is {path, diff}; for api.git({op: "push", ref: \
"main"}) it is that object; for api.tool it has the tool and its arguments; for api.readFile it is {path}. kind is one of read, write, git-read, git-write, \
build, http, http-write, delete, mcp, agent, session or config. preTool returns {block: "why, and what to do instead"} to refuse the call, or null to let it \
through; it can't approve anything. The hook must decide from the call alone: don't call api in it. You may read files or api.help() to learn the fields, but \
write nothing: JHarness tests the hook and asks the user before it saves it.

Reply with two blocks and nothing that runs:
1. A block marked hook (\`\`\`hook, not \`\`\`js, which would run) with the whole file.
2. A \`\`\`json block: {"name": "short-lower-case-name", "cases": [{"expect": "block", "call": {"api": "git", "kind": "git-write", "detail": {"op": "push", \
"ref": "main"}}}, {"expect": "allow", "call": {…}}]}, with at least two calls the hook must block and two it must allow.

If a program can't check the rule from a call's api, kind and arguments (style, naming taste, judgment, how to write or explain things), reply only with a \
\`\`\`json block {"cannot": "why, in one sentence"}.
`;
}

/** The fenced blocks of a reply: each one's first info word and its text, null for a hook that is too large anyway. */
function* blocks(reply: string): Generator<void, { info: string; body: string | null }[]> {
  const out: { info: string; body: string | null }[] = [];
  let open: { fence: string; info: string } | null = null, body: string[] = [], i = 0;
  for (const line of lines(reply)) {
    if (due(i++)) yield;
    const f = fenceOf(line);
    if (open === null) [open, body] = [f, []];
    else if (closes(f, open.fence)) {
      const info = open.info.toLowerCase(), large = info === "hook" && body.reduce((n, l) => n + l.length, 0) > Hook.MAX_FILE_BYTES;
      out.push({ info, body: large ? null : body.join("") });
      open = null;
    } else body.push(line + "\n");
  }
  return out;
}
/** Reads the model's reply: a hook block and a json block with the name and cases, or {"cannot": …}. */
export async function parse(reply: string | null): Promise<Reply> {
  const problem = (problem: string): Reply => ({ problem });
  if (reply === null || P.isBlank(reply)) return problem("the model gave no reply");
  const all = await inSlices(blocks(reply));
  let json: unknown;
  for (const b of all) if (b.info === "json" && b.body !== null) {
    try { json = await parseInSlices(b.body); }
    catch (e) { return problem("its json block isn't JSON: " + (e as Error).message); }
  }
  if (isObject(json) && (json["cannot"] ?? null) !== null) return { cannot: P.strip(asText(json["cannot"])) || "a program can't check it" };
  const hook = all.find(b => b.info === "hook"), source = hook?.body ?? "";
  if (hook?.body === null) return problem("the hook is larger than 64 KB");
  if (P.isBlank(source)) return problem("the reply has no block marked hook");
  if (utf8(source).length > Hook.MAX_FILE_BYTES) return problem("the hook is larger than 64 KB");
  if (!isObject(json)) return problem("the reply has no json block with the name and the cases");
  const name = P.strip(asText(json["name"])), given = json["cases"];
  if (!Hook.NAME.test(name)) return problem(`the name "${name}" isn't a hook name (lower-case letters, digits and '-', such as no-push-main)`);
  if (!Array.isArray(given) || given.length === 0) return problem("the reply has no cases");
  if (given.length > MAX_CASES) return problem(`the reply has ${given.length} cases; at most ${MAX_CASES}`);
  const cases: Case[] = [];
  for (const c of given as unknown[]) {
    const expect = asText(at(c, "expect")), call = at(c, "call"), api = asText(at(call, "api")), d = at(call, "detail"), detail = isObject(d) ? d : {};
    if (expect !== "block" && expect !== "allow" || api === "") return problem("each case needs expect (block or allow) and a call with an api: " + write(c));
    cases.push({ expect, api, kind: asText(at(call, "kind"), kindOf(api, detail)), summary: asText(at(call, "summary"), `${api} ${write(detail)}`), detail });
  }
  if (new Set(cases.map(c => c.expect)).size < 2) return problem("the cases need at least one call to block and one to allow");
  return { name, source, cases };
}
const KINDS: Readonly<Record<string, string>> = {
  readFile: "read", listFiles: "read", search: "read", stat: "read", readContext: "read", writeFile: "write", editFile: "write", moveFile: "write",
    deleteFile: "delete", deleteFolder: "delete",
  tool: "build", fetch: "http", mcp: "mcp", spawnAgent: "agent",
};
/** The kind a call of `api` has when the case doesn't say. */
export function kindOf(api: string, detail: Fields): string {
  if (api === "git") return ["status", "diff", "log", "show", "branch", "blame"].includes(asText(detail["op"])) ? "git-read" : "git-write";
  if (api === "http") return ["GET", "HEAD", ""].includes(asText(detail["method"]).toUpperCase()) ? "http" : "http-write";
  return Object.hasOwn(KINDS, api) ? KINDS[api]! : "session";
}

/**
 * Runs the drafted hook as the hook runner would: loads it (it must define preTool), then calls preTool once for each case, each in a fresh context. A case
 * that hits a sandbox limit ends the run; the rest are skipped. An Error says why the hook doesn't load.
 * @param run runs code in the hook's engine, with every api call refused
 */
export async function test(source: string, cases: readonly Case[], run: (js: string) => Promise<RunResult>): Promise<CaseResult[]> {
  if (!Hook.defined(await run(Hook.probeJs(source))).includes("preTool")) throw new Error("it defines no preTool(call), so it can't refuse a call");
  const out: CaseResult[] = [];
  let stopped = false;
  for (const c of cases) {
    if (stopped) { out.push({ c, outcome: "skipped", reason: "not run: an earlier case hit a sandbox limit", passed: false }); continue; }
    const r = await run(Hook.callJs(source, "preTool", Hook.preToolInput("main", c.api, c.kind, c.summary, c.detail)));
    if (r.status !== "ok") {
      stopped = r.status !== "error";
      // A pre-tool hook that fails blocks the call (fail closed), but a hook that fails isn't one to save.
      out.push({ c, outcome: stopped ? "limit" : "error", reason: stopped ? `hit a sandbox limit (${r.limit ?? r.status})` : "threw: " + r.error,
        passed: false });
      continue;
    }
    let v: unknown = null;
    try { v = parseJson(r.value ?? ""); }
    catch { /* no answer, which blocks nothing */ }
    const why = isObject(v) ? v["block"] ?? null : null, outcome = why === null ? "allow" : "block";
    out.push({ c, outcome, reason: why === null ? null : asText(why), passed: outcome === c.expect });
  }
  return out;
}
/** One line for a case: ✓ should block: git {"op":"push","ref":"main"} — blocked: pushing to main…. */
export function line({ c, outcome, reason, passed }: CaseResult): string {
  const call = `${c.api} ${write(c.detail)}`, got = outcome === "allow" ? "allowed" : outcome !== "block" ? reason
    : `blocked${P.isBlank(reason ?? "") ? "" : ": " + reason}`;
  return `${passed ? "✓" : "✗"} should ${c.expect}: ${call.length > 100 ? call.slice(0, 99) + "…" : call} — ${got}`;
}
