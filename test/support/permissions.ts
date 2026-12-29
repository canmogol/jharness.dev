// What bunfig.toml lets single files of src do beyond the others, read from its overrides.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export type Rules = Record<string, unknown>;
export interface Override { files: string[]; rules: Rules }
export const BUNFIG = readFileSync(join(import.meta.dir, "..", "..", "bunfig.toml"), "utf8");
export const { lint } = Bun.TOML.parse(BUNFIG) as { lint: { typeAware: boolean; maxWarnings: number; rules: Rules; overrides: Override[] } };
/** The rules that say what a module may do, and the overrides that let some files do more. */
export const OWNED = /^(bun\/)?no-restricted-/, BASE = lint.overrides.find(o => o.files.includes("src/**"))!.rules,
  MORE = lint.overrides.filter(o => !o.files.includes("src/**") && Object.keys(o.rules).some(r => OWNED.test(r)));

/** The names that a file's rule lets through and the rule for all doesn't. */
function added(rule: string, now: unknown): string[] {
  const names = (r: unknown): string[] => {
    const o = (r as unknown[]).slice(1) as { object: string; allowProperties: string[]; patterns: { regex: string }[] }[];
    if (rule === "no-restricted-properties") return o.flatMap(x => x.allowProperties.map(p => `${x.object}.${p}`));
    return o[0]!.patterns[0]!.regex.split("|").slice(1).map(m => m.replace(/\$\)?$/, "")).filter(m => /^(node|bun):[\w/]+$/.test(m));
  };
  if (rule === "bun/no-restricted-text") return now === "off" ? [""] : [];
  if (rule === "no-restricted-globals") return (BASE[rule] as string[]).filter(g => !(now as string[]).includes(g));
  return names(now).filter(n => !names(BASE[rule]).includes(n));
}
export const permissions = MORE.flatMap(o => o.files.flatMap(file => Object.entries(o.rules).map(([rule, now]) => ({ file, rule, names: added(rule, now) }))));
