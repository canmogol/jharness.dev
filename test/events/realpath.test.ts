import { describe, expect, test } from "bun:test";
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import * as RealPath from "../../src/events/realpath.ts";
import { dir, file, link, MAC, SecondPath, temp } from "../support/help.ts";

describe("RealPathTest", () => {
  test("aFolderShownTwiceHasOneForm", () => {
    const top = temp(), d = dir(top, "Users/me"), s = new SecondPath(top);
    file(join(d, "f"));
    try {
      s.show();
      link(join(d, "l"), join(s.of(d), "f"));
      expect(RealPath.of(s.of(d))).toBe(d);
      expect(RealPath.of(join(d, "l"))).toBe(join(d, "f"));
      for (const f of [RealPath.orAbsolute, RealPath.ofExisting, RealPath.shorter]) expect(f(join(s.of(d), "no/x"))).toBe(join(d, "no/x"));
      expect(RealPath.bothNames(d)).toEqual([d, s.of(d)]);
      expect(RealPath.bothNames(s.of(d))).toEqual([s.of(d)]);
      // Only on the volume, and the volume itself.
      const only = dir(s.volume, "mnt/x");
      expect(RealPath.of(only)).toBe(only);
      expect(RealPath.orAbsolute(join(only, "no"))).toBe(join(only, "no"));
      expect(RealPath.of(s.volume)).toBe(s.volume);
      expect(RealPath.shorter(join(s.volume, "no"))).toBe(join(s.volume, "no"));
    } finally { s.close(); }
    expect(RealPath.of(d)).toBe(d);
  });
  test.if(MAC)("onMacOsTheDataVolumesFoldersHaveTheirShortPath", () => {
    const d = temp(), volume = "/System/Volumes/Data", second = volume + d;
    // Bun, unlike Java, already gives the short path; what only the volume has keeps its own.
    expect(realpathSync.native(second)).toBe(d);
    expect(RealPath.of(second)).toBe(d);
    expect(RealPath.of("/system/volumes/data" + d)).toBe(d);
    expect(RealPath.orAbsolute(join(second, "no/x"))).toBe(join(d, "no/x"));
    expect(RealPath.bothNames(d)).toEqual([d, second]);
    for (const same of ["/Users", "/usr/local", "/private/var", "/System/Library/Caches"]) expect(RealPath.of(volume + same)).toBe(same);
    // Another folder at the short path, no folder there, a link there, other volumes, the volume itself.
    for (const own of ["/usr", "/System", "/System/Library", "/mnt", "/home", ""]) if (existsSync(volume + own)) expect(RealPath.of(volume + own)).toBe(volume + own);
    for (const other of ["/System/Volumes/Preboot", "/System/Volumes/VM", "/System/Library"]) expect(RealPath.of(other)).toBe(other);
  });
  test("what isn't there keeps its absolute path", () => {
    const t = temp(), real = dir(t, "real/in");
    link(join(t, "l"), real);
    expect(RealPath.orAbsolute(t + "/l/..")).toBe(join(t, "real"));
    expect(RealPath.orAbsolute(join(t, "l/no/../x"))).toBe(join(t, "l/x"));
    expect(RealPath.orAbsolute("no-such-name")).toBe(join(process.cwd(), "no-such-name"));
  });
});
