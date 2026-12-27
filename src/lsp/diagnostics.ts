// What a language server says of a file, as the user and the model read it.
import type { LanguageServer } from "../config/languageserversettings.ts";
import * as P from "../events/paths.ts";
import { asInt, asText, at, own, type Json } from "../process/serverjson.ts";

export const MESSAGE_CHARS = 300;
/** The most of a message that its first line is looked for in: one may have megabytes. */
const MESSAGE_READ = 64 * 1024;
/** The most of a source or a code that is shown. */
const TAG_CHARS = 200;
/** Spec 225: what to do when a Maven project misses something on this computer; the guide's section has the commands. */
export const GET_MISSING = "Maven hasn't downloaded that to this computer; how to get it: user guide, Missing Maven plugins";
/** The most of a message that is looked at for MISSING. */
const LOOKED_AT = 2000;
const COORDINATES = "[A-Za-z0-9_.-]{1,200}(?::[A-Za-z0-9_.-]{1,200}){2,4}";
/** How jdtls says that a plugin, a dependency, or a parent or imported POM isn't in the local repository. */
const MISSING = new RegExp(`\\bPlugin ${COORDINATES} or one of its dependencies could not be resolved|\\bMissing artifact ${COORDINATES}`
  + `|\\bNon-resolvable (?:parent|import) POM\\b[^\\n]{0,600}? could not be resolved: ${COORDINATES}`);

/** One diagnostic, with its line and column counted from 1. It holds no part of the server's message, which may be large. */
export interface Diagnostic {
  readonly line: number;
  readonly column: number;
  /** 1 is an error, 2 a warning. */
  readonly severity: number;
  /** The message's first line, cut to MESSAGE_CHARS. */
  readonly message: string;
  /** What found it, and its code there. */
  readonly tag: string;
  /** Whether it says that a Maven project needs something that isn't on this computer. */
  readonly missing: boolean;
}
/** A message's first line, cut, with a mark where there was more. */
export function firstLine(message: string): string {
  let m = P.strip(message.slice(0, MESSAGE_READ));
  const nl = m.indexOf("\n");
  if (nl >= 0) m = P.strip(m.slice(0, nl)) + " …";
  return m.length > MESSAGE_CHARS ? m.slice(0, MESSAGE_CHARS) + "…" : m;
}
export function diagnostic(d: Json): Diagnostic {
  const start = at(d, "range", "start"), message = asText(at(d, "message"), ""), part = (n: string): string => asText(at(d, n), "").slice(0, TAG_CHARS);
  return {
    line: asInt(at(start, "line")) + 1 | 0, column: asInt(at(start, "character")) + 1 | 0, severity: asInt(at(d, "severity"), 1),
      message: own(firstLine(message)),
    tag: own(P.strip(`${part("source")} ${part("code")}`)), missing: MISSING.test(message.slice(0, LOOKED_AT)),
  };
}
export const isError = (d: Diagnostic): boolean => d.severity === 1;
export const isWarning = (d: Diagnostic): boolean => d.severity === 2;
/** `12:5: error: message`, for a list of code actions. */
export function shortly(d: Json): string {
  const { line, column, severity, message } = diagnostic(d);
  return `${line}:${column}: ${["warning", "info", "hint"][severity - 2] ?? "error"}: ${message}`;
}
/**
 * Spec 225: whether an error says that a Maven project needs a plugin, a dependency or a parent that isn't on this computer. Its text
 * comes from the server and the project, so it only decides whether to add GET_MISSING.
 */
export const missesFromMaven = (file: string, d: Diagnostic): boolean => isError(d) && d.missing && P.fileName(file) === "pom.xml";

export const label = (s: LanguageServer): string => `${s.name} (${s.command})`;
export const count = (n: number, what: string): string => `${n} ${what}${n === 1 ? "" : "s"}`;
/** Milliseconds as seconds with one digit, half of one rounded up. */
export const seconds = (ms: number): string => `${(Math.floor((ms + 50) / 100) / 10).toFixed(1)} s`;
