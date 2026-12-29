// A parser with a fault behind six conditions, one after the other: input that no search led by coverage finds by chance (test/fuzz.test.ts).
import type { Parser } from "./parsers.ts";

const LETTERS = [..."abcdefghijklmnopqrstuvwxyz"];
/** Each condition on a line of its own, as lines are what is counted. */
function locked(s: string): string {
  if (s[0] !== "s") return "no";
  if (s[1] !== "e") return "no";
  if (s[2] !== "s") return "no";
  if (s[3] !== "a") return "no";
  if (s[4] !== "m") return "no";
  if (s[5] !== "e") return "no";
  throw new TypeError("behind the last lock");
}
export const PARSERS = { locked: { files: ["test/support/lockedparser.ts"], seeds: [""], words: LETTERS, holds: locked } } satisfies Record<string, Parser>;
