// The engine is a program of its own beside jharness: what is said when it isn't there, or is another version's.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Engine, otherVersion, PROFILES, type Options } from "../../src/engine/engine.ts";
import { VERSION } from "../../src/events/version.ts";
import { js } from "../agent/opened.ts";
import { ENGINE } from "../support/engine.ts";

const INSTALL = "curl -fsSL https://github.com/canmogol/jharness.dev/releases/latest/download/install.sh | sh";

describe("jharness without its engine", () => {
  const at = realpathSync(mkdtempSync(join(tmpdir(), "jharness-test-alone-"))), alone = join(at, "bin/jharness");
  beforeAll(() => {
    for (const d of ["bin", "link", "home", "ws"]) mkdirSync(join(at, d));
    copyFileSync(join(import.meta.dir, "../../bin/here/jharness"), alone);
    symlinkSync(alone, join(at, "link/jharness"));
  });
  afterAll(() => { rmSync(at, { recursive: true, force: true }); });
  const run = (program: string, ...args: string[]): { code: number; out: string; err: string } => {
    writeFileSync(join(at, "replies"), [js("1 + 1"), "Ended."].map(reply => JSON.stringify({ reply }) + "\n").join(""));
    const r = Bun.spawnSync([program, "-p", "go", "--replay", join(at, "replies"), "--home", join(at, "home"), "--cwd", join(at, "ws"), ...args],
      { env: { PATH: "/usr/bin:/bin" }, stdin: "ignore" });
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
    const { code, out, err } = run(join(at, "link/jharness"), "--output", "json");
    expect(code).toBe(1);
    expect(err).toContain(`jharness-engine is missing in ${join(at, "bin")}`);
    expect(JSON.parse(out)).toMatchObject({ stopReason: "no_action", exitCode: 1, error: expect.stringContaining("jharness-engine is missing in") });
  });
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

test("nothing but the folder of the program decides which engine it is", () => {
  const source = readFileSync(join(import.meta.dir, "../../src/engine/engine.ts"), "utf8");
  expect(/export function program[^]*?\n}/.exec(source)![0]).not.toMatch(/Environment|process\.env|settings/);
});
