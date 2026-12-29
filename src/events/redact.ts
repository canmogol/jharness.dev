// What the model body log leaves out: the values and forms of secrets, also where a stream has them in pieces (spec 206, D-235).
import { Num, parseExact, parsing, write, writing, type Exact } from "./json.ts";
import { strip } from "./paths.ts";
import { atOnce, CHUNK, STEP } from "./slices.ts";

export const REDACTED = "[redacted]";
/** Shorter secret values aren't replaced in text: a 1-character one would mask every match (as spec 193). */
export const MIN_SECRET = 4;

const SECRET_HEADERS: ReadonlySet<string> = new Set(["x-api-key", "authorization", "proxy-authorization", "cookie", "set-cookie"]);
const SECRET_QUERY_PARTS = ["key", "token", "secret", "auth", "password", "sig", "credential"];

/** x-api-key, authorization, proxy-authorization, cookies, and any name holding key, token or secret. */
export function secretHeader(name: string): boolean {
  const n = name.toLowerCase();
  return SECRET_HEADERS.has(n) || ["key", "token", "secret"].some(p => n.includes(p));
}

/** As URLEncoder.encode in UTF-8. */
const urlEncoded = (s: string): string => encodeURIComponent(s.replace(/\p{Surrogate}/gu, "?"))
  .replace(/[!'()~]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase()).replaceAll("%20", "+");

/** Each secret as it is, JSON-escaped and URL-encoded; longest first, so a longer form is replaced before a shorter one inside it. */
function variants(secrets: readonly string[]): string[] {
  const forms = new Set<string>();
  for (const s of secrets) {
    if (s.length < MIN_SECRET) continue;
    const j = write(s).slice(1, -1);
    for (const f of [s, strip(s), j, j.replaceAll("/", "\\/"), urlEncoded(s)]) if (f.length >= MIN_SECRET) forms.add(f);
  }
  return [...forms].sort((a, b) => b.length - a.length);
}

/** Every secret of at least MIN_SECRET characters replaced, in each of its forms. */
export const redact = (text: string, secrets: readonly string[]): string => atOnce(redacting(text, secrets));
/** The same for a large text, with pauses. */
export function* redacting(text: string, secrets: readonly string[]): Generator<void, string> {
  let out = text;
  for (const v of variants(secrets)) {
    const parts: string[] = [];
    let part = "", from = 0, n = 0;
    for (let at = out.indexOf(v); at >= 0; at = out.indexOf(v, from)) {
      part += out.slice(from, at) + REDACTED;
      from = at + v.length;
      if (part.length < CHUNK && ++n % STEP !== 0) continue;
      parts.push(part);
      part = "";
      yield;
    }
    if (from > 0) out = parts.join("") + part + out.slice(from);
    yield;
  }
  return out;
}

/** The URL with its user part and secret-looking query values redacted, and secret values replaced. */
export function redactUrl(url: string, secrets: readonly string[]): string {
  let s = url;
  const user = /^[^:/?#]+:\/\/([^/?#]*)@/.exec(url)?.[1], q = /^[^?#]*\?([^#]*)/.exec(url)?.[1];
  if (user !== undefined) s = s.replaceAll(user + "@", () => REDACTED + "@");
  if (q !== undefined) {
    let b = "";
    for (const part of q.split("&")) {
      const eq = part.indexOf("="), name = part.slice(0, Math.max(0, eq)).toLowerCase();
      if (b !== "") b += "&";
      b += eq >= 0 && SECRET_QUERY_PARTS.some(p => name.includes(p)) ? part.slice(0, eq + 1) + REDACTED : part;
    }
    s = s.replaceAll("?" + q, () => "?" + b);
  }
  return redact(s, secrets);
}

/** Header values by lower-case name, in order; secret ones are redacted, the rest have secret values replaced. */
export function redactHeaders(headers: Iterable<readonly [string, string]>, secrets: readonly string[]): Map<string, string> {
  const all = new Map<string, string>();
  for (const [k, v] of headers) {
    const n = k.toLowerCase(), had = all.get(n);
    all.set(n, had === undefined ? v : `${had}, ${v}`);
  }
  return new Map([...all].sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => [k, secretHeader(k) ? REDACTED : redact(v, secrets)]));
}

/** `text` without a tail that is the first `least` or more characters of a secret. */
export function dropSecretPrefix(text: string, secrets: readonly string[], least = 1): string {
  let out = text;
  for (const v of variants(secrets))
    for (let k = Math.min(v.length - 1, out.length); k >= least; k--)
      if (out.endsWith(v.slice(0, k))) { out = out.slice(0, -k); break; }
  return out;
}

/** A `data:` line of a stream, from its start to before its line end. */
interface Line {
  readonly start: number;
  readonly end: number;
  /** Its JSON, or undefined when it isn't any. */
  readonly root: Exact | undefined;
  /** What it says instead when it isn't JSON. */
  payload: string;
  changed: boolean;
}
/** One string in a stream: a JSON string value of a line, or a line that isn't JSON (no holder). */
interface Piece {
  readonly line: Line;
  readonly holder: Map<string, Exact> | Exact[] | undefined;
  readonly key: string | number;
  readonly value: string;
}
type Groups = Map<string, Piece[]>;
type Span = [from: number, to: number];
/** Stands for the JSON of a line that the stream ended in: it can't be read, so what of a key it holds can't be found either. */
export const UNFINISHED = "(unfinished line, left out)";

/**
 * Review F1 of #338: a key the model repeats comes split across stream events. Each `data:` line's JSON string values are joined,
 * in order, with the values at the same place in the other events (the JSON path, an object in a list or the event itself taken
 * by its `index` field when it has one: Anthropic's content blocks, OpenAI's choices and tool calls); data lines that aren't
 * JSON are joined with each other. A secret found in a joined text is cut out of every piece it spans, [redacted] going where it
 * starts; a joined text that ends in the first 4 or more characters of a secret loses them too. A last line that ends inside its
 * JSON (Esc, a lost connection) loses all of it. Other lines stay byte for byte.
 */
export function* redactStream(text: string, secrets: readonly string[]): Generator<void, string> {
  const forms = variants(secrets);
  if (forms.length === 0 || !text.includes("data:")) return text;
  const lines: Line[] = [], groups: Groups = new Map();
  for (let start = 0, n = 0, end: number; start <= text.length; start = end + 1) {
    end = text.indexOf("\n", start);
    if (end < 0) end = text.length;
    if (++n % STEP === 0) yield;
    if (!text.startsWith("data:", start)) continue;
    let payload = text.slice(start + 5, text[end - 1] === "\r" ? end - 1 : end), root: Exact | undefined;
    if (payload.startsWith(" ")) payload = payload.slice(1);
    const json = /^[{[]/.test(payload);
    if (json) try { root = payload.length < CHUNK ? parseExact(payload) : yield* parsing(payload); } catch { /* handled as text */ }
    const line = { start, end, root, payload, changed: false };
    lines.push(line);
    if (root !== undefined) yield* walk(line, root, groups);
    else if (json && end === text.length && payload !== "[DONE]") { line.payload = UNFINISHED; line.changed = true; }
    else add(groups, "raw", { line, holder: undefined, key: "", value: payload });
  }
  let n = 0;
  for (const g of groups.values()) {
    if (++n % STEP === 0) yield;
    yield* cutSecrets(g, forms);
  }
  const parts: string[] = [];
  let from = 0;
  for (const [n, l] of lines.entries()) {
    if (n % STEP === 0) yield;
    if (!l.changed) continue;
    const json = l.root === undefined ? [l.payload] : l.end - l.start < CHUNK ? [write(l.root)] : yield* writing(l.root);
    parts.push(text.slice(from, l.start), "data: ", ...json, text[l.end - 1] === "\r" ? "\r" : "");
    from = l.end;
  }
  return parts.length === 0 ? text : parts.join("") + text.slice(from);
}
function add(groups: Groups, place: string, p: Piece): void {
  const g = groups.get(place);
  if (g) g.push(p); else groups.set(place, [p]);
}
/** An object's whole-number `index` field, by which it is known instead of by its place in a list. */
function index(n: Exact): string {
  const i = n instanceof Map ? n.get("index") : undefined;
  return i instanceof Num && i.integral ? "#" + BigInt.asIntN(64, BigInt(i.text)) : "";
}
/** Adds each string in a line's JSON to the group of its place. */
function* walk(line: Line, root: Exact, groups: Groups): Generator<void, void> {
  const inside = (holder: Exact, path: string) => Array.isArray(holder) ? { holder, path, list: true, entries: holder.entries() as Iterator<[string | number, Exact]> }
    : holder instanceof Map ? { holder, path, list: false, entries: holder.entries() as Iterator<[string | number, Exact]> } : null;
  const stack = [inside(root, index(root))!];
  for (let n = 1; stack.length > 0; n++) {
    if (n % STEP === 0) yield;
    const { holder, path, list, entries } = stack.at(-1)!, next = entries.next();
    if (next.done) { stack.pop(); continue; }
    const [key, c] = next.value;
    if (typeof c === "string") { add(groups, `${path}/${key}`, { line, holder, key, value: c }); continue; }
    const at = index(c), below = inside(c, list && at !== "" ? `${path}/${at}` : `${path}/${key}${at}`);
    if (below) stack.push(below);
  }
}

/** Two lists of spans in order as one, with spans that meet made one. */
function* union(a: readonly Span[], b: readonly Span[]): Generator<void, Span[]> {
  if (b.length === 0) return a as Span[];
  const out: Span[] = [];
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    if ((i + j) % STEP === 0) yield;
    const [from, to] = j === b.length || i < a.length && a[i]![0] <= b[j]![0] ? a[i++]! : b[j++]!, last = out.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}
/** Cuts each secret out of the pieces of one joined text. */
function* cutSecrets(pieces: readonly Piece[], forms: readonly string[]): Generator<void, void> {
  const blocks: string[] = [];
  for (let i = 0; i < pieces.length; i += STEP) { blocks.push(pieces.slice(i, i + STEP).map(p => p.value).join("")); if (i > 0) yield; }
  const joined = blocks.join("");
  let spans: Span[] = [];
  for (const f of forms) {
    const found: Span[] = [];
    for (let at = joined.indexOf(f); at >= 0; at = joined.indexOf(f, at + 1)) if (found.push([at, at + f.length]) % STEP === 0) yield;
    spans = yield* union(spans, found);
    for (let k = Math.min(f.length - 1, joined.length); k >= MIN_SECRET; k--)
      if (joined.endsWith(f.slice(0, k))) { spans = yield* union(spans, [[joined.length - k, joined.length]]); break; }
    if (joined.length > CHUNK) yield;
  }
  if (spans.length === 0) return;
  // Each piece's characters, kept or cut; [redacted] where a span starts. The spans are sorted and apart, and the pieces come in
  // order, so one cursor walks both (review R1 of #338: linear, not per character per span).
  let start = 0, cursor = 0, n = 0;
  for (const p of pieces) {
    const end = start + p.value.length, parts: string[] = [];
    let i = start;
    while (i < end) {
      if (++n % STEP === 0) yield;
      while (cursor < spans.length && spans[cursor]![1] <= i) cursor++;
      const span = spans[cursor];
      if (span === undefined || span[0] >= end) { parts.push(joined.slice(i, end)); break; }
      if (i < span[0]) { parts.push(joined.slice(i, span[0])); i = span[0]; }
      if (i === span[0]) parts.push(REDACTED);
      i = Math.min(span[1], end);
    }
    const out = parts.join("");
    if (out !== p.value) {
      p.line.changed = true;
      if (p.holder instanceof Map) p.holder.set(p.key as string, out);
      else if (p.holder) p.holder[p.key as number] = out;
      else p.line.payload = out;
    }
    start = end;
  }
}
