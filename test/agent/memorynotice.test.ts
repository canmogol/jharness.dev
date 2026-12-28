// Spec 247: what a session says of its container's memory at the start.
import { afterEach, expect, test } from "bun:test";
import { memoryNotice } from "../../src/agent/memorynotice.ts";
import { MB, memoryLimitForTests, type MemoryLimit } from "../../src/events/memorylimit.ts";
import { cleanUp } from "../support/help.ts";
import { open } from "./opened.ts";

afterEach(() => { memoryLimitForTests(undefined); cleanUp(); });
const limited = (mb: number, container = true): MemoryLimit => ({ bytes: mb * MB, fits: mb * MB, version: 1, folder: "/nowhere", container });
const about = (all: readonly string[]): string[] => all.filter(n => n.includes("of memory"));

test("the sentences, with their numbers", () => {
  const LITTLE = " That is too little: the system may end JHarness in the middle of its work.", MORE = " Give it 512 MB or more, and 2 GB or more for builds.";
  const cut = (mb: number, heap: number, of = "256"): string => `This container may use ${mb} MB of memory. JHarness keeps 128 MB for itself, so agent code gets ${heap} MB for a run instead of ${of} MB.${MORE}`;
  expect(memoryNotice(limited(300), 256 * MB)).toBe(cut(300, 172));
  expect(memoryNotice(limited(192), 256 * MB)).toBe(cut(192, 64));
  expect(memoryNotice(limited(191), 256 * MB)).toBe(cut(191, 64) + LITTLE);
  expect(memoryNotice(limited(384), 256 * MB)).toBeNull();
  expect(memoryNotice(limited(1024), 2048 * MB), "a setting that doesn't fit").toBe(cut(1024, 896, "2,048").replace("1024", "1,024"));
  // Nothing is cut there, and it is too little all the same.
  expect(memoryNotice(limited(150), 32 * MB)).toBe(`This container may use 150 MB of memory.${MORE}${LITTLE}`);
  expect(memoryNotice(limited(300, false), 256 * MB)).toStartWith("Programs in this session may use 300 MB of memory together. JHarness keeps");
  expect(memoryNotice(null, 256 * MB)).toBeNull();
});
test("a session says it once, and has an event for it", async () => {
  memoryLimitForTests(limited(300));
  await using s = await open({ replies: ["Ended."] });
  expect(s.of("memory.limit")).toEqual([{ limitBytes: 300 * MB, heapBytes: 172 * MB, cgroup: 1 }]);
  expect(about(s.session.takeStartNotices())).toHaveLength(1);
  await s.turn("go");
  expect(about(s.of("session.log_notice").map(b => String(b["notice"])))).toHaveLength(1);
});
test("one with room says nothing but in the event, and without a limit there is none", async () => {
  memoryLimitForTests(limited(4096));
  await using s = await open({ replies: ["Ended."] });
  expect(s.of("memory.limit")).toEqual([{ limitBytes: 4096 * MB, heapBytes: 256 * MB, cgroup: 1 }]);
  expect(about(s.session.takeStartNotices())).toEqual([]);
  memoryLimitForTests(null);
  await using t = await open({ replies: ["Ended."] });
  expect(t.of("memory.limit")).toEqual([]);
  expect(about(t.session.takeStartNotices())).toEqual([]);
});
