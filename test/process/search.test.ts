import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, readdirSync, renameSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { watchOpens } from "../../src/events/safefs.ts";
import { DenyList } from "../../src/security/denylist.ts";
import { FilePolicy } from "../../src/security/filepolicy.ts";
import { Workspace } from "../../src/security/workspace.ts";
import { Cancel, Interrupted } from "../../src/process/cancel.ts";
import { Executable, resolve } from "../../src/process/executables.ts";
import { hidden } from "../../src/process/hiding.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { NO_GRANTS } from "../../src/process/policy.ts";
import { BLOCKED, clip, GRANTS, grantsFor, inBuildFolder, RipgrepSearch, search, type Search } from "../../src/process/search.ts";
import { MAX_FILE_BYTES, WalkSearch } from "../../src/process/walksearch.ts";
import { FILES, RG_ALSO_FINDS, TABLE } from "../support/denytable.ts";
import { gitIn, repository, sh } from "../support/git.ts";
import { cleanUp, dir, file, link } from "../support/help.ts";
import { mkfifo } from "../support/files.ts";
import { fair, longestWait } from "../support/holds.ts";
import { box, failure, LINUX, policyOf, runner, sandbox, type Box } from "../support/sandbox.ts";

afterEach(cleanUp);
setDefaultTimeout(120_000);

const RG = resolve("rg", null), NONE = new DenyList([]);
let b: Box, ws: Workspace;
const rg = async (deny = NONE, exe = RG!): Promise<RipgrepSearch> => new RipgrepSearch(runner(await sandbox(policyOf(b))), exe, ws, 60_000, deny);
/** Both engines, or the one that is here. */
const engines = async (deny = NONE): Promise<Search[]> => [new WalkSearch(ws, 60_000, deny), ...RG ? [await rg(deny)] : []];
beforeEach(() => { b = box(); ws = new Workspace(b.ws); });
const refused = async (call: () => unknown): Promise<string> => { const e = await failure(call); expect(e).toBeInstanceOf(OperationException); return e.message;
  };
/** Runs it while nobody may read the folders. */
async function locked(folders: string[], call: () => Promise<void>): Promise<void> {
  for (const d of folders) chmodSync(d, 0);
  try { await call(); }
  finally { for (const d of folders) chmodSync(d, 0o700); }
}

