import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, rmdirSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as Plain from "../../src/host/plainfiles.ts";
import { PathError } from "../../src/security/workspace.ts";
import { atOnce, bits, codeOf, isLink, isThere, mkfifo, moveOver, temporaries, text, thrown, toHardLink, toLink, watching } from "../support/files.ts";
import { cleanUp, dir, file, temp } from "../support/help.ts";

const b = (s: string): Buffer => Buffer.from(s);
let root = "", outside = "";
beforeEach(() => { const top = temp(); root = dir(top, "ws"); outside = dir(top, "outside"); });
afterEach(cleanUp);
const notPlain = (call: () => unknown, what = "the call"): string => { const e = thrown(call, what); expect(e, what).toBeInstanceOf(Plain.NotPlain); return e.message; };
const at = (stage: Plain.Stage, f: () => void) => (s: Plain.Stage): void => { if (s === stage) f(); };
const write = (f: string, s: string, create: boolean, hook?: (s: Plain.Stage) => void): boolean => Plain.write(root, f, b(s), create, hook === undefined ? {} : { at: hook });
const ws = (...names: string[]): string => join(root, ...names);

describe("PlainFilesTest", () => {
  test("writesNewAndExistingFilesAndMakesFolders", () => {
    const f = ws("a/b/c.txt");
    write(f, "one\n", true);
    expect(text(f)).toBe("one\n");
    write(f, "two\n", false);
    expect(text(f)).toBe("two\n");
    write(ws("top.txt"), "t\n", true);
    expect(text(ws("top.txt"))).toBe("t\n");
    expect(notPlain(() => write(f, "x", true))).toBe(f + " appeared while the edit waited");
    expect(notPlain(() => write(ws("a/gone.txt"), "x", false))).toBe(ws("a/gone.txt") + " is gone");
    Plain.remove(root, f, false);
    expect([Plain.exists(f), lstatSync(ws("a/b")).isDirectory()]).toEqual([false, true]);
  });

  test("aLinkAnywhereInThePathIsRefused", () => {
    symlinkSync(outside, ws("dir"));
    expect(notPlain(() => write(ws("dir/x.txt"), "x", true))).toBe(`${ws("dir")} isn't a plain folder: dir (a link)`);
    notPlain(() => write(ws("dir/deeper/x.txt"), "x", true));
    const t = file(join(outside, "t.txt"), "keep\n");
    notPlain(() => Plain.remove(root, ws("dir/t.txt"), false));
    notPlain(() => Plain.read(root, ws("dir/t.txt")));
    symlinkSync(t, ws("file.txt"));
    expect(notPlain(() => write(ws("file.txt"), "x", false))).toBe(ws("file.txt") + " isn't a plain file any more");
    notPlain(() => write(ws("file.txt"), "x", true));
    notPlain(() => Plain.remove(root, ws("file.txt"), true));
    expect(notPlain(() => Plain.openForReading(root, ws("file.txt")))).toBe(ws("file.txt") + " isn't a plain file (a link)");
    expect(notPlain(() => Plain.read(root, ws("file.txt")))).toBe(ws("file.txt") + " isn't a plain file");
    expect([text(t), readdirSync(outside)]).toEqual(["keep\n", ["t.txt"]]);
    file(ws("plain"), "f\n");
    expect(notPlain(() => write(ws("plain/x.txt"), "x", true))).toBe(`${ws("plain")} isn't a plain folder: plain (not a folder)`);
    dir(ws("folder"));
    notPlain(() => Plain.remove(root, ws("folder"), true));
  });

  test("pathsOutsideTheRootAreRefused", () => {
    for (const f of [join(outside, "x.txt"), root, root + "/a/../../x.txt", root + "/a/../x.txt", root + "2/x", "x.txt"]) {
      expect(thrown(() => write(f, "x", true), f)).toBeInstanceOf(PathError);
      expect(thrown(() => Plain.remove(root, f, false), f)).toBeInstanceOf(PathError);
      expect(thrown(() => Plain.read(root, f), f)).toBeInstanceOf(PathError);
      expect(thrown(() => Plain.openForReading(root, f), f)).toBeInstanceOf(PathError);
    }
    expect(codeOf(() => Plain.remove(root, ws("none/x.txt"), false))).toBe("ENOENT");
  });

  // A parent swapped for a link right before its missing folder is made: refused, nothing made outside.
  test("aParentSwappedBeforeAFolderIsMadeMakesNothingOutside", () => {
    dir(ws("a"));
    notPlain(() => write(ws("a/b/c.txt"), "x", true, at("mkdir", () => { renameSync(ws("a"), ws("a-moved")); symlinkSync(outside, ws("a")); })));
    expect([isThere(join(outside, "b")), isThere(ws("a-moved/b"))]).toEqual([false, false]);
  });

  // A file with a second name (a hard link, which may be outside) is refused; a FIFO is refused at once instead of blocking; a
  // replaced file keeps its mode, and no temporary file is left.
  test("hardLinksAndFifosAreRefusedAndAReplacedFileKeepsItsMode", () => {
    const t = file(join(outside, "t.txt"), "keep\n");
    linkSync(t, ws("h.txt"));
    expect(notPlain(() => write(ws("h.txt"), "x", false))).toContain("more than one name");
    expect(notPlain(() => Plain.remove(root, ws("h.txt"), false))).toContain("more than one name");
    expect(text(t)).toBe("keep\n");
    mkfifo(ws("pipe.txt"));
    atOnce(() => notPlain(() => write(ws("pipe.txt"), "x", false)));
    atOnce(() => notPlain(() => Plain.read(root, ws("pipe.txt"))));
    const run = file(ws("run.sh"), "old\n");
    chmodSync(run, 0o750);
    write(run, "new\n", false);
    expect([text(run), bits(run), temporaries(root)]).toEqual(["new\n", 0o750, []]);
  });

  test("aCreateThatFindsTheNameTakenLeavesTheOtherFile", () => {
    const f = file(ws("x.txt"), "theirs\n");
    notPlain(() => write(f, "mine\n", true));
    expect(text(f)).toBe("theirs\n");
  });

  test("setuidFilesAreRefusedAndLongNamesAreReplaced", () => {
    const su = file(ws("su.sh"), "old\n");
    chmodSync(su, 0o4755);
    expect(notPlain(() => write(su, "new\n", false))).toContain("setuid");
    expect([text(su), bits(su)]).toEqual(["old\n", 0o4755]);
    const long = file(ws("n".repeat(250) + ".txt"), "old\n");
    write(long, "new\n", false);
    expect([text(long), temporaries(root)]).toEqual(["new\n", []]);
  });

  // The temporary file swapped for a link after it was written, before the check or right before the rename: the write is refused,
  // the outside file untouched, the workspace file a plain file with its old text.
  test("aTemporaryFileSwappedForALinkIsRefusedAndTheFileKept", () => {
    const target = join(outside, "dotfile");
    for (const stage of ["filled", "rename"] as const) {
      writeFileSync(target, "outside\n");
      const f = file(ws("e.txt"), "old\n");
      notPlain(() => write(f, "server text\n", false, at(stage, () => toLink(ws(temporaries(root)[0]!), target))), stage);
      expect([text(target), isLink(f), text(f), temporaries(root)], stage).toEqual(["outside\n", false, "old\n", []]);
    }
  });

  // A created file swapped for a link right after it was written: refused, the link removed, the outside untouched.
  test("aCreatedFileSwappedForALinkIsRefused", () => {
    const target = file(join(outside, "dotfile"), "outside\n"), f = ws("n.txt");
    notPlain(() => write(f, "server text\n", true, at("created", () => toLink(f, target))));
    expect([text(target), isThere(f)]).toEqual(["outside\n", false]);
  });

  // A FIFO swapped in after the checks, right before the file or a folder on the way is opened, is refused at once, never waited
  // on; the next call works.
  test("aFifoSwappedInRightBeforeAnOpenIsRefusedInTime", () => {
    const f = file(ws("a.txt"), "old\n"), fifo = (n: string): string => mkfifo(join(outside, n));
    const [p1, p2, p3] = [fifo("p1"), fifo("p2"), fifo("p3")];
    expect(atOnce(() => notPlain(() => Plain.read(root, f, at("open", () => moveOver(p1, f)))))).toBe(f + " isn't a plain file any more (a FIFO)");
    rmSync(f);
    file(f, "old\n");
    atOnce(() => notPlain(() => write(f, "new\n", false, at("read", () => moveOver(p2, f)))));
    file(ws("sub/x.txt"), "x\n");
    atOnce(() => notPlain(() => Plain.read(root, ws("sub/x.txt"), at("folder", () => { rmSync(ws("sub/x.txt")); rmdirSync(ws("sub")); moveOver(p3, ws("sub")); }))));
    expect(Plain.read(root, file(ws("g.txt"), "g\n"))).toEqual(b("g\n"));
  });

  test("fifosSwappedInAndRenamedOverNeverUseAnythingUp", () => {
    const f = ws("d2.txt"), open = (): number => readdirSync(process.platform === "darwin" ? "/dev/fd" : "/proc/self/fd").length, before = open();
    for (let i = 0; i < 40; i++) {
      file(f, `v${i}\n`);
      const fifo = mkfifo(join(outside, "d2-" + i)), plain = file(join(outside, "plain-" + i), "p\n");
      atOnce(() => notPlain(() => Plain.read(root, f, at("open", () => moveOver(fifo, f)))));
      moveOver(plain, f);
    }
    write(f, "after\n", false);
    expect(Plain.read(root, f)).toEqual(b("after\n"));
    expect(open() - before).toBeLessThan(20);
  });

  // No such name reaches this far: the paths here are text. One that isn't valid is refused, never opened as the file it would name.
  test("aNameThatIsntValidTextIsNeverOpenedAsAnotherFile", () => {
    const decoy = file(ws("\ufffd.txt"), "decoy\n"), bad = root + "/\ud800.txt";
    for (const call of [() => Plain.read(root, bad), () => write(bad, "x", true), () => write(bad, "x", false), () => Plain.remove(root, bad, true)]) expect(codeOf(call)).toBe("EINVAL");
    expect(text(decoy)).toBe("decoy\n");
  });

  // The temporary file swapped, right before its mode is set again, for a hard link to a private file elsewhere: the file elsewhere
  // keeps its mode, nothing is replaced, and the target isn't left a link to it.
  test("aTemporaryFileSwappedForAHardLinkBeforeItsModeIsSetChangesNothingElsewhere", () => {
    const secret = file(join(outside, "secret"), "secret\n"), f = file(ws("m.txt"), "old\n");
    chmodSync(secret, 0o600);
    // Wider than the umask lets a new file be, so the mode is set again after the file is written.
    chmodSync(f, 0o666);
    let swapped = false;
    const umask = process.umask(0o022);
    try {
      watching(() => {
        const [t] = temporaries(root);
        if (t !== undefined && !swapped) { swapped = true; toHardLink(ws(t), secret); }
      }, () => notPlain(() => write(f, "new\n", false)));
    } finally { process.umask(umask); }
    expect([swapped, bits(secret), text(f), lstatSync(f).nlink, lstatSync(secret).nlink]).toEqual([true, 0o600, "old\n", 1, 1]);
  });

  test("aTemporaryFileSwappedForAFifoBeforeItsModeIsSetIsRefusedInTime", () => {
    const f = file(ws("m.txt"), "old\n");
    atOnce(() => notPlain(() => write(f, "new\n", false, at("chmod", () => { const t = ws(temporaries(root)[0]!); rmSync(t); mkfifo(t); }))));
    expect([text(f), temporaries(root)]).toEqual(["old\n", []]);
  });

  // After the rename the name is swapped. A link there is removed and the old text put back, and the error says so; another plain
  // file there is left, and the error says the old text couldn't be put back.
  test("aSwapAfterTheRenameSaysWhetherTheOldTextWasPutBack", () => {
    const target = file(join(outside, "dotfile"), "outside\n"), f = file(ws("r.txt"), "old\n");
    expect(notPlain(() => write(f, "new\n", false, at("renamed", () => toLink(f, target))))).toBe(f + " was swapped while the edit was written; its old text was put back");
    expect([text(f), isLink(f), text(target)]).toEqual(["old\n", false, "outside\n"]);
    expect(notPlain(() => write(f, "new\n", false, at("renamed", () => { rmSync(f); file(f, "theirs\n"); }))))
      .toBe(f + " was swapped while the edit was written; its old text couldn't be put back (something else has the name now, left as it is)");
    expect(text(f)).toBe("theirs\n");
  });
});

