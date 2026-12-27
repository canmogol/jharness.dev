import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, renameSync } from "node:fs";
import type { Event } from "../../src/events/bus.ts";
import * as Environment from "../../src/events/environment.ts";
import { Executable, resolve } from "../../src/process/executables.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { checkArgs, checkEnv, type ProcessRunner } from "../../src/process/runner.ts";
import { cleanUp, dir, file } from "../support/help.ts";
import { box, failure, policyOf, runner, sandbox, type Box } from "../support/sandbox.ts";

afterEach(cleanUp);

setDefaultTimeout(60_000);

let b: Box, events: Event[], r: ProcessRunner;
beforeEach(async () => {
  b = box();
  events = [];
  r = runner(await sandbox(policyOf(b)), events);
});
const fixture = (body: string, path = `${b.tmp}/fixture-${crypto.randomUUID()}`): Executable => {
  chmodSync(file(path, `#!/bin/sh\n${body}\n`), 0o700);
  return new Executable("fixture", path);
};
const types = (): string[] => events.map(e => e.type);

describe("ProcessRunnerTest", () => {
  test("returnsExitCodeAndOutputAndEmitsEvents", async () => {
    const x = await r.run(fixture("echo hello; echo err >&2; exit 3"), [], b.ws, 10_000);
    expect(x).toMatchObject({ exitCode: 3, output: "hello\nerr\n", full: "hello\nerr\n", timedOut: false, truncated: false });
    expect(types()).toEqual(["process.started", "process.completed"]);
    expect(events[1]!.body).toEqual({ executable: "fixture", exitCode: 3, durationMs: x.durationMs, timedOut: false, output: "hello\nerr\n", outputTruncated: false });
    expect(events[0]!.body).toMatchObject({ executable: "fixture", cwd: ".", network: false, loopback: false, args: [] });
  });

  test("argumentsAreNotInterpretedByAShell", async () => {
    const marker = b.ws + "/pwned", arg = `; touch ${marker} $(touch ${marker})`;
    expect(await r.run(fixture("printf '%s\\n' \"$1\""), [arg], b.ws, 10_000)).toMatchObject({ exitCode: 0, output: arg + "\n" });
    expect(existsSync(marker)).toBeFalse();
    expect(await failure(() => r.run(fixture("true"), ["a\0b"], b.ws, 5000))).toBeInstanceOf(RangeError);
  });

  /** What a shell sets by itself besides. */
  const SHELL = ["PWD", "SHLVL", "_", "OLDPWD"];
  test("environmentIsClean", async () => {
    const x = await r.run(fixture("env"), [], b.ws, 10_000, { env: { GIT_TERMINAL_PROMPT: "0" } });
    expect(x.output.trim().split("\n").map(l => l.split("=", 1)[0]!).filter(n => !SHELL.includes(n)).toSorted())
      .toEqual(["GIT_TERMINAL_PROMPT", "HOME", "LANG", "LC_ALL", "PATH", "TMPDIR"]);
    expect(x.output).toContain("GIT_TERMINAL_PROMPT=0\n");
  });

  test("outputIsCappedToTheTail", async () => {
    const x = await runner(r.sandbox, [], 1000).run(fixture("i=0; while [ $i -lt 400 ]; do echo line-$i; i=$((i+1)); done"), [], b.ws, 20_000);
    expect([x.output.length, x.truncated, x.fullTruncated]).toEqual([1000, true, false]);
    expect(x.output).toEndWith("line-399\n");
    expect(x.full).toStartWith("line-0\n");
  });

  test("stdinIsEmpty", async () => {
    expect(await r.run(fixture("cat; echo done"), [], b.ws, 5000)).toMatchObject({ timedOut: false, output: "done\n" });
  });
});

