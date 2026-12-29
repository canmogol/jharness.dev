// The program's first lines. Inside the Linux sandbox it is the proxy's bridge (D-049), which runs with an environment of its own and needs nothing else of
// JHarness; as the guard it only waits (process/guard.ts); started as the microphone of its own dictation it only records; as the local reviewer's process
// it only runs that model (reviewer/serve.ts); everywhere else it first hides what it was started with from other processes (D-262), before anything can start
// one.
import { guardWith } from "../events/kin.ts";
import { hide, hideArguments } from "../config/processblock.ts";
import { FLAG, run as bridge } from "../process/bridge.ts";
import { comesBack } from "../events/jobcontrol.ts";
import { inFirstNamespace } from "../events/pidnamespace.ts";
import * as Guard from "../process/guard.ts";
import { FLAG as REVIEWER } from "../reviewer/mode.ts";
import { RECORD } from "./recorder.ts";

async function start(args: readonly string[]): Promise<void> {
  if (args[0] === FLAG) process.exit(await bridge(args.slice(1)));
  if (args[0] === Guard.FLAG) { await Guard.run(); process.exit(); }
  if (args[0] === RECORD) process.exit(await (await import("./recording.ts")).run());
  if (args[0] === REVIEWER) process.exit(await (await import("../reviewer/serve.ts")).run(args.slice(1)));
  try { hide(); }
  catch (e) {
    console.error("jharness: " + (e as Error).message);
    process.exit(1);
  }
  // Spec 247: in a container the builds of another JHarness may see command lines. Whether this one's will is known later; then it has to work, here it needn't.
  if (!inFirstNamespace()) try { hideArguments(); } catch { /* and then no build that shares /proc runs (childsandbox.ts) */ }
  // Ctrl-Z stops nothing where no shell could go on with it, also in a run with -p and at the questions before a session. The terminal sends it to the whole
  // group, where bubblewrap or a script that started JHarness stopped just now: they go on as well.
  if (!comesBack()) process.on("SIGTSTP", () => { process.kill(0, "SIGCONT"); });
  guardWith(Guard.guard);
  await (await import("./program.ts")).main(args);
}
// What fails in it is told there; nothing is left to await it.
void start(process.argv.slice(2));
