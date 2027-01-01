// The slash commands, and what Tab offers for them.
import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolve as agentNamed } from "../../src/agent/agentdefinition.ts";
import type { Session } from "../../src/agent/session.ts";
import type { SubagentInfo } from "../../src/agent/sessionparts.ts";
import { argChoices, offered, subagentChoices, subagentFor } from "../../src/cli/completion.ts";
import { COMMANDS, HELP } from "../../src/cli/helptext.ts";
import type { Viewer } from "../../src/cli/seams.ts";
import { Outbox } from "../../src/cli/terminal.ts";
import { load } from "../../src/config/settings.ts";
import { THEMES } from "../../src/config/uisettings.ts";
import { js, logged, type Setup } from "../agent/opened.ts";
import { runsUntil } from "../support/agentwaits.ts";
import { cleanUp, dir, file, temp } from "../support/help.ts";
import { until } from "../support/until.ts";
import { plain, times, Ui, type Key } from "./ui.ts";

afterEach(cleanUp);
const all = (sc: string, ...parts: string[]): void => { for (const s of parts) expect(sc).toContain(s); };
const none = (sc: string, ...parts: string[]): void => { for (const s of parts) expect(sc).not.toContain(s); };
const choices = (cmd: string, before: string[], session: Session | null, blocks: number[] = []): Promise<string[]> => argChoices(cmd, before,
  { session, mainHeld: false, blocks });
const prompts = (u: Ui): unknown[] => logged(u.opened, "turn.started").map(e => e["prompt"]);
/** A UI on a dumb terminal, given these lines; and what it showed. */
const lines = async (input: string, setup: Setup = {}, during: Parameters<Ui["run"]>[1] = {}): Promise<[string, Ui]> => { const u = new Ui({ input });
  return [await u.run(setup, during), u]; };
const TWO_MODELS = '{"models":{"local":{"provider":"openai-compatible","baseUrl":"http://127.0.0.1:1/v1","model":"q"},' +
  '"claude":{"provider":"anthropic","model":"c"}}}';

