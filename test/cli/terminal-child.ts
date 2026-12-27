// A program on a real terminal, for terminal.test.ts: it writes as an agent does and notes in a file how that went.
//   bun terminal-child.ts FILE stalled   its terminal is not read at first
//   bun terminal-child.ts FILE closing   it closes its terminal with status rows on the screen
import { appendFileSync, existsSync } from "node:fs";
import { Display } from "../../src/cli/display.ts";
import { open } from "../../src/cli/terminal.ts";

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
} else {
  try {
    new Display(t).status(["a row", "status"]);
    await t.close();
    t.write("after the end");
    note("quiet");
  } catch (e) { note("failed " + String(e)); }
}
process.exit(0);
