// The host's calls into the C library that Bun has no function for.
import { closeSync, readFileSync, readSync, writeSync } from "node:fs";
import { hostname } from "node:os";
import { dlopen, FFIType, ptr, read, toArrayBuffer, toBuffer, type Pointer } from "bun:ffi";

let make: ((at: Int32Array) => number) | null = null;

/**
 * A pipe: the end to read, then the end to write. Bun's own "pipe" for a child is a socket pair, and a program can't open a
 * socket by name: `echo x > /dev/stdout` fails there, and one end can't take both stdout and stderr.
 */
export function pipe(): [read: number, write: number] {
  if (make === null) {
    if (process.platform === "darwin") {
      // No pipe2. Bun starts children there with every other descriptor closed (POSIX_SPAWN_CLOEXEC_DEFAULT).
      const { symbols } = dlopen("/usr/lib/libSystem.B.dylib", { pipe: { args: ["ptr"], returns: "i32" } });
      make = at => symbols.pipe(ptr(at));
    } else {
      const { symbols } = dlopen("libc.so.6", { pipe2: { args: ["ptr", "i32"], returns: "i32" } });
      make = at => symbols.pipe2(ptr(at), 0o2000000); // O_CLOEXEC
    }
  }
  const at = new Int32Array(2);
  if (make(at) !== 0) throw new Error("cannot make a pipe: too many open files");
  return [at[0]!, at[1]!];
}

let sockets: { socketpair(domain: number, type: number, protocol: number, at: Int32Array): number; shutdown(fd: number, how: number): number } | null = null;
/**
 * Linux: two ends of a connection that leads nowhere else; the second has `text` to read, and then its end. Neither makes a reader wait.
 */
export function socketPair(text: string): [ours: number, theirs: number] {
  sockets ??= dlopen("libc.so.6", { socketpair: { args: ["i32", "i32", "i32", "ptr"], returns: "i32" }, shutdown: { args: ["i32", "i32"], returns: "i32" } }).symbols;
  const at = new Int32Array(2);
  if (sockets.socketpair(1, 1 | 0o2004000, 0, at) !== 0) throw new Error("cannot make a pair of sockets: too many open files"); // AF_UNIX, SOCK_STREAM, CLOEXEC and NONBLOCK
  writeSync(at[0]!, text);
  sockets.shutdown(at[0]!, 1); // SHUT_WR
  return [at[0]!, at[1]!];
}

let tee: ((from: number, to: number) => bigint | number) | null = null;
/** Linux: what is in a pipe, up to 4 KB, which stays in it; empty when that is nothing. */
export function peek(fd: number): Buffer {
  tee ??= ((c) => (from: number, to: number) => c.tee(from, to, 4096n, 2))( // SPLICE_F_NONBLOCK
    dlopen("libc.so.6", { tee: { args: ["i32", "i32", "u64", "u32"], returns: "i64" } }).symbols);
  const [r, w] = pipe();
  try {
    const n = Number(tee(fd, w)), b = Buffer.alloc(4096);
    return n > 0 ? b.subarray(0, readSync(r, b, 0, n, null)) : b.subarray(0, 0);
  } finally { closeSync(r); closeSync(w); }
}

/** Whether this program was started to ignore a signal, as `nohup` does for a hangup. Asked before Bun is told to listen for it. */
export function ignored(signal: number): boolean {
  const { symbols } = dlopen(process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6",
    { sigaction: { args: ["i32", "ptr", "ptr"], returns: "i32" } });
  // struct sigaction starts with the handler on both systems, and has at most 152 bytes; SIG_IGN is 1.
  const now = new BigUint64Array(32);
  return symbols.sigaction(signal, null, ptr(now)) === 0 && now[0] === 1n;
}

