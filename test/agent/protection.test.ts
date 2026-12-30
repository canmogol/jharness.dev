// Spec 258 (D-318): a session with the user's files of protected files: the start, a reload, who is told what.
import { afterEach, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, symlinkSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { extensionNames } from "../../src/agent/extensionlist.ts";
import { reloadExtensions } from "../../src/agent/extensionreload.ts";
import { Kept } from "../../src/cli/output.ts";
import { run as program } from "../../src/cli/program.ts";
import { projectFolder } from "../../src/events/sessionlog.ts";
import { allowAll } from "../../src/security/permissions.ts";
import { until } from "../support/until.ts";
import { cleanUp, file, temp } from "../support/help.ts";
import { put } from "./help.ts";
import { jh, js, open, TEST_ENGINE, tries, type Opened } from "./opened.ts";

afterEach(cleanUp);
const notices = (s: Opened): string[] => s.of("session.log_notice").map(b => String(b["notice"]));
async function reload(s: Opened): Promise<void> {
  const n = s.of("extensions.reloaded").length;
  await reloadExtensions(s.session, "terminal");
  await until("the reload ended", () => s.of("extensions.reloaded").length > n);
}
const list = (s: { readonly home: string }, text: string): string => file(jh(s.home, "protected-files"), text);
const READ = (...paths: string[]): string => tries(...paths.map(p => `api.readFile('${p}')`));

test("an example file is open from the first start on, and .env is not", async () => {
  await using s = await open({ gate: allowAll, replies: [tries("api.writeFile('.env.example', 'PORT=1\\n')", "api.readFile('.env')", "api.readFile('.env')", "api.writeFile('a.key', 'x')", "api.readFile('.git/config')"), "done"],
    before: p => file(join(p.root, ".env"), "SECRET\n") });
  expect(readFileSync(jh(s.home, "protected-files"), "utf8")).toContain("\n!.env.example\n");
  expect(s.of("files.protected")).toEqual([{ by: "start", path: "~/.jharness/protected-files", found: false, patterns: 10, opens: 3, projectPath: `~/.jharness/projects/${projectFolder(s.root)}/protected-files`,
    projectFound: false, projectPatterns: 0, projectOpens: 0 }]);
  await s.turn("go");
  await Bun.sleep(5);
  expect(readFileSync(join(s.root, ".env.example"), "utf8")).toBe("PORT=1\n");
  const said = notices(s).filter(n => n.startsWith("A file was refused"));
  // Once for each line, and nothing for what nobody can open.
  expect(said).toEqual([".env", "*.key"].map(g => `A file was refused because of line ${readFileSync(jh(s.home, "protected-files"), "utf8").split("\n").indexOf(g) + 1} of ~/.jharness/protected-files.`
    + ' To open one, name it below that line with a "!" in front, then type /extensions reload.'));
  const sent = JSON.stringify(s.replay.requests);
  expect(sent).toContain(".env is on the deny list (secrets, keys and .git internals are off limits); only the user can open it, in ~/.jharness/protected-files");
  for (const x of ["was refused because", "line 1", "projects/" + projectFolder(s.root)]) expect(sent).not.toContain(x);
});

test("a reload puts both files in force for calls, searches and definitions, and tells the user and the agent", async () => {
  const PATHS = ["conf/dev.pem", "conf/x.pem", "notes.txt"], ask = js(`const o = [];
    for (const p of ${JSON.stringify(PATHS)}) { try { api.readFile(p); o.push(p); } catch (e) { } }
    o.push(...JSON.parse(api.listFiles('{}')).files, ...JSON.parse(api.grep('{"pattern": "MARK"}')).matches.map(m => m.path)); 'SEES ' + o.sort().join(' ')`);
  await using s = await open({ trusted: true, replies: [ask, "done", ask, "done", ask, "done"], before: p => {
    for (const f of PATHS) file(join(p.root, f), "MARK\n");
    put(p.root, "commands/notes.md", "one\n");
    put(p.home, "commands/mine.md", "one\n");
  } });
  const sees = async (): Promise<string[]> => { await s.turn("go"); return [...new Set(/SEES ([^\n"\\]*)/.exec(s.replay.requests.at(-1)!.messages.at(-1)!.content)![1]!.trim().split(" "))].filter(p => PATHS.includes(p)); };
  expect(await sees()).toEqual(["notes.txt"]);
  expect(await extensionNames(s.session, "commands")).toEqual(["mine", "notes"]);

  list(s, "*.pem\nnotes*\nmine.md\n");
  const project = file(jh(s.home, "projects", projectFolder(s.root), "protected-files"), "!conf/dev.pem\n!vault/x\n");
  await reload(s);
  expect(await sees()).toEqual(["conf/dev.pem"]);
  expect(await extensionNames(s.session, "commands")).toEqual([]);
  const last = notices(s).filter(n => n.startsWith("Protected files"));
  expect(last).toEqual([`Protected files: 3 patterns from ~/.jharness/protected-files; 2 patterns (2 with "!") from ~/.jharness/projects/${projectFolder(s.root)}/protected-files.`]);
  expect(s.of("files.protected").at(-1)).toMatchObject({ by: "terminal", found: true, patterns: 3, projectFound: true, projectOpens: 2 });
  const prompts = s.replay.requests.map(r => r.messages.findLast(m => m.role === "user" && m.content.includes("go"))!.content);
  expect(prompts.at(-1)).toContain("[The user changed the list of protected files");
  expect(prompts[0]).not.toContain("The user changed");

  // A broken one changes nothing and says why.
  file(project, "!conf/x.pem\n[z\n");
  await reload(s);
  expect(notices(s).at(-1)).toStartWith(`The list of protected files stays as it was: ${project}: line 2: "[z" is not a valid glob`);
  expect(s.of("files.protected").at(-1)).toMatchObject({ patterns: 3, projectOpens: 2, error: expect.stringContaining("line 2") });
  expect(await sees()).toEqual(["conf/dev.pem"]);
  file(project, "!conf/dev.pem\n!vault/x\n");
  await reload(s);
  expect(notices(s).at(-1)).toEndWith(" Nothing changed.");
});

test("what a link hid opens when no link that led to it is denied any more", async () => {
  const at = (r: Opened): string => r.replay.requests.at(-1)!.messages.at(-1)!.content;
  await using s = await open({ replies: [READ("config/dev.env"), "done", READ("config/dev.env"), "done", READ("config/dev.env", ".env"), "done"], before: p => {
    file(join(p.root, "config/dev.env"), "TEXT\n");
    symlinkSync("config/dev.env", join(p.root, ".env"));
    symlinkSync("config/dev.env", join(p.root, "b.key"));
    list(p, ".env\n*.key\n");
  } });
  await s.turn("go");
  expect(at(s)).toContain("config/dev.env is hidden from the agent");
  // One of the two is gone and still counts, as a build may have removed it.
  unlinkSync(join(s.root, "b.key"));
  list(s, "*.key\n");
  await reload(s);
  await s.turn("go");
  expect(at(s)).toContain("config/dev.env is hidden from the agent");
  list(s, "*.pem\n");
  await reload(s);
  await s.turn("go");
  expect(at(s)).toContain("ok\nok");
});

test("a broken file stops the start before anything is made, also with a custom agent", async () => {
  const t = temp(), home = join(t, "home"), ws = join(t, "ws"), broken = list({ home }, ".env\n{a,b\n");
  file(join(ws, "x"));
  await expect(open({ tmp: t, home, root: ws })).rejects.toThrow(`${broken}: line 2: "{a,b" is not a valid glob`);
  expect(existsSync(jh(home, "sessions"))).toBe(false);
  put(home, "agents/a/agent.json", JSON.stringify({ description: "x" }));
  const recording = file(join(t, "r.jsonl"), '{"reply": "done"}\n');
  for (const more of [[], ["--agent", "a"]]) {
    const err = new Kept();
    expect(await program(["--home", home, "--cwd", ws, "--replay", recording, ...more, "-p", "x"], { out: new Kept(), err, color: false, session: { engine: TEST_ENGINE } })).toBe(2);
    expect(err.text).toContain(`${broken}: line 2:`);
  }
  expect(readdirSync(jh(home)).sort()).toEqual(["agents", "protected-files"]);
});

test("the start tells what an edited file lacks, and what opens nothing", async () => {
  await using s = await open({ before: p => list(p, "vault\n!vault/x\n.env\n.env.*\n*.pem\nid_rsa*\nid_ecdsa*\nid_ed25519*\n") });
  expect(s.session.takeStartNotices().filter(n => n.includes("protected"))).toEqual(["~/.jharness/protected-files lacks a line that JHarness ships: *.key. What only it names isn't protected.",
    "!vault/x (line 2 of ~/.jharness/protected-files) opens nothing: the folder vault is protected as a whole. To open a part of it, protect vault/* instead."]);
});
