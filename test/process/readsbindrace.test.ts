import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, renameSync, symlinkSync } from "node:fs";
import type { Event } from "../../src/events/bus.ts";
import { bubblewrapForTests, type ChildSandbox, type Launch } from "../../src/process/childsandbox.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { grants, NO_GRANTS, type Grants } from "../../src/process/policy.ts";
import type { Background } from "../../src/process/runner.ts";
import { bubblewrap, NEW } from "../support/bubblewraps.ts";
import { cleanUp, dir, file } from "../support/help.ts";
import { box, failure, LINUX, policyOf, runner, sandbox, script, type Box } from "../support/sandbox.ts";

afterEach(cleanUp);

setDefaultTimeout(60_000);

let b: Box;
beforeEach(() => {
  b = box();
  file(b.home + "/.ssh/id_ed25519", "SECRET-KEY\n");
});
afterEach(() => bubblewrapForTests());

const seeing = (...readable: string[]): Promise<ChildSandbox> => sandbox(policyOf(b, [], { readable }));
const reads = (home: string[], workspace: string[]): Grants => grants({ reads: { home, workspace, deniedFiles: false } });
/** Moves p aside and puts a link to `target` in its place. */
const swap = (p: string, target: string) => (): void => {
  renameSync(p, p + ".checked");
  symlinkSync(target, p);
};
async function run(s: ChildSandbox, g: Grants, body: string, beforeStart = (): void => {}): Promise<string> {
  const r = runner(s);
  r.beforeStart = beforeStart;
  return (await r.run(script(b.ws, body), [], b.ws, 20_000, { grants: g })).output;
}
/** On Linux the file that was checked is what the child reads: bubblewrap bound its descriptor. */
const linuxSees = (o: string, ...any: string[]): void => { if (LINUX) expect(any.some(x => o.includes(x)), o).toBeTrue(); };

// Spec 201 (threat model F-13): a path read back, swapped for a link to a hidden key after JHarness checked it and right before the
// child starts, shows the child nothing hidden. On macOS Seatbelt decides each access by the path it resolves to.
/** The descriptors of paths: where a container's /proc is shared, bubblewrap gets one more, for the receipt of the covers. */
const paths = (l: Launch): number[] => l.descriptors.filter(fd => fd !== l.receipt?.theirs);

