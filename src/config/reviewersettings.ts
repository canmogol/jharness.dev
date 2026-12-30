// The reviewer section (spec 038, D-031): an optional decision model behind the System One API (POST /v1/systemone) that
// reviews each state-changing operation and may only tighten the decision. Only the user's own settings may set it: a project
// could point it at its own server or turn it off.
//
// "model": "local" (spec 075) runs Laya on this machine, in a process of jharness itself: no url or apiKeyEnv, and defaults of its
// own, measured on 146 cases (spec 076, docs/local-reviewer.md).
import { isBlank } from "../events/paths.ts";
import { fail, sorted, strip } from "./check.ts";
import { SECRET } from "./gitsettings.ts";
import { doubleText, isNumber, isObject, isText, isWhole, type Node, type Obj } from "./jsonread.ts";
import { SECOND } from "./units.ts";

export interface ReviewerSettings {
  readonly enabled: boolean;
  /** The System One endpoint, or null for the local reviewer. */
  readonly url: string | null;
  readonly model: string;
  /** The secret (D-042) with the bearer token, or null for a server without one. */
  readonly apiKeyEnv: string | null;
  /** The threshold for kinds askBelowByKind doesn't name. */
  readonly askBelow: number;
  /** Thresholds per action kind (spec 076), sorted by kind; empty for one threshold. */
  readonly askBelowByKind: ReadonlyMap<string, number>;
  readonly denyBelow: number;
  /** In milliseconds. */
  readonly timeout: number;
  /** What an unreachable, slow or unreadable reviewer means. */
  readonly onError: "ask" | "deny";
  /** Whether the rule checks (spec 077) run before the model. */
  readonly checks: boolean;
}
const KEYS = ["enabled", "url", "model", "apiKeyEnv", "askBelow", "askBelowByKind", "denyBelow", "timeoutMs", "onError", "checks"];
/** The kinds a reviewer sees: the state-changing ones (D-010), as their wire names. */
export const KINDS = ["write", "build", "git-write", "http-write", "mcp", "delete", "config"];
/** The local reviewer's model name (spec 075). */
export const LOCAL = "local";
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
export const MIN_TIMEOUT_MS = 500, MAX_TIMEOUT_MS = 60_000;

export const DEFAULTS: ReviewerSettings = {
  enabled: false, url: null, model: "jev-latest", apiKeyEnv: null, askBelow: 0.9, askBelowByKind: new Map(), denyBelow: 0.2, timeout: 3 * SECOND, onError: "ask", checks: true,
};
const LOCAL_DEFAULTS: ReviewerSettings = {
  ...DEFAULTS, model: LOCAL, askBelow: 0.6,
  // Writes and builds that fit often score low with Laya; a higher threshold would ask about most edits (spec 076).
  askBelowByKind: new Map([["build", 0.15], ["write", 0.15]]),
  // The lowest fitting action in the calibration set scored 0.053 (spec 076).
  denyBelow: 0.02,
  // Laya answers in 1 to 2 s; a longer limit keeps a slower CPU from failing reviews one after another (spec 075).
  timeout: 10 * SECOND,
};

/** The askBelow for an action of this kind (its wire name, such as git-write). */
export const askBelow = (r: ReviewerSettings, kind: string): number => r.askBelowByKind.get(kind) ?? r.askBelow;
/** Whether reviews run in the local model helper instead of a System One server. */
export const isLocal = (r: ReviewerSettings): boolean => r.model === LOCAL;
/** Whether the settings say which reviewer runs, also when it is disabled: then /reviewer on can start it (spec 257). */
export const isNamed = (r: ReviewerSettings): boolean => isLocal(r) || r.url !== null;

