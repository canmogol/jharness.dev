import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { closeSync, constants, readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { MAX_HIDDEN_FILES } from "../../src/process/policy.ts";
import { offers } from "../../src/process/childsandbox.ts";
import { open, ReadsDescriptors, tooFewDescriptors } from "../../src/process/readsdescriptors.ts";
import { cleanUp, dir, file, link, temp } from "../support/help.ts";
import { host, LINUX } from "../support/sandbox.ts";

afterEach(cleanUp);

let d: string;
beforeEach(() => { d = dir(temp(), "d"); });
const opens = (p: string): void => closeSync(open(p));
const held = (): number => readdirSync("/proc/self/fd").length;

describe.if(LINUX)("ReadsDescriptorsTest", () => {
  test("linksAnywhereOnThePathAreRefused", () => {
    const real = dir(d, "real/sub"), f = file(real + "/f.txt"), before = held();
    opens(real);
    opens(f);
    link(d + "/link", d + "/real");
    link(real + "/flink", f);
    expect(() => open(d + "/link")).toThrow(/it is a link now/);
    expect(() => open(d + "/link/sub/f.txt")).toThrow(/a link is on its way now/);
    expect(() => open(real + "/flink")).toThrow(/it is a link now/);
    expect(() => open(d + "/gone")).toThrow(/it is gone/);
    expect(() => open("relative/path")).toThrow(/nothing runs/);
    expect(() => open(d + "/real/../real")).toThrow(/nothing runs/);
    expect(held()).toBe(before); // a refusal leaves nothing open
  });

  test("onlyFoldersAndPlainFilesAreOpened", async () => {
    const server = createServer();
    await new Promise<void>(done => server.listen(d + "/s.sock", done));
    expect(() => open(d + "/s.sock")).toThrow(/isn't a folder or a plain file/);
    server.close();
    await host(d, "mkfifo", d + "/f.fifo");
    // O_PATH never opens the FIFO for reading, so this returns at once.
    expect(() => open(d + "/f.fifo")).toThrow(/isn't a folder or a plain file/);
    expect(() => open("/dev/null")).toThrow(/isn't a folder or a plain file/);
  });

  test("descriptorsAreHandedOnInOrderAndAPathTwiceIsOpenedTwice", () => {
    const f = file(d + "/f.txt"), before = held();
    let hooks = 0;
    const fds = new ReadsDescriptors(() => hooks++);
    expect(fds.descriptors).toBeEmpty();
    expect([fds.bind(d), fds.bind(f), fds.bind(d)]).toEqual([["--ro-bind-fd", "3", d], ["--ro-bind-fd", "4", f], ["--ro-bind-fd", "5", d]]);
    expect(new Set(fds.descriptors).size).toBe(3); // bubblewrap closes each, so each is its own
    expect(hooks).toBe(3);
    fds.close();
    fds.close();
    expect(() => fds.bind(d)).toThrow("closed");
    // Fewer when one that an earlier test file left was closed meanwhile.
    expect(held()).toBeLessThanOrEqual(before);
  });

  // The name of an old one is in the start-up notice and in each refusal (ReadsBindRaceTest).
  test("anOldBubblewrapIsNamed", () => {
    const help = "usage: bwrap\n\n    --ro-bind SRC DEST           Not --ro-bind-fd\n    --bind-fd FD DEST            Bind open directory or path fd on DEST\n";
    expect([offers(help, "--ro-bind"), offers(help, "--bind-fd"), offers(help, "--ro-bind-fd"), offers("", "--bind-fd")]).toEqual([true, true, false, false]);
    expect(offers(help + "    --ro-bind-fd FD DEST         Bind open directory or path fd read-only on DEST\n", "--ro-bind-fd")).toBe(true);
  });

  test("aLowOpenFilesLimitIsNamed", () => {
    expect(tooFewDescriptors(MAX_HIDDEN_FILES, 1 << 20)).toBeNull();
    expect(tooFewDescriptors(10, 1024)).toBeNull();
    expect(tooFewDescriptors(600, 1024)).toContain("limit of 1024 open files (ulimit -n)");
  });

  // So that an automount point at the end of the path is mounted, not bound as its empty folder.
  test("aFolderAtTheEndIsOpenedAsAFolder", () => {
    const flags = (p: string): number => {
      const fd = open(p);
      try { return Number.parseInt(/^flags:\s+(\d+)/m.exec(readFileSync("/proc/self/fdinfo/" + fd, "utf8"))![1]!, 8); }
      finally { closeSync(fd); }
    };
    expect(flags(d) & constants.O_DIRECTORY).not.toBe(0);
    expect(flags(file(d + "/f.txt")) & constants.O_DIRECTORY).toBe(0);
  });
});
