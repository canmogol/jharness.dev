// Compares this port's terminal interface with the original's. compare/tui/run.sh starts it.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Gen } from "../../test/support/gen.ts";
import * as Editor from "./editor.ts";
import { planted } from "./plants.ts";
import * as Program from "./program.ts";

const [out = "", classes = "", seed = "1", size = "1", only = ""] = process.argv.slice(2);
const { load, plant, program } = await planted(out);

/** The original's side: a line of JSON for each question, and one for each answer. */
function original(main: string): { ask(q: unknown): Promise<unknown>; end(): void } {
  // The original takes the home from the system and not from $HOME: this side gets one of its own too, whatever it reads.
  const home = join(realpathSync(out), "home");
  mkdirSync(home, { recursive: true });
  const java = Bun.spawn(["java", "-Duser.home=" + home, "--enable-native-access=ALL-UNNAMED", "-Dpolyglot.engine.WarnInterpreterOnly=false", "-cp", classes,
    "dev.jharness.cli." + main],
    { stdin: "pipe", stdout: "pipe", stderr: Bun.file(join(out, main + ".err")), env: process.env as Record<string, string> });
  const lines = (async function* () {
    let kept: string[] = [];
    const d = new TextDecoder();
    for await (const c of java.stdout) {
      const all = d.decode(c, { stream: true }).split("\n");
      while (all.length > 1) { yield kept.join("") + all.shift()!; kept = []; }
      kept.push(all[0]!);
    }
  })();
  return {
    async ask(q) {
      java.stdin.write(JSON.stringify(q) + "\n");
      await java.stdin.flush();
      const { value, done } = await lines.next();
      if (done) throw new Error(`the original ended; see ${join(out, main + ".err")}`);
      return JSON.parse(value);
    },
    end: () => { java.stdin.end(); },
  };
}

let asked = 0, wrong = 0;
const report = (what: string, theirs: string, ours: string, of: unknown): void => {
  if (++wrong > Number(process.env["SHOW"] ?? 5)) return;
  writeFileSync(join(out, `failed-${wrong}.json`), JSON.stringify(of));
  console.log(`\n--- ${what} [failed-${wrong}.json]\noriginal:\n${theirs}\nhere:\n${ours}\ncase: ` +
    `${JSON.stringify(of).slice(0, Number(process.env["CUT"] ?? 900))}`);
};

if (only === "" || only === "editor") {
  const g = new Gen(Number(seed)), java = original("Editor"),
    port = { ...await load("linereader"), ...await load("history"), ...await load("keys") } as unknown as Editor.Port;
  let steps = 0, checked = 0, climbed = 0;
  const one = only === "editor" ? process.env["CASE"] : undefined;
  for (let i = 0; i < (one ? 1 : 400 * Number(size)); i++) {
    const c = one ? JSON.parse(readFileSync(one, "utf8")) as Editor.Case : Editor.made(g), theirs = await java.ask(c) as { steps: { text: string; cursor: number; bytes: string }[]; ends: string[]; history: string[] },
      ours = await Editor.port(c, port);
    asked++;
    const a = Editor.screens(c, theirs.steps.map(s => Buffer.from(s.bytes, "base64").toString())), b = Editor.screens(c, ours.bytes);
    // What a read that ran out of keys does last is the driver's.
    for (let n = 0; n <= c.steps.length; n++) {
      steps++;
      const t = theirs.steps[n], o = ours.steps[n], last = JSON.stringify(c.steps[n - 1] ?? "the start"),
        at = `case ${i}, after step ${n - 1} (${last}) of ${JSON.stringify(c.steps.slice(0, n))}`;
      if (Editor.shownAs(c, t) !== Editor.shownAs(c, o)) { report("text, " + at, `${JSON.stringify(t?.text)} at ${t?.cursor}`,
        `${JSON.stringify(o?.text)} at ${o?.cursor}`, c); break; }
      if (!c.odd && a[n] !== b[n] && Editor.climbs(c, n, a[n], b[n])) { climbed++; break; }
      if (!c.odd && a[n] !== b[n]) { report("screen, " + at, a[n] ?? "", b[n] ?? "", c); break; }
      checked++;
    }
    const lines = (d: { ends: string[]; history: string[] }): string => { const s = JSON.stringify([d.ends, d.history]);
      return c.odd ? s.replace(/\\u[ef][0-9a-f]{3}|[\ud800-\udfff?]/g, "") : s; };
    const end = lines(theirs), own = lines(ours);
    if (end !== own) report("lines", end, own, c);
  }
  java.end();
  console.log(`editor: ${steps} rests, ${checked} alike${climbed === 0 ? "" : `, ${climbed} but for status rows that came back`}`);
}
if (only === "" || only === "program") {
  // The original as its release was built (scripts/build-jharness.sh).
  const theirs = resolve(process.env["ORIGINAL"] ?? join(import.meta.dir, "../../tools/jharness/jharness")), ours = plant === "address" ? "" : await program(), one = process.env["CASE"],
    g = new Gen(Number(seed));
  const cases = one ? [JSON.parse(readFileSync(one, "utf8")) as Program.Case] : Array.from({ length: 30 * Number(size) }, () => Program.made(g)),
    id = `${process.pid.toString(36)}`;
  if (plant === "address") cases[Math.floor(cases.length / 2)] = Program.abroad(cases[0]!);
  for (const [i, c] of cases.entries()) {
    const no = Program.refusal(c);
    if (no !== null) { console.log(`case ${i} may not run: ${no}; nothing was started${plant === "" ? "" : ` (planted: ${plant})`}`); process.exit(1); }
  }
  const runs = new Program.Runs(`jhc-${id}`);
  let next = 0, rests = 0, alike = 0;
  // Cut off, it takes its windows and folders with it too.
  for (const s of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.once(s, () => { void runs.stop().finally(() => process.exit(130)); });
  await runs.start();
  try {
    await Promise.all(Array.from({ length: 3 }, async () => {
      for (let i = next++; i < cases.length; i = next++) {
        const c = cases[i]!, [a, b] = await Promise.all([runs.run(c, `${id}${i.toString(36).padStart(3, "0")}`, { name: "o", program: theirs }),
          runs.run(c, `${id}${i.toString(36).padStart(3, "0")}`, { name: "p", program: ours })]);
        asked++;
        for (let n = 0; n < Math.max(a.length, b.length); n++) {
          const x = a[n], y = b[n];
          rests++;
          if (Program.alike(c, n, x, y)) { alike++; continue; }
          const same = x?.plain === y?.plain;
          report(`case ${i}, rest ${n}${same ? x?.cursor === y?.cursor ? " (colors)" : ` (the cursor: ${x?.cursor} and ${y?.cursor})` : ""}`,
            (same ? x?.lines : x?.plain) ?? "", (same ? y?.lines : y?.plain) ?? "", c);
          break;
        }
      }
    }));
  } finally { await runs.stop(); }
  console.log(`program: ${rests} rests, ${alike} alike`);
}
console.log(`${asked} cases, ${wrong} differ${plant === "" ? "" : ` (planted: ${plant})`}`);
process.exit(wrong > 0 ? 1 : 0);
