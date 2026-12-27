import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, closeSync, constants, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Attributes, code, FLAGS, Folder, NotAFile, NotTheFileChecked, type OpenFile, place } from "../../src/events/safefs.ts";
import { atOnce as finish, inSlices } from "../../src/events/slices.ts";
import { atOnce, bits, codeOf, isThere, mkfifo, text, thrown, watching } from "../support/files.ts";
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
