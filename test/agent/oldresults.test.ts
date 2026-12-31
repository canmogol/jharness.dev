// Spec 248 (D-314): which old results of the agent's code go, when, what stands in their place, and the copies. The rules alone; the loop is in letgo.test.ts.
import { describe, expect, test } from "bun:test";
import { cacheAt, COPY_BYTES, KEEP_LAST, OldResults, RESULT_PREFIX, type Moment, type SavedResults } from "../../src/agent/oldresults.ts";
import { assistant, estimate, user, type ChatMessage } from "../../src/llm/modelprovider.ts";
import { Gen } from "../support/gen.ts";

const MINUTE = 60_000;
const at = (o: Partial<Moment> = {}): Moment => ({ letGoAt: 40_000, window: 1_000_000, cache: "kept", ...o });
/** A text of so many characters that says which one it is. */
const printed = (i: number, chars: number): string => `result ${i} `.padEnd(chars, `line of ${i}\n`).slice(0, chars);
interface Talk { readonly old: OldResults; readonly messages: ChatMessage[]; readonly texts: string[]; readonly tails: string[] }
/** A prompt, then for each size a reply with code and its result; `tail` is what the host adds after what the code printed. */
function talk(sizes: readonly number[], tail: (i: number) => string = () => "", text = printed): Talk {
  const old = new OldResults(), messages = [user("go")], texts = sizes.map((n, i) => text(i, n)), tails = sizes.map((_, i) => tail(i));
  for (const [i, t] of texts.entries()) {
    const m = user(RESULT_PREFIX + t + tails[i]);
    messages.push(assistant("```js\nnext()\n```"), m);
    old.add(m, t.length);
  }
  return { old, messages, texts, tails };
}
const result = (t: Talk, i: number): string => t.messages[2 + 2 * i]!.content;
/** The results that a note stands for now, by their place in the talk. */
const gone = (t: Talk): number[] => t.texts.flatMap((x, i) => result(t, i) === RESULT_PREFIX + x + t.tails[i] ? [] : [i]);
const refusal = (f: () => unknown): string => {
  try { f(); } catch (e) { return (e as Error).message; }
  throw new Error("it wasn't refused");
};
const BIG = 30_000;

