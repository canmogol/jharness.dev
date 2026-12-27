import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";
import { BUILT_IN, MODEL_HELPER, modelHelper, resolve } from "../../src/process/executables.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { cleanUp, dir, file, link, MAC, SecondPath, temp } from "../support/help.ts";

afterEach(cleanUp);

let tmp: string;
beforeEach(() => { tmp = temp(); });
const program = (path: string, mode = 0o700): string => { chmodSync(file(path, "#!/bin/true\n"), mode); return path; };
const GIT = dirname(resolve("git", null)!.path);

describe("ExecutablesTest", () => {
  test("shellsCommandRunnersAndPathsNeverResolve", () => {
    for (const name of ["sh", "bash", "env", "sudo", "xargs", "busybox", "../git", "bin/git", "/bin/sh", "-x", "", "git\n"])
      expect(() => resolve(name, tmp, "/bin:/usr/bin"), name).toThrow(RangeError);
  });

  test("skipsWorkspaceAndRelativePathEntries", () => {
    const bin = dirname(program(tmp + "/ws/bin/git"));
    expect(resolve("git", tmp + "/ws", `${bin}:bin:${GIT}`)!.path).toBe(resolve("git", tmp + "/ws")!.path);
    expect(resolve("git", tmp + "/ws", bin + ":bin")).toBeNull();
    // Nor through a link outside that leads in.
    expect(resolve("git", tmp + "/ws", dir(tmp, "out") + ":" + link(tmp + "/in", bin))).toBeNull();
    link(tmp + "/out/git", bin + "/git");
    expect(resolve("git", tmp + "/ws", tmp + "/out")).toBeNull();
  });

  // A folder macOS shows at two paths is in the workspace by both.
  test("skipsTheWorkspaceAtItsSecondPath", () => {
    const ws = tmp + "/ws", planted = dirname(program(ws + "/bin/git")), tool = program(tmp + "/tools/git"), second = new SecondPath(tmp);
    try {
      second.show();
      expect(resolve("git", ws, second.of(planted))).toBeNull();
      expect(resolve("git", second.of(ws), planted)).toBeNull();
      const e = resolve("git", ws, second.of(dirname(tool)))!;
      expect(e.path).toBe(tool);
      e.verify();
    } finally { second.close(); }
  });

  // rustup's cargo is a link to rustup, which acts on its name, so it starts through the link; a moved link is refused.
  test("aMultiCallBinaryStartsThroughItsLink", () => {
    const ws = dir(tmp, "ws"), bin = dir(tmp, "cargo/bin"), rustup = program(bin + "/rustup"), cargo = link(bin + "/cargo", "rustup"), e = resolve("cargo", ws, bin)!;
    chmodSync(bin, 0o700);
    expect([e.path, e.launchPath, e.searchDir]).toEqual([rustup, cargo, bin]);
    e.verify();
    program(bin + "/other");
    unlinkSync(cargo);
    link(cargo, "other");
    expect(() => e.verify()).toThrow(OperationException); // the link points elsewhere now
    chmodSync(bin, 0o707);
    expect(resolve("cargo", ws, bin)).toBeNull(); // a link in a folder others can write
    chmodSync(bin, 0o700);
    program(bin + "/npm-cli.js");
    link(bin + "/npm", "npm-cli.js");
    const npm = resolve("npm", ws, bin)!;
    expect(npm.launchPath).toBe(npm.path); // a script named after its tool starts as before
  });

  test("missingToolIsEmpty", () => {
    expect(resolve("rg", tmp, tmp)).toBeNull();
    expect(resolve("rg", tmp, "")).toBeNull();
  });

  test("theModelHelperComesOnlyFromNextToJharness", () => {
    const bin = dir(tmp, "opt/jharness/bin"), jharness = file(bin + "/jharness", ""), ws = dir(tmp, "ws"), helper = `${bin}/${MODEL_HELPER}`;
    expect(modelHelper(ws, jharness)).toBeNull(); // no helper yet
    program(helper, 0o644);
    chmodSync(bin, 0o755);
    expect(modelHelper(ws, jharness)).toBeNull(); // not executable
    chmodSync(helper, 0o755);
    const e = modelHelper(ws, jharness)!;
    expect([e.path, e.name]).toEqual([helper, MODEL_HELPER]);
    // A symlinked jharness (as Homebrew installs it) finds the helper next to the real file, not next to the link.
    const links = dir(tmp, "usr/local/bin");
    program(`${links}/${MODEL_HELPER}`, 0o755);
    expect(modelHelper(ws, link(links + "/jharness", jharness))!.path).toBe(helper);
    chmodSync(helper, 0o757);
    expect(modelHelper(ws, jharness)).toBeNull(); // writable by others
    program(`${ws}/bin/${MODEL_HELPER}`, 0o755);
    expect(modelHelper(ws, file(ws + "/bin/jharness", ""))).toBeNull(); // never from inside the workspace
    expect(modelHelper(ws)).toBeNull(); // the running program is Bun, not jharness
    expect(BUILT_IN).not.toContain(MODEL_HELPER as typeof BUILT_IN[number]); // PATH lookups never name it
  });

  // A PATH entry that starts with a name the system reserves finds nothing, in the workspace or out of it.
  test.if(MAC)("aPathEntryThatStartsWithAReservedNameFindsNothing", () => {
    const bin = dirname(program(tmp + "/ws/bin/git"));
    for (const alias of ["/.nofollow" + bin, "/.NoFollow" + bin, "/.resolve/1" + bin])
      for (const ws of [tmp + "/ws", tmp + "/none"]) expect(resolve("git", ws, alias), alias).toBeNull();
  });
});
