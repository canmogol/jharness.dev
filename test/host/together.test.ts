// Several agents, and the prompt, share the host's one thread: what one call may do while another waits, and for how long it may hold the thread.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { Clock } from "../../src/engine/engine.ts";
import type { ApiServices } from "../../src/host/apiservices.ts";
import { hostApi } from "../../src/host/hostapi.ts";
import { allow, allowAll, Caller } from "../../src/security/permissions.ts";
import { text } from "../support/files.ts";
import { Asked, Fixture } from "../support/fixture.ts";
import { cleanUp } from "../support/help.ts";
import { longestWait } from "../support/holds.ts";

let fx: Fixture;
beforeEach(async () => { fx = await Fixture.create(); });
afterEach(() => { fx.close(); cleanUp(); });
const agent = (name: string, more: Partial<ApiServices> = {}) => {
  const api = hostApi({ ...fx.services(allowAll, more), origin: () => ({ agent: name, turn: 1 }) });
  return async (method: string, ...args: string[]): Promise<{ value?: string; error?: string }> =>
    JSON.parse(await api(method, args, new Clock(), new AbortController().signal));
};

describe("agents side by side", () => {
  test("two edits of one file both count, and /undo knows both as the agents' own", async () => {
    const checkpoints = fx.checkpoints(), a = agent("main", { checkpoints }), b = agent("sub-1", { checkpoints });
    for (let i = 0; i < 40; i++) {
      // Long enough that each edit is worked out in several turns of the event loop.
      fx.write("f.txt", "one\n" + "line\n".repeat(i % 2 === 0 ? 5 : 150_000) + "two\n");
      const [x, y] = await Promise.all([a("editFile", "f.txt", "one", "ONE"), b("editFile", "f.txt", "two", "TWO")]), now = text(fx.path("f.txt"));
      expect([x.error, y.error, now.includes("ONE"), now.includes("TWO")]).toEqual([undefined, undefined, true, true]);
      const undone = await checkpoints.restore(0, false);
      expect([undone.done, text(fx.path("f.txt")).startsWith("one\n")]).toEqual([true, true]);
    }
  }, 60_000);
  test("/undo knows whole files that two agents write at once as the agents' own", async () => {
    const checkpoints = fx.checkpoints(), a = agent("main", { checkpoints }), b = agent("sub-1", { checkpoints });
    for (let i = 0; i < 40; i++) {
      // The one is recorded in many turns of the event loop, in which the other would get in.
      const long = "long\n".repeat(400_000);
      fx.write("f.txt", "before");
      const all = await Promise.all([a("writeFile", "f.txt", long), b("writeFile", "f.txt", i % 2 === 0 ? "short" : long + i)]);
      expect(all.map(r => r.error)).toEqual([undefined, undefined]);
      expect([(await checkpoints.restore(0, false)).done, text(fx.path("f.txt"))]).toEqual([true, "before"]);
    }
  }, 60_000);
  test("two moves to one name don't lose a file", async () => {
    const a = agent("main", { checkpoints: fx.checkpoints() }), b = agent("sub-1", { checkpoints: fx.checkpoints() });
    for (let i = 0; i < 30; i++) {
      fx.write("a.txt", "a");
      fx.write("b.txt", "b");
      const all = await Promise.all([a("moveFile", "a.txt", `to-${i}.txt`), b("moveFile", "b.txt", `to-${i}.txt`)]);
      expect(all.filter(r => r.error === undefined).length).toBe(1);
      const lost = all[0].error === undefined ? "b" : "a";
      expect([text(fx.path(`to-${i}.txt`)), text(fx.path(lost + ".txt"))]).toEqual([lost === "b" ? "a" : "b", lost]);
    }
  });
  test("each call keeps its own caller, folders and turn", async () => {
    const callers: string[] = [], gate = { decide: async () => { await Bun.sleep(1); return allow("yes"); } };
    fx.write("docs/a.md");
    const commands = async (): Promise<string> => { await Bun.sleep(1); callers.push(Caller.current()); return "[]"; };
    const api = (name: string) => agent(name, { gate, planning: { commands } as unknown as NonNullable<ApiServices["planning"]> });
    await Promise.all(Array.from({ length: 40 }, (_, i) => api("sub-" + i)("commands")));
    expect(callers.sort()).toEqual(Array.from({ length: 40 }, (_, i) => "sub-" + i).sort());
    fx.events.length = 0;
    await Promise.all([api("x")("readFile", "src/App.java"), api("y")("readFile", "docs/a.md"), api("z")("stat", "nope")]);
    expect(Object.fromEntries(fx.events.filter(e => e.type === "api.call").map(e => [e.agent, e.body["folders"]]))).toEqual({ x: ["src"], y: ["docs"],
      z: undefined });
  });
});

