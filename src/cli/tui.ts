// The terminal UI (AC-03, AC-05): the prompt, which stays while the main agent's turn runs beside it; the turns, the messages that wait for one, and what they
// print. The commands are in commands.ts, /follow, /answer and /switch in talking.ts, the events in eventprinter.ts, and the rows at the bottom in screen.ts.
//
// Three things run beside each other: `#loop`, which reads the prompt and runs commands; `#work`, which runs the main agent's turns one after another; and the
// events of all agents. Only `#loop` reads the terminal, but for the questions that it lets ask meanwhile.
import { summaries } from "../security/operation.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { ConfigError } from "../config/check.ts";
import { AA } from "../config/theme.ts";
import { draftHook, hookQuestion, saveHook } from "../agent/hookdraft.ts";
import * as Hook from "../agent/hookfromrule.ts";
import { line as refusedLine } from "../agent/instructionfiles.ts";
import { cut as cutTo, oneLine } from "../agent/javatext.ts";
import type { Session } from "../agent/session.ts";
import type { TurnResult } from "../agent/turnstop.ts";
import type { Options as EngineOptions } from "../engine/engine.ts";
import type { Event } from "../events/bus.ts";
import { Bell, SYSTEM, within } from "../events/clock.ts";
import * as Environment from "../events/environment.ts";
import * as P from "../events/paths.ts";
import { projectFolder } from "../events/sessionlog.ts";
import { projectToolLine, updateLines } from "../process/tooldefinitions.ts";
import { AboveWriter, Speaker } from "./abovewriter.ts";
import { Commands, modelName } from "./commands.ts";
import * as Style from "./commandstyle.ts";
import { complete } from "./completion.ts";
import { EventPrinter, FollowAll } from "./eventprinter.ts";
import { HELP } from "./helptext.ts";
import { History } from "./history.ts";
import { ctrl } from "./keys.ts";
import { LineReader } from "./linereader.ts";
import type { MainNow } from "./mainwaits.ts";
import { TerminalPrompter } from "./prompter.ts";
import { Screen } from "./screen.ts";
import type { Dictation, Extras, Viewer } from "./seams.ts";
import { Styler, truecolor } from "./styler.ts";
import { ALL, Talking } from "./talking.ts";
import type { Tty } from "./terminal.ts";
import { escape, text as safe } from "./terminalsafe.ts";
import { wrapHelp, wrapText } from "./wrap.ts";

/** How often HEAD is read again for a branch changed outside JHarness (spec 137). */
const BRANCH_CHECK_MS = 2000;
/** How long the end waits for the turn that it stopped. */
const STOP_MS = 30_000;
/** xterm's modifyOtherKeys, so that Shift+Enter is reported (D-051); only while the prompt reads. */
const MODIFY_KEYS_ON = "\x1b[>4;1m", MODIFY_KEYS_OFF = "\x1b[>4m";
export const TYPED_AHEAD = "Typed while it ran; Enter sends it.";
/** Under a message that the model never answered: it is in the history (spec 171). */
export const KEPT = "Your message is kept: ↑ brings it back, Enter sends it again.";
/** What a second stop right after the first is told: the turn it meant is over. */
export const STOPPED_ALREADY = "The turn is stopped, and the queued message has just started; stop again to stop that.";

/** 1 line, 2 lines. */
export const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;
export const cut = (s: string, max: number): string => cutTo(oneLine(P.strip(s)), max);
/** Spec 129 (D-163): the prompt's history for a project, next to its permissions.json. */
export const historyFile = (home: string, workspace: string): string => P.resolve(home, `.jharness/projects/${projectFolder(workspace)}/history`);
/** Spec 069: the mode after `m` for Shift+Tab; auto goes back to ask. */
export const nextMode = (m: string): string => m === "ask" ? "accept-edits" : m === "accept-edits" ? "plan" : "ask";
export const notDuringTurn = (cmd: string,
  stop: string): string => `${cmd} can't run during the main agent's turn; send it again when the turn ends, or ${stop}.`;
/** Spec 206: the line that names the log of the models' requests and responses. */
export const bodiesLine = (path: string): string => "▸ model request and response bodies are logged to " + path;
/**
 * Spec 154 (D-190): keys typed ahead as text for the prompt, never a line that sends itself. Backspace takes the character before it away, Tab is a space, and
 * an Enter joins what is around it with one space.
 */
export function typedAheadText(keys: string): string {
  const out: string[] = [];
  let enter = false;
  for (const c of keys) {
    if (c === "\r" || c === "\n") { enter = true; continue; }
    if (c === "\x7f" || c === "\b") out.pop();
    else {
      if (enter && out.length > 0 && out.at(-1) !== " " && c !== " ") out.push(" ");
      out.push(c === "\t" ? " " : c);
    }
    enter = false;
  }
  return out.join("");
}

export interface TuiOptions extends Extras {
  /** For NO_COLOR and COLORTERM. */
  readonly env?: (name: string) => string | undefined;
  /** How long after a stop that let a queued message start another stop is taken for the first one's double. */
  readonly stopAgainMs?: number;
  /** For the status script's engine. */
  readonly engine?: EngineOptions;
  /** For tests: right before the prompt reads. */
  readonly beforeRead?: () => void | Promise<void>;
}

