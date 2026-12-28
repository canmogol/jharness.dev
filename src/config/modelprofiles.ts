// The model and models sections: named profiles and the default (D-032), and the instructions lists (spec 144, D-179): the
// top-level list and each profile's own, which replaces it for that profile.
import { isBlank, withoutSlashes } from "../events/paths.ts";
import { compactAt, MAX_COMPACT_AT, MIN_COMPACT_AT } from "./agentsettings.ts";
import { duration, fail, flag, hasControl } from "./check.ts";
import { asInt, asLong, asText, fitsInt, isNumber, isObject, isText, isWhole, type Node, type Obj } from "./jsonread.ts";
import * as Price from "./modelprice.ts";
import { MINUTE, SECOND } from "./units.ts";
import * as Uri from "./uri.ts";

export { MAX_COMPACT_AT, MIN_COMPACT_AT };
export const OPENAI_COMPATIBLE = "openai-compatible", ANTHROPIC = "anthropic";
export type CacheTtl = "5m" | "1h";

/** One named model profile (D-032). API keys never appear here; apiKeyEnv names the secret that holds the key. */
export interface ModelProfile {
  readonly name: string;
  readonly provider: typeof OPENAI_COMPATIBLE | typeof ANTHROPIC;
  readonly baseUrl: string;
  readonly model: string;
  /** Null for none (local servers). */
  readonly apiKeyEnv: string | null;
  /** The largest reply to ask for. */
  readonly maxTokens: number;
  readonly notes: string | null;
  /** How many times a failed request may be sent again (spec 020, D-058). */
  readonly retries: number;
  /** The longest wait before one retry, in milliseconds; a longer retry-after fails at once. */
  readonly retryMaxWait: number;
  /** How long to wait for the response to start, and the longest a streaming reply may send nothing (spec 163), in milliseconds. */
  readonly responseTimeout: number;
  /** The most tokens the model takes in one request, prompt and reply together (spec 039), and whether the profile sets it; when not, JHarness asks the server (spec 066). */
  readonly contextWindow: number;
  readonly contextWindowSet: boolean;
  /** Whether requests mark the stable prefix for the provider's prompt cache (spec 040); only Anthropic's API uses it. */
  readonly promptCache: boolean;
  /** Spec 205 (D-234): the TTL every cache breakpoint asks for; requests with 5m carry no ttl key. */
  readonly promptCacheTtl: CacheTtl;
  /** What the tokens cost (spec 049), or null when the profile sets no price. */
  readonly price: Price.ModelPrice | null;
  /** The summary a compaction asks for (spec 066); a thinking model gets more room. */
  readonly summaryTokens: number;
  /** Spec 204 (D-233): the profile's own compactAt, which wins over agent.compactAt; 0 when unset. */
  readonly compactAt: number;
  /** Spec 204 (D-233): whether compaction keeps requests under the price's first tier. */
  readonly compactBelowTier: boolean;
  /** Spec 206 (D-235): whether this profile's requests and responses go to the model body log; only the user's own settings or --log-model-bodies turn it on. */
  readonly logBodies: boolean;
}
export const MAX_RETRIES = 10, DEFAULT_CONTEXT_WINDOW = 32_768, ANTHROPIC_CONTEXT_WINDOW = 200_000, MIN_CONTEXT_WINDOW = 2048, MAX_CONTEXT_WINDOW = 10_000_000;
export const DEFAULT_SUMMARY_TOKENS = 4096, MIN_SUMMARY_TOKENS = 512, MAX_SUMMARY_TOKENS = 32_768;

/** A profile with what is given and the defaults of its provider. */
export const profileOf = (p: Partial<ModelProfile> & Pick<ModelProfile, "name" | "provider" | "baseUrl" | "model">): ModelProfile => ({
  apiKeyEnv: null, maxTokens: 8192, notes: null, retries: 4, retryMaxWait: MINUTE, responseTimeout: 2 * MINUTE,
  contextWindow: p.provider === ANTHROPIC ? ANTHROPIC_CONTEXT_WINDOW : DEFAULT_CONTEXT_WINDOW, contextWindowSet: p.contextWindow !== undefined,
  promptCache: p.provider === ANTHROPIC, promptCacheTtl: "5m", price: null, summaryTokens: DEFAULT_SUMMARY_TOKENS, compactAt: 0, compactBelowTier: true, logBodies: false, ...p,
});
/** Spec 205: the TTL requests mark their cache breakpoints with, or null when they mark none (not Claude, or the cache off). */
export const cacheTtl = (p: ModelProfile): CacheTtl | null => p.provider === ANTHROPIC && p.promptCache ? p.promptCacheTtl : null;

