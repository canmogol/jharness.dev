// Spec 247: a container of 1,000 MB for a test, by made-up files of its control group: the test says how much is in use, and the watch acts on it.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { MARGIN, MB, memoryLimitForTests } from "../../src/events/memorylimit.ts";
import { memoryWatch } from "../../src/events/memorywatch.ts";
import { temp } from "./help.ts";

export const LIMIT = 1000 * MB, REASON = "this container may use 1,000 MB of memory, and only ";
export interface ShortMemory {
  readonly folder: string;
  /** From now on this much is in use. */
  uses(bytes: number): void;
  /** Just so much that ending any program makes room. */
  runsShort(): void;
  /** How many processes the system has killed so far. */
  killed(n: number): void;
}
/** Until `memoryLimitForTests` gets something else. */
export function shortMemory(): ShortMemory {
  const folder = temp(), uses = (bytes: number): void => writeFileSync(join(folder, "memory.stat"), `anon ${bytes}\nshmem 0\nkernel 0\n`),
    killed = (n: number): void => writeFileSync(join(folder, "memory.events"), `oom ${n}\noom_kill ${n}\n`);
  uses(100 * MB);
  killed(0);
  memoryLimitForTests({ bytes: LIMIT, fits: LIMIT, version: 2, folder, container: true });
  memoryWatch.forgetForTests();
  memoryWatch.start();
  return { folder, uses, killed, runsShort: () => uses(LIMIT - MARGIN(LIMIT) + 4096) };
}
