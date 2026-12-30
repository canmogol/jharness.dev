// Spec 258 (D-318): a session with the user's files of protected files: the start, a reload, who is told what.
import { afterEach, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, symlinkSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { extensionNames } from "../../src/agent/extensionlist.ts";
import { reloadExtensions } from "../../src/agent/extensionreload.ts";
import { Kept } from "../../src/cli/output.ts";
import { run as program } from "../../src/cli/program.ts";
import { parse } from "../../src/config/settings.ts";
import SHIPPED_TEXT from "../../assets/protected-files.txt" with { type: "text" };
import { write, type Fields } from "../../src/events/json.ts";
import { projectFolder } from "../../src/events/sessionlog.ts";
import { systemText } from "../../src/llm/modelprovider.ts";
import { allowAll } from "../../src/security/permissions.ts";
import { repository } from "../support/git.ts";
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

/** The project's own file, as a message shows it. */
const own = (root: string): string => `~/.jharness/projects/${projectFolder(root)}/protected-files`;
const FILE_WAY = '"!/" and its path from the top of the project or of the mounted folder, such as !/conf/dev.pem. Then type /extensions reload.',
  FOLDER_WAY = '"!/" and its path from the top of the project or of the mounted folder, such as !/app/secrets. What other lines protect in it stays protected.'
    + " For a part of it alone add three: !/app/secrets then /app/secrets/* then !/app/secrets/a. Then type /extensions reload.";
const refusedFile = (n: number, root: string): string => `A file was refused because of line ${n} of ~/.jharness/protected-files. To open it in this project, add to ${own(root)}: ${FILE_WAY}`;
const refusedFolder = (n: number, root: string): string => `A file was refused because of line ${n} of ~/.jharness/protected-files, which protects the whole folder that it is in. To open that folder in this project, add to ${own(root)}: ${FOLDER_WAY}`;

test("whoever follows the words of a refusal opens that folder, or its part, in that project, and nothing else", async () => {
  const PATHS = ["py/.env/cfg", "py/.env/x", "py/.env/k.pem", ".env", ".env.local", "app/.env", "app/secrets/x", "secrets/a", "secrets/x"], user = SHIPPED_TEXT + "secrets\n", tmp = temp(),
    ask = js(`const o = []; for (const p of ${JSON.stringify(PATHS)}) { try { api.readFile(p); o.push(p); } catch (e) { } } 'OPEN ' + o.join(' ') + ' END'`), plant = (p: { readonly root: string }): void => { for (const f of PATHS) file(join(p.root, f)); };
  await using s = await open({ tmp, replies: [READ("py/.env/cfg"), "done", ...Array.from({ length: 5 }, () => [ask, "done"]).flat()], before: p => { plant(p); list(p, user); } });
  await s.turn("go");
  await Bun.sleep(5);
  expect(notices(s).at(-1)).toBe(refusedFolder(user.split("\n").indexOf(".env") + 1, s.root));
  const theirs = join(s.home, own(s.root).slice(2));
  expect(existsSync(theirs)).toBeFalse();
  for (const [lines, opened] of [["!/app/secrets", "app/secrets/x"], ["!/py/.env", "py/.env/cfg py/.env/x"], ["!/py/.env\n/py/.env/*\n!/py/.env/cfg", "py/.env/cfg"], ["!/secrets\n/secrets/*\n!/secrets/a", "secrets/a"], ["!/secrets", "secrets/a secrets/x"]] as const) {
    file(theirs, lines + "\n");
    await reload(s);
    await s.turn("go");
    expect(s.replay.requests.at(-1)!.messages.at(-1)!.content, lines).toContain(`OPEN ${opened} END`);
    // Another project of the same user has none of it.
    await using other = await open({ tmp, root: join(tmp, "other"), replies: [ask, "done"], before: plant });
    await other.turn("go");
    expect(other.asked(1), lines).toContain("OPEN  END");
  }
  expect(readFileSync(jh(s.home, "protected-files"), "utf8")).toBe(user);
  // The model gets none of it.
  expect(JSON.stringify(s.replay.requests)).not.toContain("To open that folder");
  // macOS looks at a program that was just built when it first starts, for seconds.
}, 30_000);

test("a line that protects each file in a folder by itself gets words of its own, which hold", async () => {
  const PATHS = ["app/secrets/a", "app/secrets/b", "app/secrets/k.pem", "app/secrets/in/x", "web/secrets/a", ".env"], user = SHIPPED_TEXT + "secrets/**\n",
    ask = js(`const o = []; for (const p of ${JSON.stringify(PATHS)}) { try { api.readFile(p); o.push(p); } catch (e) { } } 'OPEN ' + o.join(' ') + ' END'`);
  await using s = await open({ replies: [READ("app/secrets/a"), "done", ...Array.from({ length: 3 }, () => [ask, "done"]).flat()], before: p => { for (const f of PATHS) file(join(p.root, f)); list(p, user); } });
  await s.turn("go");
  await Bun.sleep(5);
  expect(notices(s).at(-1)).toBe(`A file was refused because of line ${user.split("\n").indexOf("secrets/**") + 1} of ~/.jharness/protected-files, which protects each file in its folder by itself. To open one in this project, add to ${own(s.root)}`
    + " a line for each protected folder down to it and one for the file: \"!/\" and its path from the top of the project or of the mounted folder, such as !/app/secrets then !/app/secrets/a. Then type /extensions reload.");
  for (const [lines, opened] of [["!/app/secrets\n!/app/secrets/a", "app/secrets/a"], ["!/app/secrets\n!/app/secrets/in\n!/app/secrets/in/x", "app/secrets/in/x"], ["!/app/secrets", ""]] as const) {
    file(join(s.home, own(s.root).slice(2)), lines + "\n");
    await reload(s);
    await s.turn("go");
    expect(s.replay.requests.at(-1)!.messages.at(-1)!.content, lines).toContain(`OPEN ${opened} END`);
  }
  expect(notices(s).filter(n => n.includes("opens nothing")).at(-1)).toBe(`!/app/secrets (line 1 of ${own(s.root)}) opens nothing: line ${user.split("\n").indexOf("secrets/**") + 1} of ~/.jharness/protected-files protects each file in that folder by itself. One opens with a line of its own beside this one, such as !/app/secrets/a.`);
});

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
  expect(said).toEqual([".env", "*.key"].map(g => refusedFile(readFileSync(jh(s.home, "protected-files"), "utf8").split("\n").indexOf(g) + 1, s.root)));
  const sent = JSON.stringify(s.replay.requests);
  expect(sent).toContain(".env is on the deny list (secrets, keys and .git internals are off limits); only the user can open it, and JHarness tells them how");
  for (const x of ["was refused because", "line 1", "projects/" + projectFolder(s.root)]) expect(sent).not.toContain(x);
});

