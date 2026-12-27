import { expect } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ConfigError } from "../../src/config/check.ts";
import type { ModelProfile } from "../../src/config/modelprofiles.ts";
import * as S from "../../src/config/settings.ts";

/** Settings from JSON text, or from a value. */
export const parse = (v: unknown, source = "t"): S.Settings => S.parse(typeof v === "string" ? v : JSON.stringify(v), source);
/** The message of the ConfigError that a call must end in. */
export function refusal(call: () => unknown, what = ""): string {
  try { call(); }
  catch (e) {
    if (e instanceof ConfigError) return e.message;
    throw new Error(`${what}: not a ConfigError`, { cause: e });
  }
  throw new Error(what + " was not refused");
}
export const bad = (v: unknown, says: string): void => expect(refusal(() => parse(v), JSON.stringify(v))).toContain(says);
/** Each value of a section is refused with the text beside it. */
export const allBad = (section: string, cases: readonly (readonly [unknown, string])[]): void => { for (const [v, says] of cases) bad({ [section]: v }, says); };

export const CLAUDE = { provider: "anthropic", model: "c" }, LOCAL = { provider: "openai-compatible", baseUrl: "http://localhost:11434/v1", model: "q" };
export const profile = (p: object): ModelProfile => parse({ model: "m", models: { m: p } }).models.resolve(null);
export const badProfile = (p: object, says: string): void => bad({ model: "m", models: { m: p } }, says);

/** The settings files of a home and a project in `t`; what is left out isn't written. */
export function layers(t: string, user?: unknown, project?: unknown): { home: string; ws: string; get: (trusted?: boolean, session?: Record<string, unknown> | null) => S.Layered } {
  const home = join(t, "home"), ws = join(t, "ws");
  for (const [f, v] of [[S.userFile(home), user], [S.projectFile(ws), project]] as const) {
    mkdirSync(dirname(f), { recursive: true });
    if (v !== undefined) writeFileSync(f, typeof v === "string" ? v : JSON.stringify(v));
  }
  return { home, ws, get: (trusted = true, session = null) => S.layered(home, ws, trusted, session) };
}
