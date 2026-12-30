// The install folder of an update, with every step made to fail and the program killed at every step (spec 218).
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { InstallFolder, type Step } from "../../src/cli/updatefolder.ts";
import { cleanUp, file, mode, temp } from "../support/help.ts";
import { change, installed, nobodyElses, ofAnother, others, versionOf } from "../support/installfolder.ts";

afterEach(() => { nobodyElses(); cleanUp(); });
const NO_LINKS = "no-links", OF_ANOTHER = "of-another";
/** A folder with "old" in place and "older" kept, whose programs in place may belong to another user. */
function folderOf(how: string | undefined): string { const at = installed("old", "older"); if (how === OF_ANOTHER) ofAnother(at); return at; }
/** Mends and changes a folder; says what went wrong, or null. */
function changed(at: string, what: string, step: Step = () => {}): string | null {
  try { using f = InstallFolder.open(at, step); f.mend(); change(f, what); return null; }
  catch (e) { return (e as Error).message; }
}
/** Lets the step with this number fail, and with `on` every later one too, as when the disk is gone; then links too where there are none. */
const failing = (n: number, on: boolean, links: string | undefined, count = { n: 0 }): Step => what => {
  if (count.n++ === n || on && count.n > n) throw new Error("the disk says no");
  if (links === NO_LINKS && what.startsWith("link ")) throw new Error("no links here");
};
const CASES = (["place", "back"] as const).flatMap(what => [undefined, NO_LINKS, OF_ANOTHER].map(links => [what, links] as const));