/** Spec 144: the instruction files read when no list is set; JHARNESS.md is always read after them. */
export const DEFAULT_INSTRUCTIONS: readonly string[] = ["AGENTS.md"];
export const MAX_INSTRUCTIONS = 16;

export class ModelProfiles {
  /** @param allBodiesLogged spec 206: whether --log-model-bodies is on for this run */
  constructor(readonly defaultName: string | null, readonly all: ReadonlyMap<string, ModelProfile>, readonly topInstructions: readonly string[],
    readonly ownInstructions: ReadonlyMap<string, readonly string[]>, readonly allBodiesLogged = false) {}

  /** Spec 206: --log-model-bodies: every profile's bodies are logged for this run, and the reviewer's. */
  logAllBodies(): ModelProfiles {
    return new ModelProfiles(this.defaultName, new Map([...this.all].map(([k, p]) => [k, { ...p, logBodies: true }])), this.topInstructions, this.ownInstructions, true);
  }
  /**
   * Spec 144: the instruction files for a profile, as written in the settings: its own list, else the top-level one, which null
   * and an unknown name get too.
   */
  instructions(profile: string | null): readonly string[] { return this.ownInstructions.get(profile ?? "") ?? this.topInstructions; }

  /** The profile with this name, or the default for null (--model unset). */
  resolve(name: string | null): ModelProfile {
    const n = name ?? this.defaultName, known = this.all.size === 0 ? ' (no profiles are defined in "models")' : ` (known: ${[...this.all.keys()].join(", ")})`;
    if (n === null) fail('no model selected: set "model" in settings.json or pass a profile name' + known);
    return this.all.get(n) ?? fail(`unknown model profile "${n}"${known}`);
  }
}

/** @param requireDefault false when checking one layer alone: its "model" may name a profile from another layer */
export function parse(model: Node | undefined, models: Node | undefined, instructions: Node | undefined, source: string, requireDefault: boolean): ModelProfiles {
  const all = new Map<string, ModelProfile>(), own = new Map<string, readonly string[]>();
  if (models !== undefined && !isObject(models)) fail(source + ': "models" must be an object');
  for (const [name, n] of models ?? []) {
    const p = profile(name, n, `${source}: models.${name}`), list = (n as Obj).get("instructions");
    all.set(name, p);
    if (list !== undefined) own.set(name, instructionList(list, `${source}: models.${name}.instructions`));
  }
  const top = instructions === undefined ? DEFAULT_INSTRUCTIONS : instructionList(instructions, source + ": instructions");
  if (model === undefined) return new ModelProfiles(null, all, top, own);
  if (!isText(model)) fail(source + ': "model" must be a profile name');
  if (requireDefault && !all.has(model)) fail(`${source}: "model" names "${model}", which is not in "models"`);
  return new ModelProfiles(model, all, top, own);
}

/** Spec 144: an instructions list's shape. Whether each path may be read is checked when the files are read, where a bad one is a warning. */
export function instructionList(n: Node, where: string): readonly string[] {
  if (!Array.isArray(n)) fail(where + ': expected a list of file paths relative to the workspace, such as ["AGENTS.md"]');
  if (n.length > MAX_INSTRUCTIONS) fail(`${where}: at most ${MAX_INSTRUCTIONS} files`);
  return [...new Set(n.map(x => isText(x) && !isBlank(x) && x.length <= 1024 && !hasControl(x) ? x
    : fail(where + ': each entry is a file path relative to the workspace, such as "AGENTS.md"')))];
}

const KEYS = [
  "provider", "baseUrl", "model", "apiKeyEnv", "maxTokens", "notes", "retries", "retryMaxWait", "responseTimeout", "contextWindow", "promptCache", "price", "summaryTokens",
  "instructions", "compactAt", "compactBelowTier", "promptCacheTtl", "logBodies",
];
/** Whether a key's name looks like a secret value rather than a reference to one. */
function looksLikeSecret(key: string): boolean {
  const k = key.toLowerCase();
  return !["apikeyenv", "maxtokens", "summarytokens"].includes(k) && /key|token|secret|password/.test(k);
}

