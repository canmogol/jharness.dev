// What the sandbox is asked before anything runs in it, and what it refuses: every answer that isn't a clear yes leaves it unavailable, so that nothing runs.
// The answers that no healthy machine gives are made up here.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { inFirstNamespace } from "../../src/events/pidnamespace.ts";
import * as RealPath from "../../src/events/realpath.ts";
import { checked, stillChecked } from "../../src/process/checked.ts";
import { bubblewrapForTests, ChildSandbox, newProcForTests, volumeType } from "../../src/process/childsandbox.ts";
import { confined, confinedForTests, heldBack, procIsOurs } from "../../src/process/confined.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { grants, NO_GRANTS, ProxyRoute, type Policy } from "../../src/process/policy.ts";
import { probe } from "../../src/process/runner.ts";
import { Caller } from "../../src/security/permissions.ts";
import { cleanUp, dir, file, link } from "../support/help.ts";
import { box, failure, LINUX, MAC, policyOf, sandbox, type Box } from "../support/sandbox.ts";

setDefaultTimeout(30_000);
let b: Box, p: Policy;
beforeEach(() => { b = box(); p = policyOf(b); });
afterEach(() => { newProcForTests(null); confinedForTests(undefined); bubblewrapForTests(); cleanUp(); });
type Run = typeof probe;
const detect = (run?: Run): Promise<ChildSandbox> => ChildSandbox.detect(p, undefined, run);
const isWrite = (argv: readonly string[]): boolean => argv.at(-2) === "/usr/bin/touch";
const says = (exitCode: number, output: string): Run => async (...a) => { a[5]?.(); return { exitCode, output }; };

describe("a sandbox is there only when it has shown it", () => {
  test("no folder, no sandbox; and one that can't be named says so", async () => {
    await expect(ChildSandbox.detect({ ...p, tmp: b.tmp + "/gone" })).rejects.toThrow("sandbox folders must exist: ");
    RealPath.forTests({ top: "/", volume: "/no-volume", same: () => false, key: () => null });
    try {
      for (const more of [{ workspace: "/.vol/16777220/2" }, { hidden: ["/.vol/16777220/2"] }]) {
        const s = await ChildSandbox.detect({ ...p, ...more });
        expect([s.available, s.reason]).toEqual([false, expect.stringContaining("/.vol/16777220/2 starts with a name macOS keeps for itself")]);
      }
    } finally { RealPath.forTests(null); }
  });

  test("nor without the system's own program for it", async () => {
    expect((await ChildSandbox.detect(p, "darwin")).reason).toBe(MAC ? null : "/usr/bin/sandbox-exec is missing");
    const real = fs.accessSync, access = spyOn(fs, "accessSync").mockImplementation((f, mode) => { if (/bwrap|sandbox-exec/.test(String(f))) throw new Error("ENOENT"); real(f, mode); });
    try { expect((await detect()).reason).toMatch(MAC ? /sandbox-exec is missing$/ : /^bubblewrap is not installed; install it/); } finally { access.mockRestore(); }
  });

  // Seatbelt goes by names. Here nothing answers as it should, which is no proof that a rule holds.
  test.if(LINUX)("nor where a rule isn't known to keep a process out of a folder by its path", async () => {
    const real = fs.accessSync, access = spyOn(fs, "accessSync").mockImplementation((f, mode) => { if (!String(f).includes("sandbox-exec")) real(f, mode); });
    try {
      // What isn't there is no question, nor what every program needs to start.
      for (const [hidden, first] of [[[b.home + "/.gone", "/usr"], b.ws], [[b.home + "/.gone", file(b.home + "/.npmrc")], b.home + "/.npmrc"]] as const)
        expect((await ChildSandbox.detect({ ...p, hidden }, "darwin")).reason).toBe(`seatbelt doesn't keep a process out of ${first} by that path; use another path to it`);
    } finally { access.mockRestore(); }
  });

  test("one that starts nothing, or lets a write through, isn't one", async () => {
    confinedForTests(null);
    const name = MAC ? "seatbelt" : "bubblewrap";
    expect((await detect(says(0, ""))).reason).toBe(name + " did not stop a write outside the workspace");
    for (const [n, shown] of [[300, "x".repeat(300)], [301, "x".repeat(300) + "…"]] as const) {
      const { reason } = await detect(says(7, ` ${"x".repeat(n)}\n`));
      // On Linux with the advice for a computer.
      expect(reason!.split(";")[0]).toBe(`${name} did not start a process (exit 7): ${shown}`);
      expect(reason!.includes("; bubblewrap needs unprivileged user namespaces")).toBe(!MAC);
    }
    expect((await detect(async argv => { if (isWrite(argv)) return { exitCode: 1, output: "" }; throw new OperationException("too many sockets"); })).reason).toBe("too many sockets");
    await expect(detect(async argv => { if (isWrite(argv)) return { exitCode: 1, output: "" }; throw new Error("a fault of ours"); })).rejects.toThrow("a fault of ours");
  });

  test.if(LINUX)("the project's folder is there before anything runs, so that nothing else can be put in its place", async () => {
    expect(fs.existsSync(b.ws + "/.jharness")).toBeFalse();
    expect((await detect()).available).toBeTrue();
    expect(fs.statSync(b.ws + "/.jharness").isDirectory()).toBeTrue();
  });

  // Spec 247: a container may refuse a new /proc. Its own is shared then, the machine's never.
  test.if(LINUX)("a refused /proc is shared in a container only", async () => {
    const refusing: Run = (argv, ...more) => argv.includes("--proc") ? says(1, "bwrap: Can't mount proc on /newroot/proc: Operation not permitted")(argv, ...more) : probe(argv, ...more);
    const s = await detect(refusing);
    if (inFirstNamespace()) expect(s.reason).toStartWith("bubblewrap can't mount a /proc of its own (bwrap: Can't mount proc on /newroot/proc: Operation not permitted), and JHarness doesn't show builds the machine's");
    else expect([s.reason, s.proc]).toEqual([null, "shared"]);
  });
});

