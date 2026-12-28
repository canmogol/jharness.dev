// Letting go of old results (spec 248, D-314): what an agent's code printed is sent again with every request, and most of it is used once. From time to time the
// old, large ones are replaced, many at once, by their two ends and a note with a number; the copies kept here give the whole text back to that agent alone.
//
// Replacing a message loses the prompt cache from there on, so it happens only when the cache is gone anyway or enough goes to pay for that. Which part of a
// message was printed is known from when it was made, never looked for in the text, which the agent's code could imitate.
import type { CacheTtl } from "../config/modelprofiles.ts";
import { utf8Length, type Fields } from "../events/json.ts";
import { user, type ChatMessage } from "../llm/modelprovider.ts";
import { asInt, at as field, items } from "../net/jsonfields.ts";
import { grouped } from "./javatext.ts";

export const RESULT_PREFIX = "Result of your code:\n";
/** About 3.5 characters a token, which overestimates a little for code and English. */
export const estimate = (text: string): number => Math.trunc((text.length * 2 + 6) / 7);

/** The agent works with its latest results, long or short. */
export const KEEP_LAST = 5;
/** A shorter one saves less than its note costs. */
const MIN_CHARS = 2000;
/** Less than this at once isn't worth a new cache entry. */
const MIN_TOKENS = 5000;
/** What stays of each end. */
const END_CHARS = 300;
/** How much an agent's copies may take, in UTF-8; past it the oldest go. */
export const COPY_BYTES = 8 << 20;
/** More than any session gives; a higher one comes from a damaged file or a text that imitates a note. */
const MAX_NUMBER = 1_000_000;
/** What a block's result has around an old one that it prints whole: "Console output:", "Result:" and the line that says how much was cut. */
const AROUND = 100;
const LASTS: Readonly<Record<CacheTtl, number>> = { "5m": 5 * 60_000, "1h": 60 * 60_000 };

/** The provider's prompt cache for this conversation: there, or nobody knows better; gone after a pause; or not used at all. */
export type Cache = "kept" | "gone" | "off";
/** `last` is when the last reply ended, by the wall clock, which goes on while a laptop sleeps; null before the first. A clock that was set back is no pause. */
export function cacheAt(provider: string, ttl: CacheTtl | null, last: number | null, now: number): Cache {
  if (ttl === null) return provider === "anthropic" ? "off" : "kept";
  return last !== null && now - last > LASTS[ttl] ? "gone" : "kept";
}

export interface Moment {
  /** The setting `agent.letGoAt`, in tokens; 0 for never. */
  readonly letGoAt: number;
  readonly window: number;
  readonly cache: Cache;
  /** The first `size` messages were counted by the model, which gave `scale` times our estimate. */
  readonly counted?: { readonly size: number; readonly scale: number };
}
export interface LetGo {
  readonly results: number;
  readonly reason: "pause" | "size";
  /** What the conversation is smaller by, and how much of that is in the counted messages. */
  readonly tokens: number;
  readonly ofCounted: number;
}
/** For the session's state file. `at` is a result's place in the conversation, `chars` how long its printed part is now, `old` the number of one that was let go. */
export interface SavedResults {
  /** The highest number given. */
  readonly last: number;
  readonly results: readonly { readonly at: number; readonly chars: number; readonly old?: number }[];
  readonly copies: readonly { readonly n: number; readonly text: string }[];
}

/** What the user reads of it, in the terminal, with -p and in /context; the page's jharnessLetGoLine says the same. */
export function letGoLine(e: Fields): string {
  const [n, before, after] = ["results", "tokensBefore", "tokensAfter"].map(k => asInt(e[k])) as [number, number, number];
  return `let go of ${n} old result${n === 1 ? "" : "s"}: about ${grouped(before)} → ${grouped(after)} tokens`;
}

interface Result { message: ChatMessage; chars: number; old: number | null }

