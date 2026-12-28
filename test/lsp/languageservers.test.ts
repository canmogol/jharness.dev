// The session's language servers against a fake server (python3) in the real OS sandbox: diagnostics after a step, a slow start, a crash
// and its one restart, limits, idle and /lsp off, trust, and no process left behind.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, lstatSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { MINUTE } from "../../src/config/units.ts";
import { parseExact, write } from "../../src/events/json.ts";
import { memoryLimitForTests } from "../../src/events/memorylimit.ts";
import { words } from "../../src/events/pieces.ts";
import { Failed, type Project } from "../../src/lsp/codeedits.ts";
import { diagnostic, GET_MISSING, missesFromMaven, type Diagnostic } from "../../src/lsp/diagnostics.ts";
import { HEAD, overLimit, type LanguageServers } from "../../src/lsp/languageservers.ts";
import { cause } from "../../src/lsp/lspserver.ts";
import { Refused } from "../../src/lsp/workspaceedits.ts";
import { Cancel } from "../../src/process/cancel.ts";
import { descendants, stillRuns } from "../../src/process/runner.ts";
import { Caller } from "../../src/security/permissions.ts";
import { cleanUp, dir, file, mode } from "../support/help.ts";
import { failure, outsideTmp, processesWith } from "../support/sandbox.ts";
import { REASON, shortMemory } from "../support/shortmemory.ts";
import { until } from "../support/until.ts";
import { Kit, settings, wordSearch } from "./help.ts";

let k: Kit;
beforeEach(async () => { k = await Kit.start(); });
afterEach(async () => {
  const left = await k.close();
  cleanUp();
  expect(left, "no process is left").toEqual([]);
});
const timed = async (what: () => Promise<unknown>): Promise<number> => { const t = performance.now(); await what(); return performance.now() - t; };
const renameFoo = (l: LanguageServers, project: Project = wordSearch(k.ws)) => l.code.rename(join(k.ws, "a.fake"), { symbol: "foo" }, "bar", project);

