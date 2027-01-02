// Spec 247: in a container that refuses a new /proc, a child gets the container's own. What it finds there, and that nothing changes where a new one is
// allowed. The tests make detection believe that a new one is refused, so that they run on any Linux; in a container it is.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import type { Event } from "../../src/events/bus.ts";
import { BWRAP, bubblewrapArgs, emptyFile } from "../../src/process/bubblewrap.ts";
import { ChildSandbox, newProcForTests, refusesProc } from "../../src/process/childsandbox.ts";
import { inFirstNamespace } from "../../src/events/pidnamespace.ts";
import { procIsOurs } from "../../src/process/confined.ts";
import { Executable } from "../../src/process/executables.ts";
import { userHomeForTests } from "../../src/process/hostpaths.ts";
import { HostSockets } from "../../src/process/hostsockets.ts";
import { grants, ProxyRoute } from "../../src/process/policy.ts";
import { RootAllowlist } from "../../src/process/rootallowlist.ts";
import { Receipt } from "../../src/process/receipt.ts";
import { Child, descendants, listed, listedForTests, stillRuns, TOO_SLOW, type ProcessRunner } from "../../src/process/runner.ts";
import { above, alsoAboveForTests, CHURN, lostCover, procArgs, STARTS } from "../../src/process/sharedproc.ts";
import { cleanUp, file } from "../support/help.ts";
import { box, LINUX, output, policyOf, PYTHON, runner, sandbox, script, type Box } from "../support/sandbox.ts";
import { until } from "../support/until.ts";

afterEach(cleanUp);
setDefaultTimeout(60_000);
let b: Box;
beforeEach(() => { b = box(); });
afterEach(() => { newProcForTests(null); userHomeForTests(null); alsoAboveForTests(() => []); });

/** Whether this machine, or the container this runs in, lets bubblewrap mount a new /proc. */
const NEW = LINUX && Bun.spawnSync([BWRAP, "--unshare-all", "--ro-bind", "/", "/", "--proc", "/proc", "/usr/bin/true"], { stderr: "ignore" }).exitCode === 0;
const PROMPT = "MADE-UP-PROMPT-247";

test("where a new /proc is allowed, a child's arguments are what they were, to the last one", () => {
  file(b.home + "/.netrc", "x");
  file(b.ws + "/.env", "x");
  userHomeForTests(b.home);
  const root = new RootAllowlist(["/usr", b.home], new Map([["/bin", "usr/bin"]])), route = new ProxyRoute(4321, b.tmp + "/net/proxy.sock", "u", "p"),
    a = bubblewrapArgs(policyOf(b, [], { readable: [b.home] }), b.ws, grants({ network: true }), route, { root, sockets: HostSockets.NONE, socketFolders: [] });
  const names = [[emptyFile(b.home + "/.jharness"), "EMPTY"], [b.ws, "WS"], [b.childTmp, "TMP"], [b.home, "HOME"], [b.tmp, "BOX"]] as const;
  // Written down from the code before the spec.
  expect(a.map(x => names.reduce((s, [from, to]) => s.replaceAll(from, to), x)).join(" ")).toBe("/usr/bin/bwrap --die-with-parent --new-session --unshare-all"
    + " --ro-bind /usr /usr --ro-bind HOME HOME --symlink usr/bin /bin --ro-bind /sys /sys --dev /dev --proc /proc --tmpfs /tmp --bind WS WS"
    + " --ro-bind WS/.jharness WS/.jharness --bind TMP TMP --ro-bind BOX/net BOX/net --bind BOX/net/proxy.sock BOX/net/proxy.sock --tmpfs BOX/net/callers"
    + " --tmpfs HOME/.jharness --ro-bind EMPTY HOME/.netrc --ro-bind EMPTY WS/.env --remount-ro HOME/.jharness --remount-ro / --chdir WS");
});

test("only bubblewrap's own word on /proc counts as a refusal of a new one", () => {
  const at = (exitCode: number, output: string): boolean => refusesProc({ exitCode, output });
  expect(at(1, "bwrap: Can't mount proc on /newroot/proc: Operation not permitted\n")).toBeTrue();
  expect(at(1, "bwrap: Can't mount proc on /newroot/proc: Permission denied\n")).toBeTrue();
  expect(at(0, "bwrap: Can't mount proc on /newroot/proc: Operation not permitted\n"), "it started").toBeFalse();
  expect(at(-1, "timed out"), "a busy machine").toBeFalse();
  expect(at(1, "bwrap: Creating new namespace failed: Resource temporarily unavailable")).toBeFalse();
});

