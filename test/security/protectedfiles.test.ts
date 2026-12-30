// Spec 258 (D-318): the user's files of protected files, what a line opens again, and what no line opens.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, readdirSync, readFileSync, statSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import shipped from "../../assets/protected-files.txt" with { type: "text" };
import sums from "../../assets/protected-files-shipped.txt" with { type: "text" };
import { projectFolder } from "../../src/events/sessionlog.ts";
import { policy } from "../../src/process/policy.ts";
import { workspaceHides } from "../../src/process/workspacehides.ts";
import { Pattern } from "../../src/events/glob.ts";
import { atOnce, inSlices } from "../../src/events/slices.ts";
import { DenyList, FIXED } from "../../src/security/denylist.ts";
import { FilePolicy } from "../../src/security/filepolicy.ts";
import * as Protected from "../../src/security/protectedfiles.ts";
import { Workspace } from "../../src/security/workspace.ts";
import { Gen } from "../support/gen.ts";
import { cleanUp, dir, file, temp } from "../support/help.ts";
import { longestWait, spent } from "../support/holds.ts";

afterEach(cleanUp);
const LINUX = process.platform === "linux";
const GLOBS = ["*", "a", "b", "a*", "*b", "a/*", "a/b", "a/**", "**/a", "b/a/*", "?", "ab", "a/*/b", "*/a", "{a,b}/ab", "[!a]*", "a**b", "/a", "./a/b", "/a*", "/b/**", "b/", "**/a/b", "t*", "*/target"];
interface Places { readonly home: string; readonly ws: string; readonly general: string; readonly project: string }
let last: Places;
function places(): Places {
  const t = temp(), home = dir(t, "home"), ws = dir(t, "ws");
  dir(home, ".jharness");
  return last = { home, ws, general: join(home, ".jharness/protected-files"), project: join(home, ".jharness/projects", projectFolder(ws), "protected-files") };
}
/** The project's own file, as a message shows it. */
const own = (p: Places): string => `~/.jharness/projects/${projectFolder(p.ws)}/protected-files`;
const linesOf = (...texts: string[]): readonly Protected.Line[] => {
  const p = places();
  file(p.general, texts[0]);
  if (texts[1] !== undefined) file(p.project, texts[1]);
  return Protected.linesOf(Protected.load(p.home, p.ws));
};
const list = (text: string, deny: string[] = [], project?: string): DenyList => new DenyList(deny, { lines: project === undefined ? linesOf(text) : linesOf(text, project) });
const open = (d: DenyList, ...paths: string[]): void => { for (const p of paths) expect([d.denied(p), d.why(p)], p).toEqual([false, null]); };
const closed = (d: DenyList, ...paths: string[]): void => { for (const p of paths) { expect(d.denied(p), p).toBe(true); expect(d.why(p), p).not.toBeNull(); } };

describe("the shipped list", () => {
  test("opens the three names of example files, and denies what it did", () => {
    const d = new DenyList([]);
    for (const n of [".env.example", ".env.sample", ".env.template"]) open(d, n, "a/b/" + n, n + "/readme.md");
    closed(d, ".env", ".env.local", ".env.example.local", ".env.example/.env", "a/.env/.env.example", "k.pem", "a/k.key", "id_rsa", "id_ecdsa_x", "id_ed25519.pub", ".git/config",
      "sub/.git/.env.example", "s.bodies.jsonl", ".ENV", "K.PEM");
    // On Linux another spelling is another file.
    expect(d.denied(".ENV.EXAMPLE")).toBe(LINUX);
  });
  test("its sum is listed, so that a start of a later version knows it", () => {
    expect(sums.split("\n"), "add it to assets/protected-files-shipped.txt").toContain(new Bun.CryptoHasher("sha256").update(shipped).digest("hex"));
  });
});