/** The path of the terminal that a descriptor is open on, or null when it isn't one. */
export function terminalName(fd: number): string | null {
  const { symbols } = dlopen(process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6",
    { ttyname_r: { args: ["i32", "ptr", "u64"], returns: "i32" } });
  const name = Buffer.alloc(1024);
  return symbols.ttyname_r(fd, ptr(name), name.length) === 0 ? name.toString("utf8", 0, name.indexOf(0)) : null;
}

let poll: ((at: Int32Array) => number) | null = null;
/** Whether something can be read from a descriptor right now, without waiting for it. */
export function readable(fd: number): boolean {
  if (poll === null) {
    const { symbols } = dlopen(process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6",
      { poll: { args: ["ptr", "u64", "i32"], returns: "i32" } });
    poll = at => symbols.poll(ptr(at), 1, 0);
  }
  // struct pollfd: the descriptor, then two shorts: what is asked for, POLLIN, and what is so.
  const at = new Int32Array([fd, 1]);
  return poll(at) === 1 && (at[1]! >> 16 & 1) === 1;
}

/**
 * macOS: moves the strings the environment was started with elsewhere and clears them and every argument but the program's
 * name, where the kernel lets any process of the same user read them. `environ` points at the copies from now on.
 */
export function clearStartBlock(): void {
  const { symbols: c } = dlopen("/usr/lib/libSystem.B.dylib", {
    _NSGetEnviron: { args: [], returns: FFIType.ptr },
    _NSGetArgv: { args: [], returns: FFIType.ptr },
    _NSGetArgc: { args: [], returns: FFIType.ptr },
    malloc: { args: [FFIType.u64], returns: FFIType.ptr },
    strdup: { args: [FFIType.ptr], returns: FFIType.ptr },
    strlen: { args: [FFIType.ptr], returns: FFIType.u64 },
  });
  const at = (p: number, i: number): Pointer => read.ptr(p, i * 8) as Pointer;
  const got = (p: Pointer | bigint | null): Pointer => { if (!p) throw new Error("no memory"); return Number(p) as Pointer; };
  const clear = (s: Pointer): void => { const n = Number(c.strlen(s)); if (n > 0) new Uint8Array(toArrayBuffer(s, 0, n)).fill(0); };

  const environ = got(c._NSGetEnviron()), strings: Pointer[] = [];
  for (let old = at(environ, 0), s = at(old, 0); s; s = at(old, strings.length)) strings.push(s);
  // For the life of the process: libc keeps pointers into the copies.
  const copies = got(c.malloc(BigInt(8 * (strings.length + 1))));
  new BigUint64Array(toArrayBuffer(copies, 0, 8 * (strings.length + 1))).set([...strings.map(s => BigInt(got(c.strdup(s)))), 0n]);
  new BigUint64Array(toArrayBuffer(environ, 0, 8))[0] = BigInt(copies);
  strings.forEach(clear);
  const argc = read.i32(got(c._NSGetArgc()), 0), argv = at(got(c._NSGetArgv()), 0);
  for (let i = 1; i < argc; i++) clear(at(argv, i));
}

/**
 * Linux: clears every argument but the program's name where /proc/NUMBER/cmdline has them from, this process's own memory. The kernel tells the process itself
 * where they are.
 */
export function clearArguments(): void {
  const shown = (): string => readFileSync("/proc/self/cmdline", "latin1"), before = shown(), s = readFileSync("/proc/self/stat", "latin1"),
    // Fields 48 and 49, arg_start and arg_end; the first after the name, which may hold spaces and brackets, is the third.
    [start, end] = s.slice(s.lastIndexOf(")") + 2).split(" ").slice(45, 47).map(Number) as [number, number];
  // Anything else than what it shows isn't written to.
  if (!(start > 0 && end - start === before.length)) throw new Error("the system doesn't say where they are");
  const block = new Uint8Array(toArrayBuffer(start, 0, end - start));
  if (Buffer.from(block).toString("latin1") !== before) throw new Error("they aren't where the system says");
  block.fill(0, before.indexOf("\0") + 1);
  if (/[^\0]/.test(shown().slice(before.indexOf("\0")))) throw new Error("they are still shown");
}

