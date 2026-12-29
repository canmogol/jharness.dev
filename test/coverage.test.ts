// scripts/coverage.ts: the parts of the tests added up by line, and a folder below its floor.
import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { added, held } from "../scripts/coverage.ts";

const report = (file: string, ...lines: [number, number][]): string => `TN:\nSF:${file}\n${lines.map(([l, n]) => `DA:${l},${n}`).join("\n")}\nend_of_record\n`;
const A = "src/net/a.ts";
const PARTS = [report(A, [1, 2], [2, 0], [3, 0], [4, 0]), report("/repo/" + A, [1, 1], [2, 5], [3, 0], [4, 0]) + report("test/x.ts", [1, 1])];

test("a line counts when any part came by, whatever way the file is named", () => {
  expect([...added("/repo", PARTS)].map(([f, lines]) => [f, [...lines]])).toEqual([[A, [[1, 3], [2, 5], [3, 0], [4, 0]]], ["test/x.ts", [[1, 1]]]]);
});
test("a floor set too high fails, and one that is reached doesn't", () => {
  const counted = added("/repo", PARTS);
  expect(held(counted, [A], { net: 50 }, []).wrong).toEqual([]);
  const { wrong, text } = held(counted, [A], { net: 51 }, []);
  expect(wrong).toEqual(["src/net: the tests come by 50.0 % of its lines, and the floor is 51 %"]);
  expect(text).toContain("| `src/net` | 4 | 50.0 % | 51 % |");
  expect(text).toContain(`- \`${A}\` 50.0 %, not reached: 3-4`);
});
test("a file that is in no report fails, unless the list has it, and the list has no more than it needs", () => {
  const counted = added("/repo", PARTS), b = "src/net/b.ts";
  expect(held(counted, [A, b], { net: 50 }, []).wrong).toEqual([`${b} is in no report: no test loads it`]);
  expect(held(counted, [A, b], { net: 50 }, [b]).wrong).toEqual([]);
  expect(held(counted, [A], { net: 50 }, [A, b]).wrong).toEqual([A, b].map(f => `${f} needs no place on the list of files that aren't counted any more`));
});
test("every folder with a floor is there", () => {
  const folders = readdirSync(join(import.meta.dir, "../src"));
  const { wrong } = held(new Map(), []);
  expect(wrong.filter(w => w.includes("the floor is")).map(w => /^src\/(\w+)/.exec(w)![1]!).filter(f => !folders.includes(f))).toEqual([]);
  expect(wrong.filter(w => w.includes("the floor is")).length, "with no report at all, every floor is missed").toBe(4);
});
