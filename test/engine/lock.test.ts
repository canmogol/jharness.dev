// The layers of the engine's lock, each looked at by itself: an escape attempt fails while any one of them holds, so it doesn't
// say when another is lost.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Engine, PROFILES, type Options } from "../../src/engine/engine.ts";
import * as Seccomp from "../../src/engine/seccomp.ts";
import { ENGINE, files } from "../support/engine.ts";
import { until } from "../support/until.ts";

const LINUX = process.platform === "linux", X64 = process.arch === "x64";
const children = (pid: number): number[] => {
  try { return readdirSync(`/proc/${pid}/task`).flatMap(t => readFileSync(`/proc/${pid}/task/${t}/children`, "utf8").split(" ").filter(x => x.trim() !== "").map(Number)); }
  catch { return []; }
};
const below = (pid: number): number[] => children(pid).flatMap(p => [p, ...below(p)]);
const of = (pid: number, file: string): string => { try { return readFileSync(`/proc/${pid}/${file}`, "utf8"); } catch { return ""; } };
/** The engine's two filters come on top of those that this process runs under itself, such as a container's: with fewer it isn't locked yet. */
const FILTERS = Number(/^Seccomp_filters:\s+(\d+)/m.exec(of(process.pid, "status"))?.[1] ?? 0) + 2;
/** The locked process itself, not bubblewrap's two around it. */
const locked = (from = process.pid): number | undefined => below(from).find(p => of(p, "cmdline").startsWith("/engine\0") && !children(p).length);

