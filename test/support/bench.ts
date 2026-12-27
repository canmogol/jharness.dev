#!/usr/bin/env bun
// Engine timings for scripts/perf-bench.py (spec 158): test/support/bench.ts --bench N. Starts N + 1 engines one after another, each up to the answer of an
// empty block, the first of which finds nothing in memory yet; then runs a small block N + 1 times. Prints one JSON object with every time in milliseconds.
import { agentEngine } from "../../src/host/hostapi.ts";
import { parse } from "../../src/config/settings.ts";
import { EventBus, main } from "../../src/events/bus.ts";
import { file } from "./help.ts";
import { TEST_ENGINE } from "../agent/opened.ts";
import { Fixture } from "./fixture.ts";
import { join } from "node:path";

/** A file read through the api and a little JSON, as an agent's step does. */
const BLOCK = "const t = api.readFile('a.txt'); JSON.stringify({n: t.length, ok: t.startsWith('hello')})";
const refused = async (): Promise<string> => { throw new Error("no api"); };

export async function bench(n: number): Promise<{ bench: string; runs: number; createMs: number[]; runMs: number[] }> {
  if (!Number.isInteger(n) || n < 1) throw new RangeError("--bench needs at least 1 run, got " + n);
  const timed = async (body: () => Promise<unknown>): Promise<number> => { const from = performance.now(); await body();
    return Math.max(0.01, Math.round((performance.now() - from) * 100) / 100); };
  const profile = parse("{}", "bench").sandbox.main, createMs: number[] = [], runMs: number[] = [];
  for (let i = 0; i <= n; i++) {
    const e = agentEngine("main", profile, new EventBus("s-bench"), () => main(1), { ...TEST_ENGINE });
    createMs.push(await timed(async () => { const r = await e.run("1", refused); if (r.status !== "ok") throw new Error("an empty block failed: " + r.error);
      }));
    e.close();
  }
  const fx = await Fixture.create();
  file(join(fx.root, "a.txt"), "hello from the workspace\n");
  for (let i = 0; i <= n; i++) runMs.push(await timed(async () => { const r = await fx.run(BLOCK);
    if (!r.value?.includes('"ok":true')) throw new Error("the block failed: " + r.error); }));
  fx.close();
  return { bench: "isolates", runs: n, createMs, runMs };
}
if (import.meta.main) {
  const [flag, n] = process.argv.slice(2);
  if (flag !== "--bench") { console.error("usage: test/support/bench.ts --bench N"); process.exit(2); }
  console.log(JSON.stringify(await bench(Number(n))));
  process.exit(0);
}
