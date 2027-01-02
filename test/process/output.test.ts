import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync } from "node:fs";
import type { Event } from "../../src/events/bus.ts";
import { Cancel, Interrupted } from "../../src/process/cancel.ts";
import type { ChildSandbox } from "../../src/process/childsandbox.ts";
import { Executable } from "../../src/process/executables.ts";
import { ProxyRoute } from "../../src/process/policy.ts";
import { FULL_OUTPUT_CHARS, type Background, type ProcessRunner, type Separate } from "../../src/process/runner.ts";
import { MASK, MIN_SECRET, redact, StreamRedactor } from "../../src/process/streamredactor.ts";
import { cleanUp, dir, file, forAll, Gen } from "../support/help.ts";
import { box, failure, policyOf, runner, sandbox, until, type Box } from "../support/sandbox.ts";

afterEach(cleanUp);

setDefaultTimeout(60_000);

const SECRET = "SECRET-TOKEN-0123456789-ABCDEFGHIJ", TAIL = 30_000;
let b: Box, s: ChildSandbox, events: Event[], r: ProcessRunner;
beforeEach(async () => {
  b = box();
  events = [];
  s = await sandbox(policyOf(b));
  r = runner(s, events, TAIL);
});
/** A runner whose sandbox's proxy route has the password SECRET: every kind of run hides it. */
const withPassword = (): ProcessRunner => runner(s.withProxy(new ProxyRoute(3128, dir(b.tmp, "net") + "/proxy.sock", "u", SECRET), []), events, TAIL);
const fixture = (body: string): Executable => {
  const f = file(`${b.tmp}/fixture-${crypto.randomUUID()}`, `#!/bin/sh\n${body}\n`);
  chmodSync(f, 0o700);
  return new Executable("fixture", f);
};
const completed = (): Record<string, unknown> => {
  const done = events.filter(e => e.type === "process.completed");
  expect(done.length).toBe(1);
  return done[0]!.body;
};