describe.if(LINUX)("which /proc", () => {
  test("is new where that is allowed, and the container's own elsewhere", async () => {
    const s = await sandbox(policyOf(b)), argv = s.wrap(["/usr/bin/true"], b.ws).join(" ");
    expect(s.proc).toBe(NEW ? "new" : "shared");
    expect(argv.includes(" --proc /proc ")).toBe(NEW);
    expect(argv.includes(" --ro-bind /proc /proc ")).toBe(!NEW);
    expect(argv.includes("/proc/")).toBe(!NEW);
  });
  test("what is above JHarness is covered up to process 1", async () => {
    newProcForTests(false);
    const s = await sandbox(policyOf(b)), argv = s.wrap(["/usr/bin/true"], b.ws), at = argv.indexOf("/proc");
    expect(s.proc).toBe("shared");
    expect(argv).not.toContain("--proc");
    expect(argv.slice(at - 1, at + 2)).toEqual(["--ro-bind", "/proc", "/proc"]);
    for (const p of new Set([process.pid, process.ppid, 1])) {
      const cover = argv.indexOf("/proc/" + p);
      expect(argv.slice(cover - 1, cover + 3), String(p)).toEqual(["--tmpfs", "/proc/" + p, "--remount-ro", "/proc/" + p]);
      expect(cover).toBeGreaterThan(at);
    }
  });
  test("the network's route and the callers keep it", async () => {
    newProcForTests(false);
    const s = (await sandbox(policyOf(b))).withProxy(new ProxyRoute(4321, b.tmp + "/net/proxy.sock", "u", "p"), ["bridge"]).withCallers(c => c);
    expect(s.proc).toBe("shared");
  });
});

