#!/usr/bin/env bun
// How many lines of four folders the tests come by (docs/testing/property-fuzz-mutation.md): bun scripts/coverage.ts FOLDER PARTS
//
// It adds up the lcov.info files under FOLDER, one of each part of the tests (`bun test --coverage --coverage-reporter=lcov`), says it as Markdown, and fails
// when a folder is below its floor, a part is missing, or a file is in no report. Bun counts lines and no branches, and ours are long: a line counts when any
// of it ran. So a floor says only that no code is left out altogether. Whether a test would notice a fault is what scripts/mutants.ts asks.
import { readFileSync } from "node:fs";
import { join, normalize, relative } from "node:path";

/** In percent, about a point below what was measured on 2026-12-29: security 98.8, net 93.3, process 97.2, engine 94.2. */
const FLOORS: Readonly<Record<string, number>> = { security: 98, net: 92, process: 96, engine: 93 };
/** They run in a built program, where Bun counts nothing: the engine's own, and the guard's. */
const UNCOUNTED = [
  "src/engine/jsbox.ts", "src/engine/worker/lock.ts", "src/engine/worker/main.ts", "src/engine/worker/realm.js", "src/engine/worker/worker.ts",
  "src/process/guard.ts",
];

/** How often each line of each file ran, by path from `root`, in all reports together. */
export function added(root: string, reports: readonly string[]): Map<string, Map<number, number>> {
  const out = new Map<string, Map<number, number>>();
  for (const r of reports) for (const one of r.split("end_of_record")) {
    const path = /^SF:(.*)$/m.exec(one)?.[1];
    if (path === undefined) continue;
    const file = path.startsWith("/") ? relative(root, path) : normalize(path), lines = out.get(file) ?? new Map<number, number>();
    for (const [, line, times] of one.matchAll(/^DA:(\d+),(\d+)/gm)) lines.set(Number(line), (lines.get(Number(line)) ?? 0) + Number(times));
    out.set(file, lines);
  }
  return out;
}

/** The folders with their floors as Markdown, and what is wrong. `files` are those of src. */
export function held(counted: ReadonlyMap<string, ReadonlyMap<number, number>>, files: readonly string[], floors = FLOORS,
  uncounted: readonly string[] = UNCOUNTED): { readonly text: string; readonly wrong: string[] } {
  const wrong: string[] = [], rows: string[] = [], low: { file: string; share: number; open: string }[] = [];
  for (const [folder, floor] of Object.entries(floors)) {
    let ran = 0, all = 0;
    for (const f of files.filter(x => x.startsWith(`src/${folder}/`))) {
      const lines = counted.get(f);
      if (lines === undefined) {
        if (!uncounted.includes(f)) wrong.push(`${f} is in no report: no test loads it`);
        continue;
      }
      const open = [...lines].filter(([, n]) => n === 0).map(([l]) => l);
      ran += lines.size - open.length;
      all += lines.size;
      low.push({ file: f, share: lines.size === 0 ? 100 : (lines.size - open.length) / lines.size * 100, open: ranges(open) });
    }
    const share = all === 0 ? 0 : ran / all * 100;
    if (share < floor) wrong.push(`src/${folder}: the tests come by ${share.toFixed(1)} % of its lines, and the floor is ${floor} %`);
    rows.push(`| \`src/${folder}\` | ${all} | ${share.toFixed(1)} % | ${floor} % |`);
  }
  wrong.push(...uncounted.filter(f => counted.has(f) || !files.includes(f)).map(f => `${f} needs no place on the list of files that aren't counted any more`));
  const lowest = low.filter(l => l.share < 90).sort((a, b) => a.share - b.share).map(l => `- \`${l.file}\` ${l.share.toFixed(1)} %, not reached: ${l.open}`);
  const text = ["## Lines that the tests come by", "", ...wrong.map(w => `- **${w}**`), ...wrong.length > 0 ? [""] : [],
    "| Folder | Lines | Reached | Floor |", "| --- | --- | --- | --- |", ...rows, "",
    ...lowest.length === 0 ? [] : ["### Files below 90 %", "", ...lowest, ""]];
  return { wrong, text: text.join("\n") };
}
/** Line numbers as "3, 5-9". */
function ranges(lines: readonly number[]): string {
  const out: [number, number][] = [];
  for (const l of [...lines].sort((a, b) => a - b)) if (out.at(-1)?.[1] === l - 1) out.at(-1)![1] = l; else out.push([l, l]);
  return out.map(([a, b]) => a === b ? String(a) : `${a}-${b}`).join(", ");
}

if (import.meta.main) {
  const [folder, parts] = process.argv.slice(2), root = join(import.meta.dir, "..");
  if (folder === undefined || !(Number(parts) > 0)) {
    console.error("usage: bun scripts/coverage.ts FOLDER PARTS");
    process.exit(2);
  }
  const reports = [...new Bun.Glob("**/lcov.info").scanSync(folder)].map(f => readFileSync(join(folder, f), "utf8"));
  const { text, wrong } = held(added(root, reports), [...new Bun.Glob("src/**/*.{ts,js}").scanSync(root)].sort());
  if (reports.length !== Number(parts)) wrong.push(`${reports.length} reports are there, of ${parts} parts`);
  console.log(text);
  for (const w of wrong) console.error("::error::" + w);
  process.exitCode = wrong.length > 0 ? 1 : 0;
}