describe.if(LINUX)("a running engine", () => {
  let engine: Engine | null = null;
  afterEach(() => { engine?.close(); engine = null; });
  /** An engine in the middle of a run, and its process. */
  async function running(o: Partial<Options> = {}): Promise<number> {
    engine = new Engine(PROFILES.main, { program: ENGINE, ...o });
    void engine.run("for (;;);", files);
    // The spare engine, which starts meanwhile, has its second filter later: the one that was seen is the one to look at.
    let pid = 0;
    await until("the locked process", () => of(pid = locked() ?? 0, "status").includes(`Seccomp_filters:\t${FILTERS}\n`));
    return pid;
  }
  const field = (pid: number, name: string): string => new RegExp(`^${name}:\\s*(.*)$`, "m").exec(of(pid, "status"))?.[1] ?? "";

  test("has no capabilities, can't gain any, and has both filters", async () => {
    const pid = await running({ cgroup: "none" });
    for (const set of ["CapInh", "CapPrm", "CapEff", "CapBnd", "CapAmb"]) expect([set, /^0+$/.test(field(pid, set))]).toEqual([set, true]);
    expect([field(pid, "NoNewPrivs"), field(pid, "Seccomp"), field(pid, "Seccomp_filters")]).toEqual(["1", "2", String(FILTERS)]);
  });
  // With 0 the kernel would still hand a crashed engine's memory to the system's crash reporter, and the host would wait for that.
  test("leaves no dump of a crash", async () => {
    const pid = await running({ cgroup: "none" });
    // Nobody can raise the limit it was started with; where that is 0 it stays.
    const core = (p: number): string[] => /^Max core file size\s+(\S+)\s+(\S+)/m.exec(of(p, "limits"))!.slice(1), least = core(process.pid)[1] === "0" ? "0" : "1";
    expect(core(pid)).toEqual([least, least]);
  });
  test("starts where core dumps are off, or CPU time is short, for all that a user starts", () => {
    const code = `import { Engine, PROFILES } from ${JSON.stringify(import.meta.dir + "/../../src/engine/engine.ts")};
      const e = new Engine(PROFILES.main, { program: ${JSON.stringify(ENGINE)}, cgroup: "none", spare: false }), r = await e.run("6 * 7", () => "{}"); console.log(r.status, r.value, r.error); process.exit();`;
    for (const limits of ["-c 0", "-t 20"])
      expect(Bun.spawnSync(["/bin/bash", "-c", `ulimit ${limits}; exec "$@"`, "bash", process.execPath, "-e", code], { env: {} }).stdout.toString().trim(), limits).toBe("ok 42");
  });
  test("shares no namespace with the host, nor its session and environment", async () => {
    const pid = await running({ cgroup: "none" }), session = (p: number): string => of(p, "stat").replace(/^.*\) /s, "").split(" ")[3]!;
    for (const ns of ["user", "mnt", "pid", "net", "ipc", "uts"])
      expect([ns, readlinkSync(`/proc/${pid}/ns/${ns}`) !== readlinkSync("/proc/self/ns/" + ns)]).toEqual([ns, true]);
    expect(session(pid)).not.toBe(session(process.pid));
    expect(of(pid, "environ").split("\0").filter(v => v !== "" && !/^(BUN_JSC_|PWD=)/.test(v))).toEqual([]);
    expect(of(pid, "net/dev").split("\n").slice(2).filter(l => l !== "").map(l => l.split(":")[0]!.trim())).toEqual(["lo"]);
  });
  test("sees nothing of the disk but itself and its libraries", async () => {
    const pid = await running({ cgroup: "none" });
    const shown = of(pid, "mountinfo").trim().split("\n").map(l => l.split(" ")).map(f => ({ at: f[4]!, how: f[5]! }));
    expect(shown.filter(m => m.at !== "/" && m.at !== "/engine" && !/^\/(usr\/)?lib(64)?\/[^ ]*\.so[.\d]*$/.test(m.at))).toEqual([]);
    expect(shown.filter(m => m.at !== "/" && !m.how.split(",").includes("ro"))).toEqual([]);
  });
  test("has a memory and a task limit from the system", async () => {
    const pid = await running(), group = /^0::(.*)$/m.exec(of(pid, "cgroup"))![1]!, limit = (name: string): string => readFileSync(`/sys/fs/cgroup${group}/${name}`, "utf8").trim();
    // Without systemd for this user the engine watches itself, and says so.
    if (!group.endsWith(".scope") || group === /^0::(.*)$/m.exec(of(process.pid, "cgroup"))![1]) return;
    expect([limit("memory.max"), limit("memory.swap.max"), limit("pids.max")]).toEqual([String(PROFILES.main.memory), "0", "64"]);
  });
  // Each in a host of its own: what it finds out about systemd holds for the whole program.
  describe("where the system lacks something for the hard memory limit", () => {
    const at = mkdtempSync(join(tmpdir(), "jharness-test-lock-"));
    afterAll(() => { rmSync(at, { recursive: true, force: true }); });
    /** What the first run gives, with no process started ahead of it, and how often the user is told. */
    async function first(options: string, env: Record<string, string> = {}): Promise<unknown> {
      const session = Object.fromEntries(["XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"].flatMap(k => process.env[k] ? [[k, process.env[k]!]] : []));
      const host = Bun.spawn([process.execPath, "-e", `
        const { Engine, noScope, PROFILES } = await import(${JSON.stringify(import.meta.dir + "/../../src/engine/engine.ts")}), notices = [];
        const { limitNow } = await import(${JSON.stringify(import.meta.dir + "/../../src/events/memorylimit.ts")});
        const e = new Engine(PROFILES.main, { program: ${JSON.stringify(ENGINE)}, spare: false, onNotice: n => { notices.push(n === noScope(limitNow())); }, ${options} });
        const runs = [await e.run("1 + 1", () => "{}"), await e.run("2 + 2", () => "{}")];
        e.close();
        console.log(JSON.stringify([...runs.map(r => r.value ?? r.status), notices]));`], { env: { PATH: "/usr/bin:/bin", ...session, ...env }, stdin: "ignore", stdout: "pipe", stderr: "inherit" });
      return JSON.parse(await new Response(host.stdout).text());
    }
    test("systemd-run is missing", async () => { expect(await first('scopeProgram: "no-systemd-run"')).toEqual(["2", "4", [true]]); });
    test("systemd-run can't be started", async () => {
      const broken = join(at, "systemd-run");
      writeFileSync(broken, "\x7fELF and nothing that follows", { mode: 0o755 });
      expect(await first(`scopeProgram: ${JSON.stringify(broken)}`)).toEqual(["2", "4", [true]]);
    });
    test("the session's folder is gone", async () => {
      expect(await first('cgroup: "none"', { XDG_RUNTIME_DIR: join(at, "gone") })).toEqual(["2", "4", []]);
    });
  });
  // Nobody is left to stop it then, and a script that is busy doesn't notice.
  test("ends when the host is killed", async () => {
    const host = Bun.spawn([process.execPath, "-e", `
      const { Engine, PROFILES } = await import(${JSON.stringify(import.meta.dir + "/../../src/engine/engine.ts")});
      void new Engine({ ...PROFILES.main, cpuMs: 60000, wallMs: 60000 }, { program: ${JSON.stringify(ENGINE)}, cgroup: "none" }).run("for (;;);", () => "{}");
      setInterval(() => {}, 1000);`], { env: { PATH: "/usr/bin:/bin" }, stdin: "ignore", stdout: "ignore", stderr: "inherit" });
    try {
      await until("the locked process", () => of(locked(host.pid) ?? 0, "status").includes(`Seccomp_filters:\t${FILTERS}\n`));
      const all = below(host.pid);
      expect(all.length).toBeGreaterThanOrEqual(3);
      host.kill("SIGKILL");
      await until("the engine's end", () => all.every(p => !/^State:\t[^Z]/m.test(of(p, "status"))), 5000);
    } finally { host.kill("SIGKILL"); }
  });
});

