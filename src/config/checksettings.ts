// The checks section (spec 164, D-200): tool calls JHarness runs by itself after a step that changed files (afterEdit) and
// when the agent would finish its turn (beforeDone).
import { glob } from "../events/glob.ts";
import { isBlank } from "../events/paths.ts";
import { fail, flag, hasControl, section, strip, whole } from "./check.ts";
import { asText, isNumber, isObject, isText, type Node, type Obj, write } from "./jsonread.ts";

/** One api.tool(tool, request) call. */
export interface Check {
  /** The name shown. */
  readonly label: string;
  readonly tool: string;
  /** The request's fields as JSON text, as the agent would write them, without tool, label and paths. */
  readonly request: string;
  /** Globs: the check runs after a step only when a changed path matches one; empty for every change. */
  readonly paths: readonly string[];
}
export interface CheckSettings {
  readonly afterEdit: readonly Check[];
  readonly beforeDone: readonly Check[];
  /** Whether subagents run them too. */
  readonly subagents: boolean;
  /** How many times a failing beforeDone makes the agent go on in one turn. */
  readonly maxContinues: number;
  /** The characters of each check's output the model gets. */
  readonly outputChars: number;
}
export const MAX_CHECKS = 10, MAX_CONTINUES = 5, MIN_OUTPUT_CHARS = 500, MAX_OUTPUT_CHARS = 30_000;
export const DEFAULTS: CheckSettings = { afterEdit: [], beforeDone: [], subagents: false, maxContinues: 2, outputChars: 4000 };
const TOOL_NAME = /^[a-z][a-z0-9-]{0,31}$/, OP_NAME = /^[a-z][A-Za-z0-9:_-]{0,63}$/;

export function parse(n: Node | undefined, source: string): CheckSettings {
  const c = { ...DEFAULTS };
  for (const [key, v] of section(n, source, "checks") ?? []) {
    const where = `${source}: checks.${key}`;
    switch (key) {
      case "afterEdit": case "beforeDone":
        if (!Array.isArray(v)) fail(where + ' must be a list of checks, such as [{"tool": "maven", "op": "test"}]');
        if (v.length > MAX_CHECKS) fail(`${where} has ${v.length} checks; at most ${MAX_CHECKS}`);
        c[key] = v.map((x, i) => check(`${where}[${i}]`, x));
        break;
      case "subagents": c.subagents = flag(v, where + " must be true or false"); break;
      case "maxContinues": c.maxContinues = whole(where, v, 0, MAX_CONTINUES); break;
      case "outputChars": c.outputChars = whole(where, v, MIN_OUTPUT_CHARS, MAX_OUTPUT_CHARS); break;
      default: fail(where + " is not a known setting (known: afterEdit, beforeDone, subagents, maxContinues, outputChars)");
    }
  }
  return c;
}

function check(where: string, v: Node): Check {
  if (!isObject(v)) fail(where + ' must be an object, such as {"tool": "maven", "op": "test"}');
  const tool = v.get("tool"), op = v.get("op"), given = v.get("label"), globs = v.get("paths");
  if (!isText(tool) || !TOOL_NAME.test(tool)) fail(where + '.tool must be a tool\'s name, such as "maven" (jharness tools lists them)');
  if (!isText(op) || !OP_NAME.test(op)) fail(where + '.op must be one of the tool\'s operations, such as "test"');
  if (given !== undefined && (!isText(given) || isBlank(given) || given.length > 60 || hasControl(given))) fail(where + ".label must be text of 1 to 60 characters on one line");
  const paths = globs === undefined ? [] : pathGlobs(where + ".paths", globs), request: Obj = new Map();
  for (const [key, x] of v) {
    if (key === "background" || key === "waitFor") fail(`${where}.${key}: a check runs in the foreground; leave it out`);
    if (key !== "tool" && key !== "label" && key !== "paths") request.set(key, x);
  }
  return { label: given !== undefined ? strip(given) : label(tool, request), tool, request: write(request), paths };
}
function pathGlobs(where: string, v: Node): string[] {
  if (!Array.isArray(v) || v.length === 0 || v.length > 20) fail(where + ' must be a list of 1 to 20 globs, such as ["web/**"]');
  return v.map(g => {
    if (!isText(g) || isBlank(g) || g.length > 200 || g.startsWith("/")) fail(where + ' must hold globs relative to the workspace, such as "web/**" or "*.java"');
    try { glob(g); }
    catch (e) { fail(`${where}: "${g}" is not a glob: ${(e as Error).message}`); }
    return g;
  });
}
/** The default name: the tool, the operation, the other text and number fields, and the folder, such as `npm run lint in web/`. */
export function label(tool: string, request: Obj): string {
  let s = tool, folder = "";
  for (const [key, v] of request) {
    if (key === "folder") folder = asText(v);
    else if (isText(v) || isNumber(v)) s += " " + asText(v);
    else if (v === true) s += " " + key;
  }
  if (folder !== "" && folder !== ".") s += " in " + (folder.endsWith("/") ? folder : folder + "/");
  return s.length > 80 ? s.slice(0, 79) + "…" : s;
}
