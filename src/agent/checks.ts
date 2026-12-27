// Spec 164 (D-200): the `checks` setting at work. It follows the session's file changes for each agent, and runs the afterEdit checks after a step that changed
// files and the beforeDone checks when a turn would end. Each check is one api.tool call run in the agent's own engine, so the gate, the reviewer, hooks, the
// OS sandbox and the time limits apply as to any call the agent makes. The text it returns goes to the model.
import type { Check, CheckSettings } from "../config/checksettings.ts";
import type { RunResult } from "../engine/agentengine.ts";
import type { Event, EventBus, Origin } from "../events/bus.ts";
import { glob } from "../events/glob.ts";
import { parseInSlices, write } from "../events/json.ts";
import * as P from "../events/paths.ts";
import type { Line } from "../events/pieces.ts";
import { Breath, inSlices } from "../events/slices.ts";
import { asInt, asText, at } from "../net/jsonfields.ts";
import { cut, due, grouped, lines, WS } from "./javatext.ts";

/** Lines that look like a failure: put first when output is cut. */
const FAILING = new RegExp(`\\b(errors?|fail(ed|ure|ures|ing)?|fatal|panic(ked)?|exception)\\b|\\[ERROR]|` +
  `\\bFAIL\\b|✗|✘|^[${WS}]*[^${WS}]+\\.[A-Za-z0-9]+:\\d+(:\\d+)?\\b`, "i");
const LINE_CHARS = 500;
export const AFTER_EDIT_HEAD = "JHarness ran these checks after this step (checks.afterEdit):\n";
export const BEFORE_DONE_HEAD = "Before you finish, JHarness ran these checks (checks.beforeDone), and at least one failed. Fix what they report, or say why " +
  "you can't, then finish again";

/** Runs code in the agent's engine; the agent loop passes its own. */
export type Runner = (code: string) => Promise<RunResult>;
type When = "afterEdit" | "beforeDone";
/** One check's outcome. */
export interface Result {
  readonly outcome: "passed" | "failed" | "error";
  readonly exitCode: number;
  readonly timedOut: boolean;
  readonly durationMs: number;
  readonly summary: string;
  readonly output: string;
}
/** What beforeDone found: the text for the model when one failed, and the failing checks' labels. */
export interface Done { readonly ran: boolean; readonly failing: readonly string[]; readonly text: string }
const NOTHING_RAN: Done = { ran: false, failing: [], text: "" };
/** What is added to a step's result: checks here, a language server's diagnostics (spec 166). */
export interface StepFeedback {
  /** Before a step's code runs. */
  beginStep(agent: string): void;
  /** After it: the text to add, or "". */
  afterStep(who: Origin, step: number, stopped: () => boolean): Promise<string>;
}
/** Several as one, each in its turn; null when there is none. */
export function all(...parts: readonly (StepFeedback | null)[]): StepFeedback | null {
  const own = parts.filter(p => p !== null);
  if (own.length < 2) return own[0] ?? null;
  return {
    beginStep: agent => { for (const p of own) p.beginStep(agent); },
    afterStep: async (...a) => { let text = ""; for (const p of own) text += await p.afterStep(...a); return text; },
  };
}

export class Checks {
  #on = true;
  /** Paths changed since the agent's step began, by bucket. */
  readonly #changes = new Map<string, Set<string>>();
  /** Buckets with changes since their beforeDone checks last ran. */
  readonly #dirty = new Set<string>();
  readonly #last = new Map<string, Result & { readonly at: Date }>();

