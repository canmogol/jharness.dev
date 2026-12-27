// Spec 144 (D-179): the project's instruction files for the system prompt. The listed files (the `instructions` setting, AGENTS.md unless set) are read in
// order, then the workspace's JHARNESS.md, always last. Each path must be relative and inside the workspace after its links are followed, a regular file of at
// most 1 MiB, not on the deny list and not under .jharness/; a refused path is a warning, a missing file is skipped. Each file goes in cut at MEMORY_CHARS; the
// listed files together at most TOTAL_CHARS.
import * as F from "../events/files.ts";
import * as P from "../events/paths.ts";
import { decode } from "../events/readtext.ts";
import { inSlices } from "../events/slices.ts";
import { openForReading } from "../host/plainfiles.ts";
import { FilePolicy } from "../security/filepolicy.ts";
import * as Spelling from "../security/spelling.ts";
import { PathError, type Workspace } from "../security/workspace.ts";
import { cut, JHARNESS_MD, MAX_BYTES, type InstructionFile } from "./systemprompt.ts";

/** The most characters the listed files (not JHARNESS.md) put in the prompt together. */
export const TOTAL_CHARS = 64 * 1024;

/** A listed path that wasn't read, and why. */
export interface Refused { readonly path: string; readonly reason: string }
/** One line for the start-up warning. */
export const line = (r: Refused): string => `instruction file ${r.path} isn't read: ${r.reason}`;
export interface Loaded {
  /** The setting's list for the profile, as written. */
  readonly listed: readonly string[];
  /** What goes into the prompt, in order, JHARNESS.md last. */
  readonly files: readonly InstructionFile[];
  /** Listed paths that don't exist (a missing JHARNESS.md isn't one). */
  readonly missing: readonly string[];
  readonly refused: readonly Refused[];
}
export const NONE: Loaded = { listed: [], files: [], missing: [], refused: [] };

/**
 * Reads the listed files and then JHARNESS.md from the workspace.
 * @param home the session's home, whose .jharness no file reaches (spec 212), or null
 */
export const read = (ws: Workspace, home: string | null, deny: readonly string[], listed: readonly string[],
  projectDeny: readonly string[] = []): Promise<Loaded> => inSlices((function* () {
  const policy = new FilePolicy(ws, { deny, projectDeny, home }), files: InstructionFile[] = [], missing: string[] = [], refused: Refused[] = [], seen = new Set<string>();
  /** The file's text the first time it comes, or null. */
  const fresh = (path: string): string | null => {
    const r = one(ws, policy, path);
    if (r === null) { if (path !== JHARNESS_MD) missing.push(path); }
    else if ("reason" in r) refused.push(r);
    else if (!P.isBlank(r.text) && !seen.has(r.real)) { seen.add(r.real); return r.text; }
    return null;
  };
  let total = 0;
  for (const p of listed) {
    if (p === JHARNESS_MD) continue;
    yield;
    const whole = fresh(p);
    if (whole === null) continue;
    if (total >= TOTAL_CHARS) { refused.push({ path: p, reason: `the listed files already fill the ${TOTAL_CHARS / 1024} KB they may take together` });
      continue; }
    let text = cut(whole);
    if (total + text.length > TOTAL_CHARS) text = `${text.slice(0, TOTAL_CHARS - total)}\n[cut: the listed instruction files take at most ` +
      `${TOTAL_CHARS / 1024} KB together]`;
    total += text.length;
    files.push({ name: p, text });
  }
  const own = fresh(JHARNESS_MD);
  if (own !== null) files.push({ name: JHARNESS_MD, text: cut(own) });
  return { listed: [...listed], files, missing, refused };
})());

/** A file read: its real path and its whole text; or why it isn't; or null for one that doesn't exist. */
export function one(ws: Workspace, policy: FilePolicy, path: string): { readonly real: string; readonly text: string } | Refused | null {
  const refuse = (reason: string): Refused => ({ path, reason });
  let rel: string;
  try { rel = P.of(path); }
  catch { return refuse("not a valid path"); }
  if (/^[/\\~]/.test(path)) return refuse("only paths relative to the workspace are read");
  if (P.names(rel).includes("..")) return refuse('".." isn\'t allowed; name a file inside the workspace');
  const norm = P.normalize(rel).replaceAll("\\", "/");
  if (Spelling.inProjectFolder(norm)) return refuse(".jharness/ holds JHarness's own settings, which the model never sees");
  if (!F.isThere(P.resolve(ws.root, rel))) return null;
  let real: string;
  try { real = policy.read(norm).path; }
  catch (e) { if (e instanceof PathError) return refuse(e.message); throw e; }
  if (Spelling.inProjectFolder(ws.relative(real))) return refuse("it leads into .jharness/, which holds JHarness's own settings");
  if (!F.isFile(real)) return refuse("not a regular file");
  try {
    // At the very path the policy checked, whatever takes a name on the way meanwhile.
    using f = openForReading(ws.root, real);
    const b = f.size > MAX_BYTES ? null : f.read(0, MAX_BYTES + 1);
    return b === null || b.length > MAX_BYTES ? refuse("larger than 1 MiB") : { real, text: decode(b) };
  } catch { return refuse("can't be read as UTF-8 text"); }
}