test("a reload puts both files in force for calls, searches and definitions, and tells the user and the agent", async () => {
  const PATHS = ["conf/dev.pem", "conf/x.pem", "notes.txt"], ask = js(`const o = [];
    const has = (all) => ${JSON.stringify(PATHS)}.filter(p => all.includes(p));
    o.push(${JSON.stringify(PATHS)}.filter(p => { try { return api.readFile(p) !== ''; } catch (e) { return false; } }), has(JSON.parse(api.listFiles('{}')).files), has(JSON.parse(api.grep('{"pattern": "MARK"}')).matches.map(m => m.path)));
    'SEES ' + o.map(x => x.join('+')).join(' ') + ' END'`);
  await using s = await open({ trusted: true, replies: [ask, "done", ask, "done", ask, "done"], before: p => {
    for (const f of PATHS) file(join(p.root, f), "MARK\n");
    put(p.root, "commands/notes.md", "one\n");
    put(p.home, "commands/mine.md", "one\n");
  } });
  const sees = async (): Promise<string[]> => { await s.turn("go"); return /SEES (.*) END/.exec(s.replay.requests.at(-1)!.messages.at(-1)!.content)![1]!.split(" "); };
  expect(await sees()).toEqual(["notes.txt", "notes.txt", "notes.txt"]);
  expect(await extensionNames(s.session, "commands")).toEqual(["mine", "notes"]);

  list(s, "*.pem\nnotes*\nmine.md\n");
  const project = file(jh(s.home, "projects", projectFolder(s.root), "protected-files"), "!conf/dev.pem\n!vault/x\n");
  await reload(s);
  expect(await sees()).toEqual(["conf/dev.pem", "conf/dev.pem", "conf/dev.pem"]);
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
  expect(await sees()).toEqual(["conf/dev.pem", "conf/dev.pem", "conf/dev.pem"]);
  file(project, "!conf/dev.pem\n!vault/x\n");
  await reload(s);
  expect(notices(s).at(-1)).toEndWith(" Nothing changed.");
});