  /** @param origin the main agent's, for the switch's event */
  constructor(readonly settings: CheckSettings, private readonly bus: EventBus, private readonly origin: () => Origin) { bus.subscribe(e => this.#onEvent(e)); }

  /** /checks on|off: for this session. */
  turn(on: boolean, by: string): void {
    this.#on = on;
    this.bus.publish(this.origin(), "checks.toggled", { on, by });
  }
  /** Whether an agent runs checks: main always, a subagent only with checks.subagents. */
  runsFor(agent: string): boolean { return agent === "main" || this.settings.subagents; }
  /** Where an agent's changes count: its own when it runs checks itself, else main's, whose checks then cover them. */
  #bucket(agent: string): string { return this.runsFor(agent) ? agent : "main"; }
  #onEvent({ type, agent, body }: Event): void {
    const path = asText(body["path"]);
    if (type !== "file.changed" && type !== "folder.deleted" || /^(hook-|plugin-|dictation$)/.test(agent) || path === "") return;
    const b = this.#bucket(agent), own = this.#changes.get(b);
    if (own) own.add(path); else this.#changes.set(b, new Set([path]));
    this.#dirty.add(b);
  }

  /** Called before a step's code runs: its changes start from nothing. */
  beginStep(agent: string): void { this.#changes.delete(this.#bucket(agent)); }
  stepChanged(agent: string): string[] { return [...this.#changes.get(this.#bucket(agent)) ?? []]; }
  dirty(agent: string): boolean { return this.#dirty.has(this.#bucket(agent)); }

  /**
   * After a step: the afterEdit checks whose globs match a path the step changed, each once. Gives the text to add to the step's result, or "" when none ran.
   */
  async afterStep(who: () => Origin, step: number, run: Runner, stopped: () => boolean): Promise<string> {
    const { agent } = who(), breath = new Breath(), { afterEdit } = this.settings;
    if (!this.#on || !this.runsFor(agent) || afterEdit.length === 0) return "";
    const changed = this.stepChanged(agent);
    this.beginStep(agent);
    let text = "";
    if (changed.length > 0) for (const c of afterEdit) {
      await breath.take();
      if (!matches(c.paths, changed)) continue;
      if (stopped()) break;
      text += await this.#line(c, await this.#one(c, "afterEdit", step, who, run));
    }
    return text === "" ? "" : `\n\n${AFTER_EDIT_HEAD}${withoutEnd(text)}`;
  }
  /** One loop's afterEdit checks, run in that loop's engine. */
  feedback(who: () => Origin, run: Runner): StepFeedback {
    return { beginStep: agent => this.beginStep(agent), afterStep: (_, step, stopped) => this.afterStep(who, step, run, stopped) };
  }
  /**
   * When a turn would end done: every beforeDone check, if the agent's files changed since they last ran or `again` (an earlier run in this turn failed).
   * @param tries how many times this turn already went on for them
   */
  async beforeDone(who: () => Origin, run: Runner, again: boolean, tries: number, stopped: () => boolean): Promise<Done> {
    const { agent } = who();
    if (!this.#on || !this.runsFor(agent) || this.settings.beforeDone.length === 0 || !this.#dirty.delete(this.#bucket(agent)) && !again) return NOTHING_RAN;
    const failing: string[] = [];
    let text = "";
    for (const c of this.settings.beforeDone) {
      if (stopped()) break;
      const r = await this.#one(c, "beforeDone", 0, who, run);
      if (r.outcome === "failed") failing.push(c.label);
      text += await this.#line(c, r);
    }
    return { ran: true, failing, text: `${BEFORE_DONE_HEAD} (${tries + 1} of ${this.settings.maxContinues}):\n${withoutEnd(text)}` };
  }
  /** The turn ends with checks still failing: the user is told. */
  stillFailing(who: () => Origin, checks: readonly string[], tries: number): void { this.bus.publish(who(), "checks.still_failing", { tries, checks }); }

  async #one(c: Check, when: When, step: number, who: () => Origin, run: Runner): Promise<Result> {
    const its = { check: c.label, when, tool: c.tool }, inStep = step > 0 ? { step } : {};
    this.bus.publish(who(), "check.started", { ...its, ...inStep });
    const t0 = performance.now(), ran = await run(code(c)), { output, ...r } = await result(ran, Math.floor(performance.now() - t0));
    this.bus.publish(who(), "check.finished", { ...its, ...r, ...inStep });
    this.#last.set(`${when}\0${c.label}`, { ...r, output, at: new Date() });
    return { ...r, output };
  }
  async #line(c: Check, r: Result): Promise<string> {
    const time = seconds(r.durationMs), start = `- ${c.label}: `;
    if (r.outcome === "passed") return `${start}passed (${time})\n`;
    if (r.outcome === "error") return `${start}could not run: ${r.summary}\n`;
    const output = await trim(r.output, this.settings.outputChars);
    return `${start}FAILED (${r.timedOut ? "timed out" : "exit " + r.exitCode}, ${time})\n  ` +
      `${output === "" ? "(no output)" : output.replaceAll("\n", "\n  ")}\n`;
  }

  /** For /checks: each configured check, when it runs, and its last result. */
  describe(): Line[] {
    const { afterEdit, beforeDone, subagents, maxContinues } = this.settings;
    const section = (head: string, list: readonly Check[], when: When): Line[] => list.length === 0 ? [] : [[["heading", head]], ...list.map((c): Line => {
      const r = this.#last.get(`${when}\0${c.label}`), paths = when === "afterEdit" && c.paths.length > 0 ? ` (${c.paths.join(", ")})` : "";
      return ["  ", ["code", c.label], ["dim", paths], " · ", ...r ? [[r.outcome === "passed" ? "step" : "error", r.outcome],
        ["dim", ` in ${seconds(r.durationMs)} at ${clock(r.at)}`], r.summary === "" ? "" : ": " + r.summary] as const : [["dim", "not run yet"]] as const];
    })];
    return [
      [["heading", "Checks"], " are ", this.#on ? ["step", "on"] : ["warning", "off for this session"], ["dim", (this.#on ? "" :
        " (/checks on starts them again)") + `; subagents ${subagents ? "run them too" : "leave them to the main agent"}; a failing beforeDone ` +
        `makes the agent go on up to ${maxContinues} times a turn.`]],
      ...section("After a step that changed files (checks.afterEdit):", afterEdit, "afterEdit"),
        ...section("Before the turn ends (checks.beforeDone):", beforeDone, "beforeDone"),
    ];
  }
}

/** The code a check runs: one api.tool call; the name and the request are JSON literals, nothing else is put in. */
export const code = (c: Check): string =>
  `(function () { try { return JSON.stringify({ok: true, result: JSON.parse(api.tool(${write(c.tool)}, ${c.request}))}); } catch (e) { return ` +
    `JSON.stringify({ok: false, error: String(e && e.message || e)}); } })()`;
/** What the code's answer says. It comes from the engine, where the agent's helpers ran first, so only an exit code of 0 passes. */
export async function result(r: RunResult, ms: number): Promise<Result> {
  const error = (summary: string): Result => ({ outcome: "error", exitCode: -1, timedOut: false, durationMs: ms, summary, output: "" });
  if (r.status !== "ok" || r.value === null) return error(cut(r.error ?? r.status + (r.limit === null ? "" : ` (${r.limit})`), 300));
  let v: unknown;
  try { v = await parseInSlices(r.value); }
  catch { return error("the check's result didn't parse"); }
  if (at(v, "ok") !== true) return error(cut(asText(at(v, "error"), "it failed"), 300));
  const res = at(v, "result"), exit = at(res, "exitCode"), exitCode = typeof exit === "number" ? asInt(exit) : -1, timedOut = at(res, "timedOut") === true,
    took = at(res, "durationMs");
  const output = asText(at(res, "output")), passed = exitCode === 0 && !timedOut;
  return { outcome: passed ? "passed" : "failed", exitCode, timedOut, durationMs: took === undefined ? ms : asInt(took),
    summary: passed ? "" : await summary(output), output };
}
/** The first line that looks like a failure, else the last line that isn't blank. */
export const summary = (output: string): Promise<string> => inSlices((function* () {
  let last = "", i = 0;
  for (const line of lines(output)) {
    if (due(i++)) yield;
    const s = P.strip(line);
    if (s === "") continue;
    last = s;
    if (FAILING.test(s)) break;
  }
  return cut(last, 200);
})());
/** Tenths of a second, half a tenth up. */
export const seconds = (ms: number): string => `${(Math.floor((ms + 50) / 100) / 10).toFixed(1)} s`;
/** A time of day, without its seconds when there are none. */
const clock = (d: Date): string => [d.getHours(), d.getMinutes(),
  ...d.getSeconds() === 0 ? [] : [d.getSeconds()]].map(n => String(n).padStart(2, "0")).join(":");
const withoutEnd = (s: string): string => P.strip("." + s).slice(1);

/**
 * Output that fits in `cap` characters as it is; else the lines that look like failures, up to half the cap, then the last lines up to the cap, with how much
 * was left out.
 */
export const trim = (output: string, cap: number): Promise<string> => inSlices((function* () {
  const out = P.strip(output);
  if (out.length <= cap) return out;
  const short = (l: string): string => cut(withoutEnd(l), LINE_CHARS), seen = new Set<string>(), tail: string[] = [];
  let failing = "", used = 0, i = 0;
  for (const l of lines(out)) {
    if (due(i++)) yield;
    const s = short(l);
    if (!FAILING.test(s) || seen.has(s)) continue;
    seen.add(s);
    if (failing.length + s.length + 1 > Math.floor(cap / 2)) break;
    failing += s + "\n";
  }
  const room = cap - failing.length;
  for (let end = out.length; end >= 0;) {
    const from = end === 0 ? 0 : out.lastIndexOf("\n", end - 1) + 1, s = short(out.slice(from, end));
    if (used + s.length + 1 > room) {
      if (tail.length === 0) { tail.push(s.slice(Math.max(0, s.length - room))); used = room; }
      break;
    }
    tail.push(s);
    used += s.length + 1;
    end = from - 1;
  }
  return `${failing === "" ? "" : "Failing lines:\n" + failing}Last ` +
    `lines:\n${tail.reverse().join("\n")}\n[${grouped(Math.max(0, out.length - failing.length - used))} characters left out]`;
})());

/**
 * Whether a changed path matches one of the globs (none: every path). A glob without '/' matches the file name at any depth; one with '/' the path from the
 * workspace root; with `**` and '/' at its start it matches at the root too.
 */
export function matches(globs: readonly string[], changed: readonly string[]): boolean {
  if (globs.length === 0) return true;
  const whole: ((p: string) => boolean)[] = [], names: ((n: string) => boolean)[] = [];
  for (const g of globs) {
    (g.includes("/") ? whole : names).push(glob(g));
    if (g.startsWith("**/")) whole.push(glob(g.slice(3)));
  }
  return changed.some(c => { const p = P.of(c), n = P.fileName(p); return whole.some(m => m(p)) || n !== null && names.some(m => m(n)); });
}