function profile(name: string, n: Node, where: string): ModelProfile {
  if (!/^[A-Za-z0-9_.-]+$/.test(name)) fail(where + ": profile names use letters, digits, '.', '_' and '-'");
  if (!isObject(n)) fail(where + " must be an object");
  for (const k of n.keys()) {
    if (looksLikeSecret(k)) fail(`${where}.${k}: secrets don't go in settings files; set "apiKeyEnv" to the name of an environment variable`);
    if (!KEYS.includes(k)) fail(`${where}.${k} is not a known setting (known: ${KEYS.join(", ")})`);
  }
  const provider = text(n, "provider", where) ?? fail(where + ".provider is required"), model = text(n, "model", where) ?? fail(where + ".model is required");
  let baseUrl = text(n, "baseUrl", where), apiKeyEnv = text(n, "apiKeyEnv", where);
  const notes = text(n, "notes", where), given = n.get("maxTokens"), tries = n.get("retries");
  const maxTokens = given === undefined ? 8192 : fitsInt(given) && asInt(given) > 0 ? asInt(given) : fail(where + ".maxTokens: expected a whole number above zero");
  const retries = tries === undefined ? 4 : isWhole(tries) ? asInt(tries) : -1;
  if (retries < 0 || retries > MAX_RETRIES) fail(`${where}.retries: expected a whole number from 0 to ${MAX_RETRIES}`);
  const time = (key: string, otherwise: number, min: number, max: number, range: string): number => !n.has(key) ? otherwise
    : duration(n.get(key), min, max) ?? fail(`${where}.${key}=${asText(n.get(key)!)}: expected a duration from ${range}, such as 30s or 2m`);
  const retryMaxWait = time("retryMaxWait", MINUTE, SECOND, 10 * MINUTE, "1s to 10m"), responseTimeout = time("responseTimeout", 2 * MINUTE, 5 * SECOND, 30 * MINUTE, "5s to 30m");
  if (provider !== OPENAI_COMPATIBLE && provider !== ANTHROPIC) fail(`${where}.provider=${provider}: expected openai-compatible or anthropic`);
  const claude = provider === ANTHROPIC;
  if (claude) {
    baseUrl ??= "https://api.anthropic.com";
    apiKeyEnv ??= "ANTHROPIC_API_KEY";
  }
  if (baseUrl === null) fail(where + ".baseUrl is required for openai-compatible (e.g. http://localhost:11434/v1)");
  const u = Uri.parse(baseUrl);
  if (u?.scheme !== "http" && u?.scheme !== "https" || u.host === null) fail(`${where}.baseUrl=${baseUrl}: expected an http or https URL`);
  if (apiKeyEnv !== null && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(apiKeyEnv)) fail(where + ".apiKeyEnv must be an environment variable name, not a key");

  const tokens = (key: string, otherwise: number, min: number, max: number): number => {
    const v = n.get(key), t = v === undefined ? otherwise : isWhole(v) ? Number(asLong(v)) : NaN;
    return t >= min && t <= max ? t : fail(`${where}.${key}: expected a whole number of tokens from ${min} to ${max}`);
  };
  const contextWindowSet = n.has("contextWindow");
  const contextWindow = tokens("contextWindow", claude ? ANTHROPIC_CONTEXT_WINDOW : DEFAULT_CONTEXT_WINDOW, MIN_CONTEXT_WINDOW, MAX_CONTEXT_WINDOW);
  const summaryTokens = tokens("summaryTokens", DEFAULT_SUMMARY_TOKENS, MIN_SUMMARY_TOKENS, MAX_SUMMARY_TOKENS);
  // The default fits any window: compaction caps it at half.
  if (n.has("summaryTokens") && summaryTokens * 2 > contextWindow) fail(`${where}.summaryTokens (${summaryTokens}) must be at most half of contextWindow (${contextWindow})`);
  if (maxTokens >= contextWindow) fail(`${where}.maxTokens (${maxTokens}) must be below contextWindow (${contextWindow})`);

  const onlyClaude = (key: string): void => { if (!claude) fail(`${where}.${key} applies only to anthropic profiles; OpenAI-compatible servers cache prompts on their own`); };
  const bool = (key: string, otherwise: boolean): boolean => n.has(key) ? flag(n.get(key)!, `${where}.${key}: expected true or false`) : otherwise;
  const promptCache = bool("promptCache", claude), ttl = n.get("promptCacheTtl") ?? (n.has("promptCacheTtl") ? null : "5m");
  if (n.has("promptCache")) onlyClaude("promptCache");
  if (n.has("promptCacheTtl")) onlyClaude("promptCacheTtl");
  if (ttl !== "5m" && ttl !== "1h") fail(`${where}.promptCacheTtl=${asText(ttl)}: expected "5m" or "1h"`);
  const cost = n.get("price"), price = cost === undefined ? null : prices(cost, where + ".price", claude, model, contextWindowSet ? contextWindow : 0);
  return {
    name, provider, baseUrl: withoutSlashes(baseUrl), model, apiKeyEnv, maxTokens, notes, retries, retryMaxWait, responseTimeout, contextWindow, contextWindowSet, promptCache,
    promptCacheTtl: ttl, price, summaryTokens, compactAt: n.has("compactAt") ? compactAt(n.get("compactAt")!, where + ".compactAt") : 0,
    compactBelowTier: bool("compactBelowTier", true), logBodies: bool("logBodies", false),
  };
}
function text(n: Obj, key: string, where: string): string | null {
  const v = n.get(key);
  return v === undefined ? null : isText(v) && !isBlank(v) ? v : fail(`${where}.${key} must be a non-empty string`);
}