describe("SearchTest", () => {
  beforeEach(() => {
    const files = { "src/main/App.java": "class App {\n  // TODO fix\n  void run() {}\n}\n", "src/main/Util.java": "class Util { /* todo later */ }\n",
      "README.md": "# Readme\nTODO: docs\n", ".hidden/secret.txt": "TODO hidden\n",
      "bin.dat": "TODO\0\x01\x02", "keys/server.pem": "TODO secret key\n" };
    for (const [f, text] of Object.entries(files)) file(`${ws.root}/${f}`, text);
  });
  const APP = "src/main/App.java", UTIL = "src/main/Util.java";
  async function sameShape(s: Search): Promise<void> {
    const all = await s.grep("TODO", ws.root, { max: 100 });
    expect(all).toEqual({ matches: [{ path: "README.md", line: 2, text: "TODO: docs" }, { path: APP, line: 2, text: "  // TODO fix" }], truncated: false });
    expect((await s.grep("todo", ws.root + "/src", { glob: "*.java", ignoreCase: true })).matches.map(m => m.path)).toEqual([APP, UTIL]);
    expect(await s.grep("TODO", ws.root, { max: 1 })).toMatchObject({ matches: [{ path: "README.md" }], truncated: true });
    expect((await s.grep("TODO", ws.root + "/README.md")).matches.length).toBe(1);
    expect((await s.grepOutside("TODO", ["src", "none"], 100)).matches.map(m => m.path)).toEqual(["README.md"]);
    expect((await s.grepOutside("class", ["App.java", "none"], 1)).matches.length).toBe(1); // folders, not files, of that name
    expect(await s.listFiles(ws.root)).toEqual({ files: ["README.md", "bin.dat", APP, UTIL], truncated: false });
    expect((await s.listFiles(ws.root + "/src", { glob: "*.java" })).files).toEqual([APP, UTIL]);
    expect((await s.listFiles(ws.root, { glob: "!*.java" })).files).toEqual(["README.md", "bin.dat"]);
    expect(await s.listFiles(ws.root, { max: 2 })).toEqual({ files: ["README.md", "bin.dat"], truncated: true });
  }
  test("javaFallback", async () => {
    const s = new WalkSearch(ws, 60_000, NONE);
    await sameShape(s);
    expect(await refused(() => s.grep("(", ws.root))).toBe("bad pattern: Unclosed group");
    expect(await refused(() => s.grep("(a)\\1",
      ws.root))).toBe("bad pattern: it uses \\1, which the search doesn't take where rg isn't installed; write it another way");
  });
  test.if(RG !== null)("ripgrepSameResults", async () => { await sameShape(await rg()); });
  test("the engine is rg where it can run", async () => {
    const r = runner(await sandbox(policyOf(b)));
    expect(search(ws, r, { rg: 1000 }, NONE).engine).toBe(RG ? "rg" : "java");
    expect(["a\r\n", "a\n\r", "a\r\r\n", "a\n\n", "x".repeat(501)].map(clip)).toEqual(["a", "a\n", "a\r", "a\n", "x".repeat(500) + "…"]);
  });

  // Spec 225: a file that isn't UTF-8 is searched as rg does, and one that can't be looked into is named, so a caller knows the matches may not be all.
  test("javaFallbackSaysWhatItDidntSearch", async () => {
    writeFileSync(ws.root + "/latin.txt", Buffer.from("caf\u00e9\nTODO \u00e9\n", "latin1"));
    const s = new WalkSearch(ws, 60_000, NONE);
    expect(await s.grep("TODO", ws.root, { glob: "*.txt" })).toEqual({ matches: [{ path: "latin.txt", line: 2, text: "TODO \u00e9" }], truncated: false });
    truncateSync(file(ws.root + "/big.txt", "TODO\n".repeat(2000)), MAX_FILE_BYTES + 1); // text at its start, so not binary
    for (const max of [1, 100]) expect((await s.grep("TODO", ws.root, { max })).unsearched).toEqual(["big.txt"]);
  });
  test("javaFallbackReadsUtf16AndNamesFoldersItCantList", async () => {
    const wide = Buffer.from("\ufeffone\nTODO \u00e9\n", "utf16le");
    writeFileSync(ws.root + "/le.txt", wide);
    writeFileSync(ws.root + "/be.txt", Buffer.from(wide).swap16());
    const s = new WalkSearch(ws, 60_000, NONE), m = await s.grep("TODO", ws.root, { glob: "*.txt" });
    expect(m.matches).toEqual(["be.txt", "le.txt"].map(path => ({ path, line: 2, text: "TODO \u00e9" })));
    if (RG) expect((await (await rg()).grep("TODO", ws.root, { glob: "*.txt" })).matches).toEqual(m.matches);
    file(ws.root + "/.git/closed/x", "TODO");
    await locked([dir(ws.root, "closed"), ws.root + "/.git"], async () => { expect((await s.grep("TODO", ws.root)).unsearched).toEqual(["closed"]); });
    // not the hidden one
  });
  test("the walk takes no link, pipe or other odd file, and orders names by their bytes", async () => {
    const s = new WalkSearch(ws, 60_000, NONE), at = dir(ws.root, "odd");
    link(at + "/link", b.outside);
    link(at + "/file", file(b.outside + "/x", "TODO"));
    Bun.spawnSync(["/usr/bin/mkfifo", at + "/pipe"]);
    for (const n of ["\u{1f600}", "\uff5e", "a b", "a", "a/b", "é"].filter(n => n !== "a")) file(`${at}/${n}`, "TODO\r\nTODO\rx");
    expect((await s.listFiles(at)).files).toEqual(["a b", "a/b", "é", "\uff5e", "\u{1f600}"].map(n => "odd/" + n));
    expect((await s.grep("^TODO$", at, { glob: "é" })).matches.map(m => m.line)).toEqual([1, 2]);
    expect((await s.listFiles(ws.root + "/none")).files).toEqual([]);
  });
  /** The search's end, how long it held everything else up at most, and by how much the program grew. */
  async function held(call: (s: WalkSearch) => Promise<unknown>, ms = 3000): Promise<{ said: string; longest: number; took: number; grew: number }> {
    const s = new WalkSearch(ws, ms, NONE);
    Bun.gc(true);
    let said = "", most = process.memoryUsage.rss();
    const before = most, look = setInterval(() => { most = Math.max(most, process.memoryUsage.rss()); }, 5);
    const wait = await longestWait(async () => { said = await call(s).then(r => JSON.stringify(r).slice(0, 200), (e: Error) => e.message); });
    clearInterval(look);
    return { said, ...wait, grew: (Math.max(most, process.memoryUsage.rss()) - before) / 2 ** 20 };
  }
  const HOSTILE: [string, string, string][] = [
    ["a+ in a+", "(a+)+b", "a".repeat(3 << 20)], ["ways in ways", "(a|aa)+$b", "a".repeat(1 << 20)],
      ["looking ahead for that", "(?=(a+)+b)a+", "a".repeat(1 << 20)], ["words", "\\bxx\\b", "aaaa aaaa\n".repeat(200_000)],
    ["plain text", "zz", "aaaa aaaa\n".repeat(200_000)], ["many parts in many short lines", "a?".repeat(900) + "b$", ("a".repeat(100) + "\n").repeat(5000)],
      ["looking ahead often in short lines", "(?=.*x)".repeat(1400) + "b", ("a".repeat(100) + "\n").repeat(500)],
    ["a class of twenty thousand characters", `[${Array.from({ length: 9000 }, (_, i) => String.fromCodePoint(0x4e00 + 2 * i)).join("")}]zz`,
      ("\u00e9".repeat(99) + "\n").repeat(5000)],
      ["many classes", "[\\p{L}\\p{N}\\p{P}\\p{S}\\p{Z}]?".repeat(330) + "\u4e00\u4e00", ("\u00e9".repeat(99) + "\n").repeat(5000)],
    ["counted repeats", "(?:" + Array(400).fill("a{1,9999999}").join("c|") + "c)", "a".repeat(1 << 20)],
      ["counted repeats that begin everywhere", "(?:" + Array(400).fill("a[ab]{1,99999}").join("c|") + "c)", "ab".repeat(1 << 19)],
    ["looking ahead often in a long line", "(?=b)".repeat(1900) + "b", "a".repeat(1 << 20)],
      ["a class where case is ignored", `(?iu)[${"b".repeat(9900)}]x`, "\u00e9".repeat(1 << 20)],
  ];
  for (const [what, pattern, text] of HOSTILE) test("a hostile pattern can't freeze or fill the host: " + what, async () => {
    file(ws.root + "/x.txt", text);
    const { said, longest, grew, took } = await held(s => s.grep(pattern, ws.root, { glob: "x.txt" }));
    expect(said).toMatch(/^\{"matches":\[\],"truncated":false\}$|^the search timed out after 3 s$|which the search doesn't take where rg isn't installed; write it another way$/);
    expect(longest, said).toBeLessThan(fair(took));
    expect(grew, said).toBeLessThan(400);
  });
  test("a pattern or glob that is too long is refused, and a hostile glob holds nothing up", async () => {
    const s = new WalkSearch(ws, 3000, NONE);
    expect(await refused(() => s.grep("ab".repeat(5001),
      ws.root))).toBe("bad pattern: it is longer than 10000 characters, the most the search takes where rg isn't installed");
    for (const call of [() => s.listFiles(ws.root, { glob: "a".repeat(501) }),
      () => s.grep("a", ws.root, { glob: "a".repeat(501) })]) expect(await refused(call)).toContain("the glob is longer than 500 characters");
    for (let i = 0; i < 1500; i++) file(`${ws.root}/${"a".repeat(200)}${i}`);
    const { said, longest, took } = await held(x => x.listFiles(ws.root, { glob: `{${"*a?".repeat(160)}q,z}` }), 30_000);
    expect(said).toBe("{\"files\":[],\"truncated\":false}");
    expect(longest).toBeLessThan(fair(took));
  });
  test("a search ends with its time and when the call is cancelled", async () => {
    file(ws.root + "/x.txt", ("a".repeat(100) + "\n").repeat(50_000));
    const slow = "a?".repeat(900) + "b$";
    expect(await refused(() => new WalkSearch(ws, 1000, NONE).grep(slow, ws.root))).toBe("the search timed out after 1 s");
    const stop = new AbortController(), t0 = performance.now();
    setTimeout(() => { stop.abort(); }, 200);
    expect(await failure(() => Cancel.by(stop.signal, () => new WalkSearch(ws, 60_000, NONE).grep(slow, ws.root)))).toBeInstanceOf(Interrupted);
    expect(performance.now() - t0).toBeLessThan(1000);
  });

  /** How many turns a search gives to others: at each it asks whether it was cancelled. `each` is called then. */
  async function turns(call: (s: WalkSearch) => Promise<unknown>, each = (_: number): void => {}): Promise<number> {
    let n = 0;
    const signal = Object.defineProperty(new AbortController().signal, "aborted", { get: () => { each(++n); return false; } });
    await Cancel.by(signal, () => call(new WalkSearch(ws, 60_000, NONE)));
    return n;
  }
  // Too seldom holds the prompt up, and too often costs more than the work. The bounds are a tenth around what the parts are said to cost: 2,000 for a folder or
  // file that is opened, 200 for a name, 100 for a path that is put in order and 10 each time it is merged, with a turn for each 50,000.
  test("a search gives others a turn after about as much work, whatever the work is", async () => {
    const at = dir(ws.root, "many");
    for (let i = 0; i < 10_000; i++) writeFileSync(`${at}/f${i}`, "");
    // One is asked for, so nearly all of it is names (40), their order (20) and merging (12).
    expect(await turns(s => s.listFiles(at, { max: 1 }))).toBeWithin(66, 80);
    // 400 more for looking at each of them, and as many for opening.
    expect(await turns(s => s.listFiles(at, { max: 10_000 }))).toBeWithin(430, 520);
    expect(await turns(s => s.grep("x", at))).toBeWithin(430, 520);
    const folders = dir(ws.root, "folders"), large = dir(ws.root, "large");
    for (let i = 0; i < 1000; i++) dir(folders, "d" + i);
    expect(await turns(s => s.listFiles(folders))).toBeWithin(40, 50);
    // A text without the word is only looked through once, at an eighth for each character.
    for (let i = 0; i < 20; i++) writeFileSync(`${large}/f${i}`, "some words\n".repeat(40_000));
    expect(await turns(s => s.grep("other", large))).toBeWithin(20, 24);
  });
  test("a long listing is in order, whatever its length", async () => {
    const at = dir(ws.root, "many"), names: string[] = [], s = new WalkSearch(ws, 60_000, NONE);
    for (const n of [256, 300, 512, 700, 1100]) {
      for (let i = names.length; i < n; i++) { names.push(`many/${(i * 7919 % 10_007).toString(36)}`); writeFileSync(`${ws.root}/${names[i]!}`, ""); }
      expect((await s.listFiles(at, { max: 5000 })).files, String(n)).toEqual(names.toSorted());
    }
  });
  test("files that go while they are listed are left out", async () => {
    const at = dir(ws.root, "many");
    for (let i = 0; i < 2000; i++) writeFileSync(`${at}/f${i}`, "");
    let found = -1;
    const gone = (n: number): void => { if (n === 3) rmSync(at, { recursive: true }); };
    await turns(async s => { found = (await s.listFiles(at, { max: 5000 })).files.length; }, gone);
    expect(found).toBeWithin(200, 1000);
  });
  test("a file is listed and searched by its own path, and a folder that isn't there has nothing", async () => {
    const s = new WalkSearch(ws, 60_000, NONE), outside = file(b.outside + "/x.txt", "TODO\n"), list = async (p: string): Promise<string[]> => (await s.listFiles(p)).files;
    expect(await list(ws.root + "/README.md")).toEqual(["README.md"]);
    expect(await list(file(ws.root + "/.dot"))).toEqual([]);
    link(ws.root + "/file", ws.root + "/README.md");
    expect(await list(ws.root + "/file")).toEqual([]);
    expect((await s.grep("TODO", outside)).matches).toEqual([{ path: outside, line: 1, text: "TODO" }]);
    for (const none of [ws.root + "/none", b.outside + "/none"]) expect(await s.grep("TODO", none)).toEqual({ matches: [], truncated: false });
  });
  test("a wrong glob is told before a wrong pattern, and one for a file isn't looked at; the longest are taken", async () => {
    const s = new WalkSearch(ws, 60_000, NONE), glob = "a".repeat(500);
    expect(await refused(() => s.grep("(", ws.root, { glob: glob + "a" }))).toContain("the glob is longer than 500 characters");
    expect((await s.grep("TODO", ws.root + "/README.md", { glob: glob + "a" })).matches).toHaveLength(1);
    expect((await s.listFiles(ws.root, { glob })).files).toEqual([]);
    expect((await s.grep("ab".repeat(5000), ws.root)).matches).toEqual([]);
  });
  test("a search outside some folders keeps case", async () => {
    expect((await new WalkSearch(ws, 60_000, NONE).grepOutside("todo", [])).matches.map(m => m.path)).toEqual([UTIL]);
  });
  test("lines end at each kind of break, and an empty one after the last isn't there", async () => {
    const s = new WalkSearch(ws, 60_000, NONE), at = ws.root + "/x.txt", lines = async (text: string | Buffer, pattern: string): Promise<number[]> => {
      writeFileSync(at, text);
      return (await s.grep(pattern, at)).matches.map(m => m.line);
    };
    expect(await lines("a\rTODO\nTODO\r\nTODO\n\rTODO", "^TODO$")).toEqual([2, 3, 4, 6]);
    expect(await lines("\nTODO\n", "^TODO$")).toEqual([2]);
    expect(await lines("\rTODO\r", "^TODO$")).toEqual([2]);
    expect(await lines("a\n\nb\n", "^$")).toEqual([2]);
    expect(await lines("", "^$")).toEqual([]);
  });
  // Looked for anew in each line, the other kind would take half a minute here.
  test("a long text with one kind of break takes no longer for the other", async () => {
    for (const end of ["\n", "\r"]) {
      file(ws.root + "/x.txt", ("a" + end).repeat(150_000) + "TODO" + end + "x".repeat(6 << 20));
      expect(await new WalkSearch(ws, 10_000, NONE).grep("^TODO|b$", ws.root + "/x.txt", { max: 0 })).toEqual({ matches: [], truncated: true });
    }
  });
  test("only a whole mark at its start makes a text UTF-16, and a file of the largest size is searched", async () => {
    const s = new WalkSearch(ws, 60_000, NONE), at = ws.root + "/x.txt";
    for (const start of ["\xff", "\xfe", "\xff\xff", "\xfe\xfe", "a\xfe", "a\xff"]) {
      writeFileSync(at, Buffer.from(start + " TODO\n", "latin1"));
      expect((await s.grep("TODO", at)).matches, start).toEqual([{ path: "x.txt", line: 1, text: start + " TODO" }]);
    }
    truncateSync(file(at, "TODO\n".repeat(2000)), MAX_FILE_BYTES);
    expect(await s.grep("TODO", at, { max: 5000 })).toMatchObject({ matches: { length: 2000 }, truncated: false });
  });
  test.if(LINUX)("a file whose name isn't valid text is listed, and named among those that weren't searched", async () => {
    const at = dir(ws.root, "odd"), s = new WalkSearch(ws, 60_000, NONE);
    file(at + "/a.txt", "TODO\n");
    writeFileSync(Buffer.concat([Buffer.from(at + "/b"), Buffer.from([0xff])]), "TODO\n");
    expect((await s.listFiles(at)).files).toEqual(["odd/a.txt", "odd/b\ufffd"]);
    expect(await s.grep("TODO", at)).toEqual({ matches: [{ path: "odd/a.txt", line: 1, text: "TODO" }], truncated: false, unsearched: ["odd/b\ufffd"] });
  });
  test("a folder that goes while the search runs takes no other with it, and none stays open", async () => {
    const FOUND = ["a/a.txt", "a/b/c/f.txt", "a/b/g.txt", "a/z.txt", "d/e/f.txt", "h/f.txt"].map(f => "go/" + f), at = dir(ws.root, "go"), s = new WalkSearch(ws, 60_000, NONE);
    const open = (): number => readdirSync(LINUX ? "/proc/self/fd" : "/dev/fd").length;
    let opens = 0;
    const plant = (): void => { rmSync(at, { recursive: true }); for (const f of FOUND) file(`${ws.root}/${f}`, "TODO\n"); };
    const counted = <T>(call: Promise<T>): Promise<T> => call.finally(() => { watchOpens(null); });
    plant();
    watchOpens(() => { opens++; });
    await counted(s.listFiles(at));
    const listed = opens;
    // Each is gone when the files are listed and the first folder is opened to read one.
    for (const gone of ["go/a", "go/a/b", "go/a/b/c", "go/d/e", "go/h"]) {
      plant();
      opens = 0;
      const before = open(), lost = FOUND.filter(f => f.startsWith(gone + "/"));
      watchOpens(() => { if (++opens === listed + 1) rmSync(`${ws.root}/${gone}`, { recursive: true }); });
      const { matches, unsearched } = await counted(s.grep("TODO", at));
      expect([matches.map(m => m.path), unsearched], gone).toEqual([FOUND.filter(f => !lost.includes(f)), lost]);
      expect(open(), gone).toBe(before);
    }
  });

  // Who waits to write into a pipe goes on once anybody opens it.
  test("a pipe that took a file's place isn't opened", async () => {
    const at = dir(ws.root, "swap"), f = at + "/f.txt", s = new WalkSearch(ws, 5000, NONE);
    let opens = 0;
    const search = async (each: () => void): Promise<{ found: number; unsearched: string[] | undefined; opened: number }> => {
      opens = 0;
      watchOpens(() => { opens++; each(); });
      const r = await s.grep("TODO", at).finally(() => { watchOpens(null); });
      return { found: r.matches.length, unsearched: r.unsearched, opened: opens };
    };
    file(f, "TODO\n");
    // Its folder for the list, the folder once more to read in it, and the file.
    expect(await search(() => {})).toEqual({ found: 1, unsearched: undefined, opened: 3 });
    expect(await search(() => { if (opens === 2) { rmSync(f); mkfifo(f); } })).toEqual({ found: 0, unsearched: ["swap/f.txt"], opened: 2 });
  });

  // Between the list and the reading another process puts something else there.
  test("what was swapped in since the list is not read", async () => {
    const out = dir(b.outside, "o"), at = dir(ws.root, "swap/in");
    file(out + "/f.txt", "SECRET outside\n");
    const again = (): void => { rmSync(ws.root + "/swap", { recursive: true }); file(at + "/f.txt", "nothing\n"); };
    const swaps: [string, () => void][] = [
      ["the folder for a link", () => { renameSync(at, ws.root + "/swap/.old"); link(at, out); }],
        ["a folder above it for a link", () => { rmSync(ws.root + "/swap", { recursive: true }); dir(b.outside, "p"); renameSync(out, b.outside + "/p/in");
        link(ws.root + "/swap", b.outside + "/p"); }],
      ["the file for a link", () => { rmSync(at + "/f.txt"); link(at + "/f.txt", b.outside + "/p/in/f.txt"); }],
        ["the file for a pipe", () => { rmSync(at + "/f.txt"); Bun.spawnSync(["/usr/bin/mkfifo", at + "/f.txt"]); }],
        ["the file for a folder", () => { rmSync(at + "/f.txt"); dir(at, "f.txt"); }],
    ];
    for (const [what, swap] of swaps) {
      again();
      let opens = 0;
      // The first opens are the folders of the list, swap and in; the next is on the way to the file.
      watchOpens(() => { if (++opens === 3) { watchOpens(null); swap(); } });
      const r = await new WalkSearch(ws, 5000, NONE).grep("SECRET|nothing", ws.root + "/swap").finally(() => { watchOpens(null); });
      expect(JSON.stringify(r), what).not.toContain("SECRET");
      expect(r.unsearched, what).toEqual(["swap/in/f.txt"]);
    }
  });

  test("ripgrepArgumentsNeverCarryBlockedFlags", async () => {
    const s = await rg(NONE, new Executable("rg", "/nonexistent/rg")), a = s.grepArgs("--pre=sh", ws.root, { glob: "--follow" });
    expect(a).toEqual(["--json", "--no-config", "--sort=path", "--no-messages", "-g", "--follow", ...a.slice(6, -4), "-e", "--pre=sh", "--", "."]);
    for (const [i, x] of a.slice(0, -2).entries()) if (!["-e", "-g", "--iglob"].includes(a[i - 1]!)) expect(BLOCKED.has(x)).toBeFalse();
    const l = s.listArgs(ws.root + "/src");
    expect(l.slice(0, 6)).toEqual(["--files", "--no-config", "--sort=path", "--null", "--no-messages", "--no-ignore-messages"]);
    expect(l.slice(-2)).toEqual(["--", "src"]);
    expect(l[l.indexOf("!*.pem") - 1]).toBe("--iglob"); // deny globs become exclusions, in any case
  });

  // Spec 179 (D-215): its arguments exclude the deny-listed files, the host checks its folder and filters its results by the file policy.
  test("ripgrepRunsWithoutTheWorkspaceWalk", async () => {
    const env = file(ws.root + "/.env", "TODO=secret\n"), p = policyOf(b), seen = (g: typeof GRANTS): readonly string[] => hidden(p, g, false).paths;
    expect(seen(GRANTS)).not.toContain(env);
    expect(seen(NO_GRANTS)).toContain(env);
    expect(seen(GRANTS)).toEqual(p.hidden); // the home list stays hidden from rg
    if (!RG) return;
    const s = await rg();
    expect(JSON.stringify(await s.grep("secret", ws.root))).not.toContain("server.pem");
    expect((await s.listFiles(ws.root, { glob: "*.pem" })).files).toEqual([]); // a glob that names them doesn't bring them back
  });

  // Spec 212: a folder rg can't read (macOS's denied ~/.jharness in a home workspace) leaves the rest of a listing, which says it isn't whole.
  test.if(RG !== null)("anUnreadableFolderLeavesTheRestListed", async () => {
    const s = await rg();
    file(ws.root + "/locked/x.txt");
    await locked([ws.root + "/locked"], async () => {
      const l = await s.listFiles(ws.root, { glob: "**/*" });
      expect(l.files).toContain(APP);
      expect([l.files.join().includes("locked"), l.truncated]).toEqual([false, true]);
      expect((await s.listFiles(ws.root + "/src")).truncated).toBeFalse();
    });
  });
  // An error's text is never a file name.
  test.if(RG !== null)("anRgErrorFailsTheListing", async () => {
    const s = await rg();
    for (const at of [ws.root, ws.root + "/src"]) expect(await refused(() => s.listFiles(at, { glob: "{a" }))).toMatch(/^rg failed: .*glob/);
    expect(await refused(() => s.grep("(", ws.root))).toStartWith("rg failed: ");
  });
  test.if(RG !== null)("aFileNameWithANewlineIsOneFile", async () => {
    const s = await rg();
    file(ws.root + "/a\nb");
    const whole = await s.listFiles(ws.root);
    expect([whole.files.includes("a\nb"), whole.files.includes("a"), whole.files.includes("b"), whole.truncated]).toEqual([true, false, false, false]);
    await locked([dir(ws.root, "locked")], async () => {
      const part = await s.listFiles(ws.root, { glob: "**/*" });
      expect([part.files.includes("a\nb"), part.truncated]).toEqual([true, true]);
    });
    expect(await refused(() => s.listFiles(ws.root + "/missing"))).toBe("rg failed: no such folder: missing");
  });
});