describe("ReadsBindRaceTest", () => {
  // The link, relative so it resolves inside the child's root too, leads to another deny-listed workspace file, which the child sees as
  // an empty stand-in: bubblewrap followed the link on the host and bound the real file over that stand-in.
  test("aReadBackWorkspaceFileSwappedForALinkShowsNothingHidden", async () => {
    const env = file(b.ws + "/.env", "PUBLIC-ENV\n");
    file(b.ws + "/server.pem", "SECRET-PEM\n");
    const o = await run(await seeing(), reads([], [".env"]), "cat .env server.pem 2>&1", swap(env, "server.pem"));
    expect(o).not.toContain("SECRET-PEM");
    // The bind's place is the same path, which the swap made a link too: bubblewrap binds the checked file and, seeing it landed
    // elsewhere, stops before the program runs.
    linuxSees(o, "PUBLIC-ENV", "Race condition binding dirfd");
  });

  test("aReadsEntryInAHiddenFolderSwappedForALinkShowsNothingHidden", async () => {
    const hosts = file(b.home + "/.config/gh/hosts.yml", "SECRET-GH\n"), config = file(b.home + "/.config/gh/config.yml", "PUBLIC-GH\n");
    const o = await run(await seeing(), reads([config], []), "cat " + config, swap(config, hosts));
    expect(o).not.toContain("SECRET-GH");
    linuxSees(o, "PUBLIC-GH");
  });

  test("aReadsEntryInTheRootSwappedForALinkShowsNothingHidden", async () => {
    const notes = dir(b.home, "notes");
    file(notes + "/a.txt", "PUBLIC-NOTES\n");
    const o = await run(await seeing(), reads([notes], []), `cat ${notes}/id_ed25519 ${notes}/a.txt 2>&1`, swap(notes, b.home + "/.ssh"));
    expect(o).not.toContain("SECRET-KEY");
    linuxSees(o, "PUBLIC-NOTES");
  });

  test("aReadableFolderSwappedForALinkShowsNothingHidden", async () => {
    const data = dir(b.home, "data");
    file(data + "/a.txt", "PUBLIC-DATA\n");
    const o = await run(await seeing(data), NO_GRANTS, `cat ${data}/id_ed25519 ${data}/a.txt 2>&1`, swap(data, b.home + "/.ssh"));
    expect(o).not.toContain("SECRET-KEY");
    linuxSees(o, "PUBLIC-DATA");
  });

  test("readBacksBoundByDescriptorAreSeenAndReadOnly", async () => {
    const env = file(b.ws + "/.env", "PUBLIC-ENV\n"), notes = dir(b.home, "notes"), g = reads([notes], [".env"]), s = await seeing();
    file(notes + "/a.txt", "PUBLIC-NOTES\n");
    expect(await run(s, g, `cat .env ${notes}/a.txt\n(echo changed > .env) 2>/dev/null && echo WROTE-ENV\n(echo x > ${notes}/b.txt) 2>/dev/null && echo WROTE-NOTES\ntrue`))
      .toBe("PUBLIC-ENV\nPUBLIC-NOTES\n");
    expect(readFileSync(env, "utf8")).toBe("PUBLIC-ENV\n");
    if (!LINUX) return;
    using l = await s.prepare(["/usr/bin/true"], b.ws, g, {});
    expect(paths(l)).toHaveLength(2);
    for (const p of [env, notes]) expect(l.argv[l.argv.lastIndexOf(p) - 2]).toBe("--ro-bind-fd"); // not by path
  });

  test("aRunWithoutReadsHasNoDescriptors", async () => {
    const s = await seeing();
    using l = await s.prepare(["/usr/bin/true"], b.ws, NO_GRANTS, {});
    expect(paths(l)).toBeEmpty();
    expect(l.argv).not.toContain("--ro-bind-fd");
    expect(await run(s, NO_GRANTS, "echo plain-run")).toBe("plain-run\n");
  });

  // Swapped after the checks but before JHarness opens it. Seatbelt opens nothing.
  test.if(LINUX)("aPathSwappedBeforeItsOpenRefusesTheRun", async () => {
    const notes = dir(b.home, "notes"), events: Event[] = [], r = runner(await seeing(), events);
    let once = swap(notes, b.home + "/.ssh");
    r.beforeOpen = () => { once(); once = () => {}; };
    const e = await failure(() => r.run(script(b.ws, `cat ${notes}/id_ed25519`), [], b.ws, 20_000, { grants: reads([notes], []) }));
    expect(e).toBeInstanceOf(OperationException);
    expect(e.message).toMatch(/a link is on its way now|it is a link now/);
    expect(events.map(x => x.type)).toEqual(["process.refused"]);
  });

  test("serversAndBackgroundRunsWithReadsWork", async () => {
    file(b.ws + "/.env", "PUBLIC-ENV\n");
    const r = runner(await seeing()), g = reads([], [".env"]);
    const live = await r.start(script(b.ws, "read line; echo \"got $line\"; cat .env; echo to-stderr >&2"), [], b.ws, { grants: g });
    await live.stdin.write("hello\n");
    expect(await new Response(live.stdout).text()).toBe("got hello\nPUBLIC-ENV\n");
    expect(await live.awaitExit(20_000)).toBe(0);
    expect(live.stderr).toBe("to-stderr\n");
    await live.close();
    const ended = Promise.withResolvers<Background>();
    const bg = await r.startBackground("p1", script(b.ws, "cat .env; exit 3"), [], b.ws, { grants: g, keepChars: 10_000, onExit: ended.resolve });
    expect(await ended.promise).toBe(bg);
    expect([bg.exitCode, bg.tail(1000)]).toEqual([3, "PUBLIC-ENV\n"]);
  });

  // A processes.readable folder is bound by path (said in the start-up notice) so every run still works; a tool's reads and read-backs
  // are refused.
  test.if(LINUX)("aReadableFolderIsBoundByPathWhereDescriptorsArentSupported", async () => {
    const data = dir(b.home, "data"), s = await seeing(data), why = "bubblewrap 0.9 has no --ro-bind-fd; a run that reads back paths (reads, processes.readable) needs bubblewrap 0.10 or later";
    file(data + "/a.txt", "PUBLIC-DATA\n");
    file(b.ws + "/.env", "PUBLIC-ENV\n");
    // As upstream made it and Ubuntu 24.04 first had it.
    bubblewrapForTests(bubblewrap("0.9.0", ["--clearenv"]));
    expect(await run(s, NO_GRANTS, `cat ${data}/a.txt`)).toBe("PUBLIC-DATA\n");
    using l = await s.prepare(["/usr/bin/true"], b.ws, NO_GRANTS, {});
    expect(paths(l)).toBeEmpty();
    expect(await s.descriptorBindNotice()).toContain(why);
    expect(await s.descriptorBindNotice()).toContain("F-13");
    for (const g of [reads([], [".env"]), reads([data], [])]) expect((await failure(() => run(s, g, "cat .env"))).message).toContain(why);
    bubblewrapForTests();
    expect(await s.descriptorBindNotice()).toBeNull(); // this host binds by descriptor
  });
  // Ubuntu 22.04's 0.6.1 and Debian 12's 0.8.0 got the option with a security update, so the version doesn't tell.
  test.if(LINUX)("an old version that has the option binds by descriptor", async () => {
    const data = dir(b.home, "data"), s = await seeing(data);
    file(b.ws + "/.env", "PUBLIC-ENV\n");
    bubblewrapForTests(bubblewrap("0.6.1", NEW));
    expect(await s.descriptorBindNotice()).toBeNull();
    using l = await s.prepare(["/usr/bin/true"], b.ws, NO_GRANTS, {});
    expect(paths(l)).toHaveLength(1);
    expect(l.argv).toContain("--ro-bind-fd");
    expect(await run(s, reads([], [".env"]), "cat .env")).toBe("PUBLIC-ENV\n");
  });
  test.if(LINUX)("one that doesn't say what it offers binds by path, and that is said", async () => {
    const s = await seeing(dir(b.home, "data"));
    bubblewrapForTests("/usr/bin/false");
    expect(await s.descriptorBindNotice()).toContain("can't bind paths by descriptor here: bubblewrap --help failed");
    expect(await run(s, NO_GRANTS, "echo runs")).toBe("runs\n");
  });

  test("sixHundredReadBackFilesAreBound", async () => {
    for (let i = 0; i < 600; i++) file(`${b.ws}/m/p${i}/.env`, `E${i}\n`);
    expect(await run(await seeing(), reads([], ["**/.env"]), "cat m/p0/.env m/p599/.env")).toBe("E0\nE599\n");
  });
});
