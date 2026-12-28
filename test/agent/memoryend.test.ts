// Spec 247: a build that is ended for want of memory in its container, as the model and the user hear of it; the session goes on.
import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { memoryLimitForTests, MB } from "../../src/events/memorylimit.ts";
import { cleanUp, file } from "../support/help.ts";
import { LINUX } from "../support/sandbox.ts";
import { REASON, shortMemory } from "../support/shortmemory.ts";
import { until } from "../support/until.ts";
import { Asking, js, open } from "./opened.ts";

afterEach(() => { memoryLimitForTests(undefined); cleanUp(); });
const HOLD = { description: "holds memory", executable: "python3", proxy: "none", operations: { run: { args: ["-I", "-c", "x = b'x' * (60 << 20); print('holding', flush=True); import time; time.sleep(60)"] } } };

test.if(LINUX)("a build and a background process: the model gets the reason, and the next step works", async () => {
  const m = shortMemory();
  await using s = await open({ trusted: true, prompter: new Asking().prompter, before: ({ home }) => file(join(home, ".jharness/tools/hold.json"), JSON.stringify(HOLD)),
    replies: [js("JSON.parse(api.tool('hold', {op: 'run'})).output"), js("6 * 7"),
      js("JSON.parse(api.tool('hold', {op: 'run', background: true, waitFor: 'holding'})).id"), "Started.", "Seen."] });
  const started = (n: number): Promise<void> => until("the program", () => s.of("process.started").filter(b => b["executable"] === "python3").length === n);
  const ended = async (n: number): Promise<void> => {
    await Bun.sleep(400);
    m.runsShort();
    await until("its end", () => s.of("memory.stopped").length === n);
    m.uses(100 * MB);
  };
  const turn = s.turn("go");
  await started(1);
  await ended(1);
  await turn;
  expect(s.asked(1)).toContain(`holding\n[${REASON}`);
  expect(s.asked(1)).toContain("JHarness ended python3, which held the most, ");
  expect(s.asked(2)).toContain("Result: 42");
  await ended(2);
  await until("its end", () => s.of("process.completed").some(b => "process" in b));
  await s.turn("and now?");
  expect(s.asked(4)).toContain(") was ended, as " + REASON);
  expect(s.of("memory.stopped")).toMatchObject([{ what: "python3" }, { what: "python3" }]);
}, 40_000);