// Spec 213.
describe("BuildFoldersSearchTest", () => {
  let deny: DenyList;
  beforeEach(() => {
    const files = { "node_modules/pkg/test/server.key": "TEST-KEY\n", "node_modules/pkg/index.js": "// TEST-KEY\n",
      "app/target/classes/out.pem": "TEST-KEY built\n", "secrets/prod.key": "TEST-KEY SECRET\n", "vault/target/v.txt": "TEST-KEY VAULT\n" };
    for (const [f, text] of Object.entries(files)) file(`${ws.root}/${f}`, text);
    link(ws.root + "/target", ws.root + "/secrets");
    deny = new DenyList(["vault"]);
  });
  const at = (p: string): string => `${ws.root}/${p}`;
  const paths = async (s: Search, d: string): Promise<string> => (await s.listFiles(d, { givenInBuildFolder: true })).files.join();
  const found = async (s: Search, d: string): Promise<string> => JSON.stringify((await s.grep("TEST-KEY", d, { givenInBuildFolder: true })).matches);

  test("aSearchInABuildFolderShowsItsDenyListedFiles", async () => {
    for (const s of await engines(deny)) {
      const nm = at("node_modules"), all = await paths(s, ws.root);
      expect(await paths(s, nm), s.engine).toContain("node_modules/pkg/test/server.key");
      expect(await paths(s, nm + "/pkg")).toContain("server.key");
      expect(await found(s, nm)).toContain("server.key");
      for (const d of ["app/target", "app/target/classes"]) expect(await found(s, at(d))).toContain("out.pem");
      // From above a build folder the deny list still applies (one search, with no walk of the workspace).
      expect(all).toContain("node_modules/pkg/index.js");
      expect(all).not.toMatch(/server\.key|out\.pem|prod\.key/);
      expect(await found(s, ws.root)).not.toMatch(/SECRET|VAULT/);
    }
    // A folder the deny list names above a target, and a link named target, are no build folders.
    expect(["vault/target", "target", "secrets", "app/target/classes"].map(d => inBuildFolder(ws, deny, at(d)))).toEqual([false, false, false, true]);
    expect(inBuildFolder(ws, deny, ws.root)).toBeFalse();
  });
  test("theShortCallsApplyTheDenyListInABuildFolder", async () => {
    for (const s of await engines(deny)) {
      expect((await s.listFiles(at("node_modules/pkg"))).files, s.engine).toEqual(["node_modules/pkg/index.js"]);
      expect((await s.grep("TEST-KEY", at("node_modules/pkg"))).matches.map(m => m.path)).toEqual(["node_modules/pkg/index.js"]);
    }
  });
  test("ripgrepInABuildFolderRunsWithoutExclusionsAndWithTheWalk", async () => {
    const s = await rg(deny, new Executable("rg", "/nonexistent/rg")), nm = at("node_modules"), excludes = (a: string[]): boolean =>
      a.some(x => x.startsWith("!"));
    expect([excludes(s.grepArgs("x", nm)), excludes(s.listArgs(nm, "*.key"))]).toEqual([false, false]);
    expect(s.grepArgs("x", ws.root)).toContain("!*.key");
    expect(s.listArgs(at("target"))).toContain("!*.key"); // a link named target
    expect(grantsFor(true)).toBe(NO_GRANTS);
    expect([grantsFor(true).reads.deniedFiles, grantsFor(false).reads.deniedFiles]).toEqual([false, true]);
  });
  // rg, given no exclusions, reads nothing hidden, since the OS sandbox hides what children may not read. On Linux the hidden file is an empty stand-in (its
  // name may show, which the file policy drops); on macOS rg can't read it, and a search that read nothing fails.
  test.if(RG !== null)("aBuildFolderSwappedForALinkBeforeRgRunsShowsNothingHidden", async () => {
    const s = await rg(deny);
    s.inBuildFolder = () => true;
    expect(await found(s, at("target")).catch(e => { if (e instanceof OperationException) return e.message; throw e; })).not.toContain("SECRET");
    expect(await paths(s, at("target"))).not.toContain("SECRET");
  });
  // Since spec 254 a deny-listed link hides nothing in a build folder, so rg finds there what the other search does.
  test("aBuildFolderFileThatADenyListedLinkLeadsToIsFoundByBoth", async () => {
    dir(at("certs"));
    link(at("certs/prod.key"), at("node_modules/pkg/test/server.key"));
    for (const s of await engines(deny)) {
      const f = await found(s, at("node_modules"));
      expect(f).toContain("index.js");
      expect(f, s.engine).toContain("server.key");
    }
  });
  // rg takes a glob with a slash from the workspace's root only, while the deny list matches vault/** at any depth. So rg shows a file in target/vault, which
  // is an ordinary file to the agent there; the same folder outside a build folder is left to the file policy's `hidden`.
  test("aFolderGlobFromAboveABuildFolderDiffersBetweenTheEngines", async () => {
    file(at("app/target/keep/v.txt"), "TEST-KEY\n");
    for (const s of await engines(new DenyList(["keep/**"]))) {
      const all = await paths(s, ws.root);
      expect(all.includes("app/target/keep/v.txt"), s.engine).toBe(s.engine === "rg");
      expect(all).not.toMatch(/server\.key|out\.pem/);
    }
  });
});