const TIER_KEYS = ["above", "input", "output", "cacheRead", "cacheWrite", "cacheWrite1h"], PRICE_KEYS = [...TIER_KEYS.slice(1), "tiers"];
/**
 * {"input": 3, "output": 15, "cacheRead": 0.3, "cacheWrite": 3.75}, US dollars per million tokens (spec 049). Without the
 * cache prices, anthropic profiles use Anthropic's multipliers (spec 205, D-234) and openai-compatible ones the input price.
 * Which TTL a request's writes used comes from the reply or the profile's promptCacheTtl. Spec 204 (D-233): `tiers` lists
 * higher prices, each from `above` input tokens, below the profile's contextWindow when it sets one (`window`, else 0: it is
 * then found at start).
 */
function prices(p: Node, where: string, claude: boolean, model: string, window: number): Price.ModelPrice {
  if (!isObject(p)) fail(where + ': expected an object such as {"input": 3, "output": 15}, in US dollars per million tokens');
  for (const k of p.keys()) if (!PRICE_KEYS.includes(k)) fail(`${where}.${k} is not a known price (known: ${PRICE_KEYS.join(", ")})`);
  const readX = claude ? Price.readMultiplier(model) : 1, given = p.get("tiers"), base = rates(p, where, claude, readX);
  return { ...base, tiers: given === undefined ? [] : tiers(given, where + ".tiers", claude, readX, window) };
}
function rates(p: Obj, where: string, claude: boolean, readX: number): Omit<Price.PriceTier, "above"> {
  const input = dollars(p, "input", where), output = dollars(p, "output", where);
  return {
    input, output, cacheRead: dollars(p, "cacheRead", where, input * readX), cacheWrite: dollars(p, "cacheWrite", where, claude ? input * Price.WRITE_5M : input),
    cacheWrite1h: dollars(p, "cacheWrite1h", where, claude ? input * Price.WRITE_1H : input),
  };
}
function tiers(t: Node, where: string, claude: boolean, readX: number, window: number): Price.PriceTier[] {
  const example = '{"above": 100000, "input": 0.5, "output": 2.5}';
  if (!Array.isArray(t) || t.length === 0) fail(`${where}: expected a list of tiers such as [${example}]`);
  if (t.length > Price.MAX_TIERS) fail(`${where}: at most ${Price.MAX_TIERS} tiers`);
  let last = 0;
  return t.map((x, i) => {
    const at = `${where}[${i}]`;
    if (!isObject(x)) fail(`${at}: expected an object such as ${example}`);
    for (const k of x.keys()) if (!TIER_KEYS.includes(k)) fail(`${at}.${k} is not a known tier setting (known: ${TIER_KEYS.join(", ")})`);
    const a = x.get("above") ?? (x.has("above") ? null : fail(at + ".above is required (input tokens past which the tier's prices apply)"));
    const above = isWhole(a) ? Number(asLong(a)) : 0;
    if (above < 1 || above >= MAX_CONTEXT_WINDOW) fail(`${at}.above: expected a whole number of input tokens from 1 to ${MAX_CONTEXT_WINDOW - 1}`);
    if (above <= last) fail(`${at}.above (${above}) must be above the previous tier's (${last})`);
    if (window > 0 && above >= window) fail(`${at}.above (${above}) must be below contextWindow (${window})`);
    last = above;
    return { above, ...rates(x, at, claude, readX) };
  });
}
function dollars(p: Obj, key: string, where: string, otherwise?: number): number {
  const v = p.get(key);
  if (v === undefined) return otherwise ?? fail(`${where}.${key} is required (US dollars per million tokens)`);
  const x = isNumber(v) ? Number(v) : NaN;
  return x >= 0 && x <= Price.MAX ? x : fail(`${where}.${key}: expected US dollars per million tokens, from 0 to ${Price.MAX}`);
}
