import { describe, expect, test } from "bun:test";
import { MAC } from "../support/help.ts";

const KEY = "MADE-UP-CANARY-228", ARG = "made-up-argument-228";
/** What `ps`, which asks as any process may, shows of the probe's arguments and environment once it is ready. */
async function block(mode: "plain" | "hide"): Promise<string> {
  const p = Bun.spawn([process.execPath, import.meta.dir + "/processblock.probe.ts", mode, ARG], { env: { PATH: process.env["PATH"], JH_TEST_KEY: KEY }, stdin: "pipe", stdout: "pipe", stderr: "inherit" });
  try {
    let said = "";
    const text = new TextDecoder();
    for await (const part of p.stdout) if ((said += text.decode(part, { stream: true })).split("\n").length > 2) break;
    expect(said).toBe(`sees ${KEY} ${ARG}\nchild true\n`);
    const ps = Bun.spawnSync(["/bin/ps", "-Eww", "-o", "command=", "-p", String(p.pid)], { env: {} });
    expect(ps.exitCode).toBe(0);
    return ps.stdout.toString();
  } finally { p.kill("SIGKILL"); await p.exited; }
}

describe("ProcessBlockTest", () => {
  test.if(MAC)("nothingOfTheEnvironmentOrArgumentsIsLeft", async () => {
    const plain = await block("plain"), hidden = await block("hide");
    for (const s of [KEY, ARG, "PATH="]) {
      expect(plain).toContain(s);
      expect(hidden).not.toContain(s);
    }
    expect(hidden).toContain("bun");
  });
});