describe("which results go", () => {
  test("nothing goes before letGoAt is reached, then all that may go at once", () => {
    // Each of 30,000 characters saves about 8,360 tokens, so five are needed for 40,000.
    const t = talk(Array(9).fill(BIG)), before = structuredClone(t.messages);
    expect(t.old.letGo(t.messages, at())).toBeNull();
    expect(t.messages).toEqual(before);
    const more = talk(Array(10).fill(BIG)), r = more.old.letGo(more.messages, at())!;
    expect(r).toMatchObject({ results: 5, reason: "size" });
    expect(r.tokens).toBeGreaterThanOrEqual(40_000);
    expect(gone(more)).toEqual([0, 1, 2, 3, 4]);
    expect(more.old.letGo(more.messages, at({ cache: "gone" })), "the last 5 stay, whatever happens").toBeNull();
  });
  test("a quarter of a small window is enough", () => {
    const t = talk(Array(7).fill(BIG));
    expect(t.old.letGo(t.messages, at({ window: 80_000 }))).toBeNull();
    expect(t.old.letGo(t.messages, at({ window: 64_000 }))).toMatchObject({ results: 2, reason: "size" });
  });
  test("never less than 5,000 tokens, in the smallest window too, unless letGoAt is lower", () => {
    const small = (): Talk => talk([14_000, ...Array(KEEP_LAST).fill(BIG)]);
    for (const m of [at({ cache: "gone" }), at({ cache: "off" }), at({ window: 8000 }), at({ cache: "gone", letGoAt: 5000 })]) {
      const t = small();
      expect(t.old.letGo(t.messages, m)).toBeNull();
      expect(gone(t)).toEqual([]);
    }
    for (const m of [at({ letGoAt: 1000 }), at({ letGoAt: 3000, cache: "gone" }), at({ letGoAt: 1000, window: 2000 })]) {
      const t = small();
      expect(t.old.letGo(t.messages, m)).toMatchObject({ results: 1 });
    }
    const t = small();
    expect(t.old.letGo(t.messages, at({ letGoAt: 4000 })), "3,790 tokens").toBeNull();
  });
  test("the least is 5,000 tokens to the token", () => {
    const sizes = [BIG, ...Array(KEEP_LAST).fill(10)], plain = talk(sizes), { tokens } = plain.old.letGo(plain.messages, at({ cache: "gone" }))!;
    // A model that counts so much less than we estimate that this one result comes to `wanted`.
    const one = (wanted: number): boolean => { const t = talk(sizes); return t.old.letGo(t.messages, at({ cache: "gone", counted: { size: 100, scale: wanted / tokens } })) !== null; };
    expect([one(4999), one(5000)]).toEqual([false, true]);
  });
  test("5,000 tokens are enough when the cache is gone or off", () => {
    for (const [cache, reason] of [["gone", "pause"], ["off", "size"]] as const) {
      const t = talk([BIG, ...Array(KEEP_LAST).fill(100)]);
      expect(t.old.letGo(t.messages, at()), "with the cache it stays").toBeNull();
      expect(t.old.letGo(t.messages, at({ cache }))).toMatchObject({ results: 1, reason });
    }
  });
  test("a result under 2,000 characters stays, and counts as one of the last 5", () => {
    const t = talk([1999, 2000, BIG, BIG, 10, 10, 10, 10, 10]);
    expect(t.old.letGo(t.messages, at({ cache: "gone" }))).toMatchObject({ results: 3 });
    expect(gone(t)).toEqual([1, 2, 3]);
  });
  test("off means never", () => {
    for (const cache of ["kept", "gone", "off"] as const) {
      const t = talk(Array(40).fill(BIG));
      expect(t.old.letGo(t.messages, at({ letGoAt: 0, cache, window: 1000 }))).toBeNull();
      expect(gone(t)).toEqual([]);
    }
  });
  test("tokens are counted as the model counts them, for the messages that it has counted", () => {
    // The model says twice the estimate, so half as many results are enough.
    const t = talk(Array(8).fill(BIG)), r = t.old.letGo(t.messages, at({ counted: { size: t.messages.length, scale: 2 } }))!;
    expect(r.results).toBe(3);
    const plain = talk(Array(10).fill(BIG)), p = plain.old.letGo(plain.messages, at())!;
    expect(r.tokens / 3).toBeCloseTo(p.tokens / 5 * 2, 0);
    const none = talk(Array(8).fill(BIG));
    expect(none.old.letGo(none.messages, at({ counted: { size: 1, scale: 2 } })), "these came after its count").toBeNull();
  });
});

describe("when the cache is gone", () => {
  test("only once more time has passed than it lasts", () => {
    const last = 1_000_000_000;
    for (const [ttl, ms] of [["5m", 5 * MINUTE], ["1h", 60 * MINUTE]] as const) {
      expect(cacheAt("anthropic", ttl, last, last + ms - 1000)).toBe("kept");
      expect(cacheAt("anthropic", ttl, last, last + ms)).toBe("kept");
      expect(cacheAt("anthropic", ttl, last, last + ms + 1)).toBe("gone");
      expect(cacheAt("anthropic", ttl, last, last - 60 * MINUTE), "a clock that was set back").toBe("kept");
      expect(cacheAt("anthropic", ttl, null, last), "no reply yet").toBe("kept");
    }
  });
  test("a provider without a cache, and one whose cache nobody knows", () => {
    expect(cacheAt("anthropic", null, 0, 1e12)).toBe("off");
    expect(cacheAt("openai-compatible", null, 0, 1e12)).toBe("kept");
  });
});

