// A program on a real terminal, for terminal.test.ts: it writes as an agent does and notes in a file how that went.
//   bun terminal-child.ts FILE stalled   its terminal is not read at first
//   bun terminal-child.ts FILE closing   it closes its terminal with status rows on the screen
//   bun terminal-child.ts FILE stopping  it writes on while it stops, and a question opens then
//   bun terminal-child.ts FILE asking    it asks a question while it stops
import { appendFileSync, existsSync, writeSync } from "node:fs";
import { Display } from "../../src/cli/display.ts";
import { open } from "../../src/cli/terminal.ts";
import { Tui } from "../../src/cli/tui.ts";

const [, , file = "", how] = process.argv, note = (line: string): void => appendFileSync(file, line + "\n");
const t = await open();
note("terminal " + (t.dumb ? "dumb" : "live"));
if (how === "stalled") {
  // Until nobody reads the terminal any more.
  while (!existsSync(file + ".go")) await Bun.sleep(5);
  const start = performance.now(), fill = "x".repeat(1000);
  for (let i = 0; i < 2048; i++) { t.write(`line ${String(i).padStart(4, "0")} ${fill}\r\n`); if (i % 64 === 0) await Bun.sleep(1); }
  note("wrote " + Math.round(performance.now() - start));
  if (await t.flushed(30_000)) note("drained");
  await t.close();
} else if (how === "asking") {
  // In place of the stop, which nobody would end: it stands still in the same way, and the test sees that it does.
  process.kill = (_, signal) => {
    if (signal === "SIGTSTP") { writeSync(1, "<stopped>"); while (!existsSync(file + ".go")) Bun.sleepSync(5); }
    return true;
  };
  const { prompter } = new Tui(t, null), stopped = t.stop(), answer = prompter.read("Sure? ");
  await stopped;
  note("answer: " + await answer);
  await t.close();
} else if (how === "stopping") {
  // Nobody would continue it, so in place of the stop a mark goes to the terminal.
  process.kill = (_, signal) => { if (signal === "SIGTSTP") writeSync(1, "<stopped>"); return true; };
  let n = 0;
  const writes = setInterval(() => t.write(`tick ${n++};`), 1);
  await Bun.sleep(20);
  const stopped = t.stop();
  await Bun.sleep(5);
  const giveBack = t.raw();
  note("raw while it stops: " + process.stdin.isRaw);
  note("shown while it stops: " + await t.flushed(1));
  await stopped;
  note("raw afterwards: " + process.stdin.isRaw);
  giveBack();
  clearInterval(writes);
  note("wrote " + n);
  note("shown afterwards: " + await t.flushed(5000));
  void t.stop();
  await Bun.sleep(3);
  t.write("last words");
  await t.close();
} else {
  try {
    new Display(t).status(["a row", "status"]);
    await t.close();
    t.write("after the end");
    note("quiet");
  } catch (e) { note("failed " + String(e)); }
}
process.exit(0);
