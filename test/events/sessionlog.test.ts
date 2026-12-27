import { describe, expect, test } from "bun:test";
import { appendFileSync, closeSync, ftruncateSync, openSync, readFileSync, unlinkSync, utimesSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import pkg from "../../package.json" with { type: "json" };
import { EventBus, main, newSessionId, toJson, type Event } from "../../src/events/bus.ts";
import { FOLDER, folderFor, projectFolder, read, SessionLog } from "../../src/events/sessionlog.ts";
import * as SessionLogs from "../../src/events/sessionlogs.ts";
import { VERSION } from "../../src/events/version.ts";
import { dir, exists, file, link, mode, SecondPath, temp } from "../support/help.ts";
import { validLog } from "../support/logcheck.ts";

const lines = (f: string): string[] => readFileSync(f, "utf8").replace(/\n$/, "").split("\n");
const turn = (b: EventBus, n: number, prompt: string): Event => b.publish(main(n), "turn.started", { prompt });

describe("SessionLogTest", () => {
  test("appendsEveryEventAndReadsBackInOrder", () => {
    const t = temp(), home = join(t, "home"), ws = dir(t, "ws"), bus = new EventBus(newSessionId()), published: Event[] = [];
    const log = SessionLog.open(home, ws, bus.session);
    bus.subscribe(log.accept);
    bus.subscribe(e => published.push(e));
    bus.publish(main(0), "session.started", { workspace: ws });
    for (let i = 0; i < 50; i++) bus.publish(main(1), "api.call", { api: "readFile", status: "ok", summary: `line ${i} "quoted"\n` });
    bus.publishGuest(main(1), '{"type":"agent.done"}');
    expect(log.path).toBe(join(home, ".jharness/sessions", projectFolder(ws), bus.session + ".jsonl"));
    expect(read(log.path)).toEqual(published.map(toJson));
    expect(validLog(log.path).length).toBe(52);
    log.close();
  });
  test("anEventAfterCloseWritesNothing", () => {
    const t = temp(), ws = dir(t, "ws"), bus = new EventBus("s-late"), notices: string[] = [], log = SessionLog.open(join(t, "home"), ws, bus.session);
    log.onNotice(n => notices.push(n));
    bus.subscribe(log.accept);
    bus.publish(main(0), "session.started", { workspace: ws });
    log.close();
    unlinkSync(log.path);
    bus.publish(main(1), "loop.nudged", { reason: "late" });
    expect(exists(log.path), "the closed log's file was made again, in a folder being deleted").toBe(false);
    expect(notices, "a closed log isn't a failing one").toEqual([]);
  });
  test("a slow disk holds up nothing, and is asked once for all that came meanwhile", async () => {
    const real = SessionLog.force, asked: ((e: Error | null) => void)[] = [];
    SessionLog.force = (_, done) => { asked.push(done); };
    try {
      const t = temp(), bus = new EventBus("s-slow"), notices: string[] = [], log = SessionLog.open(join(t, "home"), dir(t, "ws"), bus.session);
      log.onNotice(n => notices.push(n));
      bus.subscribe(log.accept);
      for (let i = 0; i < 50; i++) turn(bus, 1, "p" + i);
      expect(read(log.path).length, "each is with the system at once").toBe(50);
      expect(asked.length).toBe(1);
      asked[0]!(null);
      expect(asked.length, "once more, for the 49 after it").toBe(2);
      asked[1]!(null);
      expect(asked.length).toBe(2);
      turn(bus, 1, "a");
      asked[2]!(new Error("EIO: i/o error, fsync"));
      turn(bus, 1, "b");
      asked[3]!(new Error("EIO: i/o error, fsync"));
      expect(notices, "told once").toEqual([expect.stringContaining("is written, but not forced to the disk: ")]);
      expect(log.lost).toBe(0);
      turn(bus, 1, "c");
      log.close();
      asked[4]!(new Error("EBADF"));
      expect([asked.length, notices.length], "nothing after the close").toEqual([5, 1]);
      expect(read(log.path).length).toBe(53);
    } finally { SessionLog.force = real; }
  });
  test("a log that is closed gives its session back, also while the disk is still asked", async () => {
    const real = SessionLog.force, t = temp(), home = join(t, "home"), ws = dir(t, "ws"), held: { kill(): void; exited: Promise<number> }[] = [];
    // As a call under way does, a program that has the same open file keeps it open.
    SessionLog.force = fd => { held.push(Bun.spawn(["/bin/sleep", "20"], { stdio: ["ignore", "ignore", fd] })); };
    try {
      const log = SessionLog.open(home, ws, "s-again"), bus = new EventBus("s-again");
      bus.subscribe(log.accept);
      turn(bus, 1, "one");
      expect(held.length).toBe(1);
      expect(() => SessionLog.open(home, ws, "s-again")).toThrow("is open in another jharness");
      log.close();
      SessionLog.open(home, ws, "s-again").close();
    } finally {
      SessionLog.force = real;
      for (const p of held) { p.kill(); await p.exited; }
    }
  });
  test("foldersAre0700AndFileIs0600", () => {
    const t = temp(), home = join(t, "home"), log = SessionLog.open(home, dir(t, "ws"), "s-perm");
    log.close();
    expect(mode(log.path)).toBe("600");
    for (let p = dirname(log.path); p !== home; p = dirname(p)) expect(mode(p), p).toBe("700");
  });
  test("aProjectShownAtTwoPathsHasOneFolder", () => {
    const top = dir(temp(), "shown"), ws = dir(top, "project"), folder = projectFolder(ws), second = new SecondPath(top);
    try { second.show(); expect(projectFolder(second.of(ws))).toBe(folder); }
    finally { second.close(); }
  });
  test("projectFolderIsAReadableSlugOfTheRealPath", () => {
    const t = temp(), ws = dir(t, "ws");
    expect(projectFolder(link(join(t, "link"), ws)), "the real path").toBe(projectFolder(ws));
    const f = folderFor("/Users/xyz/projects/jharness.dev");
    expect(f).toMatch(/^users-xyz-projects-jharness\.dev-[0-9a-f]{7}$/);
    expect(f).toMatch(FOLDER);
    expect(folderFor("/home/dev/My Project (2)/ünïcode")).toMatch(/^home-dev-my-project-2-n-code-[0-9a-f]{7}$/);
    expect(folderFor("/")).toMatch(/^root-[0-9a-f]{7}$/);
    expect(folderFor("/.hidden/-x-/")).toMatch(/^hidden-x-[0-9a-f]{7}$/);
    const long = folderFor("/" + "abcdefghij/".repeat(20) + "my-app");
    expect(long.length).toBeLessThanOrEqual(88);
    expect(long).toMatch(FOLDER);
    expect(long, "a long path keeps its end").toMatch(/^[a-z][a-z-]*-my-app-[0-9a-f]{7}$/);
    expect(folderFor("/a/b"), "same slug, different hash").not.toBe(folderFor("/a-b"));
    for (const p of ["/a/b", "/a-b"]) expect(folderFor(p)).toStartWith("a-b-");
  });
  test("sessionIdsAreTheStartTimeAndFourHexCharacters", () => {
    const at = (s: string): string => newSessionId(Date.parse(s)), id = at("2026-11-24T10:52:26.789Z");
    expect(id).toMatch(/^s-2026-11-24T105226Z-[0-9a-f]{4}$/);
    expect(newSessionId()).toMatch(SessionLogs.ID);
    expect(id).toMatch(SessionLogs.ARG);
    expect(at("2026-11-24T10:52:26Z") < at("2026-12-01T00:00:00Z"), "ids sort by time").toBe(true);
  });
  test("streamChunksStayOffTheLog", () => {
    const t = temp(), bus = new EventBus("s-live"), live: Event[] = [], log = SessionLog.open(join(t, "home"), dir(t, "ws"), bus.session);
    bus.subscribe(log.accept);
    bus.subscribe(e => live.push(e));
    bus.publish(main(1), "model.request", { provider: "p", model: "m" });
    bus.publish(main(1), "model.thinking_delta", { text: "hmm" });
    bus.publish(main(1), "model.delta", { text: "Hi" });
    bus.publish(main(1), "model.completed", { provider: "p", model: "m", stopReason: "stop", text: "Hi", thinking: "hmm" });
    log.close();
    expect(live.length, "live subscribers see every event").toBe(4);
    expect(read(log.path)).toMatchObject([{ type: "model.request" }, { type: "model.completed", text: "Hi" }]);
  });
  test("a log written by 0.0.4 reads back, and its times too", () => {
    const f = file(join(temp(), "s.jsonl"), '{"id":"019a","ts":"2026-12-20T10:11:12.345678901Z","session":"s-1","agent":"main","turn":1,"source":"host","type":"model.completed","level":"none","provider":"p","model":"m","stopReason":"stop","costUsd":1.0E-4}\n');
    const e = read(f)[0] as Record<string, unknown>;
    expect(e["costUsd"]).toBe(0.0001);
    expect(Date.parse(e["ts"] as string)).toBe(Date.parse("2026-12-20T10:11:12.345Z"));
  });
});

describe("SessionLogsTest", () => {
  test("listsTheNewLayoutNewestFirstAndIgnoresTheOld", () => {
    const t = temp(), home = dir(t, "home"), ws = dir(t, "My Project");
    const older = newSessionId(Date.parse("2026-11-24T09:00:00Z")), newer = newSessionId(Date.parse("2026-11-24T10:52:26Z"));
    const logs = join(SessionLogs.root(home), projectFolder(ws));
    for (const id of [older, newer]) {
      const log = SessionLog.open(home, ws, id);
      expect(log.path).toBe(join(logs, id + ".jsonl"));
      log.close();
    }
    expect(projectFolder(ws)).toContain("-my-project-");
    file(join(logs, "s-mwuebe36-7a5e1613eab1.jsonl"), "{}\n");
    const old = file(join(SessionLogs.root(home), "c8167f02dd776b79", "s-mwuebe36-7a5e1613eab1.jsonl"), "{}\n");
    const here = SessionLogs.project(home, ws);
    expect(here.map(e => e.id), "old ids are ignored").toEqual([newer, older]);
    expect(here[0]!.started).toBe(Date.parse("2026-11-24T10:52:26Z"));
    expect(SessionLogs.all(home).length, "old folders are ignored").toBe(2);
    expect(exists(old), "and not removed").toBe(true);
    expect(SessionLogs.resolve(home, ws, "last")).toBe(join(logs, newer + ".jsonl"));
    expect(SessionLogs.resolve(home, ws, older.slice(0, 16))).toBe(join(logs, older + ".jsonl"));
    expect(() => SessionLogs.resolve(home, ws, "../x")).toThrow("no such file: ");
    expect(() => SessionLogs.resolve(home, ws, "s_1")).toThrow("not a session id");
    expect(() => SessionLogs.resolve(home, ws, "s-2026-11-24T")).toThrow(`s-2026-11-24T matches 2 sessions: ${newer}, ${older}`);
  });
  test("sessionsStartedInTheSameSecondKeepTheirOrder", () => {
    const t = temp(), home = dir(t, "home"), ws = dir(t, "ws"), at = Date.parse("2026-11-24T10:00:00Z") / 1000, ids = ["s-2026-11-24T100000Z-ffff", "s-2026-11-24T100000Z-0000"];
    for (const [i, id] of ids.entries()) {
      const log = SessionLog.open(home, ws, id);
      log.close();
      utimesSync(log.path, at + i * 0.4, at + i * 0.4);
    }
    expect(SessionLogs.project(home, ws)[0]!.id, "the one written last is last").toBe(ids[1]!);
  });
});

describe("SessionLogChaosTest", () => {
  test("aFullDiskLeavesNoHalfLineAndTheEventStillReachesTheOthers", () => {
    const f = file(join(temp(), "s.jsonl"), ""), fd = openSync(f, "a"), notices: string[] = [], seen: string[] = [], bus = new EventBus("s-full");
    let full = false;
    const log = new SessionLog(f, {
      // Writes half the line, as a disk that fills up does.
      write: b => {
        writeSync(fd, b, 0, full ? b.length >> 1 : b.length);
        if (full) throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
      },
      close: () => closeSync(fd),
    });
    log.onNotice(n => notices.push(n));
    bus.subscribe(log.accept);
    bus.subscribe(e => seen.push(e.type));
    turn(bus, 1, "one");
    full = true;
    turn(bus, 1, "two");
    turn(bus, 1, "three");
    expect(seen, "the log's failure doesn't stop the others").toEqual(["turn.started", "turn.started", "turn.started"]);
    expect(notices, "told once").toEqual([`cannot write the session log ${f}: No space left on device; events are not being saved`]);
    expect(log.lost).toBe(2);
    full = false;
    turn(bus, 1, "four");
    expect(notices[1]).toBe("the session log is written again; 2 events were lost");
    log.close();
    expect(lines(f).map(l => JSON.parse(l).prompt)).toEqual(["one", "four"]);
    expect(read(f).length).toBe(2);
  });
  test("aTornLastLineFromACrashIsCutOffWhenTheLogIsOpenedAgain", () => {
    const t = temp(), home = join(t, "home"), ws = dir(t, "ws"), write = (prompt: string): string => {
      const bus = new EventBus("s-torn"), log = SessionLog.open(home, ws, bus.session);
      bus.subscribe(log.accept);
      turn(bus, 1, prompt);
      log.close();
      return log.path;
    };
    const f = write("one");
    // A crash in the middle of a line, longer than one block that is read back.
    for (const torn of ['{"id":"0193","ts":"20', '{"id":"' + "é".repeat(9000)]) {
      const before = lines(f).length;
      appendFileSync(f, torn);
      expect(read(f).length, "a reader skips the torn tail").toBe(before);
      write("two");
      expect(lines(f).length).toBe(before + 1);
      expect(read(f).length).toBe(before + 1);
    }
    writeFileSync(f, "no line end at all");
    write("three");
    expect(read(f)).toMatchObject([{ prompt: "three" }]);
  });
  test("aBrokenLineInTheMiddleIsStillAnError", () => {
    const f = file(join(temp(), "bad.jsonl"), '{"a":1}\nnot json\n{"b":2}\n');
    expect(() => read(f)).toThrow("invalid JSON: Unrecognized token 'not'");
  });
  test("a write that fails once the file was cut short leaves the file alone", () => {
    const f = file(join(temp(), "s.jsonl"), "{}\n"), bus = new EventBus("s"), fd = openSync(f, "r+");
    const log = new SessionLog(f, { write: () => { ftruncateSync(fd, 0); throw new Error("gone"); }, close: () => closeSync(fd) });
    bus.subscribe(log.accept);
    turn(bus, 1, "x");
    log.close();
    expect(readFileSync(f, "utf8")).toBe("");
  });
});

describe("VersionTest", () => {
  test("theVersionIsTheRootPoms", () => {
    expect(VERSION).toBe(pkg.version);
    expect(VERSION).toMatch(/^[0-9]+\.[0-9]+\.[0-9]+(-SNAPSHOT|-preview\.[1-9][0-9]*)?$/);
  });
});
