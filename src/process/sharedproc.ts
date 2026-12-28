// Spec 247: the container's own /proc in a child, where the system refuses a new one, as it does in a pod. The child is in namespaces of its own, so the
// kernel keeps the environment, memory and open files of all others from it, but not their command lines. The one with the prompt must not be there to read:
//   1. JHarness empties its own arguments (config/processblock.ts). A cover on its entry isn't enough: /proc/NUMBER is there for each thread too, also
//      for one that starts later, though no listing names it.
//   2. An empty folder covers its entry and those of every process above it, which may have been given the prompt, with the threads those have now.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { OperationException } from "./operationexception.ts";

/** Which /proc a child gets: a new one, none (only to find out what is refused), or the container's, with empty folders over these entries. */
export type Proc = "new" | "none" | { readonly covers: readonly string[] };

const parent = (pid: number): number => {
  const s = readFileSync(`/proc/${pid}/stat`, "latin1");
  return Number(s.slice(s.lastIndexOf(")") + 2).split(" ")[1]);
};
/** How often it looks again when a process ended under its eyes. */
const TRIES = 20;

/**
 * The entries of /proc that a child must not see: JHarness's, those of the processes above it with their threads, and process 1's, which isn't above it when
 * something was started in a running container. Read for each run, as one above may have ended. No list, no run.
 */
export function above(): string[] {
  let why: unknown;
  for (let i = 0; i < TRIES; i++) {
    try {
      const pids = new Set<number>();
      // 0 is a parent outside the container.
      for (let p = parent(process.pid); p > 0 && !pids.has(p); p = parent(p)) pids.add(p);
      pids.add(1).delete(process.pid);
      return [String(process.pid), ...[...pids].flatMap(p => [String(p), ...readdirSync(`/proc/${p}/task`).filter(t => t !== String(p))])];
    } catch (e) { why = e; }
  }
  throw new OperationException(`can't tell which processes are above JHarness, to keep them from the program: ${(why as Error).message}`);
}

/** bubblewrap's options for it. The list goes right after /proc, so that nothing is mounted between. */
export const procArgs = (proc: Proc): string[] => proc === "new" ? ["--proc", "/proc"] : proc === "none" ? []
  : ["--ro-bind", "/proc", "/proc", ...proc.covers.flatMap(n => ["--tmpfs", "/proc/" + n, "--remount-ro", "/proc/" + n])];

/**
 * Whether a run ended before its program started, because one of the covered processes or threads had ended by the time bubblewrap came to it. The message
 * must be the first thing said: a program that printed it later has run.
 */
export function lostCover(covers: readonly string[], exitCode: number, output: string): boolean {
  const n = exitCode === 1 ? /^bwrap: Can't [^\n]*\/proc\/(\d+)\b/.exec(output)?.[1] : undefined;
  return n !== undefined && covers.includes(n) && !existsSync("/proc/" + n);
}
