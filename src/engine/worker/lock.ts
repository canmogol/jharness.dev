// The worker's own lock, set before agent code runs: a kernel limit on CPU time and file sizes, then the inner seccomp filter.
import { dlopen, FFIType, ptr } from "bun:ffi";
import { shutIn } from "../mac.ts";
import { inner, SECCOMP } from "../seccomp.ts";

export function lock(cpuSeconds: number): string {
  const mac = process.platform === "darwin";
  // eslint-disable-next-line @typescript-eslint/unbound-method -- it needs no `this`
  const { symbols: c, close } = dlopen(mac ? "/usr/lib/libSystem.B.dylib" : "libc.so.6", {
    syscall: { args: [FFIType.i64, FFIType.u64, FFIType.u64, FFIType.ptr], returns: FFIType.i64 },
    getrlimit: { args: [FFIType.i32, FFIType.ptr], returns: FFIType.i32 },
    setrlimit: { args: [FFIType.i32, FFIType.ptr], returns: FFIType.i32 },
  });
  const limit = (what: number, n: number): void => {
    // Where JHarness was started with a lower one (ulimit), that one stays: nobody but root can raise it.
    const now = new BigUint64Array(2);
    if (c.getrlimit(what, ptr(now)) !== 0) throw new Error("getrlimit " + what);
    const least = now[1]! < BigInt(n) ? now[1]! : BigInt(n);
    if (c.setrlimit(what, ptr(new BigUint64Array([least, least]))) !== 0) throw new Error("setrlimit " + what);
  };
  if (cpuSeconds > 0) limit(0, cpuSeconds); // RLIMIT_CPU: the kernel's own stop, a little later than the host's, should the host hang
  limit(1, 0); // RLIMIT_FSIZE: no file can grow
  // RLIMIT_CORE: no dump of a crash. On Linux 1, not 0: with 0 a system that pipes dumps to a program, as Ubuntu does, still starts it,
  // hands it the engine's memory, and holds the dead process until it is done.
  limit(4, mac ? 0 : 1);
  if (mac) {
    shutIn();
    return "locked";
  }
  const { symbols: { prctl } } = dlopen("libc.so.6", { prctl: { args: [FFIType.i32, FFIType.u64, FFIType.u64, FFIType.u64, FFIType.u64], returns: FFIType.i32 } });
  if (prctl(38, 1n, 0n, 0n, 0n) !== 0) throw new Error("no_new_privs"); // PR_SET_NO_NEW_PRIVS
  const code = inner(process.pid);
  const prog = new BigUint64Array([BigInt(code.length / 8), BigInt(ptr(code))]); // struct sock_fprog
  // seccomp(SECCOMP_SET_MODE_FILTER, SECCOMP_FILTER_FLAG_TSYNC): every thread of this process at once
  const r = Number(c.syscall(BigInt(SECCOMP), 1n, 1n, ptr(prog)));
  if (r !== 0) throw new Error("seccomp: " + r);
  void close;
  return "locked";
}
