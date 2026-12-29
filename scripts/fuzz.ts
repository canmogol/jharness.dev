#!/usr/bin/env bun
// Looks for input that breaks a parser, led by what the input reaches (docs/testing/property-fuzz-mutation.md): one that comes by a new line of the parser is
// kept, and changed further. The parsers and their rules are test/support/parsers.ts, which the `*FuzzTest`s ask too.
//
//   bun scripts/fuzz.ts [--seconds N] [--tries N] [--seed N] [--unguided] [--from FILE] [PARSER...]
//
// Bun counts lines only in `bun test --coverage`, so each parser runs in one of its own, side by side, and this file is the test there.
import * as jsc from "bun:jsc";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Gen } from "../test/support/gen.ts";
import { READ, type Parser } from "../test/support/parsers.ts";

/** What a run with --coverage says of a loaded file so far, as a line of its table. Bun's types don't have it. */
const linesOf = (file: string): string =>
  (jsc as unknown as { codeCoverageForFile(file: string, ignoreSourceMap: boolean): string }).codeCoverageForFile(file, true);
const ROOT = join(import.meta.dir, ".."), PARSERS = join(ROOT, "test/support/parsers.ts");
/** How many inputs go by for each file before it is asked what they reached. An answer takes 0.2 ms, as long as some inputs do. */
const EVERY = 16;
/** An input that a parser takes so long for is as bad as one that breaks it. */
const SLOW_MS = 2000;

interface Asked {
  readonly seed: number;
  readonly seconds: number;
  readonly tries: number;
  readonly guided: boolean;
  /** Where the inputs under way are written, for when one never ends. */
  readonly underWay: string;
}
interface Outcome {
  readonly tries: number;
  readonly kept: number;
  /** Lines never reached. */
  readonly lines: number;
  readonly askedMs: number;
  readonly ms: number;
  readonly broke: { readonly input: string; readonly error: string } | null;
}

/** The input with some changes: words put in, pieces taken out, said twice or taken from another input. */
function changed(g: Gen, seeds: readonly string[], kept: readonly string[], words: readonly string[]): string {
  // A seed, as it is whole; one of the last kept, as what they reached is new; or any that was kept.
  let s = kept.length === 0 || g.below(3) === 0 ? g.of(seeds) : g.below(2) === 0 ? kept[kept.length - 1 - g.below(Math.min(kept.length, 16))]! : g.of(kept);
  for (let n = g.below(2) === 0 ? 0 : g.below(4); n >= 0; n--) {
    const at = g.below(s.length + 1), to = Math.min(s.length, at + g.below(g.below(4) === 0 ? 40 : 6));
    switch (g.below(6)) {
      case 0: s = s.slice(0, at) + s.slice(to); break;
      case 1: s = s.slice(0, to) + s.slice(at); break;
      case 2: {
        const other = g.of(kept.length > 0 && g.below(2) === 0 ? kept : seeds), from = g.below(other.length + 1);
        s = s.slice(0, at) + other.slice(from, from + g.below(60)) + s.slice(to);
        break;
      }
      case 3: s = s.slice(0, at) + String.fromCharCode(g.below(4) === 0 ? g.below(65_536) : 32 + g.below(95)) + s.slice(at + 1); break;
      default: s = s.slice(0, at) + g.of(words) + s.slice(g.below(2) === 0 ? at : to);
    }
  }
  return s.length > 20_000 ? s.slice(0, 20_000) : s;
}
/** What is wrong with the parser on this input, or null; `made` takes what became of the input. */
async function broken(p: Parser, input: string, made?: (as: string) => void): Promise<string | null> {
  const t0 = performance.now();
  try { const as = await p.holds(input); made?.(as); } catch (e) { return e instanceof Error ? `${e.name}: ${e.message}` : String(e); }
  const ms = performance.now() - t0;
  return ms > SLOW_MS ? `it took ${Math.round(ms)} ms` : null;
}
/** A refusal without what it says of this one input. */
const kind = (refusal: string): string => refusal.slice(0, 300).replace(/"[^"]*"|'[^']*'|\d+/g, "_");
/** The input without what the failure doesn't need, as far as leaving out one piece after the other gets. */
async function shortened(p: Parser, input: string): Promise<string> {
  const until = performance.now() + 20_000;
  let s = input;
  for (let size = s.length >> 1; size > 0; size >>= 1) for (let at = 0; at < s.length && performance.now() < until;) {
    const less = s.slice(0, at) + s.slice(at + size);
    if (await broken(p, less) !== null) s = less; else at += size;
  }
  return s;
}
async function search(p: Parser, o: Asked): Promise<Outcome> {
  const g = new Gen(o.seed), kept: string[] = [], files = p.files.map(f => resolve(ROOT, f)), t0 = performance.now(), until = t0 + o.seconds * 1000;
  const kinds = new Set<string>();
  let askedMs = 0, tries = 0;
  /** The lines that no input came by, as Bun prints them. They only get fewer. */
  const reached = (): string => { const t = performance.now(), says = files.map(linesOf).join(""); askedMs += performance.now() - t; return says; };
  const out = (broke: Outcome["broke"]): Outcome =>
    ({ tries, kept: kept.length, lines: files.reduce((a, f) => a + left(linesOf(f)), 0), askedMs, ms: performance.now() - t0, broke });
  for (const s of p.seeds) { const error = await broken(p, s); if (error !== null) return out({ input: s, error }); }
  let before = reached();
  while (tries < o.tries && performance.now() < until) {
    const batch = Array.from({ length: EVERY * files.length }, () => changed(g, p.seeds, kept, p.words));
    writeFileSync(o.underWay, JSON.stringify(batch));
    const telling: string[] = [];
    for (const input of batch) {
      tries++;
      const error = await broken(p, input, as => { const k = kind(as); if (as === READ || !kinds.has(k)) telling.push(input); kinds.add(k); });
      if (error !== null) return out({ input: await shortened(p, input), error });
    }
    if (!o.guided) continue;
    const now = reached();
    // Which of them came by the new line isn't known. Most likely one that was read, or refused as none before; when there is none, all are kept.
    if (now !== before) { before = now; kept.push(...telling.length > 0 ? telling : batch); }
  }
  return out(null);
}
/** How many lines a text of Bun's names as not reached: "3,5-9". */
const left = (says: string): number => says.slice(says.lastIndexOf("|") + 1).split(",").reduce((a, r) => {
  const [from, to] = r.trim().split("-").map(Number);
  return a + (from ? (to ?? from) - from + 1 : 0);
}, 0);