describe("which line decides", () => {
  test("the last that matches, the project's after the general ones", () => {
    const text = "*.env\n!dev.env\nsecret-*\n!secret-plan.md\nsecret-plan.*\n";
    const d = list(text);
    open(d, "dev.env", "a/dev.env");
    closed(d, "prod.env", "secret-plan.md", "secret-x");
    const both = list(text, [], "dev.env\n!secret-plan.md\n");
    open(both, "secret-plan.md");
    closed(both, "dev.env", "secret-plan.txt");
  });
  test("no line opens what is fixed or what files.deny names, the user's or a project's", () => {
    const all = "!**\n!*\n!.git\n!.git/**\n!.git/config\n!*.bodies.jsonl\n!mine.txt\n!theirs.txt\n!.env\n", d = new DenyList(["mine.txt", "theirs.txt", ".env"], { lines: linesOf(all), bounded: ["theirs.txt", ".env"] });
    closed(d, ".git", ".git/config", "sub/.git/config", "a.bodies.jsonl", "mine.txt", "theirs.txt", ".env");
    open(d, "k.pem");
    expect([".git/x", "mine.txt", "theirs.txt", ".env"].map(p => d.why(p)!.by)).toEqual(["fixed", "settings", "project", "project"]);
    const { own, projects } = d.apart();
    expect([own.denied("mine.txt"), own.denied("theirs.txt"), projects.denied("theirs.txt"), projects.denied("mine.txt")]).toEqual([true, false, true, false]);
  });
  test("a project that repeats a line takes the exception away, and nothing else", () => {
    const d = new DenyList([".env.*"], { bounded: [".env.*"] });
    closed(d, ".env.example", ".env.x");
    open(new DenyList(["*.pem"], { bounded: ["*.pem"] }), ".env.example");
  });
  test("nothing opens in a folder that is denied as a whole", () => {
    const d = list("vault\nkeys/*\n!vault/readme.md\n!keys/readme.md\n!readme.md\n");
    closed(d, "vault/readme.md", "a/vault/readme.md", "keys/x");
    open(d, "keys/readme.md", "readme.md");
  });
  test("a line that was taken out protects nothing any more", () => {
    const d = list(".env\n");
    open(d, "k.pem", ".env.local", "id_rsa");
    closed(d, ".env");
  });
  test("an exception matches as written only", () => {
    const d = list("*.x\n!a/b.x\n!docs/**\n!Keep.x\n!/top.x\n!./dot.x\n!folder.x/\n");
    open(d, "a/b.x", "docs/c.x", "docs/d/e.x", "Keep.x");
    closed(d, "z/a/b.x", "z/docs/c.x", "folder.x", "b.x");
    expect(d.denied("keep.x")).toBe(LINUX);
  });
  test("a path of thousands of folders is asked about by the lines that name something in it alone", () => {
    const d = new DenyList([]), path = "a/".repeat(2000), t = performance.now();
    for (let i = 0; i < 30; i++) expect([d.denied(path + "x.key"), d.why(path + "x.key")!.by]).toEqual([true, "line"]);
    expect(d.denied(path + ".env.example")).toBe(false);
    expect(performance.now() - t).toBeLessThan(3000);
  });
  test("a slash at the start of an exception says from the top, as in a line that protects", () => {
    const d = list(".env\nsecrets\n*.x\n!/.env\n!/secrets/a\n!./dot.x\n!/Top.x\n!/in/b.x\n!/docs/**\n!/\n");
    open(d, ".env", ".env/cfg", "dot.x", "Top.x", "in/b.x", "docs/c.x");
    closed(d, "a/.env", ".env/.env", "a/dot.x", "a/Top.x", "a/in/b.x", "a/docs/c.x", "secrets/a", "c.x");
    expect(d.denied("top.x")).toBe(LINUX);
    // Of a mount, whose paths count from its own top, the same; an absolute path has none.
    expect([d.denied("/.env"), d.denied("/a/.env")]).toEqual([true, true]);
    open(list("secrets\n!/secrets\n/secrets/*\n!/secrets/a\n"), "secrets", "secrets/a");
    closed(list("secrets\n!/secrets\n/secrets/*\n!/secrets/a\n"), "secrets/b", "app/secrets", "app/secrets/a");
  });
  test("a path that isn't a plain one gets no exception", () => {
    const d = new DenyList([]);
    for (const p of ["a/../.env.example", "./.env.example", "a//.env.example", ".env.example/..", ".env.example\0", ".env.example\ud800"]) expect(d.denied(p), JSON.stringify(p)).toBe(true);
  });
});

test("a definition and a link in a denied folder ask each line with the exceptions behind it, not those before", () => {
  const names = (d: DenyList, path: string, inWorkspace = true): boolean => atOnce(d.namesEntry(".jharness/commands", path, inWorkspace)), first = list("!deploy.md\ndeploy*\n"), after = list("deploy*\n!deploy.md\n");
  expect([names(first, "deploy.md"), names(first, "deploy.md", false), names(after, "deploy.md"), names(after, "deploy.md", false), names(after, "deploy2.md")]).toEqual([true, true, false, false, true]);
  // A path in the folder of its kind counts by itself, in a project too.
  expect([names(list("sub/x.md\n"), "sub/x.md"), names(list("sub/x.md\n"), "sub/x.md", false)]).toEqual([true, true]);
  expect([first, after].map(d => DenyList.byItself(d.each(), "vault/deploy.md"))).toEqual([true, false]);
});
test("the user's own globs and lines take none of the steps that a project's may take", () => {
  const slow = "a/{?,*}*z", path = "a/" + "b".repeat(200_000), asked = (deny: string[], bounded: string[], text = "x\n"): boolean => new DenyList(deny, { lines: linesOf(text), bounded }).denied(path);
  // Past its steps a project's glob counts as one that denies.
  expect([asked([slow], [slow]), asked([slow, "*.log"], ["*.log"]), asked(["*.log"], ["*.log"], slow + "\n")]).toEqual([true, false, false]);
});

