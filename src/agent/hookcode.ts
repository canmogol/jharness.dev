// What a JS hook (spec 034, D-022, D-073) is, apart from running it: the code that loads its file and that calls one of its functions, and what a call is
// given.
// The hook runner and the test of a drafted hook (hookfromrule.ts) use the same.
import type { RunResult } from "../engine/agentengine.ts";
import { write, type Fields } from "../events/json.ts";

export const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const MAX_FILE_BYTES = 64 * 1024;
/** The functions a file may define. */
export const FUNCTIONS = ["preTool", "postTool", "stop"] as const;
export type HookFunction = typeof FUNCTIONS[number];

/** The code that loads a hook's file and says which of the three functions it defines. */
export const probeJs = (code: string): string => code + "\n;[typeof preTool, typeof postTool, typeof stop].join(',')";
/** The functions the probe found; an Error when it didn't run or defines none of them. */
export function defined(probe: RunResult): HookFunction[] {
  if (probe.status !== "ok") throw new Error("doesn't run: " + (probe.error ?? probe.status));
  const types = (probe.value ?? "").replaceAll('"', "").split(",");
  if (types.length !== FUNCTIONS.length) throw new Error("doesn't say which functions it defines (is Array.prototype.join replaced?)");
  const all = FUNCTIONS.filter((_, i) => types[i] === "function");
  if (all.length === 0) throw new Error("defines none of preTool, postTool or stop");
  return all;
}
/** The code that runs `fn(input)` after a hook's file and gives back its result as JSON text (null for none). */
export const callJs = (code: string, fn: HookFunction, input: Fields): string => callWith(code, fn, write(write(input)));
/** @param literal the input's JSON text, itself written as JSON: a call's detail may hold megabytes, which its caller writes in slices */
export const callWith = (code: string, fn: HookFunction, literal: string): string =>
  `${code}\n;(function () { const r = ${fn}(JSON.parse(${literal})); return r === undefined || r === null ? 'null' : JSON.stringify(r); })()`;
/** What `preTool(call)` gets. */
export const preToolInput = (agent: string, api: string, kind: string, summary: string, detail: Fields | null): Fields =>
  ({ event: "preTool", agent, api, kind, summary, detail: detail ?? {} });
