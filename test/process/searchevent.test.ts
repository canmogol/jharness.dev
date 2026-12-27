// Spec 233: rg reads the deny list in ways of its own and prints some of what the file policy then leaves out of a call's answer. The event of its run holds
// only what the file policy shows.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync } from "node:fs";
import { DEFAULTS } from "../../src/config/timeouts.ts";
import { EventBus, main, type Event } from "../../src/events/bus.ts";
import { Cancel, Interrupted } from "../../src/process/cancel.ts";
import { Executable, resolve } from "../../src/process/executables.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { ProcessRunner } from "../../src/process/runner.ts";
import { EVENT_FILES, MAX, MORE, RipgrepSearch, search, type Search } from "../../src/process/search.ts";
import { DenyList } from "../../src/security/denylist.ts";
import { FilePolicy } from "../../src/security/filepolicy.ts";
import { Workspace } from "../../src/security/workspace.ts";
import { cleanUp, dir, file } from "../support/help.ts";
import { box, failure, policyOf, sandbox } from "../support/sandbox.ts";
import { until } from "../support/until.ts";

afterEach(cleanUp);
describe.skipIf(resolve("rg", null) === null)("SearchEventTest", () => {
  let root: string, mount: string, run: ProcessRunner, files: FilePolicy, s: Search, events: Event[];
  /** The searches with another limit of time, and another rg. */
  const other = (o: { ms?: number; rg?: string }): Search => new RipgrepSearch(run, o.rg === undefined ? resolve("rg", null)! : new Executable("rg", o.rg), new Workspace(root), o.ms ?? 60_000,
    files.denyList, { places: () => files.hiddenPlaces(), hidden: p => files.hidden(p) });
  beforeEach(async () => {
    const b = box();
    root = b.ws;
    mount = dir(b.tmp, "lib");
    for (const [f, text] of [["a/closed/hiddenname.txt", "word hiddentext\n"], ["a/open.txt", "word opentext\n"], ["node_modules/pkg/server.key", "word builttext\n"]] as const) file(`${root}/${f}`, text);
    file(mount + "/certs/hiddenprod.txt", "word hiddentext\n");
    file(mount + "/certs/open.txt", "word opentext\n");
    events = [];
    const bus = new EventBus("s"), ws = new Workspace(root);
    bus.subscribe(e => { events.push(e); });
    files = new FilePolicy(ws, { mounts: [mount], deny: ["closed/**", "certs/hiddenprod.txt"], home: b.home });
    run = new ProcessRunner(bus, () => main(1), 30_000, await sandbox(policyOf(b)));
    s = search(ws, run, DEFAULTS, files.denyList, () => files.mounts, { places: () => files.hiddenPlaces(), hidden: p => files.hidden(p) });
  });
  const completed = (): Event["body"] => events.findLast(e => e.type === "process.completed")!.body;
  /** The output in the last event, which holds nothing hidden. */
  const shown = (): string => {
    const out = completed()["output"] as string;
    expect(out).not.toMatch(/hidden|\/closed/);
    return out;
  };

  test("theEventLeavesOutWhatTheFilePolicyHides", async () => {
    for (const d of [root, root + "/a", mount, mount + "/certs"]) {
      await s.grep("word", d, { max: 100 });
      expect(shown(), d).toContain("opentext");
      expect(shown()).toContain('"type":"summary"');
      await s.listFiles(d, { max: 100 });
      expect(shown(), d).toContain("open.txt\0");
    }
    await s.grepOutside("word", ["node_modules"], 100);
    expect(shown()).toContain("opentext");
    // Only hidden files match.
    await s.grep("hiddentext", mount, { max: 100 });
    expect(shown()).not.toContain('"match"');
    await s.listFiles(mount, { glob: "hidden*", max: 100 });
    expect(shown()).toBe("");
  });
  // A build folder's own files are ordinary ones for a search in it.
  test("theEventKeepsABuildFoldersFiles", async () => {
    const built = root + "/node_modules";
    await s.grep("word", built, { max: 100, givenInBuildFolder: true });
    expect(shown()).toContain("builttext");
    await s.listFiles(built, { max: 100, givenInBuildFolder: true });
    expect(shown()).toContain("server.key");
  });
  test("theEventKeepsAnErrorThatEndsTheSearch", async () => {
    expect(await failure(() => s.grep("(", root))).toBeInstanceOf(OperationException);
    expect(shown()).toContain("regex");
    expect(await failure(() => s.listFiles(root, { glob: "{" }))).toBeInstanceOf(OperationException);
    expect(shown()).toContain("glob");
  });
  /** An rg that prints what the real one would, and then waits. */
  const slow = (): string => {
    // By its path: a Mac's rg lies where a sandboxed process doesn't look.
    const f = file(root + "/slow-rg", `#!/bin/sh\n'${resolve("rg", null)!.path}' "$@"\nexec sleep 60\n`);
    chmodSync(f, 0o700);
    return f;
  };
  // What a stopped search had printed goes the same way.
  test("aStoppedSearchsEventLeavesItOutToo", async () => {
    const late = other({ ms: 6000, rg: slow() });
    expect((await failure(() => late.grep("word", root))).message).toContain("timed out");
    expect(completed()["timedOut"]).toBeTrue();
    expect(shown()).toContain("opentext");
    expect((await failure(() => late.listFiles(root))).message).toContain("timed out");
    expect(shown()).toContain("open.txt");
    const long = other({ rg: slow() });
    for (const [call, says] of [[() => long.grep("word", root), "opentext"], [() => long.listFiles(root), "open.txt"]] as const) {
      const stop = new AbortController(), n = events.filter(e => e.type === "process.completed").length;
      const ended = failure(() => Cancel.by(stop.signal, (): Promise<unknown> => call()));
      await until("rg to start", () => events.filter(e => e.type === "process.started").length > n);
      await Bun.sleep(1500); // for what it prints: nothing tells when it has
      stop.abort();
      expect(await ended).toBeInstanceOf(Interrupted);
      expect(completed()["cancelled"]).toBeTrue();
      expect(shown()).toContain(says);
    }
  }, 60_000);
  // The file policy is asked about each file, so an event doesn't hold every one of a large search.
  test("anEventHoldsSoManyFilesAtMost", async () => {
    for (let i = 0; i < EVENT_FILES + 5; i++) file(`${root}/many/f${i}.txt`, "often\noften\n");
    const many = root + "/many";
    expect((await s.grep("often", many, { max: MAX })).matches).toHaveLength(2 * (EVENT_FILES + 5));
    expect(shown().split('"type":"match"').length - 1).toBe(2 * EVENT_FILES);
    expect(shown()).toEndWith(MORE);
    expect((await s.listFiles(many, { max: MAX })).files).toHaveLength(EVENT_FILES + 5);
    expect(shown().split("\0").length - 1).toBe(EVENT_FILES);
    expect(shown()).toEndWith(MORE);
  }, 30_000);
  // A record that was cut off, and a path that isn't text, can't be asked about.
  test("whatCantBeReadIsLeftOut", async () => {
    const f = file(root + "/fake-rg", `#!/bin/sh
case "$*" in *--json*)
  printf '%s\\n' '{"type":"match","data":{"path":{"bytes":"aGlkZGVu"},"lines":{"text":"hidden"}}}'
  printf '%s\\n' 'rg: hidden warning'
  printf '%s' '{"type":"match","data":{"path":{"text":"a/open.txt"},"lines":{"text":"hid';;
*) printf './a/open.txt\\000./a/x\\377\\000rg: hidden warning\\n./a/open.txt\\000./a/hid';;
esac
exit 2
`);
    chmodSync(f, 0o700);
    const fake = new RipgrepSearch(run, new Executable("rg", f), new Workspace(root), 60_000, new DenyList([]));
    await fake.grep("word", root);
    expect(completed()["output"]).toBe("");
    // The original repeats the cut-off end as rg's words.
    expect(await fake.listFiles(root)).toEqual({ files: ["a/open.txt", "a/x\ufffd"], truncated: true });
    expect(completed()["output"]).toBe("./a/open.txt\0");
  });
  // New here: the session has one thread, and a policy that fails must not keep the event back. The answer asks it too, so there is none.
  test("a policy that fails leaves the event without output, and the call without an answer", async () => {
    const x = new RipgrepSearch(run, resolve("rg", null)!, new Workspace(root), 60_000, files.denyList, { places: () => [], hidden: () => { throw new Error("no"); } });
    expect((await failure(() => x.grep("word", root + "/a"))).message).toBe("no");
    expect(completed()["output"]).toBe("");
  });
});
