// Asks this port and the original's own classes the same random questions about diffs, reads, charsets, api docs, and plain files with
// checkpoints. compare/host/run.sh runs both sides and compares them.
import * as fs from "node:fs";
import { join } from "node:path";
import { EventBus, main } from "../../src/events/bus.ts";
import { write, type Fields } from "../../src/events/json.ts";
import * as P from "../../src/events/paths.ts";
import { atOnce } from "../../src/events/slices.ts";
import { ApiDocs, declaration, shipped } from "../../src/host/apidocs.ts";
import { charset, lenient } from "../../src/host/charsets.ts";
import * as C from "../../src/host/checkpoints.ts";
import { unifying } from "../../src/host/diffs.ts";
import * as Plain from "../../src/host/plainfiles.ts";
import * as Reads from "../../src/host/reads.ts";
import { Gen } from "../../test/support/gen.ts";

const [out = "", seed = "1", size = "1", only = ""] = process.argv.slice(2), g = new Gen(Number(seed)), k = Number(size);
fs.mkdirSync(out, { recursive: true });
const base = fs.realpathSync(out) + "/own";
fs.rmSync(base, { recursive: true, force: true });
fs.mkdirSync(base);
type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
const questions: string[] = [], answers: string[] = [];
const sha = (b: string | Uint8Array): string => new Bun.CryptoHasher("sha256").update(typeof b === "string" ? Buffer.from(b, "utf16le") : b).digest("hex");
const brief = (s: string): string => s.length < 400 ? s : `${s.slice(0, 200)}#${s.length}#${sha(s)}`;
const list = (a: readonly unknown[]): string => `[${a.join(", ")}]`;
async function ask(q: { kind: string } & Record<string, Json>, answer: () => string | Promise<string>): Promise<void> {
  let a: string;
  try { a = await answer(); }
  catch (e) { a = "E: " + (e as Error).message; }
  questions.push(JSON.stringify(q));
  answers.push(JSON.stringify({ a }));
}
const times = async (kind: string, n: number, f: (i: number) => Promise<void>): Promise<void> => { if (only === "" || only === kind) for (let i = 0; i < Math.ceil(n * k); i++) await f(i); };
const some = <T>(most: number, f: (i: number) => T): T[] => Array.from({ length: g.below(most + 1) }, (_, i) => f(i));

// --- diffs: few kinds of lines, so that there are many equal ways, and edits of one text; ends with and without a newline

const LINES = ["", "a", "b", "c", "}", "  x", "\ty", "\r", "é€😀", "--- a", "@@ -1,1 +1,1 @@", "+", "-1", "\0\\ No newline at end of file", "$&$1", "l".repeat(2005)];
function edited(lines: string[], kinds: string[]): string[] {
  const l = [...lines];
  for (let n = g.below(8); n >= 0; n--) {
    const at = g.below(l.length + 1), many = g.below(5);
    if (g.below(3) === 0) l.splice(at, many);
    else if (g.below(2) === 0) l.splice(at, 0, ...some(6, () => g.of(kinds)));
    else l.splice(at, many, ...some(5, () => g.of(kinds)));
    if (g.below(8) === 0) l.splice(g.below(l.length + 1), 0, ...l.slice(at, at + g.below(20)));
  }
  return l;
}
const joined = (l: string[]): string => l.join("\n") + (g.below(4) === 0 ? "" : "\n");
await times("diff", 4000, async i => {
  const kinds = g.below(3) === 0 ? some(200, n => "line " + n).concat("x") : some(1 + g.below(12), () => g.of(LINES)).concat("z");
  const most = i % 400 === 0 ? 4000 : i % 20 === 0 ? 400 : 40, lines = some(most, () => g.of(kinds)), a = joined(lines);
  const b = g.below(5) === 0 ? joined(some(most, () => g.of(kinds))) : joined(edited(lines, kinds)), which = g.below(20);
  const q = { path: g.of(["a.txt", "src/ü b.ts", "p".repeat(1990) + "/q".repeat(9)]), before: which === 0 ? null : a, after: which === 1 ? null : b };
  await ask({ kind: "diff", ...q }, () => atOnce(unifying(q.path, q.before, q.after)));
});
// Around the limit for an exact diff, and the largest sets of changes there are below it.
await times("big", 8, async i => {
  const n = 4990 + g.below(20), kinds = g.of([2, 3, 40, 1e9]), text = (): string => some(3, n => "head " + n).join("\n") + "\n" + Array.from({ length: n }, () => "l" + g.below(kinds)).join("\n") + "\ntail\n";
  const before = text(), after = i % 4 === 3 ? before.replaceAll("l1", "k1") : text();
  await ask({ kind: "diff", path: "f", before, after }, () => atOnce(unifying("f", before, after)));
  // Exactly as many changed lines as the limit, one fewer or one more, with lines both sides share among them.
  const side = (name: string, count: number): string => Array.from({ length: count }, (_, n) => (n % 500 === 250 ? "both " + n : name + n) + "\n").join("");
  const a = side("a", 5000), b = side("b", 4999 + i % 3);
  await ask({ kind: "diff", path: "f", before: a, after: b }, () => atOnce(unifying("f", a, b)));
});