test("each line by itself takes little of a list of a thousand", async () => {
  const lines = linesOf(Array.from({ length: 1000 }, (_, i) => i % 5 === 0 ? `!keep${i}/x${i}.md` : i % 2 ? `dir${i}/**` : `*secret${i}*`).join("\n") + "\n"), d = new DenyList([], { lines }),
    used = (): number => { Bun.gc(true); return process.memoryUsage().rss; }, before = used(), p = places();
  // A denied link in a denied folder, for which the walk asks each line.
  for (let i = 1; i < 20; i += 2) { file(join(p.ws, `out/${i}.txt`)); dir(p.ws, `dir${i}`); symlinkSync(`../out/${i}.txt`, join(p.ws, `dir${i}/asecret2`)); }
  const { longest } = await longestWait(async () => { await inSlices(workspaceHides(policy(p.ws, p.home, [], { deny: d }), [], [], [])); });
  expect(used() - before).toBeLessThan(100 << 20);
  expect(longest).toBeLessThan(400);
  const t = performance.now();
  expect([new DenyList([], { lines }).deniedByEither("dir1/x", ".jharness/skills/s/dir1/x"), d.deniedByEither("keep0/x0.md", ".jharness/skills/s/keep0/x0.md")]).toEqual([true, false]);
  expect(performance.now() - t).toBeLessThan(250);
}, 60_000);
test("a list of a thousand lines answers as fast for what they protect and exceptions don't touch", () => {
  const lines = linesOf(Array.from({ length: 1000 }, (_, i) => i % 5 === 0 ? `!no${i}/x${i}.md` : `*a${"?".repeat(i % 7)}*b*{c,z${i}}*`).join("\n") + "\n"), d = new DenyList([], { lines }), name = "axxxxxxxbxc";
  expect(spent(() => { for (let i = 0; i < 2000; i++) expect(d.denied(name + i)).toBe(true); })).toBeLessThan(1000);
  // Each line with the exceptions behind it, four times: the exceptions are compiled once for all.
  expect(spent(() => { for (let i = 0; i < 3; i++) expect(DenyList.byItself(d.each(), `${name}/${name}`)).toBe(false); })).toBeLessThan(3000);
}, 60_000);
test("a line with choices names an entry only by one that doesn't name the whole folder", () => {
  const names = (text: string): boolean => atOnce(list(text).namesEntry(".jharness/commands", "deploy.md", true));
  expect([".jharness/commands/*\n", ".jharness/{commands,skills}/**\n", ".jharness/commands/{*,x}\n"].map(names)).toEqual([false, false, false]);
  expect([".jharness/{commands/*/*,commands/deploy.md}\n", ".jharness/commands/{*,x}\ndeploy*\n"].map(names)).toEqual([true, true]);
});
test("what is asked in other ways asks no more globs, and a list that keeps case is asked with case kept", () => {
  const d = new DenyList(["x"], { builtIn: false, lines: linesOf("vault\n") });
  for (const other of [d.caseKept(), d.asWritten()]) expect([other.denied("x"), other.denied("vault"), other.denied(".git"), other.denied("a.bodies.jsonl")]).toEqual([true, true, false, false]);
  expect(["x", "vault", "VAULT", ".git", "a.bodies.jsonl"].map(p => DenyList.byItself(d.each(), p))).toEqual([true, true, true, false, false]);
  expect(["x", "vault", "VAULT"].map(p => DenyList.byItself(d.caseKept().each(), p))).toEqual([true, true, false]);
});
test("a definition is asked about by its path in its folder and in the workspace, where an exception may open it", () => {
  const at = ".jharness/commands/", either = (text: string, path: string): boolean => list(text).deniedByEither(path, at + path);
  expect(either(at + "x.md\n", "x.md"), "by the path in the workspace").toBe(true);
  expect(either("/x.md\n", "x.md"), "by the path in the folder").toBe(true);
  expect(either("y.md\n", "x.md"), "by neither").toBe(false);
  expect(either(`deploy*\n!${at}deploy.md\n`, "deploy.md"), "opened by the path in the workspace").toBe(false);
  expect(either(`deploy*\n!${at}deploy.md\n/deploy.md\n`, "deploy.md"), "and protected again by the other").toBe(true);
});
test("rg is told of no line that an exception behind it may touch, whatever case or marks they are written in", () => {
  const told = (text: string): string[] => list(text).ripgrepGlobs().filter(g => !FIXED.includes(g));
  for (const text of ["secret*\n!SECRET.md\n", "SECRET*\n!secret.md\n", "[!A]*\n!a.md\n", "{x/a,b}\n!b\n", "a**b\n!a/x/b\n", "*\n!b\n"]) expect(told(text), text).toEqual([]);
  for (const [text, globs] of [["{a,b}\n", ["{a,b}"]], ["a**b\n", ["a**b"]], ["other\n!b\n", ["other"]], ["!b\nb*\n", ["b*"]]] as const) expect(told(text), text).toEqual([...globs]);
});
test("why a path is denied says whether a folder above it is, and nothing of a path that no file has", () => {
  const d = new DenyList([]);
  expect(["a/.env", ".env/x", "a/.env/b/c"].map(p => (d.why(p) as { folder: boolean }).folder)).toEqual([false, true, true]);
  for (const p of ["\0.pem", "\ud800.pem"]) expect([d.denied(p), d.why(p)], JSON.stringify(p)).toEqual([true, null]);
  // Read as on Windows this names nothing, so only the name as it is counts.
  open(list("**\n!*\n"), "\\", "\\.");
});
test("a line that several lists have is read by each in its own way", () => {
  const d = list("b/*\n!b/a.md\nB/A.md\n");
  // Told apart by case, the last line is about another file.
  for (let i = 0; i < 2; i++) expect([d.denied("b/a.md"), d.caseKept().denied("b/a.md"), d.caseKept().denied("b/c.md")]).toEqual([true, false, true]);
});
test("what a project's globs say is asked once, whatever the lines are", () => {
  const theirs = ["a/{?,*}*z", "{x,y}*q/**"], asked = (lines: readonly Protected.Line[], ask: (d: DenyList) => unknown): number => {
    const d = new DenyList(theirs, { lines, bounded: theirs }), matches = spyOn(Pattern.prototype, "matches");
    try { ask(d); return matches.mock.contexts.filter(p => (p as { bounded?: boolean }).bounded).length; }
    finally { matches.mockRestore(); }
  };
  for (const path of ["a/x.txt", ".env.local", ".env.example", "a/k.pem", "b/.env.example/c", "a/xyz"])
    for (const ask of [(d: DenyList) => d.denied(path), (d: DenyList) => d.deniedEntry(path), (d: DenyList) => d.inBuildFolder("target/" + path, () => true)])
      expect(asked(Protected.SHIPPED, ask), path).toBe(asked([], ask));
});
test("a name with a backslash is denied where any reading of it is, for calls and for a walk alike", () => {
  const d = list("secrets/**\n!*.md\n");
  closed(d, "secrets\\x.md", "a/secrets\\x.md");
  open(d, "x.md", "a\\x.md");
  expect([d.deniedEntry("secrets\\x.md"), d.deniedEntry("a\\x.md")]).toEqual([true, false]);
  const g = new Gen(453), names = ["a", "B", "b", "ab", "a\\b", "b\\a", "\\a", "a\\", "a\\\\b", "c"], globs = [...GLOBS, "a\\\\b", "**/*", "**", "\\a"];
  let differ = 0;
  for (let round = 0; round < 1500; round++) {
    const lines = Array.from({ length: 1 + g.below(5) }, (_, i) => ({ glob: g.of(globs), opens: g.below(2) === 0, file: "f", at: i + 1 })), hard = g.below(3) === 0 ? [g.of(globs)] : [],
      l = new DenyList(hard, { builtIn: false, lines, bounded: g.below(2) === 0 ? hard : [] }), { own, projects } = l.apart(), told = l.ripgrepGlobs().map(x => new DenyList([x], { builtIn: false }));
    for (let n = 0; n < 8; n++) {
      const parts = Array.from({ length: 1 + g.below(4) }, () => g.of(names)), path = parts.join("/"), is = l.denied(path), what = JSON.stringify([lines.map(x => (x.opens ? "!" : "") + x.glob), hard, path]);
      expect(parts.some((_, i) => l.deniedEntry(parts.slice(0, i + 1).join("/"))), "walk " + what).toBe(is);
      expect(l.why(path) !== null, "why " + what).toBe(is);
      expect(own.denied(path) || projects.denied(path), "apart " + what).toBe(is);
      expect(l.deniedInWorkspace(path, () => false), "workspace " + what).toBe(is);
      if (!is) expect(told.some(x => x.denied(path)), "rg " + what).toBe(false);
      const plain = path.replaceAll("\\", "/").replace(/^\/+/, "");
      if (path.includes("\\") && l.denied(plain)) { expect(is, "as on Windows " + what).toBe(true); differ++; }
    }
  }
  expect(differ).toBeGreaterThan(500);
}, 60_000);
test("a file has a thousand globs at most, and as many hold nobody up", () => {
  const text = (n: number): string => Array.from({ length: n }, (_, i) => i % 5 === 0 ? `!keep${i}/x${i}.md` : i % 2 ? `dir${i}/**` : `*secret${i}*`).join("\n") + "\n", p = places();
  file(p.general, "# one more line\n\n" + text(1001));
  expect(() => Protected.load(p.home, p.ws)).toThrow(`${p.general}: line 1003: a file may have at most 1000 globs`);
  file(p.general, text(1000));
  file(p.project, text(1000));
  const lines = Protected.linesOf(Protected.load(p.home, p.ws)), t = performance.now(), d = new DenyList([], { lines });
  expect(d.ripgrepGlobs().length).toBeGreaterThan(100);
  expect([d.denied("dir1/x"), d.denied("a/bsecret998b"), d.denied("keep0/x0.md")]).toEqual([true, true, false]);
  expect(performance.now() - t).toBeLessThan(1000);
});

