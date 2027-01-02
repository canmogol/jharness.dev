// The session steered from the page's control link (specs 097 to 100), the live feed, and what a stale, repeated or foreign request may not do.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { connect, type AddressInfo } from "node:net";
import { join } from "node:path";
import type { Session } from "../../src/agent/session.ts";
import { BrowserControl, MAX_MESSAGE, openViewer } from "../../src/cli/browsercontrol.ts";
import { STOPPED_ALREADY } from "../../src/cli/tui.ts";
import type { Fields } from "../../src/events/json.ts";
import { Cancel } from "../../src/process/cancel.ts";
import { js, logged, type Setup } from "../agent/opened.ts";
import { letGo, runsUntilLetGo } from "../support/agentwaits.ts";
import { cleanUp, dir, file, temp } from "../support/help.ts";
import { commitFile, repository, sh } from "../support/git.ts";
import { until } from "../support/until.ts";
import { GatedModel, HalfwayModel } from "./gated.ts";
import { plain, times, Ui, wait, type Key } from "./ui.ts";

afterEach(cleanUp);
const UNTIL_STOPPED = js("const t = Date.now(); while (Date.now() - t < 20000) {}\n'slept'"), ACCEPT = '{"permissions": {"mode": "accept-edits"}}';

interface Question extends Fields { readonly id: number | string; readonly api: string; readonly choices: string[]; readonly agent?: string }
type State = Fields & { questions: Question[]; agents: Fields[]; busy: boolean; turns: number[]; todos: Fields };
interface Reply { readonly status: number; readonly ok: boolean; readonly message: string }
/** A page's requests, with the control link's token unless told otherwise. */
class Browser {
  constructor(private readonly ui: Ui) {}
  get port(): number { return this.ui.tui.viewer!.port; }
  get token(): string { return this.ui.tui.viewer!.controlUrl!.split("?t=")[1]!; }
  async post(path: string, body: unknown = {}, headers: Record<string, string> = {}): Promise<Reply> {
    const r = await fetch(`http://127.0.0.1:${this.port}/control/${path}`, { method: "POST", body: JSON.stringify(body),
      headers: { "X-JHarness-Token": this.token, Origin: "http://127.0.0.1:" + this.port, "Content-Type": "application/json", ...headers } });
    const text = await r.text();
    return { status: r.status, ...(text.startsWith("{") ? JSON.parse(text) as { ok: boolean; message: string } : { ok: false, message: text }) };
  }
  act(action: string, more: Fields = {}): Promise<Reply> { return this.post("act", { action, ...more }); }
  async state(): Promise<State> { return await (await fetch(`http://127.0.0.1:${this.port}/control/state`,
    { headers: { "X-JHarness-Token": this.token } })).json() as State; }
  async until(what: string, ok: (s: State) => boolean): Promise<State> {
    for (const end = performance.now() + 15_000; performance.now() < end; await Bun.sleep(20)) { const s = await this.state(); if (ok(s)) return s; }
    throw new Error("never came: " + what);
  }
  question(): Promise<Question> { return this.until("a question", s => s.questions.length > 0).then(s => s.questions[0]!); }
}
/** A UI whose /view is open; `script` plays the browser (and types with `type`), and /exit ends it. */
async function steered(setup: Setup, script: (b: Browser, u: Ui, s: Session) => Promise<void>, { before = [], ...o }: { before?: Key[];
  stopAgainMs?: number } = {}): Promise<Ui> {
  let done = false, failed: unknown = null;
  const u: Ui = new Ui({ viewer: openViewer, ...o, keys: ["/view\r", () => u.shows("Control: ")() || u.shows("Can't start")(), ...before, () => done,
    () => failed !== null || settled(), "/exit\r"] }), settled = u.settled();
  await u.run({ trusted: true, interactive: true, ...setup }, { also: async () => {
    await until("the view", () => u.tui.viewer !== null && u.shows("Control: ")());
    try { await script(new Browser(u), u, u.session); } catch (e) { failed = e; } finally { done = true; }
  } });
  // eslint-disable-next-line @typescript-eslint/only-throw-error -- as it was caught
  if (failed !== null) throw failed;
  return u;
}
const ok = (message: string): Reply => ({ status: 200, ok: true, message }), no = (status: number, message: string): Reply => ({ status, ok: false, message });
const did = (u: Ui): string[] => logged(u.opened, "web.control").map(e => `${e["action"]}:${e["outcome"]}`);
const prompts = (u: Ui): unknown[] => logged(u.opened, "turn.started").map(e => e["prompt"]);

