// The local reviewer's model runs in a process of its own: jharness itself, started in this mode (D-311). JHarness starts it (process/modelhelper.ts) and
// serve.ts is what runs then. This file is all that the rest of the program loads of it.

/** The argument that makes this program the reviewer's model process. */
export const FLAG = "__reviewer";
export const WEIGHTS = "--weights", THREADS = "--threads", ANSWER = "--answer", SHA256 = "--sha256";
/** What JHarness starts it with. */
export const modeArgs = (weights: string): string[] => [FLAG, WEIGHTS, weights];
