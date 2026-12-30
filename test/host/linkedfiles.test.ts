// Spec 254 (D-257): what a deny-listed link leads to is hidden from every call of the api, both searches and git's output, as the link is.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, renameSync } from "node:fs";
import * as Timeouts from "../../src/config/timeouts.ts";
import { search as makeSearch } from "../../src/process/search.ts";
import { WalkSearch } from "../../src/process/walksearch.ts";
import { LinkedFiles } from "../../src/security/linkedfiles.ts";
import { isThere, text } from "../support/files.ts";
import { Fixture } from "../support/fixture.ts";
import { sh } from "../support/git.ts";
import { cleanUp, link } from "../support/help.ts";

setDefaultTimeout(60_000);
const SAYS = /is hidden from the agent and from every process/;
/** What each hidden file holds, so that any answer with it in is seen. */
const SECRET = "MARKER-SECRET", FILES = ["cfg/dev.txt", "keysdir/in/a.txt"], NAMES = /dev\.txt|keysdir|a\.txt/;
let fx: Fixture, linked: LinkedFiles;
const commit = (n: number): void => {
  for (const f of FILES) fx.write(f, `${SECRET} ${n}\n`);
  fx.write("cfg/other.txt", `VISIBLE MARKER ${n}\n`);
  sh(fx.root, "add", "-A", "-f");
  sh(fx.root, "commit", "-q", "--no-verify", "-m", "commit " + n);
};
beforeEach(async () => {
  fx = await Fixture.create({ policy: { linked: linked = new LinkedFiles() } });
  commit(1);
  link(fx.path("pub.txt"), "cfg/dev.txt");
  link(fx.path("lnk"), "keysdir");
  commit(2);
  linked.add(fx.path("cfg/dev.txt"), ".env");
  linked.add(fx.path("keysdir"), "x.key");
});
afterEach(() => { fx.close(); cleanUp(); });
const git = (r: string): string => `JSON.stringify(api.git(${r}))`;

test("every call that names one is refused, and nothing changes", async () => {
  const named = [...FILES, "./cfg/../cfg/dev.txt", "CFG/dev.txt", fx.path("cfg/dev.txt"), "pub.txt", "lnk/in/a.txt"];
  for (const r of await fx.each([
    ...named.flatMap(p => [`api.readFile('${p}')`, `api.readBytes('${p}')`, `api.stat('${p}')`, `api.writeFile('${p}', 'x')`, `api.editFile('${p}', 'MARKER', 'X')`,
      `api.deleteFile('${p}')`, `api.moveFile('${p}', 'stolen.txt')`, `api.moveFile('src/App.java', '${p}')`,
      ...["add", "restore", "diff", "status"].map(op => `api.git({op: '${op}', paths: ['${p}']})`)]),
    "api.writeFile('keysdir/new.txt', 'x')", "api.listFiles({path: 'keysdir'})", "api.listFiles({path: 'lnk/in'})", "api.grep({pattern: 'MARKER', path: 'keysdir'})",
    "api.grep({pattern: 'MARKER', path: 'cfg/dev.txt'})", "api.deleteFolder('keysdir')", "api.deleteFolder('keysdir/in')",
    ...FILES.map(f => `api.git({op: 'show', rev: 'HEAD:${f}'})`), "api.git({op: 'show', rev: 'HEAD~1:keysdir'})",
  ])) expect(r.error, `${r.js} gave ${r.value}`).toMatch(r.js.includes("rev:") ? /which the file policy hides/ : SAYS);
  expect(FILES.map(f => text(fx.path(f)))).toEqual([SECRET + " 2\n", SECRET + " 2\n"]);
  expect([isThere(fx.path("stolen.txt")), isThere(fx.path("src/App.java")), readdirSync(fx.path("keysdir"))]).toEqual([false, true, ["in"]]);
  expect(sh(fx.root, "status", "--porcelain")).toBe("");
});

test("a folder that holds one isn't deleted, and the refusal doesn't name it", async () => {
  const no = await fx.fails("api.deleteFolder('cfg')");
  expect(no).toContain("something hidden from the agent");
  expect(no).not.toMatch(NAMES);
  expect(readdirSync(fx.path("cfg")).sort()).toEqual(["dev.txt", "other.txt"]);
});

test("listings, searches and git's output leave them out", async () => {
  for (const f of FILES) fx.write(f, SECRET + " 3\n");
  fx.write("cfg/other.txt", "VISIBLE MARKER 3\n");
  // As a session makes them.
  const { ws, files } = fx, mounts = (): string[] => files.mounts, hides = { places: () => files.hiddenPlaces(), hidden: (p: string) => files.hidden(p) };
  for (const search of [makeSearch(ws, fx.runner, Timeouts.DEFAULTS, files.denyList, mounts, hides), new WalkSearch(ws, Timeouts.DEFAULTS.rg, files.denyList, mounts, hides)]) {
    for (const r of await fx.each(["JSON.stringify(api.listFiles({}))", "JSON.stringify(api.listFiles({path: 'cfg', glob: '**/*'}))", "JSON.stringify(api.grep({pattern: 'MARKER'}))",
      "JSON.stringify(api.grep({pattern: 'MARKER', path: 'cfg'}))"], fx.services(undefined, { search }))) {
      expect(r.value, r.js).toContain("cfg/other.txt");
      expect(r.value, r.js).not.toContain(SECRET);
      expect(r.value, r.js).not.toMatch(NAMES);
    }
  }
  const context = await fx.ok("JSON.stringify(api.readContext())");
  expect(context).toContain("cfg/");
  expect(context).not.toMatch(NAMES);
  for (const r of await fx.each([git("{op: 'status'}"), git("{op: 'diff'}"), git("{op: 'diff', stat: true}"), git("{op: 'diff', rev: 'HEAD~1..HEAD'}"), git("{op: 'show', rev: 'HEAD'}"),
    git("{op: 'show', rev: 'HEAD~1', stat: true}"), git("{op: 'show', rev: 'HEAD:cfg'}")])) {
    expect(r.value, r.js).toContain("other.txt");
    expect(r.value, r.js).not.toContain(SECRET);
    expect(r.value, r.js).not.toMatch(NAMES);
  }
  expect(JSON.stringify(fx.events)).not.toContain(SECRET);
});

test("git add of its folder leaves it out and counts it, and a move that git follows doesn't show it", async () => {
  fx.write("cfg/dev.txt", SECRET + " 3\n");
  fx.write("cfg/other.txt", "VISIBLE 3\n");
  const added = await fx.ok("JSON.parse(api.git({op: 'add', paths: ['cfg']})).output");
  expect(added).toContain("1 file hidden from the agent");
  expect(added).not.toMatch(NAMES);
  expect(sh(fx.root, "diff", "--cached", "--name-only")).toBe("cfg/other.txt");
  // The user moves an ordinary file into the hidden folder: it shows as deleted, and its new name isn't told.
  sh(fx.root, "add", "-A");
  sh(fx.root, "commit", "-q", "-m", "user's");
  renameSync(fx.path("src/App.java"), fx.path("keysdir/a.txt"));
  sh(fx.root, "add", "-A");
  sh(fx.root, "commit", "-q", "-m", "moved");
  const shown = await fx.ok("JSON.parse(api.git({op: 'show', rev: 'HEAD'})).output");
  expect(shown).toContain("moved");
  expect(shown).not.toMatch(NAMES);
});
