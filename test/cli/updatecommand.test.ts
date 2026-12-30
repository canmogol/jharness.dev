// `jharness update` as from the command line, against releases of its own (spec 218).
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { help } from "../../src/cli/options.ts";
import type { Seams } from "../../src/cli/updatecommand.ts";
import { VERSION } from "../../src/events/version.ts";
import { isProxied } from "../../src/net/httpclient.ts";
import { KEYS } from "../../src/net/release.ts";
import { cleanUp, dir, file, MAC, temp } from "../support/help.ts";
import { installed, nobodyElses, ofAnother, others, program, versionOf } from "../support/installfolder.ts";
import { archive, NAME, Releases, sha256, signer, TARGET, type TarEntry } from "../support/signedrelease.ts";
import { until } from "../support/until.ts";
import { Cli } from "./help.ts";

afterEach(() => { nobodyElses(); cleanUp(); });
const NEXT = "7.0.1";
const packed = (version: string, more: readonly TarEntry[] = [], bill = version): Buffer =>
  archive(TARGET, bill, { jharness: program("jharness", version), "jharness-engine": program("jharness-engine", version) }, more);

class Update extends Cli {
  readonly releases = new Releases();
  readonly bin = installed(VERSION, "0.0.1");
  constructor() { super(); this.releases.publish(NEXT, packed(NEXT)); }
  async update(args: readonly string[] = [], seams: Partial<Seams> = {}, before: readonly string[] = [], ended = new AbortController().signal): Promise<number> {
    return this.bare([...before, "update", "--home", this.home, ...args], { subcommand: { ask: null, ended: () => ended,
      update: { source: this.releases.source, keys: [this.releases.by.key], program: join(this.bin, "jharness"), ...seams } } });
  }
  get versions(): (string | null)[] { return [versionOf(this.bin), versionOf(this.bin, "previous")]; }
  /** The types of the events so far, without the proxy's. */
  get types(): unknown[] { return this.logged().map(e => e["type"]).filter(t => !String(t).startsWith("network.")); }
  [Symbol.dispose](): void { this.releases[Symbol.dispose](); }
}
const UNTOUCHED = [VERSION, "0.0.1"];

