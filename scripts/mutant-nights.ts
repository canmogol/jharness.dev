#!/usr/bin/env bun
// Faults planted at night (docs/testing/property-fuzz-mutation.md): which files have their turn, and whether the tests notice as many as before. The planting
// itself is scripts/mutants.ts. Four jobs share a night, and a fifth adds up what they found:
//
//   bun scripts/mutant-nights.ts plan                     each night's files, with what they are expected to take
//   bun scripts/mutant-nights.ts run DATE JOB OUT.json    plants what is JOB's (1 to 4) of that date's faults; on CI, as root
//   bun scripts/mutant-nights.ts result DATE FOLDER       the four results against scripts/mutant-shares.json, as Markdown. It fails when a share fell
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, normalize } from "node:path";
import { chosen, listed, mutants, oneLine, second, testsOf, timesOf, UNKNOWN_MS, WITHIN_MS } from "./mutants.ts";
import type { Counted, Fault, FileResult, Piece } from "./mutants.ts";
import { modules } from "./modules.ts";

/** Each file of these folders has its turn once in a round of so many nights. */
export const FOLDERS = ["src/security/", "src/engine/", "src/net/", "src/process/"], NIGHTS = 14, JOBS = 4;
/** How many faults a job tries side by side: GitHub's machines have four processors. */
export const WORKERS = 4;
const ROOT = join(import.meta.dir, "..");
/** What a job may plant in. What it sets up before, and the run under way at the end, have the rest of its hour. */
export const PLANTING_MS = 45 * 60_000;
/** What has begun by then may go on for so long, which leaves the rest of the job's hour to set up and to keep the results. */
const LAST_RUNS_MS = 8 * 60_000;

// ---- What is stored of each file

/**
 * The share of a file's faults that the tests noticed, without those that change nothing, the seconds that all runs took together, and which tests were tried,
 * as a sum over their names: new times or a new test change the choice, and a share says something of its own choice only. Of a file that no night finished,
 * only the seconds that it would have taken are known.
 */
export interface Stored { readonly share?: number; readonly seconds: number; readonly tests?: string }
export const sumOf = (tests: readonly string[]): string => new Bun.CryptoHasher("sha256").update(tests.join("\n")).digest("hex").slice(0, 8);
export type Shares = Readonly<Record<string, Stored>>;
export function sharesOf(root: string): Shares {
  const f = join(root, "scripts/mutant-shares.json");
  return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) as Shares : {};
}

// ---- Whose turn it is

/** What it took more than the sum below. Half more, as four run at once behind the wall here; and on GitHub's machines half more again, in the first night. */
const MORE = 1.5 * 1.5;
/** The seconds that each file's faults take: as measured, else worked out from their number and the times of the tests. Those that no test loads are apart. */
export function costs(root: string, stored: Shares): { readonly costs: Map<string, number>; readonly untested: string[] } {
  const files = FOLDERS.flatMap(d => [...new Bun.Glob(d + "**/*.{ts,js}").scanSync(root)].map(f => normalize(f))).sort();
  const places = listed(root, files), tests = testsOf(modules(root, ["src", "test"])), known = timesOf(root), out = new Map<string, number>();
  for (const f of files) {
    const n = places.get(f)!.places.length, far = tests.get(f);
    if (n === 0 || far === undefined) continue;
    const near = chosen(far, known, WITHIN_MS), own = second(f, far, near);
    const seconds = (names: readonly string[]): number[] => names.map(t => (known.get(t) ?? UNKNOWN_MS) / 1000);
    const s = seconds(near), sum = (a: number, b: number): number => a + b, all = s.reduce(sum, 0), later = seconds(own).reduce(sum, 0);
    // Each test once without a fault; then for each fault half of a near test, and for one in ten, which survives, those that come by.
    // The second round is for one in ten too, or for half of them when it has all of the file's own tests.
    const survive = near.some(t => far.get(t) === 1) ? 0.04 : 0.35;
    out.set(f, stored[f]?.seconds ?? Math.round(MORE * (all + n * (0.3 + 0.5 * Math.max(0, ...s.slice(0, 2)) + 0.04 * all + survive * later) + later)));
  }
  return { costs: out, untested: files.filter(f => !tests.has(f) && places.get(f)!.places.length > 0) };
}
/**
 * The files of each of `n` nights, in the order of their names and as even as that allows: a large file has a night of its own, or nearly so, and small ones
 * share one. A change of the code moves the borders a little, so a file may wait for two rounds now and then, and not for ever.
 */