describe.if(LINUX)("a shared /proc", () => {
  let s: ChildSandbox;
  beforeEach(async () => { newProcForTests(false); s = await sandbox(policyOf(b)); });

  test("programs find themselves in it", async () => {
    const o = await output(s, ["cat /proc/self/cmdline | tr '\\0' ' '", "echo; ls /proc/self/fd > /dev/null && echo fds", "grep -c processor /proc/cpuinfo",
      "echo x > /dev/stderr", "cat <(echo substitution)", `git init -q . && echo git`, `${PYTHON} -c 'import os; print(os.path.samefile("/proc/self/cwd", "."))'`]);
    for (const w of ["cat /proc/self/cmdline", "fds", "x", "substitution", "git", "True"]) expect(o).toContain(w);
  });

  test("nothing in it can be written", async () => {
    const o = await output(s, ["for f in self/comm self/oom_score_adj sys/kernel/core_pattern sysrq-trigger; do (echo x > /proc/$f) 2>/dev/null && echo WROTE $f; done",
      "mkdir /proc/x 2>/dev/null && echo WROTE; echo end"]);
    expect(o).toBe("end\n");
  });

  test("a child finds nothing under JHarness's entry or those above it, and can't take the covers off", async () => {
    const { processes, threads } = above(), covered = [...processes, ...threads], o = await output(s, `${PYTHON} -I - ${covered.join(" ")} <<'P'
import ctypes, os, sys
libc = ctypes.CDLL(None, use_errno=True)
def tries(name, f):
    if f() == 0: print('WORKED', name)
def empty(when, root='/proc'):
    for p in sys.argv[1:]:
        try: found = os.listdir(root + '/' + p)
        except PermissionError: found = []
        except OSError: continue
        if found: print('FOUND', when, root, p, found[:3])
        elif root == '/proc': print('covered', p)
empty('at first')
P = ['/proc/' + p for p in sys.argv[1:]] + ['/proc']
def all_ways(who):
    for p in P:
        for flags in (0, 2, 8): tries(f'{who} umount {flags} {p}', lambda: libc.umount2(p.encode(), flags))
        tries(f'{who} remount {p}', lambda: libc.mount(None, p.encode(), None, 32, None))
        tries(f'{who} remount bind {p}', lambda: libc.mount(None, p.encode(), None, 32 | 4096, None))
        os.makedirs('/tmp/to', exist_ok=True)
        tries(f'{who} move {p}', lambda: libc.mount(p.encode(), b'/tmp/to', None, 8192, None))
    tries(f'{who} bind', lambda: libc.mount(b'/proc', b'/tmp/to', None, 4096, None))
    empty(who + ' bind', '/tmp/to')
    libc.mount(b'/proc', b'/tmp/to', None, 4096 | 16384, None)
    empty(who + ' recursive bind', '/tmp/to')
    for p in sys.argv[1:]: tries(f'{who} umount in the copy', lambda: libc.umount2(('/tmp/to/' + p).encode(), 2))
    empty(who + ' the copy uncovered', '/tmp/to')
all_ways('as it is')
if libc.unshare(0x10000000 | 0x20000) == 0: print('namespace of its own')
all_ways('in a namespace')
if libc.mount(b'p', b'/proc', b'proc', 0, None) != 0: empty('at last')
P`);
    expect(o).not.toMatch(/WORKED|FOUND/);
    // Under the profiles of a container it got one to try in. A computer may refuse that, and so does the profile of Ubuntu's for bubblewrap, stacked in a pod.
    if (!NEW && !readFileSync("/proc/self/attr/current", "latin1").includes("//&")) expect(o).toContain("namespace of its own");
    for (const p of covered.filter(p => existsSync("/proc/" + p))) expect(o).toContain("covered " + p);
  });

  test("of the other processes it reads the command line, and no environment, memory, file or folder", async () => {
    const p = Bun.spawn(["/bin/sh", "-c", "read x; exit 0", "OTHERS-ARGUMENT"], { cwd: b.outside, env: { JH_TEST_KEY: "OTHERS-SECRET" }, stdio: ["pipe", "ignore", "ignore"] });
    try {
      file(b.outside + "/near.txt", "OTHERS-FILE");
      const read = `for f in cmdline environ mem maps auxv io cwd/near.txt root${b.outside}/near.txt task/${p.pid}/environ; do head -c 200 /proc/${p.pid}/$f 2>/dev/null | tr '\\0' ' '; done
ls -l /proc/${p.pid}/fd /proc/${p.pid}/exe /proc/${p.pid}/ns 2>/dev/null | grep -e '->'; kill -9 ${p.pid} 2>/dev/null && echo KILLED; true`;
      expect(Bun.spawnSync(["/bin/bash", "-c", read.replace(/kill .*/, "")]).stdout.toString(), "outside it is there to read").toMatch(/OTHERS-SECRET[^]*OTHERS-FILE/);
      const o = await output(s, read);
      expect(o).toContain("OTHERS-ARGUMENT"); // Q-4: what the user accepted
      expect(o).not.toMatch(/OTHERS-SECRET|OTHERS-FILE|KILLED|->/);
      process.kill(p.pid, 0);
    } finally { p.kill("SIGKILL"); await p.exited; }
  });
});

