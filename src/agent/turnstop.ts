// Spec 171 (D-207): follows one agent's turn through its events, so a stopped or failed turn can say where it stood (Stopped while waiting to retry qwen
// (attempt 3 of 5).) and what is left.
import type { Event } from "../events/bus.ts";
import type { Fields } from "../events/json.ts";
import { isBlank, strip } from "../events/paths.ts";
import { asBool, asInt, asText } from "../net/jsonfields.ts";
import { cut, oneLine } from "./javatext.ts";
import { forUser, type GitSteps } from "./gitsteps.ts";
import { DECLINED, failed, OFFLINE } from "./modeltrouble.ts";

export interface TurnResult {
  /** The model's last reply. */
  readonly reply: string;
  /** done is a reply without code; stopped, that no more model requests may be sent (--max-cost, spec 214). */
  readonly stopReason: "done" | "no_action" | "max_steps" | "error" | "interrupted" | "stopped";
  /** RunJS steps taken in the turn. */
  readonly steps: number;
  readonly error: string | null;
  /** For one that is done: that its reply reached the token limit in the middle of its text, in words. */
  readonly cutOff?: string;
  /** Spec 171: for a stopped or failed main turn, where it stood or what failed, in words. */
  readonly notice?: string;
  /** The line after the notice (the message kept, the file changes), possibly empty. */
  readonly after?: string;
  /** The user's message was taken back out of the conversation, so it can be sent again. */
  readonly unsent?: boolean;
}
type Phase = "start" | "model" | "reply" | "retry" | "code" | "process" | "question" | "subagent" | "hook";
/** A stopped or failed turn: the notice, the line after it (may be empty), and what turn.completed says of it. */
export interface Stop {
  readonly notice: string;
  readonly after: string;
  readonly unsent: boolean;
  readonly filesChanged: number;
  /** Whether git may have changed files that the count doesn't hold. */
  readonly gitFiles: boolean;
  readonly stoppedAt: Phase;
}
export const fields = ({ notice, after, stoppedAt, unsent, filesChanged, gitFiles }: Stop): Fields =>
  ({ notice: after === "" ? notice : `${notice} ${after}`, stoppedAt, unsent, filesChanged, ...gitFiles && { gitMayHaveChangedFiles: true } });

export class TurnStop {
  #phase: Phase = "start";
  #profile = "";
  #attempt = 0;
  #attempts = 0;
  #step = 0;
  #executable = "";
  #summary = "";
  #subagent = "";
  readonly #files = new Set<string>();
  #lastError: Fields | null = null;
  /** Spec 186: set when the turn is being stopped; where it stood stays as it was, whatever the stop ends after it. */
  #stopping = false;

  /** @param git what git calls left; it hears each event first */
  constructor(private readonly agent: string, private readonly git: GitSteps) {}