test("a reload counts for programs, the folders they run in, git, mentions and instruction files too", async () => {
  const tool = (executable: string, args: string[], more: Fields = {}): string => write({ description: "d", executable, proxy: "none", operations: { x: { args } }, ...more });
  const ask = js(`const o = [], t = (n, f) => { try { o.push(n + ' ' + f()); } catch (e) { o.push(n + ' no'); } };
    t('PROGRAM', () => JSON.parse(api.tool('show', {op: 'x'})).output); t('FOLDER', () => JSON.parse(api.tool('here', {op: 'x', folder: 'open.d'})).exitCode); t('SHUTFOLDER', () => JSON.parse(api.tool('here', {op: 'x', folder: 'shut.d'})).exitCode);
    t('STATUS', () => JSON.parse(api.git({op: 'status'})).output); o.join('\\n')`);
  await using s = await open({ trusted: true, gate: allowAll, replies: [ask, "done", ask, "done"], before: p => {
    repository(p.root);
    for (const f of ["open.d/a.txt", "shut.d/b.txt"]) file(join(p.root, f), f.toUpperCase() + "\n");
    file(join(p.root, "AGENTS.md"), "OWN-WORDS\n");
    file(jh(p.home, "tools/show.json"), tool("cat", ["open.d/a.txt", "shut.d/b.txt"]));
    file(jh(p.home, "tools/here.json"), tool("pwd", ["-P"], { folder: { description: "where" } }));
    list(p, "open.d\nAGENTS.md\n");
  } });
  const said = async (prompt: string): Promise<string> => { await s.turn(prompt); return s.replay.requests.at(-1)!.messages.at(-1)!.content; };
  const before = await said("go @open.d/a.txt @shut.d/b.txt"), asked = (i: number): string => s.replay.requests[i]!.messages.findLast(m => m.role === "user" && m.content.includes("go "))!.content;
  for (const x of ["SHUT.D/B.TXT", "FOLDER no", "SHUTFOLDER 0", "?? shut.d/"]) expect(before).toContain(x);
  for (const x of ["OPEN.D/A.TXT", "?? open.d/"]) expect(before).not.toContain(x);
  expect([asked(0).includes("OPEN.D/A.TXT"), asked(0).includes("SHUT.D/B.TXT"), systemText(s.replay.requests[0]!.system).includes("OWN-WORDS")]).toEqual([false, true, false]);
  list(s, "shut.d\n");
  await reload(s);
  const after = await said("go @open.d/a.txt @shut.d/b.txt");
  for (const x of ["OPEN.D/A.TXT", "\nFOLDER 0", "SHUTFOLDER no", "?? open.d/"]) expect(after).toContain(x);
  for (const x of ["SHUT.D/B.TXT", "?? shut.d/"]) expect(after).not.toContain(x);
  expect([asked(2).includes("OPEN.D/A.TXT"), asked(2).includes("SHUT.D/B.TXT"), systemText(s.replay.requests[2]!.system).includes("OWN-WORDS")]).toEqual([true, false, true]);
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
  // And one that is protected again hides what it leads to at once.
  expect(s.session.files.hidden("config/dev.env")).toBeFalse();
  list(s, ".env\n");
  await reload(s);
  expect(s.session.files.hidden("config/dev.env")).toBeTrue();
});