describe("ProcessRunnerSeparateTest", () => {
  const run = (body: string, timeout = 20_000): Promise<Separate> => r.runSeparate(fixture(body), [], b.ws, timeout);

  test("theStreamsComeBackApartAndTheEventsSayWhatRan", async () => {
    const x = await r.runSeparate(fixture("printf 'a\\000b\\377'; echo oops >&2; exit 3"), ["x y"], b.ws, 10_000);
    expect(x).toMatchObject({ exitCode: 3, stderr: "oops\n", stdoutCut: false, timedOut: false });
    expect([...x.stdout]).toEqual([0x61, 0, 0x62, 0xff]);
    expect(events.map(e => e.type)).toEqual(["process.started", "process.completed"]);
    expect(events[0]!.body["args"]).toEqual(["x y"]);
    expect(completed()).toMatchObject({ exitCode: 3, output: "oops\na\0b\ufffd" });
  });

  test("standardOutputIsCappedAndSaysSo", async () => {
    const x = await run(`head -c ${FULL_OUTPUT_CHARS + 100_000} /dev/zero | tr '\\000' a`);
    expect([x.exitCode, x.stdout.length, x.stdoutCut, completed()["outputTruncated"]]).toEqual([0, FULL_OUTPUT_CHARS, true, true]);
    const exact = await run("head -c 1000 /dev/zero | tr '\\000' a");
    expect([exact.stdout.length, exact.stdoutCut]).toEqual([1000, false]);
  });

  // Both streams are read at once.
  test("aFullErrorStreamDoesntHoldTheChild", async () => {
    const x = await run("head -c 600000 /dev/zero | tr '\\000' e >&2; echo done");
    expect([x.exitCode, x.stdout.toString(), x.stderr.length, x.timedOut]).toEqual([0, "done\n", 600_000, false]);
  });

  test("aChildPastItsTimeIsKilled", async () => {
    const t0 = performance.now(), x = await run("echo started; sleep 30; echo late", 500);
    expect([x.timedOut, x.exitCode, x.stdout.toString(), completed()["timedOut"]]).toEqual([true, -1, "started\n", true]);
    expect(performance.now() - t0).toBeLessThan(10_000);
  });

  // An interrupted run (Esc) stops the child, logs it as cancelled and throws; run() logs what it printed too.
  test("anInterruptedRunIsCancelled", async () => {
    for (const [go, output] of [["runSeparate", ""], ["run", "up\n"]] as const) {
      events.length = 0;
      const stop = new AbortController(), marker = `${b.ws}/late-${go}`;
      const run = Cancel.by(stop.signal, () => r[go](fixture(`echo up; touch ${b.ws}/up-${go}; sleep 1; touch ${marker}`), [], b.ws, 60_000));
      const ended = failure(() => run);
      await until("the child", () => Bun.file(`${b.ws}/up-${go}`).exists());
      await Bun.sleep(50);
      stop.abort();
      expect(await ended).toEqual(new Interrupted("interrupted while running fixture"));
      expect(completed()).toMatchObject({ exitCode: -1, timedOut: false, cancelled: true, output });
      await Bun.sleep(1200); // past the moment it would have written its file
      expect(await Bun.file(marker).exists()).toBeFalse();
    }
  });

  test("badArgumentsAndEnvironmentAreRefused", async () => {
    const exe = fixture("true");
    for (const [args, env] of [[["a\0b"], {}], [Array(4097).fill("x"), {}], [[], { LD_PRELOAD: "/x" }]] as [string[], Record<string, string>][])
      expect(await failure(() => r.runSeparate(exe, args, b.ws, 5000, { env }))).toBeInstanceOf(RangeError);
    expect(events).toEqual([]); // nothing ran
  });

  // As bytes or as text, nor in process.completed; split across writes, next to bytes that aren't UTF-8, and at the cap.
  test("theProxyPasswordIsRedactedFromStandardOutput", async () => {
    const half = SECRET.slice(0, 10), x = await withPassword().runSeparate(
      fixture(`printf 'a\\377 %s\\000' '${SECRET}'; printf '${half}'; sleep 0.2; printf '${SECRET.slice(10)} z'; echo '${SECRET}' >&2`), [], b.ws, 10_000);
    expect(x.stdout.toString("latin1")).toBe("a\xff ***\0*** z");
    expect(x.stderr).toBe("***\n");
    expect(JSON.stringify(events.filter(e => e.type === "process.completed"))).not.toContain(half);
    // At the cap no piece of the password is left where the output is cut.
    for (const at of [-12, -5, 2]) {
      events.length = 0;
      const cut = await withPassword().runSeparate(fixture(`head -c ${FULL_OUTPUT_CHARS + at} /dev/zero | tr '\\000' .; printf '${SECRET}....'`), [], b.ws, 20_000);
      noPiece("standard output", cut.stdout.toString("latin1"));
      noPiece("the event", completed()["output"] as string);
    }
  });

  // Output of any length reaches the reader whole; only its start is kept, for the event.
  test("aStreamedRunHandsOverEverything", async () => {
    let got = 0;
    const x = await r.runSeparate(fixture("i=0; while [ $i -lt 40 ]; do head -c 100000 /dev/zero; i=$((i+1)); done; printf end"), [], b.ws, 30_000, {}, d => { got += d.length; });
    expect([x.exitCode, got, x.stdoutCut, x.stdout.length, completed()["outputTruncated"]]).toEqual([0, 4_000_003, false, 65_536, true]);
  });

  test("aStreamedRunThatIsntHandedOverWholeSaysSo", async () => {
    expect((await r.runSeparate(fixture("echo one"), [], b.ws, 10_000, {}, () => { throw new Error("the reader failed"); })).stdoutCut).toBeTrue();
    expect(await r.runSeparate(fixture("echo one; exec sleep 60"), [], b.ws, 1000, {}, () => {})).toMatchObject({ timedOut: true, exitCode: -1 });
  });
});

/** The filler is dots and newlines and the secrets have neither, so whatever else is left is a piece of a secret. */
const noPiece = (where: string, text: string): void => expect(text.replace(/[.*\n]/g, ""), where).toBe("");
const dots = (n: number): string => ".".repeat(n);

