import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { closeSync, constants, openSync, readdirSync, readlinkSync, readSync } from "node:fs";
import { open } from "../../src/process/readsdescriptors.ts";
import { Child, descendants, probe } from "../../src/process/runner.ts";
import { cleanUp, dir, file, temp } from "../support/help.ts";
import { LINUX, until } from "../support/sandbox.ts";

afterEach(cleanUp);

setDefaultTimeout(20_000);
const ENV = { PATH: "/usr/bin:/bin" };
const sh = (script: string, o: { pipeStdin?: boolean; merge?: boolean; descriptors?: number[]; cwd?: string; env?: Record<string, string> } = {}): Child =>
  new Child(["/bin/bash", "-c", script], { cwd: "/", env: ENV, merge: true, ...o });
const read = async (fd: number): Promise<string> => {
  try { return await new Response(Bun.file(fd).stream()).text(); }
  finally { closeSync(fd); }
};
const code = async (c: Child): Promise<number> => {
  await Promise.all([c.ended, read(c.stdout), c.stderr === null ? null : read(c.stderr)]);
  return c.exitCode;
};

// The original starts a run that hands on descriptors apart from the others; here every run starts this way.
describe("DescriptorSpawnTest", () => {
  test("exitCodesAndSignals", async () => {
    expect(await code(sh("true"))).toBe(0);
    expect(await code(sh("exit 7"))).toBe(7);
    const killed = sh("kill -9 $$");
    expect(await code(killed)).toBe(137);
    expect(killed.alive).toBeFalse();
    // Signals that Bun blocks or ignores are back at their defaults in the child.
    expect(await code(sh("kill -PIPE $$"))).toBe(128 + 13);
  });

  test("pipesCarryInputAndOutput", async () => {
    const cat = new Child(["/bin/cat"], { cwd: "/", env: ENV, pipeStdin: true, merge: false });
    await cat.stdin!.write("hello\n");
    await cat.stdin!.end();
    expect(await read(cat.stdout)).toBe("hello\n");
    expect(await read(cat.stderr!)).toBe("");
    await cat.ended;
    const apart = sh("echo out; echo err >&2", { merge: false });
    expect([await read(apart.stdout), await read(apart.stderr!)]).toEqual(["out\n", "err\n"]);
    const merged = sh("echo out; echo err >&2; echo named > /dev/stdout");
    expect(await read(merged.stdout)).toBe("out\nerr\nnamed\n");
    expect(merged.stderr).toBeNull();
    expect(await read(sh("cat; echo done").stdout)).toBe("done\n"); // stdin is /dev/null
  });

  test.if(LINUX)("onlyTheGivenDescriptorsReachTheChild", async () => {
    const tmp = temp(), leak = file(tmp + "/held-open-by-jharness.txt"), held = openSync(leak, "r");
    /** Pipes and the test's files; Bun keeps some of its own for later. */
    const ours = (): string[] => readdirSync("/proc/self/fd").flatMap(n => { try { return readlinkSync("/proc/self/fd/" + n); } catch { return []; } }).filter(l => l.startsWith("pipe:") || l.startsWith(tmp)).toSorted();
    const before = ours();
    // Enough that some are numbered below 3 + their count, so the start moves them before the copies.
    const dirs = Array.from({ length: 40 }, (_, i) => dir(tmp, "d" + i)), fds = dirs.map(open);
    try {
      const list = "import os\nfor f in os.listdir('/proc/self/fd'):\n  try: print(f, os.readlink('/proc/self/fd/' + f))\n  except OSError: pass";
      const o = await read(new Child(["/usr/bin/python3", "-I", "-c", list], { cwd: "/", env: ENV, merge: true, descriptors: fds }).stdout);
      const got = new Map(o.trim().split("\n").map(l => [Number(l.split(" ")[0]), l.slice(l.indexOf(" ") + 1)]));
      expect(o).not.toContain(leak);
      dirs.forEach((d, i) => expect(got.get(3 + i)).toBe(d));
      expect([...got.keys()].filter(n => n > 2 + dirs.length)).toEqual([]);
      expect(readSync(held, Buffer.alloc(1))).toBe(1); // JHarness's own descriptor is untouched
    } finally {
      fds.forEach(fd => closeSync(fd));
    }
    expect(ours()).toEqual(before); // and nothing of the run stays open
    closeSync(held);
    // One that Bun opened for something else, without O_CLOEXEC, doesn't get through either.
    const plain = openSync(leak, constants.O_RDONLY);
    expect(await read(sh("ls -l /proc/$$/fd").stdout)).not.toContain(leak);
    closeSync(plain);
  });

  test("environmentAndFolderAreTheOnesGiven", async () => {
    const cwd = dir(temp(), "cwd"), o = await read(sh("pwd; env | sort", { cwd, env: { ...ENV, A_B: "c d" } }).stdout);
    // Those that bash sets itself.
    expect(o.split("\n").filter(l => !/^(_|SHLVL|OLDPWD)=/.test(l))).toEqual([cwd, "A_B=c d", "PATH=/usr/bin:/bin", "PWD=" + cwd, ""]);
    const start = (argv: string[], at = cwd) => () => new Child(argv, { cwd: at, env: ENV, merge: true });
    const before = LINUX ? readdirSync("/proc/self/fd").length : 0;
    expect(start(["bash"])).toThrow(/absolute/);
    expect(start(["/nonexistent/program"])).toThrow(/ENOENT/);
    expect(start(["/bin/cat"], cwd + "/gone")).toThrow(`(in directory "${cwd}/gone"): No such file or directory`);
    if (LINUX) expect(readdirSync("/proc/self/fd").length).toBe(before);
  });

  test("waitForTimesOutAndDestroyStops", async () => {
    // The sleep is killed first. A shell that hears of it in time would end by itself after one `wait`, with 0, and say so on stderr.
    const p = sh("exec 2> /dev/null; sleep 30 & while :; do wait; done");
    expect([p.alive, p.exitCode]).toEqual([true, -1]);
    await until("the sleep", () => descendants(p.pid).length === 1);
    const [sleep] = descendants(p.pid);
    await p.killTree(false);
    expect([p.alive, p.exitCode]).toEqual([false, 137]);
    await p.killTree(false);
    expect(await read(p.stdout)).toBe(""); // the sleep is gone too, or it would hold the pipe
    await until("the sleep's end", () => { try { return !process.kill(sleep!.pid, 0); } catch { return true; } });
  });

  // What the child wrote is kept once it ended, and a grandchild holding the pipe doesn't hold the reader.
  test("outputEndsWhenTheChildEnds", async () => {
    const t0 = performance.now(), p = await probe(["/bin/bash", "-c", "(sleep 3; echo late) & echo early"], "/", 10_000);
    expect(p).toEqual({ exitCode: 0, output: "early\n" });
    expect(performance.now() - t0).toBeLessThan(1500);
  });

  test("destroyClosesTheStreams", async () => {
    const cat = new Child(["/bin/cat"], { cwd: "/", env: ENV, pipeStdin: true, merge: true });
    await cat.killTree(false);
    await expect(cat.stdin!.write("x")).rejects.toThrow();
    await cat.stdin!.end();
    await expect(cat.stdin!.write("x")).rejects.toThrow("closed");
    expect(await code(cat)).toBe(137);
  });
});