describe("UpdateCommandTest", () => {
  test("installsTheNewestReleaseAndGoesBackAndForth", async () => {
    using c = new Update();
    expect(await c.update(), c.err).toBe(0);
    expect([...c.versions, ...others(c.bin)]).toEqual([NEXT, VERSION]);
    expect(c.out).toStartWith(`Downloading JHarness ${NEXT}; this is ${VERSION}.\nJHarness ${NEXT} is installed in ${c.bin}, in the place of ${VERSION}.\nSessions that are still open must be started again: jharness --resume goes on with one.\nTo go back: jharness update --rollback\n`);
    expect(c.releases.asked).toEqual(["latest/download/release.json", "latest/download/release.json.sig", `download/v${NEXT}/${NAME}`]);
    expect(isProxied(), "the proxy is gone").toBe(false);
    const a = packed(NEXT);
    expect(c.types).toEqual(["session.started", "update.checked", "update.downloaded", "update.installed"]);
    expect(c.logged("update.checked")).toMatchObject([{ current: VERSION, latest: NEXT, key: c.releases.by.key.id }]);
    expect(c.logged("update.downloaded")).toMatchObject([{ file: NAME, bytes: a.length, sha256: sha256(a) }]);
    expect(c.logged("update.installed")).toMatchObject([{ from: VERSION, to: NEXT, path: c.bin }]);
    expect(c.logged("network.allowed").length).toBe(3);
    expect(existsSync(join(c.home, ".jharness/network.rules")), "no rule is written").toBe(false);
    c.releases.asked.length = 0;
    expect(await c.update(["--rollback"], { version: NEXT }), c.err).toBe(0);
    expect(c.versions).toEqual([VERSION, NEXT]);
    expect(c.out).toContain(`JHarness ${VERSION} is back in ${c.bin}`);
    expect(c.logged("update.rolled_back")).toMatchObject([{ from: NEXT, to: VERSION, path: c.bin }]);
    expect(await c.update(["--rollback"], {}, ["--offline"]), c.err).toBe(0);
    expect(c.versions).toEqual([NEXT, VERSION]);
    expect(c.releases.asked).toEqual([]);
  });
  test("nothingNewerChangesNothing", async () => {
    using c = new Update();
    for (const [version, args, said] of [[VERSION, [], `There is no newer release: the newest is 0.0.8, and this is ${VERSION}.`], ["0.0.8", [], "JHarness 0.0.8 is the newest release."],
      ["0.0.8-SNAPSHOT", ["--check"], "JHarness 0.0.8 is out, and this is 0.0.8-SNAPSHOT. This installs it: jharness update"], ["0.0.8", ["--version", "0.0.8"], "This is JHarness 0.0.8 already."]] as const) {
      c.releases.publish("0.0.8", packed("0.0.8"));
      for (const more of args.length > 0 ? [args] : [[], ["--check"]]) { expect(await c.update(more, { version }), c.err).toBe(0); expect([c.out, c.err]).toEqual([said + "\n", ""]); }
    }
    expect(c.versions).toEqual(UNTOUCHED);
    expect(c.releases.asked.some(a => a.endsWith(".tar.gz"))).toBe(false);
  });
  test("checkOnlySays", async () => {
    using c = new Update();
    expect(await c.update(["--check"]), c.err).toBe(0);
    expect(c.out).toBe(`JHarness ${NEXT} is out, and this is ${VERSION}. This installs it: jharness update\n`);
    expect(c.releases.asked).toEqual(["latest/download/release.json", "latest/download/release.json.sig"]);
    expect([...c.versions, ...others(c.bin)]).toEqual(UNTOUCHED);
    expect(await c.update(["--check"], { program: null }), "also from source").toBe(0);
  });
  test("aNamedReleaseIsInstalledAlsoAnOlderOne", async () => {
    using c = new Update();
    for (const [args, version] of [[["--version", "0.0.8"], "0.0.8"], [["--version=v0.0.9"], "0.0.9"]] as const) {
      c.releases.publish(version, packed(version));
      expect(await c.update(args), c.err).toBe(0);
      expect(c.versions[0]).toBe(version);
    }
    expect(c.releases.asked.every(a => /^download\/v0\.0\.[89]\//.test(a))).toBe(true);
    expect(await c.update(["--version", "0.0.7"])).toBe(1);
    expect(c.err).toBe(`jharness update: JHarness ${VERSION} stays: there is no release 0.0.7, or it isn't signed: it has no release.json (0.0.7 and earlier have none)\n`);
  });
  test("whatIsRefusedChangesNothingAndSaysWhy", async () => {
    using c = new Update();
    const r = c.releases, good = packed(NEXT), at = "latest/download/", own = `download/v${NEXT}/`;
    const cases: readonly (readonly [why: string, make: () => void, args?: readonly string[]])[] = [
      ["it has no release.json.sig", () => r.files.delete(at + "release.json.sig")],
      ["isn't by a key that this jharness trusts", () => r.publish(NEXT, good, m => m, signer())],
      ["isn't by a key that this jharness trusts", () => r.files.set(at + "release.json", (r.files.get(at + "release.json") as string).replace(NEXT, "7.0.2"))],
      ['is of "other" and not of jharness', () => r.publish(NEXT, good, m => ({ ...m, name: "other" }))],
      ['is of the channel "trial" and not "stable"', () => r.publish(NEXT, good, m => ({ ...m, channel: "trial" }))],
      ["is of version 7.0.1 and not 7.0.9", () => { for (const f of ["release.json", "release.json.sig"]) r.files.set("download/v7.0.9/" + f, r.files.get(at + f)!); }, ["--version", "7.0.9"]],
      [`release 7.0.1 has no ${NAME}, so there is no build of it for this system`, () => r.publish(NEXT, good, m => ({ ...m, files: { "jharness-plan9-mips.tar.gz": { sha256: "ab".repeat(32), bytes: 5 } } }))],
      [`the checksum of ${NAME} is wrong`, () => { const b = Buffer.from(good); b[40]! ^= 1; r.files.set(own + NAME, b); }],
      [`the download is larger than ${good.length} bytes`, () => r.files.set(own + NAME, Buffer.concat([good, Buffer.from("x")]))],
      [`the download stopped at ${good.length - 1} of ${good.length} bytes`, () => r.files.set(own + NAME, good.subarray(0, -1))],
      ["HTTP 404 from 127.0.0.1", () => r.files.delete(own + NAME)],
      ["refused a redirect to http://evil.example", () => r.files.set(own + NAME, { to: "http://evil.example/x" })],
      ["refused a redirect to http://127.0.0.1:1:", () => r.files.set(at + "release.json", { to: "http://127.0.0.1:1/x" })],
      ["which is neither a plain file nor a folder", () => r.publish(NEXT, packed(NEXT, [{ name: `jharness-${TARGET}/x`, type: "2", link: "/etc/passwd" }]))],
      ["a name that isn't taken", () => r.publish(NEXT, packed(NEXT, [{ name: `jharness-${TARGET}/../x`, body: "x" }]))],
      ["twice", () => r.publish(NEXT, packed(NEXT, [{ name: `jharness-${TARGET}/jharness`, body: "another" }]))],
      ["the archive's bill of materials is of version 7.0.0 and not of 7.0.1", () => r.publish(NEXT, packed(NEXT, [], "7.0.0"))],
      ["the archive has no jharness-engine", () => r.publish(NEXT, archive(TARGET, NEXT, { jharness: "x" }))],
      ["the archive has no jharness\n", () => r.publish(NEXT, archive(TARGET, NEXT, { jharness: "", "jharness-engine": "x" }))],
      ["can't be unpacked", () => r.publish(NEXT, Buffer.from("no gzip at all"))],
    ];
    for (const [why, make, args = []] of cases) {
      r.files.clear();
      r.publish(NEXT, good);
      make();
      expect(await c.update(args), why).toBe(1);
      expect(c.err).toContain(`jharness update: JHarness ${VERSION} stays: `);
      expect(c.err).toContain(why);
      expect([...c.versions, ...others(c.bin)], why).toEqual(UNTOUCHED);
      expect(c.logged("update.refused").some(e => c.err.endsWith(` stays: ${e["reason"] as string}\n`)), "the event has the same reason: " + why).toBe(true);
    }
    expect(c.logged("update.refused")).toHaveLength(cases.length);
    expect(c.types).not.toContain("update.installed");
  });
  test("whatARefusalQuotesOfOthersIsSafeToPrint", async () => {
    using c = new Update();
    c.releases.publish(NEXT, packed(NEXT), m => ({ ...m, channel: "a\u202eb\x1b[2J" }));
    expect(await c.update()).toBe(1);
    expect(c.err).toContain("a\\u202eb\\u001b[2J");
    expect(c.err).not.toMatch(/[\x1b\u202e]/);
  });
  test("offlineAndADenyLineRefuse", async () => {
    using c = new Update();
    expect(await c.update([], {}, ["--offline"])).toBe(2);
    c.settings({ offline: true });
    for (const args of [[], ["--check"], ["--version", NEXT]]) {
      expect(await c.update(args)).toBe(2);
      expect(c.err).toBe("jharness update: offline mode asks for no releases; --rollback works without the network\n");
    }
    c.settings({});
    expect(c.releases.asked).toEqual([]);
    const rules = file(join(c.home, ".jharness/network.rules"), "allow evil.example\nallow 127.0.0.1\n");
    c.releases.files.set("latest/download/release.json", { to: "http://evil.example/x" });
    expect(await c.update()).toBe(1);
    expect(c.err, "an allow line widens nothing").toContain("refused a redirect to http://evil.example");
    c.releases.publish(NEXT, packed(NEXT));
    writeFileSync(rules, "default allow\ndeny 127.0.0.1\n");
    c.releases.asked.length = 0;
    expect(await c.update()).toBe(1);
    expect(c.err).toContain("HTTP 403 from 127.0.0.1; the proxy refused it: built-in deny of internal addresses");
    expect(c.releases.asked).toEqual([]);
    expect(c.versions).toEqual(UNTOUCHED);
    expect(readFileSync(rules, "utf8")).toBe("default allow\ndeny 127.0.0.1\n");
    writeFileSync(rules, "nonsense\n");
    expect(await c.update()).toBe(1);
    expect(c.err).toContain("network.rules:1: expected");
  });
  test("whereItCantReplaceItselfItSaysWhatToDo", async () => {
    using c = new Update();
    const cellar = join(c.tmp, "homebrew/Cellar/jharness/0.0.8/bin/jharness");
    for (const args of [[], ["--check"], ["--rollback"], ["--version", NEXT]]) {
      expect(await c.update(args, { program: cellar })).toBe(0);
      expect(c.out).toBe("Homebrew installed this jharness and updates it: brew upgrade jharness\n");
    }
    for (const program of [null, join(c.bin, "bun")]) {
      expect(await c.update([], { program })).toBe(1);
      expect(c.err).toContain("isn't an installed release (it runs from source or under another name)");
      expect(c.err).toContain("releases/latest/download/install.sh | sh");
    }
    if (process.getuid?.() !== 0) {
      chmodSync(c.bin, 0o555);
      for (const args of [[], ["--rollback"]]) {
        expect(await c.update(args)).toBe(1);
        expect(c.err).toStartWith(`jharness update: you can't write in ${c.bin}, so nothing was changed.`);
      }
      chmodSync(c.bin, 0o755);
    }
    expect(c.versions).toEqual(UNTOUCHED);
    expect(c.releases.asked).toEqual([]);
    expect(existsSync(join(c.home, ".jharness"))).toBe(false);
  });
  test("theKeysAreThoseOfTheProgram", async () => {
    using c = new Update();
    expect(await c.bare(["update", "--keys", "--home", c.home])).toBe(0);
    expect(c.out).toBe(KEYS.map(k => `${k.id}  ${k.name}\n`).join(""));
  });
  test("aWrongCommandLineIsRefused", async () => {
    using c = new Update();
    for (const args of [["--check", "--rollback"], ["--version", "1.2.3", "--check"], ["--keys", "--rollback"], ["--version", "latest"], ["--version", "1.2.3-SNAPSHOT"], ["--version", "../1.2.3"], ["--version", ""], ["--version"], ["0.0.8"], ["--url", "x"], ["--key", "x"]]) expect(await c.update(args), args.join(" ")).toBe(2);
    expect(c.releases.asked).toEqual([]);
    expect(help(false, "update")).toStartWith("Usage: jharness update [-h] [--check]");
    expect(await c.bare(["update", "--help"])).toBe(0);
    expect(c.out).toBe(help(false, "update"));
  });
  test("aRollbackWithoutAnEarlierVersionSaysSo", async () => {
    using c = new Update();
    for (const p of ["jharness", "jharness-engine"]) rmSync(join(c.bin, `.${p}.previous`));
    expect(await c.update(["--rollback"])).toBe(1);
    expect(c.err).toBe(`jharness update: nothing was put back: there is no earlier version in ${c.bin} to go back to\n`);
    expect(c.logged("update.refused")).toHaveLength(1);
  });
  test("aRollbackWithoutALogDoesNotGuessTheVersion", async () => {
    using c = new Update();
    expect(await c.update(["--rollback"])).toBe(0);
    expect(c.out).toStartWith("The JHarness from before the last change is back in ");
    expect(c.logged("update.rolled_back")).toMatchObject([{ from: VERSION, to: "unknown" }]);
    expect(c.versions).toEqual(["0.0.1", VERSION]);
  });
  test("aLogThatIsOfAnotherChangeNamesNoVersion", async () => {
    using c = new Update();
    expect(await c.update(), c.err).toBe(0);
    // The last change ran with another home, so this one's log ends with the one before.
    expect(await c.update(["--rollback"], { version: "7.0.2" }), c.err).toBe(0);
    expect(c.out).toStartWith("The JHarness from before the last change is back in ");
    expect(c.logged("update.rolled_back")).toMatchObject([{ from: "7.0.2", to: "unknown" }]);
  });
  test("whoeverOwnsTheProgramsTheUpdateGoesBack", async () => {
    using c = new Update();
    ofAnother(c.bin);
    expect(await c.update(), c.err).toBe(0);
    expect(await c.update(["--rollback"], { version: NEXT }), c.err).toBe(0);
    expect(c.versions).toEqual([VERSION, NEXT]);
    ofAnother(c.bin);
    expect(await c.update([], { step: what => { if (what === "rename .jharness.new") throw new Error("no"); } })).toBe(1);
    expect(c.err).toContain(`JHarness ${VERSION} stays: cannot rename`);
    expect(c.versions[0]).toBe(VERSION);
  });
  test("whereTwoVersionsAreLeftItDoesNotSayThatThisOneStays", async () => {
    using c = new Update();
    let broken = false;
    const gone = (what: string): void => { broken ||= what === "rename .jharness.new"; if (broken) throw new Error("the disk says no"); };
    expect(await c.update([], { step: gone })).toBe(1);
    expect(versionOf(c.bin)).toBe(`${NEXT} and ${VERSION}`);
    expect(c.err).not.toContain("stays");
    expect(c.err).toContain(`the two programs in ${c.bin} are of different versions, so this jharness can't run the agent's code until an update works`);
    expect(await c.update(["--rollback"]), c.err).toBe(0);
    expect(c.versions).toEqual([VERSION, null]);
    // Without an engine nothing is kept to undo it by, and the release of the same version may be put in place once more.
    rmSync(join(c.bin, "jharness-engine"));
    broken = false;
    expect(await c.update([], { step: gone })).toBe(1);
    expect(versionOf(c.bin)).toBe(`${NEXT} and ${VERSION}`);
    expect(await c.update(["--rollback"])).toBe(1);
    expect(c.err).toContain("are of different versions");
    c.releases.publish("0.0.8", packed("0.0.8"));
    expect(await c.update(), c.err).toBe(0);
    expect(c.out).toEndWith(`The two programs in ${c.bin} are of different versions. This puts 0.0.8 in place: jharness update --version 0.0.8\n`);
    expect(await c.update([], { version: "0.0.8" }), c.err).toBe(0);
    expect(c.out).not.toContain("To go back");
    expect([...c.versions, ...others(c.bin)]).toEqual(["0.0.8", null]);
  });
  test("aChangeThatWasCutOffIsUndoneFirst", async () => {
    using c = new Update();
    const cut = (): void => { for (const p of ["jharness", "jharness-engine"]) writeFileSync(join(c.bin, `.${p}.previous`), program(p, VERSION)); writeFileSync(join(c.bin, "jharness-engine"), program("jharness-engine", "6.0.0")); };
    cut();
    expect(await c.update(["--rollback"]), c.err).toBe(0);
    expect(c.out).toBe(`A change that was cut off is undone: both programs in ${c.bin} are of JHarness ${VERSION}.\n`);
    expect(c.versions).toEqual([VERSION, null]);
    cut();
    expect(await c.update(), c.err).toBe(0);
    expect(c.logged("update.rolled_back"), "each time").toMatchObject([1, 2].map(() => ({ from: VERSION, to: VERSION, path: c.bin })));
    expect(c.out).toStartWith(`A change that was cut off is undone: both programs in ${c.bin} are of JHarness ${VERSION}.\n`);
    expect(c.versions).toEqual([NEXT, VERSION]);
  });
  test("aStepThatFailsLeavesThisVersion", async () => {
    using c = new Update();
    expect(await c.update([], { step: what => { if (what === "rename .jharness.new") throw Object.assign(new Error("x"), { code: "ENOSPC" }); } })).toBe(1);
    expect(c.err).toEndWith(`jharness update: JHarness ${VERSION} stays: cannot rename ${join(c.bin, ".jharness.new")}: No space left on device\n`);
    expect(c.versions[0]).toBe(VERSION);
    expect(others(c.bin)).toEqual([]);
  });
  test("aSecondUpdateAtTheSameTimeIsRefused", async () => {
    using c = new Update();
    const go = Promise.withResolvers<void>(), first = new Cli();
    c.releases.before = path => path.endsWith(".tar.gz") ? go.promise : undefined;
    const running = first.bare(["update", "--home", first.home], { subcommand: { ask: null, update: { source: c.releases.source, keys: [c.releases.by.key], program: join(c.bin, "jharness") } } });
    await until("the first download", () => c.releases.asked.length === 3);
    for (const args of [[], ["--rollback"]]) {
      expect(await c.update(args)).toBe(1);
      expect(c.err).toContain(`another jharness is changing the programs in ${c.bin}`);
    }
    go.resolve();
    expect(await running).toBe(0);
    expect(c.versions).toEqual([NEXT, VERSION]);
  });
  test("anUpdateThatTheUserEndsChangesNothing", async () => {
    using c = new Update();
    const end = new AbortController();
    c.releases.before = path => { if (path.endsWith(".tar.gz")) end.abort(); };
    expect(await c.update([], {}, [], end.signal)).toBe(1);
    expect(c.err).toBe(`jharness update: JHarness ${VERSION} stays: interrupted\n`);
    expect([...c.versions, ...others(c.bin)]).toEqual(UNTOUCHED);
  });
  test("anUpdateThatTheUserEndsWhileItUnpacksChangesNothing", async () => {
    using c = new Update();
    const end = new AbortController();
    expect(await c.update([], { step: what => { if (what === "create .jharness.new") end.abort(); } }, [], end.signal)).toBe(1);
    expect(c.err).toContain(`JHarness ${VERSION} stays: interrupted`);
    expect([...c.versions, ...others(c.bin)]).toEqual(UNTOUCHED);
  });
  /** Another process of the user's reaches the file, though it has no name. */
  test.skipIf(MAC)("aDownloadThatChangesAfterItsChecksumIsRefused", async () => {
    using c = new Update();
    // Not compressed, so that both have the same length; and what is read ahead is the same in both.
    const [good, bad] = ["a", "b"].map(x => gzipSync(gunzipSync(archive(TARGET, NEXT, { "jharness-engine": "e".repeat(5_000_000), jharness: x.repeat(600_000) })), { level: 0 })) as [Buffer, Buffer];
    expect([bad.length, bad.equals(good)]).toEqual([good.length, false]);
    c.releases.publish(NEXT, good);
    const swap = (what: string): void => {
      if (what !== "create .jharness-engine.new") return;
      const fd = readdirSync("/proc/self/fd").find(f => { try { return readlinkSync("/proc/self/fd/" + f).includes(join(c.bin, ".jharness.download")); } catch { return false; } });
      writeFileSync(`/proc/self/fd/${fd!}`, bad);
    };
    expect(await c.update([], { step: swap })).toBe(1);
    expect(c.err).toContain("the download changed while it was unpacked");
    expect([...c.versions, ...others(c.bin)]).toEqual(UNTOUCHED);
  });
  test("theLicensesGoWhereTheInstallerPutThem", async () => {
    using c = new Update();
    const doc = join(c.bin, "../share/doc/jharness"), theirs = temp();
    expect(await c.update()).toBe(0);
    expect(existsSync(doc), "only where there is one").toBe(false);
    dir(doc);
    file(join(doc, "LICENSE"), "old");
    file(join(doc, "third-party-licenses/mine.txt"), "stays");
    expect(await c.update(), c.err).toBe(0);
    expect(["LICENSE", "THIRD-PARTY-NOTICES.md", "third-party-licenses/bun/LICENSE.md", "third-party-licenses/mine.txt"].map(f => readFileSync(join(doc, f), "utf8"))).toEqual([`the license of ${NEXT}`, `notices of ${NEXT}`, "bun's", "stays"]);
    expect([existsSync(join(doc, "README.md")), existsSync(join(doc, "sbom.cdx.json"))]).toEqual([false, false]);
    rmSync(join(doc, "third-party-licenses"), { recursive: true });
    symlinkSync(theirs, join(doc, "third-party-licenses"));
    expect(await c.update(), "a warning only").toBe(0);
    expect(c.err).toContain("warning: the license files of 7.0.1 couldn't be written");
    expect(existsSync(join(theirs, "bun"))).toBe(false);
    expect(c.versions[0]).toBe(NEXT);
  });
  test("namesAnotherJharnessThatComesFirst", async () => {
    using c = new Update();
    const other = file(join(c.tmp, "other/jharness"), "#!/bin/true\n"), p = process.env["PATH"];
    chmodSync(other, 0o755);
    try {
      process.env["PATH"] = join(c.tmp, "other") + ":" + c.bin;
      expect(await c.update()).toBe(0);
      expect(c.out).toEndWith(`Note: ${other} comes first on your PATH, so jharness starts that one.\n`);
      process.env["PATH"] = realpathSync(c.bin) + ":" + join(c.tmp, "other");
      expect(await c.update(["--rollback"])).toBe(0);
      expect(c.out).not.toContain("Note:");
    } finally { process.env["PATH"] = p; }
  });
});