const regex = (glob: string): string => "^" + glob.replace(/\*\*|[*?{},]|\[!a\]/g, m => ({ "**": "[^]*", "*": "[^/]*", "?": "[^/]", "{": "(?:", "}": ")", ",": "|", "[!a]": LINUX ? "[^a/]" : "[^aA/]" })[m]!) + "$";
/** An exception as its text says, without the list's own patterns. */
function written(glob: string, path: string): boolean {
  const re = new RegExp(regex(glob));
  if (/\/$/.test(glob)) return false;
  // The top is said by a '/' of its own, and then the whole path counts.
  if (/^\.?\//.test(glob)) return path !== "" && new RegExp(regex(glob.replace(/^\.?\//, ""))).test(path);
  return re.test(glob.includes("/") ? path : path.slice(path.lastIndexOf("/") + 1));
}
test("the answers are those of a plain model of what decides", () => {
  const g = new Gen(258);
  let opened = 0;
  for (let round = 0; round < 1000; round++) {
    const lines = Array.from({ length: 1 + g.below(5) }, (_, i) => ({ glob: g.of(GLOBS), opens: g.below(2) === 0, file: "f", at: i + 1 })), hard = g.below(3) === 0 ? [g.of(GLOBS)] : [], bounded = g.below(2) === 0 ? hard : [],
      d = new DenyList(hard, { builtIn: false, lines, bounded }), one = (glob: string): DenyList => new DenyList([glob], { builtIn: false }), { own, projects } = d.apart(),
      singles = lines.map(l => one(l.glob)), always = hard.map(one), told = d.ripgrepGlobs().map(one);
    const entry = (p: string): boolean => always.some(x => x.deniedEntry(p)) || lines.findLast((l, i) => l.opens ? written(l.glob, p) : singles[i]!.deniedEntry(p))?.opens === false;
    for (let n = 0; n < 8; n++) {
      const parts = Array.from({ length: 1 + g.below(4) }, () => g.of(["a", "b", "ab", "c", "target"])), path = parts.join("/"), prefixes = parts.map((_, i) => parts.slice(0, i + 1).join("/")), is = prefixes.some(entry),
        what = `${JSON.stringify(lines.map(l => (l.opens ? "!" : "") + l.glob))} + ${hard.join()}: ${path}`;
      expect(d.denied(path), what).toBe(is);
      expect(d.deniedInWorkspace(path, () => false), what).toBe(is);
      // What a real build folder holds is as open as the folder.
      const at = parts.indexOf("target"), above = prefixes.slice(0, at + 1).some(entry);
      expect(d.deniedInWorkspace(path, () => true), "build folder " + what).toBe(at >= 0 && at < parts.length - 1 ? above : is);
      expect(d.inBuildFolder(path, () => true), "in a build folder " + what).toBe(at >= 0 && !above);
      expect(own.denied(path) || projects.denied(path), "apart " + what).toBe(is);
      expect(d.deniedEntry(path), "entry " + what).toBe(entry(path));
      expect(d.why(path) !== null, "why " + what).toBe(is);
      const without = new DenyList(hard, { builtIn: false, lines: lines.filter(l => !l.opens) }).denied(path);
      expect(d.opens(path), "opens " + what).toBe(without && !is);
      if (without && !is) opened++;
      // rg gets no glob that leaves out what is open.
      if (!is) expect(told.some(x => x.denied(path)), "rg " + what).toBe(false);
    }
  }
  expect(opened).toBeGreaterThan(200);
}, 60_000);
test("rg is still told all that no exception touches", () => {
  expect(new DenyList(["x"]).ripgrepGlobs()).toEqual([".env", "*.pem", "*.key", "id_rsa*", "id_ecdsa*", "id_ed25519*", ...FIXED, "x"]);
});

describe("reading the files", () => {
  const load = (p: Places): Protected.Protected => Protected.load(p.home, p.ws);
  const refuses = (p: Places, at: string, text: string, says: string | RegExp): void => { file(at, text); expect(() => load(p), text).toThrow(says); };
  test("comments, blank lines and spaces around a line don't count", () => {
    expect(linesOf("\ufeff# a\r\n\r\n  *.pem \t\r\n! x.pem\n\\#y\n\\!z\n").map(l => [l.glob, l.opens, l.at])).toEqual([["*.pem", false, 3], ["x.pem", true, 4], ["\\#y", false, 5], ["\\!z", false, 6]]);
    closed(list("\\#y\n\\!z\n"), "#y", "!z");
  });
  test("an invalid line names file, line and glob", () => {
    const p = places();
    refuses(p, p.general, "*.pem\n{a,b\n", `${p.general}: line 2: "{a,b" is not a valid glob: `);
    refuses(p, p.general, "*.pem\n![z\n", `${p.general}: line 2: "[z" is not a valid glob: `);
    refuses(p, p.general, "!\n", `${p.general}: line 1: "!" names nothing to open`);
    refuses(p, p.general, "*.pem # keys\n", `${p.general}: line 1: "*.pem # keys" has a comment behind the glob`);
    refuses(p, p.general, "a\0b\n", `${p.general}: line 1: glob contains a NUL character`);
    file(p.general, "*.pem\n");
    refuses(p, p.project, "x\n[z\n", `${p.project}: line 2: "[z" is not a valid glob: `);
  });
  test("a file that others can write, or that isn't a plain one, stops the start", () => {
    const p = places();
    file(p.general, "*.pem\n");
    chmodSync(p.general, 0o666);
    expect(() => load(p)).toThrow(`${p.general}: others can write it or its folder`);
    chmodSync(p.general, 0o600);
    chmodSync(join(p.home, ".jharness"), 0o777);
    expect(() => load(p)).toThrow("others can write it or its folder");
    // What JHarness shipped protects no less than having no file.
    file(p.general, shipped);
    expect(Protected.linesOf(load(p))).toEqual(Protected.SHIPPED);
    chmodSync(join(p.home, ".jharness"), 0o700);
    const other = places();
    dir(other.general);
    expect(() => load(other)).toThrow(`cannot read ${other.general}: Is a directory`);
    dir(p.project);
    expect(() => load(p)).toThrow(`cannot read ${p.project}`);
  });
  test("a link counts for the file it leads to, with that one's folder", () => {
    const p = places(), dotfiles = dir(p.home, "dotfiles");
    file(join(dotfiles, "list"), "*.mine\n");
    symlinkSync(join(dotfiles, "list"), p.general);
    expect(Protected.linesOf(load(p)).map(l => l.glob)).toEqual(["*.mine"]);
    chmodSync(dotfiles, 0o777);
    expect(() => load(p)).toThrow("others can write it or its folder");
  });
  test("a file in the repository counts for nothing", () => {
    const p = places();
    file(join(p.ws, ".jharness/protected-files"), "!.env\n");
    file(join(p.ws, "protected-files"), "!.env\n");
    expect(Protected.linesOf(load(p))).toEqual(Protected.SHIPPED);
  });
  test("a reload's line counts the patterns of both, and gives the project's path in any case", () => {
    const p = places(), shown = `~/.jharness/projects/${projectFolder(p.ws)}/protected-files`;
    expect(load(p)).toEqual({ general: { shown: "~/.jharness/protected-files", there: false, edited: false, lines: Protected.SHIPPED }, project: { shown, there: false, edited: false, lines: [] } });
    expect(Protected.summary(load(p))).toBe(`Protected files: 10 patterns (3 with "!") that JHarness ships, as ~/.jharness/protected-files isn't there; for this project alone none, as ${shown} isn't there.`);
    file(p.general, "a\n");
    file(p.project, "b\n!c\n");
    expect(Protected.summary(load(p))).toBe(`Protected files: 1 pattern from ~/.jharness/protected-files; 2 patterns (1 with "!") from ${shown}.`);
    expect(Protected.counts(load(p))).toEqual({ path: "~/.jharness/protected-files", found: true, patterns: 1, opens: 0, projectPath: shown, projectFound: true, projectPatterns: 2, projectOpens: 1 });
  });
});

describe("the shipped file in the user's folder", () => {
  const prepare = (p: Places, deny: string[] = [], known?: (t: string) => boolean): string[] => Protected.prepare(p.home, Protected.load(p.home, p.ws, known), deny);
  test("a start writes it where there is none, for the user alone", () => {
    const p = places();
    expect(prepare(p)).toEqual([]);
    expect(readFileSync(p.general, "utf8")).toBe(shipped);
    expect(statSync(p.general).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(p.home, ".jharness"))).toEqual(["protected-files"]);
    expect(prepare(p)).toEqual([]);
  });
  test("nothing is written over a link, nor in a home that can't be written", () => {
    const p = places();
    symlinkSync(join(p.home, "gone"), p.general);
    expect(prepare(p)).toEqual([]);
    expect(existsSync(p.general)).toBe(false);
    const q = places();
    chmodSync(join(q.home, ".jharness"), 0o500);
    try { expect(prepare(q)).toEqual([]); }
    finally { chmodSync(join(q.home, ".jharness"), 0o700); }
  });
  test("one that nobody edited becomes this version's, and counts as that before", () => {
    const p = places(), old = "# old\n.env\n", known = (t: string): boolean => t === old || t === shipped;
    file(p.general, old);
    expect(Protected.linesOf(Protected.load(p.home, p.ws, known))).toEqual(Protected.SHIPPED);
    const [says, ...more] = prepare(p, [], known);
    expect(says).toStartWith("Updated ~/.jharness/protected-files to the one this JHarness ships (new: .env.*, !.env.example,");
    expect(more).toEqual([]);
    expect(readFileSync(p.general, "utf8")).toBe(shipped);
    expect(prepare(p, [], known)).toEqual([]);
    // Behind a link it is a dotfile manager's.
    const q = places(), theirs = file(join(q.home, "dotfiles/list"), old);
    symlinkSync(theirs, q.general);
    expect(prepare(q, [], known)).toEqual([]);
    expect([readFileSync(theirs, "utf8"), lstatSync(q.general).isSymbolicLink()]).toEqual([old, true]);
  });
  test("an edited one stays, and what it lacks is told once for its text", () => {
    const p = places(), edited = shipped.replace("*.pem\n", "").replace("id_rsa*\n", "");
    file(p.general, edited);
    expect(prepare(p)).toEqual(["~/.jharness/protected-files lacks lines that JHarness ships: *.pem, id_rsa*. What only they name isn't protected."]);
    expect(prepare(p)).toEqual([]);
    file(p.general, edited + "mine\n");
    expect(prepare(p, ["id_rsa*"])).toEqual(["~/.jharness/protected-files lacks a line that JHarness ships: *.pem. What only it names isn't protected."]);
    expect(readFileSync(p.general, "utf8")).toBe(edited + "mine\n");
    file(p.general, shipped + "mine\n");
    expect(prepare(p)).toEqual([]);
  });
});

