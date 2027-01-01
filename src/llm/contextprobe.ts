// Asks a model's server how much context it has. An OpenAI-compatible server says it in its own way (spec 066): all are asked at
// once, with one deadline, and the first in the order below that answers wins. Anthropic has its Models API (spec 109).
import { MAX_CONTEXT_WINDOW, MIN_CONTEXT_WINDOW, type ModelProfile } from "../config/modelprofiles.ts";
import { SECOND } from "../config/units.ts";
import { NONE as NOT_LOGGED, type BodyLog } from "../events/bodylog.ts";
import { JsonError, parseInSlices, write } from "../events/json.ts";
import { withoutSlashes } from "../events/paths.ts";
import { ConnError, type Header } from "../net/conn.ts";
import { Cancelled, limited, TimedOut, type HttpClient } from "../net/httpclient.ts";
import { asInt, asText, at, items } from "../net/jsonfields.ts";

/** What a server reported: its kind and the context in tokens. */
export interface Found { readonly server: string; readonly tokens: number }
export const DEADLINE = 2 * SECOND;
/** The most of an answer that is read. */
const MAX_ANSWER = 4_000_000;
/** The most models of a list that are looked at. */
const MAX_MODELS = 10_000;

export interface Asking {
  readonly http: HttpClient;
  readonly profile: ModelProfile;
  readonly key: string | null;
  readonly deadline?: number;
  readonly signal?: AbortSignal;
  /** Spec 206: where each lookup is logged, and for which agent. */
  readonly bodies?: BodyLog | null;
  readonly agent?: string;
  /** Hears that the server refused the key, so that no answer says nothing about the model. */
  readonly onRefused?: () => void;
}

/** What servers reported, or null for nothing, by provider, base URL and model, so that subagents and /model don't ask again. */
const known = new Map<string, Found | null>();
const keyOf = (p: ModelProfile): string => [p.provider, p.baseUrl, p.model].join("\n");
export const reported = (p: ModelProfile): Found | null | undefined => known.get(keyOf(p));
export function remember(p: ModelProfile, f: Found | null): void { known.set(keyOf(p), f); }
/** For tests. */
export const forgetReported = (): void => known.clear();

/** The window to use: the profile's when it is set, else what the server reported, else the profile's default; never more than was reported. */
export const window = (p: ModelProfile, f: Found | null | undefined): number => !f ? p.contextWindow : p.contextWindowSet ? Math.min(f.tokens, p.contextWindow) : f.tokens;
const usable = (f: Found | null): Found | null => f && f.tokens >= MIN_CONTEXT_WINDOW && f.tokens <= MAX_CONTEXT_WINDOW ? f : null;

/** The server's root: the base URL without a trailing /v1. */
export function root(baseUrl: string): string {
  const b = withoutSlashes(baseUrl);
  return b.endsWith("/v1") ? b.slice(0, -3) : b;
}
const found = (server: string, tokens: number): Found | null => tokens > 0 ? { server, tokens } : null;
const fits = (v: unknown): number => typeof v === "number" && Math.abs(v) < 2 ** 31 ? asInt(v) : 0;