// Spec 193 (D-225, T-34): no part of a secret reaches a result, a read of a background process, a live process's stderr or
// process.completed, wherever the output is cut and however it is split across reads.
describe("OutputRedactionTest", () => {
  const printing = async (text: string): Promise<{ output: string; full: string }> => {
    const x = await r.run(fixture(`cat '${file(b.ws + "/text", text)}'`), [], b.ws, 30_000, { secrets: [SECRET] });
    expect(x.exitCode).toBe(0);
    for (const [where, t] of [["output", x.output], ["full", x.full], ["process.completed", completed()["output"] as string]] as const) noPiece(where, t);
    return x;
  };

  // The secret starts 2 characters before the 1 MiB cut: now its mask is cut.
  test("aSecretAcrossTheFullOutputCutLeavesNoPrefix", async () => {
    expect((await printing(dots(FULL_OUTPUT_CHARS - 2) + SECRET + dots(100))).full).toEndWith(".**");
  });
  // The tail starts 5 characters before the secret's end.
  test("aSecretAcrossTheTailCutLeavesNoSuffix", async () => {
    expect((await printing(dots(50_000) + SECRET + dots(TAIL - 5))).output.length).toBe(TAIL);
  });
  // The tail buffer trims to its last characters once it holds twice that.
  test("aSecretAcrossTheSlidingTailTrimLeavesNoSuffix", async () => { await printing(dots(2 * TAIL - 10) + SECRET + dots(TAIL - 30)); });

  test("aSecretSplitAcrossReadsIsReplacedWhole", async () => {
    const x = await withPassword().run(fixture(`printf '...%s' '${SECRET.slice(0, 13)}'; sleep 0.5; printf '%s...\\n' '${SECRET.slice(13)}'`), [], b.ws, 30_000);
    expect([x.output, x.full, completed()["output"]]).toEqual(Array(3).fill("...***...\n"));
  });

  test("aBackgroundProcessHidesASecretSplitAcrossReadsAndCuts", async () => {
    const done = Promise.withResolvers<Background>();
    await withPassword().startBackground("p1", fixture(`printf '%s' '${dots(990)}${SECRET.slice(0, 20)}'; sleep 0.5; printf '%s' '${SECRET.slice(20)}${dots(40)}'`), [], b.ws,
      { keepChars: 1000, onExit: done.resolve });
    const p = await done.promise;
    noPiece("read", p.read(0, 10_000));
    noPiece("tail", p.tail(30));
    for (let from = 0; from < 1100; from += 7) noPiece("read from " + from, p.read(from, 9));
    expect(completed()["output"]).toBe(dots(990) + "***" + dots(40));
  });

  // The stderr tail ends up in an MCP or language server's start error; its proxy URL holds the password.
  test("aLiveProcessHidesTheProxyPasswordInItsStderr", async () => {
    const l = await withPassword().start(fixture(`printf 'proxy http://u:%s' '${SECRET.slice(0, 9)}' >&2; sleep 0.3; printf '%s@127.0.0.1:3128\\n' '${SECRET.slice(9)}' >&2`), [], b.ws);
    expect(await l.awaitExit(20_000)).toBe(0);
    expect(l.stderr).toBe("proxy http://u:***@127.0.0.1:3128\n");
    await l.close();
  });

  // The 4 KB window drops its oldest characters; a secret across that drop used to leave its end behind.
  test("aLiveProcessStderrWindowCutsNoSecret", async () => {
    const l = await withPassword().start(fixture(`printf '%s' '${dots(3000)}${SECRET}' >&2; printf '%s\\n' '${dots(4096 - 10)}' >&2`), [], b.ws);
    expect(await l.awaitExit(20_000)).toBe(0);
    noPiece("stderr", l.stderr);
    expect(l.stderr.length).toBe(4096);
    await l.close();
  });
});