// With a shared /proc bubblewrap has to get past the covers of what is above JHarness, and a check that never ran says nothing.
describe.if(LINUX)("a check with a shared /proc", () => {
  beforeEach(() => { newProcForTests(false); confinedForTests(null); });
  const lost = `bwrap: Can't mkdir /proc/${process.pid}: No such file or directory`;

  test("that is lost at a cover each time ends the tries, and says what does it", async () => {
    let runs = 0;
    const s = await detect((argv, ...more) => argv.includes("--tmpfs") && argv.includes("/proc/" + process.pid) ? (runs++, says(1, lost)(argv, ...more)) : probe(argv, ...more));
    expect(s.reason).toStartWith("a program above JHarness starts and ends processes or threads so fast");
    expect(runs, "six times each of the two checks").toBe(12);
  });
  test("that bubblewrap refused for another reason isn't tried again, and isn't taken for a refused write", async () => {
    const tries = new Map<boolean, number>(), odd = (which: boolean): Run => (argv, ...more) => {
      if (!argv.includes("/proc/" + process.pid)) return probe(argv, ...more);
      tries.set(isWrite(argv), (tries.get(isWrite(argv)) ?? 0) + 1);
      return isWrite(argv) === which ? says(1, "bwrap: out of room")(argv, ...more) : probe(argv, ...more);
    };
    for (const which of [true, false]) {
      tries.clear();
      expect((await detect(odd(which))).reason, `the write ${which}`).toStartWith("bubblewrap did not start a process (exit 1): bwrap: out of room");
      expect([...tries.values()]).toEqual([1, 1]);
    }
  });
  test("asks nothing of a bubblewrap that it may not have", async () => {
    const all: string[] = [];
    p = policyOf(b, [], { readable: [dir(b.base, "sdk")] });
    expect((await detect((argv, ...more) => { all.push(...argv); return probe(argv, ...more); })).proc).toBe("shared");
    expect([all.includes(b.base + "/sdk"), all.includes("--ro-bind-fd")]).toEqual([true, false]);
  });
});