const isHigh = (c: number): boolean => c >= 0xd800 && c < 0xdc00, isLow = (c: number): boolean => c >= 0xdc00 && c < 0xe000;
/** Whether a cut before this place would halve a character. */
const inside = (s: string, at: number): boolean => isHigh(s.charCodeAt(at - 1)) && isLow(s.charCodeAt(at));
/** What stands for a printed text once it was let go. */
function shortened(text: string, n: number): string {
  const from = inside(text, END_CHARS) ? END_CHARS - 1 : END_CHARS, end = text.length - END_CHARS, to = inside(text, end) ? end + 1 : end;
  return `${text.slice(0, from)}\n[${grouped(to - from)} characters let go to save room.${hint(n)}]\n${text.slice(to)}`;
}
const hint = (n: number): string => ` api.oldResult(${n}) gives the whole result as it was; files may have changed since.`;
const NOTE = /api\.oldResult\((\d{1,9})\)/g;
const HINT = / api\.oldResult\((\d{1,9})\) gives the whole result as it was; files may have changed since\./g;

export class OldResults {
  /** The results that are in the conversation, oldest first. */
  #results: Result[] = [];
  /** By number, oldest first. */
  readonly #copies = new Map<number, string>();
  #bytes = 0;
  /** The highest number given; it only goes up, as a summary or a reply may still name an old one. */
  #last = 0;
  /** How long the longest text is that `get` gave to the block that runs. */
  #given = 0;