export class Tui {
  readonly reader: LineReader;
  /** Whether the prompt stays during turns: on every terminal but a dumb one. */
  readonly live: boolean;
  readonly styler: Styler;
  readonly prompter: TerminalPrompter;
  readonly printer = new EventPrinter(this);
  readonly followAll = new FollowAll(this);
  readonly talk = new Talking(this);
  readonly screen: Screen;
  readonly commands = new Commands(this);
  readonly engine: EngineOptions;
  readonly extras: Extras;
  readonly #out: AboveWriter;
  /** The session that runs, once it is shown. */
  session: Session | null = null;
  dictation: Dictation | null = null;
  viewer: Viewer | null = null;
  /** What shows of the event stream (spec 176), and whether the model's thinking does. */
  events = "steps";
  showThinking = false;
  /** How much of a file's change shows: "show", "short" or "hide" (spec 260). */
  diffs = "show";
  /** Shift+Tab switches the mode now, and prints its own line. */
  quietMode = false;
  /** The subagent that /follow shows, ALL for every agent, or null. */
  get following(): string | null { return this.#following; }
  set following(who: string | null) {
    this.#following = who;
    // The row that says what main waits for names /follow only while it isn't on.
    this.screen.redraw();
  }
  #following: string | null = null;
  /** The subagent that the prompt talks to, and the name it goes by if it has one (specs 032 and 152). */
  talking: string | null = null;
  talkingName: string | null = null;
  /** The last reply's Markdown, for /copy. */
  lastReply: string | null = null;
  /** The program ends. */
  ending = false;
  #debug = false;
  /** The dictation key's name. */
  keyName = "Ctrl+G";
  readonly #change = new Bell();
  /** What starts turns runs in the context the UI was made in, not in that of an event's publisher. */
  readonly #own = AsyncLocalStorage.snapshot();

  constructor(readonly terminal: Tty, history: string | null, private readonly o: TuiOptions = {}) {
    const env = o.env ?? Environment.get;
    this.live = !terminal.dumb;
    this.engine = o.engine ?? {};
    this.extras = o;
    this.reader = new LineReader(terminal, new History(history));
    this.#out = new AboveWriter(text => {
      if (this.live) this.reader.display.print(text.replaceAll("\n", "\r\n")); else terminal.write(text);
    }, this.reader, () => terminal.columns);
    this.styler = new Styler(this.live && !env("NO_COLOR"), truecolor(env("COLORTERM")));
    this.styler.width = () => terminal.columns > 1 ? terminal.columns : 80;
    this.prompter = new TerminalPrompter(this.reader, this.styler, this.#out);
    this.prompter.typedAhead = keys => this.typedAhead(keys);
    this.screen = new Screen(this);
    this.reader.completer = words => complete(words, { session: this.session, mainHeld: this.prompter.holding,
      blocks: this.styler.blocks.map(b => b.number).reverse() });
    this.#bindKeys();
    terminal.onStop(() => this.#suspend());
    terminal.onDropped(() => { this.#drawAnew(); this.prompter.askAgain(); });
    terminal.input.onEscape = () => { this.#escaped = this.busy && this.session ? this.session.loop.turnGeneration : "none"; };
  }

  // ---- What is printed

  /** Text as it is, but styled: only what `Styler` made, or text that was made safe. */
  raw(styled: string): void { this.#out.write(styled); }
  print(styled: string): void { if (this.midLine) this.#mid = null; this.#out.write(styled + "\n"); }
  /** A line that is no part of the reply: it ends the reply's last line first, if that came without its end. */
  ownLine(styled: string): void { if (this.midLine) this.print(""); this.print(styled); }
  /** A line of plain text, or several. */
  say(text: string): void { this.print(safe(text)); }
  dim(text: string): void { this.print(this.styler.dim(text)); }
  step(text: string): void { this.print(this.styler.step(text)); }
  warn(text: string): void { this.print(this.styler.warn(text)); }
  error(text: string): void { this.print(this.styler.error(text)); }
  /** Lines from beside the conversation: above the prompt while it is read. */
  line(styled: string): void { if (this.reader.reading) this.reader.printAbove(styled); else this.ownLine(styled); }
  /** Prose wrapped at words for the window. */
  wrap(text: string): string { return wrapText(text, this.terminal.columns); }
  /** What must stay one line, whatever is in it. */
  oneLine(text: string): string { return escape(text); }
  help(): string { return wrapHelp(HELP.replace("  Ctrl+G  ", `  ${this.keyName}  `), this.terminal.columns); }
  /** Writes the clipboard by OSC 52, which the user's own terminal takes, over SSH too (spec 068). */
  toClipboard(text: string): void { this.terminal.write(`\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`); }
  /** The thin line across the screen, one column short, so that it never wraps (specs 067 and 112). */
  #rule(): string { return this.styler.dim("─".repeat(Math.max(1, this.terminal.columns - 1))); }

  // ---- Keys

  #bindKeys(): void {
    const { reader: r } = this, { widgets, keys, buffer } = r;
    // Tab on a lone "/" prints the help above the prompt (spec 024); otherwise it completes.
    widgets.set("jharness-tab", () => {
      if (P.strip(buffer.text) !== "/") return r.run("complete-word");
      r.printAbove(this.help().trimEnd());
      return true;
    });
    keys.bind("jharness-tab", "\t");
    if (!this.live) return;
    // Alt+Enter and Ctrl-J make a new line, as do Shift, Alt and Ctrl+Enter where the terminal reports them (specs 009 and 014).
    widgets.set("jharness-newline", () => { buffer.insert("\n"); });
    keys.bind("jharness-newline", "\x1b\r", "\n");
    for (let modifier = 2; modifier <= 8; modifier++) keys.bind("jharness-newline", `\x1b[27;${modifier};13~`, `\x1b[13;${modifier}u`);
    widgets.set("jharness-esc", () => {
      // Esc while dictating ends that only, and while following all it goes back to the main view; the next one stops a turn.
      if (this.dictation?.cancel()) return;
      if (this.following === ALL) this.talk.unfollowAll(); else this.escStopsMainTurn();
    });
    keys.bind("jharness-esc", "\x1b", "\x1b[27u");
    widgets.set("jharness-mode", () => this.#cycleMode());
    keys.bind("jharness-mode", "\x1b[Z", "\x1b[9;2u");
    widgets.set("jharness-dictate", () => { this.dictation?.toggle(); });
    keys.bind("jharness-dictate", ctrl("G"), "\x1b[103;5u");
    r.suspend = async () => { this.terminal.askStop(); };
  }
  /** Shift+Tab (spec 069): what is typed stays, and one line above the prompt says the new mode. */
  #cycleMode(): void {
    const { session: s } = this;
    if (s === null) return;
    const next = nextMode(s.mode);
    this.quietMode = true;
    try { s.switchMode(next, "user"); }
    catch (e) { this.reader.printAbove(this.styler.error(escape("▸ " + (e as Error).message))); return; }
    finally { this.quietMode = false; }
    this.reader.printAbove(this.styler.dim(next === "plan" ? "▸ plan mode on" : "▸ mode " + next));
    this.screen.statusLine?.request();
  }
  /** Ctrl-C and Ctrl-Z where the prompt doesn't read them: a watched subagent, a command. */
  key(which: "interrupt" | "suspend"): void { if (which === "suspend") this.terminal.askStop(); else this.interrupt(); }
  /** Runs what a command takes long for; Esc and Ctrl-C end it. */
  stoppable<T>(body: () => Promise<T>): Promise<T> { return this.talk.watched(() => this.interrupt(), body); }
  /** Ctrl-C while a command runs ends what it does. */
  interrupt(): void {
    const { session: s } = this;
    if (s === null || !this.#commanding) return;
    s.stopCommands();
    // A turn beside it goes on; a compaction of the command's own ends.
    if (!this.busy) s.loop.interrupt();
  }
  #commanding = false;
  async #suspend(): Promise<void> {
    this.reader.display.close();
    this.terminal.write("\r\n");
    await this.terminal.stop();
    this.#drawAnew();
  }
  /** Draws what is at the bottom on a screen that holds something else now, or only a part of what was written. */
  #drawAnew(): void {
    this.reader.display.restart();
    this.screen.redraw();
    this.reader.redrawAll();
    if (this.#prompting) this.terminal.write(MODIFY_KEYS_ON);
  }
  /** Puts text into the prompt at the cursor, with spaces around it, or into the next one; it is never sent by itself. */
  insertText(text: string): void {
    const { buffer: b } = this.reader;
    if (!this.#prompting) { this.#restore = (this.#restore === null ? "" : this.#restore + " ") + text; return; }
    const blank = (c: string): boolean => c === "" || P.isBlank(c);
    b.insert((blank(b.previous) ? "" : " ") + text + (blank(b.next) ? "" : " "));
    b.keep();
    this.reader.redisplay();
  }

  // ---- The session on the screen

  setEvents(level: string): void {
    this.events = level;
    // Spec 113: at none, neither do the code blocks show that the agent runs.
    this.styler.hideRunCode = level === "none";
  }
  /** --debug (spec 021): every event and the thinking. */
  debug(): void { this.#debug = true; }
  /** Events that come while the screen starts, which clearing it would take away; null once they showed. */
  #kept: Event[] | null = null;
  readonly #onEvent = (e: Event): void => {
    if (this.#kept !== null) { this.#kept.push(e); return; }
    // Subagents and plugins speak for themselves; the rest comes from the main agent's turn, or from the command that caused it.
    if (/^(?:sub|plugin)-/.test(e.agent)) Speaker.as(e.agent, () => this.printer.onEvent(e)); else this.printer.onEvent(e);
    this.#change.ring();
  };
  /** Ends at the next event, question or end, or after a moment. */
  async change(): Promise<void> { await this.#change.wait(SYSTEM, 100); }

  async run(s: Session): Promise<void> {
    const { styler, screen, prompter, live } = this, { ui } = s.settings;
    this.session = s;
    this.setEvents(this.#debug ? "all" : ui.events);
    this.showThinking = this.#debug || ui.thinking === "show";
    this.diffs = ui.diffs;
    // A theme that is missing or broken has become the default; a line says so.
    styler.theme = s.theme.theme;
    this.#kept = [];
    const notices = s.showOn(this.#onEvent), key = live ? this.o.dictationKey?.(ui.dictationKey, this.reader.keys) : undefined;
    if (key) {
      // The old key only beeps then: one that once dictated shouldn't drop what is typed.
      if (key.sequence !== ctrl("G")) { this.reader.keys.bind("beep", ctrl("G")); this.reader.keys.bind("jharness-dictate", key.sequence); }
      this.keyName = key.name;
    }
    prompter.onWaiting = op => {
      s.publish("question.waiting", { api: op.api, ...summaries(op) });
      // In the main chat the question takes the prompt at once; what was typed comes back after it (spec 067).
      if (this.talking === null) this.#wakeForQuestion();
    };
    prompter.onEnded = (op, outcome) => s.publish("question.wait_ended", { api: op.api, outcome });
    prompter.onAsking = asking => screen.asking(asking);
    try {
      await screen.start(s);
      s.branch.watch(BRANCH_CHECK_MS);
      this.dictation = screen.on ? this.o.dictation?.(this, s) ?? null : null;
      screen.clear();
      // The rows at the bottom take their place while nothing is on the screen that would move up for them.
      await screen.statusLine?.refreshNow();
      this.#banner(s);
      await this.#out.wrapping(() => this.#startLines(s, notices, key?.warning ?? null));
      const kept = this.#kept;
      this.#kept = null;
      for (const e of kept) this.#onEvent(e);
      await screen.startAtBottom();
      if (s.subagents) s.subagents.onFinished = () => this.#own(() => this.#subagentFinished());
      await this.#loop(s);
    } finally {
      await this.#stopTurns(s);
      if (s.subagents) s.subagents.onFinished = () => {};
      this.dictation?.cancel();
      screen.stop();
      await this.viewer?.close();
      this.viewer = null;
    }
    try { this.reader.history.save(); }
    catch (e) { this.say("could not save history: " + (e as Error).message); }
  }
  #banner(s: Session): void {
    const ttl = s.loop.provider.cacheTtl;
    this.print(escape(`JHarness in ${s.workspace} · model ${modelName(s)}${ttl !== null ? ` (prompt cache ${ttl})` : ""}${s.agent !== null ? " · agent " +
      "" + s.agent.name : ""}` +
      `${s.offline ? " · offline" : ""} · /help for commands`));
    this.dim(escape("Session log: " + s.logPath));
    if (s.bodyLogPath !== null) this.dim(escape(bodiesLine(s.bodyLogPath)));
  }
  /** What the start has to say; `notices` came before this screen listened. */
  async #startLines(s: Session, notices: readonly string[], keyWarning: string | null): Promise<void> {
    const error = (text: string): void => this.error(escape(text)), { resumed: r, theme: { theme, problem } } = s;
    if (r !== null) {
      const { conversation, turn, session, firstPrompt } = r.state, last = oneLine(P.strip(conversation.findLast(m => m.role === "assistant")?.content ?? ""));
      this.say(escape(`${r.fork ? "Forked from" : "Resumed"} ${session}: ${turn} ${turn === 1 ? "turn" : "turns"}, ${conversation.length} messages` +
        `${firstPrompt !== null ? `; it began with "${cut(firstPrompt, 80)}"` : ""}.`));
      if (last !== "") this.dim(escape("Last reply: " + cut(last, 300)));
      this.say("Earlier turns can't be undone with /undo or /rewind here.");
    }
    if (s.reviewerLine !== null) this.say(escape(s.reviewerLine));
    if (s.tools.project.length > 0) this.say(escape("Project tools: " + s.tools.project.map(projectToolLine).join("; ")));
    for (const [name, why] of s.tools.errors) error(`Tool ${name} is unavailable: ${why}`);
    for (const l of updateLines(s.toolUpdates)) this.dim(escape(l));
    for (const x of s.instructions.refused) error(refusedLine(x));
    this.contextLine(s);
    for (const [f, why] of s.hooks.errors) error(`Hook ${f}  broken: ${why}`);
    const plugins = s.plugins?.list() ?? [];
    if (plugins.length > 0) this.say(escape(`Plugins: ${plugins.map(p => p.name).join(", ")} (/plugins)`));
    for (const [f, why] of s.plugins?.errors ?? []) error(`Plugin ${f} isn't loaded: ${why}`);
    if (problem !== null) error(`Theme ${s.settings.ui.theme} is unavailable, so the default is used: ${problem}`);
    else if (theme.textContrast < AA) error(`Theme ${theme.name}: text on its background is ${theme.textContrast.toFixed(1)}:1, under WCAG AA's 4.5:1.`);
    for (const n of notices) error("▸ " + n);
    if (keyWarning !== null) error(keyWarning);
    if (this.screen.problem !== null) error(this.screen.problem);
    this.screen.problem = null;
  }
  /** Spec 066: what the server said about the model's context; a guess, or a smaller window than set, is a warning. */
  contextLine({ contextNotice: n }: Session): void {
    if (n === null) return;
    if (n.startsWith("Context window:")) this.dim(this.wrap(escape(n))); else this.error(this.wrap(escape("▸ " + n)));
  }
  /** Spec 067: the status line's agent follows /switch. */
  showAgent(name: string, label: string | null = null): void {
    const { statusLine } = this.screen;
    if (statusLine === null) return;
    statusLine.state.agent = name;
    statusLine.state.agentLabel = label;
    this.screen.redraw();
    void statusLine.refreshNow();
  }
  /** From /follow all, or nothing, to one subagent: the others' lines that aren't over print first. */
  followOnly(name: string): void { this.followAll.stop(); this.following = name; }

  // ---- The prompt

  /** Whether the main prompt is read now, and not a question. */
  #prompting = false;
  /** Text that the next prompt starts with. */
  #restore: string | null = null;
  #typedAhead = "";
  /** A question waits to take the prompt; on a dumb terminal, a subagent's reply does. */
  #answerNow = false;
  #delivering = false;
  get questionWaiting(): boolean { return this.#answerNow; }
  typedAhead(keys: string): void { this.#typedAhead += keys; }
  /** Spec 128: a plugin's action gives the user a text to edit and send, or not. */
  fillInput(text: string): void { this.#restore = text; }
  /** > , or `sub-2> ` while talking to a subagent, and `tester (sub-2)> ` for one with a name; under the thin line on a live terminal. */
  promptText(): string {
    const { talking: t, talkingName: n } = this, p = t === null ? "> " : `${n === null ? t : `${n} (${t})`}> `;
    return this.live ? `${this.#rule()}\n${p}` : p;
  }
  /** A signal ends the program: the prompt or question that is read now ends, and the loop. */
  end(): void {
    this.ending = true;
    this.prompter.endAsking();
    this.terminal.input.stop();
    this.#change.ring();
  }

  async #readPrompt(): ReturnType<LineReader["readLine"]> {
    const { live, reader, terminal } = this, ahead = typedAheadText(this.#typedAhead);
    this.#typedAhead = "";
    if (ahead !== "") {
      this.#restore = (this.#restore ?? "") + ahead;
      this.dim(TYPED_AHEAD);
    }
    this.#out.endLine();
    await this.o.beforeRead?.();
    const initial = this.#restore ?? "";
    this.#restore = null;
    if (live) terminal.write(MODIFY_KEYS_ON);
    // Spec 123 (F-06): a message sent while a turn runs waits in the queue; it leaves the screen now and shows again when it goes.
    reader.eraseSent = !live ? null : typed => this.busy && this.talking === null && !P.isBlank(typed) && !P.strip(typed).startsWith("/");
    this.#prompting = true;
    try {
      // What came while the hook above ran found no prompt to wake.
      if (this.ending || this.#answerNow) reader.terminal.input.interrupt();
      return await reader.readLine(() => this.promptText(), { initial });
    } finally {
      this.#prompting = false;
      reader.eraseSent = null;
      if (live) terminal.write(MODIFY_KEYS_OFF);
    }
  }
  async #loop(s: Session): Promise<void> {
    for (let keepTyping = false; !this.ending; ) {
      // Whoever had begun a message when a reply came brings the reply along with it (spec 054).
      if (keepTyping) keepTyping = false;
      else if (this.live) this.#maybeAutoTurn(s);
      else if (this.talking === null && s.subagents?.deliveryPending && await this.#autoTurn(s)) continue;
      void this.screen.statusLine?.refreshNow();
      if (this.#answerNow && await this.#takeQuestion(s, null)) continue;
      this.screen.tellWaits();
      const r = await this.#readPrompt(), delivering = this.#delivering;
      this.#delivering = false;
      if ("end" in r) return;
      if ("interrupted" in r) {
        if (this.ending) return;
        if (this.#answerNow) await this.#takeQuestion(s, r.interrupted);
        else if (delivering) { if (r.interrupted !== "") { this.#restore = r.interrupted; keepTyping = true; } }
        // Ctrl-C clears the line, as in a shell; on an empty one it says how to quit.
        else if (r.interrupted === "") this.dim("▸ Ctrl-D or /exit quits");
        continue;
      }
      const t = P.strip(r.line);
      if (t === "") continue;
      if (this.live && !r.erased) this.#out.ruleBeforeNext(this.#rule());
      if (!t.startsWith("/")) { await this.send(s, t, r.erased); continue; }
      this.#commanding = true;
      let go: boolean;
      try { go = await this.#out.wrapping(() => this.commands.run(s, t)); }
      finally { this.#commanding = false; }
      this.#out.dropRule();
      if (!go) return;
    }
  }
  /** Has the prompt end, so that the loop asks the main agent's question; between two prompts the loop sees it by itself. */
  #wakeForQuestion(): void {
    this.#answerNow = true;
    if (this.#prompting) this.reader.interrupt();
    this.#change.ring();
  }
  async #takeQuestion(s: Session, typed: string | null): Promise<boolean> {
    this.#answerNow = false;
    if (typed) this.#restore = typed;
    if (!this.prompter.holding) return false;
    await this.talk.answer(s, "main");
    return true;
  }

  // ---- Turns

  /** Whether the main agent's turn runs beside the prompt. */
  busy = false;
  /** The messages that wait for it to end, in order; they go as one. `typed` ones left the screen when they were sent. */
  readonly queued: { readonly text: string; readonly typed: boolean }[] = [];
  /** The profile that a /model during the turn asked for (spec 171). */
  pendingModel: string | null = null;
  #stopping = false;
  #worker: Promise<void> | null = null;
  /** Automatic turns in a row since the user's last message (spec 054), and whether the user was told of the limit. */
  #autoRun = 0;
  #autoCapped = false;
  #stopAsked = false;
  /** When the turn that runs started, if it is a queued message's that a stop let through. */
  #afterStop: number | null = null;

  /** A message for the agent that the prompt talks to. */
  async send(s: Session, t: string, erased = false): Promise<void> {
    if (this.talking !== null) { await this.#ended(s, await this.talk.talkTurn(s, t), t, false); return; }
    if (!this.live) {
      this.#userWrote();
      await this.#ended(s, await this.#turn(s, t), t, true);
      return;
    }
    if (this.#stopping) return;
    if (this.busy) {
      this.queued.push({ text: t, typed: erased });
      this.dim(this.wrap(escape(`▸ queued: ${cut(t, 80)} (it goes to the main agent when this turn ends; Esc stops the turn)`)));
      return;
    }
    if (erased) this.#showSent([t]);
    this.#userWrote();
    this.#start(() => this.#work(s, t));
  }
  /**
   * A message for the main agent from beside the prompt (the browser): it waits for the turn that runs, or starts one. `told` is called before; the answer is
   * whether it waits, or null when the session ends.
   */
  sendBeside(s: Session, text: string, told: (queued: boolean) => void): boolean | null {
    if (this.#stopping) return null;
    const { busy } = this;
    if (busy) this.queued.push({ text, typed: false }); else this.#userWrote();
    told(busy);
    if (!busy) this.#start(() => this.#work(s, text));
    return busy;
  }
  get stopping(): boolean { return this.#stopping; }
  #userWrote(): void { this.#autoRun = 0; this.#autoCapped = false; }
  /** A queued message as it goes: as it was typed, with the thin line under it before the reply. */
  #showSent(messages: readonly string[]): void {
    for (const m of messages) this.say("> " + m.replaceAll("\n", "\n  "));
    if (messages.length > 0 && this.live) this.#out.ruleBeforeNext(this.#rule());
  }
  /** Takes the queued messages, which go now, or null. */
  #takeQueued(): string | null {
    if (this.#stopping || this.queued.length === 0) return null;
    this.#afterStop = this.#stopAsked ? performance.now() : null;
    this.#stopAsked = false;
    const all = this.queued.splice(0);
    this.#showSent(all.filter(q => q.typed).map(q => q.text));
    return all.map(q => q.text).join("\n\n");
  }
  /** Runs work beside the prompt, as the main agent's turn. */
  #start(body: () => Promise<void>): void {
    this.busy = this.prompter.hold = true;
    this.screen.redraw();
    this.#out.above(true);
    this.#worker = this.#own(() => Speaker.as("main-turn", async () => {
      try { await body(); }
      catch (e) { this.error(escape(`[error: ${e instanceof Error ? e.message : String(e)}]`)); }
      finally { this.#finishWork(); }
    }));
  }
  /** Turns until there is nothing to do: the message, then the queued ones as one, then automatic turns while replies of subagents wait (spec 054). */
  async #work(s: Session, first: string | null): Promise<void> {
    for (let text = first; ; ) {
      if (text === null) await this.#autoTurn(s);
      else {
        const r = await this.#turn(s, text);
        await this.#ended(s, r, text, true);
        // Spec 181: Esc on the user's turn stops the automatic ones too, until the user writes again.
        if (r.stopReason === "interrupted") { this.#autoRun = s.settings.agent.autoTurns; this.#autoCapped = true; }
      }
      text = this.#takeQueued();
      if (text !== null) { this.#userWrote(); continue; }
      if (this.#stopping || !this.#wantsAutoTurn(s)) return;
      this.#stopAsked = false;
      this.#afterStop = null;
    }
  }
  /** Runs a command that takes the main agent's place (spec 098, spec 167), then the messages sent meanwhile. */
  #startJob(s: Session, job: () => Promise<void>): void {
    this.#start(async () => {
      try { await job(); }
      catch (e) { this.error(escape(`[error: ${e instanceof Error ? e.message : String(e)}]`)); }
      const next = this.#takeQueued();
      if (next !== null) await this.#work(s, next);
    });
  }
  #finishWork(): void {
    const { session: s, pendingModel: m } = this;
    this.busy = this.#stopAsked = false;
    this.#afterStop = null;
    this.pendingModel = null;
    this.#worker = null;
    // One that was queued after the last turn's end applies now.
    if (m !== null && s !== null && !this.#stopping) void this.#applyModel(s, m).then(said => this.say(said));
    void this.screen.statusLine?.refreshNow();
    this.prompter.hold = false;
    // Every speaker's: a line left behind would land on the input line later.
    this.#out.endLines();
    this.#out.above(false);
    this.#change.ring();
  }
  /** /compact, from the terminal or the browser; there it runs as a turn does. */
  async compact(s: Session): Promise<void> {
    this.dim("Compacting…");
    this.print(Style.compacted(this.styler, await s.loop.compact()));
  }
  startCompact(s: Session): void { this.#startJob(s, () => this.compact(s)); }
  /** Whether an automatic turn should run now; at the limit it says so, once. */
  #wantsAutoTurn(s: Session): boolean {
    if (this.talking !== null || !s.subagents?.deliveryPending) return false;
    const max = s.settings.agent.autoTurns;
    if (this.#autoRun < max) return true;
    if (max > 0 && !this.#autoCapped)
      this.error(`▸ the main agent went on by itself ${count(max, "time")} in a row (agent.autoTurns); the next replies wait for your message`);
    this.#autoCapped = true;
    return false;
  }
  /** Spec 263: whether the main agent goes on by itself once a subagent of its own is done. */
  get mainNow(): MainNow {
    const max = this.session?.settings.agent.autoTurns ?? 0;
    return this.busy ? "works" : this.talking !== null ? "switch" : this.#autoRun < max ? "itself" : "written";
  }
  #maybeAutoTurn(s: Session): void { if (!this.busy && !this.#stopping && this.#wantsAutoTurn(s)) this.#start(() => this.#work(s, null)); }
  /** The main agent takes a turn with the finished subagents' replies; false when none ran. */
  async #autoTurn(s: Session): Promise<boolean> {
    if (!this.#wantsAutoTurn(s)) return false;
    this.#autoRun++;
    const r = await this.#turn(s, null);
    if (r === null) { this.#autoRun--; return false; }
    // Esc stops the chain until the user writes again.
    if (r.stopReason === "interrupted") { this.#autoRun = s.settings.agent.autoTurns; this.#autoCapped = true; }
    await this.#ended(s, r, null, true);
    return true;
  }
  /** A background subagent finished: an empty prompt gives way to a turn with its reply. */
  #subagentFinished(): void {
    const { session: s } = this;
    if (s === null) return;
    if (this.live) { this.#maybeAutoTurn(s); return; }
    if (!this.#prompting || this.talking !== null || this.reader.buffer.text !== "" || this.#autoRun >= s.settings.agent.autoTurns) return;
    this.#delivering = true;
    this.reader.interrupt();
  }
  async #turn(s: Session, text: string): Promise<TurnResult>;
  async #turn(s: Session, text: string | null): Promise<TurnResult | null>;
  async #turn(s: Session, text: string | null): Promise<TurnResult | null> {
    this.newTurn();
    this.prompter.enter();
    const onDelta = (d: string): void => this.stream(d);
    try { return await (text === null ? s.deliveryTurn(onDelta) : s.turn(text, onDelta)); }
    finally {
      this.prompter.leave();
      this.flushPending();
      this.#replying = null;
    }
  }
  /**
   * The end of a turn. Spec 171 (D-207): one that was stopped or failed says where it stood or what failed, and what is left; a queued /model applies; and a
   * message that was taken out of the conversation goes into the history, as the line says.
   * @param text the message it was for, or null
   * @param main whether it was the main agent's
   */
  async #ended(s: Session, r: TurnResult, text: string | null, main: boolean): Promise<void> {
    if (!P.isBlank(r.reply)) this.lastReply = r.reply;
    // A code block that the reply didn't close, such as one that was cut off, ends with it: /copy knows it.
    this.styler.reset();
    const m = main ? this.pendingModel : null;
    if (main) this.pendingModel = null;
    const now = m === null ? null : await this.#applyModel(s, m), after = r.unsent ? KEPT : r.after ?? "", { styler } = this;
    this.say("");
    if (r.unsent && text !== null) this.reader.history.add(text);
    const what = (line: string): string => this.wrap(safe(line));
    if (r.stopReason === "interrupted") this.print(styler.step(what((r.notice ?? "Stopped.") + (now === null ? "" : " " + now))));
    else if (r.stopReason !== "done") {
      if (r.notice === undefined) this.error(what(`[${r.stopReason}${r.error === null ? "" : ": " + r.error}]`)); else this.error(what("✗ " + r.notice));
    }
    if (after !== "" && (r.stopReason === "interrupted" || r.stopReason !== "done" && r.notice !== undefined)) this.dim(what(after));
    if (r.cutOff !== undefined && this.events !== "none") this.dim(what("▸ " + r.cutOff));
    if (now !== null && r.stopReason !== "interrupted") this.say(now);
  }

  // ---- Stopping

  /** The turn that ran when an Esc came in: a moment passes until it is known as one, and another turn may have started by then. */
  #escaped: number | "none" | null = null;
  /** The turn that a stop may stop now, or null: a second Esc right after one that let a queued message start was meant for the turn before. */
  mayStop(s: Session): number | null {
    if (this.#afterStop !== null && performance.now() - this.#afterStop < (this.o.stopAgainMs ?? 1000)) return null;
    this.#stopAsked = this.busy;
    return s.loop.turnGeneration;
  }
  /** Esc in the main chat (spec 055): stops the turn that runs, and denies its held questions. */
  escStopsMainTurn(): void {
    const { session: s } = this;
    if (!this.busy || s === null) return;
    const escaped = this.#escaped, turn = this.mayStop(s);
    this.#escaped = null;
    if (turn === null) { this.line(this.styler.dim(this.wrap(STOPPED_ALREADY))); return; }
    // The loop first: what the stop ends doesn't move where the turn stood.
    if (escaped !== null && escaped !== turn) return;
    s.loop.interrupt(turn);
    // A command that runs belongs to no turn.
    s.stopCommands();
    this.prompter.cancelHeld();
  }
  /** Whether a command that changes the conversation or takes the prompt can't run, as a turn does; it says so then. */
  waitsForTurn(cmd: string, arg: string): boolean {
    const waits = ["/clear", "/compact", "/diff", "/undo", "/rewind"].includes(cmd) || cmd === "/follow" && arg !== ALL && arg !== "main" ||
      cmd === "/switch" && arg !== "" && arg !== "main";
    if (!waits || !this.busy) return false;
    this.warn(notDuringTurn(cmd, "Esc stops the turn now"));
    return true;
  }
  /** /exit, Ctrl-D or the end of the input (spec 055): the turn stops, and the session ends after it. */
  async #stopTurns(s: Session): Promise<void> {
    this.#stopping = true;
    this.queued.length = 0;
    this.pendingModel = null;
    if (this.#worker === null) return;
    this.dim("Stopping the main agent's turn.");
    s.loop.interrupt();
    this.prompter.cancelHeld();
    await within(SYSTEM, STOP_MS, this.#worker);
  }

  // ---- /model during a turn (spec 171, D-207)

  /** Switches the model: at once without a turn, or when its request waits to be sent again, which then goes to the new one; else when the turn ends. */
  async modelDuringTurn(s: Session, name: string): Promise<string> {
    try {
      const during = this.busy;
      if (during && !s.loop.retrying) {
        this.pendingModel = s.models.resolve(name).name;
        return `/model ${this.pendingModel} will apply when this turn ends; Esc stops the turn now.`;
      }
      this.pendingModel = null;
      const now = await s.switchModel(name, during);
      void this.screen.statusLine?.refreshNow();
      return !during ? "Model: " + s.profile : now ? `Switched to ${s.profile}; trying again with it.` : `Model: ${s.profile}; it takes the next request.`;
    } catch (e) { if (e instanceof Error) return e.message; throw e; }
  }
  async #applyModel(s: Session, name: string): Promise<string> {
    try { await s.switchModel(name); }
    catch (e) { if (e instanceof ConfigError || s !== this.session || e instanceof Error) return (e as Error).message; throw e; }
    void this.screen.statusLine?.refreshNow();
    return `Now using ${s.profile}.`;
  }

  // ---- /hook-from-rule (spec 167, D-203)

  /** The model's turn, the test and the question, as a turn runs, so that the prompt stays. */
  async draftHook(s: Session, rule: string, file: string | null, project: boolean): Promise<void> {
    const job = (): Promise<void> => this.#hookDraft(s, rule, file, project);
    if (!this.live) { await job(); return; }
    if (this.#stopping) return;
    if (this.busy) { this.say(notDuringTurn("/hook-from-rule", "Esc stops the turn now")); return; }
    this.#userWrote();
    this.#startJob(s, job);
  }
  async #hookDraft(s: Session, rule: string, file: string | null, project: boolean): Promise<void> {
    this.dim(escape(`/hook-from-rule → ${cut(rule, 100)}${project ? " (for this project)" : ""}`));
    const r = await this.#turn(s, Hook.prompt(rule, file));
    await this.#ended(s, r, null, true);
    if (r.stopReason !== "done") { this.say("No hook: the turn didn't finish. Nothing was written."); return; }
    const d = await draftHook(s, rule, file, r.reply, project), say = (text: string): void => this.say(this.wrap(text)),
      error = (text: string): void => this.error(this.wrap(escape(text)));
    if (d.cannot !== null) { say(`This rule can't become a hook: ${escape(d.cannot)}${d.cannot.endsWith(".") ? "" : "."} Nothing was written.`); return; }
    if (d.name === null) { error(`No hook: ${d.problem}. Nothing was written; /hook-from-rule tries again.`); return; }
    const n = d.results.length;
    say(`Hook ${d.name}: ${n === 0 ? "not tested" : `${Hook.passed(d)} of ${n} cases passed`} in the hook sandbox.`);
    for (const c of d.results) { const l = this.wrap(escape("  " + Hook.line(c))); if (c.passed) this.step(l); else this.error(l); }
    if (!Hook.ready(d)) { error(`Not saved: ${d.problem}. Nothing was written; /hook-from-rule tries again.`); return; }
    say(`It would be saved to ${escape(d.shown!)}${d.scope === "user" ? " (your hooks, for every project)" : " (this project's hooks)"}; it loads at the ` +
      `next start.`);
    this.prompter.enter();
    let yes: boolean;
    try { yes = (await this.prompter.ask(hookQuestion(d))).answer === "once"; }
    finally { this.prompter.leave(); }
    say(escape(saveHook(s, d, yes)));
  }

  // ---- The reply as it streams

  /** What has no line end yet, whole lines go out styled; and who speaks it. */
  readonly #pending: string[] = [];
  #replying: string | null = null;
  #thinkingOpen = false;
  /**
   * Whether the reply's last line stands without its end. The next reply ends it first, so that it never starts at the end of that line (spec 113); a step line
   * starts on one of its own, and so does a new turn.
   */
  lineOpen = false;
  /** Whose reply's last line came without its end, with nothing printed since. */
  #mid: string | null = null;
  /** Whether that line is on the screen already, as in /follow sub-N, and doesn't wait above a prompt for its end. */
  #midShown = false;
  /**
   * Whether what is printed now would go on in that line: `lineOpen` forgets it at the first event that shows. Above a live prompt each speaker's line waits by
   * itself, so there another's is no matter.
   */
  get midLine(): boolean { return this.#mid !== null && (this.#mid === Speaker.now() || this.#midShown || !this.#out.lines); }

  newTurn(): void { this.styler.reset(); this.lineOpen = false; }
  stream(delta: string): void {
    this.#replying = Speaker.now();
    const end = delta.lastIndexOf("\n") + 1;
    if (end > 0) {
      const lines = (this.#pending.splice(0).join("") + delta.slice(0, end - 1)).split("\n").map(l => this.styler.replyLine(l)).filter(l => l !== null);
      if (lines.length > 0) {
        this.raw((this.lineOpen ? "\n" : "") + lines.join("\n") + "\n");
        if (this.midLine) this.#mid = null;
        this.lineOpen = false;
      }
    }
    if (end < delta.length) this.#pending.push(delta.slice(end));
  }
  /** Prints what has no line end yet, and what waited for more; says whether there was something. */
  flushPending(): boolean {
    const last = this.#pending.length === 0 ? null : this.styler.replyLine(this.#pending.splice(0).join("")), shown = [...last === null ? [] : [last], ...this.styler.held()];
    if (shown.length === 0) return false;
    this.raw(shown.join("\n"));
    this.lineOpen = true;
    this.#mid = Speaker.now();
    this.#midShown = !this.#out.lines;
    return true;
  }
  thinking(text: string): void {
    if (!this.#thinkingOpen) { this.say(""); this.#thinkingOpen = true; this.#replying = Speaker.now(); }
    this.raw(this.styler.thinking(text));
  }
  /** A blank line after the thinking, before whatever comes next. */
  closeThinking(): void {
    if (!this.#thinkingOpen) return;
    this.#thinkingOpen = false;
    this.say("\n");
  }
  /** Whether another speaker's reply isn't over, so that what is said now is beside it, and doesn't follow it. */
  besideReply(): boolean {
    return this.#replying !== null && this.#replying !== Speaker.now() && (this.#pending.length > 0 || this.#thinkingOpen || this.lineOpen);
  }
  /** Ends the reply's or the thinking's line before other text; above a live prompt it isn't on the screen yet, and needs no end. */
  endOpenLine(): void {
    const beside = this.besideReply();
    if (!this.lineOpen && !(beside && this.#thinkingOpen) || beside && this.#out.lines) return;
    this.say("");
    this.lineOpen = false;
    if (beside) this.#thinkingOpen = false;
  }
}