describe("an exception that can open nothing", () => {
  const says = (general: string | null, deny: string[] = [], project: string | null = null, theirs: string[] = []): string[] => {
    const p = places();
    if (general !== null) file(p.general, general);
    if (project !== null) file(p.project, project);
    const files = Protected.load(p.home, p.ws);
    return Protected.idle(files, new DenyList([...deny, ...theirs], { lines: Protected.linesOf(files), bounded: theirs }));
  };
  test("is told, with the reason", () => {
    const at = (n: number, glob: string, why: string): string => `!${glob} (line ${n} of ~/.jharness/protected-files) opens nothing: ${why}`,
      part = (folder: string, ...told: string[]): string => `the folder ${folder} is protected as a whole. To open that part alone in this project, put these lines into ${own(last)}, in the place of this one: ${told.join(" then ")}`;
    const told = says("vault\nkeys/*\n!vault/a.md\n!keys/a.md\n!a/b.md\n!/x/vault/in/a.*\n!x/vault/**\n!./x/vault/*/a\n");
    expect(told).toEqual([
      at(3, "vault/a.md", part("vault", "!/vault", "/vault/*", "!/vault/a.md")),
      at(6, "/x/vault/in/a.*", part("x/vault", "!/x/vault", "/x/vault/*", "!/x/vault/in", "/x/vault/in/*", "!/x/vault/in/a.*")),
      ...[[7, "x/vault/**"], [8, "./x/vault/*/a"]].map(([n, glob]) => at(n as number, glob as string,
        `the folder x/vault is protected as a whole. To open all of it in this project, but what other lines protect, put this line into ${own(last)}: !/x/vault`)),
    ]);
    // A line of the project's own file has to come first there.
    expect(says(null, [], "x\nvault\n!vault/a\n!vault/**\n")).toEqual([
      `!vault/a (line 3 of ${own(last)}) opens nothing: the folder vault is protected as a whole. To open that part alone, put these lines below the one that protects it, in the place of this one: !/vault then /vault/* then !/vault/a`,
      `!vault/** (line 4 of ${own(last)}) opens nothing: the folder vault is protected as a whole. To open all of it, but what other lines protect, put this line below the one that protects it: !/vault`]);
    for (const x of ["!x/", "!/", "!/x/"]) expect(says(`x\n${x}\n`).join(), x).toContain("no path ends with");
    expect(says("x\n!/x\n!./x\n")).toEqual([]);
    // Only what comes before the first star or the like is looked at.
    expect(says(".env.*\n!.env.example\nx\n!x\n!?/y\n*\n!*/y\n!*\n!.env.example\n!x\n")).toEqual([]);
  });
  test("for a folder alone is told where a line protects each file in it by itself, unless another opens one", () => {
    const by = (glob: string, at: number, line: number): string => `!${glob} (line ${at} of ~/.jharness/protected-files) opens nothing: line ${line} of ~/.jharness/protected-files protects each file in that folder by itself. One opens with a line of its own beside this one, such as !/vault/a.`;
    expect(says("vault/**\n!/vault\n")).toEqual([by("/vault", 2, 1)]);
    expect(says("*.x\nvault/**\n!vault\n")).toEqual([by("vault", 3, 2)]);
    // This one names the files of the folder at the top only through it, so the exception opens them.
    expect([says("**/vault/**\n!vault\n"), list("**/vault/**\n!vault\n").denied("vault/a")]).toEqual([[], false]);
    // A line like "*" protects a file as it does a folder, so what such an exception is for can't be told.
    for (const text of ["vault/**\n!/vault\n!/vault/b\n", "vault/**\n!/vault\n!readme.md\n", "vault/**\n!/vault\n!/vault/*\n", "vault\n!/vault\n", "*\n!/vault\n", "*\n!a.md\n", "vault/*\n!/vault\n"]) expect(says(text), text).toEqual([]);
    expect(says("vault/**\n!/vault/*/a\n")).toEqual(["!/vault/*/a (line 2 of ~/.jharness/protected-files) opens nothing: the folder vault is protected, and each file in it by itself. One opens only with a line for each protected folder down to it"
      + ` and one for itself, such as !/vault then !/vault/a. In this project alone they go into ${own(last)}.`]);
  });
  test("names who protects it where no line can open it, a folder too", () => {
    const why = (x: string, deny: string[] = [], theirs: string[] = []): string => says(`!${x}\n`, deny, null, theirs).join().replace(/^.*opens nothing: /, "");
    expect([why(".git"), why("/.git")]).toEqual(Array(2).fill("JHarness always protects .git."));
    expect(why(".git/hooks/pre-commit")).toBe("JHarness always protects the folder .git.");
    expect(why("x.md", ["*.md"])).toBe("files.deny in ~/.jharness/settings.json names it.");
    expect(why("secret/a.md", ["secret"])).toBe("files.deny in ~/.jharness/settings.json names the folder secret.");
    expect(why("secret/a.md", [], ["secret"])).toBe("files.deny in the project's .jharness/settings.json names the folder secret.");
  });
  test("is told when it stands above the line that protects its file, in the same file", () => {
    expect(says("!a.pem\n!/conf/b.pem\n!*.x\n*.pem\n*.x\n")).toEqual([[1, "a.pem"], [2, "/conf/b.pem"]].map(([at, glob]) =>
      `!${glob} (line ${at} of ~/.jharness/protected-files) opens nothing: line 4 protects it again, and the last line that matches decides. Put it below that line.`));
    // A project's file is there to say something else than the general one.
    expect(says("*.pem\n!a.pem\n", [], "a.pem\n")).toEqual([]);
  });
  test("is told of lines that the user wrote only, not of the shipped ones", () => {
    expect([says(null, [], null, [".env*"]), says(shipped, [], null, [".env*"])]).toEqual([[], []]);
    expect(says(null, [".env*"], "!.env.example\n")).toEqual([`!.env.example (line 1 of ~/.jharness/projects/${projectFolder(last.ws)}/protected-files) opens nothing: files.deny in ~/.jharness/settings.json names it.`]);
  });
});