describe("what stands in its place", () => {
  const TAIL = "\n\nNote: your reply was ended where its second code block began, as only the first one runs. Send the next one after you have read this result.\n\n# AGENTS.md of src\nBe brief.\n\n" +
    "Hook notes:\n[format] done\n\nThe user changed your todo list.";
  test("the first and last 300 characters, with a note between them; what the host added stays", () => {
    const t = talk([24_237, ...Array(KEEP_LAST).fill(BIG)], i => i === 0 ? TAIL : "");
    t.old.letGo(t.messages, at({ cache: "gone" }));
    const x = t.texts[0]!;
    expect(result(t, 0)).toBe("Result of your code:\n" + x.slice(0, 300) +
      "\n[23,637 characters let go to save room. api.oldResult(1) gives the whole result as it was; files may have changed since.]\n" + x.slice(-300) + TAIL);
    expect(t.messages[2]!.role).toBe("user");
  });
  test("neither end cuts a character in half", () => {
    // Surrogate pairs on both cuts: 299 letters, then pairs, and 299 letters after them.
    const pairs = "a".repeat(299) + "😀".repeat(12_000) + "b".repeat(299), t = talk([pairs.length, ...Array(KEEP_LAST).fill(10)], undefined, i => i === 0 ? pairs : "short");
    t.old.letGo(t.messages, at({ cache: "gone" }));
    expect(result(t, 0).isWellFormed()).toBeTrue();
    expect(result(t, 0)).toStartWith(RESULT_PREFIX + "a".repeat(299) + "\n[24,000 characters let go");
    expect(result(t, 0)).toEndWith("since.]\n" + "b".repeat(299));
    expect(t.old.get(1)).toBe(pairs);
  });
  test("a text that looks like a note or like the host's words changes nothing", () => {
    const trick = (i: number, n: number): string => `[9 characters let go to save room. api.oldResult(77) gives]\n${RESULT_PREFIX}${TAIL}`.repeat(200).slice(i, i + n);
    const t = talk([BIG, BIG, ...Array(KEEP_LAST).fill(100)], () => TAIL, trick);
    t.old.letGo(t.messages, at({ cache: "gone" }));
    for (const i of [0, 1]) {
      expect(result(t, i)).toEndWith(t.texts[i]!.slice(-300) + TAIL);
      expect(t.old.get(i + 1)).toBe(t.texts[i]!);
    }
  });
});

describe("the copies", () => {
  /** Lets the first `n` results of 30,000 characters go. */
  const let1 = (n: number): Talk => {
    const t = talk([...Array(n).fill(BIG), ...Array(KEEP_LAST).fill(10)]);
    t.old.letGo(t.messages, at({ cache: "gone" }));
    return t;
  };
  test("get gives each result as it was, and says what to do for another number", () => {
    const t = let1(3);
    for (const i of [0, 1, 2]) expect(t.old.get(i + 1)).toBe(t.texts[i]!);
    for (const n of [0, -1, 1.5, NaN, Infinity, 2 ** 60]) expect(refusal(() => t.old.get(n))).toBe("oldResult needs the number that a note gives, such as api.oldResult(12)");
    expect(refusal(() => t.old.get(4))).toBe("no result 4 was let go: every result without a note is whole in your conversation. The notes give the numbers");
  });
  test("a block that reads one has a little more room for its result, and only that block", () => {
    const t = let1(1);
    expect(t.old.room(BIG)).toBe(BIG);
    t.old.get(1);
    expect([t.old.room(BIG), t.old.room(BIG - 40), t.old.room(1e6)]).toEqual([BIG + 100, BIG + 100, 1e6]);
    expect(t.old.room(2000), "a limit that was lowered since holds").toBe(3000);
    t.old.beginStep();
    expect(t.old.room(BIG)).toBe(BIG);
  });
  test("a removed message takes its copy along, and no number comes twice", () => {
    const t = let1(3);
    // As /undo of the later ones does.
    t.messages.length = 3;
    t.old.keep(t.messages);
    expect(t.old.get(1)).toBe(t.texts[0]!);
    expect(refusal(() => t.old.get(2))).toBe("the copy of result 2 is gone. Run the code again if you need what it gave, unless that would do something twice");
    const add = (i: number, chars: number): void => {
      const text = printed(i, chars), m = user(RESULT_PREFIX + text);
      t.messages.push(assistant("more"), m);
      t.old.add(m, text.length);
    };
    for (let i = 0; i < 6; i++) add(i + 50, BIG);
    expect(t.old.letGo(t.messages, at({ cache: "gone" }))).toMatchObject({ results: 1 });
    expect(t.old.get(4)).toBe(printed(50, BIG));
    t.messages.length = 0;
    t.old.keep(t.messages);
    for (const n of [1, 2, 3, 4]) expect(refusal(() => t.old.get(n))).toContain("is gone");
  });
  test("past 8 MB the oldest go first; a text counts in bytes", () => {
    const n = 400, wide = (i: number, chars: number): string => printed(i, 9) + "ü€".repeat((chars - 9) / 2), t = talk([...Array(n).fill(BIG - 1), ...Array(KEEP_LAST).fill(11)], undefined, wide);
    t.old.letGo(t.messages, at({ cache: "gone" }));
    const bytes = Buffer.byteLength(t.texts[0]!), fit = Math.floor(COPY_BYTES / bytes);
    expect(COPY_BYTES).toBe(8 * 1024 * 1024);
    expect(fit).toBeLessThan(n);
    expect(refusal(() => t.old.get(n - fit))).toContain("is gone");
    for (const i of [n - fit + 1, n]) expect(t.old.get(i)).toBe(t.texts[i - 1]!);
  });
});