  readonly onEvent = ({ type, agent, body: b }: Event): void => {
    if (agent !== this.agent) {
      // A foreground subagent works inside this agent's step.
      if ((type === "subagent.started" || type === "subagent.continued") && !asBool(b["background"]) && this.#phase === "code")
        [this.#phase, this.#subagent] = ["subagent", agent];
      else if (this.#phase === "subagent" && agent === this.#subagent) {
        if (type === "subagent.completed" && !this.#stopping) this.#phase = "code";
        // Its changes are this turn's for /undo and /diff.
        else if (type === "file.changed") this.#files.add(asText(b["path"]));
      }
      return;
    }
    if (type === "file.changed") this.#files.add(asText(b["path"]));
    else if (type === "model.error") this.#lastError = b;
    else if (type === "turn.started") {
      this.#stopping = false;
      this.#phase = "start";
      this.#step = 0;
      this.#files.clear();
      this.#lastError = null;
    }
    // What the stop itself ends (a question denied, a process killed, the step cancelled) doesn't move where the turn stood when Esc came.
    if (!this.#stopping) this.#follow(type, b);
  };
  #follow(type: string, b: Fields): void {
    switch (type) {
      case "model.request": case "model.retry":
        this.#phase = type === "model.retry" ? "retry" : "model";
        this.#profile = asText(b["profile"], this.#profile);
        this.#attempt = "attempt" in b ? asInt(b["attempt"]) : type === "model.retry" ? 0 : 1;
        if (type === "model.retry") this.#attempts = asInt(b["attempts"]);
        break;
      case "model.delta": this.#phase = "reply"; break;
      case "loop.code":
        this.#phase = "code";
        if ("step" in b) this.#step = asInt(b["step"]);
        break;
      case "process.started":
        // While a subagent works this agent's code waits, so the process is the subagent's.
        if (asBool(b["background"]) || this.#phase === "subagent") break;
        this.#phase = "process";
        this.#executable = program(asText(b["executable"], "a tool"));
        break;
      case "process.completed": if (this.#phase === "process") this.#phase = "code"; break;
      // Spec 186: a question asked on the terminal at once publishes only permission.asked.
      case "question.waiting": case "permission.asked": {
        const api = asText(b["api"]), summary = asText(b["told"], asText(b["summary"]));
        this.#phase = "question";
        // As the user saw it: Allow writeFile: write a.txt (4 bytes).
        this.#summary = isBlank(api) ? summary : `Allow ${api}${isBlank(summary) ? "" : ": " + summary}`;
        break;
      }
      case "permission.decided": if (this.#phase === "question") this.#phase = "code"; break;
      // "asked": it is asked on the terminal next, so it still waits for the user.
      case "question.wait_ended": if (this.#phase === "question" && asText(b["outcome"]) !== "asked") this.#phase = "code"; break;
    }
  }
  /** Spec 186: the turn is being stopped (Esc); called before the stop reaches the model, the code or a question. */
  stopping(): void { this.#stopping = true; }

  /** The reply is complete, and Stop hooks look at it now: no event of this agent's says so. */
  hooks(): void { if (!this.#stopping) this.#phase = "hook"; }
  /** Where a stopped turn stood, as a sentence. */
  where(partialKept: boolean): string {
    const goesOn = this.git.ofTurn(this.agent).some(c => c.running);
    const who = isBlank(this.#profile) ? "the model" : this.#profile, attempt = `(attempt ${this.#attempt}`;
    switch (this.#phase) {
      case "retry": return `Stopped while waiting to retry ${who} ${attempt} of ${this.#attempts}).`;
      case "model": return this.#attempt > 1 ? `Stopped while trying ${who} again ${attempt}${this.#attempts > 0 ? " of " + this.#attempts : ""}).`
        : `Stopped while waiting for ${who} to answer.`;
      case "reply": return `Stopped while ${who} was answering${partialKept ? "; the partial reply is kept." : "."}`;
      case "code": return `Stopped step ${this.#step} while its code ran.`;
      case "process": return `Stopped step ${this.#step} while ${this.#executable} ran${goesOn ? "" : `; ${this.#executable} was stopped`}.`;
      case "question": return `Stopped while a question waited for you${isBlank(this.#summary) ? "" : ` (${cut(oneLine(strip(this.#summary)), 60)})`}; it ` +
        `was denied.`;
      case "subagent": return `Stopped while ${this.#subagent} worked; it was stopped too.`;
      case "hook": return "Stopped while a Stop hook ran.";
      case "start": return NOT_ASKED;
    }
  }
  /**
   * A stopped or failed turn's notice and what is left, or null for other turns.
   * @param unsent whether the user's message was taken back out of the conversation
   */
  describe(r: Pick<TurnResult, "stopReason" | "steps">, unsent: boolean, partialKept: boolean): Stop | null {
    const e = this.#lastError;
    if (r.stopReason !== "interrupted" && (r.stopReason !== "error" || e === null)) return null;
    const notice = r.stopReason === "interrupted" ? this.where(partialKept) : `${failed(e!)} ${hint(asText(e!["reason"]), unsent)}`;
    const calls = this.git.ofTurn(this.agent), gitFiles = calls.some(c => c.files);
    const filesChanged = new Set([...this.#files, ...calls.flatMap(c => c.restored)]).size;
    // "No files changed." is said only when nothing the turn ran may have changed one.
    const line = filesChanged === 0 && gitFiles ? "" : filesLine(filesChanged, r.steps), said = forUser(calls, this.agent, filesChanged > 0);
    return { notice, after: unsent ? KEPT : [line, said].filter(s => s !== "").join(" "), unsent, filesChanged, gitFiles, stoppedAt: this.#phase };
  }
}
function program(path: string): string {
  const name = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
  return isBlank(name) ? "a tool" : name;
}
/** The file line: kept changes and /undo, or none after a step; empty otherwise. */
export function filesLine(changed: number, steps: number): string {
  if (changed === 0) return steps > 0 ? "No files changed." : "";
  return changed === 1 ? "The file change from this turn is kept; /undo reverts it."
    : `The ${changed} file changes from this turn are kept; /undo reverts them.`;
}
/** What to do after a model failure, in the terminal and for -p (spec 171); and the same when offline mode refused the model: the server isn't the problem. */
export const HINT = "Check the server, or switch with /model NAME.", PRINT_HINT = "Check the server, or run again with --model NAME.";
export const OFFLINE_HINT = "Switch with /model NAME, or start again without offline mode.",
  OFFLINE_PRINT_HINT = "Run again with --model NAME, or without offline mode.";
/** When the provider's safety filter refused the request: the same words would be refused again. */
export const DECLINED_HINT = "Say it in other words, or switch with /model NAME.", DECLINED_PRINT_HINT = "Say it in other words, or run again with --model NAME.";
/** The same when the request can't leave the conversation, such as after a step. */
export const STAYS_HINT = "The request stays in the conversation, so the next message sends it again: take it back with /undo and say it in other words, or switch with /model NAME.",
  STAYS_PRINT_HINT = "The request stays in the conversation, so --resume sends it again: say it in other words in a new session, or run again with --model NAME.";
const hint = (reason: string, unsent: boolean): string => reason === OFFLINE ? OFFLINE_HINT : !reason.startsWith(DECLINED) ? HINT : unsent ? DECLINED_HINT : STAYS_HINT;
/** A notice for -p, where /model doesn't exist. */
export const forPrint = (notice: string): string => notice.replaceAll(HINT, PRINT_HINT).replaceAll(OFFLINE_HINT, OFFLINE_PRINT_HINT)
  .replaceAll(DECLINED_HINT, DECLINED_PRINT_HINT).replaceAll(STAYS_HINT, STAYS_PRINT_HINT);
/** Where a turn stood that hadn't got to the model. */
export const NOT_ASKED = "Stopped before the model was asked.";
/** The message line of a turn whose message was taken back. */
export const KEPT = "Your message is kept to send again.";