// --- reads

const PIECES: (() => Buffer)[] = [
  () => Buffer.from(g.of(["\n", "\r", "\r\n", "\n\r", "\n\n", "é", "€", "😀", "\ufeff", "\u2028", "\0", "\x85", "x"])), () => Buffer.from("word ".repeat(g.below(6))),
  () => Buffer.from(g.of(["é", "€", "a", "😀"]).repeat(g.below(40))), () => Buffer.from("line " + g.below(1000) + "\n"),
];
const RARE: (() => Buffer)[] = [() => Buffer.from([g.below(256)]), () => Buffer.from([0x80 + g.below(128), 0x80 + g.below(128)]), () => Buffer.from([0xed, 0xa0, 0x80]), () => Buffer.from([0xf4, 0x90, 0x80, 0x80]), () => Buffer.from([0xe0, 0x80])];
function data(i: number): Buffer {
  const all = some(30, () => g.of(PIECES)()), long = g.below(5);
  // The original decodes 8192 characters at a time.
  if (long < 2) all.splice(g.below(all.length + 1), 0, Buffer.from(g.of(["a", "é", "€", "b\n", "\r\n", "😀"]).repeat(g.of([4090, 8185, 8190, 9000, 20_000]) + g.below(8))));
  if (i % 97 === 0) all.push(Buffer.from("y".repeat(g.of([1048560, 1048570, 2100000]) + g.below(12)) + "\nz"));
  // Not after a line too long to give: the original reads that to its end, and says which bytes are wrong there.
  if (i % 97 === 0) return Buffer.concat(all);
  if (g.below(4) === 0) all.splice(g.below(all.length + 1), 0, g.of(RARE)());
  if (g.below(8) === 0) all.push(g.of(RARE)());
  return Buffer.concat(all);
}
const NUMBERS: Json[] = [0, 1, 2, 3, 5, 10, 100, 8191, 8192, 8193, 100_000, 100_001, 1048576, 1048577, 2 ** 31, 2 ** 52, 9e18, -1, 1.5, "1", null, true, [], {}];
const small = (): Json => g.below(4) === 0 ? g.of(NUMBERS) : g.below(g.of([4, 30, 9000]));
const known = [...new Set(["UTF-8", "utf8", "UTF-16LE", "UTF-16", "utf-16be", "UTF-32", "iso-8859-1", "latin1", "Cp1252", "windows-1252", "Shift_JIS", "GBK", "gb18030", "EUC-JP", "euc-kr", "Big5", "IBM037"])];
await times("read", 3000, async i => {
  const text = g.below(2) === 0, options: { [k: string]: Json } = {}, keys = text ? g.of([["fromLine", "lines"], ["offset", "length"], ["fromLine"], ["lines"], ["offset"]]) : g.of([["offset", "length"], ["offset"], []]);
  for (const key of keys) options[key] = small();
  if (g.below(30) === 0) options[g.of(["lines", "offset", "encoding", "length", "x", "1"])] = small();
  if (!text && g.below(3) > 0) options["encoding"] = g.of([...known, ...known, "base64", "HEX", "Base64", "klingon", "", "\u2003", " utf-8", "é", 5, null]);
  const b = data(i);
  await ask({ kind: "read", text, data: b.toString("base64"), options }, async () => {
    if (text) Reads.checkTextOptions(options);
    else Reads.checkByteOptions(options);
    const at = join(base, "r");
    fs.writeFileSync(at, b);
    using f = Plain.openForReading(base, at);
    if (text) return Reads.describe(options) + brief(await Reads.text(f, "REL", options));
    const r = await Reads.bytes(f, "REL", options);
    return Reads.describe(options) + write({ ...r, content: brief(r.content) });
  });
});
await times("lenient", 2000, async () => {
  const b = Buffer.from(some(12, () => g.of([0x41, 0x80, 0xbf, 0xa0, 0x9f, 0xc2, 0xc0, 0xe0, 0xe1, 0xed, 0xed, 0xef, 0xf0, 0xf1, 0xf4, 0xf5, 0xff, 0x90, g.below(256)])));
  await ask({ kind: "lenient", data: b.toString("base64") }, () => lenient(b));
});
/** What run.sh has the JDK list: each charset's name and all its other names. */
const names = fs.readFileSync(join(out, "charsets"), "utf8").split("\n").filter(l => l !== "").map(l => l.split("\t") as [string, string]);
if (only === "" || only === "charset") {
  const missing: string[] = [];
  for (const [name, others] of names) {
    const c = charset(name);
    for (const other of others.split(" ").filter(Boolean)) if (charset(other)?.name !== c?.name) throw new Error(`${other} is ${charset(other)?.name}, not ${name}`);
    if (c === null) { missing.push(name); continue; }
    const one = (...b: number[]): string => { const d = c.decode(Buffer.from(b), 0); return `${d.text}|${d.at}${d.bad ? "!" : ""}\n`; };
    await ask({ kind: "charset", name }, () => {
      let all = c.name;
      for (let i = 0; i < 256; i++) {
        let b = one(i);
        for (let j = 0; j < 256; j++)
          b += one(i, j) + one(i, j, i * 7 + j * 3 & 255, i + j * 11 & 255) + one(i, 0x30 + j % 10, 0x81 + (i * 5 + j) % 126, 0x30 + Math.trunc(j / 26))
            + one(i, 0xa1 + j % 94, 0xa1 + (i * 3 + (j >> 1)) % 94);
        all += " " + sha(b).slice(0, 8);
      }
      return all;
    });
  }
  console.log(`${missing.length} of ${names.length} charsets aren't here: ${missing.join(" ")}`);
}

