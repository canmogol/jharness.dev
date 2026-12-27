import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { atOnce } from "../../src/events/slices.ts";
import * as Spelling from "../../src/security/spelling.ts";
import { MAX_AT_RISK, Name, OtherSpellings, samePlace, type Lost } from "../../src/process/otherspellings.ts";
import { cleanUp, dir, file, Gen, link, temp } from "../support/help.ts";

afterEach(cleanUp);

let top: string;
beforeEach(() => { top = temp(); });
const bytes = (s: string): Buffer => Buffer.from(s, "utf8");
/** As on a disk where spellings are one name. */
const oneName = (a: string, b: string): boolean => Spelling.same(a, b);
/** What a commit that adds `added` would lose of an index holding `entries` (H, or another letter for a changed one). */
function ask(added: string[], entries: string[], changed: string[] = [], same = oneName): Lost | null {
  const o = new OtherSpellings();
  for (const a of added) o.added(bytes(a));
  for (const e of entries) o.entry(bytes(e));
  if (o.meets) for (const c of changed) o.changed(bytes(c));
  for (const a of added) o.replacing(bytes(a));
  return atOnce(o.lost(top, same));
}

// What the original asks of this class through git (OtherSpellingsTest) is asked in git's tests.
describe("other spellings", () => {
  beforeEach(() => { for (const f of ["sub/s.txt", "sub/deep/d.txt", "conf/.jharness/settings.json", "a.txt"]) file(`${top}/${f}`); });

  test("a project folder is never replaced, changed or not", () => {
    for (const at of ["CONF", "Conf"]) expect(ask([at], ["H conf/.jharness/settings.json", "H sub/s.txt"])).toEqual({ entry: "conf/.jharness/settings.json",
      place: "conf", by: at, project: true });
    expect(ask(["CONF", "SUB"], ["h sub/s.txt", "H conf/.jharness/settings.json"])!.project).toBeTrue(); // before the others
  });

  test("uncommitted changes aren't lost", () => {
    for (const [entry, at, place, by] of [["sub/s.txt", "SUB", "sub", "SUB"], ["sub/deep/d.txt", "SUB", "sub", "SUB"],
      ["sub/deep/d.txt", "sub/DEEP", "sub/deep", "sub/DEEP"],
      ["sub/s.txt", "SUB/S.TXT", "sub/s.txt", "SUB/S.TXT"], ["a.txt", "A.TXT", "a.txt", "A.TXT"], ["a.txt", "A.TXT/x", "a.txt", "A.TXT"]] as const) {
      const lost = { entry, place, by, project: false };
      expect(ask([at], ["H " + entry], [entry]), at).toEqual(lost);
      expect(ask([at], ["S " + entry]), at).toEqual(lost); // skip-worktree: git doesn't look for its changes
      expect(ask([at], ["H " + entry]), at).toBeNull();
      expect(ask([at], ["H " + entry], [entry], () => false), at).toBeNull();
    }
  });

  test("nothing in the way, in the same spelling, or not on the disk", () => {
    expect(ask(["SUB/new.txt"], ["S sub/s.txt"])).toBeNull(); // beside it
    expect(ask(["sub"], ["S sub/s.txt"])).toBeNull(); // git itself refuses
    expect(ask(["GONE"], ["S gone/x"])).toBeNull();
    link(top + "/lnk", "sub");
    expect(ask(["LNK"], ["S lnk/s.txt"])).toBeNull(); // through real folders only
  });

  test("other letters that are one name count too, and a name that isn't UTF-8 meets none", () => {
    file(top + "/\u00e9t\u00e9/x.txt");
    for (const at of ["e\u0301te\u0301", "\u00c9T\u00c9"]) expect(ask([at], ["S \u00e9t\u00e9/x.txt"])!.by).toBe(at);
    const o = new OtherSpellings();
    o.added(Buffer.from([0x61, 0xff]));
    expect(o.isEmpty).toBeTrue();
    expect(new Name(Buffer.from([0x61, 0x2f, 0xff])).keys).toEqual(["A", null]);
  });

  test("names meet when one is the other or a folder above it", () => {
    const meets = (a: string, b: string): boolean => new Name(bytes(a)).meets(new Name(bytes(b)));
    expect([meets("a/b", "A"), meets("a", "A/B/c"), meets("a/b", "a/c"), meets("a/b", "a/b")]).toEqual([true, true, false, true]);
  });

  test("too many entries at risk are said, not dropped", () => {
    const o = new OtherSpellings();
    o.added(bytes("SUB"));
    for (let i = 0; i <= MAX_AT_RISK; i++) o.entry(bytes(`S sub/f${i}`));
    expect([o.tooMany, o.nothingAtRisk]).toEqual([true, false]);
  });

  test("the hashes find every meeting that comparing the names finds", () => {
    const g = new Gen(230), name = (): string => Array.from({ length: 1 + g.below(3) }, () => g.of(["a", "A", "b", "B", "ab", "é", "É"])).join("/");
    for (let n = 0; n < 2000; n++) {
      const added = Array.from({ length: 1 + g.below(6) }, name).toSorted(), entry = name(), o = new OtherSpellings();
      for (const a of added) o.added(bytes(a));
      o.entry(bytes("H " + entry));
      const e = Spelling.key(entry), at = added.map(a => Spelling.key(a));
      expect(o.meets, `${added} ${entry}`).toBe(at.some(a => a === e || (e + "/").startsWith(a + "/") || (a + "/").startsWith(e + "/")));
    }
  });

  test("two paths are one place by what the disk says", () => {
    const f = file(top + "/x"), sub = dir(top, "sub");
    expect(samePlace(f, f)).toBeTrue();
    expect(samePlace(f, sub)).toBeFalse();
    expect(samePlace(f, top + "/gone")).toBeFalse();
    expect(samePlace(f, f + "/y")).toBeFalse();
  });
});
