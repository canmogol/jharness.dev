// Spec 166 (D-202): the resident memory and CPU time of a language server's process tree, read without starting a process
// (constitution Article IV): /proc on Linux, libproc on macOS.
import { readdirSync, readFileSync } from "node:fs";
import { macProcess } from "../events/libc.ts";
import { inSlices } from "../events/slices.ts";

/** Bytes resident, -1 when unknown, and CPU time used, in milliseconds. */
export interface Reading { readonly residentBytes: number; readonly cpu: number }
/** The kernel counts CPU time for programs in hundredths of a second, whatever its own clock. */
const TICK_MS = 10;

const proc = (pid: number | string, what: string): string => { try { return readFileSync(`/proc/${pid}/${what}`, "latin1"); } catch { return ""; } };
/** `VmRSS` from the text of /proc/PID/status, in bytes, or -1. */
export function linuxResident(status: string): number {
  const digits = /^VmRSS:(.*)$/m.exec(status)?.[1]!.replace(/[^0-9]/g, "") ?? "";
  return digits === "" ? -1 : Number(digits) * 1024;
}
/** Resident bytes of one process, or -1. */
export const resident = (pid: number): number => process.platform === "darwin" ? macProcess.usage(pid)?.resident ?? -1 : linuxResident(proc(pid, "status"));

function* linux(root: number): Generator<void, Reading> {
  const cpu = new Map<number, number>(), children = new Map<number, number[]>();
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    // PID (NAME) STATE PPID ... utime stime; the name may hold spaces and brackets.
    const s = proc(name, "stat"), f = s.slice(s.lastIndexOf(")") + 2).split(" "), pid = Number(name), parent = Number(f[1]);
    cpu.set(pid, (Number(f[11]) + Number(f[12])) * TICK_MS || 0);
    const of = children.get(parent);
    if (of) of.push(pid); else children.set(parent, [pid]);
    yield;
  }
  const tree = [root];
  let bytes = -1, ms = 0;
  for (const p of tree) {
    const r = resident(p);
    if (r >= 0) bytes = Math.max(0, bytes) + r;
    ms += cpu.get(p) ?? 0;
    tree.push(...children.get(p) ?? []);
    yield;
  }
  return { residentBytes: bytes, cpu: ms };
}
function* mac(root: number): Generator<void, Reading> {
  const tree = [root], seen = new Set(tree);
  let bytes = -1, ms = 0;
  for (const p of tree) {
    const u = macProcess.usage(p);
    if (u) { bytes = Math.max(0, bytes) + u.resident; ms += u.cpu; }
    for (const c of macProcess.children(p)) if (!seen.has(c)) { seen.add(c); tree.push(c); }
    yield;
  }
  return { residentBytes: bytes, cpu: ms };
}
/** A process and its descendants, summed. */
export const of = (root: number): Promise<Reading> => inSlices(process.platform === "darwin" ? mac(root) : linux(root));
