// Local crash reports (spec 021 AC-08): a text file for each crash in ~/.jharness/crash/, folder 0700 and file 0600, never sent anywhere. Of the events only
// the
// time, turn and type of the last ones go in, never a body.
import { chmodSync, closeSync, mkdirSync, openSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { arch, release, type } from "node:os";
import { join } from "node:path";
import { isDirectory } from "../events/files.ts";
import { parse } from "../events/json.ts";
import * as P from "../events/paths.ts";
import { readText } from "../events/readtext.ts";
import { VERSION } from "../events/version.ts";
import { asInt, asText, at } from "../net/jsonfields.ts";
import { escape } from "./terminalsafe.ts";

/** Reports kept, and recent events listed in one. */
export const KEEP = 20, RECENT = 30;
export const NOTE = "Check this report before sharing it: exception messages can quote your files, prompts or paths.";
/** Where the crash happened, as far as it is known. */
export interface Context { readonly session: string | null; readonly log: string | null }
export const NOWHERE: Context = { session: null, log: null };
export const dir = (home: string): string => join(home, ".jharness", "crash");

function recent(log: string | null): string[] {
  if (log === null) return [];
  let lines: string[];
  try { lines = readText(log).split("\n"); }
  catch { return []; }
  return lines.filter(l => l !== "").slice(-RECENT - 1).flatMap(l => {
    try { const e = parse(l); return [`${asText(at(e, "ts"))}  t${asInt(at(e, "turn"))}  ${escape(asText(at(e, "type")))}`]; }
    catch { return []; } // a torn last line
  }).slice(-RECENT);
}
/** The error, its stack and what caused it. */
export const trace = (e: unknown): string => e instanceof Error ? `${stack(e)}\n${e.cause === undefined ? "" : "Caused by: " + trace(e.cause)}` : String(e) +
  "\n";
/** Bun leaves the name and message out of a stack at times. */
const stack = (e: Error): string => { const said = `${e.name}: ${e.message}`, s = e.stack ?? ""; return s.startsWith(e.name) ? s : s === "" ?
  said : `${said}\n${s}`; };
/** TypeError: message, on one line. */
export function summary(e: unknown): string {
  if (!(e instanceof Error)) return String(e).split("\n", 1)[0]!;
  return P.isBlank(e.message) ? e.name : `${e.name}: ${e.message.split(/\r\n|\r|\n/, 1)[0]}`;
}

/** Writes a report and removes the oldest beyond KEEP; gives its path. */
export function write(home: string, e: unknown, where: string, c: Context, now = new Date()): string {
  const folder = dir(home);
  for (const p of [join(home, ".jharness"), folder]) if (!isDirectory(p)) mkdirSync(p, { recursive: true, mode: 0o700 });
  chmodSync(folder, 0o700);
  const time = now.toISOString().slice(0, 19), base = `crash-${time.replace(/[-:]/g, "")}Z${c.session === null ? "" : "-" + c.session}`, last = recent(c.log);
  const text = `JHarness crash report\n${NOTE}\n\nversion: ${VERSION}\ntime: ${time}Z\nos: ${type()} ${release()} ${arch()}\nruntime: Bun ${Bun.version}\nthread: ${where}\n` +
    `session: ${c.session ?? "none"}\n${c.log === null ? "" : `session log: ${c.log}\n`}\nException:\n${trace(e)}` +
    (last.length === 0 ? "" : `\nLast events (time, turn, type; bodies left out):\n${last.join("\n")}\n`), at = P.normalize(P.absolute(home));
  for (let i = 0; ; i++) {
    const file = join(folder, `${base}${i === 0 ? "" : "-" + i}.txt`);
    try {
      const fd = openSync(file, "wx", 0o600);
      try { writeFileSync(fd, at.length > 1 ? text.replaceAll(at, "~") : text); }
      finally { closeSync(fd); }
    } catch (x) { if ((x as NodeJS.ErrnoException).code === "EEXIST" && i <= 100) continue; throw x; }
    // Names start with the UTC time, so they sort by age.
    for (const old of readdirSync(folder).filter(n => /^crash-.*\.txt$/.test(n)).sort().reverse().slice(KEEP)) rmSync(join(folder, old), { force: true });
    return file;
  }
}
