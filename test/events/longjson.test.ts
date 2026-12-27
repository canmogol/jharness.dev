import { expect, test } from "bun:test";
import { parsing } from "../../src/events/json.ts";
import { strip } from "../../src/events/paths.ts";
import { inSlices } from "../../src/events/slices.ts";
import { fair, longestWait } from "../support/holds.ts";

const N = 5 << 20;
test("megabytes of white space and names with escaped surrogates don't hold the thread", async () => {
  for (const text of [`[${" ".repeat(N)}1]`, `[${"\n".repeat(N)}}`, `{"${"\\ud83d\\ude00".repeat(N / 12)}":1}`]) {
    const { longest, took } = await longestWait(() => inSlices(parsing(text)).catch(() => {}));
    expect(longest).toBeLessThan(fair(took));
  }
  const start = performance.now();
  expect(strip("a" + "\u2003".repeat(N))).toBe("a");
  expect(performance.now() - start).toBeLessThan(100);
});
