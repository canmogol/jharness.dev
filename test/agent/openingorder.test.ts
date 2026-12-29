// Spec 252: a session's engine starts first, and what follows doesn't wait for it. Whatever becomes of the opening, that process ends, and the events tell the
// same story as before.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { Opening } from "../../src/agent/opening.ts";
import { allEnded, guardWith } from "../../src/events/kin.ts";
import type { ModelProvider } from "../../src/llm/modelprovider.ts";
import { ReplayProvider } from "../../src/llm/replay.ts";
import { emptyFile } from "../../src/process/bubblewrap.ts";
import { newProcForTests } from "../../src/process/childsandbox.ts";
import { cleanUp, temp } from "../support/help.ts";
import { until } from "../support/until.ts";
import { LINUX } from "../support/sandbox.ts";
import { gone, standIn } from "../support/standin.ts";
import { refusal } from "./help.ts";
import { js, open } from "./opened.ts";

afterEach(() => { cleanUp(); newProcForTests(null); });

test("the events of an opening come in their old order", async () => {
  await using s = await open({ replies: ["Ended."] });
  const about = s.events.map(e => e.type).filter(t => t !== "session.log_notice" && t !== "memory.limit");
  expect(about).toEqual(["session.started", "sandbox.os", "tools.loaded", "hooks.loaded", "sandbox.run_started", "permission.decided", "api.call", "sandbox.run_completed",
    "instructions.loaded"]);
});

describe("the engine that starts first", () => {
  const engine = (script: string): { pids: () => number[]; o: { program: string; bare: true } } => {
    const { program, pids } = standIn(script);
    return { pids, o: { program, bare: true } };
  };
  /** A model that is asked for its context window while the session opens. */
  const asked = (answer: () => Promise<string | null>) => (bus: ConstructorParameters<typeof ReplayProvider>[1], origin: ConstructorParameters<typeof ReplayProvider>[2]): ModelProvider =>
    Object.assign(new ReplayProvider([], bus, origin), { discoverContext: answer });
  const never = (): Promise<never> => new Promise(() => {});

  test("runs before the rest of the opening is done", async () => {
    const { pids, o } = engine("ready(); deaf();"), opening = new Opening();
    const opened = refusal(open({ engine: o, opening, provider: asked(never) }));
    await until("the engine to start", () => pids().length === 1);
    await opening.end();
    expect(await opened).toBe("the program is ending");
    await until("the engine to end", () => pids().every(gone));
    expect(pids(), "no other was started").toHaveLength(1);
  });
  test("ends with an opening that is broken off while it still starts", async () => {
    const { pids, o } = engine("Bun.sleepSync(700); ready(); deaf();"), opening = new Opening();
    const opened = refusal(open({ engine: o, opening, provider: asked(never) }));
    await until("the engine to start", () => pids().length === 1);
    await opening.end();
    expect(await opened).toBe("the program is ending");
    await until("the engine to end", () => pids().every(gone));
  });
  test("ends with an opening that fails, early or late", async () => {
    const early = engine("ready(); deaf();"), late = engine("ready(); job(); done('{}'); deaf();");
    expect(await refusal(open({ engine: early.o, provider: asked(async () => { await until("the engine to start", () => early.pids().length === 1); throw new Error("no such server"); }) }))).toBe("no such server");
    expect(await refusal(open({ engine: late.o, subagents: () => { throw new Error("no subagents"); } }))).toBe("no subagents");
    await until("both engines to end", () => [...early.pids(), ...late.pids()].every(gone));
    expect(early.pids()).toHaveLength(1);
  });
  test("ends when the tools can't be read, and the sandbox's checks end by themselves", async () => {
    const { pids, o } = engine("ready(); deaf();"), tmp = temp(), home = join(tmp, "home"), own = join(home, ".jharness"), seen: number[] = [];
    // The program's guard hears of every process that starts.
    guardWith(() => ({ started: pid => { seen.push(pid); }, ended: () => {} }));
    const provider = asked(async () => {
      await until("the engine to start", () => pids().length === 1);
      // What the checks need is there; the folder of the tools can't be made any more.
      emptyFile(own);
      chmodSync(own, 0o500);
      return null;
    });
    try { expect(await refusal(open({ tmp, home, engine: o, provider }))).toBe(`cannot create ${join(own, "tools")}`); }
    finally { chmodSync(own, 0o700); }
    // They go on by themselves, one after the other on macOS.
    await until("the engine and two checks to have started", () => seen.length >= 3);
    await until("the engine and the checks to end", () => allEnded() && seen.every(gone));
  });
  test.if(LINUX)("says why none can start when that is known only later", async () => {
    newProcForTests(false, true, false);
    await using s = await open({ replies: [js("1"), "Ended."], engine: { program: "/nonexistent/jharness-engine", cgroup: "none" } });
    expect(s.session.cantWork).toContain("the /proc here is another process namespace's");
    await s.turn("go");
    expect(s.asked(1)).toContain("agent code can't run here: the /proc here is another process namespace's");
  });
});
