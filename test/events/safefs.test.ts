import { afterEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { chmodSync, closeSync, constants, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Attributes, code, FLAGS, Folder, NotAFile, NotTheFileChecked, type OpenFile, place } from "../../src/events/safefs.ts";
import { atOnce as finish, inSlices } from "../../src/events/slices.ts";
import { atOnce, bits, codeOf, isLink, isThere, mkfifo, text, thrown, watching } from "../support/files.ts";
import { cleanUp, dir, file, link, MAC, temp } from "../support/help.ts";
import { swapper } from "../support/swapper.ts";
import { until } from "../support/until.ts";

const SRC = import.meta.dir + "/../../src";
afterEach(cleanUp);
/** Who may read and write everything. */
const ROOT = process.getuid!() === 0;
const key = (d: Folder, name: string): string | null => { try { return d.attributes(name).key; } catch { return null; } };
/** Opens `name` as the file it is now, as a caller does that has looked at it. */
const read = (d: Folder, name: string): OpenFile => d.forReading(name, key(d, name));
const readAll = (f: OpenFile): string => { using o = f; return o.read(0, o.size + 8).toString(); };
const chmod = (d: Folder, name: string, mode: number): void => d.setPermissions(name, mode, key(d, name));
const kind = (call: () => unknown): string => { const e = thrown(call); expect(e).toBeInstanceOf(NotAFile); return (e as NotAFile).kind; };

describe("NonBlockingFolderTest", () => {
  test("aPlainFileIsRead", () => {
    const top = temp(), whole = "hello\n".repeat(30_000);
    file(join(top, "a.txt"), whole);
    using d = Folder.open(top);
    const f = read(d, "a.txt");
    expect(f.size).toBe(whole.length);
    expect(f.read(0, f.size + 8).toString()).toBe(whole);
    expect(f.read(f.size, 1).length).toBe(0);
    expect(f.read(1, 2).toString()).toBe("el");
    expect(() => f.write(Buffer.from("x"))).toThrow();
    f.close();
    f.close();
    expect(codeOf(() => f.size)).toBe("ECLOSED");
  });

  // The heart of it: a FIFO no one writes to is refused at once, as a file and as a folder, and its mode isn't set.
  test("aFifoWithNoWriterIsRefusedWithoutBlocking", () => {
    const top = temp(), pipe = mkfifo(join(top, "pipe")), before = bits(pipe);
    atOnce(() => {
      using d = Folder.open(top);
      expect(kind(() => read(d, "pipe"))).toBe("a FIFO");
      expect(kind(() => chmod(d, "pipe", 0o666))).toBe("a FIFO");
      const e = thrown(() => d.folder("pipe"));
      expect([code(e), e.message]).toEqual(["ENOTDIR", "pipe (not a folder)"]);
      expect(codeOf(() => Folder.open(pipe))).toBe("ENOTDIR");
    });
    expect(bits(pipe)).toBe(before);
  });

  // A name swapped between a plain file (or folder) and a FIFO by renames as fast as it goes: every open ends at once, with the
  // file or refused, and some meet the FIFO.
  test("opensRacedWithAFifoNeverBlock", async () => {
    const top = temp(), stage = dir(top, "stage"), ws = dir(top, "ws");
    file(join(stage, "plain"), "hello\n");
    mkfifo(join(stage, "fifo"));
    file(join(ws, "f"), "hello\n");
    dir(ws, "d");
    const seen = { file: 0, fileFifo: 0, folder: 0, folderFifo: 0 };
    await using _ = await swapper("fifos", stage, ws);
    using d = Folder.open(ws);
    await until("both met", () => {
      for (let i = 0; i < 500; i++) {
        try { expect(readAll(read(d, "f"))).toBe("hello\n"); seen.file++; }
        catch (e) {
          if (e instanceof NotAFile) { expect(e.kind).toBe("a FIFO"); seen.fileFifo++; }
          else if (!(e instanceof NotTheFileChecked) && code(e) !== "ENOENT") throw e;
        }
        try { using sub = d.folder("d"); expect(sub.attributes().isFolder).toBe(true); seen.folder++; }
        catch (e) {
          if (code(e) === "ENOTDIR") seen.folderFifo++;
          else if (!(e instanceof NotTheFileChecked) && code(e) !== "ENOENT") throw e;
        }
      }
      return Object.values(seen).every(n => n > 0);
    }, 30_000);
  }, 60_000);

  test("aDeviceIsRefused", () => atOnce(() => {
    using dev = Folder.open("/dev");
    expect(kind(() => read(dev, "null"))).toBe("a character device");
    expect(kind(() => read(dev, "zero"))).toBe("a character device");
  }));

  test("aSocketIsRefused", () => {
    const top = temp(), s = Bun.listen({ unix: join(top, "s"), socket: { data() {} } });
    try { atOnce(() => { using d = Folder.open(top); expect(kind(() => read(d, "s"))).toContain("socket"); }); }
    finally { s.stop(true); }
  });

  // Never followed, whether to a file, a folder or a FIFO; the target's mode isn't changed.
  test("linksAreNeverFollowed", () => {
    const top = temp(), outside = dir(top, "outside"), secret = file(join(outside, "secret.txt"), "outside\n"), ws = dir(top, "ws");
    chmodSync(secret, 0o600);
    mkfifo(join(outside, "pipe"));
    link(join(ws, "file"), secret);
    link(join(ws, "sub"), outside);
    link(join(ws, "pipe"), join(outside, "pipe"));
    atOnce(() => {
      using d = Folder.open(ws);
      expect(kind(() => read(d, "file"))).toBe("a link");
      expect(kind(() => read(d, "pipe"))).toBe("a link");
      expect(kind(() => chmod(d, "file", 0o777))).toBe("a link");
      const e = thrown(() => d.folder("sub"));
      expect([code(e), e.message]).toEqual(["ENOTDIR", "sub (a link)"]);
      expect(d.attributes("file").isLink).toBe(true);
    });
    expect(bits(secret)).toBe(0o600);
    // The root itself is followed.
    link(join(top, "ws-link"), ws);
    using d = Folder.open(join(top, "ws-link"));
    expect(d.attributes("sub").isLink).toBe(true);
  });

  test("aFolderIsNotAFileAndAFileIsNotAFolder", () => {
    const top = temp();
    file(join(top, "sub/a.txt"), "a\n");
    using d = Folder.open(top);
    expect(kind(() => read(d, "sub"))).toBe("a folder");
    using sub = d.folder("sub");
    expect(thrown(() => sub.folder("a.txt")).message).toBe("a.txt (not a folder)");
    expect(readAll(read(sub, "a.txt"))).toBe("a\n");
    const s = statSync(join(top, "sub"), { bigint: true });
    expect(sub.attributes().key).toBe(`${s.dev}:${s.ino}`);
    expect(sub.attributes().key).toBe(d.attributes("sub").key);
    expect(codeOf(() => Folder.open(join(top, "sub/a.txt")))).toBe("ENOTDIR");
  });

  test("aMissingNameIsNoSuchFile", () => {
    const top = temp();
    using d = Folder.open(top);
    for (const call of [() => read(d, "none"), () => d.folder("none"), () => chmod(d, "none", 0o400), () => d.attributes("none"), () => Folder.open(join(top, "none"))])
      expect(codeOf(call)).toBe("ENOENT");
    expect(thrown(() => d.attributes("none")).message).toBe("none");
  });

  test.skipIf(ROOT)("permissionDeniedIsAccessDenied", () => {
    const top = temp();
    chmodSync(file(join(top, "closed.txt")), 0);
    chmodSync(dir(top, "closed"), 0);
    using d = Folder.open(top);
    expect(codeOf(() => read(d, "closed.txt"))).toBe("EACCES");
    expect(codeOf(() => d.folder("closed"))).toBe("EACCES");
  });

  // The mode is set on the file itself, also on one that can be written but not read.
  test("permissionsAreSetOnAPlainFile", () => {
    const top = temp(), a = file(join(top, "a.txt"), "x\n"), w = file(join(top, "w.txt"), "x\n");
    chmodSync(w, 0o200);
    using d = Folder.open(top);
    chmod(d, "a.txt", 0o751);
    chmod(d, "w.txt", 0o640);
    expect([bits(a), bits(w), text(w)]).toEqual([0o751, 0o640, "x\n"]);
  });

  // Creates, renames and deletes act on the held folder, never through a link.
  test("newFilesRenamesAndDeletesStayInTheFolder", () => {
    const top = temp(), outside = dir(top, "outside"), ws = dir(top, "ws");
    link(join(ws, "link"), join(outside, "new.txt"));
    using d = Folder.open(ws);
    expect(codeOf(() => d.createNew("link"))).toBe("EEXIST");
    { using f = d.createNew("t.tmp", 0o600); f.write(Buffer.from("new\n")); }
    expect(d.attributes("t.tmp").permissions).toBe(0o600);
    d.rename("t.tmp", "link");
    expect([d.attributes("link").isFile, text(join(ws, "link"))]).toEqual([true, "new\n"]);
    d.deleteFile("link");
    expect([isThere(join(outside, "new.txt")), isThere(join(ws, "link"))]).toEqual([false, false]);
  });

  test("onlyOneNameIsOpened", () => {
    const top = temp();
    file(join(top, "sub/a.txt"), "a\n");
    using d = Folder.open(join(top, "sub"));
    for (const bad of ["..", ".", "../sub/a.txt", "x/y", "/etc/passwd", "", "a\0b"])
      for (const call of [() => read(d, bad), () => d.forReading(bad, "1:1"), () => d.folder(bad), () => d.attributes(bad), () => d.createNew(bad), () => d.createFolder(bad),
        () => d.rename("a.txt", bad), () => d.rename(bad, "b"), () => d.deleteFile(bad), () => d.deleteFolder(bad), () => d.setPermissions(bad, 0o777, "1:1")])
        expect(codeOf(call, bad)).toBe("EINVAL");
    expect(text(join(top, "sub/a.txt"))).toBe("a\n");
  });

  // A file other than the one checked (swapped in after it was looked at) is neither read nor changed.
  test("onlyTheFileCheckedIsReadOrChanged", () => {
    const top = temp(), a = file(join(top, "a.txt"), "a\n"), other = file(join(top, "other.txt"), "other\n");
    chmodSync(other, 0o600);
    using d = Folder.open(top);
    const checked = key(d, "a.txt");
    renameSync(other, a);
    for (const call of [() => d.forReading("a.txt", checked), () => d.setPermissions("a.txt", 0o666, checked), () => d.forReading("a.txt", null)])
      expect(thrown(call)).toBeInstanceOf(NotTheFileChecked);
    expect(bits(a)).toBe(0o600);
  });

  // A lone surrogate would reach the disk as U+FFFD, which is another file's name.
  test("aNameThatIsntValidTextIsRefused", () => {
    const top = temp(), bad = "\ud800", decoy = file(join(top, "\ufffd"), "decoy\n");
    using d = Folder.open(top);
    for (const call of [() => d.forReading(bad, null), () => d.folder(bad), () => d.attributes(bad), () => d.deleteFile(bad), () => d.createNew(bad), () => Folder.open(`${top}/${bad}`)])
      expect(codeOf(call)).toBe("EINVAL");
    expect(text(decoy)).toBe("decoy\n");
  });

  test("aClosedFolderOpensNothing", () => {
    const top = temp();
    file(join(top, "a.txt"), "a\n");
    const d = Folder.open(top), k = key(d, "a.txt");
    d.close();
    d.close();
    for (const call of [() => d.forReading("a.txt", k), () => d.attributes(), () => d.folder("x"), () => d.deleteFile("a.txt")]) expect(codeOf(call)).toBe("ECLOSED");
    expect(isThere(join(top, "a.txt"))).toBe(true);
  });

  // The flags differ between Linux on its two processors, and macOS. This system's must be what its own headers say.
  test("eachTargetHasItsConstants", () => {
    expect([FLAGS["linux-x64"].DIRECTORY, FLAGS["linux-arm64"].DIRECTORY, FLAGS["linux-arm64"].NOFOLLOW, FLAGS["darwin-arm64"].NOFOLLOW]).toEqual([0o200000, 0o40000, 0o100000, 0x100]);
    const here = FLAGS[`${process.platform}-${process.arch}` as keyof typeof FLAGS];
    const { O_WRONLY, O_CREAT, O_EXCL, O_NOCTTY, O_NONBLOCK, O_DIRECTORY, O_NOFOLLOW } = constants;
    expect(here).toEqual({ WRONLY: O_WRONLY, CREAT: O_CREAT, EXCL: O_EXCL, NOCTTY: O_NOCTTY, NONBLOCK: O_NONBLOCK, DIRECTORY: O_DIRECTORY, NOFOLLOW: O_NOFOLLOW, CLOEXEC: here.CLOEXEC } as typeof here);
  });
});

describe("Folder", () => {
  // On macOS what the disk says is read from the C library's own struct.
  test("what it says of a name is what node says", () => {
    const top = temp();
    file(join(top, "ü ß 日本.txt"), "12345");
    chmodSync(join(top, "ü ß 日本.txt"), 0o4751);
    link(join(top, "l"), "nowhere");
    dir(top, "d");
    using d = Folder.open(top);
    for (const name of ["ü ß 日本.txt", "l", "d"]) {
      const a = d.attributes(name), s = lstatSync(join(top, name), { bigint: true });
      expect(a satisfies Attributes).toMatchObject({ key: `${s.dev}:${s.ino}`, mode: Number(s.mode), links: Number(s.nlink), size: Number(s.size) });
    }
  });
  test("a new file and a new folder get their bits, narrowed by the umask", () => {
    const top = temp(), umask = process.umask(0o027);
    try {
      using d = Folder.open(top);
      for (const mode of [0o600, 0o666, 0o755, 0o444]) { d.createNew("f" + mode, mode).close(); expect(bits(join(top, "f" + mode))).toBe(mode & ~0o027); }
      d.createNew("plain").close();
      d.createFolder("sub");
      expect([bits(join(top, "plain")), bits(join(top, "sub"))]).toEqual([0o640, 0o750]);
      expect(codeOf(() => d.createFolder("sub"))).toBe("EEXIST");
    } finally { process.umask(umask); }
  });
  test("a folder that isn't empty stays, and says so", () => {
    const top = temp();
    file(join(top, "d/x"));
    using d = Folder.open(top);
    expect(codeOf(() => d.deleteFolder("d"))).toBe("ENOTEMPTY");
    expect(thrown(() => d.deleteFolder("d")).message).toBe("d: Directory not empty");
    rmSync(join(top, "d/x"));
    d.deleteFolder("d");
    expect(isThere(join(top, "d"))).toBe(false);
  });
  test("what is held open is the folder, wherever its path leads by now", () => {
    const top = temp(), outside = dir(top, "outside");
    dir(top, "ws/a");
    using ws = Folder.open(join(top, "ws"));
    using a = ws.folder("a");
    renameSync(join(top, "ws/a"), join(top, "ws/moved"));
    symlinkSync(outside, join(top, "ws/a"));
    a.createNew("new").close();
    a.createFolder("sub");
    expect([isThere(join(outside, "new")), isThere(join(outside, "sub")), isThere(join(top, "ws/moved/new")), isThere(join(top, "ws/moved/sub"))]).toEqual([false, false, true, true]);
  });
  test("another folder put in place between the look and the open is refused", () => {
    const top = temp();
    file(join(top, "a/f"), "checked");
    file(join(top, "b/f"), "swapped in");
    using d = Folder.open(top);
    watching(() => { renameSync(join(top, "a"), join(top, "c")); renameSync(join(top, "b"), join(top, "a")); }, () => expect(thrown(() => d.folder("a"))).toBeInstanceOf(NotTheFileChecked));
  });
  // There every name in an open folder would seem to be missing, and a write would make files anew.
  test.skipIf(MAC || Bun.which("bwrap") === null)("without /proc nothing is said to be missing", () => {
    const top = temp(), script = `import { atOnce } from "${SRC}/events/slices.ts"; import { Folder, place } from "${SRC}/events/safefs.ts"; import * as Plain from "${SRC}/host/plainfiles.ts";
      const top = process.argv.at(-1), said = [];
      for (const call of [() => Plain.read(top, top + "/a"), () => Plain.save(top, top + "/a", Buffer.from("x")), () => Folder.open(top), () => place(top)])
        try { said.push("done: " + call()); } catch (e) { said.push(e.message); }
      console.log(JSON.stringify([...new Set(said), atOnce(Folder.deletingTree(top + "/tree"))]));`;
    file(join(top, "a"), "there");
    file(join(top, "tree/x"));
    for (const proc of [["--tmpfs", "/proc"], ["--unshare-pid", "--tmpfs", "/proc", "--symlink", "/dev", "/proc/self"]]) {
      const r = Bun.spawnSync(["bwrap", "--dev-bind", "/", "/", ...proc, process.execPath, "-e", script, top], { env: {}, stderr: "inherit" });
      expect(JSON.parse(r.stdout.toString())).toEqual(["/proc doesn't show this program's open files, so no file can be opened safely; mount /proc", false]);
    }
    expect([text(join(top, "a")), isThere(join(top, "tree/x"))]).toEqual(["there", true]);
  });
  test("no descriptor is left open", () => {
    const top = temp(), count = (): number => readdirSync(MAC ? "/dev/fd" : "/proc/self/fd").length;
    file(join(top, "a/b/c"), "x");
    mkfifo(join(top, "a/p"));
    const round = (): void => {
      using d = Folder.open(top);
      using a = d.folder("a");
      read(a, "p");
    };
    const before = count();
    for (let i = 0; i < 50; i++) { try { round(); } catch { /* a FIFO */ } finish(Folder.deletingTree(join(top, "none"))); }
    // What other tests left may be closed meanwhile, or a little more opened; a leak would be 50.
    expect(count() - before).toBeLessThan(25);
  });
});

describe("deletingTree", () => {
  test("removes everything, links themselves, and folders that can't be written", async () => {
    const top = temp(), outside = file(join(top, "outside/keep"), "keep"), tree = dir(top, "tree");
    for (let i = 0; i < 300; i++) file(join(tree, `d${i % 7}/e/f${i}`));
    link(join(tree, "l"), join(top, "outside"));
    link(join(tree, "d1/dangling"), "nowhere");
    mkfifo(join(tree, "p"));
    chmodSync(join(tree, "d2/e"), 0o500);
    chmodSync(join(tree, "d2"), 0o500);
    expect(await inSlices(Folder.deletingTree(tree))).toBe(true);
    expect([isThere(tree), text(outside)]).toEqual([false, "keep"]);
    expect(finish(Folder.deletingTree(tree))).toBe(true);
    link(tree, join(top, "outside"));
    expect(finish(Folder.deletingTree(tree))).toBe(true);
    expect([isThere(tree), text(outside)]).toEqual([false, "keep"]);
  });
  test("a folder swapped for a link right before it is opened sends nothing outside", () => {
    const top = temp(), outside = file(join(top, "outside/keep"), "keep"), tree = dir(top, "tree");
    file(join(tree, "d/f"));
    let swapped = false, opens = 0;
    const gone = watching(() => {
      if (swapped || !isThere(join(tree, "d"))) return;
      // The first open is the tree's own.
      if (opens++ === 0) return;
      swapped = true;
      renameSync(join(tree, "d"), join(top, "held"));
      symlinkSync(join(top, "outside"), join(tree, "d"));
    }, () => finish(Folder.deletingTree(tree)));
    expect([gone, swapped, isThere(tree), text(outside), isThere(join(top, "held/f"))]).toEqual([true, true, false, "keep", true]);
  });
  test("a tree deeper than the calls a program can nest", () => {
    // On macOS the time goes up with the square of the depth, in the system itself: 3,000 took 52 s.
    const top = temp(), depth = MAC ? 1200 : 20_000;
    expect(Bun.spawnSync(["python3", "-c", "import os,sys\nos.chdir(sys.argv[1])\nfor i in range(int(sys.argv[2])): os.mkdir('d'); os.chdir('d')", top, String(depth)], { env: {}, stderr: "inherit" }).exitCode).toBe(0);
    // With little room for calls, as when the host is deep in work of its own.
    const nested = (n: number): boolean => n === 0 ? finish(Folder.deletingTree(join(top, "d"))) : nested(n - 1);
    expect(nested(1000)).toBe(true);
    expect(isThere(join(top, "d"))).toBe(false);
  }, 60_000);
  test.skipIf(MAC)("a file whose name isn't text goes too, and no other in its place", () => {
    const top = temp(), tree = dir(top, "tree"), at = (n: Buffer): Buffer => Buffer.concat([Buffer.from(tree + "/"), n]);
    writeFileSync(at(Buffer.from([0xe9])), "real");
    expect(finish(Folder.deletingTree(tree))).toBe(true);
    expect(isThere(tree)).toBe(false);
    // A folder with such a name stays, and its neighbours go.
    dir(tree);
    mkdirSync(at(Buffer.from([0xe9])));
    file(join(tree, "x"));
    expect(finish(Folder.deletingTree(tree))).toBe(false);
    expect(isThere(join(tree, "x"))).toBe(false);
  });
});

test.skipIf(MAC)("place opens a path without following a link, and a last one itself", () => {
  const top = temp();
  file(join(top, "d/f"), "x");
  link(join(top, "l"), "d");
  closeSync(place(join(top, "d/f")));
  closeSync(place(join(top, "l")));
  expect(codeOf(() => place(join(top, "l/f")))).toBe("ENOTDIR");
});

describe("moveInto", () => {
  test("moves between open folders and replaces nothing, not even an empty folder", () => {
    const top = temp(), from = dir(top, "from"), to = dir(top, "to");
    using a = Folder.open(from);
    using b = Folder.open(to);
    file(from + "/tree/x.txt", "x\n");
    a.moveInto("tree", b, "new");
    expect([isThere(from + "/tree"), readFileSync(to + "/new/x.txt", "utf8")]).toEqual([false, "x\n"]);
    for (const [what, make] of [["a file", (p: string): void => { file(p, "theirs"); }], ["a folder", (p: string): void => { mkdirSync(p); }], ["a full folder", (p: string): void => { file(p + "/f"); }],
      ["a link to a folder", (p: string): void => { symlinkSync(dir(top, "elsewhere"), p); }], ["a link to nothing", (p: string): void => { symlinkSync("nowhere", p); }]] as const) {
      dir(from, "tree");
      make(to + "/taken");
      const before = lstatSync(to + "/taken").ino;
      expect(codeOf(() => { a.moveInto("tree", b, "taken"); }), what).toBe("EEXIST");
      expect([lstatSync(to + "/taken").ino, isThere(from + "/tree"), readdirSync(dir(top, "elsewhere"))], what).toEqual([before, true, []]);
      rmSync(to + "/taken", { recursive: true });
    }
    expect(codeOf(() => { a.moveInto("gone", b, "x"); })).toBe("ENOENT");
    for (const odd of ["", "..", "a/b"]) for (const [f, t] of [[odd, "x"], ["tree", odd]] as const) expect(codeOf(() => { a.moveInto(f, b, t); }), JSON.stringify([f, t])).toBe("EINVAL");
  });
  test("without such a rename it looks right before a plain one", () => {
    const top = temp(), no = (c: string) => (): void => { throw Object.assign(new Error(c), { code: c }); };
    using a = Folder.open(dir(top, "from"));
    using b = Folder.open(dir(top, "to"));
    for (const c of ["ENOSYS", "EINVAL", "ENOTSUP"]) {
      dir(top, "from/tree");
      for (const make of [(p: string): void => { mkdirSync(p); }, (p: string): void => { symlinkSync("nowhere", p); }]) {
        make(top + "/to/new");
        expect(codeOf(() => { a.moveInto("tree", b, "new", no(c)); }), c).toBe("EEXIST");
        expect(isThere(top + "/from/tree")).toBeTrue();
        rmSync(top + "/to/new", { recursive: true });
      }
      a.moveInto("tree", b, "new", no(c));
      expect([isThere(top + "/from/tree"), isThere(top + "/to/new")]).toEqual([false, true]);
      rmSync(top + "/to/new", { recursive: true });
    }
    dir(top, "from/tree");
    for (const c of ["EXDEV", "EACCES", "ENOENT"]) expect(codeOf(() => { a.moveInto("tree", b, "new", no(c)); })).toBe(c);
    expect(isThere(top + "/to/new"), "another error is the answer").toBeFalse();
    b.close();
    expect(codeOf(() => { a.moveInto("tree", b, "new", no("ENOSYS")); })).toBe("ECLOSED");
  });
  // Its parent's path leads elsewhere by then.
  test("goes into the folder that is held open, wherever its path leads", () => {
    const top = temp(), to = dir(top, "to"), out = dir(top, "out");
    file(top + "/from/tree/x.txt");
    using a = Folder.open(top + "/from");
    using b = Folder.open(to);
    renameSync(to, top + "/moved");
    symlinkSync(out, to);
    a.moveInto("tree", b, "new");
    expect([readdirSync(out), isThere(top + "/moved/new/x.txt")]).toEqual([[], true]);
  });
});

describe("copyingInto", () => {
  /** Everything below a folder: its kind and permissions, and what a file or link holds. */
  const all = (root: string, at = "."): string[] => readdirSync(join(root, at)).sort().flatMap(n => {
    const p = join(at, n), s = lstatSync(join(root, p)), mode = (s.mode & 0o777).toString(8);
    return s.isSymbolicLink() ? [`${p} -> ${readlinkSync(join(root, p))}`] : s.isDirectory() ? [`${p}/ ${mode}`, ...all(root, p)] : [`${p} ${mode} ${Bun.hash(readFileSync(join(root, p)))}`];
  });
  const tree = (root: string): void => {
    file(root + "/a/b/c.txt", "c\n");
    file(root + "/large", "0123456789".repeat(300_000));
    file(root + "/empty", "");
    file(root + "/run.sh", "#!/bin/sh\n");
    chmodSync(root + "/run.sh", 0o755);
    dir(root, "nothing");
    symlinkSync("a/b/c.txt", root + "/link");
    symlinkSync("/nowhere/at all", root + "/a/dangling");
    file(root + "/caf\u00e9 \u{1f600}/x y", "y");
    chmodSync(root + "/a/b/c.txt", 0o444);
    chmodSync(root + "/a/b", 0o555);
  };
  test("gives the same tree, and a name that is no text too", async () => {
    const top = temp(), from = top + "/from/tree";
    tree(from);
    using a = Folder.open(top + "/from");
    using b = Folder.open(dir(top, "to"));
    await inSlices(a.copyingInto("tree", b, "new"));
    expect(all(top + "/to/new")).toEqual(all(from));
    expect(all(from).length).toBeGreaterThan(10);
    if (!MAC) { const odd = Buffer.concat([Buffer.from(from + "/"), Buffer.from("caf\xe9", "latin1")]); mkdirSync(odd); writeFileSync(Buffer.concat([odd, Buffer.from("/\xff", "latin1")]), "odd"); }
    await inSlices(a.copyingInto("tree", b, "again"));
    expect(Bun.spawnSync(["/usr/bin/diff", "-r", from, top + "/to/again"], { stderr: "ignore" }).stdout.toString()).toBe("");
    for (const t of [from, top + "/to/new", top + "/to/again"]) chmodSync(t + "/a/b", 0o755);
  });
  test("writes over nothing, and leaves what it can't copy", () => {
    const top = temp();
    file(top + "/from/tree/x", "mine");
    using a = Folder.open(top + "/from");
    using b = Folder.open(dir(top, "to"));
    for (const make of [(p: string): void => { file(p, "theirs"); }, (p: string): void => { mkdirSync(p); }, (p: string): void => { symlinkSync(dir(top, "elsewhere"), p); }]) {
      make(top + "/to/new");
      expect(codeOf(() => { finish(a.copyingInto("tree", b, "new")); })).toBe("EEXIST");
      rmSync(top + "/to/new", { recursive: true });
    }
    expect(readdirSync(dir(top, "elsewhere"))).toEqual([]);
    mkfifo(top + "/from/tree/pipe");
    expect(thrown(() => { finish(a.copyingInto("tree", b, "new")); })).toBeInstanceOf(NotAFile);
    expect(codeOf(() => { finish(a.copyingInto("gone", b, "other")); })).toBe("ENOENT");
    expect(isThere(top + "/to/other")).toBeFalse();
  });
  // Another process puts something into the new folders while they are filled.
  test("follows nothing that comes into the copy meanwhile", () => {
    const top = temp(), out = dir(top, "out");
    for (const n of ["d/x", "e/x", "f"]) file(`${top}/from/tree/${n}`, "mine");
    file(out + "/x", "theirs");
    using a = Folder.open(top + "/from");
    using b = Folder.open(dir(top, "to"));
    for (const name of ["d", "f"]) {
      const work = a.copyingInto("tree", b, "new-" + name);
      work.next();
      symlinkSync(name === "d" ? out : out + "/x", `${top}/to/new-${name}/${name}`);
      expect(codeOf(() => { finish(work); }), name).toBe("EEXIST");
    }
    expect([readdirSync(out), readFileSync(out + "/x", "utf8")]).toEqual([["x"], "theirs"]);
  });
  test("a folder that somebody fills or swaps right after it was made is not filled", () => {
    const top = temp(), out = dir(top, "out"), fds = (): number => readdirSync(MAC ? "/dev/fd" : "/proc/self/fd").length;
    file(top + "/from/tree/x", "mine");
    using a = Folder.open(top + "/from");
    using b = Folder.open(dir(top, "to"));
    const before = fds();
    for (const [name, meanwhile, says] of [["filled", (p: string): void => { file(p + "/theirs"); }, "ESTALE"], ["swapped", (p: string): void => { rmdirSync(p); symlinkSync(out, p); }, "ENOTDIR"]] as const)
      watching(() => { const p = `${top}/to/${name}`; if (isThere(p) && !isLink(p) && readdirSync(p).length === 0) meanwhile(p); }, () => { expect(codeOf(() => { finish(a.copyingInto("tree", b, name)); }), name).toBe(says); });
    expect([readdirSync(out), readdirSync(top + "/to/filled"), fds()]).toEqual([[], ["theirs"], before]);
  });
  // The clone's own folder may be the user's alone, but a program of theirs works in it.
  test("nothing in the tree is opened through a link that came after the look", () => {
    const top = temp(), from = dir(top, "from/tree"), swap = (name: string) => (): void => {
      if (!isThere(from + "/" + name) || isThere(from + "/was")) return;
      renameSync(from + "/" + name, from + "/was");
      symlinkSync(from + "/was", from + "/" + name);
    };
    using a = Folder.open(top + "/from");
    using b = Folder.open(dir(top, "to"));
    for (const [name, path, says] of [["f", "f", "ELOOP"], ["d", "d/x", "ENOTDIR"]] as const) {
      file(`${from}/${path}`, "x");
      const work = a.copyingInto("tree", b, name);
      work.next();
      watching(swap(name), () => { expect(codeOf(() => { finish(work); })).toBe(says); });
      rmSync(from, { recursive: true });
    }
  });
  test("what is copied is closed to others until it is done", () => {
    const top = temp(), from = top + "/from/tree", modes = new Set<string>();
    file(from + "/d/large", "0123456789".repeat(300_000));
    chmodSync(from + "/d/large", 0o666);
    for (const d of [from, from + "/d"]) chmodSync(d, 0o777);
    using a = Folder.open(top + "/from");
    using b = Folder.open(dir(top, "to"));
    for (const _ of a.copyingInto("tree", b, "new")) for (const p of ["", "/d", "/d/large"])
      if (isThere(top + "/to/new" + p)) modes.add(`${p} ${(lstatSync(top + "/to/new" + p).mode & 0o777).toString(8)}`);
    expect([...modes].filter(m => !m.endsWith("00")), "but for what is done").toEqual(["/d/large 666", "/d 777"]);
    expect([...modes].filter(m => m.endsWith("00"))).toEqual([" 700", "/d 700", "/d/large 600"]);
  });
  test("a folder of many names is read with pauses, to be copied and to be deleted", async () => {
    const top = temp(), N = 5000;
    for (let i = 0; i < N; i++) writeFileSync(`${dir(top, "from/tree")}/${i}`, "");
    using a = Folder.open(top + "/from");
    using b = Folder.open(dir(top, "to"));
    const work = a.copyingInto("tree", b, "new");
    for (let i = 0; i < 4; i++) work.next();
    expect(b.names().length && readdirSync(top + "/to/new").length, "it still reads").toBe(0);
    await inSlices(work);
    expect(readdirSync(top + "/to/new").length).toBe(N);
    const gone = b.deletingIn("new");
    for (let i = 0; i < 4; i++) gone.next();
    expect(readdirSync(top + "/to/new").length).toBe(N);
    expect(await inSlices(gone)).toBeTrue();
  });
  test.skipIf(MAC)("names that aren't text keep their bytes in a folder of any size", async () => {
    const top = temp(), tree = Buffer.from(dir(top, "from/tree") + "/"), N = 3000;
    for (let i = 0; i < N; i++) writeFileSync(Buffer.concat([tree, Buffer.from(`caf\xe9-${"n".repeat(30)}-${i}`, "latin1")]), String(i));
    using a = Folder.open(top + "/from");
    using b = Folder.open(dir(top, "to"));
    await inSlices(a.copyingInto("tree", b, "new"));
    const names = (d: string): string[] => readdirSync(d, { encoding: "buffer" }).map(n => n.toString("latin1")).sort();
    expect(names(top + "/to/new")).toEqual(names(top + "/from/tree"));
  });
  test("can be given up in the middle, and leaves no descriptor open", async () => {
    const top = temp(), fds = (): number => readdirSync(MAC ? "/dev/fd" : "/proc/self/fd").length;
    tree(top + "/from/tree");
    using a = Folder.open(top + "/from");
    using b = Folder.open(dir(top, "to"));
    const before = fds();
    for (let i = 1; i < 12; i++) {
      const work = a.copyingInto("tree", b, "new" + i);
      for (let n = 0; n < i; n++) work.next();
      work.return();
      expect(await inSlices(b.deletingIn("new" + i))).toBeTrue();
    }
    expect([fds(), readdirSync(top + "/to")]).toEqual([before, []]);
    chmodSync(top + "/from/tree/a/b", 0o755);
  });
});
describe("deletingIn", () => {
  test.skipIf(ROOT)("a folder that can't be read stays, with what is around it, and the answer says so", () => {
    const top = temp(), shut = dir(top, "x/shut");
    file(shut + "/in");
    file(top + "/x/beside");
    using a = Folder.open(top);
    chmodSync(shut, 0o300);
    expect([finish(a.deletingIn("x")), readdirSync(top + "/x")]).toEqual([false, ["shut"]]);
    // One that lets itself be opened, and then not be read.
    chmodSync(shut, 0o500);
    const spy = spyOn(fs, "fchmodSync").mockImplementation(() => { throw Object.assign(new Error("EPERM"), { code: "EPERM" }); });
    try { expect(finish(a.deletingIn("x"))).toBeFalse(); } finally { spy.mockRestore(); }
    expect(isThere(shut + "/in")).toBeTrue();
    chmodSync(shut, 0o700);
  });
  test("removes one name of an open folder, wherever its path leads, and the folder stays open", () => {
    const top = temp(), to = dir(top, "to");
    file(to + "/x/y/z");
    file(top + "/out/x/keep");
    using b = Folder.open(to);
    renameSync(to, top + "/moved");
    symlinkSync(top + "/out", to);
    expect(finish(b.deletingIn("x"))).toBeTrue();
    expect([readdirSync(top + "/moved"), isThere(top + "/out/x/keep"), b.names()]).toEqual([[], true, []]);
    expect(finish(b.deletingIn("gone")), "it is gone").toBeTrue();
    for (const odd of ["", "..", "a/b"]) expect(codeOf(() => { finish(b.deletingIn(odd)); })).toBe("EINVAL");
  });
});

describe("a folder's names in parts", () => {
  const fds = (): number => readdirSync(MAC ? "/dev/fd" : "/proc/self/fd").length;
  test("they are the folder's names, and the descriptor goes", () => {
    const top = temp(), before = fds();
    for (let i = 0; i < 3000; i++) writeFileSync(join(top, `${"é😀".repeat(i % 20)}${i}`), "");
    writeFileSync(join(top, "x".repeat(255)), "");
    {
      using d = Folder.open(top);
      const parts = [...d.parts()];
      expect(parts.length).toBeGreaterThan(1);
      expect(parts.flat().sort()).toEqual(readdirSync(top).sort());
      expect(d.names().sort()).toEqual(readdirSync(top).sort());
      // Again from the start, and left in the middle.
      for (const part of d.parts()) { expect(part).toEqual(parts[0]!); break; }
      expect(fds()).toBe(before + 1);
    }
    expect(fds()).toBe(before);
  });
  test("an empty folder has none, and a closed one is refused", () => {
    const d = Folder.open(temp());
    expect([...d.parts()].flat()).toEqual([]);
    d.close();
    expect(codeOf(() => [...d.parts()])).toBe("ECLOSED");
  });
  test.skipIf(MAC)("a name that isn't UTF-8 is given as names gives it", () => {
    const top = temp();
    writeFileSync(Buffer.concat([Buffer.from(top + "/a"), Buffer.from([0xff, 0x62])]), "");
    using d = Folder.open(top);
    expect([...d.parts()].flat()).toEqual(d.names());
  });
});