describe("UpdateFolderTest", () => {
  test("anUpdateKeepsWhatItReplacesAndGoesBackAndForth", () => {
    const at = installed("old", "older");
    expect(changed(at, "place")).toBeNull();
    expect([versionOf(at), versionOf(at, "previous"), others(at)]).toEqual(["new", "old", []]);
    expect([mode(join(at, "jharness")), mode(join(at, "jharness-engine"))]).toEqual(["755", "755"]);
    for (const [now, before] of [["old", "new"], ["new", "old"], ["old", "new"]]) {
      expect(changed(at, "back")).toBeNull();
      expect([versionOf(at), versionOf(at, "previous"), others(at)]).toEqual([now!, before!, []]);
    }
  });
  test.each(CASES)("everyStepMadeToFailLeavesOneVersion %s %s", (what, links) => {
    const [before, after, earlier] = what === "place" ? ["old", "new", "older"] : ["old", "older", "older"];
    let n = 0;
    for (; ; n++) {
      const at = folderOf(links), count = { n: 0 }, wrong = changed(at, what, failing(n, false, links, count));
      if (count.n <= n) { expect([wrong, versionOf(at)]).toEqual([null, after]); break; }
      // Without a link it is a copy, and the last step only asks for what is done to be saved now.
      const now = versionOf(at);
      expect(now, `step ${n}: ${wrong}`).toBe(wrong === null ? after : before);
      expect(others(at), `step ${n}`).toEqual([]);
      const then = versionOf(at, "previous");
      expect([earlier, now === before ? null : before, wrong === null ? before : earlier], `step ${n}`).toContain(then);
      if (then !== null) { expect(changed(at, "back")).toBeNull(); expect([versionOf(at), versionOf(at, "previous")]).toEqual([then, now]); }
    }
    expect(n).toBeGreaterThan(10);
  });
  test.each(CASES)("aDiskThatIsGoneFromAnyStepOnIsMendedLater %s %s", (what, links) => {
    for (let n = 0; ; n++) {
      const count = { n: 0 }, folder = (): string => { const at = folderOf(links); count.n = 0; changed(at, what, failing(n, true, links, count)); return at; };
      const at = folder();
      if (count.n <= n) break;
      mended(at, n);
      mended(folder(), n, "back");
    }
  });
  /** After whatever happened, the next change begins from one version, and leaves one. */
  function mended(at: string, n: number, next = "place"): void {
    let now: string | null;
    { using f = InstallFolder.open(at); f.mend(); now = versionOf(at); }
    expect(["old", "older", "new"], `step ${n}`).toContain(now!);
    expect(others(at), `step ${n}`).toEqual([]);
    const earlier = versionOf(at, "previous"), wrong = changed(at, next);
    if (next === "back" && earlier === null) expect(wrong).toContain("no earlier version");
    else expect([wrong, versionOf(at), versionOf(at, "previous")], `step ${n}`).toEqual([null, next === "place" ? "new" : earlier, now]);
  }
  test.each(CASES)("aProgramKilledAtAnyStepIsMendedLater %s %s", async (what, links) => {
    let over = false;
    for (let n = 0; !over; n += 4) await Promise.all([0, 1, 2, 3].map(async i => {
      const at = folderOf(links);
      const p = Bun.spawn([process.execPath, "--no-env-file", join(import.meta.dir, "../support/updatekill.ts"), at, what, String(n + i), ...links === undefined ? [] : [links]], { env: {}, stdout: "inherit", stderr: "inherit" });
      await p.exited;
      if (p.signalCode === null) { expect(p.exitCode).toBe(0); over = true; }
      // Neither name was missing at any moment.
      expect(versionOf(at), `step ${n + i}`).toMatch(/^(old|older|new)( and (old|older|new))?$/);
      mended(at, n + i, i % 2 === 0 ? "place" : "back");
    }));
  }, 60_000);
  test("programsOfAnotherUserAreKeptAsCopiesOfOnesOwn", () => {
    const at = folderOf(OF_ANOTHER);
    expect(changed(at, "place")).toBeNull();
    for (const [now, before] of [["old", "new"], ["new", "old"]]) {
      expect(changed(at, "back")).toBeNull();
      expect([versionOf(at), versionOf(at, "previous"), others(at)]).toEqual([now!, before!, []]);
    }
  });
  test("anotherUsersCutOffChangeIsNotUndone", () => {
    // Another user's update was killed between the renames, so what it kept isn't this user's.
    const at = installed("old", "old");
    writeFileSync(join(at, "jharness-engine"), "jharness-engine of newer\n");
    const as = spyOn(process, "getuid").mockReturnValue(process.getuid!() + 1);
    try {
      using f = InstallFolder.open(at);
      expect(f.mend()).toBe(false);
      expect(() => f.back()).toThrow("isn't a plain file of yours");
      expect(versionOf(at)).toBe("newer and old");
      change(f, "place");
    } finally { as.mockRestore(); }
    expect([versionOf(at), versionOf(at, "previous"), others(at)]).toEqual(["new", "newer and old", []]);
  });
  test("withoutAnEngineACutOffChangeEndsWithTheNextOne", () => {
    for (let n = 0, over = false; !over; n++) for (const on of [false, true]) {
      const at = installed("old", "older"), count = { n: 0 };
      rmSync(join(at, "jharness-engine"));
      changed(at, "place", failing(n, on, undefined, count));
      over = count.n <= n;
      expect(changed(at, "place"), `step ${n}`).toBeNull();
      expect(versionOf(at), `step ${n}`).toBe("new");
      // Of two versions at worst, which run with a notice (test/engine/beside.test.ts).
      expect(["new", "new and old", null], `step ${n}`).toContain(versionOf(at, "previous"));
      expect(others(at), `step ${n}`).toEqual([]);
    }
  });
  test("nothingOnTheDiskSaysThatHealthyProgramsAreOfTwoVersions", () => {
    const at = installed("old");
    rmSync(join(at, "jharness-engine"));
    let saves = 0;
    expect(changed(at, "place", what => { if (what === "save ." && ++saves === 2) throw new Error("the disk says no"); })).toBeNull();
    expect([versionOf(at), versionOf(at, "previous"), others(at)]).toEqual(["new", null, []]);
    expect(changed(at, "place")).toBeNull();
    expect(versionOf(at, "previous"), "the next change keeps what it replaces").toBe("new");
  });
  test("twoVersionsAreMadeOneAgain", () => {
    // As when it was killed between the two renames: the engine is new, and jharness is what is kept.
    const at = installed("old", "old");
    writeFileSync(join(at, "jharness-engine"), "jharness-engine of new\n");
    writeFileSync(join(at, ".jharness.new"), "jharness of new\n");
    using f = InstallFolder.open(at);
    expect(f.mend()).toBe(true);
    expect([versionOf(at), versionOf(at, "previous"), others(at)]).toEqual(["old", null, []]);
    expect(f.mend()).toBe(false);
    expect(() => f.back()).toThrow("there is no earlier version in");
  });
  test("whatIsWholeIsLeftAlone", () => {
    const at = installed("old", "older");
    using f = InstallFolder.open(at);
    expect(f.mend()).toBe(false);
    expect([versionOf(at), versionOf(at, "previous")]).toEqual(["old", "older"]);
  });
  test("oneOfTwoEarlierProgramsIsNoVersion", () => {
    for (const p of ["jharness", "jharness-engine"]) {
      const at = installed("old", "older");
      rmSync(join(at, `.${p}.previous`));
      expect(changed(at, "back")).toContain("no earlier version");
      expect([versionOf(at), versionOf(at, "previous")]).toEqual(["old", null]);
    }
  });
  test("aMissingEngineComesBackAndLeavesNothingToGoBackTo", () => {
    const at = installed("old", "older");
    rmSync(join(at, "jharness-engine"));
    expect(changed(at, "place")).toBeNull();
    expect([versionOf(at), versionOf(at, "previous")]).toEqual(["new", null]);
  });
  test("linksThatWerePlantedAreNeitherFollowedNorPutBack", () => {
    const secret = file(join(temp(), "theirs"), "untouched");
    for (const name of [".jharness.new", ".jharness-engine.new", ".jharness.old", ".jharness-engine.old", ".jharness.download", ".jharness.previous", ".jharness-engine.previous"]) {
      const at = installed("old", "older");
      rmSync(join(at, name), { force: true });
      symlinkSync(secret, join(at, name));
      const planted = name.endsWith(".previous");
      if (planted) {
        expect(changed(at, "back"), name).toContain(`${name} isn't a plain file of yours, so it isn't put back`);
        expect([versionOf(at), others(at)]).toEqual(["old", []]);
      }
      expect(changed(at, "place"), name).toBeNull();
      expect([versionOf(at), versionOf(at, "previous"), others(at)], name).toEqual(["new", "old", []]);
    }
    expect(readFileSync(secret, "utf8")).toBe("untouched");
  });
  test("whatIsPlantedMeanwhileIsNotWrittenThrough", () => {
    const secret = file(join(temp(), "theirs"), "untouched"), at = installed("old", "older");
    const plant = (name: string): Step => what => { if (what === "create " + name) symlinkSync(secret, join(at, name)); };
    for (const name of [".jharness.new", ".jharness.download"]) {
      using f = InstallFolder.open(at, plant(name));
      expect(() => name.endsWith("download") ? f.scratch() : change(f, "place")).toThrow(`cannot create ${join(at, name)}: File exists`);
    }
    expect([versionOf(at), versionOf(at, "previous"), others(at)]).toEqual(["old", "older", []]);
    expect(readFileSync(secret, "utf8")).toBe("untouched");
  });
  test("anotherUsersProgramsAreNotPutBack", () => {
    const at = installed("old", "older"), uid = process.getuid!(), as = spyOn(process, "getuid").mockReturnValue(uid + 1);
    try { expect(changed(at, "back")).toBe(`${join(at, ".jharness-engine.previous")} isn't a plain file of yours, so it isn't put back`); }
    finally { as.mockRestore(); }
    expect([versionOf(at), versionOf(at, "previous"), others(at)]).toEqual(["old", "older", []]);
  });
  test("aProgramIsSavedToTheDiskBeforeItHasItsName", () => {
    const at = installed("old"), done: string[] = [], real = fs.fsyncSync, saves = spyOn(fs, "fsyncSync").mockImplementation(fd => { done.push("saved"); real(fd); });
    try { expect(changed(at, "place", what => done.push(what))).toBeNull(); } finally { saves.mockRestore(); }
    // Both programs, the folder with the names of the earlier ones, and the folder with the new ones.
    expect(done.filter(d => /^(saved|finish|rename \.jharness\S*\.new)/.test(d))).toEqual(["finish .jharness-engine.new", "saved", "finish .jharness.new", "saved", "saved", "rename .jharness-engine.new", "rename .jharness.new", "saved"]);
  });
  test("anEngineThatIsALinkOrAFolderIsNotReplaced", () => {
    const at = installed("old"), engine = join(at, "jharness-engine");
    rmSync(engine);
    symlinkSync("/bin/true", engine);
    expect(changed(at, "place")).toBe(`${engine} isn't a plain file, so it isn't replaced`);
    rmSync(engine);
    mkdirSync(engine);
    expect(changed(at, "place")).toContain("isn't a plain file");
    expect(others(at)).toEqual([]);
  });
  test("oneAtATime", () => {
    const at = installed("old", "older");
    {
      using f = InstallFolder.open(at);
      expect(changed(at, "place")).toBe(`another jharness is changing the programs in ${at}; try again when it is done`);
      f.stage("jharness");
      expect(others(at)).toEqual([".jharness.new"]);
    }
    expect([versionOf(at), others(at)]).toEqual(["old", []]);
    expect(changed(at, "place")).toBeNull();
  });
  test("aDownloadHasNoNameAndANewProgramIsTheUsersAlone", () => {
    const at = installed("old");
    using f = InstallFolder.open(at);
    const fd = f.scratch();
    expect(writeSync(fd, "x")).toBe(1);
    expect(others(at)).toEqual([]);
    f.stage("jharness");
    expect(statSync(join(at, ".jharness.new")).mode & 0o777).toBe(0o600);
  });
});