/** Asks every kind of server; null when none answered with a usable number before the deadline. */
export async function probe(a: Asking): Promise<Found | null> {
  const { profile: { baseUrl, model } } = a, base = root(baseUrl), done = new AbortController(), stop = (): void => done.abort();
  const ask = async (url: string, read: (j: unknown) => Found | null, body: string | null = null): Promise<Found | null> => usable(read(await send({ ...a, signal: done.signal }, {
    url, body, headers: [["accept", "application/json"], ...a.key === null ? [] : [["authorization", "Bearer " + a.key] as const], ...body === null ? [] : [["content-type", "application/json"] as const]],
  })));
  const mine = (list: unknown, ...names: string[]): unknown => items(list).slice(0, MAX_MODELS).find(m => names.some(n => asText(at(m, n)) === model));
  if (a.signal?.aborted) return null;
  a.signal?.addEventListener("abort", stop, { once: true });
  const asks = [
    // vLLM, and hosted servers such as OpenRouter: the model's entry in /v1/models.
    ask(baseUrl + "/models", j => {
      const m = mine(at(j, "data"), "id");
      return found(at(m, "max_model_len") !== undefined ? "vLLM" : "the server's model list", Math.max(0, fits(at(m, "max_model_len"))) || fits(at(m, "context_length")));
    }),
    // llama.cpp: /props, the context of one slot.
    ask(base + "/props", j => found("llama.cpp", Math.max(0, asInt(at(j, "default_generation_settings", "n_ctx"))) || asInt(at(j, "n_ctx")))),
    // LM Studio 0.4 and later: the context of a loaded instance.
    ask(base + "/api/v1/models", j => {
      const n = items(at(mine(at(j, "models"), "key"), "loaded_instances")).slice(0, MAX_MODELS).map(i => asInt(at(i, "config", "context_length")));
      return found("LM Studio", n.find(x => x > 0) ?? 0);
    }),
    // Older LM Studio: the context it loaded the model with.
    ask(base + "/api/v0/models", j => found("LM Studio", asInt(at(mine(at(j, "data"), "id"), "loaded_context_length")))),
    // Ollama: /api/ps for a loaded model's context, else a num_ctx parameter from /api/show.
    ask(base + "/api/ps", j => found("Ollama", asInt(at(mine(at(j, "models"), "name", "model"), "context_length")))),
    ask(base + "/api/show", j => {
      // The first line that says it, looked for in one go, as a hostile answer may have millions.
      const set = /(?:^|\n)[^\S\n]*num_ctx[ \t\v\f\r]+(\S+)[^\S\n]*(?=\n|$)/.exec(asText(at(j, "parameters")))?.[1] ?? "";
      return found("Ollama", /^\+?\d+$/.test(set) && Number(set) < 2 ** 31 ? Number(set) : 0);
    }, write({ model })),
  ];
  try {
    for (const one of asks) {
      const f = await one;
      if (f) return f;
    }
    return null;
  } finally { stop(); a.signal?.removeEventListener("abort", stop); }
}

/** As URLEncoder.encode. */
const encoded = (s: string): string => encodeURIComponent(s.toWellFormed()).replace(/[!'()~]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase()).replaceAll("%20", "+");
export const VERSION = "2023-06-01";
/** Spec 109: asks Anthropic's Models API for the model's max_input_tokens; null when it doesn't answer with a usable number before the deadline. */
export async function anthropic(a: Asking): Promise<Found | null> {
  if (a.key === null) return null;
  const j = await send(a, {
    url: `${withoutSlashes(a.profile.baseUrl)}/v1/models/${encoded(a.profile.model)}`, body: null,
    headers: [["accept", "application/json"], ["x-api-key", a.key], ["anthropic-version", VERSION]],
  });
  return usable(found("Anthropic", asInt(at(j, "max_input_tokens"))));
}

/** The answer's JSON, or null for no answer in time, an error or anything else than JSON. Spec 206: logs the request before it is sent. */
async function send(a: Asking, { url, headers, body }: { url: string; headers: Header[]; body: string | null }): Promise<unknown> {
  const { http, profile, key, bodies = null, agent = "main", deadline = DEADLINE } = a, method = body === null ? "GET" : "POST";
  const ex = !bodies ? NOT_LOGGED : await bodies.request({ agent, profile: profile.name, attempt: 1, method, url, headers, body, secrets: key === null ? [] : [key] });
  try {
    const { status, bytes, truncated } = await limited(deadline, a.signal, async signal => {
      const r = await http.send({ method, url, headers, body }, signal);
      ex.received(r.status, r.headers);
      if (r.status === 401 || r.status === 403) a.onRefused?.();
      return { status: r.status, ...await r.body.take(MAX_ANSWER) };
    });
    ex.bytes(bytes);
    await ex.ended("complete");
    return status === 200 && !truncated ? await parseInSlices(bytes.toString(), a.signal) : null;
  } catch (e) {
    await ex.ended(e instanceof Cancelled ? "cancelled" : "error", (e as Error).message);
    if (e instanceof ConnError || e instanceof TimedOut || e instanceof Cancelled || e instanceof JsonError || e instanceof RangeError) return null;
    throw e;
  }
}