describe("what it refuses to put together", () => {
  const refused = async (s: ChildSandbox, g = NO_GRANTS): Promise<string> => { const e = await failure(() => s.prepare(["/usr/bin/true"], b.ws, g, {})); expect(e).toBeInstanceOf(OperationException); return e.message; };
  const route = (): ProxyRoute => new ProxyRoute(4321, dir(b.tmp, "net") + "/proxy.sock", "jharness", "MAIN-PASSWORD");

  test("a run on a system without a sandbox, one with the network but no proxy, and one without its bridge", async () => {
    expect(await refused(await ChildSandbox.detect(p, "Plan 9"))).toBe("no OS sandbox for Plan 9; JHarness runs no processes here");
    const s = await sandbox(p);
    expect(await refused(s, grants({ network: true }))).toBe("this run needs the network, but the session has no egress proxy");
    if (LINUX) for (const g of [grants({ network: true }), grants({ checked: checked(b.ws, dir(b.ws, "sub"), "/usr/bin/true") })])
      expect(await refused(s.withProxy(route(), []), g)).toBe("this run needs the network, or a check of its folder, but there is no proxy bridge");
  });
  test("a caller gets its own password or none at all, never main's", async () => {
    const s = await sandbox(p), as = (x: ChildSandbox, c: string): unknown => Caller.as(c, () => { const r = x.route(); return r && [r.caller, r.password]; }), all = s.withCallers(c => "OF-" + c);
    expect([as(all, "main"), as(all, "plugin-x")]).toEqual([null, null]);
    const with1 = all.withProxy(route(), []);
    expect([as(with1, "main"), as(with1, "sub-1"), as(with1, "plugin-x")]).toEqual([["main", "MAIN-PASSWORD"], ["sub-1", "OF-sub-1"], ["plugin-x", "OF-plugin-x"]]);
  });
  test.if(LINUX)("the bridge is told which folder and program were checked, and gets its credentials or nothing runs", async () => {
    const s = (await sandbox(p)).withProxy(route(), ["bridge"]), sub = dir(b.ws, "sub"), tool = file(b.ws + "/tool"), key = (f: string): string => { const x = fs.statSync(f); return `${x.dev}:${x.ino}`; };
    const given = (program: string): string => s.wrap([program], sub, grants({ checked: checked(b.ws, sub, program) })).join(" ");
    expect(given(tool)).toEndWith(` -- bridge - 0 --checked ${key(sub)} ${key(tool)} -- ${tool}`);
    expect(given("/usr/bin/true")).toEndWith(` -- bridge - 0 --checked ${key(sub)} - -- /usr/bin/true`);
    file(b.tmp + "/net/callers");
    expect(() => s.wrap(["/usr/bin/true"], b.ws, grants({ network: true }))).toThrow(`cannot write ${b.tmp}/net/callers/main/proxy-auth`);
  });
});

describe("the folder and the program that a run was checked with", () => {
  test("nothing needs a second look when only the root and a program from outside are used", () => {
    expect(checked(b.ws, b.ws, "/usr/bin/true")).toBeNull();
    const sub = dir(b.ws, "a/b"), tool = file(b.ws + "/bin/tool");
    for (const [d, t, program] of [[sub, "/usr/bin/true", null], [b.ws, tool, tool], [sub, tool, tool]] as const) {
      const c = checked(b.ws, d, t)!;
      expect([c.root, c.dir, c.program, c.programKey === null]).toEqual([b.ws, d, program, program === null]);
      stillChecked(c);
    }
  });
  test("either is missed when another is in its place, a link to the very same included", () => {
    const sub = dir(b.ws, "a/b"), tool = file(b.ws + "/bin/tool"), c = checked(b.ws, sub, tool)!, why = (what: string, f: string): string => `its ${what} ${f} changed after it was checked; nothing was run`;
    const swapped = (f: string, put: () => void, says: string): void => {
      fs.renameSync(f, f + ".was");
      try { expect(() => stillChecked(c), "gone").toThrow(says); put(); expect(() => stillChecked(c)).toThrow(says); }
      finally { fs.rmSync(f, { recursive: true, force: true }); fs.renameSync(f + ".was", f); }
      stillChecked(c);
    };
    for (const put of [() => { link(sub, sub + ".was"); }, () => { link(sub, "/etc"); }, () => { dir(sub); }, () => { file(sub); }]) swapped(sub, put, why("folder", "a/b"));
    for (const put of [() => { link(tool, tool + ".was"); }, () => { link(tool, "/usr/bin/true"); }, () => { file(tool); }]) swapped(tool, put, why("program", "bin/tool"));
    // Also a folder on the way.
    swapped(b.ws + "/a", () => { link(b.ws + "/a", b.ws + "/a.was"); }, why("folder", "a/b"));
    const l = link(b.ws + "/l", sub);
    expect(() => checked(b.ws, l, tool)).toThrow("it is a link now");
  });
});

