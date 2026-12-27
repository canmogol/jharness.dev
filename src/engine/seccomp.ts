// Two seccomp filters for the engine's process, written as BPF here so that no library is needed, for x86-64 and ARM64.
//
// `outer` is loaded by bubblewrap before the program starts, so it must still allow execve and opening files. `inner` is
// loaded by the worker itself, for all its threads, before the first byte of agent code: it leaves computing, memory, locks,
// threads and the two descriptors to the host. Both list what is allowed; anything else fails with EPERM.

const X64 = {
  read: 0, write: 1, open: 2, close: 3, stat: 4, fstat: 5, lstat: 6, poll: 7, lseek: 8, mmap: 9, mprotect: 10, munmap: 11, brk: 12,
  rt_sigaction: 13, rt_sigprocmask: 14, rt_sigreturn: 15, ioctl: 16, pread64: 17, readv: 19, writev: 20, access: 21, sched_yield: 24,
  mremap: 25, madvise: 28, dup: 32, dup2: 33, nanosleep: 35, getpid: 39, clone: 56, execve: 59, exit: 60, wait4: 61, uname: 63, fcntl: 72,
  getcwd: 79, readlink: 89, gettimeofday: 96, getrlimit: 97, getrusage: 98, sysinfo: 99, getuid: 102, getgid: 104, geteuid: 107, getegid: 108,
  sigaltstack: 131, prctl: 157, arch_prctl: 158, gettid: 186, time: 201, futex: 202, sched_setaffinity: 203, sched_getaffinity: 204, getdents64: 217,
  set_tid_address: 218, restart_syscall: 219, clock_gettime: 228, clock_getres: 229, clock_nanosleep: 230, exit_group: 231, epoll_wait: 232,
  epoll_ctl: 233, tgkill: 234, openat: 257, newfstatat: 262, readlinkat: 267, ppoll: 271, set_robust_list: 273, epoll_pwait: 281,
  eventfd2: 290, epoll_create1: 291, dup3: 292, prlimit64: 302, getrandom: 318, seccomp: 317, membarrier: 324, statx: 332, rseq: 334, close_range: 436,
  clone3: 435, faccessat2: 439,
} as const;
type Call = keyof typeof X64;
/** ARM64 has no old forms such as open, stat, poll or dup2: its C library uses the new ones. */
const ARM64: Partial<Record<Call, number>> = {
  getcwd: 17, eventfd2: 19, epoll_create1: 20, epoll_ctl: 21, epoll_pwait: 22, dup: 23, dup3: 24, fcntl: 25, ioctl: 29, openat: 56, close: 57, getdents64: 61,
  lseek: 62, read: 63, write: 64, readv: 65, writev: 66, pread64: 67, ppoll: 73, readlinkat: 78, newfstatat: 79, fstat: 80, exit: 93, exit_group: 94,
  set_tid_address: 96, futex: 98, set_robust_list: 99, nanosleep: 101, clock_gettime: 113, clock_getres: 114, clock_nanosleep: 115, sched_setaffinity: 122,
  sched_getaffinity: 123, sched_yield: 124, restart_syscall: 128, tgkill: 131, sigaltstack: 132, rt_sigaction: 134, rt_sigprocmask: 135, rt_sigreturn: 139,
  uname: 160, getrlimit: 163, getrusage: 165, prctl: 167, gettimeofday: 169, getpid: 172, getuid: 174, geteuid: 175, getgid: 176, getegid: 177, gettid: 178,
  sysinfo: 179, brk: 214, munmap: 215, mremap: 216, clone: 220, execve: 221, mmap: 222, mprotect: 226, madvise: 233, wait4: 260, prlimit64: 261, seccomp: 277,
  getrandom: 278, membarrier: 283, statx: 291, rseq: 293, clone3: 435, close_range: 436, faccessat2: 439,
};
if (process.arch !== "x64" && process.arch !== "arm64") throw new Error("no system call numbers for " + process.arch);
const NR: Partial<Record<Call, number>> = process.arch === "x64" ? X64 : ARM64;
const AUDIT_ARCH = process.arch === "x64" ? 0xc000003e : 0xc00000b7;
export const SECCOMP = NR.seccomp!;

const PR_SET_NAME = 15, PR_SET_VMA = 0x53564d41, CLONE_THREAD = 0x10000, NEW_NAMESPACES = 0x7e020080 | 0;
const ALLOW = 0x7fff0000, KILL = 0x80000000, ERRNO = 0x00050000;
export const EPERM = 1, ENOSYS = 38;

