import { expect, test } from "bun:test";
import { parsing } from "../../src/events/json.ts";
import { strip } from "../../src/events/paths.ts";
import { inSlices } from "../../src/events/slices.ts";
import { fair, longestWait, spent } from "../support/holds.ts";

const N = 5 << 20;
test("megabytes of white space and names with escaped surrogates don't hold the thread", async () => {
  for (const text of [`[${" ".repeat(N)}1]`, `[${"\n".repeat(N)}}`, `{"${"\\ud83d\\ude00".repeat(N / 12)}":1}`]) {
    const { longest, took } = await longestWait(() => inSlices(parsing(text)).catch(() => {}));
    expect(longest).toBeLessThan(fair(took));
  }
  const blank = "\u2003", inside = "a" + blank.repeat(20_000) + "b";
  expect(strip("a" + blank.repeat(N))).toBe("a");
  expect(strip(inside)).toBe(inside);
  // Processor time, the best of three: 20 here; 160 when each of the five million is asked by a pattern, and 800 when one looks for the end at each of a run.
  const end = "a" + blank.repeat(N);
  expect(Math.min(...[1, 2, 3].map(() => spent(() => { strip(end); strip(inside); })))).toBeLessThan(100);
});
