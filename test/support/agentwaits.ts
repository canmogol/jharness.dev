// Waits in agent code, a hook or a command file that last until something is so, or until the test ends them. No clock can do that: agent code sees whole
// seconds only (src/engine/worker/realm.js), so a wait "for 700 ms" there ends at the next full second, after 0 to 1,000 ms.
import { join } from "node:path";
import type { Event } from "../../src/events/bus.ts";
import { file } from "./help.ts";

/** Runs until the JavaScript holds. The counting between two looks keeps the api calls and their events few; nothing may depend on how long it takes. */
export const runsUntil = (ok: string): string => `while (!(${ok})) { for (let i = 0, n = 0; i < 1e7; i++) n ^= i; }`;
/** Runs until the test calls `letGo` with the same name. It looks for a file in the workspace with `api.stat`, which asks nobody in any mode. */
export const runsUntilLetGo = (name = "go"): string => runsUntil(`JSON.parse(api.stat('${name}.now')).exists`);
export const letGo = (root: string, name = "go"): void => void file(join(root, name + ".now"), "");
/** How often code has looked whether it was let go: once it did, it is known to run. */
export const looks = (events: readonly Event[], name = "go"): number =>
  events.filter(e => e.type === "api.call" && e.body["summary"] === `stat ${name}.now`).length;

/** The least a wait by `Date` may name: it ends up to a second early, and one that is only there to be stopped has to be far longer than that. */
const LEAST_MS = 3000;
const NOW = String.raw`(?:Date\.now\(\)|new Date(?:\(\))?(?:\.getTime\(\)|\.valueOf\(\))?)`;
const SINCE = new RegExp(String.raw`${NOW}\s*-\s*[\w.]+\s*[<>]=?\s*(?:(\d[\d_]*)(?![\w.]|\s*[*/+-]))?`, "g");
const LOOPS = /\b(?:while|for)\s*(?=\((?!\s*(?:const|let|var)\b[^;=]*\s(?:of|in)\s))/g;
/** From an opening bracket to the end of its pair, whatever is quoted in between; to the end of the text when it has none. */
function pair(text: string, at: number): number {
  for (let i = at, depth = 0; i < text.length; i++) {
    if ("([{".includes(text[i]!)) depth++;
    else if (")]}".includes(text[i]!) && --depth === 0) return i + 1;
  }
  return text.length;
}
/**
 * The waits in a file's text that look at `Date` and name less than `LEAST_MS`, or a time that isn't written there; and the loops that look at it and await
 * nothing, as only agent code has them. As `line: code`. Code of the tests' own measures with `performance.now()`.
 */
export function shortWaits(text: string): string[] {
  const found = new Map<number, string>(), long = (code: string): boolean => {
    const all = [...code.matchAll(SINCE)];
    return all.length > 0 && all.every(m => Number((m[1] ?? "0").replaceAll("_", "")) >= LEAST_MS);
  };
  const add = (at: number, code: string): void => {
    const line = text.slice(0, at).split("\n").length;
    if (!found.has(line)) found.set(line, `${line}: ${code.replace(/\s+/g, " ").slice(0, 100)}`);
  };
  for (const m of text.matchAll(SINCE)) if (!long(m[0])) add(m.index, m[0]);
  for (const m of text.matchAll(LOOPS)) {
    const from = m.index + m[0].length, to = pair(text, from), condition = text.slice(from, to);
    if (!new RegExp(NOW).test(condition) || long(condition)) continue;
    const body = to + /^\s*/.exec(text.slice(to))![0].length, end = text[body] === "{" ? pair(text, body) : text.indexOf(";", body) + 1 || text.length;
    if (!/\bawait\b/.test(text.slice(from, end))) add(m.index, text.slice(m.index, to));
  }
  return [...found].sort(([a], [b]) => a - b).map(([, s]) => s);
}
