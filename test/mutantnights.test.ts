// scripts/mutant-nights.ts: every file has its turn, and a night's result says which share fell and which faults survived.
import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { costs, EVERY_NIGHT, IN_TURN, jobs, JOBS, NIGHTS, nightOf, nights, PLANTING_MS, result, sharesOf, sumOf, WORKERS } from "../scripts/mutant-nights.ts";
import type { Part, Shares } from "../scripts/mutant-nights.ts";
import { listed, reasonsOf, stale, type Fault, type FileResult } from "../scripts/mutants.ts";

const ROOT = join(import.meta.dir, "..");

const under = (folders: readonly string[], files: Iterable<string>): string[] => [...files].filter(f => folders.some(d => f.startsWith(d))).sort();

test("each file has its turn, every night or once in a round, and its faults are shared out among that night's jobs once each", () => {
  const { costs: cost, untested } = costs(ROOT, {}), round = nights(cost);
  const dates = Array.from({ length: NIGHTS }, (_, i) => new Date(Date.UTC(2026, 11, 28 + i)).toISOString());
  expect(round.length).toBe(NIGHTS);
  expect(under(IN_TURN, round.flat())).toEqual(under(IN_TURN, cost.keys()));
  for (const files of round) expect(under(EVERY_NIGHT, files)).toEqual(under(EVERY_NIGHT, cost.keys()));
  expect(cost.size).toBeGreaterThan(70);
  for (const f of ["src/security/denylist.ts", "src/engine/engine.ts", "src/net/egressproxy.ts", "src/process/runner.ts"]) expect(round.flat()).toContain(f);
  // Only what runs in a program of its own can't be tried this way.
  const engine = ["jsbox.ts", "worker/lock.ts", "worker/main.ts", "worker/realm.js", "worker/worker.ts"];
  expect(untested).toEqual([...engine.map(f => "src/engine/" + f), "src/process/guard.ts"]);
  expect(dates.map(nightOf).sort((a, b) => a - b), "the dates go round").toEqual(Array.from({ length: NIGHTS }, (_, i) => i + 1));
  expect(() => nightOf("tonight")).toThrow("no date");
  for (const files of round) {
    const mine = jobs(files, cost), load = mine.map(m => [...m].reduce((a, [f, p]) => a + cost.get(f)! * p.mine.length / p.of, 0));
    expect(mine.length).toBe(JOBS);
    for (const f of files) {
      const pieces = mine.flatMap(m => m.get(f) ?? []);
      expect(pieces.flatMap(p => p.mine).sort((a, b) => a - b), f).toEqual(Array.from({ length: pieces[0]!.of }, (_, i) => i));
    }
    expect(Math.max(...load), files.join()).toBeLessThanOrEqual(load.reduce((a, b) => a + b, 0) / JOBS * 1.5 + 1);
  }
});
test("no job is given more than it has time for, by what is stored; when this fails, a round needs more nights", () => {
  const { costs: cost } = costs(ROOT, sharesOf(ROOT));
  for (const files of nights(cost)) for (const mine of jobs(files, cost)) {
    const minutes = [...mine].reduce((a, [f, p]) => a + cost.get(f)! * p.mine.length / p.of, 0) / WORKERS / 60;
    expect(minutes, [...mine.keys()].join(" ")).toBeLessThan(PLANTING_MS / 60_000);
  }
});
test("nights are as even as the order of the files allows, and what was measured counts", () => {
  expect(nights(new Map([["a", 1], ["b", 1], ["c", 1], ["d", 9], ["e", 1], ["f", 1]]), 3)).toEqual([["a", "b", "c"], ["d"], ["e", "f"]]);
  expect(nights(new Map([["src/security/x.ts", 3], ["a", 1], ["b", 1]]), 2)).toEqual([["src/security/x.ts", "a"], ["src/security/x.ts", "b"]]);
  expect(nights(new Map([["a", 5]]), 3)).toEqual([["a"], [], []]);
  const { costs: cost } = costs(ROOT, { "src/net/address.ts": { share: 1, seconds: 12345, tests } });
  expect(cost.get("src/net/address.ts")).toBe(12345);
});
test("what is stored names files and places that are there", () => {
  for (const f of Object.keys(sharesOf(ROOT))) expect(existsSync(join(ROOT, f)), f).toBeTrue();
  const reasons = reasonsOf(ROOT);
  expect(stale(reasons, listed(ROOT, [...new Set(reasons.map(r => r.file))]))).toEqual([]);
});

const TESTS = ["test/net/a.test.ts"], tests = sumOf(TESTS);
const DATE = "2026-12-29", A = "src/net/a.ts", B = "src/net/b.ts";
const fault = (start: number, is: Fault["result"], more: Partial<Fault> = {}): Fault =>
  ({ line: start, column: 3, start, end: start + 1, code: "a < b", fault: "((a) <= (b))", within: "", in: "",
    result: is, by: null, tried: 1, reason: null, ...more });
const file = (name: string, places: number, faults: Fault[], more: Partial<FileResult> = {}): FileResult =>
  ({ file: name, places, faults, leftOut: [], tests: TESTS, notRun: [], alone: {}, seconds: 10, ...more });
/** Four jobs; A is cut in two, with 3 of its 4 faults noticed. */
const TWO = { 1: [file(A, 4, [fault(1, "noticed"), fault(3, "survived")])], 2: [file(A, 4, [fault(2, "timed out"), fault(4, "noticed")])] };
const four = (more: Partial<Record<number, FileResult[]>> = {}): Part[] =>
  [1, 2, 3, 4].map(job => ({ date: DATE, job, files: ({ ...TWO, ...more } as Partial<Record<number, FileResult[]>>)[job] ?? [] }));
