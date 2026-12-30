// A folder with two small programs that say their version (spec 218).
import fs, { chmodSync, linkSync, readdirSync, readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { PROGRAMS, type InstallFolder } from "../../src/cli/updatefolder.ts";
import { dir, file, temp } from "./help.ts";

export const program = (name: string, version: string): string => `${name} of ${version}\n`;
/** A folder with the programs of a version, and with those of an earlier one when it is named. */
export function installed(version: string, previous?: string): string {
  const at = dir(temp(), "bin");
  for (const p of PROGRAMS) {
    chmodSync(file(join(at, p), program(p, version)), 0o755);
    if (previous !== undefined) chmodSync(file(join(at, `.${p}.previous`), program(p, previous)), 0o755);
  }
  return at;
}
/** The version of both programs in place, or of the earlier ones; both when they differ, and null when neither is there. */
export function versionOf(at: string, which: "now" | "previous" = "now"): string | null {
  const all = PROGRAMS.map(p => { try { return / of (.*)\n$/.exec(readFileSync(join(at, which === "now" ? p : `.${p}.previous`), "utf8"))?.[1] ?? "damaged"; } catch { return null; } });
  return all[0] === all[1] ? all[0]! : all.join(" and ");
}
/** What lies there beside the programs and the earlier ones. */
export const others = (at: string): string[] => readdirSync(at).filter(f => !PROGRAMS.some(p => f === p || f === `.${p}.previous`));
/** Puts the version "new" in place, or the earlier one. */
export function change(f: InstallFolder, what: string): void {
  if (what === "back") { f.back(); return; }
  for (const p of PROGRAMS) { const to = f.stage(p); for (const part of program(p, "new").match(/.{1,9}|\n/g)!) to(Buffer.from(part)); }
  f.place();
}

const theirs = new Set<string>(), key = (s: { dev: number | bigint; ino: number | bigint }): string => `${s.dev}:${s.ino}`;
/**
 * From now on the programs in place belong to another user, as far as anybody asks: a hard link to one does too, and a copy of one doesn't. Only root could give
 * them away for real.
 */
export function ofAnother(at: string): void {
  if (theirs.size === 0) {
    const real = fs.lstatSync as (...a: unknown[]) => fs.BigIntStats | undefined;
    if (real.name !== "withOwners") {
      const withOwners = (...a: unknown[]): unknown => { const s = real(...a); if (s !== undefined && theirs.has(key(s))) s.uid = typeof s.uid === "bigint" ? s.uid + 1n : (s.uid as number) + 1 as never; return s; };
      fs.lstatSync = withOwners as never;
      syncBuiltinESMExports();
    }
  }
  for (const p of PROGRAMS) {
    theirs.add(key(fs.statSync(join(at, p), { bigint: true })));
    // Its number isn't given to a new file while this name is there.
    linkSync(join(at, p), join(dir(at, "../held"), p + readdirSync(join(at, "../held")).length));
  }
}
export const nobodyElses = (): void => theirs.clear();