describe("what a failed run is told of", () => {
  test.if(LINUX)("paths that are there and that its root lacks, and never a hidden one, the home or one above it", async () => {
    const s = await sandbox(p), told = (output: string): string[] => s.unlisted(["/usr/bin/true"], b.ws, NO_GRANTS, {}, output), sdk = dir(b.base, "sdk"), up = link(b.base + "/up", b.base);
    file(b.home + "/.npmrc");
    expect(told(`cannot find ${sdk}/. Or ${sdk}--- or ${sdk}`)).toEqual([sdk]);
    for (const x of ["", "/", "/.", sdk + "/gone", b.ws, b.ws + "/x", "/usr/bin/env", "/bin/sh", "/tmp", "/proc/self/cwd", "/var/run/", b.home, b.base, up, b.home + "/.npmrc", b.home + "/.jharness"]) expect(told(x), x).toEqual([]);
    // Of very many the first few, and no endless look.
    const many = Array.from({ length: 7 }, (_, i) => dir(b.base, "many/d" + i));
    expect(told(many.join("\n"))).toEqual(many.slice(0, 5));
    for (const [n, want] of [[199, [sdk]], [200, []]] as const) expect(told(`${"/nowhere/at/all\n".repeat(n)}${sdk}`), String(n)).toEqual([...want]);
  });
  test("nothing on macOS, where it isn't for want of a folder, and no notice about bubblewrap either", async () => {
    bubblewrapForTests("/usr/bin/false");
    const mac = await ChildSandbox.detect(p, "darwin"), none = await ChildSandbox.detect(p, "Plan 9");
    for (const s of [mac, none]) expect([s.unlisted(["/usr/bin/true"], b.ws, NO_GRANTS, {}, "no " + dir(b.base, "sdk")), await s.descriptorBindNotice()]).toEqual([[], null]);
    if (!LINUX) return;
    expect(await (await detect(says(1, "no"))).descriptorBindNotice(), "there is no sandbox to speak of").toBeNull();
    expect(await (await detect()).descriptorBindNotice()).toContain("bubblewrap --help failed");
  });
});

test("a volume's type is read from mount's list, whatever its name", () => {
  const list = ["/dev/disk1 on / (apfs, local)", "map auto on /net (autofs)", "/dev/disk2 on /V/a on /b (x) (hfs, local)", "/dev/disk3 on /twice (hfs)", "/dev/disk4 on /twice (exfat, local)", "x on /one(hfs)", "nonsense", "x (hfs)", " on /", "/dev/disk6 on /half (hfs",
    "/dev/disk7 on /n (exfat)"].join("\n");
  for (const [path, type] of [["/x", "apfs"], ["/V/a on /b (x)/p", "hfs"], ["/twice/p", "exfat"], ["/net/p", "autofs"], ["/one/p", "apfs"], ["/one(hfs", "apfs"], ["/one(hf", "apfs"], ["/half/p", "apfs"], ["/n/p", "exfat"]] as const) expect(volumeType(list, path), path).toBe(type);
  expect(volumeType("x (hfs)\n on /", "/x")).toBeNull();
});

