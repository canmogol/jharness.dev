// Whether a shell could bring this program back once Ctrl-Z has stopped it. In `docker run -it` an init such as tini starts it in a process group of its own: for
// the kernel that looks like a shell's job, but nobody ever continues it, and with it stands its watch over the container's memory, until docker kills it.
import { readFileSync } from "node:fs";
import { constants } from "node:os";

/** What /proc says of a process: its parent, group and session, and whether it ignores or handles the signal of Ctrl-Z. */
export interface Job { readonly parent: number; readonly group: number; readonly session: number; readonly minds: boolean }
const STOP = 1n << BigInt(constants.signals.SIGTSTP - 1);
function look(pid: number): Job {
  // The name, in parentheses, may hold anything.
  const stat = readFileSync(`/proc/${pid}/stat`, "latin1"), [, parent, group, session] = stat.slice(stat.lastIndexOf(")") + 2).split(" "),
    status = readFileSync(`/proc/${pid}/status`, "latin1");
  const mask = (name: string): bigint => BigInt("0x" + new RegExp(`^${name}:\\s*([0-9a-f]+)$`, "m").exec(status)![1]!);
  return { parent: Number(parent), group: Number(group), session: Number(session), minds: ((mask("SigIgn") | mask("SigCgt")) & STOP) !== 0n };
}
/**
 * Who started this program's process group is the first process above it in another group. A shell with job control ignores Ctrl-Z itself, or it would stop at its own
 * prompt, and programs that pass a stop on, such as sudo, handle it; an init does neither. The shell may well be process 1 of a container, so its number says
 * nothing. One in another session, or outside the container, gets no word of a stop: there the system lets none happen.
 *
 * Where it can't be told, as on macOS, which has no /proc, the answer is yes: Ctrl-Z does what it always did.
 */
export function comesBack(of: (pid: number) => Job = look, self = process.pid): boolean {
  try {
    const own = of(self);
    for (let j = own; j.parent !== 0;) {
      j = of(j.parent);
      if (j.session !== own.session) return false;
      if (j.group !== own.group) return j.minds;
    }
    return false;
  } catch { return true; }
}
