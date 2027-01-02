// Which paths of the environment are hidden from a child, and which ports a run may serve on.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as RealPath from "../../src/events/realpath.ts";
import { grants, hideable } from "../../src/process/policy.ts";
import { cleanUp, dir, file, link, temp } from "../support/help.ts";

afterEach(cleanUp);

describe("a path that the environment names", () => {
  let base: string, home: string, ws: string;
  beforeEach(() => { base = temp(); home = dir(base, "home"); ws = dir(base, "ws"); });

  test("is hidden, whatever it is, unless every run would be refused for it", () => {
    const real = file(base + "/keys/real");
    for (const p of [real, base + "/keys", base + "/gone", home + "/.token", ws + "/.token", link(base + "/l", real)]) expect(hideable(p, home, ws), p).toBe(true);
    for (const p of ["/", home, ws, base, link(base + "/h", home), link(base + "/w", ws), link(base + "/up", base)]) expect(hideable(p, home, ws), p).toBe(false);
    // The home and the workspace by another path.
    for (const [h, w] of [[base + "/h", ws], [home, base + "/w"]] as const) expect([hideable(home, h, w), hideable(ws, h, w), hideable(real, h, w)]).toEqual([false, false, true]);
  });

  test("isn't where it lies in what the sandbox replaces, or leads there", () => {
    for (const p of ["/dev/fd/63", "/dev/null", "/proc/self/environ"]) expect(hideable(p, home, ws), p).toBe(false);
    for (const [name, to] of [["n", "/dev/null"], ["r", "/"]] as const) expect(hideable(link(`${base}/${name}`, to), home, ws), to).toBe(false);
  });

  // macOS keeps such names for itself: each can stand for any folder. Then the sandbox says so, and nothing runs.
  test("is hidden when it, the home or the workspace has no form to compare", () => {
    RealPath.forTests({ top: "/", volume: "/no-volume", same: () => false, key: () => null });
    try {
      const odd = "/.vol/16777220/2";
      for (const [e, h, w] of [[odd, home, ws], [base + "/k", odd, ws], [base + "/k", home, odd], [odd, odd, odd]] as const) expect(hideable(e, h, w), `${e} ${h} ${w}`).toBe(true);
      // Even what would be left out else.
      expect(hideable(home, home, odd)).toBe(true);
    } finally { RealPath.forTests(null); }
  });
});

test("a run serves on a port that no other user's server needs rights for, or on none", () => {
  for (const serves of [0, 1024, 8080, 65_535]) expect(grants({ serves }).serves).toBe(serves);
  for (const serves of [1, 80, 1023, 65_536, -1, NaN]) expect(() => grants({ serves }), String(serves)).toThrow("serves must be a port from 1024 to 65535");
});