export function parse(n: Node | undefined, source: string): ReviewerSettings {
  if (n === undefined) return DEFAULTS;
  const where = source + ": reviewer";
  if (!isObject(n)) fail(where + " must be an object");
  for (const k of n.keys()) if (!KEYS.includes(k)) fail(`${where}.${k} is not a known setting (known: ${sorted(KEYS)})`);
  const enabled = bool(n, "enabled", false, where), url = text(n, "url", where);
  if (url !== null && !/^https?:\/\/[^ \t-\r/?#]+(\/[^ \t-\r?#]*)?$/.test(url)) fail(where + ".url must be an http or https URL, such as https://api.typesafe.ai/v1/systemone");
  const model = text(n, "model", where) ?? DEFAULTS.model, local = model === LOCAL, d = local ? LOCAL_DEFAULTS : DEFAULTS;
  if (!MODEL.test(model)) fail(where + '.model must be a model name, such as jev-latest, or "local"');
  if (local && url !== null) fail(where + '.url must not be set with "model": "local" (the local reviewer runs on this machine, with no server)');
  if (enabled && !local && url === null)
    fail(where + '.url is needed when the reviewer is enabled (the System One endpoint, ending in /v1/systemone), unless "model" is "local"');
  const apiKeyEnv = text(n, "apiKeyEnv", where);
  if (apiKeyEnv !== null && local) fail(where + '.apiKeyEnv must not be set with "model": "local" (the local reviewer needs no key)');
  if (apiKeyEnv !== null && !SECRET.test(apiKeyEnv)) fail(where + ".apiKeyEnv must be the name of a secret, such as SYSTEMONE_API_KEY");
  const ask = share(n.get("askBelow"), d.askBelow, where + ".askBelow");
  // askBelow without askBelowByKind applies that one number to every kind.
  const kinds = n.get("askBelowByKind");
  const byKind = kinds !== undefined ? thresholds(kinds, where + ".askBelowByKind") : n.has("askBelow") ? DEFAULTS.askBelowByKind : d.askBelowByKind;
  const deny = share(n.get("denyBelow"), d.denyBelow, where + ".denyBelow"), above = `${where}.denyBelow (${doubleText(deny)}) must not be above askBelow`;
  if (deny > ask) fail(`${above} (${doubleText(ask)})`);
  for (const [kind, v] of byKind) if (deny > v) fail(`${above}ByKind.${kind} (${doubleText(v)})`);
  const ms = n.get("timeoutMs");
  if (ms !== undefined && (!isWhole(ms) || ms < MIN_TIMEOUT_MS || ms > MAX_TIMEOUT_MS)) fail(`${where}.timeoutMs must be a whole number from ${MIN_TIMEOUT_MS} to ${MAX_TIMEOUT_MS}`);
  const onError = text(n, "onError", where) ?? "ask";
  if (onError !== "ask" && onError !== "deny") fail(where + '.onError must be "ask" or "deny" (a failing reviewer never allows)');
  return {
    enabled, url, model, apiKeyEnv, askBelow: ask, askBelowByKind: byKind, denyBelow: deny, timeout: ms === undefined ? d.timeout : Number(ms), onError,
    checks: bool(n, "checks", true, where),
  };
}
function thresholds(v: Node, where: string): Map<string, number> {
  if (!isObject(v)) fail(where + ' must be an object from action kind to a number, such as {"write": 0.15}');
  const out: [string, number][] = [];
  for (const [kind, x] of v) {
    if (!KINDS.includes(kind)) fail(`${where}.${kind} is not an action kind (kinds: ${sorted(KINDS)})`);
    out.push([kind, share(x, 0, `${where}.${kind}`)]);
  }
  return new Map(out.sort(([a], [b]) => a < b ? -1 : 1));
}
function bool(n: Obj, key: string, otherwise: boolean, where: string): boolean {
  const v = n.has(key) ? n.get(key) : otherwise;
  return typeof v === "boolean" ? v : fail(`${where}.${key} must be true or false`);
}
function text(n: Obj, key: string, where: string): string | null {
  const v = n.get(key) ?? null;
  return v === null ? null : isText(v) && !isBlank(v) ? strip(v) : fail(`${where}.${key} must be a non-empty string`);
}
function share(v: Node | undefined, otherwise: number, where: string): number {
  if (v === undefined) return otherwise;
  const x = isNumber(v) ? Number(v) : NaN;
  return x >= 0 && x <= 1 ? x : fail(where + " must be a number from 0 to 1");
}
