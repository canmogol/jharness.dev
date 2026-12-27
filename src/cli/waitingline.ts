// The animated line that says what the agent on the prompt waits for (specs 110, 123, 171), such as `⠹ sonnet is thinking · 14s · Esc stops`. It shows while a
// request has no visible reply yet, and while code or a build tool runs; it hides when text streams, while a question waits for the user, and when the turn
// ends. It only follows events and says what to draw; tuiscreen.ts draws it.
import { cause, shortCause, status } from "../agent/modeltrouble.ts";
import type { Event } from "../events/bus.ts";
import type { Fields } from "../events/json.ts";
import { isBlank } from "../events/paths.ts";
import { asBool, asInt, asText } from "../net/jsonfields.ts";
import { elapsed } from "./statusstate.ts";

export const FRAME_MS = 125, FRAMES = [..."⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"];
export const ASCII_FRAMES = [..."|/-\\"];
const CODE = "running code";

export class WaitingLine {
  clock: () => number = Date.now;
  #agent = "main";
  /** What is waited for, or null. */
  #phase: string | null = null;
  #since = 0;
  #inRun = false;
  #runSince = 0;
  /** How many questions the terminal asks now. */
  #asking = 0;
  /** The retry that is waited for (a model.retry's fields), and until when. */
  #retry: Fields | null = null;
  #retryAt = 0;
  /** Which attempt of a request now waits for its answer, and of how many; 0 for a first one. */
  #again = 0;
  #attempts = 0;
  #againWho = "";
  /** @param showThinking whether thinking shows as it streams, which ends the wait */
  constructor(private readonly showThinking: boolean) {}

  /** Another agent's turn from now on (/switch): nothing shows until its next event. */
  follow(agent: string): void {
    if (agent === this.#agent) return;
    this.#agent = agent;
    this.#phase = null;
    this.#inRun = false;
  }
  /** Whether that agent's retries show here, and not as lines of their own. */
  follows(agent: string): boolean { return this.#agent === agent; }
  get active(): boolean { return this.#phase !== null && this.#asking === 0; }

  /** Takes an event in; true when the line came, went or says something else. */
  onEvent({ type, agent, body: b }: Event): boolean {
    if (agent !== this.#agent) return false;
    const before = this.#phase, now = this.clock();
    switch (type) {
      // A compaction between turns has no turn.completed after it.
      case "turn.started": case "turn.completed": case "loop.result": case "context.compacted": case "context.compact_failed":
        this.#phase = this.#retry = null;
        this.#inRun = false;
        this.#again = 0;
        break;
      case "model.request": {
        const n = "attempt" in b ? asInt(b["attempt"]) : 1;
        this.#again = n > 1 && this.#retry !== null ? n : 0;
        this.#againWho = asText(b["profile"]);
        this.#retry = null;
        this.#show(this.#again > 0 ? "trying again " + n : "thinking", now);
        break;
      }
      case "model.retry":
        this.#retry = b;
        this.#retryAt = now + asInt(b["waitMs"]);
        this.#attempts = asInt(b["attempts"]);
        this.#show("waiting to retry " + asInt(b["attempt"]), now);
        break;
      case "model.thinking_delta": if (this.showThinking) this.#phase = null; break;
      case "model.delta": case "question.waiting": this.#phase = this.#retry = null; break;
      // One that is let go to the terminal is asked there next; `asking` brings the line back once it was answered.
      case "question.wait_ended": if (this.#inRun && b["outcome"] !== "asked") this.#show(CODE, now); break;
      case "sandbox.run_started":
        this.#inRun = true;
        this.#runSince = now;
        this.#show(CODE, now);
        break;
      case "sandbox.run_completed": this.#inRun = false; this.#phase = null; break;
      // Only within the agent's own code: a plugin's git call carries main's name too.
      case "process.started": if (this.#inRun && !asBool(b["background"])) this.#show("running " + program(asText(b["executable"], "a tool")), now); break;
      case "process.completed":
        if (this.#inRun && this.#phase?.startsWith("running ") && this.#phase !== CODE) { this.#phase = CODE; this.#since = this.#runSince; }
        break;
      default: return false;
    }
    return before !== this.#phase;
  }
  /** The terminal asks the user something now, or that was answered: meanwhile the user is the one waited for (spec 123). */
  asking(now: boolean): void {
    this.#asking = Math.max(0, this.#asking + (now ? 1 : -1));
    if (this.#asking === 0 && !this.#inRun) return;
    this.#phase = null;
    if (this.#asking === 0) this.#show(CODE, this.clock());
  }
  #show(what: string, now: number): void {
    if (what !== this.#phase) this.#since = now;
    this.#phase = what;
  }

  /**
   * The line for one frame, narrower than the window, or null when nothing waits.
   * @param who the model's short name, its profile
   */
  render(who: string | null, frame: number, unicode: boolean, width: number): string | null {
    if (!this.active) return null;
    const frames = unicode ? FRAMES : ASCII_FRAMES, spin = frames[frame % frames.length]!, sep = unicode ? " · " : " - ", max = Math.max(1, width - 1);
    const cut = (s: string): string => s.length <= max ? s : s.slice(0, Math.max(0, max - 1)) + (unicode ? "…" : ".");
    if (this.#retry !== null) return this.#retryLine(this.#retry, spin, sep, max) ?? cut(this.#shortest(this.#retry, spin, sep));
    const name = who === null || isBlank(who) ? "the model" : who, time = sep + elapsed(Math.max(0, Math.trunc((this.clock() - this.#since) / 1000))) + sep +
      "Esc stops";
    return cut(this.#again > 0 ? `${spin} trying ${isBlank(this.#againWho) ? name : this.#againWho} again (attempt ` +
      `${this.#again}${this.#attempts > 0 ? " of " + this.#attempts : ""})${time}`
      : `${spin} ${name} is ${this.#phase}${time}`);
  }
  #left(): number { return Math.max(0, Math.trunc((this.#retryAt - this.clock() + 999) / 1000)); }
  #shortest(b: Fields, spin: string,
    sep: string): string { return `${spin} retry ${asInt(b["attempt"])} of ${asInt(b["attempts"])} in ${this.#left()}s${sep}Esc stops`; }
  /**
   * Spec 171 (D-207): the longest form that fits, of `⠹ qwen at localhost:1234 isn't answering properly (HTTP 502) · retry 3 of 5 in 2s · Esc stops · /model
   * switches`. What happened goes first, then the hint, then the server and the profile; the status, the count and "Esc stops" are the last to go.
   */
  #retryLine(b: Fields, spin: string, sep: string, max: number): string | null {
    const n = asInt(b["attempt"]), of = asInt(b["attempts"]), left = this.#left(), when = `retry ${n} of ${of} in ${left}s`, stops = sep + "Esc stops",
      switches = stops + sep + "/model switches";
    const profile = asText(b["profile"]), named = `${isBlank(profile) ? "the model" : profile} (${status(b)})`;
    return [cause(b) + sep + when + switches, cause(b) + sep + when + stops, shortCause(b) + sep + when + switches, shortCause(b) + sep + when + stops,
      named + sep + when + stops,
      `${named}${sep}retry ${n}/${of} in ${left}s${stops}`, status(b) + sep + when + stops, when + stops].map(t => `${spin} ${t}`).find(t => t.length <= max) ??
      null;
  }
}
function program(path: string): string {
  const name = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
  return isBlank(name) ? "a tool" : name;
}