// What a running engine needs: memory (the JIT's too), locks, threads, time, random bytes, and its open descriptors.
const RUNNING: Call[] = ["read", "write", "readv", "writev", "close", "fstat", "lseek", "poll", "ppoll", "mmap", "mprotect", "munmap", "mremap",
  "madvise", "brk", "rt_sigaction", "rt_sigprocmask", "rt_sigreturn", "sigaltstack", "sched_yield", "sched_getaffinity", "nanosleep",
  "clock_nanosleep", "clock_gettime", "clock_getres", "gettimeofday", "time", "getpid", "gettid", "exit", "exit_group", "futex", "set_robust_list",
  "rseq", "membarrier", "getrandom", "getrusage", "sysinfo", "restart_syscall", "epoll_wait", "epoll_pwait", "epoll_ctl"];
const STARTING: Call[] = ["open", "openat", "stat", "lstat", "newfstatat", "statx", "access", "faccessat2", "readlink", "readlinkat", "getcwd",
  "getdents64", "pread64", "execve", "arch_prctl", "set_tid_address", "prctl", "prlimit64", "getrlimit", "uname", "fcntl", "ioctl", "dup", "dup2", "dup3",
  "close_range", "epoll_create1", "eventfd2", "getuid", "getgid", "geteuid", "getegid", "sched_setaffinity", "seccomp", "wait4"]; // wait4: bubblewrap's own process 1 has this filter too

type Ins = [code: number, jt: number, jf: number, k: number];
const LD = 0x20, JEQ = 0x15, JSET = 0x45, RET = 0x06;
const arg = (i: number) => 16 + 8 * i; // low half; the high half follows

/** The filter as the kernel's array of struct sock_filter. `pid` limits tgkill to the process itself. */
function assemble(allowed: Call[], pid: number | null): Uint8Array {
  const p: Ins[] = [
    [LD, 0, 0, 4], [JEQ, 1, 0, AUDIT_ARCH], [RET, 0, 0, KILL], // the numbers mean something else in another one
    [LD, 0, 0, 0],
    [JEQ, 0, 1, NR.clone3!], [RET, 0, 0, ERRNO | ENOSYS], // its flags lie in memory, out of a filter's sight: glibc then uses clone
    // clone: only a thread, in no new namespace
    [JEQ, 0, 5, NR.clone!], [LD, 0, 0, arg(0)], [JSET, 0, 2, CLONE_THREAD], [JSET, 1, 0, NEW_NAMESPACES >>> 0], [RET, 0, 0, ALLOW], [RET, 0, 0, ERRNO | EPERM],
  ];
  if (pid !== null) {
    // tgkill: the collector and the profiler signal the process's own threads
    p.push([JEQ, 0, 4, NR.tgkill!], [LD, 0, 0, arg(0)], [JEQ, 0, 1, pid], [RET, 0, 0, ALLOW], [RET, 0, 0, ERRNO | EPERM]);
    // prctl: names of threads and of memory
    p.push([JEQ, 0, 5, NR.prctl!], [LD, 0, 0, arg(0)], [JEQ, 1, 0, PR_SET_NAME], [JEQ, 0, 1, PR_SET_VMA], [RET, 0, 0, ALLOW], [RET, 0, 0, ERRNO | EPERM]);
  } else {
    p.push([JEQ, 0, 1, NR.tgkill!], [RET, 0, 0, ALLOW]);
  }
  for (const c of allowed) if (NR[c] !== undefined) p.push([JEQ, 0, 1, NR[c]], [RET, 0, 0, ALLOW]);
  p.push([RET, 0, 0, ERRNO | EPERM]); // x32 calls have another number, so they end here too
  const b = new DataView(new ArrayBuffer(8 * p.length));
  p.forEach(([code, jt, jf, k], i) => {
    b.setUint16(8 * i, code, true);
    b.setUint8(8 * i + 2, jt);
    b.setUint8(8 * i + 3, jf);
    b.setUint32(8 * i + 4, k >>> 0, true);
  });
  return new Uint8Array(b.buffer);
}

export const outer = (): Uint8Array => assemble([...RUNNING, ...STARTING], null);
export const inner = (pid: number): Uint8Array => assemble(RUNNING, pid);