describe("StreamRedactorTest", () => {
  /** Every character of an occurrence of any secret masked, a run of them by one mask: the text read in one piece. */
  const reference = (text: string, secrets: string[]): string => {
    const covered = [...text].map((_, i) => secrets.some(x => x.length >= MIN_SECRET && [...x].some((_, k) => i >= k && text.startsWith(x, i - k))));
    return [...text].map((c, i) => !covered[i] ? c : i > 0 && covered[i - 1] ? "" : MASK).join("");
  };
  const fed = (secrets: string[], reads: string[]): string => {
    const x = new StreamRedactor(secrets);
    return reads.map(t => x.feed(t)).join("") + x.finish();
  };

  test("secretsShorterThanTheMinimumAreLeftAlone", () => {
    expect(MIN_SECRET).toBe(4);
    expect(fed(["1", "abc", "abcd"], ["1 ab", "c abcd 1"])).toBe("1 abc *** 1");
    expect(redact("1 abc abcd 1", ["1", "abc", "abcd"])).toBe("1 abc *** 1");
  });

  test("examples", () => {
    for (const [secrets, reads, want] of [[["tok-123"], ["a tok-123 b"], "a *** b"], [["tok-123"], ["a to", "k-1", "23 b"], "a *** b"],
      // A shorter secret inside a longer one split across reads: the longer one's ends don't show around the shorter's mask.
      [["abcdefgh", "cdef"], ["xxabcdef", "ghyy"], "xx***yy"],
      // Two secrets that overlap: no character of either shows.
      [["xabc", "abcdefgh"], ["xabcdefgh"], "***"], [["xabc", "abcdefgh"], ["xa", "bc", "defgh"], "***"],
      // An occurrence that starts before a held end and runs into it.
      [["abab"], ["xaba", "b"], "x***"], [["abab"], ["xababb"], "x***b"],
      // A start of a secret at the very end is output, not a secret.
      [["tok-123"], ["abc tok"], "abc tok"], [[], ["pl", "ain"], "plain"]] as [string[], string[], string][]) expect(fed(secrets, reads)).toBe(want);
  });

  // A longer secret that only shares letters or a start with what was read holds nothing back: a program that waits for an answer has shown what it asks.
  test("aWholeSecretAtTheEndOfAReadIsReplacedAtOnce", () => {
    for (const [secrets, read, shown, next, rest] of [[["abcd", "tok-0123456789-long"], "a key abcd", "a key ***", "", ""],
      [["abcd", "tok-0123456789-long"], "a key abcd", "a key ***", "abcd.", "."],
      // What may still become the longer one waits; when it doesn't, all but the shorter one shows.
      [["abcdefgh", "cdef"], "xxabcdef", "xx", "xx", "ab***xx"], [["abcdefgh", "cdef"], "xxabcdef", "xx", "gh", "***"]] as const) {
      const x = new StreamRedactor(secrets);
      expect([x.feed(read), x.feed(next) + x.finish()], `${read} ${next}`).toEqual([shown, rest]);
    }
  });

  test("anySplitGivesTheWholeTextsResult", () => {
    const text = (g: Gen, of: string, min: number, max: number): string => Array.from({ length: min + g.below(max - min + 1) }, () => g.of([...of])).join("");
    const edges = [[["aaaa"], ["a", "a", "a", "a", "a", "a"]], [["ababab", "baba"], ["ab", "ab", "ab", "ab"]], [["abbb", "bbbb"], ["a", "b", "b", "b", "b", "a"]],
      [["wxyz", "xyzz", "yzzz"], ["wxy", "zzz", "wxyz"]]];
    forAll(5000, edges.map(e => JSON.stringify(e)),
      g => JSON.stringify([Array.from({ length: 1 + g.below(3) }, () => text(g, "ab*", MIN_SECRET - 1, 7)), Array.from({ length: g.below(11) }, () => text(g, "ab.*", 0, 8))]),
      c => {
        const [secrets, reads] = JSON.parse(c) as [string[], string[]], whole = reads.join(""), want = reference(whole, secrets);
        expect(fed(secrets, reads)).toBe(want);
        expect(fed(secrets, [...whole])).toBe(want);
      });
  });
});
