// Anthropic's prompt cache, by the rules of its documentation as of 2026-12-28 (platform.claude.com, "Prompt caching"): an entry is made only at a block with a
// mark and holds the whole prompt up to it; each mark looks for one at itself and at the 19 blocks before; an entry lives for its lifetime from the start of the
// last request that made or read it. A cost is counted in tokens of 3.5 characters. What it can't tell is how the real one behaves beyond that.
import { isObject, type Fields } from "../../src/events/json.ts";

const LOOKS_AT = 20, MINUTE = 60_000, tokens = (s: string): number => Math.trunc((s.length * 2 + 6) / 7);
export interface Use { readonly read: number; readonly written: number; readonly marks: number; readonly total: number }
interface Block { readonly text: string; readonly ttl: number | null }

const blocksOf = (content: unknown): Block[] => typeof content === "string" ? [{ text: content, ttl: null }]
  : (content as Fields[]).map(({ text, cache_control: c }) => ({ text: String(text), ttl: isObject(c) ? c["ttl"] === "1h" ? 60 * MINUTE : 5 * MINUTE : null }));
export class PromptCache {
  /** When each entry ends, by its prompt's hash. */
  readonly #entries = new Map<string, number>();
  /** What a request that starts at `now` reads and writes. */
  request(body: Fields, now: number): Use {
    const messages = body["messages"] as { role: string; content: unknown }[];
    const blocks = [...body["system"] === undefined ? [] : blocksOf(body["system"]), ...messages.flatMap(m => blocksOf(m.content))];
    const keys: string[] = [], upTo: number[] = [];
    for (const [i, { text }] of blocks.entries()) {
      keys.push(Bun.hash(`${keys[i - 1] ?? body["model"]}|${text}`).toString(36));
      upTo.push((upTo[i - 1] ?? 0) + tokens(text));
    }
    const marks = blocks.flatMap((b, i) => b.ttl === null ? [] : [i]);
    let read = 0;
    for (const m of marks) for (let i = m; i >= 0 && i > m - LOOKS_AT; i--) if ((this.#entries.get(keys[i]!) ?? -1) >= now) {
      read = Math.max(read, upTo[i]!);
      this.#entries.set(keys[i]!, now + blocks[m]!.ttl!);
      break;
    }
    for (const m of marks) this.#entries.set(keys[m]!, now + blocks[m]!.ttl!);
    const last = marks.at(-1);
    return { read, written: last === undefined ? 0 : upTo[last]! - read, marks: marks.length, total: upTo.at(-1)! };
  }
}
/** The same request with the marks of D-312 alone: the prompt's first three blocks and the last message. */
export function markedBefore(body: Fields): Fields {
  const mark = { type: "ephemeral" }, messages = body["messages"] as { role: string; content: unknown }[];
  return { ...body, system: blocksOf(body["system"]).map(({ text }, i) => ({ type: "text", text, ...i < 3 && { cache_control: mark } })),
    messages: messages.map(({ role, content }, i) => ({ role, content: blocksOf(content).map(({ text }) => ({ type: "text", text, ...i === messages.length - 1 && { cache_control: mark } })) })) };
}