// --- api docs: the shipped file, and files made of its lines

const docLines = declaration.split("\n"), words = [...new Set(declaration.match(/\w+/g))];
await times("docs", 1500, async i => {
  const source = i % 3 === 0 ? null : some(60, () => g.of(["type A = B;", "interface B {", "}", "  a: C;", "/** x */", "/** x */ y", "/** @help x */", "/** @help", " * A B", " */", "", "declare const api: {", "};", "  /** m */", "  m(a: A): B;", "  n(", "    b: B): A;", "type C =", "  | 1;", g.of(docLines)])).join("\n");
  const docs = source === null ? shipped() : new ApiDocs(source), what = g.of(["help", "help", "help", "help", "lists", "prompt"]);
  const word = g.below(4) === 0 ? g.of(["m", "n", "A", "B", "C", "", "jharness", "JHarness", " api.m() ", "nope", "\u2003A"]) : g.of(source === null ? words : ["m", "n", "A", "B", "C"]);
  const name = g.below(40) === 0 ? null : g.of(["", "api."]) + word + g.of(["", "()"]), guide = g.below(2) === 0 ? null : "the guide";
  await ask({ kind: "docs", source, what, name, guide }, () => what === "help" ? docs.help(name, guide) : what === "lists" ? `${list(docs.helpOnly())} ${list(docs.methods())}` : docs.prompt());
});

// --- files and checkpoints

