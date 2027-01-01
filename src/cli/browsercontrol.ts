// The session as the browser's control link steers it (specs 097 to 099, D-130, D-131): messages, answers, stops, modes, and the panels' actions, each the same
// as its command in the terminal, where a line says what was done.
//
// The viewer has checked the token, the host and the origin. What an answer is about is checked here: it names the question that was shown by its id, so that a
// page that is slow, was left open or sends something again never answers another one.
import { AsyncLocalStorage } from "node:async_hooks";
import { done } from "../agent/extensionchange.ts";
import type { Session } from "../agent/session.ts";
import type { CommandRunner } from "../agent/commandrunner.ts";
import { ConfigError } from "../config/check.ts";
import { pathFor } from "../config/websettings.ts";
import { SYSTEM, within } from "../events/clock.ts";
import { write, type Fields } from "../events/json.ts";
import * as P from "../events/paths.ts";
import { browserMessage } from "../host/checkpoints.ts";
import { asText, at } from "../net/jsonfields.ts";
import { statusOf, url } from "../process/buildoperations.ts";
import { Cancel, Interrupted } from "../process/cancel.ts";
import { yesNoOnly, type Operation } from "../security/operation.ts";
import type { Answer } from "../security/permissions.ts";
import { Refused, type Control } from "../web/control.ts";
import { EventFeed } from "../web/eventfeed.ts";
import { QrCode } from "../web/qrcode.ts";
import { SessionViewer } from "../web/viewer.ts";
import { Speaker } from "./abovewriter.ts";
import { forSession, type BrowserDictation } from "./browserdictation.ts";
import { MODES, TODO_ACTIONS } from "./completion.ts";
import { follow } from "./livefeed.ts";
import { word } from "./prompter.ts";
import type { Viewer } from "./seams.ts";
import { escape, text as safe } from "./terminalsafe.ts";
import { cut, notDuringTurn, STOPPED_ALREADY, type Tui } from "./tui.ts";

/** The longest message the browser may send, and the most characters of a diff or a file it is shown. */
export const MAX_MESSAGE = 100_000, MAX_SHOWN = 200_000;
/** How much of a background process's output the panel shows. */
const PANEL_OUTPUT = 4_000;
/** Spec 115: the status items of the page's header; the workspace is there already, and what main waits for has a place of its own (spec 263). */
const STATUS = ["model", "context", "agent", "mode", "otherAgents", "cache", "cost", "turn"];
/** How long the state waits for commands and agents that are being read, before it goes with those read last. */
const READ_MS = 300;
const { bad, notNow } = Refused;
/** A request is nobody's call: it runs outside those that /view, which started the viewer, and the events' publishers are in. */
const outside = AsyncLocalStorage.snapshot();

const shortened = (s: string): string => s.length > MAX_SHOWN ? s.slice(0, MAX_SHOWN) + "\n…" : s;
const stopNow = (cmd: string): Refused => notNow(notDuringTurn(cmd, "stop the turn now"));
function field(args: Fields, key: string): string {
  const v = args[key];
  if (typeof v !== "string" || P.isBlank(v)) throw bad(`"${key}" must be text`);
  return P.strip(v);
}
function short(text: string, what: string): string {
  if (text.length > MAX_MESSAGE) throw bad(`${what} longer than ${MAX_MESSAGE} characters.`);
  return text;
}
function choice(given: string): Extract<Answer, "once" | "always" | "deny"> {
  switch (P.strip(given).toLowerCase()) {
    case "y": case "yes": return "once";
    case "a": case "always": return "always";
    case "n": case "no": return "deny";
    default: throw bad("Answer y, a or n.");
  }
}
const choices = (op: Operation): string[] => yesNoOnly(op) ? ["y", "n"] : ["y", "a", "n"];
/** What the session says when it can't do something; an error that isn't of its words is a mistake of ours, which the page doesn't get. */
async function saying<T>(body: () => T | Promise<T>, refused: (message: string) => Refused = bad): Promise<T> {
  try { return await body(); }
  catch (e) {
    if (e instanceof RangeError || e instanceof ConfigError) throw bad(e.message);
    if (e instanceof Error && !(e instanceof Refused) && (e.constructor === Error || !/^(Type|Reference|Syntax)Error$/.test(e.name))) throw refused(e.message);
    throw e;
  }
}

