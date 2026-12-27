// Golden files (spec 182, D-218). A test renders what it checks as text, normalised so that two runs of the same code give the same
// bytes, and `check` compares it with a checked-in file. A change of the text is either a bug or meant: then rerun with
// JHARNESS_GOLDEN_UPDATE=1, which writes the files instead, and review the diff before committing it.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ENVELOPE } from "../../src/events/bus.ts";
import { Num, parseExact, write, type Exact } from "../../src/events/json.ts";
import { isBlank } from "../../src/events/paths.ts";

export const UPDATE = process.env["JHARNESS_GOLDEN_UPDATE"] === "1";
/** Fields whose values differ between two runs of the same code, and configured limits, which also end in Ms but are kept. */
const VOLATILE = /^(duration|durationMs|\w*Ms|\w*Millis|\w*Nanos|elapsed\w*|pid|port|startedAt|endedAt|at)$/;
const LIMIT = /(timeout|limit|max|min|wallclock|interval|budget|deadline)/i;
const SESSION_ID = /\bs-\d{4}-\d\d-\d\dT\d{6}Z-[0-9a-z]+\b/g, ISO_TIME = /\b\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z\b/g;
/** The session's own temporary folder under the system's. */
const SESSION_TMP = new RegExp(`(?:${[tmpdir(), realpathSync(tmpdir())].map(d => d.replace(/\/$/, "").replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")).join("|")})/jharness-\\w+`, "g");

export type Placeholders = readonly (readonly [path: string, placeholder: string])[];

/** Compares the text with DIR/NAME, or writes it there when updating. */
export function check(dir: string, name: string, actual: string): void {
  const file = join(dir, name);
  if (UPDATE) { mkdirSync(dir, { recursive: true }); writeFileSync(file, actual); return; }
  if (!existsSync(file)) throw new Error(`${file} is missing: run the test with JHARNESS_GOLDEN_UPDATE=1 to write it, then review and commit it`);
  const want = readFileSync(file, "utf8");
  if (want === actual) return;
  const a = want.split("\n"), b = actual.split("\n"), i = a.findIndex((l, n) => l !== b[n]), n = i < 0 ? a.length : i;
  throw new Error(`${name} changed: if that's meant, rerun with JHARNESS_GOLDEN_UPDATE=1 and review the diff\nline ${n + 1}\n- ${a[n]}\n+ ${b[n]}`);
}
/** The folders to replace, as given and by their real paths, longest first, so that one inside another has its own placeholder. */
export const paths = (of: Placeholders): Placeholders =>
  [...new Map(of.flatMap(([p, to]) => [[p, to] as const, ...existsSync(p) ? [[realpathSync(p), to] as const] : []]))].sort((a, b) => b[0].length - a[0].length);
/** A string with the run's folders (from `paths`), session ids and times replaced. */
export function text(s: string, order: Placeholders): string {
  let out = s.replace(SESSION_TMP, "<session-tmp>");
  for (const [p, to] of order) out = out.replaceAll(p, () => to);
  return out.replace(SESSION_ID, "<session>").replace(ISO_TIME, "<time>");
}
function normalise(v: Exact, order: Placeholders): Exact {
  if (typeof v === "string") return text(v, order);
  if (Array.isArray(v)) return v.map(x => normalise(x, order));
  return !(v instanceof Map) ? v : new Map([...v].map(([k, x]) => [k, x instanceof Num && VOLATILE.test(k) && !LIMIT.test(k) ? `<${k}>` : normalise(x, order)]));
}
/**
 * A session log's lines as golden text: one event per line, with the envelope's id, ts and session, the run's folders, durations,
 * process ids and ports, and the body fields named in `masked`, as placeholders.
 */
export function events(lines: readonly string[], of: Placeholders, masked: readonly string[] = []): string {
  const order = paths(of), hidden = new Set(["id", "ts", "session", ...masked.filter(f => !(ENVELOPE as readonly string[]).includes(f))]);
  return lines.filter(l => !isBlank(l)).map(l => {
    const o = parseExact(l) as Map<string, Exact>;
    for (const k of o.keys()) if (hidden.has(k)) o.set(k, `<${k}>`);
    return write(normalise(o, order)) + "\n";
  }).join("");
}
