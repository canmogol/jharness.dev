// Spec 247: the container's own /proc in a child, where the system refuses a new one, as it does in a pod. The child is in namespaces of its own, so the
// kernel keeps the environment, memory and open files of all others from it, but not their command lines. The one with the prompt must not be there to read:
//   1. JHarness empties its own arguments (config/processblock.ts). A cover on its entry isn't enough: /proc/NUMBER is there for each thread too, also
//      for one that starts later, though no listing names it.
//   2. Its entry and those of every process above it, which may have been given the prompt, are covered, and so are the threads those have now.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { OperationException } from "./operationexception.ts";

/** Entries of /proc that a child must not see, by their numbers, and bubblewrap's options for the step after them that tells that they are covered. */
export interface Covers { readonly processes: readonly string[]; readonly threads: readonly string[]; readonly done?: readonly string[] }
/** Which /proc a child gets: a new one, none (only to find out what is refused), or the container's, with these entries covered. */
export type Proc = "new" | "none" | Covers;

const parent = (pid: number): number => {
  const s = readFileSync(`/proc/${pid}/stat`, "latin1");
  return Number(s.slice(s.lastIndexOf(")") + 2).split(" ")[1]);
};
/** How often it looks again when a process ended under its eyes. */
const TRIES = 20;
let also = (): readonly string[] => [];
/** For tests: more processes to cover, such as one that isn't there; asked for each list. */
export function alsoAboveForTests(processes: () => readonly string[]): void { also = processes; }

/**
 * JHarness's entry, those of the processes above it with their threads, and process 1's, which isn't above it when something was started in a running container.
 * Read for each run, as one above may have ended. No list, no run.
 */
export function above(): Covers {
  let why: unknown;
  for (let i = 0; i < TRIES; i++) {
    try {
      const pids = new Set<number>();
      // 0 is a parent outside the container.
      for (let p = parent(process.pid); p > 0 && !pids.has(p); p = parent(p)) pids.add(p);
      pids.add(1).delete(process.pid);
      return { processes: [String(process.pid), ...[...pids].map(String), ...also()],
        threads: [...pids].flatMap(p => readdirSync(`/proc/${p}/task`).filter(t => t !== String(p))) };
    } catch (e) { why = e; }
  }
  throw new OperationException(`can't tell which processes are above JHarness, to keep them from the program: ${(why as Error).message}`);
}

const empty = (n: string): string[] => ["--tmpfs", "/proc/" + n, "--remount-ro", "/proc/" + n];
/**
 * A cover for a thread, which may be gone by the time bubblewrap comes to it: a folder of the thread's own that nobody in another namespace may look into, so that
 * it is skipped when the thread isn't there any more. Where the system has no such folder it would always be skipped, so there it is an empty one.
 */
const own = (n: string): string[] => ["--ro-bind-try", `/proc/${n}/map_files`, "/proc/" + n];
/** bubblewrap's options for it. The covers go right after /proc, so that nothing is mounted between. */
export const procArgs = (proc: Proc, tolerant = existsSync("/proc/self/map_files")): string[] => proc === "new" ? ["--proc", "/proc"] : proc === "none" ? []
  : ["--ro-bind", "/proc", "/proc", ...proc.processes.flatMap(empty), ...proc.threads.flatMap(tolerant ? own : empty), ...proc.done ?? []];

/** How often a start is tried when a covered process or thread ended just then; at 400 threads a second about one in thirty needs a second try. */
export const STARTS = 6;
/** Why there was none in all those tries. */
export const CHURN = "a program above JHarness starts and ends processes or threads so fast that the sandbox can't hide them; start JHarness from a shell, or an init such"
  + " as tini, that isn't below that program";
/** Whether bubblewrap ended at a cover, from what it said. Only for a start that is known not to have happened (receipt.ts): a program may say the same. */
export function lostCover(covers: readonly string[], said: string): boolean {
  const n = /^bwrap: Can't [^\n]*?\/proc\/(\d+)\b/.exec(said)?.[1];
  return n !== undefined && covers.includes(n);
}