export class BrowserControl implements Control {
  /** The subagents that answer a message of the browser's now. */
  readonly #talks = new Set<string>();
  /** The user's commands that load or run for the browser. */
  readonly #commands = new Set<AbortController>();
  #closed = false;
  #lists: { readonly commands: CommandRunner | null; readonly agents: ReadonlyMap<string, string> } = { commands: null, agents: new Map() };
  #reading: Promise<void> | null = null;
  readonly #dictation: BrowserDictation;
  constructor(private readonly tui: Tui, private readonly s: Session) { this.#dictation = forSession(s); }
  /** The viewer ended: what still runs for it is told nowhere. */
  close(): void {
    this.#closed = true;
    this.#dictation.close();
  }

  /** A dim line that says what the browser did. */
  #note(text: string): void { if (!this.#closed) Speaker.as("browser", () => this.tui.screen.browserNote(text)); }
  #logged(action: string, outcome: string): void { this.s.publish("web.control", { action, outcome }); }

  /** Spec 100: a browser tried to pair. */
  paired(host: string, ok: boolean, voided: boolean): void {
    outside(() => {
      this.#note(ok ? `a browser paired through ${host}; it can control this session until you quit`
        : `a wrong pairing code from ${host}${voided ? "; that was the fifth, so the code is void (/view makes a new one)" : ""}`);
      this.#logged("pair", ok ? "paired" : voided ? "voided" : "refused");
    });
  }

  // ---- What the page shows