export function nights(cost: ReadonlyMap<string, number>, n = NIGHTS): string[][] {
  const files = [...cost.keys()].sort();
  const filled = (room: number): string[][] => {
    const out: string[][] = [[]];
    let left = room;
    for (const f of files) {
      if (cost.get(f)! > left && out.at(-1)!.length > 0) { out.push([]); left = room; }
      out.at(-1)!.push(f);
      left -= cost.get(f)!;
    }
    return out;
  };
  let [low, high] = [0, [...cost.values()].reduce((a, b) => a + b, 1)];
  while (high - low > 1) { const room = (low + high) / 2; if (filled(room).length > n) low = room; else high = room; }
  const out = filled(high);
  return Array.from({ length: n }, (_, i) => out[i] ?? []);
}
/** The night of a date, counted from 1. */
export const nightOf = (date: string): number => {
  const day = Date.parse(date.slice(0, 10)) / 86_400_000;
  if (!Number.isInteger(day)) throw new Error(`${date} is no date`);
  return day % NIGHTS + 1;
};
/** From so many seconds on a file is cut. Below that its tests, which each job runs once without a fault, would take more than the cut saves. */
export const CUT = 1200;
/**
 * What each job plants of a night. A large file is cut into a piece for each job, and its faults go round: so its share is known when the night is over, and
 * all jobs have the same to do, also where what it was expected to take is far from the truth. Small ones go where the least is.
 */
export function jobs(files: readonly string[], cost: ReadonlyMap<string, number>, n = JOBS): Map<string, Piece>[] {
  const out = Array.from({ length: n }, () => ({ load: 0, pieces: new Map<string, { of: number; mine: number[] }>() }));
  const cut = files.flatMap(file => {
    const c = cost.get(file)!, of = c < CUT ? 1 : n;
    return Array.from({ length: of }, (_, i) => ({ file, of, i, cost: c / of }));
  });
  for (const { file, of, i, cost: c } of cut.sort((a, b) => b.of - a.of || b.cost - a.cost)) {
    const to = of > 1 ? out[i]! : out.reduce((a, b) => b.load < a.load ? b : a), piece = to.pieces.get(file) ?? { of, mine: [] };
    to.load += c;
    to.pieces.set(file, { of, mine: [...piece.mine, i] });
  }
  // What is soon done comes first: if the time doesn't last, it is a large file that waits, and what it has shown to need is stored for the next round.
  return out.map(j => new Map([...j.pieces].sort(([a], [b]) => cost.get(a)! - cost.get(b)!)));
}

// ---- What a night found

/** `error` says why a job stopped; its files are those that were done before. */
export interface Part { readonly date: string; readonly job: number; readonly files: readonly FileResult[]; readonly error?: string }
const open = (f: Fault): boolean => f.result === "survived" && f.reason === null;
function summed(all: readonly Readonly<Record<string, Counted>>[]): Record<string, Counted> {
  const out: Record<string, Counted> = {};
  for (const c of all) for (const [t, { failed, of }] of Object.entries(c)) out[t] = { failed: (out[t]?.failed ?? 0) + failed, of: (out[t]?.of ?? 0) + of };
  return out;
}
/** One file's result out of those that each job has of it. */
function whole(parts: readonly FileResult[]): FileResult {
  const all = <T>(of: (r: FileResult) => readonly T[]): T[] => parts.flatMap(of), first = parts[0]!;
  return { ...first, faults: all(r => r.faults).sort((a, b) => a.start - b.start || a.end - b.end), leftOut: [...new Set(all(r => r.leftOut))].sort(),
    alone: Object.fromEntries([...new Set(all(r => Object.keys(r.alone)))].sort().map(t => [t, parts.reduce((a, r) => a + (r.alone[t] ?? 0), 0)])),
    controls: summed(parts.map(r => r.controls)), without: [...new Set(all(r => r.without))].sort(), notRun: [...new Set(all(r => r.notRun))].sort(),
    seconds: parts.reduce((a, r) => a + r.seconds, 0) };
}
/** Three places, rounded down: a share is held against what is written here. Faults that weren't tried count as noticed: it can't get better than that. */
function shareOf(r: FileResult): number {
  const n = r.places - r.faults.filter(f => f.reason !== null).length;
  return n === 0 ? 1 : Math.floor((n - r.faults.filter(open).length) / n * 1000) / 1000;
}
const code = (s: string): string => { const one = oneLine(s), cut = one.length > 100 ? one.slice(0, 98) + "…" : one; return "`` " + cut + " ``"; };