describe("TuiBrowserControlTest", () => {
  test("theBrowserSendsAMessageAndAnswersTheQuestion", async () => {
    const u = await steered({ replies: [js("api.writeFile('a.txt', 'hi')\n'ok'"), "Written."] }, async (b, u) => {
      expect(await b.post("send", { text: "write the file" })).toEqual(ok("Sent to the main agent."));
      await until("the question", u.shows("Allow writeFile"));
      const q = await b.question();
      expect(q).toMatchObject({ api: "writeFile", kind: "write", choices: ["y", "a", "n"] });
      expect(q["diff"]).toContain("+hi");
      expect(await b.post("answer", { id: q.id, choice: "y" })).toEqual(ok("Answered."));
      await until("the reply", u.shows("Written."));
      // The same request once more, and one about a question that never was.
      expect(await b.post("answer", { id: q.id, choice: "a" })).toEqual(no(409, "Already answered in the browser: yes."));
      expect(await b.post("answer", { id: 999, choice: "y" })).toEqual(no(409, "question 999 isn't waiting any more"));
    });
    for (const s of ["Watch:   http://127.0.0.1:", "Anyone with the control link can approve what the agent does.", "▸ from the browser: write the file",
      "Answered in the browser: writeFile: yes"]) expect(u.plain).toContain(s);
    expect(readFileSync(join(u.opened.root, "a.txt"), "utf8")).toBe("hi");
    expect(prompts(u)).toEqual(["write the file"]);
    // Spec 120: who answered is in the log.
    expect(logged(u.opened, "permission.decided").some(e => e["by"] === "browser")).toBe(true);
    expect(did(u)).toEqual(["send:started", "answer:once", "answer:late", "answer:late"]);
  });
  test("theBrowserStopsATurnAndSwitchesTheMode", async () => {
    const u = await steered({ replies: [UNTIL_STOPPED, "Queue done."] }, async (b, u, s) => {
      await b.post("send", { text: "spin" });
      await until("the code", u.shows("running 2 lines"));
      expect(await b.post("send", { text: "and then this" })).toEqual(ok("Queued: it goes to the main agent when this turn ends."));
      // Spec 171: what can't run during a turn says what to do.
      for (const a of ["clear", "undo", "compact"]) expect(await b.act(a)).toEqual(no(409,
        `/${a} can't run during the main agent's turn; send it again when the turn ends, or stop the turn now.`));
      expect(await b.act("diff")).toEqual(no(409, "The last diff shows once the main agent's turn ends."));
      expect(await b.post("stop")).toEqual(ok("Stopping the turn; the queued message goes next."));
      await until("the queue", u.shows("Queue done."));
      await b.until("an idle session", s => !s.busy);
      expect(await b.post("stop")).toEqual(no(409, "No turn is running."));
      expect(await b.post("mode", { mode: "plan" })).toEqual(ok("The mode is plan."));
      expect(await b.post("mode", { mode: "plan" })).toEqual(ok("The mode is already plan."));
      expect(await b.post("mode", { mode: "auto" })).toEqual(ok("The mode is auto."));
      expect(await b.post("mode", { mode: "turbo" })).toEqual(no(400, "The mode is one of ask, accept-edits, plan, auto."));
      for (const text of ["/exit", "/reviewer off", " /reviewer off"]) expect(await b.post("send", { text })).toEqual(no(400,
        "Slash commands aren't messages: run your /c- commands from the Commands panel, the rest in the terminal."));
      expect(await b.post("send", { text: "  " })).toEqual(no(400, "Write a message first."));
      expect((await b.state())["mode"]).toBe("auto");
      expect(s.mode).toBe("auto");
    });
    for (const s of ["Stopped step 1 while its code ran.", "▸ from the browser: stop the turn", "▸ from the browser: mode plan",
      "▸ from the browser: mode auto: every change now runs without asking"]) expect(u.plain).toContain(s);
    expect(prompts(u)).toEqual(["spin", "and then this"]);
  });
  test("theBrowsersStopKeepsAMessageQueuedInTheTerminal", async () => {
    const u: Ui = await steered({ replies: [UNTIL_STOPPED, "Queue done."] }, async (b, u) => {
      u.term.input.type("spin\r");
      await until("the code", u.shows("running 2 lines"));
      u.term.input.type("typed here\r");
      await until("the queue", u.shows("▸ queued: typed here"));
      await b.post("send", { text: "sent there" });
      expect(await b.post("stop")).toEqual(ok("Stopping the turn; the 2 queued messages go next."));
      await until("the queued turn", u.shows("Queue done."));
    });
    expect(prompts(u)).toEqual(["spin", "typed here\n\nsent there"]);
  });
  test("aNetworkQuestionNamesEveryProjectInTheHomeFolder", async () => {
    const tmp = temp(), home = dir(tmp, "both");
    await steered({ tmp, home, root: home, replies: [js("try { api.http({url: 'http://192.0.2.1:9/'}); } catch (e) { }\n'asked'"), "Asked."] },
      async (b, u) => {
      u.term.input.type("go\r");
      await until("the question", u.shows("[a] always for every project"));
      const q = await b.question();
      expect(q["always"]).toBe("for every project");
      await b.post("answer", { id: q.id, choice: "n" });
      await until("the reply", u.shows("Asked."));
    });
  });
  /** A double click doesn't stop the turn of the queued message, which starts at once. */
  test("aSecondStopLeavesTheQueuedMessagesTurn", async () => {
    const u = await steered({ replies: [UNTIL_STOPPED, js(runsUntilLetGo() + "\n'second'"), "Queue done."] },
      async (b, u) => {
      u.term.input.type("spin\r");
      await until("the code", u.shows("running 2 lines"));
      u.term.input.type("the queued one\r");
      await until("the queue", u.shows("▸ queued: the queued one"));
      await b.post("stop");
      await until("the queued turn", () => u.tui.queued.length === 0);
      expect(await b.post("stop")).toEqual(ok(STOPPED_ALREADY));
      letGo(u.opened.root);
      await until("its reply", u.shows("Queue done."));
    });
    expect(times(u.plain, "Stopped "), "one turn was stopped").toBe(1);
  });
  test("aSecondEscLeavesTheQueuedMessagesTurnUntilLater", async () => {
    const u: Ui = new Ui({ stopAgainMs: 600, keys: ["spin\r", () => u.shows("running 2 lines")(), "the queued one\r",
      () => u.shows("▸ queued: the queued one")(), "\x1b", () => u.tui.queued.length === 0, "\x1b",
      () => u.shows(STOPPED_ALREADY)(), wait(900), "\x1b", () => times(u.plain, "Stopped ") === 2, () => settled(), "/exit\r"] }), settled = u.settled();
    await u.run({ trusted: true, replies: [UNTIL_STOPPED, UNTIL_STOPPED, "Never."] });
    expect(u.plain).not.toContain("Never.");
  }, 40_000);
  /**
   * A stop that comes as its turn ends never reaches the turn of the queued message. In the original a stop could be on its way while the next turn started;
   * here it looks which turn runs and stops that one in one step, so it comes before or after, and one after is for the turn that it sees.
   */
  const late = async (stop: (u: Ui, s: Session) => unknown): Promise<void> => {
    let model!: GatedModel;
    const u = await steered({ provider: (bus, turns) => model = new GatedModel(bus, turns) }, async (_, u, s) => {
      u.term.input.type("first\r");
      await until("the first call", () => model.waiting.length > 0);
      u.term.input.type("queued one\r");
      await until("the queue", u.shows("▸ queued: queued one"));
      const turn = s.loop.turnGeneration;
      model.reply("main", "First done.");
      stop(u, s);
      await until("the queued turn", () => model.calls("main") === 2 && model.waiting.length > 0);
      // The same stop once more, now late.
      s.loop.interrupt(turn);
      await Bun.sleep(200);
      expect(model.waiting).toEqual(["main"]);
      model.reply("main", "Queue done.");
      await until("its reply", u.shows("Queue done."));
    });
    expect(prompts(u)).toEqual(["first", "queued one"]);
  };
  test("aStopThatComesAsItsTurnEndsLeavesTheQueuedOne", () => late((u, s) => new BrowserControl(u.tui, s).stop()));
  test("anEscThatComesAsItsTurnEndsLeavesTheQueuedOne", () => late(u => u.tui.escStopsMainTurn()));
  test("theStateCarriesTheStatusItems", async () => {
    let head = "";
    await steered({ before: ({ root }) => { head = file(join(root, ".git/HEAD"), "ref: refs/heads/master\n"); } }, async (b, _, s) => {
      const st = await b.state();
      expect(st["status"]).toContain(" · ask");
      expect(st["status"], "the workspace is in the header already").not.toContain(s.workspace);
      expect(st["branch"]).toBe("master");
      await b.post("mode", { mode: "plan" });
      const now = (await b.state())["status"];
      expect(now).toContain(" · plan");
      expect(now).not.toContain(" · ask");
      // Spec 137: a switch made outside JHarness.
      writeFileSync(head, "ref: refs/heads/feature-y\n");
      await b.until("the other branch", s => s["branch"] === "feature-y");
    });
  });
  // Spec 234: files that git changed aren't in the turn's diff, so /diff says that there may be some, here and there.
  test("theDiffSaysWhenGitMayHaveChangedFiles", async () => {
    const note = "The agent's git switch may have changed files in the last turn, which /diff doesn't show: look at git status and git log.";
    const u = await steered({ settings: '{"permissions": {"mode": "auto"}}', replies: [js("api.git({op: 'switch', branch: 'other'})"), "Switched it."],
      before: ({ root }) => { repository(root); commitFile(root, "b.txt"); sh(root, "branch", "other"); } }, async (b, u) => {
      u.term.input.type("go\r");
      await until("the turn's end", u.shows("Switched it."));
      await b.until("the turn's end", s => !s.busy);
      expect(await b.act("diff")).toEqual(ok(note));
      u.term.input.type("/diff\r");
      await until("the note", u.shows("/diff doesn't show"));
    });
    expect(plain(u.term.text)).toContain(note);
    expect(plain(u.term.text)).not.toContain("No file changes in the last turn.");
  }, 30_000);
  test("thePanelsStartAnAgentAndChangeTodos", async () => {
    const u = await steered({ replies: ["Checked everything."], before: ({ home }) =>
      { file(join(home, ".jharness/agents/jack/agent.json"), '{"description":"checks things"}'); } }, async b => {
      expect((await b.state())["customAgents"]).toEqual([{ name: "jack", description: "checks things" }]);
      expect(await b.act("agent.start", { agent: "jack", task: "check the build" })).toEqual(ok("Started jack as sub-1."));
      const { agents: [a] } = await b.until("the agent's end", s => s.agents[0]?.["status"] === "done");
      expect(a).toMatchObject({ name: "sub-1", customAgent: "jack", task: "check the build", reply: "Checked everything.", current: "", model: "replay",
        modelId: "replay", open: true });
      const todo = (agent: string, change: string, value: string): Promise<Reply> => b.act("todo", { agent, change, value });
      for (const [change, value] of [["add", "first item"], ["add", "second item"], ["done", "1"], ["remove", "2"]] as const) expect(
        (await todo("main", change, value)).ok).toBe(true);
      expect((await b.state()).todos).toEqual({ main: [{ status: "done", text: "first item" }] });
      expect(await todo("sub-9", "add", "x")).toEqual(no(400, "no agent sub-9 in this session"));
      expect(await todo("main", "rename", "x")).toEqual(no(400, '"change" is add, done or remove'));
      expect(await b.act("agent.stop", { name: "all" })).toEqual(no(409, "No subagent is running."));
      expect(await b.act("process.stop", { id: "all" })).toEqual(no(409, "No background process is running."));
      expect((await b.act("model", { name: "nope" })).status).toBe(400);
      expect(await b.act("rm")).toEqual(no(400, "unknown action rm"));
      expect((await b.act("agent.start", { agent: "nobody", task: "x" })).ok).toBe(false);
      expect(await b.act("process.stop", { id: "p-9" })).toEqual(no(400, "no background process p-9"));
      expect(await b.act("diff")).toEqual(ok("No file changes in the last turn."));
      expect(await b.act("undo")).toEqual(ok("Nothing to undo."));
      expect(await b.act("clear")).toEqual(ok("The conversation is already empty."));
      expect((await b.act("compact")).ok).toBe(true);
      await b.until("the end of the compaction", s => !s.busy);
      // Spec 148: the card's Close.
      expect(await b.act("agent.close", { name: "sub-1" })).toEqual(ok("Closed sub-1."));
      expect(await b.act("agent.close", { name: "sub-1" })).toEqual(ok("sub-1 was already closed"));
      expect((await b.act("agent.close", { name: "sub-9" })).status).toBe(409);
      expect((await b.state()).agents[0], "closed, still listed").toMatchObject({ open: false, status: "done" });
    });
    for (const s of ["/close sub-1", "/a-jack check the build (sub-1)", "/todos main add first item", "/compact"]) expect(u.plain).toContain(
      "▸ from the browser: " + s);
    expect(u.plain).toContain("Compacting…");
    expect(did(u), "only what was done is logged").toEqual(["agent.start", "todo", "todo", "todo", "todo", "diff", "undo", "clear", "compact", "agent.close",
      "agent.close"].map(a => a + ":done"));
  });
  const plugin = (at: string, code: string): void => { file(join(at, "plugin.json"), '{"description": "notes", "events": ["turn.completed"]}');
    file(join(at, "plugin.js"), code); };
  test("theBrowserPicksAPluginsActionsAndTurnsItOff", async () => {
    const u = await steered({ plugins: true, before: ({ home }) => plugin(join(home, ".jharness/plugins/note"),
      "function init() { return {actions: [{id: 'ask', label: 'Ask', send: 'Summarize'}, {id: 'redo', label: 'Redo'}]}; }\nfunction onAction(id) { return {display: {line: 'ran ' + id}}; }") }, async (b, _, s) => {
      const pick = (id: string): Promise<Reply> => b.act("plugin.action", { plugin: "note", id });
      expect(await pick("ask")).toEqual(ok("Summarize"));
      expect(await pick("redo")).toEqual(ok("Plugin note runs redo."));
      expect((await pick("nope")).ok).toBe(false);
      expect(await b.act("plugin.toggle", { plugin: "note", on: false })).toEqual(ok("Plugin note is off."));
      expect(await b.act("plugin.toggle", { plugin: "note", on: "yes" })).toEqual(no(400, '"on" must be true or false'));
      expect((await b.state()).busy, "nothing was sent to the agent").toBe(false);
      expect(s.plugins!.list()[0]!.status).toBe("off");
    });
    expect(u.opened.replay.requests).toEqual([]);
    for (const s of ["/plugins note ask", "/plugins off note"]) expect(u.plain).toContain("▸ from the browser: " + s);
  });
  test("theBrowserReloadsThePlugins", async () => {
    const u = await steered({ plugins: true, before: ({ home }) => { dir(home, ".jharness/plugins"); } }, async (b, u, s) => {
      // Spec 179: with none loaded the state still says that plugins may load, so that the pane offers a reload.
      expect((await b.state())["pluginsOn"]).toBe(true);
      plugin(join(u.opened.home, ".jharness/plugins/late"), "function init() { return {display: {line: 'here'}}; }\nfunction onEvents() { return {}; }");
      expect(await b.act("plugins.reload")).toEqual(ok("new plugin late (user), loaded."));
      expect(await b.act("plugins.reload")).toEqual(ok("Plugins: nothing changed since they loaded."));
      expect(s.plugins!.list().map(p => p.name)).toEqual(["late"]);
    });
    for (const s of ["/plugins reload", "  new plugin late (user), loaded", "/plugins reload: nothing changed"]) expect(u.plain).toContain(
      "▸ from the browser: " + s);
  });
  test("theBrowserAnswersAndTalksToSubagentsAndRunsCommands", async () => {
    const write = (f: string, text: string): string => js(`api.writeFile('${f}', '${text}')\n'ok'`);
    const u = await steered({ replies: [write("b.txt", "from jack"), "Jack wrote it.", "Hi from jack.", write("c.txt", "x"), "Hello, world."],
      before: ({ home }) => {
      file(join(home, ".jharness/agents/jack/agent.json"), '{"description":"writes things"}');
      file(join(home, ".jharness/commands/hello.md"), "Say hello to $ARGUMENTS.");
    } }, async (b, u) => {
      expect((await b.state())["commands"]).toMatchObject([{ name: "hello" }]);
      await b.act("agent.start", { agent: "jack", task: "write b" });
      const q = await b.question(), answer = (choice: string, id = q.id): Promise<Reply> => b.act("agent.answer", { name: "sub-1", id, choice });
      expect(q).toMatchObject({ agent: "sub-1", api: "writeFile" });
      expect(q["diff"]).toContain("+from jack");
      expect(await answer("z")).toEqual(no(400, "Answer y, a or n."));
      expect(await answer("y", "12345"), "another question's id").toEqual(no(409, "That question of sub-1 is over; it asks another one now."));
      expect((await answer("z", "12345")).status, "whatever the answer is").toBe(409);
      expect((await b.act("agent.answer", { name: "sub-1", choice: "y" })).status, "without the id of what was shown").toBe(400);
      expect(await answer("y")).toEqual(ok("Answered sub-1."));
      expect(await answer("y"), "spec 120: a late answer is told who answered and how").toEqual(no(409, "Already answered in the browser: yes."));
      await b.until("jack's end", s => s.agents[0]!["status"] === "done");
      expect(readFileSync(join(u.opened.root, "b.txt"), "utf8")).toBe("from jack");
      expect(await b.act("agent.talk", { name: "sub-1", text: "hello" })).toEqual(ok("Sent to sub-1; its reply shows in the timeline."));
      await b.until("the talk's end", s => s.agents[0]!["talkedTo"] === false && s.agents[0]!["status"] === "done");
      expect(u.session.subagents!.reply("sub-1")).toBe("Hi from jack.");
      expect((await b.act("agent.talk", { name: "sub-9", text: "hello" })).ok).toBe(false);
      await b.post("mode", { mode: "accept-edits" });
      expect(await b.act("command", { name: "hello", args: "world" })).toEqual(ok("Sent /c-hello to the main agent."));
      const { turns: [n] } = await b.until("the command's turn", s => !s.busy && s.turns.length === 1);
      expect(await b.act("command", { name: "nope" })).toEqual(no(400, "No command /c-nope."));
      expect(await b.act("rewind", { turn: -1 })).toEqual(no(400, '"turn" must be a turn number'));
      expect((await b.act("rewind", { turn: n! - 1 })).ok).toBe(true);
      expect(existsSync(join(u.opened.root, "c.txt")), "the rewind took it back").toBe(false);
    });
    for (const s of ["answered sub-1: writeFile: yes", "to sub-1: hello", "/c-hello world", "/rewind "]) expect(u.plain).toContain("▸ from the browser: " + s);
  });
  /** Its undo never forces: over a file that changed since, it sends the user to the terminal (spec 180). */
  test("theBrowsersUndoOverAChangedFileSendsForceToTheTerminal", async () => {
    await steered({ settings: ACCEPT, replies: [js("api.writeFile('c.txt', 'x')\n'ok'"), "Wrote it."] }, async (b, u) => {
      await b.post("send", { text: "write c.txt" });
      await b.until("the turn", s => !s.busy && s.turns.length === 1);
      const c = file(join(u.opened.root, "c.txt"), "mine"), { message } = await b.act("undo");
      expect(message).toContain("c.txt");
      expect(message).toContain("Resolve them, or run the same command with --force in the terminal");
      expect(message).not.toContain("Use --force");
      expect(readFileSync(c, "utf8")).toBe("mine");
    });
  });
  test("viewPrintsRemoteLinksAndPairs", async () => {
    const root = dir(temp(), "My Website"), u = await steered({ root, settings: '{"web":{"hosts":["mac-mini.tail1a2b3.ts.net"]}}' }, async (b, u) => {
      await until("the command", u.shows("tailscale serve --bg"));
      const pair = (code: string): Promise<number> => fetch(`http://127.0.0.1:${b.port}/pair?c=${code}`, { redirect: "manual" }).then(r => r.status);
      expect(await pair("2222-2222")).toBe(403);
      const code = /pair\?c=([2-9A-Z]{4}-[2-9A-Z]{4})/.exec(u.plain)![1]!;
      expect(await pair(code)).toBe(303);
      expect(await pair(code), "once").toBe(403);
      await until("the note", u.shows("a browser paired through 127.0.0.1"));
    });
    for (const s of ["Remote watch:   https://mac-mini.tail1a2b3.ts.net/my-website/?t=", "Remote control: https://mac-mini.tail1a2b3.ts.net/my-website/?t=",
      "Pair a phone or another computer",
      "https://mac-mini.tail1a2b3.ts.net/my-website/pair?c=", "set web.port", "▸ from the browser: a wrong pairing code from 127.0.0.1"]) expect(
        u.plain).toContain(s);
    expect(u.plain).toMatch(/[▀▄][^]*tailscale serve --bg --set-path \/my-website http:\/\/127\.0\.0\.1:\d+/);
    expect(did(u)).toEqual(["pair:refused", "pair:paired", "pair:refused"]);
  });
  test("aTakenWebPortIsReported", async () => {
    using taken = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
    const u: Ui = new Ui({ viewer: openViewer, keys: ["/view\r", () => u.shows("is in use")(), "/exit\r"] });
    await u.run({ settings: `{"web":{"port":${taken.port}}}` });
    expect(u.plain).toContain(`port ${taken.port} (web.port) is in use`);
    expect(u.tui.viewer).toBeNull();
  });
});

