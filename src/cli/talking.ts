// The user and the subagents: /follow watches them (specs 030, 141, 176), /answer answers their questions (spec 054), and /switch talks to one (spec 032).
import type { SubagentInfo } from "../agent/sessionparts.ts";
import type { Session } from "../agent/session.ts";
import { oneLine } from "../agent/javatext.ts";
import type { TurnResult } from "../agent/turnstop.ts";
import { strip } from "../events/paths.ts";
import { Speaker } from "./abovewriter.ts";
import { ownName } from "./completion.ts";
import { EscWatcher } from "./escwatcher.ts";
import { count, type Tui } from "./tui.ts";

/** What /follow all follows. */
export const ALL = "all";
/** How much of a subagent's name shows. */
const NAME_CAP = 20;
const works = (a: SubagentInfo): boolean => a.status === "running" || a.status === "waiting";
const list = (s: Session): readonly SubagentInfo[] => s.subagents?.list() ?? [];
/** The subagents that work now, in the background or inside the main agent's step. */
export const running = (s: Session): string[] => list(s).filter(works).map(a => a.name);
export const foregroundRunning = (s: Session, name: string): boolean => list(s).some(a => !a.background && a.name === name && works(a));

/** Spec 152: the name of a subagent's custom agent, on one line and not too long; null for one that goes by sub-N. */
export function nameOf(customAgent: string | null): string | null {
  const n = (customAgent ?? "").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp} ]+/gu, "");
  if (n === "" || !ownName(n)) return null;
  return n.length <= NAME_CAP ? n : n.slice(0, /[\ud800-\udbff]/.test(n[NAME_CAP - 2]!) ? NAME_CAP - 2 : NAME_CAP - 1) + "…";
}
export const nameIn = (s: Session | null, sub: string): string | null => nameOf((s && list(s).find(a => a.name === sub)?.customAgent) ?? null);
const short = (task: string): string => { const t = oneLine(strip(task)); return t.length > 80 ? t.slice(0, 80) + "…" : t; };
/** Spec 152: after /switch to a finished subagent, the end of its last reply, or how its last turn ended. */
export function lastReplyLine(reply: string | null, status: string, columns: number): string {
  const clean = (l: string): string => strip(oneLine(l.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")));
  let last = "";
  for (const l of (reply ?? "").split(/\r\n|[\n\x0b\f\r\u0085\u2028\u2029]/).reverse()) if (!strip(l).startsWith("```") && (last = clean(l)) !== "") break;
  if (last === "") return `Its last turn ended: ${status.replaceAll("_", " ")}.`;
  const head = "Its last reply ended with: ", room = Math.max(20, Math.min(200, (columns > 1 ? columns : 80) - 1) - head.length);
  if (last.length > room) { const from = last.length - (room - 1); last = "…" + last.slice(/[\udc00-\udfff]/.test(last[from]!) ? from + 1 : from); }
  return head + last;
}

export class Talking {
  constructor(private readonly tui: Tui) {}
  /** The agent the prompt talks to, as the prompt names it. */
  get #label(): string { const { talking, talkingName } = this.tui; return talkingName === null ? talking! : `${talkingName} (${talking})`; }

  /** Runs `body` while Esc is watched for in the terminal, which nothing else reads but the questions that come up. */
  async watched<T>(esc: () => void, body: () => Promise<T>, { questions = true, whileStopping = false } = {}): Promise<T> {
    const { tui } = this;
    if (!tui.live) return body();
    const giveBack = tui.terminal.raw(), w = new EscWatcher(tui.terminal.input, esc, keys => tui.typedAhead(keys),
      { whileStopping, stop: key => tui.key(key) });
    if (questions) tui.prompter.watcher = w;
    try { return await body(); }
    finally {
      if (questions) tui.prompter.watcher = null;
      await w.close();
      giveBack();
    }
  }

  // ---- /follow

  async follow(s: Session, arg: string): Promise<void> {
    const { tui } = this, now = running(s);
    if (arg === ALL) { this.followAll(); return; }
    if (arg === "main") { if (!this.unfollowAll()) tui.say("Showing the main view (/follow all shows every agent)."); return; }
    const name = arg === "" && now.length === 1 ? now[0]! : arg;
    if (name === "") { tui.say(now.length === 0 ? "No subagent is running." : `Running: ${now.join(", ")}. Use /follow NAME.`); return; }
    const a = list(s).find(a => a.name === name);
    if (!a || !works(a)) {
      tui.say(a ? `${name} isn't running; /agents ${name} shows its events.`
        : `No subagent ${name} in this session.${now.length === 0 ? "" : ` Running: ${now.join(", ")}.`}`);
      return;
    }
    tui.say(`Following ${name} (${short(a.task)}, ${count(a.steps, "step")} so far).${tui.live ? ` Esc stops following; ${name} keeps running.` : ""}`);
    const stopped = Promise.withResolvers<"esc">();
    tui.newTurn();
    tui.followOnly(name);
    this.#join(name);
    let why: "esc" | "question" | "over";
    try {
      why = await this.watched(() => stopped.resolve("esc"), async () => {
        for (;;) {
          if (!running(s).includes(name)) return "over";
          if (tui.questionWaiting) return "question";
          if (tui.ending || await Promise.race([stopped.promise, tui.change()]) === "esc") return "esc";
        }
      }, { questions: false });
    } finally {
      tui.following = null;
      tui.flushPending();
      tui.closeThinking();
    }
    tui.say("\n" + (why === "question" ? `A question waits for you; stopped following ${name} (/follow ${name} to watch again).`
      : why === "esc" ? `Stopped following ${name}; it keeps running (/follow ${name} to watch again).` :
        `${name} has ended; /agents ${name} shows its events.`));
  }
  /** What the subagent writes right now, from where it can be read. */
  #join(name: string): void {
    const { tui } = this, text = tui.printer.unseen(name);
    if (text !== "") Speaker.as(name, () => { if (tui.following === ALL) tui.followAll.stream(name, text); else tui.stream(text); });
  }
  /** Spec 176: main and every subagent in one stream; the prompt stays. */
  followAll(): void {
    const { tui } = this;
    if (tui.talking !== null) { tui.say(`You are talking to ${this.#label}; /switch main first, then /follow all.`); return; }
    const already = tui.following === ALL;
    tui.following = ALL;
    tui.say(already ? "Already following all agents." :
      "Following all agents: main and each subagent, live; a subagent's lines start with its name, such as [sub-1]." +
      (tui.live ? " Esc or /follow main goes back to the main view." : " /follow main goes back to the main view."));
    if (!already && tui.session !== null) for (const name of running(tui.session)) this.#join(name);
  }
  /** Back to the main view; false when it was there already. */
  unfollowAll(): boolean {
    const { tui } = this;
    if (tui.following !== ALL) return false;
    tui.following = null;
    tui.followAll.stop();
    tui.closeThinking();
    tui.say("Stopped following all agents; back to the main view (/follow all to watch them again).");
    return true;
  }

  // ---- /answer

  /** Asks a held question here, the oldest first, and stays in the main chat. */
  async answer(s: Session, arg: string): Promise<void> {
    const { tui } = this, { prompter } = tui, held = [...prompter.holding ? ["main"] : [], ...s.held()],
      n = arg === "" ? held[0] : arg;
    if (held.length === 0) { tui.say("No question is waiting for an answer."); return; }
    if (n === undefined || !held.includes(n)) { tui.say(`${n} isn't waiting for an answer. Waiting: ${held.join(", ")}.`); return; }
    const who = n === "main" ? prompter.nextAsker ?? "main" : n;
    tui.say(who === "main" ? "The main agent asks:" : who + " asks:");
    prompter.announced = who;
    prompter.enter();
    // Spec 181: Esc while the question comes up, or right after its answer, stops the main agent's turn, as at the prompt.
    try { await this.watched(() => tui.escStopsMainTurn(), () => n === "main" ? prompter.answerHeld() : s.answer(n), { whileStopping: true }); }
    finally {
      prompter.leave();
      prompter.announced = null;
      tui.flushPending();
    }
    // Spec 186: in the main chat the main agent's next question takes the prompt by itself, so it never waits for /answer.
    const more = [...prompter.holding && tui.talking !== null ? ["main"] : [], ...s.held()],
      waiting = more.length === 0 ? "" : `Still waiting: ${more.join(", ")} (/answer).`;
    if (n !== "main") tui.say(waiting === "" ? "Back to the main chat." : "Back to the main chat. " + waiting);
    else if (waiting !== "") tui.say(waiting);
  }

  // ---- /switch

  async switchTo(s: Session, name: string): Promise<void> {
    const { tui } = this;
    if (name === "") { tui.say(`Usage: /switch NAME or /switch main. ${tui.talking === null ? "Talking to the main agent." : `Talking to ${this.#label}.`}`);
      return; }
    if (name === "main") {
      if (tui.talking !== null) tui.say(`Back to the main agent; ${this.#label} keeps its conversation (/switch ${tui.talking} to go on).`);
      tui.talking = tui.talkingName = tui.following = null;
      s.subagents?.attend(null);
      tui.showAgent("main");
      return;
    }
    const all = list(s), a = all.find(a => a.name === name), { subagents } = s;
    if (!a || !subagents?.isOpen(name)) {
      tui.say(a ? `${name} is closed (its sandbox was freed); start a new subagent instead.`
        : `No subagent ${name} in this session.${all.length === 0 ? "" : ` Subagents: ${all.map(a => a.name).join(", ")}.`}`);
      return;
    }
    const named = tui.talkingName = nameOf(a.customAgent);
    tui.talking = name;
    tui.followOnly(name);
    tui.showAgent(name, named);
    const talkingTo = `Talking to ${named !== null ? this.#label : `${name} (${short(a.task)})`}. Your messages go to it and its questions come to you; ` +
      `/switch main goes back.`;
    if (!subagents.running().includes(name)) {
      subagents.attend(name);
      tui.say(talkingTo);
      if (a.status !== "running") tui.dim(lastReplyLine(subagents.reply(name), a.status, tui.terminal.columns));
      return;
    }
    // A held question is asked as soon as the user turns to it, so the prompter and its watcher come first.
    tui.prompter.enter();
    try {
      await this.watched(() => subagents.interrupt(name), async () => {
        subagents.attend(name);
        tui.say(talkingTo);
        tui.say(`${name} is running; you can type when its turn ends${tui.live ? " (Esc stops it)" : ""}.`);
        this.#join(name);
        while (subagents.running().includes(name) && !tui.ending) await tui.change();
      });
    } finally {
      tui.prompter.leave();
      tui.flushPending();
    }
  }
  /** One message to the subagent that the user switched to, with Esc and approvals as in a main turn. */
  async talkTurn(s: Session, text: string): Promise<TurnResult> {
    const { tui } = this, name = tui.talking!, subagents = s.subagents!;
    tui.newTurn();
    tui.prompter.enter();
    try {
      // Its reply shows through the events of the agent that is followed.
      return await this.watched(() => subagents.interrupt(name), () => subagents.talk(name, text));
    } catch (e) {
      if (!(e instanceof Error)) throw e;
      return { reply: "", stopReason: "error", steps: 0, error: e.message };
    } finally {
      tui.prompter.leave();
      tui.flushPending();
    }
  }
}
