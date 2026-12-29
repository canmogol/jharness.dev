// Spec 228 (D-262): on macOS the kernel gives any process of the same user the environment and arguments another was started
// with, and no Seatbelt rule stops a sandboxed child from asking. On Linux a child has its own process namespace and sees no
// process outside it, so nothing is done there. Until `hide` ran, first thing in main, another process can still read them.
// Spec 247: in a container where children share its /proc, `hideArguments` does the same for the arguments. The environment needs nothing there: the kernel
// gives it to nobody in another user namespace.
import * as Environment from "../events/environment.ts";
import { clearArguments, clearStartBlock } from "../events/libc.ts";

let hidden = false;
/**
 * Clears what this process was started with from where other processes can read it; `process.env` and `process.argv` work as
 * before. Throws when it can't be done; JHarness then doesn't start, as a build could read its keys.
 */
export function hide(): void {
  if (hidden || process.platform !== "darwin") return;
  // Bun makes both from the memory that is about to be cleared, each value when it is first asked for.
  const env = Environment.all(), before = Object.entries(env), args = [...process.argv];
  try { clearStartBlock(); }
  catch (e) { throw new Error("can't hide the environment from other processes: " + (e as Error).message, { cause: e }); }
  if (before.some(([k, v]) => env[k] !== v) || args.some((a, i) => process.argv[i] !== a))
    throw new Error("can't hide the environment from other processes: it was lost");
  hidden = true;
}

let emptied = false;
/** Linux: leaves only the program's name of what others can read of this process's arguments, by its number and by that of each of its threads. Throws as `hide` does. */
export function hideArguments(): void {
  if (emptied || process.platform !== "linux") return;
  const args = [...process.argv];
  try { clearArguments(); }
  catch (e) { throw new Error("can't hide the arguments from other processes: " + (e as Error).message, { cause: e }); }
  if (args.some((a, i) => process.argv[i] !== a)) throw new Error("can't hide the arguments from other processes: they were lost");
  emptied = true;
}
