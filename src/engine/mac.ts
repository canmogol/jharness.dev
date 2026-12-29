// macOS's side of the engine: Seatbelt where Linux has namespaces and seccomp, and libproc where Linux has /proc.
//
// What macOS lacks: a hard memory limit for a process (there are no cgroups, and its kernel ignores RLIMIT_AS), so only the
// host's look every few milliseconds stops one that grows, also past what Linux makes a hard limit;
// and a way to end the worker with the host: the program's guard does
// that (process/guard.ts), and without one a worker ends when it next reads, or at its CPU limit.
import { dlopen, FFIType, ptr, read } from "bun:ffi";

const LIB = "/usr/lib/libSystem.B.dylib";

/**
 * Shuts this process in for good: no file, network, other process, service or setting. Computing and the pipes to the host,
 * which are open already, stay. JHarness uses the same mechanism for build tools (ChildSandbox), through sandbox-exec.
 */
export function shutIn(): void {
  const { symbols: c } = dlopen(LIB, {
    sandbox_init: { args: [FFIType.ptr, FFIType.u64, FFIType.ptr], returns: FFIType.i32 },
    sandbox_check: { args: [FFIType.i32, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
  });
  // "deny default" alone leaves open: facts about other processes, and making System V memory, queues and semaphores, which
  // outlive the process. Those are refused by system call: the rule for ipc-sysv* only stops opening one that is there.
  const sysv = ["shmget", "shmsys", "msgget", "msgsys", "semget", "semsys"].map((n) => "SYS_" + n).join(" ");
  const profile = Buffer.from(`(version 1)(deny default)(deny process-info*)(deny signal)(deny ipc*)(deny syscall-unix (syscall-number ${sysv}))\0`), error = new BigUint64Array(1);
  if (c.sandbox_init(ptr(profile), 0n, ptr(error)) !== 0) throw new Error("sandbox_init");
  if (c.sandbox_check(process.pid, null, 0) !== 1) throw new Error("the sandbox isn't on");
}

/** Opened when first asked for, so that other systems can load this file. */
let proc: ReturnType<typeof open> | null = null;
function open() {
  const { symbols } = dlopen(LIB, {
    proc_pid_rusage: { args: [FFIType.i32, FFIType.i32, FFIType.ptr], returns: FFIType.i32 },
    mach_timebase_info: { args: [FFIType.ptr], returns: FFIType.i32 },
  });
  const base = new Uint32Array(2);
  symbols.mach_timebase_info(ptr(base));
  return { rusage: symbols.proc_pid_rusage, msPerTick: base[0]! / base[1]! / 1e6, info: new BigUint64Array(64) };
}
/**
 * CPU time and memory of a process, or null when it is gone. `footprint` is what the system charges it with: nothing that it gave back, but little of what it
 * took again after that, as Bun's allocator doesn't tell the system. `resident` is all that is in memory, given back or not, and files.
 */
export function usage(pid: number): { cpuMs: number; resident: number; footprint: number } | null {
  const p = proc ??= open(), at = ptr(p.info);
  if (p.rusage(pid, 2, at) !== 0) return null; // struct rusage_info_v2: a 16-byte id, then 64-bit numbers
  return { cpuMs: Number(read.u64(at, 16) + read.u64(at, 24)) * p.msPerTick, resident: Number(read.u64(at, 64)), footprint: Number(read.u64(at, 72)) };
}