  /** A result that was just added to the conversation; its printed part follows the prefix and has `chars` characters. */
  add(message: ChatMessage, chars: number): void { this.#results.push({ message, chars, old: null }); }
  /** The last message with a note, or null. */
  get lastNote(): ChatMessage | null { return this.#results.findLast(r => r.old !== null)?.message ?? null; }
  /** Forgets the results, and their copies, whose messages are no longer in the conversation. */
  keep(conversation: readonly ChatMessage[]): void {
    const there = new Set(conversation);
    this.#results = this.#results.filter(r => {
      if (there.has(r.message)) return true;
      if (r.old !== null) this.#drop(r.old);
      return false;
    });
  }
  #drop(n: number): void {
    const text = this.#copies.get(n);
    if (text === undefined) return;
    this.#copies.delete(n);
    this.#bytes -= utf8Length(text);
  }
  #keep(n: number, text: string): void {
    this.#copies.set(n, text);
    this.#bytes += utf8Length(text);
    for (const oldest of this.#copies.keys()) {
      if (this.#bytes <= COPY_BYTES) break;
      this.#drop(oldest);
    }
  }

  /** Replaces in `conversation` all results that may go, when it is the moment for it; null when nothing changed. */
  letGo(conversation: ChatMessage[], { letGoAt, window, cache, counted = { size: 0, scale: 1 } }: Moment): LetGo | null {
    if (letGoAt <= 0) return null;
    const may = this.#results.slice(0, -KEEP_LAST).filter(r => r.old === null && r.chars >= MIN_CHARS);
    if (may.length === 0) return null;
    const places = new Map(conversation.map((m, i) => [m, i]));
    let inCounted = 0, others = 0;
    const next = may.map((r, i) => {
      const { content } = r.message, at = places.get(r.message)!, end = RESULT_PREFIX.length + r.chars, text = content.slice(RESULT_PREFIX.length, end), n = this.#last + 1 + i;
      const message = user(RESULT_PREFIX + shortened(text, n) + content.slice(end)), chars = message.content.length - (content.length - r.chars), saves = estimate(content) - estimate(message.content);
      if (at < counted.size) inCounted += saves; else others += saves;
      return { r, at, n, text, message, chars };
    });
    const ofCounted = Math.round(inCounted * counted.scale), tokens = ofCounted + others, least = Math.min(MIN_TOKENS, letGoAt);
    if (tokens < (cache === "kept" ? Math.max(least, Math.min(letGoAt, Math.trunc(window / 4))) : least)) return null;
    for (const { r, at, n, text, message, chars } of next) {
      conversation[at] = message;
      Object.assign(r, { message, chars, old: n } satisfies Partial<Result>);
      this.#last = n;
      this.#keep(n, text);
    }
    return { results: next.length, reason: cache === "gone" ? "pause" : "size", tokens, ofCounted };
  }

  /** The whole text of a result that was let go; an Error for the agent when it isn't there. */
  get(n: number): string {
    const text = this.#copy(n);
    this.#given = Math.max(this.#given, text.length);
    return text;
  }
  /** Before a block runs. */
  beginStep(): void { this.#given = 0; }
  /**
   * How many characters a block's result may have, where `max` is the limit: a little more for one that prints an old result whole. That may already have been cut
   * at the limit, and cut again it would lose the line that says so.
   */
  room(max: number): number { return this.#given === 0 ? max : Math.min(Math.max(max, this.#given + AROUND), max + 10 * AROUND); }
  #copy(n: number): string {
    if (!Number.isSafeInteger(n) || n < 1) throw new Error("oldResult needs the number that a note gives, such as api.oldResult(12)");
    if (n > this.#last) throw new Error(`no result ${n} was let go: every result without a note is whole in your conversation. The notes give the numbers`);
    return this.#copies.get(n) ?? fail(`the copy of result ${n} is gone. Run the code again if you need what it gave, unless that would do something twice`);
  }

  /** A message as it was before its result went, for a text that is written from the conversation once more. Without its copy only the note's call goes. */
  whole(m: ChatMessage): ChatMessage {
    const r = this.#results.find(x => x.message === m), text = r && r.old !== null ? this.#copies.get(r.old) : undefined;
    if (text !== undefined) return user(RESULT_PREFIX + text + m.content.slice(RESULT_PREFIX.length + r!.chars));
    if (m.role !== "user" || !m.content.startsWith(RESULT_PREFIX)) return m;
    const content = m.content.replace(HINT, (hint, n: string) => this.#copies.has(Number(n)) ? hint : "");
    return content === m.content ? m : user(content);
  }

  saved(conversation: readonly ChatMessage[]): SavedResults {
    const places = new Map(conversation.map((m, i) => [m, i]));
    return { last: this.#last, copies: [...this.#copies].map(([n, text]) => ({ n, text })),
      results: this.#results.map(({ message, chars, old }) => ({ at: places.get(message)!, chars, ...old !== null && { old } })) };
  }
  /**
   * Starts from a saved conversation. What was saved comes from a file, so what doesn't fit is left out: such a result stays as it is. Null for a session that an
   * older version saved, which drops the numbers too; the notes in its conversation then say which were given.
   */
  restore(conversation: readonly ChatMessage[], saved: SavedResults | null): void {
    this.#results = [];
    this.#copies.clear();
    this.#bytes = 0;
    const whole = (v: unknown, k: string): number => { const n = field(v, k); return typeof n === "number" && Number.isSafeInteger(n) ? n : -1; }, given = (n: number): number => n <= MAX_NUMBER ? n : 0;
    this.#last = Math.max(0, given(whole(saved, "last")));
    for (const { role, content } of conversation) if (role === "user") for (const [, n] of content.matchAll(NOTE)) this.#last = Math.max(this.#last, given(Number(n)));
    let before = -1;
    for (const s of items(field(saved, "results"))) {
      const at = whole(s, "at"), chars = whole(s, "chars"), old = given(whole(s, "old")), message = conversation[at];
      if (at <= before || message?.role !== "user" || !message.content.startsWith(RESULT_PREFIX)) continue;
      if (chars < 0 || RESULT_PREFIX.length + chars > message.content.length) continue;
      before = at;
      this.#results.push({ message, chars, old: old < 1 ? null : old });
    }
    const there = new Set(this.#results.map(r => r.old));
    for (const c of items(field(saved, "copies"))) {
      const n = whole(c, "n"), text = field(c, "text");
      if (there.has(n) && typeof text === "string") this.#keep(n, text);
    }
  }
}
const fail = (why: string): never => { throw new Error(why); };