describe("plain files", () => {
  test("restore and save replace a hard link's own name only, and say so", () => {
    const other = file(join(outside, "o"), "both\n");
    linkSync(other, ws("h"));
    expect(Plain.restore(root, ws("h"), b("mine\n"), false, 0o640)).toBe(true);
    expect([text(other), text(ws("h")), bits(ws("h"))]).toEqual(["both\n", "mine\n", 0o640]);
    expect(Plain.restore(root, ws("h"), b("again\n"), false, null)).toBe(false);
    expect(bits(ws("h"))).toBe(0o640);
  });
  test("given bits hold whatever the umask, from the file's creation", () => {
    const umask = process.umask(0o077);
    try {
      Plain.write(root, ws("n"), b("x"), true, { permissions: 0o664, at: at("created", () => expect(bits(ws("n"))).toBe(0o600)) });
      expect(bits(ws("n"))).toBe(0o664);
      Plain.write(root, ws("n"), b("y"), false, { permissions: 0o444 });
      expect(bits(ws("n"))).toBe(0o444);
    } finally { process.umask(umask); }
  });
  test.skipIf(process.getuid!() === 0)("save refuses a file that may not be written, though a rename could replace it", () => {
    const f = file(ws("ro"), "x");
    chmodSync(f, 0o444);
    const e = thrown(() => Plain.save(root, f, b("y")));
    expect([(e as { code?: string }).code, e.message, text(f)]).toEqual(["EACCES", f + ": the file isn't writable", "x"]);
    chmodSync(f, 0o600);
    Plain.save(root, f, b("y"));
    Plain.save(root, ws("a/b/new"), b("z"), 0o600);
    expect([text(f), text(ws("a/b/new")), bits(ws("a/b/new"))]).toEqual(["y", "z", 0o600]);
  });
  test("keep gives the bits, and null for what isn't there", () => {
    chmodSync(file(ws("d/f"), "x"), 0o751);
    expect(Plain.keep(root, ws("d/f"))).toEqual({ data: b("x"), permissions: 0o751 });
    expect([Plain.keep(root, ws("d/none")), Plain.keep(root, ws("none/x")), Plain.read(root, ws("none/x"))]).toEqual([null, null, null]);
    // A workspace that is gone isn't a file that is gone.
    rmSync(root, { recursive: true });
    expect(codeOf(() => Plain.read(root, ws("d/f")))).toBe("ENOENT");
  });
  test("removeFolder removes an empty folder, not one behind a link", () => {
    mkdirSync(ws("a/b"), { recursive: true });
    dir(outside, "b");
    symlinkSync(outside, ws("l"));
    notPlain(() => Plain.removeFolder(root, ws("l/b")));
    expect(codeOf(() => Plain.removeFolder(root, ws("a")))).toBe("ENOTEMPTY");
    Plain.removeFolder(root, ws("a/b"));
    expect([isThere(ws("a/b")), isThere(join(outside, "b"))]).toEqual([false, true]);
    expect(codeOf(() => Plain.removeFolder(root, ws("a/b")))).toBe("ENOENT");
  });

  // The names looked at and the file read or written must be one and the same at every step; each swap here comes between two of them.
  test("a parent swapped while its missing folder is made is noticed", () => {
    dir(ws("a"));
    expect(notPlain(() => write(ws("a/b/c.txt"), "x", true, at("made", () => { renameSync(ws("a"), ws("a-moved")); dir(ws("a/b")); }))))
      .toBe(`${ws("a")} changed while its folder b was made`);
    expect([readdirSync(ws("a/b")), readdirSync(ws("a-moved/b"))]).toEqual([[], []]);
  });
  test("another file put in the target's place before the rename stays", () => {
    const f = file(ws("a"), "old\n");
    expect(notPlain(() => write(f, "new\n", false, at("chmod", () => { file(ws("theirs"), "theirs\n"); renameSync(ws("theirs"), f); })))).toBe(f + " was replaced while the edit was written");
    expect([text(f), temporaries(root)]).toEqual(["theirs\n", []]);
  });
  test("keep gives no other file's bits for the text it read", () => {
    const f = file(ws("a"), "private\n");
    chmodSync(f, 0o600);
    expect(notPlain(() => Plain.keep(root, f, { at: at("kept", () => { chmodSync(file(ws("b"), "x"), 0o666); renameSync(ws("b"), f); }) }))).toBe(f + " changed while it was read");
  });
  test("a file of 2 GB is refused, and one just below is replaced without being read", () => {
    const f = file(ws("a"), "");
    truncateSync(f, 2 ** 31 - 16);
    for (const call of [() => write(f, "new\n", false), () => Plain.read(root, f), () => Plain.keep(root, f)]) expect(notPlain(call)).toBe(f + " is too large");
    truncateSync(f, 2 ** 31 - 17);
    atOnce(() => write(f, "new\n", false), 300);
    expect(text(f)).toBe("new\n");
    expect(notPlain(() => Plain.keep(root, f, { max: 3 }))).toBe(f + " is too large");
  });
  test("a large old text is put back whole after a swap", () => {
    const f = ws("a"), target = file(join(outside, "o"), "outside\n"), old = Buffer.alloc(5_000_001, "0123456789\n");
    writeFileSync(f, old);
    expect(notPlain(() => write(f, "new\n", false, at("renamed", () => toLink(f, target))))).toContain("its old text was put back");
    expect(readFileSync(f).equals(old)).toBe(true);
  });
});
