import { afterEach, describe, expect, test } from "bun:test";
import { callTimeout } from "../../src/process/calltimeout.ts";
import { Cancel } from "../../src/process/cancel.ts";
import { atOnce } from "../../src/events/slices.ts";
import { MAX_LOOKS, NameChecks } from "../../src/process/namechecks.ts";
import { authHeader, withAuth } from "../../src/process/bridge.ts";
import { offers, volumeType } from "../../src/process/childsandbox.ts";
import { parse } from "../../src/process/hostsockets.ts";
import { NO_GRANTS } from "../../src/process/policy.ts";
import { checkEnv, proxyRefused } from "../../src/process/runner.ts";
import { redact } from "../../src/process/streamredactor.ts";
import { cleanUp } from "../support/help.ts";
import { box, LINUX, policyOf, sandbox } from "../support/sandbox.ts";
import { keychainMentioned } from "../../src/process/seatbelt.ts";

afterEach(cleanUp);

const LATER = performance.now() + 1e9;

// What the original asks of these through git and the build tools.
describe("name checks", () => {
  const checks = (max = MAX_LOOKS, deadline = LATER): NameChecks => new NameChecks(n => n.includes("secret"), deadline, max);
  const visible = (c: NameChecks) => (l: string): string | null => !c.fits(l) || c.hides(l) ? null : l;

  test("a name is looked at once, and past the bounds it counts as hidden", () => {
    let looks = 0;
    const c = new NameChecks(() => { looks++; return false; }, LATER, 2);
    expect([c.hides("a"), c.hides("a"), c.hides("b"), c.missed, c.hides("c"), c.missed, c.hides("a"), looks]).toEqual([false, false, false, false, true, true,
      false, 2]);
    expect([checks(9, performance.now() - 1).hides("a"), Cancel.by(AbortSignal.abort(), () => checks().hides("a"))]).toEqual([true, true]);
  });

  test("lines that can't be checked are counted in their place", () => {
    const long = "x".repeat(5000), n = " not shown: too much text to check for names of hidden files)\n";
    let c = checks();
    expect(atOnce(c.lines("a\nsecret\nb\n", false, false, visible(c)))).toBe("a\nb\n");
    expect(atOnce(c.lines(`a\n${long}\n${long}\nb`, false, false, visible(c)))).toBe(`a\n(2 lines${n}b`);
    expect(atOnce(c.lines("a\nb\nc", true, true, visible(c)))).toBe(`(1 line${n}b\n(1 line${n}`);
    expect(atOnce(c.lines("a\nb\n", true, true, visible(c)))).toBe(`(1 line${n}b\n`);
    expect(atOnce(c.lines("", true, true, visible(c)))).toBe("");
    c = checks(2);
    expect(atOnce(c.lines("a\nb\nc\nd\n", false, false, visible(c)))).toBe(`(2 lines${n}c\nd\n`); // the last lines go first
  });
});

test("a call's timeout", () => {
  expect([callTimeout({}, 5, 10), callTimeout({ timeoutMs: null }, 50, 10), callTimeout({ timeoutMs: 10 }, 5, 10)]).toEqual([5, 10, 10]);
  for (const timeoutMs of [0, 11, 1.5, "5", true, NaN]) expect(() =>
    callTimeout({ timeoutMs }, 5, 10)).toThrow("\"timeoutMs\" must be a whole number of milliseconds from 1 to 10 (timeouts.processMax)");
});

test("output that may come from a keychain read, on macOS only", () => {
  for (const o of ["Can't get password from keychain: (-50, 'x')", "failed to get: -50", "A default keychain could not be found", "An unknown error occurred.",
    "error -25300"])
    expect([keychainMentioned("seatbelt", o), keychainMentioned("bubblewrap", o)], o).toEqual([true, false]);
  for (const o of ["x-50", "1-50", "-500", "all good"]) expect(keychainMentioned("seatbelt", o), o).toBeFalse();
});

// A child chooses its output, and the host has one thread: none of this may take long, whatever the text.
test("1 MB of the worst output is read in good time", async () => {
  const b = box(), s = await sandbox(policyOf(b)), MB = 1 << 20;
  const quick = (what: string, f: () => unknown): void => {
    const t0 = performance.now();
    f();
    expect(performance.now() - t0, what).toBeLessThan(700);
  };
  for (const c of [..."-./ \t\r\n(:1a@", "/-", "/a", "/.", "/a ", " on /", " (", "/x-", "\u00a0", "keychain ".slice(0, 7), "failed to ge", "127.0.0.1:432",
    "EPER", "0: "]) {
    const text = c.repeat(MB / c.length);
    for (const t of [text, "/" + text + "a", "/a " + text + "!", "x on /" + text]) {
      const what = JSON.stringify(t.slice(0, 20));
      quick("unlisted " + what, () => { if (LINUX) s.unlisted(["/usr/bin/true"], b.ws, NO_GRANTS, {}, t); });
      quick("sockets " + what, () => parse("0: 2 0 0 1 1 2 " + t));
      quick("mounts " + what, () => volumeType(t, "/x"));
      quick("keychain " + what, () => keychainMentioned("seatbelt", t));
      quick("proxy " + what, () => proxyRefused(t, 4321));
      quick("bubblewrap " + what, () => offers(t, "--ro-bind-fd"));
      quick("name " + what, () => [checkedName(t), withAuth(Buffer.from(t.slice(0, 16_000)), authHeader("u:p"))]);
      quick("lines " + what, () => atOnce(new NameChecks(() => false, LATER, 9).lines(t, false, false, l => l)));
      quick("redact " + what, () => redact(t, [t.slice(0, 64), t.slice(1, 40)]));
    }
  }
}, 120_000);
const checkedName = (n: string): boolean => { try { checkEnv({ [n]: "x" }); return true; } catch { return false; } };
