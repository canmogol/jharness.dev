// Opens, lists and shows pull requests with an adapter (specs 172 and 200, D-208). The requests go through the session's proxy and
// its rules to the adapter's API for the repository's host only; redirects are never followed, answers are read up to a limit,
// and the token never appears in a result or an error.
import { normalize, parse as parseUri, read as readUri } from "../config/uri.ts";
import { JsonError, parse as parseJson, parseInSlices, write, type Fields } from "../events/json.ts";
import { isBlank, withoutSlashes } from "../events/paths.ts";
import { ConnError, header, sameServer, type Header } from "./conn.ts";
import { at, type Call, type Forge, type ForgeRepo, fullName, type Proposal, under } from "./forge.ts";
import { Cancelled, check, client as proxied, HttpException, limited, TimedOut, type HttpClient, type HttpRequest } from "./httpclient.ts";
import { line, listedJson, NAME_CHARS, PullView, TITLE_CHARS } from "./pullview.ts";

const MB = 1024 * 1024;
/**
 * An answer to a new pull request is read up to this, whatever http.maxResponseBytes is, so that one that was opened is never
 * reported as failed for its answer's size.
 */
const OPEN_BYTES = 16 * MB;
/** The most pull requests one list asks for. */
export const MAX_LIST = 50;

interface Answer { readonly status: number; readonly raw: string; readonly json: unknown; readonly link: string | null }
/** What every request of one call shares: one deadline for all of them and their bodies. */
interface Doing { readonly forge: Forge; readonly repo: ForgeRepo; readonly client: HttpClient; readonly token: string | null; readonly timeout: number;
  readonly end: number; readonly signal: AbortSignal | undefined }
export interface Asked {
  readonly forge: Forge;
  readonly repo: ForgeRepo;
  /** The git host's token; null sends none, which only reading takes. */
  readonly token: string | null;
  /** Where the token came from, such as `the token in GITLAB_TOKEN (git.credentials key "gitlab.com")`, for the messages; never the token. */
  readonly source: string;
  /** In milliseconds. */
  readonly timeout: number;
  readonly signal?: AbortSignal | undefined;
}
interface Options {
  /** Makes the client for one call; by default the session's. */
  readonly client?: () => HttpClient;
  /** Where an adapter's API is; tests give a server of their own. */
  readonly route?: (api: string) => string;
  /** http.maxResponseBytes. */
  readonly maxBytes?: number;
}

const left = (d: Doing): number => d.end - performance.now();
const past = (message: string): HttpException => new HttpException(message, 0, true);
const redact = (text: string, token: string | null): string => token ? text.replaceAll(token, "***") : text;
const git = (from: number, fields: Fields, output: string, truncated: boolean, timedOut = false): Fields =>
  ({ ...fields, exitCode: 0, output, truncated, timedOut, durationMs: Math.trunc(performance.now() - from) });

export class ForgeClient {
  readonly #client: () => HttpClient;
  readonly #route: (api: string) => string;
  readonly #maxBytes: number;
  constructor({ client = proxied, route = api => api, maxBytes = 10 * MB }: Options = {}) {
    this.#client = client;
    this.#route = route;
    this.#maxBytes = maxBytes;
  }
  #start({ forge, repo, token, timeout, signal }: Asked): Doing {
    return { forge, repo, client: this.#client(), token: token || null, timeout, end: performance.now() + timeout, signal };
  }