const INSIDE = process.env["JHARNESS_FUZZ"];
if (INSIDE !== undefined) {
  const { parser, from, out, ...o } = JSON.parse(INSIDE) as Asked & { parser: string; from: string; out: string }, { test } = await import("bun:test");
  const { PARSERS: all } = await import(from) as { PARSERS: Record<string, Parser> };
  test(parser, async () => { writeFileSync(out, JSON.stringify(await search(all[parser]!, o))); }, 2 ** 31 - 1);
} else if (import.meta.main) {
  const args = process.argv.slice(2);
  const value = (name: string): string | undefined => { const i = args.indexOf(name); return i < 0 ? undefined : args.splice(i, 2)[1]; };
  const seconds = Number(value("--seconds") ?? 60), tries = Number(value("--tries") ?? Number.MAX_SAFE_INTEGER);
  const seed = Number(value("--seed") ?? Math.floor(Date.now() / 86_400_000)), from = resolve(value("--from") ?? PARSERS);
  const guided = !args.includes("--unguided"), chosen = args.filter(a => a !== "--unguided");
  const { PARSERS: all } = await import(from) as { PARSERS: Record<string, Parser> };
  if (![seconds, tries, seed].every(n => n >= 0) || chosen.some(c => !Object.hasOwn(all, c))) {
    console.error(`usage: bun scripts/fuzz.ts [--seconds N] [--tries N] [--seed N] [--unguided] [--from FILE] [${Object.keys(all).join("] [")}]`);
    process.exit(2);
  }
  mkdirSync(join(ROOT, "work"), { recursive: true });
  const own = mkdtempSync(join(ROOT, "work/fuzz-"));
  let bad = false;
  try {
    await Promise.all((chosen.length > 0 ? chosen : Object.keys(all)).map(async parser => {
      const out = join(own, parser + ".json"), underWay = join(own, parser + "-under-way.json");
      const o = { parser, from, out, underWay, seed, seconds, tries, guided } satisfies Asked & { parser: string; from: string; out: string };
      // A parser that never comes back can only be ended from here.
      const p = Bun.spawn([process.execPath, "test", "--coverage", "--coverage-reporter=lcov", "--coverage-dir=" + join(own, parser), import.meta.path], {
        cwd: ROOT, env: { PATH: process.env["PATH"], JHARNESS_FUZZ: JSON.stringify(o) }, stdout: "pipe", stderr: "pipe",
        timeout: (seconds + 40) * 1000, killSignal: "SIGKILL",
      });
      const [said] = await Promise.all([new Response(p.stderr).text(), new Response(p.stdout).text(), p.exited]);
      if (!existsSync(out)) {
        bad = true;
        const inputs = existsSync(underWay) ? readFileSync(underWay, "utf8") : null;
        const what = `ended without an answer (seed ${seed}).${inputs === null ? "" : " One of these inputs did that:"}`;
        console.log(`- **${parser}** ${what}\n\n\`\`\`js\n${inputs ?? said.trim()}\n\`\`\``);
        return;
      }
      const r = JSON.parse(readFileSync(out, "utf8")) as Outcome;
      const led = guided ? `${r.kept} inputs kept, ${Math.round(r.askedMs / r.ms * 100)} % of the time spent asking` : "unguided";
      console.log(`- ${parser}: ${r.tries} inputs in ${Math.round(r.ms / 1000)} s (seed ${seed}); ${r.lines} lines never reached, ${led}`);
      if (r.broke === null) return;
      bad = true;
      console.log(`- **${parser} broke**: ${r.broke.error}. The input, as text for a test:\n\n\`\`\`js\n${JSON.stringify(r.broke.input)}\n\`\`\``);
    }));
  } finally { rmSync(own, { recursive: true, force: true }); }
  process.exitCode = bad ? 1 : 0;
}
