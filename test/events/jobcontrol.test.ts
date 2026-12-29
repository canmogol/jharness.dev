// Spec 247: who, if anybody, brings the program back after Ctrl-Z. The trees are those that the programs named make; what they do on a real terminal is in
// test/cli/interactive.test.ts and scripts/image-check.sh.
import { describe, expect, test } from "bun:test";
import { comesBack, type Job } from "../../src/events/jobcontrol.ts";

/** A line of processes, from the first above to JHarness: each its group, session and whether it minds the signal. */
const tree = (...line: [group: number, session: number, minds: boolean][]): boolean => {
  const jobs = new Map<number, Job>(line.map(([group, session, minds], i) => [i + 1, { parent: i, group, session, minds }]));
  return comesBack(pid => jobs.get(pid)!, line.length);
};
describe("Ctrl-Z", () => {
  const cases: Record<string, [boolean, ...[number, number, boolean][]]> = {
    "docker run: tini, JHarness": [false, [1, 1, false], [2, 1, true]],
    "tini, sh -c, JHarness": [false, [1, 1, false], [2, 1, false], [2, 1, true]],
    "tini, a shell, JHarness": [true, [1, 1, false], [2, 1, true], [3, 1, true]],
    "docker run bash: the shell is process 1": [true, [1, 1, true], [2, 1, true]],
    "docker run sh -c: process 1 in the same group": [false, [1, 1, false], [1, 1, true]],
    "docker run jharness: process 1 itself": [false, [1, 1, true]],
    "ssh or tmux: the session's shell, JHarness": [true, [1, 1, false], [2, 2, true], [3, 2, true]],
    "ssh or tmux with a command: a session of its own": [false, [1, 1, true], [2, 2, true]],
    "a script that a shell started": [true, [1, 1, true], [2, 1, false], [2, 1, true]],
    "sudo in a shell, which passes a stop on": [true, [1, 1, true], [2, 1, true], [3, 1, true]],
  };
  for (const [name, [back, ...line]] of Object.entries(cases)) test(name, () => expect(tree(...line)).toBe(back));
  test("kubectl exec: the parent is outside the container", () => { expect(comesBack(() => ({ parent: 0, group: 9, session: 9, minds: true }), 9)).toBe(false); });
  test("where nothing can be read, Ctrl-Z does what it always did", () => { expect(comesBack(() => { throw new Error("no /proc"); })).toBe(true); });
});