describe("the way to open a folder", () => {
  const SHUT = ["each/x", ".env.local", "app/.env", "app/py/.env", "app/secrets/x", "app/secrets", "py/.env.local"], user = shipped + "secrets\neach/**\n";
  test("is one line for it, and opens nothing else", () => {
    for (const [folder, others] of [["py/.env", [".env", "secrets/x", "secrets"]], [".env", ["py/.env", "secrets/x"]], ["secrets", [".env", "py/.env"]]] as const) {
      const d = list(user + `!/${folder}\n`);
      open(d, folder, folder + "/cfg", folder + "/in/x");
      closed(d, ...SHUT, ...others, `${folder}/k.pem`, `${folder}/.env`, `${folder}/in/k.pem`, `${folder}/secrets/x`);
    }
  });
  test("is told in words that hold when they are followed one by one", () => {
    for (const [exception, opened, shut] of [["py/.env/cfg", ["py/.env/cfg"], ["py/.env/x", "py/.env/in/x", ".env", "secrets/x"]], ["py/.env/in/x", ["py/.env/in/x"], ["py/.env/cfg", "py/.env/in/y", ".env", "secrets/x"]],
      ["secrets/a.*", ["secrets/a.md"], ["secrets/x", ".env", "py/.env/cfg"]], ["/.env/cfg", [".env/cfg"], [".env/x", "py/.env/cfg", "secrets/x"]], ["secrets/**", ["secrets/x", "secrets/in/x"], ["secrets/k.pem", ".env"]], ["each/one.md", ["each/one.md"], ["each/two.md", "a/each/one.md"]]] as const) {
      const p = places(), now = (ws = p.ws): { readonly files: Protected.Protected; readonly d: DenyList } => { const files = Protected.load(p.home, ws); return { files, d: new DenyList([], { lines: Protected.linesOf(files) }) }; },
        idle = (text: string): string[] => { file(p.general, text); const { files, d } = now(); return Protected.idle(files, d); };
      const [says, ...more] = idle(user + `!${exception}\n`), told = says!.slice(says!.lastIndexOf(": ") + 2).split(" then ").join("\n");
      expect(says).toContain(`into ${own(p)}`);
      file(p.project, told + "\n");
      expect([more, idle(user)], exception).toEqual([[], []]);
      open(now().d, ...opened);
      closed(now().d, ...SHUT, ...shut);
      // Another project of the same user has none of it.
      closed(now(dir(p.home, "other")).d, ...SHUT, ...shut, ...opened);
    }
  });
  test("is what the guide and the shipped file say, and neither tells anybody to change a line that protects", () => {
    const guide = readFileSync(join(import.meta.dir, "../../docs/user-guide.md"), "utf8"), section = guide.slice(guide.indexOf("- **Protected files.**"), guide.indexOf("- **The deny list**"));
    for (const text of [section, shipped]) {
      for (const line of ["!/secrets", "/secrets/*", "!/secrets/a"]) expect(text).toContain(line);
      expect(text).not.toMatch(/instead of|behind the name|write `vault/);
      expect(text).toContain("projects/PROJECT/protected-files");
      expect(section).toContain("mounted folder");
      expect(section).toContain("`secrets/**`");
      expect(text).toMatch(/counts? (?:in|for) (?:all projects|every project)/);
    }
    const d = list(user + "!/secrets\n/secrets/*\n!/secrets/a\n");
    open(d, "secrets/a");
    closed(d, ...SHUT, "secrets/x", ".env");
  });
});

test("calls ask about the path as given and where it really is", () => {
  const p = places(), files = new FilePolicy(new Workspace(p.ws), { home: p.home }), can = (path: string, how: "read" | "write" = "read"): string => { try { files[how](path); return "yes"; } catch (e) { return (e as Error).message; } };
  file(join(p.ws, ".env"), "s\n");
  file(join(p.ws, "a/.env.example"), "e\n");
  symlinkSync(".env", join(p.ws, ".env.sample"));
  symlinkSync("a/.env.example", join(p.ws, "pub.pem"));
  expect([can("a/.env.example"), can("a/.env.example", "write"), can("b/.env.template", "write"), can(join(p.ws, "a/.env.example"))]).toEqual(["yes", "yes", "yes", "yes"]);
  for (const f of [".env.sample", "pub.pem"]) for (const how of ["read", "write"] as const) expect(can(f, how), f).toBe(`${f} is on the deny list (secrets, keys and .git internals are off limits); only the user can open it, and JHarness tells them how`);
  expect(can(".git/config")).toBe(".git/config is on the deny list (secrets, keys and .git internals are off limits)");
  expect([".env.sample", "a/.env.example", ".env"].map(f => files.hidden(f))).toEqual([true, false, true]);
});

test("lines that open everything leave JHarness's folder and the home's credential files closed", () => {
  const p = places(), files = new FilePolicy(new Workspace(p.home), { home: p.home, list: new DenyList([], { lines: linesOf("!**\n!*\n!/.ssh\n!/.jharness\n!/.git\n!/.aws\n!/.git/config\n!.ssh/**\n!.jharness/**\n!.jharness/secrets\n!.aws/credentials\n") }) });
  for (const f of [".ssh/id_rsa", ".aws/credentials", ".jharness/secrets", ".jharness/protected-files", ".git/config", "s.bodies.jsonl", ".env", "k.pem"]) file(join(p.home, f), "s\n");
  for (const f of [".ssh/id_rsa", ".aws/credentials", ".jharness/secrets", ".jharness/protected-files", ".git/config", "s.bodies.jsonl"]) {
    expect(files.hidden(f), f).toBeTrue();
    for (const how of ["read", "write", "stage", "delete"] as const) expect(() => files[how](f), `${how} ${f}`).toThrow();
  }
  for (const f of [".env", "k.pem"]) expect(files.hidden(f), f).toBeFalse();
});