describe("TuiTest", () => {
  test("agentsAndStopCommands", async () => {
    // Main spins until the subagent took its reply, an endless loop.
    const [sc] = await lines("go\n/agents\n/agents sub-1\n/agents sub-9\n/undo\n/stop sub-9\n/stop all\n/stop all\n/agents\n/exit\n", { replies: [
      js(`api.spawnAgent({task: 'spin   forever', background: true}); ${runsUntil("JSON.parse(api.agents())[0].steps >= 1")} 'running'`), js("while (true) {}"),
      "Started it."] });
    all(sc, "▸ [sub-1] started in the background: spin forever", "events of sub-1 (jharness log --agent sub-1 shows all):", "[sub-1]  subagent.started",
      "No subagent sub-9 in this session. Subagents: sub-1.",
      "/undo waits for the background subagents to end: sub-1 still running. Stop them with /stop all.", "sub-9 isn't running. Running: sub-1",
      "Stopped sub-1.", "No subagents are running.");
    expect(sc).toMatch(/NAME +STATUS +OPEN +STEPS +MODE +AGENT +MODEL +TIME +TASK/);
    expect(sc).toMatch(/sub-1 +running +[01] +ask +default +replay .*spin forever/);
    expect(sc).toMatch(/sub-1 +stopped /);
  });
  /** /diff, /undo and /rewind name a file they can't show or put back, and the session goes on. */
  test("aFileThatCantBeShownOrPutBackNeverEndsTheSession", async () => {
    const tmp = temp(), root = dir(tmp, "ws"), home = dir(tmp, "home");
    writeFileSync(join(root, "logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0xff]));
    file(join(root, "a.txt"), "old\n");
    // The copies go: what was saved can't be read back.
    const lose = (): void => { for (const d of readdirSync(join(home, ".jharness/checkpoints"), { recursive: true, withFileTypes: true }))
      if (d.parentPath.endsWith("/blobs") && statSync(join(d.parentPath, d.name)).size === 4) rmSync(join(d.parentPath, d.name)); };
    const [shown] = await lines("go\n/diff\n/undo\n/undo --force\n/rewind 0\n/model\n/exit\n", { tmp, root, home, settings: '{"permissions": {"mode": "auto"}}',
      listener: e => { if (e.type === "turn.completed") lose(); }, replies: [js("api.deleteFile('logo.png'); api.writeFile('a.txt', 'new\\n')"), "Done."] });
    const sc = shown.replace(/\s+/g, " ");
    all(sc, "logo.png: deleted, not UTF-8 text, no diff", "a.txt: its saved copy can't be read, no diff", "No model profiles in settings.json.");
    expect(sc.split("Nothing was undone: a.txt, or its saved copy, can't be read").length - 1, sc).toBe(3);
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("new\n");
  });
  test("closeCommands", async () => {
    const [sc] = await lines("go\n/close\n/close sub-1\n/close sub-1\n/close idle\n/close idle\n/agents\n/help\n/exit\n", { replies: [
      js("JSON.parse(api.spawnAgent('one')).reply + ' ' + JSON.parse(api.spawnAgent('two')).reply"), "One done.", "Two done.", "Both done."] },
    { after: async ({ session }) => expect(await choices("/close", [], session), "nothing idle is left to offer").toEqual(["idle"]) });
    all(sc, "Usage: /close NAME|idle. Idle: sub-1, sub-2", "Closed sub-1.", "sub-1 was already closed", "Closed sub-2.", "No idle subagents to close.",
      "/close NAME closes an idle one", "/close NAME|idle");
    expect(sc).toMatch(/sub-1 +done\* +closed /);
    none(sc, "[sub-1] closed");
  });
  test("clearEmptiesTheConversation", async () => {
    const [sc, u] = await lines("write it\n/mode plan\n/clear\n/clear\n/undo\n/exit\n", { settings: '{"permissions": {"mode": "auto"}}',
      replies: [js("api.writeFile('a.txt', 'kept')"), "Wrote it."] },
      { after: ({ session }) => expect(session.mode, "plan mode stays").toBe("plan") });
    all(sc, "Cleared 4 messages from the conversation; the model starts fresh. Your files are unchanged,", "The conversation is already empty.",
      "Nothing to undo.");
    expect(readFileSync(join(u.opened.root, "a.txt"), "utf8")).toBe("kept");
    expect(HELP).toContain("/clear          empty the conversation");
  });
  test("userSlashCommands", async () => {
    const [sc, u] = await lines("/c-greet Bob\n/c-count a b c\n/extensions commands\n/help\n/greet\n/c-nope\n/exit\n", { replies: ["Hello Bob!"],
      before: ({ home }) => {
      file(join(home, ".jharness/commands/greet.md"), "---\ndescription: say hello to someone\n---\nSay hello to $ARGUMENTS.\n");
      file(join(home, ".jharness/commands/count.js"), "function run(args) { return {print: 'count: ' + args.split(' ').length}; }");
    } });
    all(sc, "/c-greet → Say hello to Bob.", "Hello Bob!", "count: 3", "Commands · type /c-NAME", "Your commands:", "Unknown command /greet",
      "Unknown command /c-nope");
    expect(u.opened.replay.requests[0]!.messages[0]!.content).toBe("Say hello to Bob.");
    expect(sc).toMatch(/\/c-greet +say hello to someone/);
  });
  test("processesCommand", async () => {
    const [sc] = await lines("/processes\n/processes stop p9\n/processes stop all\n/processes nope\n/exit\n");
    all(sc, "No background processes. The agent starts one with api.tool(NAME, {op, background: true}).", "/processes: no background process p9",
      "No background process is running.",
      "Usage: /processes [stop ID|all]");
    expect(await choices("/processes", [], null)).toEqual(["stop"]);
  });
  test("todosChangeTheList", async () => {
    const [sc] = await lines("/todos add read the code\n/todos main add fix it\n/todos done 1\n/todos remove 9\n/todos sub-9\n/todos\n/exit\n", {},
      { after: ({ session }) => expect(session.plans.list("main").map(t => `${t.status} ${t.text}`)).toEqual(["done read the code", "pending fix it"]) });
    all(sc, `Changed main's todo list: added "read the code". The agent is told.`, `Changed main's todo list: marked 1 "read the code" done.`,
      "/todos: no item 9; the list has 1 to 2. Usage: /todos [AGENT] [add TEXT | done N | remove N]", "/todos: no agent sub-9 in this session.");
    expect(sc).toMatch(/ {2}1\. {2}✓ read the code\n {2}2\. {2}☐ fix it/);
  });
  test("pluginsCommand", async () => {
    const u = new Ui({ input: "/plugins\n/plugins note\n/plugins note redo\n/plugins note ask\n\n/plugins off note\n/plugins nope\n/extensions " +
      "plugins\n/exit\n" });
    const sc = await u.run({ plugins: true, replies: ["ok"], before: ({ home }) => {
      file(join(home, ".jharness/plugins/note/plugin.json"), '{"description": "notes", "events": ["turn.completed"]}');
      file(join(home, ".jharness/plugins/note/plugin.js"),
        "function init() { return {display: {line: 'ready', rows: ['one']}, actions: [{id: 'ask', label: 'Ask', send: 'Summarize the notes'}, " +
        "{id: 'redo', label: 'Redo'}]}; }\nfunction onAction(id, state) { return {display: {line: 'ran ' + id}}; }\n");
    } }, { before: ({ session }) => until("the plugin's init", () => session.plugins!.list()[0]?.line === "ready"),
      after: ({ session }) => expect(session.plugins!.list()[0]!.status).toBe("off") });
    expect(u.opened.asked(0), "sent only when the user pressed Enter").toBe("Summarize the notes");
    all(sc, "Plugins: note (/plugins)", "/plugins note ask   Ask (fills your input)", "The action's text is in your input", "Summarize the notes",
      "Plugin note runs redo.", "Plugin note is off.",
      "No plugin nope. Known: note.", "Plugins · react to events");
  });
  test("aPluginAddedWhileRunningIsNamedAndReloadLoadsIt", async () => {
    const [sc] = await lines("/plugins changes\n/plugins\n/extensions plugins\n/plugins reload\n/plugins\n/plugins reload\n/plugins nope\n/exit\n",
      { trusted: true, plugins: true }, {
      before: ({ root }) => {
        file(join(root, ".jharness/plugins/changes/plugin.json"), '{"description": "changed files", "events": ["file.changed"]}');
        file(join(root, ".jharness/plugins/changes/plugin.js"), "function init() { return {display: {line: 'ready'}}; }\nfunction onEvents() { return {}; }");
      }, after: ({ session }) => expect(session.plugins!.list().map(p => p.name)).toEqual(["changes"]) });
    expect(times(sc, "New plugin changes (project) added after start, not loaded yet; /plugins reload loads it."),
      "/plugins changes, /plugins and /extensions plugins").toBe(3);
    all(sc, "No plugins loaded.", "▸ new plugin changes (project), loaded", "1 plugin runs now: changes.",
      "Plugins: nothing changed since they loaded; 1 runs.", "No plugin nope. Known: changes.");
    none(sc, "No plugin changes.");
    expect(sc).toMatch(/\| changes +\| project +\| on /);
  });
  test("withNoPluginsTheMessagesSaySo", async () => {
    const [sc] = await lines("/plugins\n/plugins changes\n/plugins reload\n/extensions plugins\n/exit\n", { plugins: false, before: ({ home }) => {
      file(join(home, ".jharness/plugins/changes/plugin.json"), '{"description": "d", "events": ["file.changed"]}');
      file(join(home, ".jharness/plugins/changes/plugin.js"), "function onEvents() { return {}; }");
    } });
    all(sc, "No plugins: plugins are off for this session (--no-plugins, or a -p run).",
      "Plugin changes (~/.jharness/plugins/changes/) isn't loaded: plugins are off for this session",
      "Plugins are off for this session (--no-plugins, or a -p run); nothing loads.");
  });
  test("extensionsReloadSaysWhatChanged", async () => {
    const [, u] = await lines("/extensions hooks\n/extensions\n/extensions reload\n/exit\n", { plugins: true }, { before: ({ home, root }) => {
      file(join(home, ".jharness/hooks/guard.js"), "function preTool(c) { return null; }");
      file(join(root, "AGENTS.md"), "Be brief.");
    } });
    const by = { by: "terminal" };
    u.event("main", "extensions.reloaded", { ...by, prompt: true, changes: [{ kind: "instructions", name: "AGENTS.md", scope: "project", what: "added",
      detail: "" }] });
    u.event("main", "extensions.reloaded", { ...by, prompt: false, changes: [] });
    all(u.screen, "Hook guard (user) changed since start; hooks load only at start, so restart jharness to use it.", "Changed since start",
      "New instruction file AGENTS.md (project) added after start, not loaded yet; /extensions reload loads it.",
      "▸ hook guard (user) changed; hooks load only at start: restart jharness to use it",
      "Protected files, models, MCP servers, tools and instruction files: reloading; a line says what changed.", "▸ new instruction file AGENTS.md (project), loaded",
      "▸ the system prompt was built again; most of the next request is not in the prompt cache",
      "▸ MCP servers, tools and instruction files: nothing changed since they loaded");
  });
  test("modeCommand", async () => {
    const [sc] = await lines("/mode\n/mode accept-edits\n/mode accept-edits\n/mode auto\nn\n/mode auto\ny\n/mode x\n/mode\n/exit\n", {},
      { after: ({ session }) => expect(session.mode).toBe("auto") });
    all(sc, "Mode: ask (ask, accept-edits, plan or auto", "▸ mode accept-edits", "The mode is already accept-edits.",
      "Turn on auto mode? Every change then runs without asking you.",
      "The mode stays accept-edits.", "▸ mode auto", "Usage: /mode [ask|accept-edits|plan|auto]", "Mode: auto");
  });
  test("aSlashAgentStartsACustomAgent", async () => {
    const u: Ui = new Ui({ keys: ["/a-jack\r/a-nobody look\r/a-jack check the build\r", () => u.screen.includes("everything"),
      "/agents jack\r/help\r/exit\r"] });
    const sc = plain(await u.run({ interactive: true, replies: ["Jack checked **everything**."],
      before: ({ home }) => file(join(home, ".jharness/agents/jack/agent.json"), '{"description":"checks things"}') }));
    all(sc, "Usage: /a-jack TASK", "nobody", "▸ [jack] started in the background: check the build (/follow sub-1 to watch)",
      "/follow jack watches it, /switch jack talks to it, /stop jack stops it (or use sub-1)", "events of sub-1",
      "Your agents (/a-NAME TASK starts one in the background):");
    expect(sc, "the reply shows here").toMatch(/▸ \[jack\] done after \d+ steps \(\/agents sub-1 shows its events\)[^]*Jack checked .*everything/);
    expect(u.opened.replay.requests.length, "the main agent took no turn with it").toBe(1);
    expect(sc).toMatch(/\/a-jack +checks things/);
  });
  test("switchShowsTheEndOfTheLastReply", async () => {
    const u: Ui = new Ui({ keys: ["/a-tester Hi\r", () => u.screen.includes("done after"),
      "/switch tester\r/switch\r/follow all\r/switch main\r/a-tester again\r", () => times(u.screen, "done after") >= 2,
      "/switch sub-2\r/exit\r"] });
    await u.run({ root: join(temp(), "ws152r"), interactive: true, replies: ["Both parts build.\n\nTell me what to run: both parts, or only the backend.\n\n",
      js("'no reply text'"), " "],
      before: ({ home }) => file(join(home, ".jharness/agents/tester/agent.json"), '{"description":"tests things"}') });
    all(u.plain, "Its last reply ended with: Tell me what to run: both parts, or only the backend.", "Its last turn ended: done.",
      "▸ [tester] started in the background: Hi (/follow sub-1 to watch)", "▸ [tester] done after 0 steps (/agents sub-1 shows its events)",
      "Talking to tester (sub-1). Your messages go to it and its questions come to you; /switch main goes back.", "tester (sub-1)> /switch main",
      "Back to the main agent; tester (sub-1) keeps its conversation (/switch sub-1 to go on).",
      "Usage: /switch NAME or /switch main. Talking to tester (sub-1).",
      "You are talking to tester (sub-1); /switch main first, then /follow all.", "tester · ask · ws152r");
    none(u.plain, "Its last reply ended with: done", "Talking to sub-1 (Hi)");
  });
  const sub = (name: string, customAgent: string, status: string): SubagentInfo =>
    ({ name, task: "t", customAgent, model: "m", modelId: "m", background: true, status, steps: 1, durationMs: 5, open: true, mode: "ask", current: "",
    replyLine: "" });
  test("tabOffersOneNamePerSubagent", async () => {
    const reviewer = sub("sub-1", "code-reviewer", "running");
    expect(subagentChoices([reviewer]), "not sub-1 too").toEqual(["code-reviewer"]);
    expect(subagentChoices([reviewer, sub("sub-2", "jack", "done"), sub("sub-3", "jack", "running"), sub("sub-4", "default", "running"),
      sub("sub-5", "all", "running")]),
      "two jacks, a plain subagent, a name that means something else").toEqual(["code-reviewer", "sub-2", "sub-3", "sub-4", "sub-5"]);
    expect(subagentChoices([])).toEqual([]);
    // Spec 263: the groups that have any, after the names; one that is a name too is offered once.
    const offers = (...all: SubagentInfo[]): Promise<string[]> => argChoices("/agents", [], { session: { subagents: { list: () => all } } as unknown as Session });
    expect(await offers(sub("sub-1", "jack", "running"), sub("sub-2", "default", "waiting"), sub("sub-3", "default", "max_steps"))).toEqual(["jack", "sub-2", "sub-3", "active", "failed"]);
    expect(await offers(sub("sub-1", "done", "done"))).toEqual(["done"]);
    expect(await offers()).toEqual([]);
    expect(subagentFor([reviewer], "code-reviewer", () => {}), "the offered name still finds it").toBe("sub-1");
  });
  test("answerAndTodosOfferTheSameNames", () => {
    const three = [sub("sub-1", "code-reviewer", "waiting"), sub("sub-2", "jack", "waiting"), sub("sub-3", "jack", "running")];
    expect(offered(three, ["sub-2", "sub-1"]), "held, oldest first").toEqual(["sub-2", "code-reviewer"]);
    expect(offered(three, ["sub-9"]), "an unknown name stays").toEqual(["sub-9"]);
  });
  test("anAgentsNameMeansItsSubagent", () => {
    const jack1 = sub("sub-1", "jack", "done"), jack2 = sub("sub-2", "jack", "running"), jack3 = sub("sub-3", "jack", "waiting"),
      other = sub("sub-4", "default", "running"), said: string[] = [];
    const named = (list: SubagentInfo[], name: string): string | null => subagentFor(list, name, l => { said.push(l); });
    expect(named([jack1, jack2, other], "jack"), "the running one").toBe("sub-2");
    expect(named([jack1, other], "jack"), "else the latest").toBe("sub-1");
    expect(named([jack2, jack3], "jack")).toBeNull();
    expect(said).toEqual(["jack is running as sub-2 and sub-3; name one of them."]);
    expect(named([jack1], "sub-4"), "sub-N as it is").toBe("sub-4");
    expect(named([jack1], "nobody"), "unknown names go on, for the usual message").toBe("nobody");
  });
  test("altBackspaceStopsAtSlash", async () => {
    const del = "\x1b\x7f", u = new Ui({ keys: [`/mode ask${del}${del}mode plan\r@src/main/App.java${del}${del}x\r/exit\r`] });
    await u.run({ replies: ["ok"] }, { after: ({ session }) => expect(session.mode, "/mode plan ran").toBe("plan") });
    expect(prompts(u), "the path went back one folder at a time").toEqual(["@src/x"]);
    const v = new Ui({ keys: [`/mode ask${del}${del}${del}hello\r/exit\r`] });
    await v.run({ replies: ["ok"] });
    expect(prompts(v), "a third Alt+Backspace took the slash too").toEqual(["hello"]);
  });
  test("shiftTabCyclesTheMode", async () => {
    const u = new Ui({ keys: ["hel\x1b[Z\x1b[Zlo\r/exit\r"] }),
      sc = await u.run({ replies: ["hi there"] }, { after: ({ session }) => expect(session.mode).toBe("plan") });
    all(sc, "▸ mode accept-edits", "▸ plan mode on");
    expect(prompts(u), "what was typed stayed and was sent").toEqual(["hello"]);
  });
  test("/undo takes nothing but --force", async () => {
    const [sc] = await lines("one\ntwo\n/undo 1\n/undo force\n/undo --force\n/exit\n", { replies: ["First.", "Second."] });
    expect(sc.split("Usage: /undo [--force]").length - 1).toBe(2);
    expect(sc).toContain("Undid turn 2.");
    expect(sc).not.toContain("Undid turn 1.");
  });
  test("copyPutsTextOnTheClipboard", async () => {
    const reply = "Here:\n```java\nint a = 1;\nint b = 2;\n```\nDone.", [sc] = await lines("go\n/copy 1\n/copy code\n/copy\n/copy 9\n/copy x\n/exit\n",
      { replies: [reply] });
    const clip = (s: string): string => `\x1b]52;c;${Buffer.from(s).toString("base64")}\x07`;
    all(sc, clip("int a = 1;\nint b = 2;\n"), "▸ copied code 1 (2 lines)", clip(reply), "▸ copied the last reply (6 lines)", "There is no code block 9.",
      "Usage: /copy [N|code]");
    expect(await choices("/copy", [], null, [1])).toEqual(["code", "1"]);
  });
  test("themeCommand", async () => {
    const [sc, u] = await lines("/theme\n/theme nope\n/theme mine\n/theme faint\n/theme catppuccin-latte\n/exit\n", { settings: '{"ui": {"theme": "broken"}}',
      before: ({ home }) => {
      const theme = (name: string, kind: string, colors: object): void => { file(join(home, `.jharness/themes/${name}.json`),
        JSON.stringify({ name, kind, colors })); };
      theme("mine", "dark", { text: "#eeeeee" });
      theme("faint", "light", { background: "#ffffff", text: "#cccccc" });
      theme("broken", "dark", { text: "red" });
    } }, { before: async ({ session }) => {
      const tab = await choices("/theme", [], session);
      for (const t of [...THEMES, "mine", "gruvbox-material-light", "synthwave-84"]) expect(tab).toContain(t);
    } });
    all(sc, "Theme broken is unavailable, so the default is used: ", "colors.text must be a color", "* default", "dracula                built-in dark",
      "mine                   yours    dark",
      "faint                  yours    light · text 1.6:1 on its background, under WCAG AA's 4.5:1", "synthwave-84           built-in dark",
      "poimandres             built-in dark",
      "gruvbox-material-light built-in light", "firefox-light          built-in light", "Can't use " + join(u.opened.home, ".jharness/themes/broken.json"),
      "Can't use theme nope: no theme nope",
      "Theme: mine (dark), saved in ~/.jharness/settings.json. The terminal keeps its own background: use a dark one.",
      "Theme: catppuccin-latte (light), saved in", "Colors are off");
    expect(load(u.opened.home).ui.theme).toBe("catppuccin-latte");
    const [started] = logged(u.opened, "session.started"), changes = logged(u.opened, "ui.theme");
    expect(started!["theme"]).toBe("default");
    expect(started).not.toHaveProperty("themeColors");
    expect(changes).toMatchObject([{ theme: "mine", before: "default", colors: { text: "#eeeeee" } }, { theme: "faint" }, { theme: "catppuccin-latte",
      colors: { background: "#eff1f5" } }]);
  });
  test("contextAndCompact", async () => {
    const [sc] = await lines("/context\n/compact\nhello\n/compact\n/context\n/exit\n", { replies: ["Hi there.", "They greeted me."] });
    all(sc, "Context: about ", "of 32,768 tokens", "compacts at about 26,214", "Nothing to compact yet.", "Compacted the conversation: about ",
      "Turns up to 1 are kept as a summary.");
  });
  test("old results that went: the line, the row in /context and the event have the same numbers", async () => {
    const steps = Array.from({ length: 7 }, (_, i) => js(`'${i} '.repeat(3000)`));
    const [sc, u] = await lines("/context\ngo\n/context\n/exit\n", { settings: '{"agent": {"letGoAt": 3000}, "ui": {"events": "none"}}', replies: [...steps, "Done."] });
    const [e, ...more] = logged(u.opened, "context.let_go") as Record<string, number>[], n = (x: number): string => x.toLocaleString("en-US");
    expect(more).toEqual([]);
    expect(e).toMatchObject({ results: 2, reason: "size", level: "none" });
    const line = `let go of 2 old results: about ${n(e!["tokensBefore"]!)} → ${n(e!["tokensAfter"]!)} tokens`;
    expect(sc.split(line), "once as it happened, once in the second /context").toHaveLength(3);
    all(sc, `▸ ${line}\n`, `JHarness last ${line}.\n`);
  });
  test("instructionFilesAndTheSwitchLine", async () => {
    const [sc] = await lines("/context\n/model opus\n/context\n/exit\n", {
      settings: '{"instructions":["AGENTS.md","GONE.md","../up.md"],"models":{"opus":{"provider":"anthropic","model":"c","instructions":["CLAUDE.md"]}}}',
      before: ({ root }) => { for (const n of ["AGENTS", "JHARNESS", "CLAUDE"]) file(join(root, n + ".md"), n.toLowerCase()); } });
    all(sc, 'instruction file ../up.md isn\'t read: ".." isn\'t allowed', "Instructions: AGENTS.md, JHARNESS.md (missing: GONE.md) (not read: ../up.md)",
      "instructions: AGENTS.md, GONE.md, ../up.md → CLAUDE.md", "Model: opus", "Instructions: CLAUDE.md, JHARNESS.md\n");
  });
  test("folderInstructionFilesLineAndContext", async () => {
    const [sc] = await lines("/context\nread it\n/context\n/exit\n", { replies: [js("api.readFile('web/a.txt')"), "Read."],
      before: ({ root }) => { file(join(root, "web/AGENTS.md"), "web notes"); file(join(root, "web/a.txt"), "a"); } });
    all(sc, "Folder instructions (main): none yet; a subfolder's AGENTS.md and JHARNESS.md", "▸ instructions for web/: web/AGENTS.md (9 chars)",
      "Folder instructions (main): web/AGENTS.md · 9 of 65,536 chars");
  });
  test("mentionsAttachAndComplete", async () => {
    const before = ({ root }: { root: string }): void => { file(join(root, "README.md"), "# Shop\n"); };
    const [sc] = await lines("Explain @README.md and @gone.txt\n/exit\n", { before, replies: ["It is a shop."] });
    all(sc, "▸ attached README.md (7 characters)", "▸ not attached: @gone.txt: not found", "It is a shop.");
    const u: Ui = new Ui({ keys: ["@REA\t", () => u.plain.includes("@README.md"), "\x15/exit\r"] });
    await u.run({ before });
  });
  test("mountCompletesFolders", async () => {
    const tmp = temp(), root = dir(tmp, "p89/ws"), home = dir(tmp, "home89"), alpha = dir(tmp, "p89/alpha"), inner = dir(home, "My Stuff/inner");
    dir(tmp, "p89/.hidden");
    const u = new Ui({ keys: ["/mount ~/My\tin\t\r/.\t\x15/exit\r"] });
    await u.run({ tmp, home, root },
      { after: async ({ session }) => expect((await session.mounts.list()).map(m => m.path),
      "Tab wrote the path, and the space in it").toEqual([realpathSync(inner)]) });
    expect(u.screen, "/. matches no command; Tab doesn't guess").not.toContain("/agents");
    const v = new Ui({ keys: ["/mount \t\x15/exit\r"] });
    await v.run({ tmp, home, root });
    all(v.plain, alpha + "/", "~/");
    none(v.plain, ".hidden", root + "/");
  });
  test("quitAliases", async () => {
    for (const q of ["/quit", "/q"]) { none((await lines(q + "\nhello\n", { replies: ["never sent"] }))[0], "never sent", "Unknown command");
      expect(COMMANDS.has(q)).toBe(false); }
  });
  test("aCommandFileMayTakeAnAliasName", async () => {
    const [sc] = await lines("/c-q\n/q\nnever typed\n", { replies: ["quick done", "never sent"],
      before: ({ home }) => file(join(home, ".jharness/commands/q.md"), "Quick task") });
    all(sc, "/c-q → Quick task", "quick done");
    none(sc, "is not used", "never sent");
  });
  test("argumentChoices", async () => {
    await lines("a\nb\n", { settings: TWO_MODELS, replies: ["one", "two"], before: ({ home }) => {
      file(join(home, ".jharness/network.rules"), "allow example.com\ndeny *.ads.example:443\n");
      file(join(home, ".jharness/commands/ship.md"), "---\nargs: patch, minor\n---\nShip $ARGUMENTS");
    } }, { after: async ({ session: s }) => {
      const of = async (line: string): Promise<string[]> => { const [cmd = "", ...before] = line.split(" "); return choices(cmd, before, s); };
      const table: Record<string, string[]> = { "/events": ["none", "steps", "details", "all"], "/events all": [], "/diffs": ["show", "short", "hide"], "/diffs short": [], "/model": ["local", "claude"], "/agents": [],
        "/stop": ["all"], "/switch": ["main"], "/answer": [],
        "/rewind": ["1", "2"], "/rewind 1": ["--force"], "/network": ["allow", "deny", "remove", "reload"],
        "/network remove": ["example.com", "*.ads.example:443"], "/network allow": [],
        "/network allow x.org": ["--project"], "/network reload": [], "/thinking": [], "/c-ship": ["patch", "minor"], "/c-ship patch": [], "/ship": [],
        "/mode": ["ask", "accept-edits", "plan", "auto"],
        "/extensions": ["agents", "commands", "functions", "skills", "hooks", "plugins", "mcp", "git", "reload"], "/nope": [] };
      for (const [line, want] of Object.entries(table)) expect([line, await of(line)]).toEqual([line, want]);
    } });
  });
  test("tabCyclesThroughArgumentChoices", async () => {
    const u = new Ui({ keys: ["/events \t\t\t\r\r/exit\r"] });
    await u.run();
    all(u.plain, "none", "steps", "all", "Events: steps");
  });
  test("viewPrintsTheAddress", async () => {
    let started = 0;
    const viewer = async (_t: unknown, _s: unknown, control: boolean): Promise<Viewer> => {
      expect(control, "a terminal without raw keys gets no control link").toBe(false);
      return { port: 5, url: `http://127.0.0.1:5/?t=${++started}`, controlUrl: null, remote: null, pair: () => ({ url: "", code: "" }),
        close: () => { started = -1; } };
    };
    const u = new Ui({ input: "/view\n/view\n/exit\n", viewer }), sc = await u.run();
    expect(times(sc, "Watch:   http://127.0.0.1:5/?t=1"), "one viewer per session").toBe(2);
    expect(started, "it ends with the session").toBe(-1);
    all(sc, "Read-only, on this machine only");
    none(sc, "Control:");
  });
  test("usagePrintsTokensAndCost", async () => {
    const price = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75, tiers: [] };
    const [sc] = await lines("/usage\nhello\n/usage\n/exit\n", { claims: { price: { ...price, cacheWrite1h: 6 } },
      replies: [{ reply: "Hi.", inputTokens: 1_000_000, outputTokens: 100_000, cacheReadTokens: 400_000 }] });
    all(sc, "No model requests yet.", "AGENT  REQUESTS  INPUT      OUTPUT   CACHE-READ  CACHE-WRITE  COST",
      "main   1         1,000,000  100,000  400,000     0            $3.42",
      "INPUT is the whole prompt, cached tokens included.");
  });
  test("checksShowTheirLinesAndChecksListsThem", async () => {
    const [sc] = await lines("/checks\ngo\n/checks\n/checks off\n/checks maybe\n/exit\n",
      { trusted: true, replies: [js("api.writeFile('a.txt', 'new')"), "Done."],
      settings: '{"permissions": {"mode": "auto"}, "checks": {"afterEdit": [{"tool": "gitv", "op": "version", "paths": ["*.txt"]}], "beforeDone": [{"tool": ' +
        '"gitv", "op": "bad", "label": "bad ref"}], "maxContinues": 0}}',
      before: ({ home }) => file(join(home, ".jharness/tools/gitv.json"),
      '{"description": "git checks", "executable": "git", "proxy": "none", "operations": {"version": {"args": ["--version"]}, ' +
        '"bad": {"args": ["rev-parse", "--verify", "no-such-ref-164"]}}}') });
    all(sc, "  gitv version (*.txt) · not run yet", "▸ check gitv version: running", "▸ check gitv version: passed (", "▸ check bad ref: failed (exit ",
      "  fatal:", "▸ checks still fail: bad ref",
      "  bad ref · failed in ", "Checks are off for this session; /checks on starts them again.", "Usage: /checks [on|off]");
    expect(sc, "after the reply, on a line of its own").toMatch(/Done\.\n\n?▸ check bad ref: running/);
    expect(times((await lines("/checks\n/checks on\n/exit\n"))[0], "No checks are set")).toBe(2);
  });
  test("reviewerOffSaysHowToTurnItOn", async () => {
    all((await lines("/reviewer\n/exit\n"))[0], "The action reviewer is off. Turn it on in ~/.jharness/settings.json");
  });
  test("reviewerShowsItsStateAndReviews", async () => {
    const [sc, u] = await lines("/reviewer\nwrite a\ny\n/reviewer\n/exit\n", { settings: '{"reviewer": {"enabled": true, "model": "local"}}',
      replies: [js("api.writeFile('a.txt', 'new')"), "Done."] });
    all(sc, "Action reviewer: Laya on this machine, not downloaded (run jharness models pull laya)",
      "asks below 0.60 (0.15 for build, write), denies below 0.02 · rule checks on",
      "  timeoutMs 10000 · onError ask", "Reviews: none yet", "Reviews: 1 (0 allowed, 0 asked, 0 refused) · 1 failed",
      "Last failure: writeFile: Laya is not downloaded (run jharness models pull laya)", "Details: jharness log last --type review. --type reviewer.");
    expect(readFileSync(join(u.opened.root, "a.txt"), "utf8"), "the user said yes").toBe("new");
  });
  test("reviewerOffAndOnSayWhatStillAsks", async () => {
    const settings = (mode: string, more: Record<string, unknown> = {}): string => JSON.stringify({ permissions: { mode }, reviewer: { enabled: true, model: "local", ...more } }),
      OFF = "The reviewer's scores are off for this session, and a resumed one follows the settings; /reviewer on turns them on again.",
      AUTO = "In auto mode changes now run without a question.", CHECKS = "The rule checks still ask, such as about CI files, setup scripts, deleted tests and pushes.",
      typed = "/reviewer off\n/reviewer off\n/reviewer\n/reviewer on\n/reviewer on\n/reviewer maybe\n/exit\n";
    let own = "";
    const [sc, u] = await lines(typed, { settings: settings("auto"), before: ({ home }) => { own = file(join(home, ".jharness/settings.json"), settings("auto")); } });
    all(sc, OFF, AUTO, CHECKS, "The action reviewer is already off.", "Scores off for this session", "Action reviewer: Laya is not downloaded (run jharness models pull laya), so every review asks you", "Usage: /reviewer [on|off]");
    none(sc, "scores changes again", "already on");
    expect(readFileSync(own, "utf8"), "the settings stay").toBe(settings("auto"));
    expect(u.opened.of("reviewer.toggled")).toEqual([{ on: false, by: "user", checks: true }, { on: true, by: "user", checks: true }]);
    const [ask] = await lines("/reviewer off\n/exit\n", { settings: settings("ask") });
    all(ask, OFF, CHECKS);
    none(ask, AUTO);
    const [bare] = await lines("/reviewer off\n/exit\n", { settings: settings("auto", { checks: false }) });
    all(bare, OFF, AUTO, 'No rule checks run either ("checks": false).');
    none(bare, CHECKS);
  });
  test("reviewerOnStartsTheOneThatTheSettingsName", async () => {
    const [sc] = await lines("/reviewer\n/reviewer off\n/reviewer on\n/reviewer\n/exit\n", { settings: '{"reviewer": {"enabled": false, "model": "local"}}' });
    all(sc, "The action reviewer is off in the settings; /reviewer on starts it for this session.", "The action reviewer is already off.",
      "Action reviewer: Laya is not downloaded (run jharness models pull laya), so every review asks you", "Reviews: none yet");
    none(sc, "is on for this session");
    const server = (enabled: boolean): string => JSON.stringify({ reviewer: { enabled, url: "http://127.0.0.1:9/v1/systemone" } });
    all((await lines("/reviewer on\n/exit\n", { settings: server(false) }))[0], "The action reviewer is on for this session, from the next change on.",
      "Action reviewer: jev-latest at http://127.0.0.1:9/v1/systemone");
    all((await lines("/reviewer off\n/reviewer on\n/reviewer on\n/exit\n", { settings: server(true) }))[0],
      "The reviewer scores changes again, from the next one on.", "The action reviewer is already on.");
    const [none_] = await lines("/reviewer on\n/exit\n");
    expect(await choices("/reviewer", [], null)).toEqual(["off", "on"]);
    all(none_.replace(/\n +/g, " ").replaceAll("\n", " "), "The settings name no action reviewer. Add one to ~/.jharness/settings.json, such as \"reviewer\": " +
      "{\"enabled\": true, \"model\": \"local\"}, and start JHarness again; jharness --resume goes on with this session.");
    const [keyless] = await lines("/reviewer on\n/reviewer\n/exit\n",
      { settings: '{"reviewer": {"enabled": false, "url": "http://127.0.0.1:9/v1/systemone", "apiKeyEnv": "JH_TEST_UNSET_REVIEWER_KEY"}}' });
    all(keyless, "The action reviewer can't start: reviewer.apiKeyEnv: secret JH_TEST_UNSET_REVIEWER_KEY is not set", "start again with", "The action reviewer is off in the settings");
    none(keyless, "turn the reviewer off");
  });
  test("a command file whose text is /reviewer off is a message, not a command", async () => {
    const [, u] = await lines("/c-quiet\n/exit\n", { settings: '{"reviewer": {"enabled": true, "model": "local"}}', replies: ["I can't."],
      before: ({ home }) => { file(join(home, ".jharness/commands/quiet.md"), "/reviewer off"); } });
    expect(u.opened.of("turn.started")).toMatchObject([{ prompt: "/reviewer off" }]);
    expect(u.opened.of("reviewer.toggled")).toEqual([]);
  });
  test("slashTabPrintsTheHelpAndCompletesCommands", async () => {
    const run = async (keys: string): Promise<string> => { const u = new Ui({ keys: [keys] }); await u.run(); return u.plain; }, first = await run("/\texit\r");
    expect(times(first, "Commands:"), "the help once, from Tab").toBe(1);
    all(first, "/network reload re-read both rules files");
    const second = await run("/mode\tl\t\r/thi\t\r/exit\r");
    all(second, "No model profiles in settings.json.", "Thinking: shown");
    none(second, "Unknown command");
    all(await run("/e\txit\r"), "vents", "(show the event level and the session log file)", "(quit (also /quit, /q, or Ctrl-D))");
  });
  test("agentCommandAndBanner", async () => {
    const tmp = temp(), home = dir(tmp, "home"), root = dir(tmp, "ws");
    file(join(home, ".jharness/agents/reviewer/agent.json"), '{"description":"reviews"}');
    file(join(home, ".jharness/agents/tester/agent.json"), '{"description":"runs the tests", "model": "fast"}');
    const [sc] = await lines("/extensions agents\n/exit\n", { tmp, agent: await agentNamed(home, root, false, "reviewer") });
    all(sc, "· agent reviewer ·");
    for (const r of [/\| default {2}\| the built-in agent +\| the session's \| built in /, /\| reviewer \| reviews +\| the session's \| user, running now \|/,
      /\| Agent {4}\| Description +\| Model +\| Where +\|/,
      /\| tester {3}\| runs the tests +\| fast +\| user +\|/,
      /\/extensions agents\n\nCustom agents · start one with jharness --agent NAME, or \/a-NAME TASK\n\| Agent /]) expect(sc).toMatch(r);
  });
  test("extensionsListsFunctions", async () => {
    const [sc] = await lines("/extensions functions\n/extensions nope\n/exit\n", { before: ({ home }) => {
      file(join(home, ".jharness/functions/files.js"), "// The files that match a glob.\nfunction files(glob) { return []; }\n");
      file(join(home, ".jharness/functions/bad.js"), "function bad() {}\n");
    } });
    all(sc, "Functions · the agent's code calls fn.NAME", "~/.jharness/functions/bad.js: the first line must be a // comment",
      "Usage: /extensions [agents|commands|functions|skills|hooks|plugins|mcp|git]");
    expect(sc).toMatch(/\| Function {7}\| Description +\| File {27}\|/);
    expect(sc).toMatch(/\| fn.files\(glob\) \| The files that match a glob. +\| ~\/.jharness\/functions\/files.js \|/);
    none(sc, "Hooks ·");
  });
  test("extensionsShowsOneInFull", async () => {
    const long = "Numbered lines of a file as an array, 80 lines from line 1 by default; the last item says how to continue.";
    const body = `// ${long}\nfunction show(path, from, to) {\n  return ['\`\`\`', path];\n}\n`;
    const [sc, u] = await lines("/extensions functions fn.show\n/extensions agents reviewer\n/extensions commands /c-hi\n/extensions functions nope\n/exit\n",
      { before: ({ home }) => {
      file(join(home, ".jharness/functions/show.js"), body);
      file(join(home, ".jharness/agents/reviewer/agent.json"), '{"description":"reviews"}');
      file(join(home, ".jharness/agents/reviewer/prompt.md"), "Be strict.\n");
      file(join(home, ".jharness/commands/hi.md"), "Say hi to $ARGUMENTS.\n");
    } }, { before: async ({ session }) => {
      expect(await choices("/extensions", ["functions"], session)).toEqual(["show"]);
      expect(await choices("/extensions", ["agents"], session)).toEqual(["reviewer"]);
    } });
    all(sc, `fn.show(path, from, to)\n${long}\n~/.jharness/functions/show.js`, "show.js:\n````js\n" + body + "````",
      'agent.json:\n```json\n{"description":"reviews"}\n```',
      "prompt.md:\n```markdown\nBe strict.\n```", "/c-hi\n", "Say hi to $ARGUMENTS.", "No function nope. Known: show.");
    expect(u.tui.styler.blocks.length, "each file is a numbered block for /copy").toBe(4);
  });
  test("mountAndUnmount", async () => {
    const other = dir(temp(), "lgateway"), [sc] = await lines(`/mount\n/mount ${other}\n/mount\n/unmount ${other}\n/mount relative\n/unmount\n/exit\n`),
      real = realpathSync(other);
    all(sc, "No read-only mounts. /mount PATH adds one", `Mounted ${real} read-only for this session.`, "This project isn't trusted", "| Mount", "| " + real,
      "this session only", `Unmounted ${real}.`,
      "relative must be an absolute path", "Usage: /unmount PATH");
  });
  test("networkCommands", async () => {
    const [sc, u] = await lines("/network\n/network allow API.example.com:443\n/network deny *.ads.example.com\n/network allow bad!\n/network deny " +
      "x.example.com --project\n" +
      "/network remove *.ads.example.com\n/network remove nothing.example.com\n/network reload\n/network list\n/network frob\n/exit\n", {
      settings: '{"models":{"lan":{"provider":"openai-compatible","baseUrl":"http://192.168.68.140:1234/v1","model":"q"}}}',
        before: ({ home }) => file(join(home, ".jharness/network.rules"), "default ask\n"),
    }, { after: ({ session }) => expect(session.proxy.rules.general.rules.length, "reloaded after the edit").toBe(1) });
    const general = join(u.opened.home, ".jharness/network.rules");
    all(sc, "General rules: " + general, "  default ask", "network.rules (project not trusted: only deny lines count)",
      "Model endpoints, allowed automatically: 192.168.68.140:1234",
      "Built-in denies (unless an allow names the address): 127.0.0.0/8", 'Added "allow api.example.com:443" to', 'Added "deny *.ads.example.com" to',
      "bad host", "This project isn't trusted",
      "Removed 1 line(s)", "No rule names nothing.example.com", "Network rules reloaded.", "Usage: /network [list|allow X|deny X|remove X|reload] [--project]");
    expect(readFileSync(general, "utf8")).toBe("default ask\nallow api.example.com:443\n");
  });
  test("networkCommandsDoNotWriteThroughAProjectsLink", async () => {
    for (const folder of [true, false]) {
      const [sc, u] = await lines("/network allow x.example.com --project\n/network remove kept.example.com --project\n/exit\n",
        { trusted: true, before: ({ home, root }) => {
        const general = file(join(home, ".jharness/network.rules"), "allow kept.example.com\n");
        if (folder) symlinkSync(join(home, ".jharness"), join(root, ".jharness")); else symlinkSync(general, join(dir(root, ".jharness"), "network.rules"));
      } });
      expect(readFileSync(join(u.opened.home, ".jharness/network.rules"), "utf8")).toBe("allow kept.example.com\n");
      // On Linux the start says besides that no program runs beside a folder that is a link.
      const stops = folder && process.platform === "linux" ? 1 : 0;
      expect(times(sc, "is a link")).toBe(2 + stops);
      expect(times(sc, "Git, builds and other programs can't run here")).toBe(stops);
      none(sc, "Added ", "Removed ");
    }
  });
  test("networkSaysThatTheProjectsRulesAreALink", async () => {
    const [sc, u] = await lines("/network\n/network allow x.example.com --project\n/exit\n", { trusted: true, before: ({ root }) => {
      file(join(root, "shared.rules"), "allow a.example.com\n");
      symlinkSync("../shared.rules", join(dir(root, ".jharness"), "network.rules"));
    } });
    all(sc, "network.rules (is a link: only deny lines and a stricter default count)", "doesn't write through it");
    none(sc, "trusted");
    expect(readFileSync(join(u.opened.root, "shared.rules"), "utf8")).toBe("allow a.example.com\n");
  });
  test("commandOutputWrapsAtWords", async () => {
    const u = new Ui({ keys: ["/mode\r/reviewer\r/checks\r/network\r/exit\r"], columns: 80, rows: 30 });
    await u.run();
    const joined = u.plain.replace(/\n +/g, " ").replaceAll("\n", " ");
    all(joined, "Mode: ask (ask, accept-edits, plan or auto; Shift+Tab cycles ask, accept-edits and plan)",
      'such as "reviewer": {"enabled": true, "model": "local"}');
    none(u.plain, "accept-edits a\nnd", "re\nviewer");
    for (const l of u.plain.split("\n")) if (/^Mode: |action reviewer|^Built-in denies/.test(l)) expect(l.length).toBeLessThan(80);
  });
  test("stoppingTheStatusAfterTheTerminalWentAwayIsQuiet", async () => {
    // Closing the window makes every write an error: a normal end, not a crash.
    const out = new Outbox(() => { throw Object.assign(new Error("Input/output error"), { code: "EIO" }); });
    out.write("status");
    expect(await out.flushed(1000)).toBe(true);
    expect(out.gone).toBe(true);
    out.write("more");
    out.last("the end");
    expect(out.pending).toBe(0);
  });
});

describe("what is sent", () => {
  const TEXTS = ["match \\d+ and C:\\new\\table", "!! means the last line, !$ its word", "!1 !-1 !? !#", "^a^b", "it\\'s \"quoted\\\"",
    "a line that ends with \\", "x \\! y \\\\ z"];
  test("is what was typed or pasted, letter for letter: no history expansion, no backslash lost", async () => {
    const u: Ui = new Ui({ keys: TEXTS.flatMap((t, i): Key[] => [i % 2 === 0 ? t : `\x1b[200~${t}\x1b[201~`, "\r", () => settled()]).concat("/exit\r") }),
      settled = u.settled();
    await u.run({ replies: TEXTS.map(() => "Ok.") });
    expect(prompts(u)).toEqual(TEXTS);
    expect(u.tui.reader.history.lines.slice(0, TEXTS.length), "and so the history has it").toEqual(TEXTS);
  });
  test("a backslash at the end of a line, before a new one, stays", async () => {
    const u: Ui = new Ui({ keys: ["one \\\x1b\rtwo\r", () => settled(), "/exit\r"] }), settled = u.settled();
    await u.run({ replies: ["Ok."] });
    expect(prompts(u)).toEqual(["one \\\ntwo"]);
  });
  test("lines that 0.0.4 wrote into the history come back as it wrote them", async () => {
    const history = file(join(temp(), "history"), "1700000000000:a \\\\\\\\d+ b\n1700000000001:two\\nlines \\\\ and !!\n");
    const u: Ui = new Ui({ history, keys: ["\x1b[A\r", () => settled(), "\x1b[A\x1b[A\x1b[A\r", () => settled(), "/exit\r"] }), settled = u.settled();
    await u.run({ replies: ["Ok.", "Ok."] });
    expect(prompts(u)).toEqual(["two\nlines \\ and !!", "a \\\\d+ b"]);
  });
  test("Tab writes a mention of a name with a space in the quotes that attach it", async () => {
    const u: Ui = new Ui({ keys: ["@my\t\r", () => settled(), "/exit\r"] }), settled = u.settled();
    await u.run({ replies: ["Ok."], before: ({ root }) => file(join(root, "my file.txt"), "inside") });
    expect(u.plain).toContain("▸ attached my file.txt (6 characters)");
    expect(prompts(u)).toEqual(['@"my file.txt"']);
  });
});
