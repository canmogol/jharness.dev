import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventBus, main, type Event } from "../../src/events/bus.ts";
import { chat, ModelException, user } from "../../src/llm/modelprovider.ts";
import { MAX_DELTA_MS, RecordingProvider, ReplayProvider } from "../../src/llm/replay.ts";

describe("ReplayProviderTest", () => {
  const REQ = chat("sys", [user("hi")]), nothing = (): void => {};
  let tmp: string, bus: EventBus, events: Event[];
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "jh-replay-"));
    bus = new EventBus("s-replay");
    events = [];
    bus.subscribe(e => events.push(e));
  });
  afterEach(() => rmSync(tmp, { recursive: true }));
  const recording = (name: string, text: string): ReplayProvider => {
    writeFileSync(join(tmp, name), text);
    return ReplayProvider.load(join(tmp, name), bus, () => main(1));
  };
  test("playsBackRepliesAndErrorsThenRunsOut", async () => {
    const p = recording("r.jsonl", '{"reply":"line one\\nline two"}\n\n{"error":"rate limited"}\n'), deltas: string[] = [];
    expect((await p.stream(REQ, t => deltas.push(t))).text).toBe("line one\nline two");
    expect(deltas).toEqual(["line one\n", "line two"]);
    expect(events.map(e => e.type)).toEqual(["model.request", "model.delta", "model.delta", "model.completed"]);
    await expect(p.stream(REQ, nothing)).rejects.toThrow(new ModelException("rate limited"));
    await expect(p.stream(REQ, nothing)).rejects.toThrow("no more replies");
    expect(events.at(-1)!.type).toBe("model.error");
  });
  test("requests are kept for the tests that ask for them, and not in the program, where a long session would keep every prompt", async () => {
    const own = ReplayProvider.ofReplies(["a", "b"], bus, () => main(1)), file = recording("k.jsonl", '{"reply":"a"}\n{"reply":"b"}\n');
    for (const p of [own, own.forAgent(() => ({ agent: "sub", turn: 1 })), file, file.forAgent(() => ({ agent: "sub", turn: 1 }))]) await p.stream(REQ, nothing);
    expect([own.requests, file.requests]).toEqual([[REQ, REQ], []]);
  });
  test("deltaMsPacesTheStreamedLines", async () => {
    const p = recording("paced.jsonl", '{"reply":"a\\nb\\nc","deltaMs":300}\n{"reply":"x\\ny","deltaMs":999999}\n'), at: number[] = [], start = performance.now();
    expect((await p.stream(REQ, () => at.push(performance.now() - start))).text).toBe("a\nb\nc");
    expect(at).toHaveLength(3);
    // The first line doesn't wait: at once here, and the pause is long enough for a busy machine to show it.
    expect(at[0]!).toBeLessThan(250);
    expect(Math.min(at[1]! - at[0]!, at[2]! - at[1]!)).toBeGreaterThanOrEqual(295);
    // A cancel ends the wait, which is a second at the most, with the word that a real provider has for it.
    setTimeout(() => p.cancel(), 100);
    const t0 = performance.now();
    await expect(p.stream(REQ, nothing)).rejects.toThrow(new ModelException("interrupted"));
    expect(performance.now() - t0).toBeLessThan(900);
    expect(events.at(-1)).toMatchObject({ type: "model.error", body: { message: "interrupted" } });
    expect(MAX_DELTA_MS).toBe(1000);
  });
  test("badRecordingLinesAreRejected", () => expect(() => recording("bad.jsonl", '{"text":"x"}\n')).toThrow('each line needs "reply" or "error"'));
  test("recordingRoundTrips", async () => {
    const f = join(tmp, "rec.jsonl"), rec = new RecordingProvider(ReplayProvider.ofReplies(["```js\n1\n```", "done"], bus, () => main(1)), f);
    await rec.stream(REQ, nothing);
    await rec.stream(REQ, nothing);
    await expect(rec.stream(REQ, nothing)).rejects.toThrow(ModelException);
    const again = ReplayProvider.load(f, bus, () => main(1));
    expect((await again.stream(REQ, nothing)).text).toBe("```js\n1\n```");
    expect((await again.stream(REQ, nothing)).text).toBe("done");
    await expect(again.stream(REQ, nothing)).rejects.toThrow("no more replies");
  });
  test("agents that share a recording take turns, each under its own name", async () => {
    const p = ReplayProvider.ofReplies(["a\nb", "c\nd"], bus, () => main(1)), other = p.forAgent(() => ({ agent: "sub", turn: 2 }));
    expect((await Promise.all([p.stream(REQ, nothing), other.stream(REQ, nothing)])).map(r => r.text)).toEqual(["a\nb", "c\nd"]);
    expect(events.map(e => e.agent)).toEqual([...Array(4).fill("main"), ...Array(4).fill("sub")]);
  });
});
