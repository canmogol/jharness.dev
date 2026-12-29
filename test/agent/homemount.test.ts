// Spec 253: files.mounts in the settings gets no more than /mount does (D-115): never the whole file system, a home, or a folder that holds one.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { realpathSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tooWide } from "../../src/agent/mountstore.ts";
import { layered } from "../../src/config/settings.ts";
import { userHome } from "../../src/process/hostpaths.ts";
import { cleanUp, dir, file, SecondPath, temp } from "../support/help.ts";
import { put, refusal } from "./help.ts";
import { js, logged, open, type Opened } from "./opened.ts";

afterEach(cleanUp);
setDefaultTimeout(30_000);

interface Place { readonly tmp: string; readonly home: string; readonly root: string; readonly other: string }
function place(): Place {
  const tmp = temp(), home = dir(tmp, "up/home"), root = dir(tmp, "ws"), other = dir(tmp, "up/lib");
  file(join(home, "notes.txt"), "HOME-TEXT");
  file(join(other, "guide.md"), "GUIDE-TEXT");
  return { tmp, home, root, other };
}
const mounts = (of: string, ...m: string[]): string => put(of, "settings.json", JSON.stringify({ files: { mounts: m } }));
/** A session with the settings as the files of both folders give them. */
const started = ({ tmp, home }: Place, root: string, replies: string[]): Promise<Opened> =>
  open({ tmp, home, root, trusted: true, replies, settings: JSON.stringify({ files: { mounts: layered(home, root, true).settings.files.mounts } }) });
const about = (notices: readonly string[]): string[] => notices.filter(n => n.includes("files.mounts"));

test("the home and what holds it are left out, whoever's settings name them", async () => {
  const p = place(), { tmp, home, root, other } = p, link = join(tmp, "lnk");
  symlinkSync(home, link);
  for (const of of [home, root]) for (const m of [home, join(tmp, "up"), link, realpathSync(userHome()), "/"]) {
    for (const f of [home, root]) rmSync(join(f, ".jharness/settings.json"), { force: true });
    mounts(of, m, other, m);
    await using s = await started(p, root, [js(`let a; try { a = api.readFile(${JSON.stringify(home + "/notes.txt")}) } catch (e) { a = e.message }
a + ' ' + api.readFile(${JSON.stringify(other + "/guide.md")}) + JSON.stringify(JSON.parse(api.readContext()).mounts)`), "done"]);
    const said = about(s.session.takeStartNotices());
    expect(said, m).toHaveLength(1);
    expect(said[0]).toContain(m === link ? home : m);
    expect(said[0]).toContain(m === "/" ? "whole file system" : "holds your home folder");
    expect(s.session.files.mounts).toEqual([other]);
    await s.turn("read");
    expect(s.asked(1)).toContain("GUIDE-TEXT" + JSON.stringify([other]));
    expect(s.asked(1)).toContain("outside the workspace");
    expect(s.asked(1)).not.toContain("HOME-TEXT");
    await s.close();
    expect(about(logged(s, "session.log_notice").map(e => e["notice"] as string))).toHaveLength(1);
  }
});
test("/mount refuses the same, and /unmount takes the entry out of the settings", async () => {
  const p = place(), { home, root, other } = p;
  mounts(home, home, other);
  {
    await using s = await started(p, root, ["one"]);
    const m = s.session.mounts!;
    expect(await refusal(() => m.check(home))).toContain("holds your home folder");
    expect(await m.remove(home, "user")).toContain("removed from ~/.jharness/settings.json");
    expect(s.session.files.mounts).toEqual([other]);
  }
  await using s = await started(p, root, ["two"]);
  expect(about(s.session.takeStartNotices())).toEqual([]);
  expect(s.session.files.mounts).toEqual([other]);
});
test("the home, or a folder above it, may still be the workspace", async () => {
  const p = place();
  mounts(p.home, p.other);
  for (const root of [p.home, join(p.tmp, "up")]) {
    await using s = await started(p, root, [js(`api.readFile(${JSON.stringify(root === p.home ? "notes.txt" : "home/notes.txt")})`), "done"]);
    expect(about(s.session.takeStartNotices())).toEqual([]);
    await s.turn("read");
    expect(s.asked(1)).toContain("HOME-TEXT");
  }
});
test("the home counts by each path of a folder that is shown twice, and its neighbours and folders don't", () => {
  const { tmp, home, other } = place();
  // By a name that macOS is known for, or where only the disk says that it is the same folder, as with a bind mount.
  for (const known of [true, false]) {
    const second = new SecondPath(tmp, known);
    try {
      second.show();
      for (const x of [home, join(tmp, "up")]) expect(tooWide(second.of(x), home), `${x}, ${known}`).toContain("holds your home folder");
      expect(tooWide(second.of(other), home)).toBeNull();
    } finally { second.close(); }
  }
  for (const x of [other, dir(home, "src"), dir(tmp, "up/hom")]) expect(tooWide(x, home), x).toBeNull();
});