// Everything that reads the deny list gives one answer (D-255).
describe("DenyListAgreementTest", () => {
  const plant = (at: string): void => { for (const f of FILES) file(`${at}/${f}`, "TEXT\n"); };
  beforeEach(() => { rmSync(b.ws, { recursive: true }); plant(b.ws); });
  const policy = (glob: string, mounts: string[] = []): FilePolicy => new FilePolicy(ws, { mounts, deny: [glob], home: b.home });
  const without = (denied: readonly string[]): string[] => FILES.filter(f => !denied.includes(f));
  async function found(s: Search, d: string): Promise<string[]> {
    const { files } = await s.listFiles(d), { matches } = await s.grep("TEXT", d);
    expect(matches.map(m => m.path), s.engine).toEqual(files);
    return files.sort();
  }
  test("theJavaSearch", async () => {
    for (const [glob, denied] of TABLE) expect(await found(new WalkSearch(ws, 60_000, policy(glob).denyList), ws.root), glob).toEqual(without(denied));
  });
  test.if(RG !== null)("ripgrep", async () => {
    for (const [glob, denied] of TABLE) {
      const p = policy(glob), raw = await found(await rg(p.denyList), ws.root), also = RG_ALSO_FINDS.get(glob) ?? [];
      expect(raw, glob).toEqual(FILES.filter(f => !denied.includes(f) || also.includes(f)));
      expect(raw.filter(f => !p.hidden(f)), glob).toEqual(without(denied)); // what the agent gets
    }
  });
  // Spec 256. A folder that rg goes into costs a question for each file, and one that only rg leaves out would be missing.
  test("bothSearchesLeaveOutTheSameNamesInAnyCase", async () => {
    // A folder for each, as macOS's disk takes Secret and \u017fecret for one file. No glob but those meant to names the folders above.
    const names = ["Vault/x", "vault2/x", "A/Server.KEY", "a/keys.txt", "_a", "Zed", "zed.TXT", "\u00c9t\u00e9", "\u017fecret", "Secret", "pa\u00dfword", "PASSWORD", "\u0130d", "ID", "K1", "\u212a2", "k3"]
      .map((n, i) => `0x/${i}/${n}`);
    for (const n of names) file(`${ws.root}/${n}`, "TEXT\n");
    for (const glob of ["vault", "0x/*/VAULT", "/0X/*/a", "*.key", "[A-Z]*", "[!A-S0-9]*", "[!a-s0-9]*", "[_-b]*", "\u00c9T*", "\u00e9T\u00c9", "secret", "\u017f*", "PASS*", "pa\u00dfword", "i?", "\u0131*", "k?", "[K-L]?", "{Zed,ID}", "*.Txt"]) {
      const p = policy(glob), at = ws.root + "/0x", walk = await found(new WalkSearch(ws, 60_000, p.denyList), at);
      expect(walk, glob).toEqual(names.filter(f => !p.hidden(f)).sort());
      expect(walk.length, glob).toBeWithin(1, names.length);
      if (RG === null) continue;
      const raw = await found(await rg(p.denyList), at);
      expect(raw.filter(f => !p.hidden(f)), glob).toEqual(walk);
      if (glob === "vault") expect(raw).not.toContain("0x/0/Vault/x");
    }
  });
  test("gitOutput", async () => {
    repository(ws.root);
    sh(ws.root, "add", "-A");
    sh(ws.root, "commit", "-q", "-m", "files");
    const g = await gitIn(ws.root);
    for (const [glob, denied] of TABLE) {
      const p = policy(glob), r = await g.run({ op: "show", rev: "HEAD" }, x => p.hidden(x));
      expect(r.exitCode, r.output).toBe(0);
      expect(Array.from(r.full.matchAll(/^\+\+\+ b\/(.+)$/gm), m => m[1]!), glob).toEqual(without(denied));
    }
  });
  // In a mount the globs count from the mount's top, also for a search of a folder in it.
  test("aMountedFolder", async () => {
    const mount = dir(b.tmp, "docs");
    plant(mount);
    for (const [glob, denied] of TABLE) {
      const p = policy(glob, [mount]), s = new WalkSearch(ws, 60_000, p.denyList, () => p.mounts);
      expect(FILES.filter(f => p.hidden(`${mount}/${f}`)), glob).toEqual(denied);
      for (const d of ["", "/a", "/b"]) {
        if (d && p.hidden(mount + d)) continue;
        expect(await found(s, mount + d), `${glob} in ${d}`).toEqual(without(denied).map(f => `${mount}/${f}`).filter(f => f.startsWith(mount + d + "/")));
      }
    }
  });
});