/** The night as Markdown, and what is wrong: a share that fell, a job without a result, a test that fails without a fault. */
export function result(date: string, parts: readonly Part[], stored: Shares, untested: readonly string[] = []): { text: string; wrong: string[] } {
  const wrong: string[] = [], late: string[] = [], rows: string[] = [], survivors: string[] = [], paste: string[] = [];
  const changed: string[] = [], alone: string[] = [], untried: string[] = [], broken = new Set<string>(), by = new Map<string, FileResult[]>();
  for (let job = 1; job <= JOBS; job++) {
    const mine = parts.filter(p => p.job === job);
    if (mine.length !== 1 || mine[0]!.date !== date) wrong.push(`job ${job} has no result of ${date}`);
    else {
      for (const r of mine[0]!.files) by.set(r.file, [...by.get(r.file) ?? [], r]);
      if (mine[0]!.error !== undefined) wrong.push(`job ${job} stopped: ${mine[0]!.error}`);
    }
  }
  // Over the whole night: a test that one job found to fail by chance does so in the others too.
  const controls = Object.entries(summed([...by.values()].flat().map(r => r.controls))).sort(([a], [b]) => a < b ? -1 : 1);
  const unsteady = new Set(controls.filter(([, c]) => c.failed > 0).map(([t]) => t)), noticed = new Map<string, number>(), unsure: string[] = [];
  for (const [t, c] of controls) if (c.failed > 0)
    wrong.push(`${t} fails by chance: in ${c.failed} of ${c.of} runs where nothing was changed. What it alone noticed doesn't count`);
  for (const [file, of] of [...by].sort(([a], [b]) => a < b ? -1 : 1)) {
    const all = whole(of);
    for (const { by: t } of all.faults) if (t !== null) noticed.set(t, (noticed.get(t) ?? 0) + 1);
    const r = { ...all, faults: all.faults.filter(f => f.by === null || !unsteady.has(f.by)) }, doubtful = all.faults.length - r.faults.length;
    // Such a test may be missing where it would have noticed something, so neither a good share nor a bad one says anything.
    const sure = doubtful === 0 && r.without.length === 0, n = (which: (f: Fault) => boolean): number => r.faults.filter(which).length;
    const before = stored[file], share = before?.share, tried = r.faults.length, done = tried === r.places, is = shareOf(r);
    const tests = sumOf(r.tests), others = share !== undefined && before?.tests !== tests;
    for (const t of r.leftOut) broken.add(t);
    for (const f of r.faults.filter(open))
      survivors.push(`- \`${file}:${f.line}:${f.column}\` ${code(f.code)} → ${code(f.fault)}${f.tried === 0 ? " (no test comes by)" : ""}`);
    const counts = [r.places, tried, doubtful, r.tests.length, r.notRun.length,
      n(f => f.result === "noticed"), n(f => f.result === "timed out"), n(f => f.reason !== null), n(open)];
    rows.push(`| \`${file}\` | ${counts.join(" | ")} | ${done && sure ? is : "—"} | ${share ?? "—"} | ${Math.round(r.seconds)} |`);
    if (r.notRun.length > 0) untried.push(`- \`${file}\`: ${r.notRun.map(t => t.replace(/^test\/|\.test\.ts$/g, "")).join(", ")}`);
    if (Object.keys(r.alone).length > 0) alone.push(`- \`${file}\`: ${Object.entries(r.alone).map(([t, k]) => `${k} by ${t}`).join(", ")}`);
    if (others) changed.push(`- \`${file}\`: ${r.tests.length} tests now`);
    if (!sure) unsure.push(file); else if (!done) late.push(file);
    if (sure && share !== undefined && is < share) {
      const how = done ? `the tests notice ${is} of its faults` : `with ${tried} of ${r.places} faults tried, the tests notice ${is} at most`;
      wrong.push(`${file}: ${how}, and ${share} before${others ? ", when other tests were tried" : ""}`);
    }
    // Of a file that isn't finished, what all of its faults would have taken.
    const asked = all.faults.length, seconds = Math.round(r.seconds * r.places / Math.max(1, asked));
    const news = done && sure ? share === undefined || is > share || others && is === share : asked > 0 && (before === undefined || asked < r.places);
    if (news) paste.push(`  ${JSON.stringify(file)}: ${JSON.stringify(done && sure ? { share: is, seconds, tests } : { ...before, seconds })}`);
  }
  wrong.push(...[...broken].sort().map(t => `${t} fails without a fault, so it says nothing about one`));
  const rank = [...noticed].filter(([, k]) => k >= 10).sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1)).map(([t, k]) => {
    const c = controls.find(([name]) => name === t)?.[1] ?? { failed: 0, of: 0 };
    return `| ${t} | ${k} | ${c.of} | ${c.failed} | ${Math.floor(100 * (1 - 0.9 ** c.of))} % |`;
  });
  const part = (title: string, before: string, lines: readonly string[]): string[] =>
    lines.length === 0 ? [] : [`### ${title}`, "", ...before === "" ? [] : [before, ""], ...lines, ""];
  return { wrong, text: [`## Planted faults, night ${nightOf(date)} of ${NIGHTS} (${date})`, "",
    ...part("Wrong", "", wrong.map(w => "- " + w)),
    "| File | Places | Tried | Doubtful | Tests | Never tried | Noticed | Timed out | Change nothing | Survived | Share | Stored | Seconds |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |", ...rows, "",
    ...part(`Survivors: ${survivors.length}`, "", survivors),
    ...part("Not sure", "A test fails by chance that noticed faults here, or would have had its turn. So the share isn't known.",
      unsure.map(f => `- \`${f}\``)),
    ...part("Not finished", "The time was over, so their share isn't known. Store their seconds, and the next round gives them more room.",
      late.map(f => `- \`${f}\``)),
    ...part("Other tests than when the share was stored",
      "A new test, or new times in `scripts/test-times-Linux.json`, change the choice. A share may differ for that alone.", changed),
    ...part("Noticed only by a test of the second round", "A long one that fails by chance would make a share look better than it is.", alone),
    ...part("Tests that noticed the most", "The last column says how likely one that fails in one of ten runs would have failed a control.",
      rank.length === 0 ? [] : ["| Test | Noticed | Controls | Failed | Found out |", "| --- | --- | --- | --- | --- |", ...rank]),
    ...part("To store", "New, better than before, or with more room. Into `scripts/mutant-shares.json`:",
      paste.length === 0 ? [] : ["```json", paste.join(",\n"), "```"]),
    ...part("Tests that load a file and were never tried",
      `Those that don't fit into ${WITHIN_MS / 1000} seconds with the nearer ones and aren't the file's own, and those that can't run beside themselves.`,
      untried.length === 0 ? [] : ["<details><summary>By file</summary>", "", ...untried, "", "</details>"]),
    ...part("No test loads these", "They run in a program of their own, where nothing can be planted this way.", untested.map(f => `- \`${f}\``))].join("\n") };
}