describe("what holds JHarness", () => {
  /** With these files in place of the system's. */
  function as<T>(files: Readonly<Record<string, string | undefined>>, look: () => T): T {
    const gone = (f: unknown): never => { throw new Error("ENOENT " + String(f)); };
    const spies = [spyOn(fs, "readFileSync").mockImplementation(((f: string) => files[f] ?? gone(f)) as never), spyOn(fs, "readlinkSync").mockImplementation(((f: string) => files[f] ?? gone(f)) as never),
      spyOn(fs, "existsSync").mockImplementation(f => String(f) in files)];
    confinedForTests(undefined);
    try { return look(); } finally { spies.forEach(s => { s.mockRestore(); }); confinedForTests(undefined); }
  }
  const STATUS = "/proc/self/status", LABEL = "/proc/self/attr/apparmor/current", OLD = "/proc/self/attr/current", ON = "/sys/module/apparmor/parameters/enabled";

  test("its /proc is its own only when that knows it by its one number", () => {
    const me = String(process.pid), look = (self: string, status: string): boolean => as({ "/proc/self": self, [STATUS]: status }, procIsOurs);
    expect([look(me, `Name:\tx\nNSpid:\t${me}\n`), look(me, "Name:\tx\n"), look("1" + me, `NSpid:\t${me}\n`), look(me, `NSpid:\t${me}\t7\n`), look("1" + me, `NSpid:\t1${me}\t${me}\n`), as({}, procIsOurs)]).toEqual([true, true, false, false, false, false]);
  });
  test.if(LINUX)("a filter or a profile, whose it is, and nothing else", () => {
    const free = "Seccomp:\t0\n", held = "Seccomp:\t2\n", NS = "/proc/self/ns/pid", machine = { [NS]: "pid:[4026531836]" }, inside = { [NS]: "pid:[4026532999]" };
    for (const [files, seccomp, apparmor] of [[{ [STATUS]: held }, true, null], [{ [STATUS]: free, [LABEL]: "app (enforce)\n" }, false, "app"], [{ [STATUS]: free, [OLD]: "app (enforce)", [ON]: "Y\n" }, false, "app"],
      [{ [STATUS]: held, [LABEL]: "a (enforce)", [OLD]: "b (enforce)", [ON]: "Y" }, true, "a"]] as const)
      for (const [more, container] of [[machine, false], [inside, true], [{ ...inside, "/.flatpak-info": "" }, false], [{ ...machine, "/.flatpak-info": "" }, false]] as const)
        expect(as({ ...files, ...more }, confined), JSON.stringify([files, more])).toEqual({ seccomp, apparmor, container });
    // The other file is SELinux's where AppArmor is off.
    for (const files of [{ [STATUS]: free }, { [STATUS]: free, [OLD]: "system_u:system_r:x (enforce)", [ON]: "N\n" }, { [STATUS]: free, [OLD]: "system_u:x (enforce)" }, { [STATUS]: free, [LABEL]: "unconfined\n" }]) expect(as({ ...files, ...inside }, confined), JSON.stringify(files)).toBeNull();
    const c = as({ [STATUS]: held, ...inside }, () => [confined(), confined()]);
    expect(c[0], "looked at once").toBe(c[1]);
  });
  test("root is told from others by who runs it", () => {
    const c = { seccomp: true, apparmor: null, container: true }, uid = spyOn(process, "getuid" as never);
    try {
      uid.mockReturnValue(0 as never);
      expect(heldBack(c, "bwrap: setting up uid map: Operation not permitted", undefined, [])).toContain("can't start as root in this container");
      uid.mockReturnValue(1000 as never);
      expect(heldBack(c, "bwrap: setting up uid map: Operation not permitted", undefined, [])).not.toContain("as root");
    } finally { uid.mockRestore(); }
    expect(heldBack({ seccomp: false, apparmor: null, container: false }, "bwrap: Permission denied", false, []), "no profile, so none is named").toBeNull();
  });
});