describe("LanguageServersTest", () => {
  test("diagnosticsFollowTheStepThatEditedTheFile", async () => {
    const l = k.servers();
    expect(k.of("process.started"), "nothing starts before an edit").toEqual([]);
    const out = await k.step(l, 1, "src/a.fake", "fine\nan ERROR here\nWARN me\n");
    expect(out).toBe(`\n\n${HEAD}\n- fake (python3): 1 error, 1 warning (checked src/a.fake)\n  - src/a.fake:2:4: error: found ERROR … [fake 7]\n`
      + "  - src/a.fake:3:1: warning: found WARN … [fake 7]");
    expect(k.of("process.started"), "no network by default").toMatchObject([{ executable: "python3", network: false }]);
    expect(k.of("lsp.started")).toHaveLength(1);
    expect(k.of("lsp.diagnostics")).toMatchObject([{ errors: 1, warnings: 1, outcome: "settled", step: 1, files: 1, shown: 2, late: false }]);
    expect(l.describe().flat(), "errors come first in a report, then warnings").toEqual(expect.arrayContaining([["error", "1 error"], ["warning", "1 warning"],
      ["error", "- src/a.fake:2:4: error: found ERROR … [fake 7]"], ["warning", "- src/a.fake:3:1: warning: found WARN … [fake 7]"]]));
    // A second step changes the file in the same server, now clean.
    expect(await k.step(l, 2, "src/a.fake", "fine\n")).toContain("- fake (python3): no errors or warnings in src/a.fake");
    expect(k.of("lsp.started"), "still the same server").toHaveLength(1);
    // A step that edits nothing it checks adds nothing.
    expect(await k.step(l, 3, "notes.txt", "x")).toBe("");
    expect(await k.step(l, 4)).toBe("");
    expect(l.describe().map(words).join("\n")).toContain("fake (python3): running in ., 1 file open");
    // What /lsp colors (spec 243): the state, and a count above 0.
    expect(l.describe()).toContainEqual(["  ", ["code", "fake (python3)"], ": ", "", ["step", "running"], " in ., 1 file open"]);
    // A deleted file is closed in the server, and there is nothing to wait for.
    rmSync(join(k.ws, "src/a.fake"));
    l.beginStep("main");
    k.changed("src/a.fake", undefined, { deleted: true });
    expect(await timed(async () => expect(await l.afterStep({ agent: "main", turn: 1 }, 5)).toBe(""))).toBeLessThan(5000);
    await until("the close", () => l.describe().map(words).join("\n").includes("fake (python3): running in ., 0 files open"));
  });

  // A publication for a version of a file that was closed since arrives late; it is dropped, so the reopened file (from version 1 again)
  // gets its diagnostics at once instead of waiting until the step's limit.
  test("aLatePublicationForAClosedFileDoesntHideTheReopenedOnes", async () => {
    const l = k.servers({}, ["--late-on-close"]);
    for (let i = 1; i <= 3; i++) await k.step(l, i, "a.fake", `fine ${i}\n`);
    rmSync(join(k.ws, "a.fake"));
    l.beginStep("main");
    k.changed("a.fake", undefined, { deleted: true });
    expect(await l.afterStep({ agent: "main", turn: 1 }, 4)).toBe("");
    await Bun.sleep(800); // real time: the server sends it 0.3 s after the close, and nothing tells the host it came
    let out = "";
    expect(await timed(async () => { out = await k.step(l, 5, "a.fake", "an ERROR again\n"); }), "no wait until the step's limit").toBeLessThan(5000);
    expect(out).toContain("a.fake:1:4: error: found ERROR");
    expect(out).not.toContain("late for a closed file");
    expect(k.of("lsp.diagnostics").at(-1)).toMatchObject({ outcome: "settled" });
  });

  test("otherFilesAndTheCap", async () => {
    const markers = { rootMarkers: ["fake.root"] };
    file(join(k.ws, "app/fake.root"), "");
    const out = await k.step(k.servers({ ...markers, maxDiagnostics: 2 }), 1, "app/a.fake", "ERROR one\nERROR two\nBREAKS b.fake\n");
    for (const says of ["3 errors, 0 warnings", "app/a.fake:1:1: error",
      "  - 1 more not shown (languageServers.fake.maxDiagnostics)"]) expect(out).toContain(says);
    expect(out, "the other file's error is past the cap").not.toContain("app/b.fake");
    expect(k.of("lsp.started")).toMatchObject([{ root: "app" }]);
    const other = await k.step(k.servers({ ...markers, maxDiagnostics: 5 }), 1, "c.fake", "BREAKS d.fake\n");
    expect(other).toContain("1 error, 0 warnings (checked c.fake)");
    expect(other).toContain("  - d.fake:1:1: error: broken by an edit elsewhere [fake]");
  });

  test("aSlowServerReportsWithALaterStep", async () => {
    const l = k.servers({ wait: "1s" }, ["--slow-init", "3"]);
    let out = "";
    expect(await timed(async () => { out = await k.step(l, 1, "a.fake", "ERROR\n"); }), "the step waited at most about its wait").toBeLessThan(3000);
    expect(out).toContain("- fake (python3): still starting; its diagnostics come with a later step");
    await until("the server to start", () => k.of("lsp.started").length > 0);
    const end = performance.now() + 10_000;
    while (!out.includes("- fake (python3) (for earlier edits): 1 error, 0 warnings (checked a.fake)")
      && performance.now() < end) { await Bun.sleep(20); out = await k.step(l, 2); }
    expect(out).toContain("(for earlier edits): 1 error, 0 warnings (checked a.fake)");
  }, 20_000);

  // It is the session's: neither Esc in the step that needed it ends its start, nor does it get that step's agent's name and password.
  test("a start outlives the step that began it", async () => {
    const l = k.servers({}, ["--slow-init", "1"]), esc = new AbortController();
    let as = "";
    l.beforeStart = () => { as = Caller.current(); };
    const step = Caller.as("sub-1", () => Cancel.by(esc.signal, () => k.step(l, 1, "a.fake", "ERROR\n")));
    await until("the start", () => k.of("process.started").length > 0);
    esc.abort();
    expect(await step).toContain("still starting");
    await until("the server to start", () => k.of("lsp.started").length > 0);
    expect([as, k.of("lsp.stopped")]).toEqual(["main", []]);
  });

  test("aCrashRestartsOnceThenTurnsItOff", async () => {
    const l = k.servers({}, ["--crash-on-open"]);
    expect(await k.step(l, 1, "a.fake", "x\n")).toContain("- fake (python3): stopped while checking");
    await until("the second crash", () => k.of("lsp.stopped").some(b => b["disabled"]));
    const stops = k.of("lsp.stopped");
    expect(stops[0]).toMatchObject({ restarting: true, reason: "crashed" });
    expect(stops.at(-1)!["message"]).toMatch(/exit|ended/);
    expect(await k.step(l, 2, "a.fake", "y\n")).toContain("- fake (python3): off for this session: it stopped twice; last: ");
    expect(await k.step(l, 3, "a.fake", "z\n"), "said once").toBe("");
    expect(k.of("process.started"), "started twice, never a third time").toHaveLength(2);
    expect(l.describe().map(words).join("\n")).toContain("off for this session: it stopped twice");
    expect(l.describe().flat()).toContainEqual(["error", expect.stringContaining("off for this session: it stopped twice")]);
  });

  // Spec 247: in a container whose memory runs out.
  test.if(process.platform === "linux")("a server that is ended for want of memory says so, and starts once more", async () => {
    const m = shortMemory();
    try {
      const l = k.servers();
      await k.step(l, 1, "a.fake", "fine\n");
      m.runsShort();
      await until("its end", () => k.of("lsp.stopped").length > 0);
      m.uses(100 << 20);
      expect(k.of("lsp.stopped")).toMatchObject([{ restarting: true, reason: "crashed", message: expect.stringContaining("it was ended: " + REASON) }]);
      expect(await k.step(l, 2, "a.fake", "an ERROR\n")).toContain("1 error");
    } finally { memoryLimitForTests(undefined); }
  });
  test("aServerThatNeverAnswersFailsItsStart", async () => {
    await k.step(k.servers({ start: "5s", wait: "1s" }, ["--no-init"]), 1, "a.fake", "x\n");
    await until("the failed start", () => k.of("lsp.stopped").length > 0);
    expect(k.of("lsp.stopped")[0]!["message"]).toContain("initialize took longer than 5 s");
  }, 20_000);

  // Here the start waits until close has stopped the server; close must not end before the start is over and its process gone.
  test("aStartStillRunningWhenTheSessionClosesLeavesNothing", async () => {
    const l = k.servers();
    let begun = false;
    l.beforeStart = async () => { begun = true; await until("the stop", () => k.of("lsp.stopped").some(b => b["reason"] === "exit")); };
    const edit = k.step(l, 1, "a.fake", "x\n");
    await until("the start", () => begun);
    await l.close();
    const started = k.of("process.started").length;
    expect(started, "the start had run by the time close ended").toBe(1);
    expect(k.of("process.completed"), "every process it started is gone").toHaveLength(started);
    expect(await k.close()).toEqual([]);
    await edit;
  });

  test("limitsAndIdle", async () => {
    const l = k.servers({ memory: "64MB" }, ["--hog", "200"]);
    await k.step(l, 1, "a.fake", "x\n");
    for (const end = performance.now() + 20_000; !k.of("lsp.stopped").some(b => b["reason"] === "limit")
      && performance.now() < end; await Bun.sleep(20)) await l.watchOnce();
    expect(k.of("lsp.stopped")[0]!["message"]).toStartWith("it used more than 64 MB of memory");

    const idle = k.servers();
    await k.step(idle, 1, "b.fake", "x\n");
    await idle.watchOnce(performance.now() + 16 * MINUTE);
    expect(k.of("lsp.stopped").at(-1)).toMatchObject({ reason: "idle", message: "not used for 15m" });
    expect(idle.processes).toEqual([]);
    expect(await k.step(idle, 2, "b.fake", "ERROR\n"), "an edit starts it again").toContain("1 error");
  }, 40_000);

  test("overLimitNamesTheSetting", () => {
    const s = settings({ fake: { command: "x", files: ["*.f"], memory: "128MB", cpu: "10s" } }).get("fake")!, MB = 1 << 20;
    expect(overLimit(s, { residentBytes: 100 * MB, cpu: 9000 })).toBeNull();
    expect(overLimit(s, { residentBytes: 129 * MB, cpu: 0 })).toBe("it used more than 128 MB of memory (languageServers.fake.memory)");
    expect(overLimit(s, { residentBytes: -1, cpu: 11_000 })).toBe("it used more than 10s of CPU time (languageServers.fake.cpu)");
  });

  test("offAndOn", async () => {
    const l = k.servers();
    await k.step(l, 1, "a.fake", "x\n");
    expect(l.processes).toHaveLength(1);
    await l.turn(false, "user");
    expect(l.processes).toEqual([]);
    expect(await processesWith(k.script)).toEqual([]);
    expect(await k.step(l, 2, "a.fake", "ERROR\n")).toBe("");
    expect(words(l.describe()[0]!)).toContain("off for this session");
    await l.turn(true, "user");
    expect(await k.step(l, 3, "a.fake", "ERROR\n")).toContain("1 error");
    expect(k.of("lsp.toggled")).toEqual([{ on: false, by: "user" }, { on: true, by: "user" }]);
  });

  test("a server with network can't show the proxy's password", async () => {
    const { k: net, proxy } = await Kit.withProxy();
    try {
      const out = await net.step(net.servers({ network: true }, ["--tell", "HTTPS_PROXY"]), 1, "a.fake", "x\n");
      expect(out).toContain(`HTTPS_PROXY is http://jharness:***@127.0.0.1:${proxy.port}`);
      expect(out).not.toContain(proxy.password);
    } finally { expect(await net.close()).toEqual([]); await proxy.close(); }
  });

  // Without a sandbox there is no route to the proxy either, which is what it would say then.
  test("without an OS sandbox the reason is the sandbox's, also for a server with network", async () => {
    const { k: none, reason } = await Kit.withoutSandbox();
    const out = await none.step(none.servers({ network: true }), 1, "a.fake", "x\n");
    expect(out).toContain(`it couldn't start: cannot run python3: no OS sandbox (${reason})`);
    expect(await none.close()).toEqual([]);
  });

  test("a server's cache folder is its owner's alone", () => {
    const l = k.servers(), before = process.umask(0);
    try { expect(mode(l.cacheFor("fake", k.ws))).toBe("700"); }
    finally { process.umask(before); }
  });

  test("diagnostics that are ten minutes late aren't waited for", async () => {
    const l = k.servers({ wait: "1s" }, ["--loads", "2"]), real = performance.now.bind(performance);
    let later = 0;
    const clock = spyOn(performance, "now").mockImplementation(() => real() + later);
    try {
      expect(await k.step(l, 1, "a.fake", "ERROR\n")).toContain("no diagnostics yet");
      await until("them", () => k.of("lsp.started").length > 0);
      await Bun.sleep(2500); // real time: the server says nothing while it loads
      later = 11 * MINUTE;
      expect(await k.step(l, 2)).toBe("");
    } finally { clock.mockRestore(); }
  });

  test("a start that waits for another one doesn't come after the close", async () => {
    const l = k.servers({ rootMarkers: ["fake.root"] }), free = Promise.withResolvers<void>();
    let begun = 0;
    l.beforeStart = () => { begun++; return free.promise; };
    for (const d of ["one", "two"]) { k.write(d + "/fake.root", ""); k.write(d + "/a.fake", "x\n"); }
    l.beginStep("main");
    k.changed("one/a.fake");
    k.changed("two/a.fake");
    const step = l.afterStep({ agent: "main", turn: 1 }, 1);
    await until("the first", () => begun === 1);
    const close = l.close();
    free.resolve();
    await close;
    await step;
    expect([begun, k.of("process.started").length, k.of("process.completed").length]).toEqual([1, 1, 1]);
  });

  test("anUntrustedProjectStartsNone", async () => {
    const l = k.servers({}, [], false);
    expect(await k.step(l, 1, "a.fake", "ERROR\n")).toBe("");
    expect(k.of("process.started")).toEqual([]);
    expect(words(l.describe()[0]!)).toContain("untrusted project");
    expect(l.any).toBeFalse();
  });

  test("closeLeavesNoProcess", async () => {
    const l = k.servers();
    await k.step(l, 1, "a.fake", "x\n");
    const tree = l.processes.flatMap(p => descendants(p));
    expect(l.processes).toHaveLength(1);
    await l.close();
    await until("every process to end", () => !tree.some(stillRuns));
    expect(k.of("lsp.stopped")).toMatchObject([{ reason: "exit", message: "the session ended" }]);
  });

  test("theServerCantReadHiddenHomeFiles", async () => {
    const { home } = k.box;
    for (const p of [file(join(home, ".ssh/id_ed25519"), "CANARY-SECRET-166"), file(join(home, ".npmrc"), "//registry/:_authToken=CANARY-TOKEN-166")]) {
      const l = k.servers({}, ["--read", p]), out = await k.step(l, 1, "a.fake", "x\n");
      expect(out).toContain("warning: read ");
      expect(out).not.toContain("CANARY");
      await l.close();
    }
  });

  test("aProjectThatDoesntLoadSaysWhy", async () => {
    k.write("fake.root", "x\n");
    const l = k.servers({ rootMarkers: ["fake.root"], wait: "1s" }, ["--project-error"]);
    expect(await k.step(l, 1, "a.fake", "fine\n")).toContain("fake.root:1:1: error: Plugin p:1 could not be resolved");
    const again = await k.step(l, 2, "a.fake", "still fine\n");
    expect(again).toContain("no diagnostics yet within 1.0 s; the server couldn't load the project: fake.root:1:1: error: Plugin p:1 could not be resolved");
    expect(again).not.toContain("come with a later step");
  });

  const error = (message: string): Diagnostic => diagnostic(parseExact(write({ severity: 1, message })));
  test("onlyAMissingArtifactSaysHowToGetIt", () => {
    const plugin = "CoreException: Could not calculate build plan: Plugin org.apache.maven.plugins:maven-compiler-plugin:3.15.0 or one of its dependencies could not be resolved:\n\tThe following artifacts";
    for (const m of [plugin, "Offline / Missing artifact org.apache.commons:commons-lang3:jar:3.18.0",
      "Project build error: Non-resolvable parent POM for a:a:1: The following artifacts could not be resolved: org.springframework.boot:spring-boot-starter-parent:pom:3.5.0 (absent): Cannot access central"]) {
      expect(missesFromMaven("/w/pom.xml", error(m)), m).toBeTrue();
      expect(missesFromMaven("/w/A.java", error(m)), "not a pom.xml").toBeFalse();
    }
    for (const m of ["Project build error: Non-parseable POM /w/pom.xml: unexpected character",
      "Project build error: 'dependencies.dependency.version' for a:b:jar is missing.",
      "Plugin execution not covered by lifecycle configuration: a:b:1:run (execution: default, phase: compile)",
        "Plugin $(run this):b:1 or one of its dependencies could not be resolved",
      "Missing artifact ; run `this`:b:1", "x".repeat(5000) + plugin]) expect(missesFromMaven("/w/pom.xml", error(m)), m).toBeFalse();
  });

  test("aStepSaysHowToGetAMissingPlugin", async () => {
    k.write("pom.xml", "x\n");
    const l = k.servers({ wait: "1s", rootMarkers: ["pom.xml"] }, ["--project-error", "--maven-error"]);
    for (let n = 1; n <= 2; n++) {
      const out = await k.step(l, n, "a.fake", "fine\n");
      expect(out).toContain("Plugin g:a:1 or one of its dependencies could not be resolved");
      expect(out.split(GET_MISSING)).toHaveLength(2);
    }
    const e = await failure(() => renameFoo(l));
    expect(e).toBeInstanceOf(Failed);
    expect(e.message).toContain(GET_MISSING);
  });

  test("aStackTraceGivesItsCause", () => {
    const frames = "\tat org.eclipse.equinox.launcher.Main.run(Main.java:1415)\n".repeat(20),
      log = "java.io.FileNotFoundException: /home/u/.eclipse/x.log (Read-only file system)";
    expect(cause(`Picked up JAVA_TOOL_OPTIONS: -Dx\nAn exception occurred while writing to the platform log:\n${log}\n${frames}Logging to the console instead.\n`)).toBe(log);
    expect(cause(`java.io.UncheckedIOException: x\n${frames}Caused by: java.nio.file.FileSystemException: /home/u/.m2: Read-only\n${frames}`))
      .toBe("Caused by: java.nio.file.FileSystemException: /home/u/.m2: Read-only");
    expect(cause("short")).toBe("short");
    const words = "no error named here ".repeat(40);
    expect(cause(words)).toBe("…" + words.slice(-300));
  });

  // A folder of the home that an entry's variable names, as Go's module cache, can be read and not written, and a hidden folder stays
  // hidden, by its name or through a link.
  test("aVariableNamingAHomeFolderMakesItReadableOnly", async () => {
    // Outside /tmp, which is private to the sandbox and has its own rules.
    const base = outsideTmp(), home = dir(base, "home"), mine = await Kit.start({ ws: dir(base, "ws"), home, childTmp: dir(base, "ctmp") });
    try {
      file(join(home, "go/pkg/mod/dep.txt"), "DEP");
      file(join(home, ".ssh/id"), "CANARY");
      symlinkSync(join(home, ".ssh"), join(home, "linked"));
      const env = { env: { GOMODCACHE: "{home}/go/pkg/mod", L: "{home}/linked", S: "{home}/.ssh" } };
      expect(await mine.step(mine.servers(env, ["--read", "$GOMODCACHE/dep.txt"]), 1, "a.fake", "x\n")).toContain("read content 'DEP'");
      for (const p of ["$S/id", "$L/id"]) {
        const hidden = await mine.step(mine.servers(env, ["--read", p]), 1, "a.fake", "x\n");
        expect(hidden).toContain("warning: read ");
        expect(hidden, p).not.toContain("CANARY");
      }
      expect(await mine.step(mine.servers(env, ["--write", "$GOMODCACHE/new.txt"]), 1, "a.fake", "x\n")).toContain("write refused");
      expect(existsSync(join(home, "go/pkg/mod/new.txt"))).toBeFalse();
    } finally { expect(await mine.close()).toEqual([]); }
  }, 30_000);

  // The host reads a server's files again, on a change, for a request and after a restart, without following links: neither the file nor a
  // folder above it. Files the agent edited (b.fake) and files opened only for a rename (c.fake).
  test.each([["d/b.fake", false], ["d/b.fake", true], ["d", false], ["d", true], ["d/c.fake", false], ["d/c.fake", true]] as const)(
    "aServersFilesAreReadWithoutFollowingLinks", async (swapped, exits) => {
      const outside = dir(k.ws, "../outside"), log = k.write("received.log", "");
      for (const n of ["b.fake", "c.fake"]) file(join(outside, n), "foo CANARY\n");
      const target = swapped === "d" ? outside : join(outside, swapped.slice(2));
      const l = k.servers({ wait: "2s" }, ["--log", log, "--swap", `${swapped}=${target}`, ...exits ? ["--exit-after-swap"] : []]);
      k.write("d/c.fake", "foo()\n");
      await k.step(l, 1, "a.fake", "def foo\n");
      await k.step(l, 2, "d/b.fake", "foo()\n");
      try { await renameFoo(l); } // it ended, or its edit names a file that is a link now
      catch (e) { if (!(e instanceof Failed || e instanceof Refused)) throw e; }
      expect(lstatSync(join(k.ws, swapped)).isSymbolicLink(), "a link is there now").toBeTrue();
      if (exits) await until("the restart", () => k.of("lsp.started").length === 2);
      await k.step(l, 3, "a.fake", "def foo\n\n");
      for (const f of ["d/b.fake", "d/c.fake"]) {
        l.beginStep("main");
        k.changed(f);
        await l.afterStep({ agent: "main", turn: 1 }, 4);
        try { await l.code.actions(join(k.ws, f), 1); }
        catch (e) { expect(e).toBeInstanceOf(Failed); expect((e as Error).message).not.toContain("CANARY"); }
      }
      await k.step(l, 5, "a.fake", "def foo\n");
      const got = readFileSync(log, "utf8");
      expect(got).toContain("foo()");
      expect(got).not.toContain("CANARY");
    }, 60_000);

  // A file the agent may no longer read isn't sent to a server again, on a change or after a restart.
  test.each([false, true])("aServersFilesAreReadUnderTheAgentsPolicy", async exits => {
    const log = k.write("received.log", ""), b = join(k.ws, "b.fake");
    if (exits) k.write("x", "");
    const l = k.servers({}, ["--log", log, ...exits ? ["--swap", "x=a.fake", "--exit-after-swap"] : []]);
    await k.step(l, 1, "a.fake", "def foo\n");
    await k.step(l, 2, "b.fake", "foo()\n");
    k.readable = f => f !== b;
    file(b, "foo CANARY\n");
    if (exits) {
      expect(await failure(() => renameFoo(l))).toBeInstanceOf(Failed);
      await until("the restart", () => k.of("lsp.started").length === 2);
    }
    expect(await k.step(l, 3, "b.fake", "foo CANARY\n"), "nothing to wait for").not.toContain("no diagnostics yet");
    expect(await failure(() => l.code.actions(b, 1))).toBeInstanceOf(Failed);
    await k.step(l, 4, "a.fake", "def foo\n\n");
    expect(readFileSync(log, "utf8")).not.toContain("CANARY");
  }, 30_000);

  // A server gets nothing from the host that its own sandbox hides, whichever way the file comes up before the host reads it.
  test.each(["changed", "asked about", "searched", "named by the server", "reopened"] as const)("aFileTheServersSandboxHidesIsntSentToIt", async how => {
    const log = k.write("received.log", ""), extra = k.write("extra.json", "[]"), target = join(k.ws, "certs/current.fake"), reopened = how === "reopened";
    const l = k.servers({}, ["--log", log, "--extra", extra, "--read", target, ...reopened ? ["--swap", "x=a.fake", "--exit-after-swap"] : []]);
    file(target, reopened ? "foo()\n" : "foo CANARY\n");
    if (reopened) k.write("x", ""); else symlinkSync("certs/current.fake", join(k.ws, "server.pem"));
    const first = await k.step(l, 1, "a.fake", "def foo\n"), none: Project = () => ({ project: [], others: [], complete: true });
    expect(first).toContain("warning: read ");
    expect(first, "its sandbox hides the file").not.toContain("CANARY");
    if (how === "changed") expect(await k.step(l, 2, "certs/current.fake", "foo CANARY\n"), "nothing to wait for").toBe("");
    else if (how === "asked about") expect((await failure(() =>
      l.code.actions(target, 1))).message).toContain("certs/current.fake can't be opened in the server");
    else if (how === "searched") await renameFoo(l);
    else if (how === "named by the server") {
      file(extra, '[{"textDocument": {"uri": "{root}/certs/current.fake", "version": null}, "edits": []}]');
      await renameFoo(l, none);
    } else {
      await k.step(l, 2, "certs/current.fake", "foo()\n");
      symlinkSync("certs/current.fake", join(k.ws, "server.pem"));
      expect(await failure(() => renameFoo(l, none))).toBeInstanceOf(Failed);
      // It started again, in a sandbox that hides what the link leads to.
      await until("the restart", () => k.of("lsp.started").length === 2);
      await k.step(l, 3, "certs/current.fake", "foo CANARY\n");
    }
    await k.step(l, 3, "a.fake", "def foo\n\n");
    const got = readFileSync(log, "utf8");
    expect(got).toContain("a.fake");
    expect(got).not.toContain("CANARY");
    expect(got.split("current.fake").length - 1, "only the first server had it").toBe(reopened ? 1 : 0);
  }, 30_000);

  test("aFileOfAnotherTypeTheServerNamesIsntSentToIt", async () => {
    const log = k.write("received.log", ""), extra = k.write("extra.json", '[{"textDocument": {"uri": "{root}/notes.txt", "version": null}, "edits": []}]');
    k.write("notes.txt", "foo CANARY\n");
    const l = k.servers({}, ["--log", log, "--extra", extra]);
    await k.step(l, 1, "a.fake", "def foo\n");
    await renameFoo(l);
    expect(readFileSync(log, "utf8")).not.toContain("CANARY");
  });

  // At another name the sandbox would no longer hide the file.
  test.each(['{"kind": "rename", "oldUri": "{root}/certs/current.fake", "newUri": "{root}/open.fake"}',
    '{"textDocument": {"uri": "{root}/certs/current.fake", "version": null}, "edits": [{"range": {"start": {"line": 0, "character": 0}, "end": {"line": 0, "character": 0}}, "newText": "x"}]}'])(
    "aServerCantChangeAFileItsSandboxHides", async change => {
      const l = k.servers({}, ["--extra", k.write("extra.json", `[${change}]`)]);
      k.write("certs/current.fake", "CANARY\n");
      symlinkSync("certs/current.fake", join(k.ws, "server.pem"));
      await k.step(l, 1, "a.fake", "def foo\n");
      const e = await failure(() => renameFoo(l));
      expect(e).toBeInstanceOf(Refused);
      expect(e.message).toMatch(/certs\/current\.fake.*sandbox hides/);
    });
});