const NAMES = ["a", "b", "d/a", "d/b", "d/e/a", "n/x/y", "h", "sp ace", "d"], TEXTS = ["", "one\n", "two\n", "one\ntwo\n", "x", "é\n"], MODES = [0o644, 0o600, 0o755, 0o666, 0o444, 0o4755, 0o2644, 0o640];
const file = (): string => g.of(NAMES), words2 = (): string => g.of(TEXTS), turn = (): number => 1 + g.below(3), perms = (): Json => g.below(3) > 0 ? null : g.of([0o644, 0o600, 0o777, 0o640]);
function ops(): Json[][] {
  const all: Json[][] = [["mkdir", "d"], ["put", "a", "one\n"], ["put", "d/a", "two\n"]];
  const user = (): Json[] => g.of<() => Json[]>([
    () => ["put", file(), words2()], () => ["put", file(), words2()], () => ["put", file(), words2()], () => ["rm", file()], () => ["rm", file()], () => ["mkdir", g.of(["d", "d/e", "n", "a", "n/x"])],
    () => ["link", file(), g.of(["o", "outside"])], () => ["hard", file(), file()], () => ["chmod", file(), g.of(MODES)], () => ["chmod", file(), g.of(MODES)],
    () => ["mv", g.of(["d", "a", "d/a", "moved"]), g.of(["moved", "b", "d", "a"])], ...g.below(12) === 0 ? [(): Json[] => ["fifo", file()]] : [],
  ])();
  /** What HostApi does around a write or a delete, at times with someone else in between, or without its end. */
  const agent = (): Json[][] => {
    const f = file(), t = turn(), between = (): Json[][] => g.below(10) === 0 ? [user()] : [];
    const change: Json[] = g.below(4) === 0 ? ["delete", f, true] : ["save", f, words2(), perms()];
    // Git, which may leave the file as it was.
    if (g.below(8) === 0) return [["before", t, f, false], ["changedSince", t, f], ...g.below(2) === 0 ? [change] : [], ["after", t, f], ["changedSince", t, f], ["forgetUnchanged", t, f]];
    return [["before", t, f, g.below(12) === 0], ...between(), change, ...between(), ...g.below(12) === 0 ? [] : [["after", t, f]]];
  };
  for (let n = 5 + g.below(20); n > 0; n--) {
    const what = g.below(20);
    if (what < 9) all.push(...agent());
    else if (what < 14) all.push(user());
    else all.push(g.of<() => Json[]>([
      () => ["write", file(), words2(), g.below(2) === 0, perms()], () => ["read", file()], () => ["open", file()], () => ["keep", file()], () => ["delete", file(), g.below(2) === 0],
      () => ["removeFolder", g.of(["d", "d/e", "n/x", "a"])], () => [g.of(["forget", "forgetUnchanged", "changedSince"]), turn(), file()], () => ["git", turn(), g.of(["commit", "push"])], () => ["turns"],
      () => ["diff", turn()], () => ["diff", turn()], () => ["restore", g.below(3), g.below(2) === 0], () => ["restore", g.below(3), g.below(2) === 0],
      () => ["read", g.of(["../outside/o", "d/../a", ".", "none"])],
    ])());
  }
  all.push(["diff", 1], ["diff", 2], ["restore", g.below(3), g.below(3) === 0], ["restore", 0, true], ["turns"]);
  return all;
}
const own = (f: () => void): null => { try { f(); } catch (e) { if (!(e as { code?: string }).code) throw e; } return null; };
/**
 * Turns of an agent that writes, deletes, moves and renames a few files, with a user who changes them in between, then undoes and rewinds: what spec 231 is
 * about. Mostly as HostApi does it; at times a step fails, or a move stops half way.
 */