// A process above JHarness with threads of its own, JHarness's own arguments, and what each shows by the numbers of its threads: /proc/NUMBER is there for a
// thread too, though no listing names it, and a cover on the process's entry doesn't reach it.
describe.if(LINUX)("the prompt", () => {
  /** Runs sharedproc.probe.ts below a shell and a program with threads, each with the prompt in its arguments. */
  const CHURN = "import subprocess, sys, threading, time\nstop = []\ndef more():\n  while not stop:\n    threading.Thread(target=time.sleep, args=(0.02,)).start(); time.sleep(0.0025)\n"
    + "threading.Thread(target=more, daemon=True).start()\nr = subprocess.run(sys.argv[2:]); stop.append(1); sys.exit(r.returncode)";
  const started = (mode: string, launcher = [PYTHON, "-c", "import subprocess, sys, threading, time\nfor i in range(3): threading.Thread(target=time.sleep, args=(60,), daemon=True).start()\nsys.exit(subprocess.run(sys.argv[2:]).returncode)", PROMPT]) =>
    Bun.spawn(["/bin/bash", "-c", '"${@:2}"; exit $?', "bash", PROMPT, ...launcher, process.execPath, import.meta.dir + "/sharedproc.probe.ts", mode, b.ws, b.childTmp, b.home, PROMPT],
      { env: { PATH: process.env["PATH"], HOME: b.home }, stdio: ["ignore", "pipe", "inherit"] });
  test("stays hidden from a child, also by the numbers of threads, and of those that start later", async () => {
    const p = started("look"), said = await new Response(p.stdout).text();
    expect(await p.exited).toBe(0);
    const { seen, threads, numbers, control } = JSON.parse(said) as { seen: string; threads: number; numbers: number; control: string };
    expect(control, "before the sandbox is there").toContain(PROMPT);
    expect(threads, "JHarness has some, and a later one").toBeGreaterThan(1);
    expect(numbers).toBeGreaterThan(threads + 3);
    expect(seen).toContain("looked at " + numbers);
    expect(seen).not.toContain(PROMPT);
  });
  test("a process above that ends just before a start costs one more try, and nothing else", async () => {
    const p = started("orphan", []), said = await new Response(p.stdout).text();
    expect(JSON.parse(said)).toEqual({ exitCode: 0, output: "ran\n", starts: 2, failed: expect.stringMatching(/^bwrap: Can't .*\/proc\/\d+: No such file/) });
  });
  // rg says "no matches" with the exit code that bubblewrap gives when it can't start it.
  test("a start that never happens is no result, for no way to start a program", async () => {
    const p = started("lost", []), said = await new Response(p.stdout).text();
    const no = expect.stringMatching(/^cannot run \w+: a program above JHarness/);
    expect(JSON.parse(said)).toEqual({ run: no, filtered: no, separate: no, server: no, background: no, search: no, fed: 0, left: 0, exits: 0 });
  });
  test("threads that come and go above JHarness stop nothing", async () => {
    const p = started("churn", [PYTHON, "-c", CHURN, PROMPT]), said = await new Response(p.stdout).text();
    expect(JSON.parse(said)).toEqual({ available: 5, found: 60 });
  }, 120_000);
});

test("a thread's cover may be skipped only where the system has what it is made from", () => {
  const proc = { processes: ["7"], threads: ["8"] }, start = ["--ro-bind", "/proc", "/proc", "--tmpfs", "/proc/7", "--remount-ro", "/proc/7"];
  expect(procArgs(proc, true)).toEqual([...start, "--ro-bind-try", "/proc/8/map_files", "/proc/8"]);
  expect(procArgs(proc, false), "else it would always be").toEqual([...start, "--tmpfs", "/proc/8", "--remount-ro", "/proc/8"]);
});
test("which cover a start was lost at is read from bubblewrap's message", () => {
  expect(lostCover(["12"], "bwrap: Can't mkdir /proc/12: No such file or directory\n")).toBeTrue();
  expect(lostCover(["12"], "bwrap: Can't create file /proc/12: No such file or directory\n"), "0.12's").toBeTrue();
  expect(lostCover(["12"], "bwrap: Can't bind mount /oldroot/proc/12/map_files on /newroot/proc/12: Unable to remount destination")).toBeTrue();
  expect(lostCover(["1", "2"], "bwrap: Can't mkdir /proc/12: No such file or directory\n"), "not one of the covers").toBeFalse();
  expect(lostCover(["12"], "bwrap: No permissions to create a new namespace")).toBeFalse();
});

describe.if(LINUX)("a receipt", () => {
  /** bubblewrap with the receipt's step after `before`, as in a child's arguments. */
  function started(r: Receipt, program: readonly string[], before: readonly string[] = [], pipeStdin = false): Child {
    const c = new Child([BWRAP, "--unshare-all", "--die-with-parent", "--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin", "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64",
      "/lib64", "--dev", "/dev", "--ro-bind", "/proc", "/proc", ...before, ...r.args(3), "--tmpfs", "/tmp", "--", ...program], { cwd: "/", env: {}, pipeStdin, merge: true, descriptors: [r.theirs] });
    r.given();
    return c;
  }
  const yes = (): boolean => true;
  test("tells a program that ran from one that never did, whatever it says", async () => {
    for (const [program, before, says] of [
      [["/bin/true"], [], null], [["/bin/sleep", "60"], [], null], [["/bin/bash", "-c", "sleep 60 & exit 1"], [], null],
      [["/bin/bash", "-c", "echo \"bwrap: Can't mkdir /proc/1\"; exit 1"], [], null], [["/bin/true"], ["--tmpfs", "/proc/4194999"], /^bwrap: Can't .*\/proc\/4194999: No such file/],
    ] as const) {
      using r = new Receipt();
      const c = started(r, program, before), said = await c.notStarted(r, yes);
      if (says === null) expect(said, program.join(" ")).toBeNull(); else expect(said).toMatch(says);
      await c.killTree(true);
      c.drop();
    }
  });
  test("a start that is killed didn't happen, and one that nobody wants is left to whoever called it off", async () => {
    using r = new Receipt(), q = new Receipt();
    // Both wait at the step before, for the end of an input that stays open: otherwise they may be past their receipts when they are killed or asked.
    const held = (x: Receipt): Child => started(x, ["/bin/sleep", "60"], ["--file", "0", "/tmp/.held"], true), killed = held(r), unwanted = held(q);
    let asked = 0;
    try {
      await Bun.sleep(100);
      expect([r.state, q.state]).toEqual(["waiting", "waiting"]);
      await killed.killTree(true);
      expect(await killed.notStarted(r, yes)).toBe("bubblewrap ended");
      expect(await unwanted.notStarted(q, () => { asked++; return false; })).toBeNull();
      expect(asked).toBe(1);
      expect(unwanted.alive).toBeTrue();
    } finally {
      for (const c of [killed, unwanted]) {
        await c.killTree(true);
        await c.stdin!.end();
        c.drop();
      }
    }
  });
  test("is too late when nobody takes it", async () => {
    using r = new Receipt();
    const c = new Child(["/bin/sleep", "60"], { cwd: "/", env: {}, merge: true, descriptors: [r.theirs] });
    r.given();
    expect(await c.notStarted(r, yes, 100)).toBe(TOO_SLOW);
    expect(c.alive).toBeFalse();
    c.drop();
  });
  // bubblewrap may be about to start the sandbox's first process just then, and that would go on alone.
  test("takes along what it starts only when its time is over", async () => {
    using r = new Receipt();
    const c = new Child(["/bin/bash", "-c", "sleep 60 & while :; do wait; done"], { cwd: "/", env: {}, merge: true, descriptors: [r.theirs] });
    r.given();
    await until("the sleep", () => descendants(c.pid).length === 1);
    const [sleep] = descendants(c.pid);
    let looks = 0;
    // As if it came after the first look.
    listedForTests(() => listed().filter(p => p.pid !== sleep!.pid || looks++ > 0));
    try {
      expect(await c.notStarted(r, yes, 0)).toBe(TOO_SLOW);
      listedForTests(null);
      await until("its end", () => !stillRuns(sleep!));
    } finally {
      listedForTests(null);
      if (stillRuns(sleep!)) process.kill(sleep!.pid, "SIGKILL");
      c.drop();
    }
  });
  test("leaves no descriptor behind, in JHarness or in the program", async () => {
    newProcForTests(false);
    const s = await sandbox(policyOf(b)), sockets = (): number => readdirSync("/proc/self/fd").filter(n => { try { return readlinkSync("/proc/self/fd/" + n).startsWith("socket:"); } catch { return false; } }).length;
    expect(await output(s, "ls -A /tmp | grep -v bjh; for f in 0 1 2 3 4 5 6 7 8 9; do [ -e /dev/fd/$f ] && echo open-$f; done")).toBe("open-0\nopen-1\nopen-2\n");
    const before = sockets();
    for (let i = 0; i < 5; i++) await output(s, "true");
    expect(sockets()).toBe(before);
  });
});

describe.if(LINUX)("a program that is quick", () => {
  /** A runner whose thread is held for longer than the program takes, right after each start. */
  async function held(): Promise<ProcessRunner> {
    newProcForTests(false);
    const r = runner(await sandbox(policyOf(b)));
    r.beforeStart = () => { setTimeout(() => Bun.sleepSync(150), 0); };
    return r;
  }
  test("isn't lost", async () => {
    const r = await held(), exe = new Executable("echo", "/usr/bin/echo");
    for (let i = 0; i < 3; i++) {
      expect(await r.run(exe, ["quick"], b.ws, 20_000)).toMatchObject({ exitCode: 0, output: "quick\n" });
      expect((await r.runSeparate(exe, ["quick"], b.ws, 20_000)).stdout.toString()).toBe("quick\n");
      const live = await r.start(exe, ["quick"], b.ws);
      expect(await new Response(live.stdout).text()).toBe("quick\n");
      await live.close();
      const back = await r.startBackground("p1", exe, ["quick"], b.ws, { keepChars: 100 });
      await back.ended;
      expect([back.exitCode, back.tail(100)]).toEqual([0, "quick\n"]);
    }
  });
  // It would be run again, and the log would say each time that it never started.
  test("runs once, though it ends as bubblewrap does at a lost cover", async () => {
    const r = await held(), x = script(b.ws, "echo run >> runs; echo \"bwrap: Can't mkdir /proc/1: No such file or directory\"; exit 1");
    expect(await r.run(x, [], b.ws, 20_000)).toMatchObject({ exitCode: 1, output: "bwrap: Can't mkdir /proc/1: No such file or directory\n" });
    expect(readFileSync(b.ws + "/runs", "utf8")).toBe("run\n");
  });
});

describe.if(LINUX)("which machine", () => {
  // A systemd service with ProtectKernelTunables=yes refuses a new /proc too; there the machine's has every user's command lines.
  test("never shares the machine's own /proc", async () => {
    newProcForTests(false, false);
    const s = await ChildSandbox.detect(policyOf(b));
    expect(s.available).toBeFalse();
    expect(s.proc).toBe("new");
    expect(s.reason).toContain("can't mount a /proc of its own");
    expect(s.reason).toContain("ProtectKernelTunables");
    expect(s.reason).toContain("--pid=host");
    expect(s.reason).not.toMatch(/apparmor_restrict_unprivileged_userns|containers\.md/);
  });
  // docker run -v /proc:/proc, or a process namespace without a mount of its own: the covers would lie on other processes' numbers.
  test("nor one that is another process namespace's", async () => {
    newProcForTests(false, true, false);
    const s = await ChildSandbox.detect(policyOf(b));
    expect(s.available).toBeFalse();
    expect(s.reason).toContain("/proc here is another process namespace's");
    expect(s.reason).toContain("-v /proc:/proc");
  });
  // unshare --pid without --mount-proc: a stop would look for the program's processes under numbers that are others'.
  test("nothing runs beside one, even where a new one can be mounted", async () => {
    newProcForTests(true, true, false);
    const s = await ChildSandbox.detect(policyOf(b));
    expect([s.available, s.reason]).toEqual([false, expect.stringContaining("/proc here is another process namespace's")]);
  });
  test("whose /proc it is shows in the numbers it has for JHarness", () => {
    expect(procIsOurs()).toBeTrue();
    const code = `import { procIsOurs } from ${JSON.stringify(import.meta.dir + "/../../src/process/confined.ts")}; console.log(procIsOurs());`;
    const r = Bun.spawnSync([BWRAP, "--unshare-pid", "--dev-bind", "/", "/", process.execPath, "-e", code], { env: {}, stderr: "pipe" });
    expect(r.stdout.toString() + r.stderr.toString()).toBe("false\n");
  });
  // The first start is for whether anything runs, the second for whether a write outside is refused: one that never tried refuses nothing.
  test("a sandbox whose second look never happened isn't there", async () => {
    newProcForTests(false);
    let looks = 0;
    alsoAboveForTests(() => looks++ === 0 ? [] : ["4194999"]);
    const s = await ChildSandbox.detect(policyOf(b));
    expect([s.available, s.reason]).toEqual([false, CHURN]);
    expect(looks).toBe(1 + STARTS);
  });
  test("the first process namespace is known by its number", () => {
    const first = readlinkSync("/proc/self/ns/pid") === "pid:[4026531836]";
    expect(inFirstNamespace()).toBe(first);
    // One below it is another.
    const code = `import { inFirstNamespace } from ${JSON.stringify(import.meta.dir + "/../../src/events/pidnamespace.ts")}; console.log(inFirstNamespace());`;
    const r = Bun.spawnSync([BWRAP, "--unshare-pid", "--dev-bind", "/", "/", process.execPath, "-e", code], { env: {}, stderr: "pipe" });
    expect(r.stdout.toString() + r.stderr.toString()).toBe("false\n");
  });
});

describe.if(LINUX)("a failed program", () => {
  test("isn't run again in a shared /proc", async () => {
    newProcForTests(false);
    const s = await sandbox(policyOf(b)), events: Event[] = [], x = script(b.ws, "echo run >> runs; exit 1");
    expect((await runner(s, events).run(x, [], b.ws, 20_000)).exitCode).toBe(1);
    expect(readFileSync(b.ws + "/runs", "utf8")).toBe("run\n");
    expect(events.map(e => e.type)).toEqual(["process.started", "process.completed"]);
  });
});