// The command-execution checks in one place (spec 015, AC-08); git's own are in git's tests. Markers live inside the workspace's .git
// folder, which the OS sandbox lets children write, so a check that failed would leave one behind.
describe("CommandExecutionTest", () => {
  const marker = (name: string): string => `${dir(b.ws, ".git")}/${name}`;

  test("noShellIsKnownAndMetacharactersStayLiteral", async () => {
    for (const sh of ["sh", "bash", "zsh", "env", "nohup", "timeout"]) expect(() => resolve(sh, b.ws, "/bin:/usr/bin"), sh).toThrow(RangeError);
    const m = marker("shell"), arg = `$(touch ${m}); touch ${m} | \`touch ${m}\``;
    expect(await r.run(fixture("printf '%s' \"$1\""), [arg], b.ws, 10_000)).toMatchObject({ exitCode: 0, output: arg });
    expect(existsSync(m)).toBeFalse();
  });

  // Same path, different file: replaced by rename, as an upgrade or an attacker would.
  test("aReplacedExecutableDoesNotRun", async () => {
    const exe = fixture("echo one", b.tmp + "/tool");
    expect((await r.run(exe, [], b.ws, 10_000)).exitCode).toBe(0);
    renameSync(fixture("echo two; echo longer than before").path, exe.path);
    events.length = 0;
    const e = await failure(() => r.run(exe, [], b.ws, 10_000));
    expect(e).toBeInstanceOf(OperationException);
    expect(e.message).toContain("changed since it was resolved");
    expect(events.map(x => [x.type, x.body["executable"]])).toEqual([["process.refused", "fixture"]]);
  });

  test("anExecutableRewrittenInPlaceDoesNotRun", async () => {
    const exe = fixture("echo one", b.tmp + "/tool2");
    file(exe.path, "#!/bin/sh\necho rewritten, and longer\n");
    expect(await failure(() => r.run(exe, [], b.ws, 10_000))).toBeInstanceOf(OperationException);
  });

  test("worldWritableToolsAreSkipped", () => {
    const bin = dir(b.tmp, "bin"), tool = fixture("true", bin + "/git").path;
    chmodSync(tool, 0o757);
    expect(resolve("git", b.ws, bin)).toBeNull();
    chmodSync(tool, 0o755);
    expect(resolve("git", b.ws, bin)!.path).toBe(tool);
    chmodSync(bin, 0o777);
    expect(resolve("git", b.ws, bin)).toBeNull();
  });

  test("onlyNamedVariablesReachTheChild", async () => {
    for (const n of ["LD_PRELOAD", "DYLD_INSERT_LIBRARIES", "NODE_OPTIONS", "BUN_OPTIONS", "bun_jsc_useJIT", "BUN_BE_BUN", "Bun_Be_Bun", "BUN_INSPECT", "BUN_INSPECT_PRELOAD", "BUN_CONFIG_REGISTRY", "GIT_CONFIG_PARAMETERS", "BASH_ENV", "HOME", "", "A=B", "A\nB"])
      expect(() => checkEnv({ [n]: "x" }), n).toThrow(RangeError);
    expect(() => checkEnv({ APP: "a\0b" })).toThrow(RangeError);
    const never = marker("never");
    expect(await failure(() => r.run(fixture("touch " + never), [], b.ws, 10_000, { env: { LD_PRELOAD: "/x.so" } }))).toBeInstanceOf(RangeError);
    expect(existsSync(never)).toBeFalse();
    process.env["BUN_BE_BUN"] = "1"; // nor does the host's own get there
    let env: string;
    try { env = (await r.run(fixture("/usr/bin/env"), [], b.ws, 10_000)).output; }
    finally { delete process.env["BUN_BE_BUN"]; }
    expect(env).not.toContain("BUN_");
    expect(env).toContain(`TMPDIR=${b.childTmp}\n`); // the sandbox's temp folder, not ours
    expect(b.childTmp).not.toBe(Environment.get("TMPDIR"));
  });

  test("buildToolEnvironmentsUseOnlyNamedVariables", () => {
    for (const n of ["npm_config_proxy", "npm_config_https_proxy", "npm_config_update_notifier", "npm_config_fund", "npm_config_audit", "npm_config_color",
      "npm_config_progress", "JAVA_HOME", "JAVA_TOOL_OPTIONS", "PATH"]) checkEnv({ [n]: "x" });
  });

  // Spec 017: the proxy and tokens reach git as GIT_CONFIG_* entries.
  test("gitNetworkEnvironmentUsesOnlyNamedVariables", () => {
    for (const n of ["GIT_ASKPASS", "GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0", "GIT_CONFIG_KEY_12", "npm_config_offline"]) checkEnv({ [n]: "x" });
    for (const n of ["GIT_CONFIG_KEY_", "GIT_CONFIG_KEY_123", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_SSH_COMMAND", "GIT_SSL_NO_VERIFY", "GIT_TRACE"])
      expect(() => checkEnv({ [n]: "x" }), n).toThrow(RangeError);
  });

  test("secretsAreRedactedFromOutputAndEvents", async () => {
    const x = await r.run(fixture("echo tok-123 and dG9rLTEyMw== and tok-1234"), [], b.ws, 10_000, { secrets: ["tok-123", "dG9rLTEyMw==", "tok-1234"] });
    expect([x.output, x.full, events.find(e => e.type === "process.completed")!.body["output"]]).toEqual(Array(3).fill("*** and *** and ***\n"));
    expect(JSON.stringify(events.map(e => e.body))).not.toMatch(/tok-|dG9rLTEyMw==/);
  });

  test("argumentLimits", () => {
    const max = 131_072;
    for (const bad of [["a\0b"], Array(4097).fill("x"), ["é".repeat(max / 2 + 1)], Array(9).fill("x".repeat(max)), ["\ud800"]]) expect(() => checkArgs(bad)).toThrow(RangeError);
    checkArgs(Array(4096).fill("x"));
    checkArgs(["x".repeat(max)]);
  });
});