describe("the one thread", () => {
  /**
   * The longest time that nothing else could run while `work` went on, the best of a few tries. The limits of 60 below are three slices of 10 and a step of the
   * work: 10 to 30 here, 80 when paths of megabytes are taken apart, 120 and more when 5 MB are gone through at once.
   */
  async function longest(work: () => Promise<{ error?: string }>, before: () => void = () => {}): Promise<number> {
    let best = Infinity;
    for (let i = 0; i < 4; i++) {
      before();
      let error: string | undefined;
      best = Math.min(best, (await longestWait(async () => { error = (await work()).error; })).longest);
      expect(error).toBeUndefined();
    }
    return best;
  }
  test("whatever agent code gives, what is done with it before the gate is bounded", async () => {
    const no = new Asked(), api = hostApi(fx.services(no)), many = (n: number, f = (i: number) => "src/p" + i): string[] => Array.from({ length: n }, (_,
      i) => f(i));
    const call = (method: string, ...args: string[]) => async (): Promise<{ error?: string }> => {
      const r = JSON.parse(await api(method, args, new Clock(), new AbortController().signal)) as { error?: string };
      said = r.error ?? "";
      return {};
    };
    let said = "";
    const git = (request: object) => call("git", JSON.stringify(request)), paths = ["a".repeat(5 << 20), "a/".repeat(2 << 20), "../".repeat(1 << 20),
      " ".repeat(5 << 20)];
    const takes = async (what: string, work: () => Promise<{ error?: string }>, says: string, asked: boolean, ms = 60): Promise<void> => {
      no.ops.length = 0;
      const held = await longest(work);
      expect(held, `${what}: ${held.toFixed(0)} ms`).toBeLessThan(ms);
      expect(said.slice(0, 300), what).toContain(says);
      expect(no.ops.length > 0, what).toBe(asked);
    };
    const tooLong = "; the longest path there is has 4096";
    for (const p of paths) {
      for (const [method, ...args] of [["readFile", p], ["writeFile", p, "x"], ["editFile", p, "a", "b"], ["moveFile", "src/App.java", p], ["deleteFolder", p],
        ["stat", p]] as const)
        await takes(`${method} ${p.slice(0, 4)}`, call(method, ...args), tooLong, false);
      for (const r of [{ op: "status", paths: [p] }, { op: "clone", url: "https://example.com/a", dir: p }]) await takes(`git ${r.op} ${p.slice(0, 4)}`, git(r),
        tooLong, false);
      await takes("listFiles", call("listFiles", JSON.stringify({ path: p })), tooLong, false);
    }
    // As long as a path can be, and as many as a process takes.
    await takes("a deep path", call("stat", "a/".repeat(2047)), "permission denied", true);
    await takes("4,000 paths", git({ op: "status", paths: many(4000) }), "permission denied", true);
    await takes("4,000 deep paths", git({ op: "status", paths: many(4000, i => "a/".repeat(100) + i) }), "permission denied", true);
    await takes("100,000 paths", git({ op: "status", paths: many(100_000) }), "too many arguments: 100000 (at most 4096)", false);
    await takes("300,000 fields", call("listFiles", JSON.stringify(Object.fromEntries(many(300_000).map(p => [p, 1])))),
      "the request has 300000 fields; a call takes up to 1000", false);
  }, 120_000);
  test("a workspace with a great many files at its top, and halves of characters, hold it no longer", async () => {
    const api = agent("main"), names: string[] = [];
    for (let i = 0; i < 20_000; i++) writeFileSync(fx.path(`f${i}`), "");
    // A folder is sorted with its "/", which comes after "-" and before "0".
    for (const f of ["a", "a0", "f1"]) mkdirSync(fx.path(f + "-dir"), { recursive: true });
    for (const n of ["a-", "a.txt", "a1"]) fx.write(n);
    mkdirSync(fx.path("a"));
    for (const n of readdirSync(fx.root)) if (n !== ".git") names.push(statSync(fx.path(n)).isDirectory() ? n + "/" : n);
    let files: string[] = [];
    const context = await longest(async () => { const r = await api("readContext"); files = (JSON.parse(r.value!) as { files: string[] }).files; return r; });
    expect(files).toEqual(names.sort().slice(0, 200));
    expect(files.indexOf("a-dir/")).toBeLessThan(files.indexOf("a/"));
    expect(context, `readContext: ${context.toFixed(0)} ms`).toBeLessThan(60);
    const halves = await longest(() => api("writeFile", "h.txt", "\ud800".repeat(1 << 20)));
    expect(halves, `halves: ${halves.toFixed(0)} ms`).toBeLessThan(60);
  }, 60_000);
  test("5 MB hold it for no longer than a blink", async () => {
    const api = agent("main", { checkpoints: fx.checkpoints() }), line = "a line with é in it, and some more\n",
      big = line.repeat(Math.ceil((5 << 20) / Buffer.byteLength(line)));
    writeFileSync(fx.path("big.txt"), big);
    let n = 0;
    const times: Record<string, number> = {
      write: await longest(() => api("writeFile", `new-${n++}.txt`, big)),
      overwrite: await longest(() => api("writeFile", "big.txt", big + n++)),
      edit: await longest(() => api("editFile", "big.txt", "START", "BEGIN " + n++), () => writeFileSync(fx.path("big.txt"), "START\n" + big)),
      lines: await longest(() => api("readFile", "big.txt", '{"fromLine":100000}')),
      bytes: await longest(() => api("readBytes", "big.txt")),
      move: await longest(() => api("moveFile", `new-0.txt`, "moved.txt").then(async r => { await api("moveFile", "moved.txt", "new-0.txt"); return r; })),
      request: await longest(() => api("listFiles", `{"pad":[${Array(500_000).fill('"abc"').join()}]}`)),
      folder: await longest(() => api("deleteFolder", "many"), () => { for (let i = 0; i < 900; i++) fx.write("many/f" + i, "x"); }),
    };
    // The folder's 900 files go in one piece, and a slow disk takes its time for them.
    for (const [what, ms] of Object.entries(times)) expect(ms, `${what}: ${ms.toFixed(0)} ms`).toBeLessThan(what === "folder" ? 200 : 60);
    if (process.env["TIMES"]) console.log(times);
  }, 60_000);
});