let flock: ((fd: number, how: number) => number) | null = null;
/**
 * Takes the whole file that `fd` is open on for this open descriptor alone, without waiting. The system gives it back when the descriptor closes, so also when
 * the program is killed. "taken" when another descriptor has it, in this program or another; "unsupported" where the file system has no such locks.
 */
export function lock(fd: number): "ours" | "taken" | "unsupported" {
  if (flock === null) {
    const { symbols } = dlopen(process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6", { flock: { args: ["i32", "i32"], returns: "i32" } });
    flock = (own, how) => symbols.flock(own, how);
  }
  const mac = process.platform === "darwin", { errno } = mac ? macOpen() : linux ??= openLinux();
  for (;;) {
    if (flock(fd, 6) === 0) return "ours"; // LOCK_EX | LOCK_NB
    const e = read.i32(errno, 0);
    if (e !== EINTR) return e === (mac ? 35 : 11) ? "taken" : "unsupported"; // EWOULDBLOCK
  }
}
/** Gives back what `lock` took. Closing alone does so later, when a call under way still uses the descriptor. */
export function unlock(fd: number): void { flock?.(fd, 8); } // LOCK_UN

/** What a call that takes a folder's descriptor and one name in it failed with: the errors callers tell apart, by number (sys/errno.h). */
const ERRNO: Record<number, string> = {
  1: "EPERM", 2: "ENOENT", 5: "EIO", 6: "ENXIO", 13: "EACCES", 17: "EEXIST", 18: "EXDEV", 20: "ENOTDIR", 21: "EISDIR", 22: "EINVAL", 23: "ENFILE",
  24: "EMFILE", 28: "ENOSPC",
    30: "EROFS", 45: "ENOTSUP",
  62: "ELOOP", 63: "ENAMETOOLONG", 66: "ENOTEMPTY", 69: "EDQUOT", 92: "EILSEQ", 102: "EOPNOTSUPP",
};
const EINTR = 4, AT_SYMLINK_NOFOLLOW = 0x20, AT_REMOVEDIR = 0x80;
/** `struct stat` of macOS on Apple silicon: 144 bytes, 64-bit inodes. */
const STAT_BYTES = 144;
/** `struct dirent` there: the name's length and where the name starts. */
const NAMLEN = 18, NAME = 21;
/** How many names make a part of a listing. */
const PART = 512;

/** Opened when first asked for, so that other systems can load this file. */
let mac: ReturnType<typeof openMac> | null = null;
function openMac() {
  const { symbols: c } = dlopen("/usr/lib/libSystem.B.dylib", {
    // openat(int, const char *, int, ...): Apple's ABI passes what "..." takes on the stack, and the first eight arguments in
    // registers. So five zeros nobody reads come before the mode.
    openat: { args: ["i32", "ptr", "i32", "i32", "i32", "i32", "i32", "i32", "i64"], returns: "i32" },
    fstatat: { args: ["i32", "ptr", "ptr", "i32"], returns: "i32" },
    mkdirat: { args: ["i32", "ptr", "u16"], returns: "i32" },
    renameat: { args: ["i32", "ptr", "i32", "ptr"], returns: "i32" },
    renameatx_np: { args: ["i32", "ptr", "i32", "ptr", "u32"], returns: "i32" },
    readlinkat: { args: ["i32", "ptr", "ptr", "u64"], returns: "i64" },
    symlinkat: { args: ["ptr", "i32", "ptr"], returns: "i32" },
    unlinkat: { args: ["i32", "ptr", "i32"], returns: "i32" },
    fdopendir: { args: ["i32"], returns: "ptr" },
    readdir: { args: ["ptr"], returns: "ptr" },
    closedir: { args: ["ptr"], returns: "i32" },
    __error: { args: [], returns: "ptr" },
  });
  return { c, errno: c.__error()! };
}
const macOpen = (): ReturnType<typeof openMac> => mac ??= openMac();
/** A name as C has it. Kept by the caller until the call is over. */
const cName = (name: string): Buffer => Buffer.from(name + "\0");
/** Makes the call again while a signal cuts it off, and throws an error with its `code` when it fails. */
function done(what: string, call: () => number): number {
  for (;;) {
    const got = call();
    if (got >= 0) return got;
    // A plain read of this thread's errno, right after the call: nothing else runs on the thread in between.
    const n = read.i32(mac!.errno, 0);
    if (n !== EINTR) throw Object.assign(new Error(`${what} failed (errno ${n})`), { code: ERRNO[n] ?? "E" + n, errno: n });
  }
}
/**
 * macOS: the calls that take an open folder and one name in it, which node:fs doesn't have and which no path replaces there: it
 * has no /proc, and /dev/fd/N can't be gone through. (O_NOFOLLOW_ANY would do for opening, but not for renaming or removing.)
 */
export const macAt = {
  open(dir: number, name: string, flags: number, mode = 0): number {
    const { c } = mac ??= openMac(), n = cName(name);
    return done("openat", () => c.openat(dir, ptr(n), flags, 0, 0, 0, 0, 0, BigInt(mode)));
  },
  /** What has the name, a link not followed: `st_dev`, `st_ino`, `st_mode`, `st_nlink` and `st_size`. */
  stat(dir: number, name: string): { dev: bigint; ino: bigint; mode: number; nlink: number; size: number } {
    const { c } = mac ??= openMac(), n = cName(name), b = Buffer.alloc(STAT_BYTES);
    done("fstatat", () => c.fstatat(dir, ptr(n), ptr(b), AT_SYMLINK_NOFOLLOW));
    return { dev: BigInt(b.readInt32LE(0)), mode: b.readUInt16LE(4), nlink: b.readUInt16LE(6), ino: b.readBigUInt64LE(8), size: Number(b.readBigInt64LE(96)) };
  },
  mkdir(dir: number, name: string, mode: number): void {
    const { c } = mac ??= openMac(), n = cName(name);
    done("mkdirat", () => c.mkdirat(dir, ptr(n), mode));
  },
  rename(dir: number, from: string, to: string): void {
    const { c } = mac ??= openMac(), a = cName(from), b = cName(to);
    done("renameat", () => c.renameat(dir, ptr(a), dir, ptr(b)));
  },
  /** The same between two folders. */
  move(dir: number, from: string, other: number, to: string): void {
    const { c } = mac ??= openMac(), a = cName(from), b = cName(to);
    done("renameat", () => c.renameat(dir, ptr(a), other, ptr(b)));
  },
  /** And only when nothing has the new name (RENAME_EXCL). */
  moveNew(dir: number, from: string, other: number, to: string): void {
    const { c } = mac ??= openMac(), a = cName(from), b = cName(to);
    done("renameatx_np", () => c.renameatx_np(dir, ptr(a), other, ptr(b), 4));
  },
  /** Where a link leads, as it is written. */
  readlink(dir: number, name: string): string {
    const { c } = mac ??= openMac(), n = cName(name), b = Buffer.alloc(4096);
    return b.toString("utf8", 0, done("readlinkat", () => Number(c.readlinkat(dir, ptr(n), ptr(b), b.length))));
  },
  symlink(dir: number, name: string, leads: string): void {
    const { c } = mac ??= openMac(), n = cName(name), to = cName(leads);
    done("symlinkat", () => c.symlinkat(ptr(to), dir, ptr(n)));
  },
  remove(dir: number, name: string, folder: boolean): void {
    const { c } = mac ??= openMac(), n = cName(name);
    done("unlinkat", () => c.unlinkat(dir, ptr(n), folder ? AT_REMOVEDIR : 0));
  },
  /** The names in the folder `own` is open on, without "." and "..", a part at a time; closes `own`, which shares its place in the list with no other. */
  *parts(own: number): Generator<string[]> {
    const { c } = mac ??= openMac(), d = c.fdopendir(own);
    if (d === null) throw Object.assign(new Error("fdopendir failed"), { code: "EIO" });
    let names: string[] = [];
    try {
      for (let e = c.readdir(d); e !== null; e = c.readdir(d)) {
        const name = toBuffer(e, NAME, read.u16(e, NAMLEN)).toString();
        if (name === "." || name === "..") continue;
        if (names.push(name) === PART) { yield names; names = []; }
      }
      yield names;
    } finally { c.closedir(d); }
  },
};

let linux: ReturnType<typeof openLinux> | null = null;
function openLinux() {
  const { symbols: c } = dlopen("libc.so.6", { syscall: { args: ["i64", "i64", "ptr", "i64"], returns: "i64" },
    __errno_location: { args: [], returns: "ptr" } });
  return { c, errno: c.__errno_location()! };
}
/** getdents64 by its number, as glibc has a function for it only since 2.30. */
const GETDENTS64 = process.arch === "x64" ? 217 : 61;
/** Its errors that callers tell apart; these have the same numbers on every Linux we build for. */
const LINUX_ERRNO: Record<number, string> = {
  1: "EPERM", 2: "ENOENT", 5: "EIO", 13: "EACCES", 17: "EEXIST", 18: "EXDEV", 20: "ENOTDIR", 22: "EINVAL", 28: "ENOSPC", 30: "EROFS", 38: "ENOSYS", 39: "ENOTEMPTY",
  122: "EDQUOT",
};
/** `struct linux_dirent64`: the entry's length, and where the name starts, which ends with a zero. */
const RECLEN = 16, LINUX_NAME = 19, DOT = Buffer.from("."), DOTS = Buffer.from("..");
/**
 * Linux: the names in the folder `own` is open on, without "." and "..", a part at a time, each made of its bytes by `made`; closes `own`.
 * All of node:fs, opendir too, reads a folder whole before it gives the first name: half a second for a million.
 */
export function* linuxParts<T>(own: number, made: (bytes: Buffer) => T): Generator<T[]> {
  const { c, errno } = linux ??= openLinux(), b = Buffer.alloc(32 * 1024);
  try {
    for (;;) {
      const n = Number(c.syscall(GETDENTS64, own, ptr(b), b.length));
      if (n < 0) {
        const e = read.i32(errno, 0);
        if (e === EINTR) continue;
        throw Object.assign(new Error(`getdents64 failed (errno ${e})`), { code: LINUX_ERRNO[e] ?? "E" + e, errno: e });
      }
      if (n === 0) return;
      const names: T[] = [];
      for (let at = 0; at < n; at += b.readUInt16LE(at + RECLEN)) {
        const name = b.subarray(at + LINUX_NAME, b.indexOf(0, at + LINUX_NAME));
        if (!name.equals(DOT) && !name.equals(DOTS)) names.push(made(name));
      }
      yield names;
    }
  } finally { closeSync(own); }
}

let renames: ((dir: number, from: Buffer, other: number, to: Buffer) => number) | null = null;
/** renameat2, by its number for an older glibc. */
const RENAMEAT2 = process.arch === "x64" ? 316 : 276;
/** Linux: renames a name in one open folder to one in another, and only when nothing has that one (RENAME_NOREPLACE). Names without a zero, as bytes. */
export function linuxMoveNew(dir: number, from: string | Buffer, other: number, to: string | Buffer): void {
  const { errno } = linux ??= openLinux(), c = (name: string | Buffer): Buffer => Buffer.concat([Buffer.from(name as string), Buffer.alloc(1)]);
  const a = c(from), b = c(to);
  renames ??= (({ syscall }) => (d: number, x: Buffer, o: number, y: Buffer) => Number(syscall(RENAMEAT2, d, ptr(x), o, ptr(y), 1)))(
    dlopen("libc.so.6", { syscall: { args: ["i64", "i64", "ptr", "i64", "ptr", "u32"], returns: "i64" } }).symbols);
  while (renames(dir, a, other, b) < 0) {
    const e = read.i32(errno, 0);
    if (e !== EINTR) throw Object.assign(new Error(`renameat2 failed (errno ${e})`), { code: LINUX_ERRNO[e] ?? "E" + e, errno: e });
  }
}

let usage: ReturnType<typeof openUsage> | null = null;
function openUsage() {
  const { symbols: c } = dlopen("/usr/lib/libSystem.B.dylib", {
    proc_listpids: { args: ["u32", "u32", "ptr", "i32"], returns: "i32" },
    proc_pid_rusage: { args: ["i32", "i32", "ptr"], returns: "i32" },
    mach_timebase_info: { args: ["ptr"], returns: "i32" },
  });
  const t = new Uint32Array(2);
  c.mach_timebase_info(ptr(t));
  return { c, nanos: t[0]! / t[1]! };
}
/** What macOS says of other processes, without starting one. */
export const macProcess = {
  /** The processes that `pid` started and that still run. */
  children(pid: number): number[] {
    const PROC_PPID_ONLY = 6, { c } = usage ??= openUsage();
    for (let room = 256; ; room *= 4) {
      const pids = new Int32Array(room), n = Math.max(0, c.proc_listpids(PROC_PPID_ONLY, pid, ptr(pids), pids.byteLength)) / 4;
      if (n < room || room > 100_000) return [...pids.subarray(0, n)].filter(p => p > 0);
    }
  },
  /** Bytes resident and CPU time in milliseconds, or null when there is no such process. */
  usage(pid: number): { resident: number; cpu: number } | null {
    // struct rusage_info_v0: uint8_t ri_uuid[16], then uint64_t: user and system time in units of the machine's clock, and as the 7th
    // the resident size.
    const { c, nanos } = usage ??= openUsage(), info = new BigUint64Array(14);
    if (c.proc_pid_rusage(pid, 0, ptr(info)) !== 0) return null;
    return { resident: Number(info[8]), cpu: Number(info[2]! + info[3]!) * nanos / 1e6 };
  },
};

/** An identity, and not what stands for none, such as `uninitialized` or zeros. */
const ID = /^(?![0-]*$)[0-9a-f-]{32,36}$/;
let host: string | null = null;
/**
 * What tells this machine from others that may share a disk with it, in words: on Linux what stays until the next start, and what stays longer where there is
 * such a thing. Containers share the first with their machine, and its locks too.
 */
export function hostId(): string {
  if (host !== null) return host;
  if (process.platform !== "darwin") {
    const read = (p: string): string => { try { return readFileSync(p, "utf8").trim(); } catch { return ""; } };
    return host = [read("/proc/sys/kernel/random/boot_id"), read("/etc/machine-id")].map(id => ID.test(id) ? id : "-").join(" ") + "\n";
  }
  // gethostuuid(uuid_t, const struct timespec *), as a Mac's name changes with the network it is in.
  const { symbols } = dlopen("/usr/lib/libSystem.B.dylib", { gethostuuid: { args: ["ptr", "ptr"], returns: "i32" } });
  const id = Buffer.alloc(16), wait = new BigInt64Array([1n, 0n]);
  return host = (symbols.gethostuuid(ptr(id), ptr(wait)) === 0 ? id.toString("hex") : hostname()) + "\n";
}
/**
 * Whose words these of `hostId` are: this machine's since its last start; this one's before that, or a copy's that has its /etc/machine-id; or neither. A Mac's
 * own identity is its hardware's, which no other has.
 */
export function hostOf(id: string): "this start" | "this machine or a copy" | null {
  const [start = "", machine = ""] = id.trim().split(" "), [ours, mine = "-"] = hostId().trim().split(" ");
  return ID.test(start) && start === ours ? "this start" : ID.test(machine) && machine === mine ? "this machine or a copy" : null;
}