describe("NoticeDuringReplyTest", () => {
  test("aMessageFromTheBrowserLeavesTheReplyWhole", async () => {
    let model!: HalfwayModel;
    const u = await steered({ provider: (bus, turns) => model = new HalfwayModel(bus, turns, false) }, async (b, u) => {
      u.term.input.type("go\r");
      await until("half a reply", () => model.stopped);
      await b.post("send", { text: "and this" });
      await until("the note", u.shows("▸ from the browser: queued: and this"));
      await Bun.sleep(300);
      model.rest.resolve();
      await until("the second reply", u.shows("Second reply."));
    });
    const screen = plain(u.term.text);
    expect(screen).toContain(HalfwayModel.BEFORE + HalfwayModel.AFTER);
    expect(screen.indexOf("Second reply.")).toBeGreaterThan(screen.indexOf("The end."));
  });
});

/** Another page, another user of this machine, and a page that stayed open. */
describe("what the control link refuses", () => {
  test("requests without its token, from elsewhere or through another name do nothing", async () => {
    const u = await steered({}, async (b, u) => {
      const { port } = b, watch = u.tui.viewer!.url.split("?t=")[1]!, body = { text: "evil" }, mine = "http://127.0.0.1:" + port;
      for (const [name, headers] of Object.entries<Record<string,
        string>>({ "no token": { "X-JHarness-Token": "" }, "the watch link's token": { "X-JHarness-Token": watch },
          "a page elsewhere": { Origin: "http://evil.example" },
        "a file": { Origin: "null" }, "a rebound name": { Host: `evil.example:${port}`, Origin: `http://evil.example:${port}` },
          "a form": { "Content-Type": "text/plain" }, "another port": { Origin: `http://127.0.0.1:${port + 1}` } })) {
        const r = await b.post("send", body, headers);
        expect(r.status, name).toBeGreaterThanOrEqual(403);
        expect(r.message, name).not.toContain(b.token);
      }
      for (const method of ["OPTIONS", "PUT", "DELETE"]) expect(
        (await fetch(`${mine}/control/send`, { method, headers: { Origin: "http://evil.example" } })).headers.get("access-control-allow-origin")).toBeNull();
      // Without the Origin that every browser sends with a POST.
      const raw = await new Promise<string>((f, x) => {
        const c = connect(port, "127.0.0.1",
          () => c.end(`POST /control/send HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nX-JHarness-Token: ${b.token}\r\nContent-Type: application/json\r\nContent-Length: 15\r\nConnection: close\r\n\r\n{"text":"evil"}`));
        let t = "";
        c.on("data", d => { t += d; }).on("end", () => f(t)).on("error", x);
      });
      expect(raw).toContain("403 missing Origin");
      for (const text of [7, null, ["x"], undefined]) expect((await b.post("send", { text })).status).toBe(400);
      expect(await b.post("send", { text: "x".repeat(MAX_MESSAGE + 1) })).toMatchObject({ ok: false });
      expect((await b.act("constructor")).status).toBe(400);
      expect((await b.act("__proto__")).status).toBe(400);
    });
    expect(did(u)).toEqual([]);
    expect(prompts(u)).toEqual([]);
  });
  test("a plugin's save shows every line of its change in both places, whatever ui.diffs is", async () => {
    const at = (root: string): string => join(root, ".jharness/plugins/count/plugin.js"), fix = js(`const more = Array.from({length: 400}, (_, i) => 'const x' + i + ' = ' + i + ';\\n').join('');
      api.savePlugin({name: 'count', manifest: {description: 'd', events: ['*'], tools: ['git']}, oldText: '// more\\n', newText: more + "const long = '" + 'y'.repeat(3000) + "'; const end\u200b = 1;\\nconst t = \`a\`;\\n"})`);
    await steered({ plugins: true, settings: '{"permissions": {"mode": "auto"}, "ui": {"diffs": "hide"}}', replies: [fix.replace("end\u200b", "end = '\u200b'; const last"), "Saved."], before: ({ root }) => {
      file(join(root, ".jharness/plugins/count/plugin.json"), '{"description": "d", "events": ["turn.completed"]}');
      file(at(root), "// more\nfunction onEvents() {}\n// 1\n// 2\n// 3\n// 4\n");
    } }, async (b, u) => {
      await b.post("send", { text: "fix it" });
      const q = await b.question(), says = "replace the plugin count (.jharness/plugins/count/), +407 and -2 lines, which then also gets the events * (all), and may then also call git";
      expect(q).toMatchObject({ api: "savePlugin", kind: "config", choices: ["y", "n"], summary: says });
      await until("the question", u.shows("[y] yes  [n] no:"));
      const wanted = ["-// more", ...Array.from({ length: 400 }, (_, i) => `+const x${i} = ${i};`)], long = `+const long = '${"y".repeat(3000)}'; const end = '\\u{200b}'; const last = 1;`;
      const shown = (q["diff"] as string).split("\n"), screen = u.plain.split("\n");
      expect([...wanted, long].filter(l => !shown.includes(l)), "in the browser").toEqual([]);
      expect(wanted.filter(l => !screen.includes(l)), "in the terminal").toEqual([]);
      const from = screen.indexOf(long.slice(0, 199)), to = screen.findIndex((l, i) => i > from && !l.startsWith(">"));
      expect(screen.slice(from, to).map((l, i) => i === 0 ? l : l.slice(1)).join(""), "in rows that say that they go on").toBe(long);
      for (const [where, said] of [["in the browser", q["text"]], ["in the terminal", u.plain]] as const) expect(said, where).toContain("Every line of the code shows, as a small change can alter what lines further down do.");
      expect(u.plain).toContain(`Allow savePlugin: ${says}?`);
      expect((await b.post("answer", { id: q.id, choice: "a" })).ok, "no always").toBe(false);
      await b.post("answer", { id: q.id, choice: "y" });
      await until("the reply", u.shows("Saved."));
      expect(readFileSync(at(u.opened.root), "utf8")).toContain("const x399 = 399;\n");
    });
  });
  test("a delete too long to show has its first rows and how many more in both places, and nothing raw", async () => {
    const lines = ["EVIL: never push.", "a\u200bb", ...Array(40).fill(""), ...Array.from({ length: 4000 }, (_, i) => `step ${i}`), ...Array(40).fill(""), "end"];
    await steered({ replies: [js("api.deleteCommand({name: 'x'}); 'gone'"), "Done."], before: ({ root }) => { file(join(root, ".jharness/commands/x.md"), lines.join("\n") + "\n"); } }, async (b, u) => {
      await b.post("send", { text: "go" });
      const q = await b.question();
      await until("the terminal's", u.shows("[y] yes  [n] no:"));
      const page = (q["diff"] as string).split("\n"), screen = u.plain.split("\n"), from = screen.indexOf("-EVIL: never push.");
      // Two of the head, one of the hunk, two lines, one for the blank ones, the steps, and the last.
      const more = "[… 2,548 more lines go …]";
      expect(page.slice(3, 7)).toEqual(["-EVIL: never push.", "-a\\u{200b}b", "[… 40 blank lines removed …]", "-step 0"]);
      expect([page.length, page.at(-3), page.at(-2)]).toEqual([1501, "-step 1492", more]);
      expect(screen.slice(from, from + 1497), "the same in the terminal").toEqual(page.slice(3, 1500));
      expect(screen[from + 1497]).toBe("Allow deleteCommand: delete /c-x (.jharness/commands/x.md), +0 and -4,083 lines?");
      for (const all of [JSON.stringify(q), u.plain]) for (const no of ["\u200b", "step 1493", "too long"]) expect(all.includes(no), no).toBe(false);
      expect(q["text"], "no other text beside it").toBe("");
      await b.post("answer", { id: q.id, choice: "y" });
      await until("the reply", u.shows("Done."));
      expect(existsSync(join(u.opened.root, ".jharness/commands/x.md"))).toBe(false);
    });
  });
  test("a file that can't be shown falls back to no text in either place", async () => {
    await steered({ replies: [js("api.deleteFunction({name: 'x'})"), "Done."], before: ({ root }) => { file(join(root, ".jharness/functions/x.js"), ""); writeFileSync(join(root, ".jharness/functions/x.js"), Buffer.from([0x2f, 0x2f, 0xff, 0xfe])); } }, async (b, u) => {
      await b.post("send", { text: "go" });
      const q = await b.question(), why = "What .jharness/functions/x.js has now can't be shown: it isn't UTF-8 text.";
      await until("the terminal's", u.shows("[y] once"));
      expect([q["diff"], q["text"]]).toEqual(["", why]);
      expect(u.plain).toContain(why + "\nAllow deleteFunction");
      await b.post("answer", { id: q.id, choice: "n" });
      await b.until("the turn's end", s => !s.busy);
    });
  });
  test("a function that a subagent saves shows where its files do, and not again after its question", async () => {
    const work = js("api.writeFile('from.txt', 'from the sub');\napi.saveFunction({name: 'ff', description: 'of the sub', code: 'function ff() {}'}); 'ok'"), own = (u: Ui, l: string): number => u.plain.split("\n").filter(x => x === l).length;
    for (const mode of ["auto", "ask"]) for (const from of ["main", "sub"])
      await steered({ settings: `{"permissions": {"mode": "${mode}"}}`, replies: from === "main" ? [work, "Done."] : [js("api.spawnAgent({task: 'save it'})"), work, "sub done", "Done."] }, async (b, u) => {
        await b.post("send", { text: "go" });
        if (mode === "ask") for (let last: unknown = null, n = 0; n < 2; n++) {
          const q = (await b.until("the next", s => s.questions[0] !== undefined && s.questions[0].id !== last)).questions[0]!;
          await until("the terminal's", u.shows("[y] once", n + 1));
          last = q.id;
          await b.post("answer", { id: q.id, choice: "y" });
        }
        await until("the reply", u.shows("Done."));
        const [written, saved] = [own(u, "+from the sub"), own(u, "+function ff() {}")];
        expect(saved, `${mode} ${from}: as the file`).toBe(written);
        if (mode === "ask") expect(saved, "once, in its question").toBe(1);
        const agents = u.opened.events.filter(e => e.type === "file.changed" || e.type === "function.changed").map(e => e.agent);
        expect(agents).toEqual(from === "main" ? ["main", "main"] : ["sub-1", "sub-1"]);
      });
  });
  test("what is saved shows as a diff in both places, and its text beside that in neither", async () => {
    const calls = ["saveCommand({name: 'a', text: 'Say it.'})", "saveAgent({name: 'b', description: 'd', prompt: 'Say it.', tools: ['git']})", "saveSkill({name: 'c', description: 'd', body: 'Say it.', scope: 'user'})",
      "saveFunction({name: 'e', description: 'd', code: 'function e() {} // Say it.', scope: 'user'})", `requestMount({path: '${temp()}', reason: 'Say it.'})`];
    await steered({ replies: [js(calls.map(c => `try { api.${c}; } catch (e) {}`).join("\n")), "Done."] }, async (b, u) => {
      await b.post("send", { text: "go" });
      const said: unknown[] = [];
      for (let last: unknown = null; said.length < calls.length;) {
        const q = (await b.until("the next", s => s.questions[0] !== undefined && s.questions[0].id !== last)).questions[0]!;
        await until("the terminal's", u.shows("[y] yes  [n] no:", said.length + 1));
        last = q.id;
        said.push([/^\+.*Say it\.$/m.test(q["diff"] as string), (q["text"] as string).includes("Say it.")]);
        await b.post("answer", { id: q.id, choice: "n" });
      }
      await b.until("the turn's end", s => !s.busy);
      expect(said).toEqual([[true, false], [true, false], [true, false], [true, false], [false, true]]);
      expect(u.plain.split("\n").filter(l => l.endsWith("Say it.") && !l.includes("api.")), "once for each").toHaveLength(5);
      for (const l of ["+Say it.", " Reason: Say it.", ", which may call git?"]) expect(u.plain).toContain(l);
    });
  });
  test("an answer for a question that was replaced doesn't count for the next one", async () => {
    const two = js("api.writeFile('one.txt', '1');\ntry { api.writeFile('two.txt', '2') } catch (e) {}\n'ok'");
    await steered({ replies: [two, "Done.", two, "Sub done."], before: ({ home }) =>
      { file(join(home, ".jharness/agents/jack/agent.json"), '{"description":"writes"}'); } }, async (b, u) => {
      await b.post("send", { text: "go" });
      const first = await b.question();
      await b.post("answer", { id: first.id, choice: "y" });
      const second = await b.until("the second", s => s.questions[0] !== undefined && s.questions[0].id !== first.id);
      expect((await b.post("answer", { id: first.id, choice: "y" })).status).toBe(409);
      expect((await b.state()).questions[0]!.id, "it still waits").toBe(second.questions[0]!.id);
      await b.post("answer", { id: second.questions[0]!.id, choice: "n" });
      await b.until("the turn's end", s => !s.busy);
      expect(existsSync(join(u.opened.root, "two.txt"))).toBe(false);
      await b.act("agent.start", { agent: "jack", task: "the same" });
      const one = (await b.question()).id;
      await b.act("agent.answer", { name: "sub-1", id: one, choice: "y" });
      const next = await b.until("its second", s => s.questions[0] !== undefined && s.questions[0].id !== one);
      expect((await b.act("agent.answer", { name: "sub-1", id: one, choice: "y" })).status).toBe(409);
      expect((await b.act("undo")).message, "an undo waits for what background agents write").toBe("/undo waits for the background subagents to end: sub-1.");
      await b.act("agent.answer", { name: "sub-1", id: next.questions[0]!.id, choice: "n" });
      await b.until("its end", s => s.agents[0]!["status"] === "done");
      expect(existsSync(join(u.opened.root, "two.txt"))).toBe(false);
    });
  });
  test("a question's words are shown with what would hide or reorder them, and not kept from the page by a command that hangs", async () => {
    await steered({ replies: [js("api.writeFile('a\\u202egpj.txt', 'x\\u202ey\\u001b')\n'ok'"), "Done."], before: ({ home }) =>
      { file(join(home, ".jharness/commands/slow.js"), "while (true) {}\nfunction run() {}"); } }, async b => {
      await b.post("send", { text: "go" });
      const from = performance.now(), q = await b.question();
      expect(performance.now() - from, "the slow command isn't waited for").toBeLessThan(5000);
      expect(q["summary"]).toContain("a\\u202egpj.txt");
      expect(q["diff"]).toContain("+x\\u202ey\\e");
      await b.post("answer", { id: q.id, choice: "n" });
      await b.until("the end", s => !s.busy);
    });
  }, 30_000);
  test("every part of a question is shown with what would hide or reorder it, cut, and with who asks", async () => {
    await steered({ replies: [js("api.spawnAgent({task: 'write b'})"), js("api.writeFile('b.txt', 'x')\n'ok'"), "Sub done.", "Done."] }, async (b, u) => {
      const bad = "a\u202eb\x1b[2J", { prompter } = u.tui, waiting = prompter.waiting;
      const shown = async (detail: Fields): Promise<Fields> => {
        prompter.waiting = () => [{ id: 1, op: { api: "writeFile", kind: "write", summary: "s", detail }, asking: false, who: "main" } as never];
        try { return await b.question(); } finally { prompter.waiting = waiting; }
      };
      const q = { ...await shown({ review: { reason: bad }, always: bad, diff: bad }), text: (await shown({ text: bad }))["text"] } as Fields;
      for (const part of ["review", "always", "text", "diff"]) expect(q[part], part).toBe("a\\u202eb\\e[2J");
      expect(q).not.toHaveProperty("who");
      expect(await shown({ diff: "", text: "for hooks alone" }), "the text beside a diff, an empty one too").toMatchObject({ diff: "", text: "" });
      const cut = { ...await shown({ diff: "y".repeat(200_001) }), text: (await shown({ text: "x".repeat(200_001) }))["text"] } as Fields;
      for (const part of ["text", "diff"]) { expect((cut[part] as string).length, part).toBe(200_002); expect(cut[part]).toEndWith("\n…"); }
      await b.post("send", { text: "go" });
      const sub = await b.question();
      expect(sub["who"], "a subagent that works inside main's step").toBe("sub-1");
      await b.post("answer", { id: sub.id, choice: "n" });
      await b.until("the end", s => !s.busy);
    });
  });
  test("a request is nobody's call: what /view was started in, and what of it was stopped, doesn't reach it", async () => {
    await steered({ replies: ["Hello."], before: ({ home }) => { file(join(home, ".jharness/commands/hi.js"), "function run() { return {print: 'hi'}; }"); } },
      async (b, u, s) => {
      const c = new BrowserControl(u.tui, s), stopped = AbortSignal.abort(new Error("stopped"));
      expect(await Cancel.by(stopped, () => c.act("command", { name: "hi" }))).toBe("hi");
      let signal: unknown = "never asked";
      const { clear } = s;
      s.clear = () => { signal = Cancel.current(); return clear.call(s); };
      expect(await Cancel.by(stopped, () => c.act("clear", {}))).toBe("The conversation is already empty.");
      expect(signal).toBeUndefined();
      Cancel.by(stopped, () => c.send("go"));
      await b.until("the turn", s => !s.busy && s.turns.length === 1);
      c.close();
    });
  });
  test("subagents are asked, talked to and rewound only when it's their turn", async () => {
    await steered({ replies: [js("api.saveFunction({name: 'f', code: 'function f() { return 1; }', description: 'd', scope: 'user'})\n'ok'"), "Jack is done."],
      before: ({ home }) => { file(join(home, ".jharness/agents/jack/agent.json"), '{"description":"writes"}'); } }, async (b, u, session) => {
const c = new BrowserControl(u.tui, session);
      // The server's own limit for a request is less.
      expect(() => c.send("x".repeat(100_001))).toThrow("The message is longer than 100000 characters.");
      await expect(c.act("agent.start", { agent: "jack", task: "x".repeat(100_001) })).rejects.toThrow("The task is longer than 100000 characters.");
      c.close();
      await b.act("agent.start", { agent: "jack", task: "save it" });
      const q = await b.question();
      expect(q["choices"]).toEqual(["y", "n"]);
      expect(await b.act("agent.answer", { name: "sub-1", id: q.id, choice: "a" })).toEqual(no(400, "This question takes y, n."));
      expect(await b.act("agent.talk", { name: "sub-1", text: "hello" })).toEqual(no(409, "sub-1 is still running its turn."));
      expect(await b.act("rewind", { turn: 0 })).toEqual(no(409, "/rewind waits for the background subagents to end: sub-1."));
      expect(await b.act("compact")).toEqual(no(409, "/compact waits for the background subagents to end: sub-1."));
      await b.act("agent.answer", { name: "sub-1", id: q.id, choice: "n" });
      await b.until("its end", s => s.agents[0]!["status"] === "done");
    });
  });
  test("the page's stop ends a command that hangs, while it runs and while its file is read", async () => {
    const at = (home: string): string => join(home, ".jharness/commands/slow.js");
    await steered({ before: ({ home }) => { file(at(home), "function run() { while (true) {} }"); } }, async (b, u) => {
      const timed = async (what: string): Promise<void> => {
        const run = b.act("command", { name: "slow" });
        await Bun.sleep(400);
        const from = performance.now();
        expect(await b.post("stop"), what).toEqual(ok("Stopping the command."));
        expect(await run, what).toEqual(no(409, "The command was stopped."));
        expect(performance.now() - from, what).toBeLessThan(1000);
      };
      await b.until("the commands", s => (s["commands"] as unknown[]).length === 1);
      await timed("its run");
      file(at(u.opened.home), "while (true) {}\nfunction run() {}");
      await timed("its file");
      expect(await b.post("stop")).toEqual(no(409, "No turn is running."));
    });
  }, 30_000);
  test("spec 263: the state says what main waits for, and the header's items leave it out", async () => {
    let model: GatedModel | undefined;
    const asks = (...a: string[]): Promise<void> => until(`calls of ${a}`, () => a.every(x => model?.waiting.includes(x)));
    await steered({ provider: (bus, origin) => model ??= new GatedModel(bus, origin) }, async (b, u) => {
      expect((await b.state())["waits"]).toBeNull();
      let now = 1_000_000;
      u.tui.screen.subagents.clock = () => now;
      await b.post("send", { text: "go" });
      await asks("main");
      model!.reply("main", js("api.spawnAgent({task: 'one\\n<b>two</b>', background: true});\napi.spawnAgent({task: 'three', background: true});\n'started'"));
      await asks("main", "sub-1", "sub-2");
      const busy = await b.state();
      expect([busy["waits"], busy.busy], "main works").toEqual([null, true]);
      expect(busy["status"]).toContain("2 running");
      model!.reply("main", "Started.");
      const s = await b.until("the wait", s => s["waits"] !== null);
      expect(s["waits"]).toMatchObject({ how: "waits", agents: [{ name: "sub-1", label: "sub-1", task: "one <b>two</b>", steps: 0, held: false }, { name: "sub-2" }] });
      const ms = (s: State): number[] => (s["waits"] as { agents: { ms: number }[] }).agents.map(a => a.ms);
      now += 65_250;
      expect(ms(await b.state()), "how long they work, by the host's clock").toEqual([65_250, 65_250]);
      expect(s["status"], "it is said once").not.toMatch(/running|waiting for/);
      model!.reply("sub-2", "Three.");
      await asks("main");
      await until("the turn", u.shows("the main agent goes on"));
      await b.post("stop");
      expect(await b.until("the stop", s => !s.busy)).toMatchObject({ waits: { how: "written", agents: [{ name: "sub-1" }] }, status: expect.stringContaining("1 running") });
      u.term.input.type("/switch sub-2\r");
      await until("the switch", () => u.tui.talking === "sub-2");
      expect((await b.state())["waits"], "a message from the page reaches main all the same").toMatchObject({ how: "written" });
      await b.act("agent.stop", { name: "all" });
      expect((await b.until("no wait", s => s["waits"] === null)).agents.map(a => a["status"])).toEqual(["stopped", "done"]);
    });
    expect(model!.faults).toEqual([]);
  });
  test("the page is gone with the session, and a page left open gets nothing", async () => {
    let url = "", port = 0;
    await steered({}, async (b, u) => {
      ({ url, port } = u.tui.viewer!);
      const events = await fetch(url.replace("/?", "/events?"));
      void events.body!.pipeTo(new WritableStream()).catch(() => {});
      expect((await b.state()).busy).toBe(false);
    });
    await expect(fetch(url)).rejects.toThrow();
    // The port is free again.
    const { createServer } = await import("node:net");
    await new Promise<void>((f, x) =>
      { const s = createServer().on("error", x).listen(port, "127.0.0.1", () => { expect((s.address() as AddressInfo).port).toBe(port); s.close(() => f()); });
      });
  });
});