  state = (): Promise<string> => outside(async () => {
    const { tui, s } = this;
    await this.#readLists();
    const held = [...s.heldQuestions()].map(([agent, op]) => ({ agent, asking: false, id: op.id, ...question(op) }));
    return write({
      busy: tui.busy, queued: tui.queued.length, mode: s.mode, status: this.#status(), branch: s.branch.head?.name ?? null, modes: MODES, waits: this.#waits(), ...this.#panels(),
      // `who` is the subagent that works inside main's step and asks; one in the background has its question held, and `agent`.
      questions: [...tui.prompter.waiting().map(({ id, op, asking, who }) => ({ id, asking, ...who !== "main" && { who }, ...question(op) })), ...held],
    });
  });
  /** Spec 263: what the main agent waits for, as the terminal's row says it; the page writes its own, and lets the seconds go on. */
  #waits(): Fields | null {
    const { subagents, waits: w } = this.tui.screen, now = subagents.clock();
    // A message from the page reaches main whoever the terminal's prompt talks to.
    return w && { how: w.how === "switch" ? "written" : w.how, agents: w.agents.map(a => ({ name: a.name, label: a.label, task: cut(a.task, 300), steps: a.steps,
      ms: Math.max(0, now - a.since), held: a.held })) };
  }
  #status(): string {
    const { tui: { screen: { statusLine } }, s } = this, { model } = s.loop.provider, { profile } = s;
    return statusLine ? statusLine.plain(STATUS) : `${profile === null || profile === model ? model : `${profile} (${model})`} · ${s.mode}`;
  }
  /** The commands and custom agents may take long to read, as a script of the user's says what it is; the questions don't wait for that. */
  async #readLists(): Promise<void> {
    this.#reading ??= (async () => {
      const { s } = this;
      // What doesn't load is reported in the terminal (/extensions).
      const [commands, agents] = await Promise.all([s.commands().catch(() => null), s.customAgents().catch(() => new Map<string, string>())]);
      this.#lists = { commands, agents };
    })().finally(() => { this.#reading = null; });
    await within(SYSTEM, READ_MS, this.#reading);
  }
  /** Spec 098: the model, agents, todos and background processes. */
  #panels(): Fields {
    const { tui: { talking }, s } = this, all = s.subagents?.list() ?? [], todos = ["main", ...all.map(a => a.name)].map(a => [a, s.plans.list(a)] as const);
    return {
      model: s.profile, pluginsOn: s.pluginsOff === null, models: [...new Set([...s.models.all.keys(), ...s.profile === null ? [] : [s.profile]])], talking, turns: s.loop.turns,
      commands: [...this.#lists.commands?.commands.values() ?? []].map(({ name, description, args }) =>
        ({ name, description: description ?? "", args: args ?? [] })),
      customAgents: [...this.#lists.agents].map(([name, description]) => ({ name, description })),
      todos: Object.fromEntries(todos.filter(([, items]) => items.length > 0).map(([a, items]) => [a, items.map(({ status, text }) => ({ status, text }))])),
      agents: all.map(a => ({ name: a.name, customAgent: a.customAgent, task: cut(a.task, 300), status: a.status, steps: a.steps, durationMs: a.durationMs,
        model: a.model, modelId: a.modelId,
        open: a.open, talkedTo: a.name === talking || this.#talks.has(a.name), current: a.current, reply: a.replyLine })),
      processes: s.processes.map(p => ({ id: p.id, tool: p.tool, op: p.op, agent: p.agent, summary: p.summary, status: statusOf(p),
        output: p.process.tail(PANEL_OUTPUT),
        ...p.process.serves !== 0 && p.process.alive && { url: url(p.process.serves) } })),
    };
  }

  // ---- What it may do

  dictation = (op: string, id: string | null, reason: string | null): string | Promise<string> => outside(() => this.#dictation.handle(op, id, reason));
  dictationChunk = (id: string, seq: number, pcm: Uint8Array): string => outside(() => this.#dictation.chunk(id, seq, pcm));

  send = (given: string): string => outside(() => {
    const t = short(P.strip(given), "The message is");
    if (t === "") throw bad("Write a message first.");
    if (t.startsWith("/")) throw bad("Slash commands aren't messages: run your /c- commands from the Commands panel, the rest in the terminal.");
    return this.#toMain(t, queued => { this.#note(queued ? "queued: " + cut(t, 80) : cut(t, 200)); this.#logged("send", queued ? "queued" : "started"); })
      ? "Queued: it goes to the main agent when this turn ends." : "Sent to the main agent.";
  });
  /** Says whether it waits for the turn that runs. */
  #toMain(text: string, told: (queued: boolean) => void): boolean {
    const queued = this.tui.sendBeside(this.s, text, told);
    if (queued === null) throw notNow("The session is ending.");
    return queued;
  }
  /** As Esc: the queue stays, and its messages go next. */
  stop = (): string => outside(() => {
    const { tui, s } = this, n = tui.queued.length;
    if (!tui.busy) {
      // A command that hangs belongs to no turn, and the terminal's Esc doesn't reach it.
      if (this.#commands.size === 0) throw notNow("No turn is running.");
      for (const c of this.#commands) c.abort(new Interrupted("The command was stopped."));
      s.stopCommands();
      return "Stopping the command.";
    }
    const turn = tui.mayStop(s);
    if (turn === null) return STOPPED_ALREADY;
    this.#note("stop the turn");
    this.#logged("stop", "stopped");
    s.loop.interrupt(turn);
    tui.prompter.cancelHeld();
    return `Stopping the turn${n === 0 ? "." : n === 1 ? "; the queued message goes next." : `; the ${n} queued messages go next.`}`;
  });
  answer = (id: number, given: string): string => outside(() => {
    const a = choice(given);
    try { this.tui.prompter.answer(id, a, "browser"); }
    catch (e) {
      if (e instanceof RangeError) throw bad(e.message);
      // Spec 120: another answer came first, or the question is over; the page is told.
      this.#logged("answer", "late");
      throw notNow((e as Error).message);
    }
    this.#logged("answer", a);
    return "Answered.";
  });
  mode = (mode: string): Promise<string> => outside(async () => {
    const { tui, s } = this;
    if (!MODES.includes(mode)) throw bad(`The mode is one of ${MODES.join(", ")}.`);
    if (!await saying(() => s.switchMode(mode, "user"), notNow)) return `The mode is already ${mode}.`;
    // Spec 099: the page asked first; the terminal says it plainly.
    this.#note(mode === "auto" ? "mode auto: every change now runs without asking (/mode ask turns it off)" : "mode " + mode);
    this.#logged("mode", mode);
    void tui.screen.statusLine?.refreshNow();
    return `The mode is ${mode}.`;
  });
  act = (action: string, args: Fields): Promise<string> => outside(async () => {
    const act = Object.hasOwn(this.#acts, action) ? this.#acts[action]! : null;
    if (act === null) throw bad("unknown action " + action);
    const said = await act(args);
    this.#logged(action, "done");
    return said;
  });

  readonly #acts: Readonly<Record<string, (args: Fields) => string | Promise<string>>> = {
    "agent.start": async args => {
      const { s } = this, agent = field(args, "agent"), task = short(field(args, "task"), "The task is");
      const name = await saying(() => s.subagents?.startForUser(agent, task) ?? Promise.reject(new Error("this session has no subagents")));
      this.#note(`/a-${agent} ${cut(task, 80)} (${name})`);
      return `Started ${agent} as ${name}.`;
    },
    "agent.stop": async args => {
      const { subagents } = this.s, name = field(args, "name");
      if (name === "all") {
        const stopped = await subagents?.stopAll() ?? [];
        if (stopped.length === 0) throw notNow("No subagent is running.");
        this.#note("/stop all");
        return `Stopped ${stopped.join(", ")}.`;
      }
      if (!await subagents?.stop(name)) throw notNow(name + " isn't running.");
      this.#note("/stop " + name);
      return `Stopped ${name}.`;
    },
    // Spec 148: the card's Close.
    "agent.close": async args => {
      const { subagents } = this.s, name = field(args, "name");
      if (this.#talks.has(name)) throw notNow(name + " is answering the browser; close it once its turn ends.");
      let said: string;
      try { said = await saying(() => { if (subagents === null) throw new Error(`no subagent ${name} in this session`);
        return subagents.closeByUser(name, "browser"); }); }
      catch (e) { throw e instanceof Refused ? notNow(e.message + ".") : e; }
      this.#note("/close " + name);
      return said;
    },
    // The browser answers the question that it was shown, and no other one of the same agent's.
    "agent.answer": async args => {
      const { s } = this, name = field(args, "name"), id = field(args, "id"), given = field(args, "choice"), q = s.heldQuestions().get(name);
      const late = (no: string): Refused => { this.#logged("agent.answer", "late"); return notNow(no); };
      if (q?.id !== id) throw late(await saying(() => s.answerRefusal(name, id)) ?? name + " isn't waiting for an answer.");
      const a = choice(given);
      if (!choices(q).includes(given[0]!.toLowerCase())) throw bad(`This question takes ${choices(q).join(", ")}.`);
      const no = s.answerWith(name, id, a);
      if (no !== null) throw late(no);
      this.#note(`answered ${name}: ${q.api}: ${word(a)}`);
      return `Answered ${name}.`;
    },
    "agent.talk": args => {
      const { tui, s: { subagents } } = this, name = field(args, "name"), text = short(field(args, "text"), "The message is");
      if (name === tui.talking) throw notNow(`The terminal is talking to ${name}; write there, or /switch main first.`);
      if (!subagents?.isOpen(name)) throw notNow(name + " is closed or unknown; start a new subagent instead.");
      if (subagents.running().includes(name) || this.#talks.has(name)) throw notNow(name + " is still running its turn.");
      this.#talks.add(name);
      this.#note(`to ${name}: ${cut(text, 160)}`);
      // It goes on beside the request; each way it can end is told here.
      void subagents.talk(name, text).then(r => { if (r.stopReason !== "done") this.#note(`${name}'s turn ended: ${r.stopReason}`); },
        (e: unknown) => this.#note(`${name}: ${(e as Error).message}`)).finally(() => { this.#talks.delete(name); });
      return `Sent to ${name}; its reply shows in the timeline.`;
    },
    todo: async args => {
      const agent = field(args, "agent"), what = field(args, "change");
      if (!TODO_ACTIONS.includes(what)) throw bad('"change" is add, done or remove');
      const value = field(args, "value"), changed = await saying(() => this.s.changeTodos(agent, what, value));
      this.#note(`/todos ${agent} ${what} ${cut(value, 80)}`);
      return `Changed ${agent}'s todo list: ${changed}.`;
    },
    // Spec 128: the text of a "send" action comes back for the message box; nothing is sent.
    "plugin.action": async args => {
      const { plugins } = this.s, name = field(args, "plugin"), id = field(args, "id");
      if (plugins === null) throw bad("No plugins are loaded.");
      const text = await saying(() => plugins.pick(name, id, "browser"));
      this.#note(`/plugins ${name} ${id}`);
      return text ?? `Plugin ${name} runs ${id}.`;
    },
    "plugin.toggle": async args => {
      const { plugins } = this.s, name = field(args, "plugin"), { on } = args;
      if (typeof on !== "boolean") throw bad('"on" must be true or false');
      if (plugins === null) throw bad("No plugins are loaded.");
      await saying(() => plugins.toggle(name, on, "browser"));
      this.#note(`/plugins ${on ? "on" : "off"} ${name}`);
      return `Plugin ${name} is ${on ? "on" : "off"}.`;
    },
    "plugins.reload": async () => {
      const { plugins, pluginsOff: off } = this.s;
      if (plugins === null) throw notNow(`${off === null ? "Plugins are off for this session" : off.slice(0, 1).toUpperCase() + off.slice(1)}; nothing loads.`);
      const changes = await saying(() => plugins.reload("browser"), notNow);
      this.#note("/plugins reload" + (changes.length === 0 ? ": nothing changed" : ""));
      for (const c of changes) this.#note("  " + done(c));
      return changes.length === 0 ? "Plugins: nothing changed since they loaded." : changes.map(done).join("; ") + ".";
    },
    "process.stop": async args => {
      const { builds } = this.s, id = field(args, "id");
      if (id === "all") {
        const stopped = await builds.stopAll();
        if (stopped.length === 0) throw notNow("No background process is running.");
        this.#note("/processes stop all");
        return `Stopped ${stopped.join(", ")}.`;
      }
      await saying(() => builds.stopProcess(id));
      this.#note("/processes stop " + id);
      return `Stopped ${id}.`;
    },
    // Spec 171 (D-207): as /model: at once while a request waits to be sent again, queued during the rest of a turn, else now.
    model: async args => {
      const name = field(args, "name"), m = await this.tui.modelDuringTurn(this.s, name);
      if (!/^(Model: |Switched to |\/model )/.test(m)) throw bad(m);
      this.#note(`/model ${name} — ${m}`);
      return m.startsWith("Model: ") ? m + "." : m.replace("Esc stops the turn now", "stop the turn to switch now");
    },
    rewind: async args => {
      const { turn: n } = args;
      if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n >= 2 ** 31) throw bad('"turn" must be a turn number');
      this.#alone("/rewind");
      // Never forced: files that changed since are the terminal's to decide about.
      const said = browserMessage(await saying(() => this.s.loop.rewind(n)));
      this.tui.screen.statusLine?.recount();
      this.#note(`/rewind ${n} — ${said}`);
      return said;
    },
    undo: async () => {
      this.#alone("/undo");
      const said = browserMessage(await saying(() => this.s.loop.undo()));
      this.tui.screen.statusLine?.recount();
      this.#note("/undo — " + said);
      return said;
    },
    clear: async () => {
      if (this.tui.busy) throw stopNow("/clear");
      const n = await saying(() => this.s.clear()), said = n === 0 ? "The conversation is already empty."
        : `Cleared ${n} message${n === 1 ? "" : "s"} from the conversation; your files are unchanged.`;
      this.#note("/clear — " + said);
      return said;
    },
    compact: () => {
      if (this.tui.stopping) throw notNow("The session is ending.");
      this.#alone("/compact");
      this.#note("/compact");
      this.tui.startCompact(this.s);
      return "Compacting: the terminal and the timeline show the result; messages queue until it ends.";
    },
    command: async args => {
      const { s } = this, name = field(args, "name"), more = short(P.strip(asText(args["args"])), "The arguments are"),
        stop = new AbortController();
      // Loading runs the scripts of the user's that say what they are, which may hang as well as a run.
      this.#commands.add(stop);
      let x;
      try {
        x = await Cancel.by(stop.signal, async () => {
          const runner = await saying(() => s.commands());
          if (!runner.commands.has(name)) throw bad(`No command /c-${name}.`);
          return saying(() => runner.run(name, more), notNow);
        });
      } catch (e) { throw stop.signal.aborted ? notNow("The command was stopped.") : e; }
      finally { this.#commands.delete(stop); }
      if (stop.signal.aborted) throw notNow("The command was stopped.");
      this.#note(`/c-${name}${more === "" ? "" : " " + cut(more, 80)}`);
      if (x.print !== null) return x.print;
      if (x.prompt === null || P.isBlank(x.prompt)) return `/c-${name} did nothing.`;
      return this.#toMain(x.prompt, () => {}) ? `Queued: /c-${name} goes to the main agent when this turn ends.` : `Sent /c-${name} to the main agent.`;
    },
    // It only reads, and nothing is noted in the terminal. A running turn holds the loop, so it waits for none.
    diff: async () => {
      if (this.tui.busy) throw notNow("The last diff shows once the main agent's turn ends.");
      const d = await saying(() => this.s.loop.lastTurnDiff()), note = await this.s.loop.lastTurnNote(d), shown = shortened(d);
      return shown + (shown === "" || shown.endsWith("\n") || note === "" ? "" : "\n") + note;
    },
  };
  /** What changes the conversation or the files back waits for turns and for background subagents, whose writes it would race. */
  #alone(cmd: string): void {
    if (this.tui.busy) throw stopNow(cmd);
    const running = this.s.subagents?.running() ?? [];
    if (running.length > 0) throw notNow(`${cmd} waits for the background subagents to end: ${running.join(", ")}.`);
  }
}
/** A question as the page shows it: its words may come from anywhere, and what would reorder or hide them is made visible, as in the terminal. */
function question(op: Operation): Fields {
  const d = op.detail ?? {}, always = d["always"], file = asText(d["text"]);
  // The page shows the letters of what JHarness keeps in its folder in the order of the text, whatever their script.
  const code = file !== "" && /(^|\/)\.jharness\//.test(asText(d["path"]));
  return { api: escape(op.api), summary: escape(op.summary), kind: op.kind, diff: safe(shortened(asText(d["diff"]))),
    review: safe(asText(at(d, "review", "reason"))),
    text: safe(shortened(asText(d["text"], asText(d["plan"], asText(d["note"]))))), ...typeof always === "string" && { always: escape(always) }, ...code && { code }, choices: choices(op) };
}

/** What /view starts: the page of this session, with a control link for a UI that can take what the browser does. */
export async function openViewer(tui: Tui, s: Session, control: boolean): Promise<Viewer> {
  const { web } = s.settings, feed = new EventFeed(), c = control ? new BrowserControl(tui, s) : undefined;
  // Spec 100: host names let other devices in; a fixed port keeps a `tailscale serve` mapping valid across runs.
  const v = new SessionViewer(feed, web.port,
    { control: c, remote: web.hosts.length > 0 ? { hosts: web.hosts, path: pathFor(web, P.fileName(s.workspace) ?? "jharness") } : undefined });
  const close = async (): Promise<void> => { c?.close(); await v.close(); };
  try { await follow(s, l => feed.add(l)); }
  catch (e) { await close(); throw e; }
  return {
    port: v.port, url: v.url, controlUrl: v.controlUrl, close,
    remote: v.remote && { path: v.remote.path, url: v.remoteUrl!, controlUrl: v.remoteControlUrl! },
    pair(color) { const url = v.pairUrl(v.newPairingCode()); return { url, code: QrCode.of(url).terminal(2, color) }; },
  };
}