function history(): Json[][] {
  const FILES = ["a", "b", "c", "d/a"], all: Json[][] = [["mkdir", "d"]], f = (): string => g.of(FILES), chance = (n: number): boolean => g.below(n) === 0;
  let texts = 0;
  const own = (): string => `agent${++texts}\n`, user = (): Json[] => {
    const what = g.below(20);
    return what < 6 ? ["add", f(), `user${++texts}\n`] : what < 10 ? ["put", f(), `user${++texts}\n`] : what < 13 ? ["rm", f()] : what < 15 ? ["chmod", f(), g.of([0o644, 0o700])]
      : what < 18 ? ["put", f(), "first\n"] : what < 19 ? ["mv", f(), f()] : ["big", f()];
  };
  const saved = (t: number, ...names: string[]): Json[][] => names.map(n => ["before", t, n, false]);
  const agent = (t: number): Json[][] => {
    const a = f(), b = g.of(FILES.filter(n => n !== a)), what = g.below(20), between = chance(12) ? [user()] : [], more = chance(2) ? "" : own(), after = (n: string): Json[] => ["after", t, n];
    if (what < 6) return [...saved(t, a), ...between, ["save", a, chance(4) ? "first\n" : own(), null], after(a)];
    if (what < 7) return saved(t, a);
    // As api.git's restore: the file is another one, gone, or as it was. No two of these texts are equally long, so that the disk's word on the file differs.
    if (what === 7) return [["restores", t, a, g.of(["", "none", "g".repeat(40 + ++texts)])]];
    if (what < 9) return [...saved(t, a), ["delete", a, true], after(a)];
    // As api.moveFile; the target may be there, and then nothing is moved.
    if (what < 13) return [["changed", t, a], ["hold", a], ...saved(t, b), ["give", a, b, ""], after(b), ...between, ...saved(t, a), ["delete", a, true], ["moved", t, [[a, b]]], after(a)];
    if (what < 14) return [["hold", a], ...saved(t, b), ["give", a, b, ""], after(b), ...saved(t, a), ["copied", t, [[a, b]]]];
    if (what < 15) return [["hold", a], ...saved(t, b), ["give", a, b, ""], after(b), ...saved(t, a), ["delete", b, false], [g.of(["forget", "after"]), t, b], ["forgetUnchanged", t, a]];
    // As a code rename, of one file or of two that swap their names.
    if (what < 18) return [["hold", a], ...saved(t, a), ["delete", a, false], after(a), ...saved(t, b), ["give", a, b, more], after(b), [chance(8) ? "copied" : "moved", t, [[a, b]]]];
    return [["hold", a], ["hold", b], ...saved(t, a), ["delete", a, false], after(a), ...saved(t, b), ["delete", b, false], ["give", a, b, more], after(b), ...saved(t, a), ["give", b, a, ""],
      after(a), ["moved", t, [[a, b], [b, a]]]];
  };
  /** At times in a folder that can't be written, where an undo stops half way. */
  const undo = (keep: number, force: boolean): Json[][] => chance(3) ? [["chmod", "d", 0o500], ["restore", keep, force], ["chmod", "d", 0o700]] : [["restore", keep, force]];
  for (const n of FILES) if (chance(2)) all.push(["put", n, "first\n"]);
  const turns = 1 + g.below(4), withUser = !chance(6);
  for (let t = 1; t <= turns; t++) for (let i = 1 + g.below(4); i > 0; i--) {
    all.push(...agent(t));
    if (withUser && chance(3)) all.push(user());
  }
  for (let i = 1 + g.below(3); i > 0; i--) all.push(...undo(g.below(turns), false), ...chance(2) ? [user()] : [], ...chance(3) ? agent(turns + 1) : [], ["turns"]);
  all.push(...undo(g.below(turns), chance(2)), ["restore", 0, true], ["turns"]);
  return all;
}
const held = new Map<string, Plain.Kept>();
async function step(op: Json[], ws: string, top: string, cp: C.Checkpoints): Promise<string | null> {
  const [what, one, two, three, four] = op as [string, string & number, string & number & boolean, never, never], f = P.resolve(ws, String(one)), at = P.resolve(ws, String(two)), here = (p: string): fs.Stats | undefined => fs.lstatSync(p, { throwIfNoEntry: false });
  switch (what) {
    case "put": return own(() => { if (here(f)?.isFile() ?? true) fs.writeFileSync(f, two); });
    case "add": return own(() => { if (here(f)?.isFile()) fs.appendFileSync(f, two); });
    case "big": return own(() => { if (here(f)?.isFile()) fs.writeFileSync(f, new Uint8Array(C.MAX_BYTES + 1)); });
    case "rm": return own(() => here(f)?.isDirectory() ? fs.rmdirSync(f) : fs.unlinkSync(f));
    case "mkdir": return own(() => fs.mkdirSync(f));
    case "link": return own(() => fs.symlinkSync(join(top, two === "o" ? "outside/o" : "outside"), f));
    case "hard": return own(() => fs.linkSync(at, f));
    case "chmod": return own(() => { if (!here(f)?.isSymbolicLink()) fs.chmodSync(f, two); });
    case "fifo": return own(() => { if (here(f) === undefined) Bun.spawnSync(["mkfifo", f], { stderr: "ignore" }); });
    case "mv": return own(() => fs.renameSync(f, at));
    case "write": Plain.write(ws, f, Buffer.from(two), three, { permissions: four }); return "ok";
    case "save": Plain.save(ws, f, Buffer.from(two), three); return "ok";
    case "read": return Plain.read(ws, f)?.toString() ?? "null";
    case "open": { using o = Plain.openForReading(ws, f); return String(o.size); }
    case "keep": { const kept = Plain.keep(ws, f); return kept === null ? "null" : `${kept.permissions.toString(8)} ${kept.data}`; }
    case "delete": Plain.remove(ws, f, two); return "ok";
    case "removeFolder": Plain.removeFolder(ws, f); return "ok";
    case "before": return String(await cp.beforeChange(one, at, two, three));
    case "restores": {
      const stamp = C.stampOf(at), saved = await cp.beforeChange(one, at, two, false), text = op[3] as string;
      if (text !== "") fs.rmSync(at, { force: true });
      if (text !== "" && text !== "none") {
        fs.mkdirSync(P.parent(at)!, { recursive: true });
        fs.writeFileSync(at, text);
      }
      return `${saved} ${list(await cp.settle(one, new Map([[at, stamp]]), new Set(saved ? [at] : [])) ?? [])}`;
    }
    case "after": await cp.afterChange(one, at); return "ok";
    case "hold": {
      let kept = Plain.keep(ws, f);
      if (kept !== null && kept.data.length > C.MAX_BYTES) kept = null;
      if (kept === null) held.delete(String(one));
      else held.set(String(one), kept);
      return kept === null ? "null" : "ok";
    }
    case "give": {
      const kept = held.get(String(one));
      if (kept === undefined) return "nothing";
      Plain.write(ws, at, Buffer.concat([kept.data, Buffer.from(three)]), true, { permissions: kept.permissions });
      return "ok";
    }
    case "moved": case "copied": await cp[what](one, new Map((op[2] as string[][]).map(m => [P.resolve(ws, m[0]!), P.resolve(ws, m[1]!)]))); return "ok";
    case "changed": return String(await cp.changed(one, at));
    case "forget": await cp.forget(one, at); return "ok";
    case "forgetUnchanged": await cp.forgetUnchanged(one, at); return "ok";
    case "changedSince": return String(await cp.changedSince(one, at));
    case "git": await cp.touchedGit(one, two); return "ok";
    case "turns": return list(cp.turns());
    case "diff": return cp.diff(one);
    case "restore": {
      const r = await cp.restore(one, two), blocked = r.blocked.map(b => `${b.file} ${b.kind} ${b.at} ${C.todo(b, s => `<${s}>`)};`).join("");
      return `${C.message(r)}\n${C.browserMessage(r)}\n${r.done}${[r.restored, r.conflicts, r.notRestorable, r.gitOps, r.turns, r.notes, r.again].map(list).join("")}${blocked}`;
    }
  }
  throw new Error(what);
}
function tree(top: string, dir: string): string {
  return fs.readdirSync(dir).sort().map(n => {
    const p = join(dir, n), s = fs.lstatSync(p), link = s.isSymbolicLink(), head = `${p.slice(top.length + 1)} ${link ? "" : s.mode.toString(8)} ${s.isDirectory() ? "" : s.nlink} `;
    if (s.isDirectory() || s.isFile()) fs.chmodSync(p, s.isDirectory() ? 0o700 : 0o600);
    return `${head}${link ? fs.readlinkSync(p) : s.isFile() ? s.size > 1000 ? sha(fs.readFileSync(p)) : fs.readFileSync(p, "latin1") : ""}\n${s.isDirectory() ? tree(top, p) : ""}`;
  }).join("");
}
let scenes = 0;
const play = async (kind: "scene" | "history", n: number, make: () => Json[][]): Promise<void> => times(kind, n, async () => {
  const all = make();
  held.clear();
  await ask({ kind, ops: all }, async () => {
    const top = fs.realpathSync(fs.mkdirSync(join(base, "s" + scenes++), { recursive: true })!), ws = join(top, "ws"), root = join(top, "home/.jharness/checkpoints/p/s-1");
    for (const d of [ws, join(top, "outside"), join(top, "home/.jharness/checkpoints/p")]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(join(top, "outside/o"), "outside\n");
    const bus = new EventBus("s-1");
    let said = "";
    bus.subscribe(e => { said += `event ${write({ type: e.type, ...e.body as Fields })}\n`; });
    const cp = new C.Checkpoints(root, ws, bus, () => main(1));
    for (const op of all) {
      let r: string | null;
      try { r = await step(op, ws, top, cp); }
      catch (e) {
        const { message, cause } = e as Error;
        r = `E: ${message}${cause === undefined || !message.startsWith("cannot") ? "" : ": " + (cause as Error).message}`;
      }
      if (r !== null) said += `${op[0] as string} ${r}\n`;
    }
    said += tree(top, top);
    for (let t = 1; t < 5; t++) if (fs.existsSync(join(root, String(t), "manifest.json"))) said += write(JSON.parse(fs.readFileSync(join(root, String(t), "manifest.json"), "utf8"))) + "\n";
    fs.rmSync(top, { recursive: true });
    return said.replaceAll(top, "TOP");
  });
});
await play("scene", 1500, ops);
await play("history", 3000, history);

fs.writeFileSync(join(out, "questions"), questions.join("\n") + "\n");
fs.writeFileSync(join(out, "bun"), answers.join("\n") + "\n");
console.log(`${questions.length} questions`);
