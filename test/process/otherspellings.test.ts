import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { atOnce } from "../../src/events/slices.ts";
import * as Spelling from "../../src/security/spelling.ts";
import { InvalidPath } from "../../src/events/paths.ts";
import { MAX_AT_RISK, Name, OtherSpellings, samePlace, utf8, type Lost } from "../../src/process/otherspellings.ts";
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

  test("what meets no added name isn't at risk, and isn't asked about", () => {
    const o = new OtherSpellings();
    expect([o.isEmpty, o.meets, o.nothingAtRisk, o.tooMany]).toEqual([true, false, true, false]);
    o.added(bytes("SUB"));
    // The last has no valid name, which a disk that ignores spelling has none of.
    for (const e of [bytes("S other/s.txt"), bytes("H conf/.jharness/x"), Buffer.from([0x53, 0x20, 0x73, 0x75, 0x62, 0x2f, 0xff])]) o.entry(e);
    for (const e of [bytes("other/s.txt"), Buffer.from([0x73, 0x75, 0x62, 0x2f, 0xff])]) o.changed(e);
    expect([o.isEmpty, o.meets, o.nothingAtRisk, o.tooMany]).toEqual([false, false, true, false]);
  });

  test("one entry at risk counts once, however often git names it", () => {
    const o = new OtherSpellings();
    o.added(bytes("SUB"));
    for (let i = 0; i < MAX_AT_RISK; i++) o.entry(bytes(`S sub/f${i}`));
    for (let i = 0; i < 10; i++) o.changed(bytes(`sub/f${i}`));
    expect(o.tooMany).toBeFalse();
    o.changed(bytes("sub/new"));
    expect(o.tooMany).toBeTrue();
  });

  test("a file is at risk also where the index has a folder by another spelling of its name", () => {
    file(top + "/a");
    for (const entries of [["S a", "S A/b"], ["S A/b", "S a"]]) expect(ask(["A/new"], entries), entries.join()).toEqual({ entry: "a", place: "a", by: "A", project: false });
  });

  test("of several that take a place the first that came is told", () => {
    const told = (...added: string[]): (string | undefined)[] => { const l = ask(added, ["S sub/deep/d.txt"]); return [l?.place, l?.by]; };
    expect(told("SUB/DEEP", "SUB", "sub/DEEP")).toEqual(["sub/deep", "SUB/DEEP"]);
    expect(told("SUB", "sub/DEEP", "Sub")).toEqual(["sub", "SUB"]);
    expect(told("sub/DEEP", "Sub", "SUB")).toEqual(["sub/deep", "sub/DEEP"]);
    expect(told("sub/Deep", "sub/DEEP", "sub/deeP")).toEqual(["sub/deep", "sub/Deep"]);
    // One that comes again keeps its place.
    expect(ask(["A.txt/1", "a.TXT/1", "A.txt/2"], ["S a.txt"])!.by).toBe("A.txt");
  });

  test("each pair of places is asked about by itself, and a place that can't be looked at counts as taken", () => {
    const asked: string[] = [], one = (a: string, b: string): boolean => { asked.push(`${a.slice(top.length + 1)} ${b.slice(top.length + 1)}`); return b.endsWith("/Sub"); };
    expect(ask(["SUB", "Sub"], ["S sub/s.txt", "S sub/deep/d.txt"], [], one)).toMatchObject({ entry: "sub/s.txt", by: "Sub" });
    expect(asked).toEqual(["sub SUB", "sub Sub"]);
    asked.length = 0;
    expect(ask(["SUB"], ["S sub/s.txt", "S sub/deep/d.txt"], [], one), "once for both entries").toBeNull();
    expect(asked).toEqual(["sub SUB"]);
    expect(ask(["SUB"], ["S sub/s.txt"], [], () => { throw new InvalidPath("no"); })).toMatchObject({ entry: "sub/s.txt", by: "SUB" });
    expect(() => ask(["SUB"], ["S sub/s.txt"], [], () => { throw new Error("the disk is gone"); })).toThrow("the disk is gone");
  });

  test("a name that isn't UTF-8 takes no place, whatever comes before it", () => {
    file(top + "/b");
    const o = new OtherSpellings(), bad = Buffer.from([0x42, 0x2f, 0xff]);
    for (const a of [bytes("b/x"), bad]) o.added(a);
    o.entry(bytes("S b"));
    for (const a of [bytes("b/x"), bad]) o.replacing(a);
    expect(atOnce(o.lost(top, oneName))).toBeNull();
    // Where names are compared it could be any.
    const any = new Name(Buffer.from([0xff])), x = new Name(bytes("x"));
    expect([any.meets(x), x.meets(any), any.meets(any)]).toEqual([true, true, true]);
    expect([utf8(bytes("\ufeffa")), utf8(Buffer.from([0xff]))], "a byte order mark is part of a file's name").toEqual(["\ufeffa", null]);
  });

  test("none of many names is forgotten", () => {
    const o = new OtherSpellings(), n = 5000;
    for (let i = 0; i < n; i++) o.added(bytes(`D${i}/f`));
    for (let i = 0; i < n; i++) o.entry(bytes(`S d${i}`));
    expect(o.tooMany).toBeFalse();
    // Each of them is at risk, so that all but these fit in.
    for (let i = 0; i < MAX_AT_RISK - n; i++) o.entry(bytes(`S d0/f/${i}`));
    expect(o.tooMany).toBeFalse();
    o.entry(bytes("S d1/f/x"));
    expect(o.tooMany).toBeTrue();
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

  test("two files of a disk with very large numbers stay two", () => {
    const stat = spyOn(fs, "lstatSync").mockImplementation(((p: string, o?: { bigint?: boolean }) => {
      const ino = 2n ** 53n + (p === "/a" ? 0n : 1n);
      return o?.bigint ? { dev: 1n, ino } : { dev: 1, ino: Number(ino) };
    }) as never);
    try { expect([samePlace("/a", "/b"), samePlace("/b", "/b")]).toEqual([false, true]); } finally { stat.mockRestore(); }
  });
});