describe.if(LINUX)("the system call filters", () => {
  const ALLOW = 0x7fff0000, KILL = 0x80000000, EPERM = 0x00050001, ENOSYS = 0x00050026, ARCH = X64 ? 0xc000003e : 0xc00000b7, ME = 4242;
  const NR = X64 ? { read: 0, socket: 41, connect: 42, clone: 56, fork: 57, vfork: 58, execve: 59, kill: 62, ptrace: 101, prctl: 157, tkill: 200, tgkill: 234, openat: 257, unshare: 272, bpf: 321, clone3: 435, io_uring_setup: 425 }
    : { read: 63, socket: 198, connect: 203, clone: 220, execve: 221, kill: 129, ptrace: 117, prctl: 167, tkill: 130, tgkill: 131, openat: 56, unshare: 97, bpf: 280, clone3: 435, io_uring_setup: 425 };
  /** What the kernel would answer: the few instructions of BPF that the filters use. */
  function judge(filter: Uint8Array, call: number, args: number[] = [], arch = ARCH): number {
    const p = new DataView(filter.buffer), data = new DataView(new ArrayBuffer(64));
    data.setUint32(0, call >>> 0, true);
    data.setUint32(4, arch, true);
    args.forEach((a, i) => data.setBigUint64(16 + 8 * i, BigInt.asUintN(64, BigInt(a)), true));
    for (let pc = 0, a = 0; ; pc++) {
      const code = p.getUint16(8 * pc, true), jt = p.getUint8(8 * pc + 2), jf = p.getUint8(8 * pc + 3), k = p.getUint32(8 * pc + 4, true);
      if (code === 0x20) a = data.getUint32(k, true);
      else if (code === 0x15) pc += a === k ? jt : jf;
      else if (code === 0x45) pc += (a & k) !== 0 ? jt : jf;
      else if (code === 0x06) return k;
      else throw new Error("instruction " + code.toString(16));
    }
  }
  const inner = Seccomp.inner(ME), outer = Seccomp.outer(), THREAD = 0x3d0f00;
  test("nothing passes under another architecture's numbers", () => {
    for (const f of [inner, outer]) for (const arch of [0x40000003, 0x40000028, X64 ? 0xc00000b7 : 0xc000003e]) for (let nr = 0; nr < 500; nr++) expect(judge(f, nr, [], arch)).toBe(KILL);
    if (X64) for (const f of [inner, outer]) for (let nr = 0; nr < 600; nr++) expect(judge(f, 0x40000000 + nr)).toBe(EPERM);
  });
  test("clone makes threads only, in no new namespace", () => {
    for (const f of [inner, outer]) {
      expect(judge(f, NR.clone, [THREAD])).toBe(ALLOW);
      expect(judge(f, NR.clone, [17])).toBe(EPERM);
      // CLONE_NEWTIME, NEWNS, NEWCGROUP, NEWUTS, NEWIPC, NEWUSER, NEWPID and NEWNET
      for (const ns of [0x80, 0x20000, 0x2000000, 0x4000000, 0x8000000, 0x10000000, 0x20000000, 0x40000000]) expect([ns, judge(f, NR.clone, [THREAD | ns])]).toEqual([ns, EPERM]);
      expect(judge(f, NR.clone3)).toBe(ENOSYS);
    }
  });
  test("once agent code runs, signals go to the process itself and prctl gives names only", () => {
    expect([judge(inner, NR.tgkill, [ME, 1, 10]), judge(inner, NR.tgkill, [ME + 1, 1, 10]), judge(inner, NR.tgkill, [1, 1, 9])]).toEqual([ALLOW, EPERM, EPERM]);
    for (let option = 0; option < 80; option++) expect([option, judge(inner, NR.prctl, [option])]).toEqual([option, option === 15 ? ALLOW : EPERM]);
    expect(judge(inner, NR.prctl, [0x53564d41])).toBe(ALLOW);
  });
  test("no filter lets through what makes a socket, a process or a trace, and the inner one opens and starts nothing", () => {
    expect(judge(inner, NR.read)).toBe(ALLOW);
    const { read: _r, clone: _c, clone3: _3, tgkill: _t, prctl: _p, openat, execve, ...never } = NR;
    for (const [name, nr] of Object.entries(never)) for (const f of [inner, outer]) expect([name, judge(f, nr, [ME])]).toEqual([name, EPERM]);
    expect([judge(inner, openat), judge(inner, execve)]).toEqual([EPERM, EPERM]);
  });
});
