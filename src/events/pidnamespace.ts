// Whether this program sees every process of the machine, or only those of a container.
import { readlinkSync } from "node:fs";

/** The kernel's own number for the process namespace that the machine starts with (PROC_PID_INIT_INO in its proc_ns.h). */
const FIRST = "pid:[4026531836]";
/** Whether this process sees every process of the machine; also when that can't be told. */
export function inFirstNamespace(): boolean {
  try { return readlinkSync("/proc/self/ns/pid") === FIRST; }
  catch { return true; }
}