test("a refusal is told once for each line by what it says, and anew after a reload that changed the list", async () => {
  const ask = READ("a.pem", "b.key", "vault/x");
  await using s = await open({ replies: [ask, "done", READ("a.pem", "b.key", "c.p12"), "done", ask, "done", ask, "done"], before: p => {
    for (const f of ["a.pem", "b.key", "c.p12", "vault/x"]) file(join(p.root, f));
    list(p, "*.pem\n*.key\n*.p12\n");
  } });
  const said = async (): Promise<string[]> => {
    const from = notices(s).length;
    await s.turn("go");
    await Bun.sleep(5);
    return notices(s).slice(from).filter(n => n.startsWith("A file was"));
  };
  const line = (n: number): string => refusedFile(n, s.root);
  expect(await said()).toEqual([line(1), line(2)]);
  // The same list, a line further down: only what wasn't told yet, by its number now.
  list(s, "# mine\n*.pem\n*.key\n*.p12\n");
  await reload(s);
  expect(notices(s).at(-1)).toEndWith(" Nothing changed.");
  expect(await said()).toEqual([line(4)]);
  // The first line is another glob now, and the second stands where it did.
  list(s, "vault\n*.key\n");
  await reload(s);
  expect(await said()).toEqual([line(2), refusedFolder(1, s.root)]);
  // Below a line of the project's own file the exception has to stand below it, and there.
  file(join(s.home, own(s.root).slice(2)), "vault\n*.pem\n");
  await reload(s);
  expect(await said()).toEqual([`A file was refused because of line 2 of ${own(s.root)}. To open it, add below that line: ${FILE_WAY}`, line(2),
    `A file was refused because of line 1 of ${own(s.root)}, which protects the whole folder that it is in. To open that folder, add below that line: ${FOLDER_WAY}`]);
});

test("exceptions that open nothing are told once at a start for the same words, always at a reload, and never of the shipped lines", async () => {
  const t = temp(), base = parse("{}", "test"), settings = (deny: string[]) => () => ({ ...base, files: { ...base.files, deny, projectDeny: deny } }), idle = (all: readonly string[]): string[] => all.filter(n => n.includes("opens nothing"));
  { await using s = await open({ tmp: t, settingsOf: settings([".env*"]) }); expect(idle(s.session.takeStartNotices())).toEqual([]); await reload(s); expect(idle(notices(s))).toEqual([]); list(s, readFileSync(jh(s.home, "protected-files"), "utf8") + "vault\n!vault/x\n"); }
  for (const n of [1, 0, 0]) {
    await using s = await open({ tmp: t, settingsOf: settings([]) });
    expect(idle(s.session.takeStartNotices())).toHaveLength(n);
    if (n === 1) { await reload(s); await reload(s); expect(idle(notices(s))).toHaveLength(3); }
  }
  const home = join(t, "home");
  list({ home }, readFileSync(jh(home, "protected-files"), "utf8") + "!vault/y\n");
  await using s = await open({ tmp: t, settingsOf: settings([]) });
  expect(idle(s.session.takeStartNotices())).toHaveLength(2);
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
    `!vault/x (line 2 of ~/.jharness/protected-files) opens nothing: the folder vault is protected as a whole. To open that part alone in this project, put these lines into ${own(s.root)}, in the place of this one: !/vault then /vault/* then !/vault/x`]);
});
