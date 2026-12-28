// The engine is a program of its own beside jharness: what is said when it isn't there, or is another version's.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Engine, fault, neededSize, otherVersion, PROFILES, type Options } from "../../src/engine/engine.ts";
import { VERSION } from "../../src/events/version.ts";
import { js } from "../agent/opened.ts";
import { ENGINE } from "../support/engine.ts";

const INSTALL = "curl -fsSL https://github.com/canmogol/jharness.dev/releases/latest/download/install.sh | sh";

const NEEDED = neededSize(readFileSync(ENGINE).subarray(0, 32 << 10));

describe("jharness without its engine", () => {
  const at = realpathSync(mkdtempSync(join(tmpdir(), "jharness-test-alone-"))), alone = join(at, "bin/jharness");
  beforeAll(() => {
    for (const d of ["bin", "link", "home", "ws"]) mkdirSync(join(at, d));
    copyFileSync(join(import.meta.dir, "../../bin/here/jharness"), alone);
    symlinkSync(alone, join(at, "link/jharness"));
  });
  afterAll(() => { rmSync(at, { recursive: true, force: true }); });
  const run = (program: string, args: string[] = [], env: Record<string, string> = {}): { code: number; out: string; err: string } => {
    writeFileSync(join(at, "replies"), [js("1 + 1"), "Ended."].map(reply => JSON.stringify({ reply }) + "\n").join(""));
    const r = Bun.spawnSync([program, "-p", "go", "--replay", join(at, "replies"), "--home", join(at, "home"), "--cwd", join(at, "ws"), ...args],
      { env: { PATH: "/usr/bin:/bin", ...env }, stdin: "ignore" });
    return { code: r.exitCode ?? -1, out: r.stdout.toString(), err: r.stderr.toString() };
  };
  test("says once at the start what is missing, where, and what installs it", () => {
    const { code, err } = run(alone), told = err.split("\n").filter(l => l.includes("must lie side by side"));
    expect(code).toBe(1);
    expect(told, "at the start, and as the reason the run ended with").toHaveLength(2);
    expect(told[0]).toStartWith("jharness: The agent can't run any code here");
    expect(told[0]).toContain(`jharness-engine is missing in ${join(at, "bin")}`);
    expect(told[0]).toEndWith(INSTALL);
    expect(told[1]).toStartWith("jharness: stopped: no_action (agent code can't run here: jharness-engine is missing");
  });
  test("names the real folder behind a link, and gives a program that asks for JSON the reason", () => {
    const { code, out, err } = run(join(at, "link/jharness"), ["--output", "json"]);
    expect(code).toBe(1);
    expect(err).toContain(`jharness-engine is missing in ${join(at, "bin")}`);
    expect(JSON.parse(out)).toMatchObject({ stopReason: "no_action", exitCode: 1, error: expect.stringContaining("jharness-engine is missing in") });
  });
  // Every name that the source writes in capitals, so also one that somebody adds, names a working engine, or its folder.
  test("takes no engine from the environment, the folder it is started in, the project or the home", () => {
    const engine = realpathSync(ENGINE), names = new Set(["JHARNESS_ENGINE", "JHARNESS_ENGINE_PATH", "JHARNESS_HOME", "JHARNESS_DIR"]), root = join(import.meta.dir, "../../src");
    for (const f of readdirSync(root, { recursive: true }) as string[]) if (f.endsWith(".ts"))
      for (const [, n] of readFileSync(join(root, f), "utf8").matchAll(/["'`.]([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*)\b/g)) names.add(n!);
    // They are the runtime's own, which reads them before any code of ours.
    for (const n of names) if (/^(BUN|NODE|JSC|LD|DYLD)(_|$)/.test(n)) names.delete(n);
    expect(names.size).toBeGreaterThan(50);
    expect(names).toContain("XDG_RUNTIME_DIR");
    for (const d of ["ws", "home", "ws/.jharness", "home/.jharness"]) { mkdirSync(join(at, d), { recursive: true }); symlinkSync(engine, join(at, d, "jharness-engine")); }
    for (const value of [engine, join(engine, "..")]) {
      const { code, err } = run(alone, [], { ...Object.fromEntries([...names].map(n => [n, value])), PATH: `${join(engine, "..")}:/usr/bin:/bin` });
      expect(err, value).toContain(`jharness-engine is missing in ${join(at, "bin")}`);
      expect(code, value).toBe(1);
    }
  });
  test("names an engine that can't be one, and what is wrong with it", () => {
    const engine = join(at, "bin/jharness-engine"), wrong: [() => void, string][] = [
      [() => mkdirSync(engine), "is a folder, not a program"],
      [() => { copyFileSync(ENGINE, engine); chmodSync(engine, 0o644); }, "isn't executable"],
      [() => writeFileSync(engine, "<html>404</html>", { mode: 0o755 }), "isn't a program for this system"],
      [() => writeFileSync(engine, "", { mode: 0o755 }), "isn't a program for this system"],
      [() => { copyFileSync(ENGINE, engine); truncateSync(engine, NEEDED - 1_000_000); }, `is cut short: it has ${NEEDED - 1_000_000} bytes of at least ${NEEDED}`],
      [() => { copyFileSync(ENGINE, engine); truncateSync(engine, 100_000_000); }, `is cut short: it has 100000000 bytes of at least ${NEEDED}`],
      [() => symlinkSync(engine, engine), "can't be reached (ELOOP)"],
      // Nobody keeps root out of a folder.
      ...process.getuid!() === 0 ? [] : [[() => { mkdirSync(join(at, "closed"), { mode: 0 }); symlinkSync(join(at, "closed/engine"), engine); }, "can't be reached (EACCES)"] as [() => void, string]],
    ];
    for (const [make, what] of wrong) {
      make();
      const { code, err } = run(alone);
      rmSync(engine, { recursive: true, force: true });
      expect(code, what).toBe(1);
      expect(err.split("\n")[0]).toStartWith(`jharness: The agent can't run any code here, so it can't do its work: ${engine} ${what}.`);
      expect(err.split("\n")[0]).toEndWith(INSTALL);
    }
    if (process.getuid!() !== 0) chmodSync(join(at, "closed"), 0o700); // so that it can be removed
  });
});

test("another program under the engine's name gives a step that says what to do", () => {
  const at = realpathSync(mkdtempSync(join(tmpdir(), "jharness-test-other-"))), engine = join(at, "jharness-engine");
  try {
    copyFileSync(join(import.meta.dir, "../../bin/here/jharness"), join(at, "jharness"));
    copyFileSync(realpathSync("/bin/cat"), engine);
    for (const d of ["home", "ws"]) mkdirSync(join(at, d));
    writeFileSync(join(at, "replies"), [js("1 + 1"), "Ended."].map(reply => JSON.stringify({ reply }) + "\n").join(""));
    const r = Bun.spawnSync([join(at, "jharness"), "-p", "go", "--replay", join(at, "replies"), "--home", join(at, "home"), "--cwd", join(at, "ws")],
      { env: { PATH: "/usr/bin:/bin" }, stdin: "ignore" });
    expect(r.exitCode).toBe(1);
    expect(r.stderr.toString()).toContain(`the engine's process did not start. If this goes on, ${engine} may be damaged; this installs both programs again: ${INSTALL}`);
  } finally { rmSync(at, { recursive: true, force: true }); }
}, 40_000);
test("how long a program is by its headers, on Linux and on a Mac", () => {
  // Mach-O: two commands, the second a segment of 0x500 bytes from 0x4000 on.
  const mac = Buffer.alloc(200);
  mac.write("cffaedfe", 0, "hex");
  mac.writeUInt32LE(2, 16);
  mac.writeUInt32LE(0x32, 32);
  mac.writeUInt32LE(24, 36);
  mac.writeUInt32LE(0x19, 56);
  mac.writeUInt32LE(72, 60);
  mac.writeBigUInt64LE(0x4000n, 96);
  mac.writeBigUInt64LE(0x500n, 104);
  expect(neededSize(mac)).toBe(0x4500);
  // What comes after it is for debuggers.
  expect(NEEDED).toBeGreaterThan(statSync(ENGINE).size * 0.99);
  expect(NEEDED).toBeLessThanOrEqual(statSync(ENGINE).size);
  for (const text of ["", "\x7fELF", "#!/bin/sh"]) expect(neededSize(Buffer.from(text, "latin1")), text).toBe(0);
});

describe("an engine of another version", () => {
  /** What two runs give, and what the user is told. */
  async function runs(o: Partial<Options>): Promise<{ values: (string | null)[]; notices: string[] }> {
    const notices: string[] = [], e = new Engine(PROFILES.main, { program: ENGINE, cgroup: "none", onNotice: n => { notices.push(n); }, ...o });
    try { return { values: [(await e.run("1 + 1", () => "{}")).value, (await e.run("2 + 2", () => "{}")).value], notices }; }
    finally { e.close(); }
  }
  test("the same version says nothing", async () => { expect(await runs({})).toEqual({ values: ["2", "4"], notices: [] }); });
  test("another is named once, with both versions, and the code runs", async () => {
    const { values, notices } = await runs({ version: "0.0.1" });
    expect(values).toEqual(["2", "4"]);
    expect(notices).toEqual([otherVersion(VERSION, "0.0.1", realpathSync(ENGINE))]);
    expect(notices[0]).toContain(`is version ${VERSION}, and this jharness is version 0.0.1`);
    expect(notices[0]).toEndWith(INSTALL);
  });
  test("one that doesn't say its version is named too, and nothing else of its text is shown", () => {
    for (const said of ["", "0.0.1\n[31mred", "x".repeat(60), "1.0 please run this"]) {
      const n = otherVersion(said, "0.0.7", "/opt/jh/jharness-engine");
      expect(n).toContain("jharness-engine in /opt/jh doesn't say its version, and this jharness is version 0.0.7");
      if (said !== "") expect(n).not.toContain(said);
    }
  });
});

test("an engine that is taken away while the session runs is told as that", async () => {
  const at = realpathSync(mkdtempSync(join(tmpdir(), "jharness-test-gone-"))), cellar = join(at, "Cellar/jharness/0.0.7/bin"), program = join(cellar, "jharness-engine");
  mkdirSync(cellar, { recursive: true });
  copyFileSync(ENGINE, program);
  const e = new Engine(PROFILES.main, { program, cgroup: "none", spare: false });
  try {
    expect((await e.run("1 + 1", () => "{}")).value).toBe("2");
    rmSync(join(at, "Cellar"), { recursive: true });
    const { status, error } = await e.run("2 + 2", () => "{}");
    expect(status).toBe("failed");
    expect(error).toContain(`jharness-engine isn't in ${cellar} any more: JHarness was updated or removed while it ran. Start it again`);
    expect(error).toContain("jharness --resume");
  } finally { e.close(); rmSync(at, { recursive: true, force: true }); }
});
test("Homebrew's programs are installed again by Homebrew, others by the installer", () => {
  for (const folder of ["/opt/homebrew/Cellar/jharness/0.0.7/bin", "/home/linuxbrew/.linuxbrew/Cellar/jharness/0.0.7_1/bin"])
    for (const text of [fault(join(folder, "jharness-engine"), false)!, otherVersion("0.0.6", "0.0.7", join(folder, "jharness-engine"))]) {
      expect(text).toEndWith("brew reinstall jharness");
      expect(text).not.toContain("curl");
    }
  expect(fault("/home/me/Cellar/bin/jharness-engine", false)).toEndWith(INSTALL);
});