const asked = (stored: Shares, parts = four()): ReturnType<typeof result> => result(DATE, parts, stored);

test("a share below the stored one is wrong, and each survivor is named by file and line", () => {
  const fell = asked({ [A]: { share: 0.8, seconds: 5, tests } });
  expect(fell.wrong).toEqual([`${A}: the tests notice 0.75 of its faults, and 0.8 before`]);
  expect(fell.text).toContain(`- \`${A}:3:3\` \`\` a < b \`\` → \`\` ((a) <= (b)) \`\``);
  expect(fell.text).toContain(`| \`${A}\` | 4 | 4 | 1 | 0 | 2 | 1 | 0 | 1 | 0.75 | 0.8 | 20 |`);
  expect(fell.text).not.toContain("To store");
  expect(asked({ [A]: { share: 0.75, seconds: 5, tests } }).wrong).toEqual([]);
});
test("without a stored share nothing is wrong, and there is one to paste; so there is for a better one", () => {
  for (const stored of [{} as Shares, { [A]: { share: 0.5, seconds: 5, tests } }]) {
    const { wrong, text } = asked(stored);
    expect(wrong).toEqual([]);
    expect(JSON.parse(`{${/```json\n([^]*?)\n```/.exec(text)![1]!}}`)).toEqual({ [A]: { share: 0.75, seconds: 20, tests } });
  }
});
test("a fault that changes nothing doesn't count, for its reason", () => {
  const b = file(B, 2, [fault(1, "noticed"), fault(2, "survived", { reason: "it is so anyway" })]);
  const { text } = asked({ [B]: { share: 1, seconds: 1, tests } }, four({ 3: [b] }));
  expect(text).toContain(`| \`${B}\` | 2 | 2 | 1 | 0 | 1 | 0 | 1 | 0 | 1 | 1 | 10 |`);
});
test("a file whose time was over has no share, and gets more room", () => {
  const late = asked({ [B]: { share: 0.9, seconds: 10, tests } }, four({ 3: [file(B, 10, [fault(1, "noticed"), fault(2, "survived")])] }));
  expect(late.wrong).toEqual([]);
  expect(late.text).toContain("### Not finished");
  expect(late.text).toContain(`${JSON.stringify(B)}: { "share": 0.9, "seconds": 50, "tests": "${tests}" }`);
});
test("a file that can't reach its share any more is wrong, though its time was over", () => {
  const excused = fault(4, "survived", { reason: "it is so anyway" });
  const parts = four({ 3: [file(B, 10, [fault(1, "noticed"), fault(2, "survived"), fault(3, "survived"), excused])] });
  expect(asked({ [B]: { share: 0.7, seconds: 10, tests } }, parts).wrong).toEqual([]);
  const { wrong, text } = asked({ [B]: { share: 0.8, seconds: 10, tests } }, parts);
  expect(wrong).toEqual([`${B}: with 4 of 10 faults tried, the tests notice 0.777 at most, and 0.8 before`]);
  expect(text).toContain("### Not finished");
});
test("which tests were tried is said, those that never are, and when it were others than for the stored share", () => {
  expect(asked({ [A]: { share: 0.75, seconds: 20, tests } }).text).not.toContain("Other tests than");
  const { wrong, text } = asked({ [A]: { share: 0.75, seconds: 20, tests: "0" } });
  expect(wrong).toEqual([]);
  expect(text).toContain(`### Other tests than when the share was stored`);
  expect(text).toContain(`- \`${A}\`: 1 tests now`);
  expect(text).toContain(`"tests": "${tests}" }`);
  expect(asked({ [A]: { share: 0.8, seconds: 20, tests: "0" } }).wrong).toEqual([
    `${A}: the tests notice 0.75 of its faults, and 0.8 before, when other tests were tried`]);
  const long = four({ 3: [file(B, 1, [fault(1, "noticed")], { notRun: ["test/cli/long.test.ts", "test/net/slow.test.ts"] })] });
  expect(asked({}, long).text).toContain(`- \`${B}\`: cli/long, net/slow`);
});
test("what only a long test of the second round noticed is said, added up over the jobs", () => {
  const long = "test/cli/long.test.ts", part = (line: number, n: number): FileResult[] => [file(B, 2, [fault(line, "noticed")], { alone: { [long]: n } })];
  expect(asked({}, four({ 3: part(1, 1), 4: part(2, 2) })).text).toContain(`- \`${B}\`: 3 by ${long}`);
  expect(asked({}).text).not.toContain("second round");
});
test("a job that stopped is wrong, and what it had done before counts", () => {
  const { wrong, text } = asked({}, four().map(p => p.job === 2 ? { ...p, error: "the tests can't be started here" } : p));
  expect(wrong).toEqual(["job 2 stopped: the tests can't be started here"]);
  expect(text).toContain(`| \`${A}\` | 4 | 4 |`);
});
test("a job without a result, one of another night, and a test that fails without a fault are wrong", () => {
  expect(asked({}, four().slice(1)).wrong).toEqual([`job 1 has no result of ${DATE}`]);
  expect(asked({}, four().map(p => p.job === 4 ? { ...p, date: "2026-12-30" } : p)).wrong).toEqual([`job 4 has no result of ${DATE}`]);
  const broken = file(B, 1, [fault(1, "noticed")], { leftOut: ["test/x.test.ts: y"] });
  expect(asked({}, four({ 3: [broken] })).wrong).toEqual(["test/x.test.ts: y fails without a fault, so it says nothing about one"]);
});
