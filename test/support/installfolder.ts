// A folder with two small programs that say their version (spec 218).
import { chmodSync, readdirSync, readFileSync } from "node:fs";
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
  if (what === "back") return f.back();
  for (const p of PROGRAMS) { const to = f.stage(p); for (const part of program(p, "new").match(/.{1,9}|\n/g)!) to(Buffer.from(part)); }
  f.place();
}