  /** Opens the pull request. An HttpException has the product's reason when it refuses, with its status. */
  async open(asked: Asked, p: Proposal): Promise<Fields> {
    const { forge: f, repo, token, source } = asked, from = performance.now();
    if (token === null || isBlank(token)) throw new HttpException(`no ${f.product} token for ${repo.host}/${fullName(repo)}: the user maps one in`
      + ` git.credentials`);
    if (p.draft && f.noDrafts !== null) throw new HttpException(f.noDrafts);
    const own = f.api(repo), api = this.#route(own), d = this.#start(asked), built = f.request(api, repo, p),
      r = { ...built, headers: [...built.headers, f.auth(token)] };
    checked(r, d);
    // A mistake in an adapter must never send the token anywhere else.
    if (!sameOrigin(r.url, api)) throw new Error(`${f.kind} built a request for ${parseUri(r.url)?.host}, not its API ${parseUri(api)?.host}`);
    let a: Answer;
    try { a = await send(d, r, "opening", f.noun, OPEN_BYTES); }
    catch (e) {
      // Past the deadline the request may have gone, with only its answer missing.
      if (e instanceof HttpException
        && e.pastDeadline)
        throw past(`${e.message}; the ${f.noun} may have been opened: check with api.git({op: "prList"}) before opening it again`);
      throw e;
    }
    const o = f.opened(a.status, a.json, p);
    if (!o) throw new HttpException(redact(f.refused({ status: a.status, answer: a.json, raw: a.raw, repo, proposal: p, source }), token), a.status);
    if (o.number <= 0 || !o.url.startsWith("https://")) throw new HttpException(`${f.product} answered ${a.status} without a ${f.noun} number or URL`);
    const output = `opened ${f.noun} ${f.mark}${o.number}: ${o.url} (${p.head} → ${p.base})${o.draft ? " (draft)" : ""}\n`;
    const dropped = p.draft && !o.draft ? `(${f.draftDropped ?? f.product + " opened it ready for review, not as a draft"})\n` : "";
    return git(from, { number: o.number, url: o.url, repository: fullName(repo), base: p.base, head: p.head, draft: o.draft }, output + dropped, false);
  }

  /** Lists the open pull requests, newest first; `max` is from 1 to MAX_LIST. */
  async list(asked: Asked, max: number): Promise<Fields> {
    if (!(max >= 1 && max <= MAX_LIST)) throw new RangeError("max must be from 1 to " + MAX_LIST);
    const { forge: f, repo } = asked, from = performance.now(), d = this.#start(asked), what = f.noun + "s", a = await this.#get(d, f.list(repo, max), what);
    if (a.status !== 200) throw refusal(d, what, a, asked.source);
    if (!Array.isArray(a.json) && !Array.isArray(at(a.json, "values")))
      throw new HttpException(`${f.product} answered ${a.status} without a list of ${what}`);
    const all = f.listed(a.json), shown = all.slice(0, max), truncated = all.length >= max;
    const lines = shown.map(p => `${f.mark}${p.number} ${line(p.head, NAME_CHARS)} → ${line(p.base, NAME_CHARS)}: ${line(p.title, TITLE_CHARS)}${p.draft
      ? " (draft)" : ""}\n`);
    if (shown.length === 0) lines.push(`no open ${what} on ${fullName(repo)}\n`);
    else if (truncated) lines.push(`(the first ${max}; there may be more)\n`);
    return withoutToken(git(from, {
      pullRequests: shown.map(listedJson), count: shown.length, truncated, repository: fullName(repo), provider: f.kind, host: repo.host,
    }, lines.join(""), truncated), d.token);
  }