if (import.meta.main) {
  const [what, date = "", ...more] = process.argv.slice(2), day = date.slice(0, 10);
  const { costs: cost, untested } = costs(ROOT, sharesOf(ROOT)), round = nights(cost);
  if (what === "plan") {
    const sum = (files: readonly string[]): number => Math.round(files.reduce((a, f) => a + cost.get(f)!, 0) / 60 / JOBS / WORKERS);
    for (const [i, files] of round.entries()) console.log(`night ${i + 1}: ${sum(files)} minutes a job: ${files.join(" ")}`);
    console.log(`no test loads: ${untested.join(" ")}`);
  } else if (what === "run" && more.length === 2) {
    const files = round[nightOf(day) - 1]!, mine = jobs(files, cost)[Number(more[0]) - 1]!;
    const until = Date.now() + PLANTING_MS;
    const done: FileResult[] = [];
    let error: string | undefined;
    // After each file, so that a job that GitHub stops leaves what it has.
    const save = (): void => { writeFileSync(more[1]!, JSON.stringify({ date: day, job: Number(more[0]), files: done, error } satisfies Part, null, 1) + "\n"); };
    try { await mutants(ROOT, [...mine.keys()], { jobs: WORKERS, until, end: until + LAST_RUNS_MS, pieces: mine, trusting: true, say: l => console.log(l), done: r => { done.push(r); save(); } }); }
    catch (e) {
      error = (e as Error).message;
      console.error("::error::" + error);
      process.exitCode = 1;
    }
    save();
  } else if (what === "result" && more.length === 1) {
    const folder = more[0]!, parts = [...new Bun.Glob("**/*.json").scanSync(folder)].map(f => JSON.parse(readFileSync(join(folder, f), "utf8")) as Part);
    const { text, wrong } = result(day, parts, sharesOf(ROOT), untested);
    console.log(text);
    for (const w of wrong) console.error("::error::" + w);
    process.exitCode = wrong.length > 0 ? 1 : 0;
  } else {
    console.error("usage: bun scripts/mutant-nights.ts plan | run DATE JOB OUT.json | result DATE FOLDER");
    process.exitCode = 2;
  }
}