describe("a message as it was", () => {
  const HOOKS = "\n\nHook notes:\nx";
  test("with its copy put back, also after a restore; any other stays the same object", () => {
    const t = talk([BIG, 3000, BIG, ...Array(KEEP_LAST).fill(BIG)], () => HOOKS), before = structuredClone(t.messages);
    t.old.letGo(t.messages, at({ cache: "gone" }));
    const other = new OldResults(), copy = structuredClone(t.messages);
    other.restore(copy, JSON.parse(JSON.stringify(t.old.saved(t.messages))));
    expect(t.messages.map(m => t.old.whole(m))).toEqual(before);
    expect(copy.map(m => other.whole(m))).toEqual(before);
    for (const m of [t.messages[0]!, t.messages[1]!, t.messages.at(-1)!]) expect(t.old.whole(m)).toBe(m);
  });
  test("without its copy the note no longer names a call that would fail", () => {
    const t = talk([BIG, ...Array(KEEP_LAST).fill(10)], () => HOOKS);
    t.old.letGo(t.messages, at({ cache: "gone" }));
    const lost = new OldResults(), x = t.texts[0]!, want = `${RESULT_PREFIX}${x.slice(0, 300)}\n[29,400 characters let go to save room.]\n${x.slice(-300)}${HOOKS}`;
    lost.restore(t.messages, { ...t.old.saved(t.messages), copies: [] });
    expect(lost.whole(t.messages[2]!).content).toBe(want);
    const older = new OldResults();
    older.restore(t.messages, null);
    expect(older.whole(t.messages[2]!).content, "from 0.0.7, which drops what was saved").toBe(want);
  });
});

describe("saved and restored", () => {
  const TALK = (): Talk => talk([BIG, 3000, BIG, ...Array(KEEP_LAST).fill(BIG)], i => i % 2 === 0 ? "\n\nHook notes:\nx" : "");
  /** As the state file keeps it: other message objects, and JSON between. */
  const again = (t: Talk, change: (s: { -readonly [K in keyof SavedResults]: SavedResults[K] }) => void = () => {}): Talk => {
    const saved = JSON.parse(JSON.stringify(t.old.saved(t.messages))), messages = structuredClone(t.messages), old = new OldResults();
    change(saved);
    old.restore(messages, saved);
    return { ...t, messages, old };
  };
  test("a restored one goes on as the first would have", () => {
    const a = TALK();
    a.old.letGo(a.messages, at({ cache: "gone" }));
    const b = again(a);
    for (const i of [0, 1, 2]) expect(b.old.get(i + 1)).toBe(a.texts[i]!);
    for (const t of [a, b]) for (let i = 0; i < 6; i++) {
      const m = user(RESULT_PREFIX + printed(i, BIG));
      t.messages.push(assistant("x"), m);
      t.old.add(m, BIG);
    }
    expect(b.old.letGo(b.messages, at())).toEqual(a.old.letGo(a.messages, at()));
    expect(b.messages).toEqual(a.messages);
    expect(b.old.saved(b.messages)).toEqual(a.old.saved(a.messages));
  });
  test("without what was saved, as from 0.0.7, no result goes and no number of a note comes again", () => {
    const a = TALK();
    a.old.letGo(a.messages, at({ cache: "gone" }));
    const messages = structuredClone(a.messages), old = new OldResults();
    old.restore(messages, null);
    expect(old.letGo(messages, at({ cache: "gone" }))).toBeNull();
    expect(messages).toEqual(a.messages);
    expect(refusal(() => old.get(2))).toContain("the copy of result 2 is gone");
    for (let i = 0; i < 6; i++) {
      const m = user(RESULT_PREFIX + printed(i, BIG));
      messages.push(assistant("x"), m);
      old.add(m, BIG);
    }
    old.letGo(messages, at({ cache: "gone" }));
    expect(old.get(4)).toBe(printed(0, BIG));
  });
  test("results that are named twice or out of order count once, and a second restore starts anew", () => {
    const a = talk(Array(7).fill(BIG)), old = new OldResults(), of = (...at: number[]): SavedResults => ({ last: 0, copies: [], results: at.map(i => ({ at: i, chars: BIG })) });
    old.restore(a.messages, of(2, 4, 4, 2, 4, 2, 4));
    expect(old.letGo(a.messages, at({ cache: "gone" })), "two results are among the last five").toBeNull();
    a.old.letGo(a.messages, at({ cache: "gone" }));
    // Nine times what a third of the limit takes: the copies of an earlier conversation don't count.
    const text = "x".repeat(COPY_BYTES / 3), message = user(RESULT_PREFIX + "short"), one = { last: 1, results: [{ at: 0, chars: 5, old: 1 }], copies: [{ n: 1, text }] };
    for (let i = 0; i < 9; i++) old.restore([message], one);
    expect(old.get(1)).toBe(text);
    old.restore([message], { last: 1, results: [], copies: [] });
    expect(refusal(() => old.get(1))).toContain("is gone");
  });
  test("a number past a million, which no session gives, is ignored", () => {
    for (const [last, said] of [[2 ** 50, 999_999_999], [1_000_001, 1_000_001], [0, 1_000_001]] as const) {
      const t = talk([BIG, ...Array(KEEP_LAST).fill(10)]), saved = { ...t.old.saved(t.messages), last }, old = new OldResults();
      t.messages[0] = user(`go, api.oldResult(${said})`);
      old.restore(t.messages, saved);
      expect(old.letGo(t.messages, at({ cache: "gone" }))).toMatchObject({ results: 1 });
      expect(old.get(1)).toBe(t.texts[0]!);
    }
    const t = talk([BIG]), old = new OldResults();
    old.restore(t.messages, { last: 1_000_000, results: [], copies: [] });
    expect(refusal(() => old.get(1_000_000))).toContain("is gone");
  });
  test("what doesn't fit the conversation is left out", () => {
    const a = TALK();
    a.old.letGo(a.messages, at({ cache: "gone" }));
    const wrong: Record<string, unknown>[] = [{ at: 1, chars: 5 }, { at: 0, chars: 1 }, { at: 999, chars: 5 }, { at: -2, chars: 5 }, { at: 8, chars: 1e9 }, { at: 8, chars: -1 }, { at: "8", chars: 5 }, {}];
    const b = again(a, s => { s.results = wrong as never; s.copies = [{ n: 1, text: 5 }, { n: "x", text: "y" }, null, { n: 99, text: "later" }, { n: 2, text: "of no result" }] as never; });
    expect(b.old.letGo(b.messages, at({ cache: "gone" }))).toBeNull();
    expect(b.messages).toEqual(a.messages);
    for (const n of [1, 2]) expect(refusal(() => b.old.get(n))).toContain("is gone");
    for (const s of [5, "x", [], { results: 5, copies: "x", last: -1 }]) expect(() => new OldResults().restore([user("a")], s as never)).not.toThrow();
  });
});

