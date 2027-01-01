// Spec 264: where a reply ends, in whatever parts it comes, against a plain reading of the whole text and against the finder of the code that runs.
import { describe, expect, test } from "bun:test";
import { find } from "../../src/agent/jsblocks.ts";
import { ReplyEnd, RESULT_LINE, STOP_SEQUENCES } from "../../src/llm/replyend.ts";
import { fair, longestWait } from "../support/holds.ts";
import { parts, SHAPES, WHOLE } from "../support/ranon.ts";

async function read(text: string, size: number | (() => number)): Promise<{ text: string; ended: string | null; out: string[] }> {
  const out: string[] = [], r = new ReplyEnd(t => out.push(t));
  if (typeof size === "number") { for (const p of parts(text, size)) if (!await r.feed(p)) break; }
  else for (let i = 0, n; i < text.length; i += n) if (n = size(), !await r.feed(text.slice(i, i + n))) break;
  r.finish();
  return { text: r.text, ended: r.ended, out };
}
/** The end of the last line and blank lines after it. */
const LINE_ENDS = /[\n\r\u0085\u2028\u2029](?:[ \t]{0,3}[\n\r\u0085\u2028\u2029])*$/;
/** The same from the whole text at once, slowly and line by line. */
function plainly(text: string): { text: string; ended: string | null } {
  let ran = false, open: { fence: string; js: boolean; empty: boolean; at: number } | null = null, at = 0;
  const end = (to: number, ended: string): { text: string; ended: string } => ({ text: text.slice(0, to).replace(LINE_ENDS, ""), ended });
  while (at < text.length) {
    const to = /[\n\r\u0085\u2028\u2029]/.exec(text.slice(at)), line = text.slice(at, to ? at + to.index : text.length), next = at + line.length + 1;
    if (open !== null) {
      const m = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (m && m[1]![0] === open.fence[0] && m[1]!.length >= open.fence.length) {
        if (ran && open.empty) return end(open.at, "block");
        ran ||= open.js;
        open = null;
      } else if (/\S/.test(line)) open.empty = false;
    } else {
      const m = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*([^ \t\n\x0b\f\r`]*)/.exec(text.slice(at));
      if (m) {
        const js = /^(js|javascript)$/i.test(m[2]!), lf = text.indexOf("\n", at);
        if (js && ran) return end(at, "block");
        if (lf < 0) break;
        open = { fence: m[1]!, js, empty: true, at };
        at = lf + 1;
        continue;
      }
      if (ran && line.startsWith(RESULT_LINE)) return end(at, "result");
    }
    at = next;
  }
  return { text, ended: null };
}
/** Random numbers that a seed gives again. */
const random = (seed: number) => (n: number): number => { seed = Math.imul(seed ^ seed >>> 15, 0x2c1b3c6d) + 0x9e3779b9 | 0; return (seed >>> 8) % n; };

describe("ReplyEndTest", () => {
  const PIECES = ["```", "````", "~~~", "`", "``", "js", "javascript", "JS", "json", " ", "   ", "\t", "\n", "\n", "\n", "\n\n", "\r\n", "\r", "\u2028", "\x0b", "x", "1 + 1", "```js\n", "```js\n1\n```\n",
    "```\n", "\n```", "```\n```", RESULT_LINE, "Result of", "\n" + RESULT_LINE, "text\n", "    ```", "   ```js\n"];
  test("the shapes, in parts of every size", async () => {
    for (const s of SHAPES) for (const size of [1, 2, 3, 7, 50, 1e6]) expect(await read(s.reply, size), `${s.name}, ${size}`).toMatchObject({ text: s.kept, ended: s.ended });
    for (const t of WHOLE) for (const size of [1, 2, 3, 7, 50, 1e6]) expect(await read(t, size), t).toMatchObject({ text: t, ended: null });
  });
  test("a part that is let through comes as one", async () => {
    const text = "One.\n\n```js\n1\n```\n\nTwo.\n\n```json\n{}\n```";
    expect((await read(text, 1e6)).out).toEqual([text]);
  });
  test("random replies, as a plain reading has them, and the code that runs is the same", async () => {
    const ends = { block: 0, result: 0, null: 0 };
    for (let seed = 1; seed <= 20_000; seed++) {
      const n = random(seed), text = Array.from({ length: 2 + n(14) }, () => PIECES[n(PIECES.length)]!).join(""), want = plainly(text), got = await read(text, () => 1 + n(6));
      expect({ seed: JSON.stringify(text), text: got.text, ended: got.ended, shown: got.out.join("") }).toEqual({ seed: JSON.stringify(text), ...want, shown: want.text } as never);
      ends[`${want.ended}` as "block"]++;
      const code = await find(text);
      if (want.ended !== null) expect(await find(got.text), JSON.stringify(text)).toEqual(code);
    }
    // Enough of each, or the comparison says nothing.
    expect(Math.min(...Object.values(ends))).toBeGreaterThan(300);
  });
  test("the same in large parts, wherever a slice of the work ends in them", async () => {
    const ends = { block: 0, result: 0, null: 0 };
    for (let seed = 1; seed <= 12_000; seed++) {
      // A first line that ends up to 60 characters before a slice does, or the one after it.
      const n = random(seed), pad = "x".repeat(8192 * (1 + n(2)) - 1 - n(60)) + "\n", text = pad + Array.from({ length: 2 + n(14) }, () => PIECES[n(PIECES.length)]!).join("") + (n(2) === 0 ? "" : "\n" + "y".repeat(9000));
      const want = plainly(text), got = await read(text, n(3) === 0 ? () => 8193 + n(3000) : 1e6);
      expect([seed, got.text === want.text, got.ended, got.out.join("") === want.text]).toEqual([seed, true, want.ended, true]);
      ends[`${want.ended}` as "block"]++;
    }
    expect(Math.min(...Object.values(ends))).toBeGreaterThan(100);
  });
  test("one part of megabytes leaves the thread to others, whatever it holds", async () => {
    const FEW = "```js\n1\n```\n", SHAPES_OF_MB: Record<string, string> = {
      "one line": "word ".repeat(800_000), "code": "```js\n" + "const a = 1;\n".repeat(300_000), "short lines": "```js\n/*" + "y\n".repeat(2e6), "opening fences": "```js\n".repeat(700_000),
      "blocks of text": FEW + "```x\n1\n```\n".repeat(400_000), "ticks": FEW + "`".repeat(4e6), "blank lines": FEW + " \n".repeat(2e6), "an empty block": FEW + "```\n" + " \n".repeat(2e6) };
    for (const [name, text] of Object.entries(SHAPES_OF_MB)) {
      let got!: Awaited<ReturnType<typeof read>>;
      const { longest, took } = await longestWait(async () => { got = await read(text, 1e9); });
      expect(got.text === text, name).toBeTrue();
      expect(longest, name).toBeLessThan(fair(took));
    }
  }, 30_000);
  test("a megabyte takes linear time, whatever it holds", async () => {
    const FEW = "```js\n1\n```\n";
    for (const t of ["```js\n" + "x".repeat(1e6), FEW + "`".repeat(1e6), FEW + "```\n" + " ".repeat(1e6), FEW + "```x\n1\n```\n".repeat(9e4), FEW + " \n".repeat(5e5)]) {
      const at = performance.now();
      expect((await read(t, 4)).text.length).toBe(t.length);
      expect(performance.now() - at).toBeLessThan(5000);
    }
  });
  test("the stop sequences end a block or a line, so none is met in a reply's first opening fence", async () => {
    for (const s of STOP_SEQUENCES) expect("I'll read it.\n\n\n```js\napi.readFile('a')\n```\n").not.toContain(s);
    for (const s of STOP_SEQUENCES) expect((await read("```js\n1\n```".slice(0, s.startsWith("```") ? -3 : undefined) + s, 5)).ended, s).not.toBeNull();
  });
});