  /**
   * Shows one pull request: its state, checks and reviews. A call for one of those that fails leaves its part unknown, with a
   * note, instead of failing the whole.
   */
  async view(asked: Asked, number: number): Promise<Fields> {
    if (!(number >= 1)) throw new RangeError("number must be a whole number from 1");
    const { forge: f, repo } = asked, from = performance.now(), d = this.#start(asked), what = `${f.noun} ${f.mark}${number}`,
      a = await this.#get(d, f.view(repo, number), what);
    if (a.status !== 200) throw refusal(d, what, a, asked.source);
    if (typeof a.json !== "object" || a.json === null
      || Array.isArray(a.json))
      throw new HttpException(`${f.product} answered ${a.status} without a ${f.noun}`);
    const v = new PullView();
    f.viewed(a.json, v);
    if (v.pull.number !== number) throw new HttpException(`${f.product} answered with ${f.noun} ${f.mark}${v.pull.number}, not ${f.mark}${number}`);
    let timedOut = false;
    for (const call of f.more(repo, v)) if (!await this.#step(d, call, v)) timedOut = true;
    return withoutToken(git(from, { ...v.json(), repository: fullName(repo), provider: f.kind, host: repo.host }, v.output(f), v.checksTruncated, timedOut),
      d.token);
  }
  /** One of a view's calls on its own, for the contract tests. */
  async step(asked: Asked, call: Call, v: PullView): Promise<void> { await this.#step(this.#start(asked), call, v); }

  /** Makes a call and those that its answer leads to; false when the time was over. */
  async #step(d: Doing, first: Call, v: PullView): Promise<boolean> {
    const { forge: f } = d;
    for (let call: Call | null = first; call; ) {
      const { name } = call;
      if (left(d) <= 0) {
        if (call === first) v.failed(name, `the ${name} call wasn't made: the view timed out after ${d.timeout} ms`);
        return false;
      }
      try {
        const a: Answer = await this.#get(d, call.path, name);
        if (a.status !== 200) {
          v.failed(name, redact(`${f.product} refused the ${name} call (HTTP ${a.status}): ${f.reason(a.json, a.raw)}`, d.token));
          return true;
        }
        f.read(name, a.json, v);
        call = f.next?.(call, a.json, a.link, v) ?? null;
      } catch (e) {
        if (!(e instanceof HttpException) || d.signal?.aborted) throw e;
        v.failed(name, redact(e.message, d.token));
        return !e.pastDeadline;
      }
    }
    return true;
  }
  /** A GET of a path under the adapter's read base, checked to stay under it. */
  async #get(d: Doing, path: string, what: string): Promise<Answer> {
    const { forge: f, repo, token } = d, own = f.readBase?.(repo) ?? f.api(repo);
    if (!sameServer(readUri(own), readUri(f.api(repo)))) throw new Error(`${f.kind}'s read base ${own} isn't its API's host ${parseUri(f.api(repo))?.host}`);
    const base = this.#route(own), r: HttpRequest = { method: "GET", url: under(base, path), headers: readHeaders(f, token) };
    checked(r, d);
    if (!isUnder(r.url, base, f.encoded?.(repo)
      ?? null))
      throw new Error(`${f.kind} built a read for ${parseUri(r.url)?.host}${parseUri(r.url)?.path}, not under ${base}`);
    return send(d, r, "reading", what, this.#maxBytes);
  }
}
/** The headers of a read, with the token's when there is one. */
export const readHeaders = (f: Forge, token: string | null): Header[] => [...f.readHeaders, ...token ? [f.auth(token)] : []];

/** Refuses a request that can't be sent before it is; what refuses a header quotes its value, token and all. */
function checked(r: HttpRequest, { forge: f, token }: Doing): void {
  try { check(r); }
  catch (e) { throw new HttpException(redact(`${f.product} request couldn't be built: ${(e as Error).message}`, token)); }
}
/** Sends a request and reads its answer, all before the deadline; the token is in no message. */
async function send(d: Doing, r: HttpRequest, act: "opening" | "reading", what: string, cap: number): Promise<Answer> {
  const { forge: { product, noun }, token } = d, doing = `${act} the ${what}`, no = (why: string): HttpException => new HttpException(redact(why, token));
  let status: number, headers: readonly Header[], truncated: boolean, raw: string, json: unknown;
  try {
    [status, headers, truncated, raw, json] = await limited(left(d), d.signal, async signal => {
      const a = await d.client.send(r, signal), got = await a.body.take(cap);
      if (got.truncated) return [a.status, a.headers, true, "", null];
      // Before anything is read from it or cut, so that a token across a field's bound leaves no part of itself.
      const raw = redact(got.bytes.toString("utf8"), token);
      return [a.status, a.headers, false, raw, await jsonOf(raw, signal)];
    });
  } catch (e) {
    if (e instanceof TimedOut) throw past(`${product} timed out after ${d.timeout} ms while ${doing}`);
    if (e instanceof Cancelled) throw new HttpException("interrupted while " + doing);
    if (!(e instanceof ConnError)) throw no(`${product} request failed while ${doing}: ${(e as Error).message}`);
    const why = unanswered(product, r.url, e);
    throw no(e.kind !== "refused" ? why : `${why} (no connection was made, so nothing was ${r.method === "GET" ? "read" : "sent"}${r.method === "POST"
      ? ": nothing was opened" : ""})`);
  }
  if (truncated) {
    throw new HttpException(act === "opening" && status >= 200 && status < 300
      ? `${product} answered ${status}: the ${noun} was opened, but its answer is over ${cap} bytes, so its number and URL weren't read; find it with`
        + ` api.git({op: "prList"})`
      : `${product}'s answer while ${doing} is over http.maxResponseBytes (${cap} bytes)`);
  }
  return { status, raw, json, link: header(headers, "link") };
}
/** A refusal of the proxy is the network rules' or the user's answer, not the host's: say how to allow it. */
export function unanswered(product: string, url: string, e: ConnError): string {
  if (e.kind !== "denied") return `${product} didn't answer: ${e.message || (e.kind === "refused" ? "connection refused" : e.name)}`;
  const host = parseUri(url)?.host;
  return `the proxy refused ${host}: the network rules don't allow it, or it was denied when asked; allow it with /network allow ${host} (an allow line in`
    + ` ~/.jharness/network.rules), then try again`;
}
/** An answer as JSON; an empty object when it is none. A large one is read in slices. */
export async function jsonOf(body: string, signal?: AbortSignal): Promise<unknown> {
  try { return isBlank(body) ? {} : await parseInSlices(body, signal); }
  catch (e) { if (e instanceof JsonError) return {}; throw e; }
}

/** A refused read in the product's words, with what to do for the usual statuses. */
function refusal({ forge: f, repo, token }: Doing, what: string, a: Answer, source: string): HttpException {
  const r = fullName(repo),
    setup = `the user (not the agent) maps one to ${repo.host}/${r} in git.credentials in ~/.jharness/settings.json, puts it in ~/.jharness/secrets (mode`
      + ` 0600) or the environment, and restarts JHarness`;
  const wants = ` (${f.product} wants a token: ${setup})`;
  const hint = a.status === 401 ? token === null ? wants : ` (${source} was refused: it may have expired or been revoked; ${setup})`
    : a.status === 403 ? token === null ? wants : ` (${source} can't read ${f.noun}s on ${r}: it needs read access to the repository and its ${f.noun}s)`
    : a.status !== 404 ? ""
    : token === null ? ` (no public repository or ${f.noun} there; for a private one ${setup})`
      : ` (no repository ${r} or ${what} the token can see on ${repo.host})`;
  return new HttpException(redact(`${f.product} refused reading the ${what} on ${r} (HTTP ${a.status}): ${f.reason(a.json, a.raw)}${hint}`, token), a.status);
}
/** The whole result without the token, which a host can repeat in any field; it is looked for as JSON writes it. */
function withoutToken(result: Fields, token: string | null): Fields {
  if (token === null) return result;
  const written = write(token).slice(1, -1), text = write(result);
  return text.includes(written) ? parseJson(text.replaceAll(written, "***")) as Fields : result;
}

/** Whether a request goes to the API's server, under its path. */
export function sameOrigin(url: string, api: string): boolean {
  const a = readUri(url), b = readUri(api);
  return sameServer(a, b) && a.path.startsWith(b.path);
}
/** Whether a read stays under its base: no . or .. in its path, and no % but in the one part that the adapter encodes. */
export function isUnder(url: string, base: string, encoded: string | null): boolean {
  const a = readUri(url), b = readUri(base), root = withoutSlashes(normalize(b).path) + "/";
  if (!sameServer(a, b) || a.path.split("/").some(s => s === "." || s === "..")) return false;
  if ((encoded === null ? a.path : a.path.replace(`/${encoded}/`, () => "/x/")).includes("%")) return false;
  return normalize(a).path === a.path && a.path.startsWith(root);
}