test("random talks hold to the rules", () => {
  let went = 0, kept = 0;
  for (let seed = 1; seed <= 400; seed++) {
    const g = new Gen(seed), sizes = Array.from({ length: g.below(30) }, () => g.of([0, 10, 1999, 2000, 2001, 5000, 12_000, BIG])), tails = sizes.map(() => g.of(["", "\n\nHook notes:\nx"]));
    const t = talk(sizes, i => tails[i]!), m = at({ letGoAt: g.of([0, 1000, 5000, 40_000]), window: g.of([8000, 32_000, 200_000, 1_000_000]), cache: g.of(["kept", "gone", "off"]) });
    const before = structuredClone(t.messages), sum = (all: readonly ChatMessage[]): number => all.reduce((n, x) => n + estimate(x.content), 0);
    const may = sizes.flatMap((n, i) => n >= 2000 && i < sizes.length - KEEP_LAST ? [i] : []), r = t.old.letGo(t.messages, m), least = Math.min(5000, m.letGoAt);
    expect(t.messages.map(x => x.role)).toEqual(before.map(x => x.role));
    if (r === null) {
      kept++;
      expect(t.messages).toEqual(before);
      continue;
    }
    went++;
    expect(m.letGoAt).toBeGreaterThan(0);
    expect(gone(t)).toEqual(may);
    expect(r.results).toBe(may.length);
    expect(r.tokens).toBe(sum(before) - sum(t.messages));
    expect(r.tokens).toBeGreaterThanOrEqual(m.cache === "kept" ? Math.max(least, Math.min(m.letGoAt, m.window / 4 | 0)) : least);
    for (const [k, i] of may.entries()) {
      expect(t.old.get(k + 1)).toBe(t.texts[i]!);
      expect(result(t, i)).toEndWith(t.texts[i]!.slice(-300) + t.tails[i]);
    }
  }
  expect(Math.min(went, kept)).toBeGreaterThan(50);
});
