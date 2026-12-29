// One agent's engine: the limits of its sandbox profile, the events of each run, and what every block of the agent starts with.
import type { HostType } from "../events/eventtypes.ts";
import type { EventBus, Origin } from "../events/bus.ts";
import { SYSTEM, within } from "../events/clock.ts";
import type { Fields } from "../events/json.ts";
import { Engine, type Clock, type Host, type Limits, type Options, type Result } from "./engine.ts";
import type { Source } from "./wire.ts";

/** A sandbox profile from the settings: the values as the user wrote them, for messages, and what they mean. */
export interface EngineProfile {
  readonly name: string;
  /** Keyed as in the settings, such as sandbox.MaxCPUTime. */
  readonly values: Readonly<Record<string, string>>;
  readonly limits: Limits;
}

/** The outcome of one block, as the loop and the hooks see it. */
export interface RunResult {
  /** ok, error (the script's own), limit, cancelled (the wall clock or Esc) or failed (the engine's process). */
  readonly status: Result["status"];
  /** The block's completion value as text: strings as they are, other values as JSON. */
  readonly value: string | null;
  readonly error: string | null;
  /** The line in the agent's code where the error happened, from 1, or 0 when unknown. */
  readonly line: number;
  readonly limit: string | null;
  /** What the code wrote to the console. */
  readonly output: string;
  readonly durationMs: number;
  /** The system let no engine start, so none of the code ran. */
  readonly unstarted?: true;
}
/** The text the agent loop sends back to the model. */
export function forModel(r: RunResult): string {
  const said = r.output === "" ? "" : `Console output:\n${r.output}${r.output.endsWith("\n") ? "" : "\n"}`;
  return said + (r.status === "ok" ? `Result: ${r.value ?? "undefined"}` : `Error${r.line > 0 ? ` at line ${r.line}` : ""}: ${r.error}`);
}

export class AgentEngine {
  /** A custom agent's helpers.js, run before every block. */
  helpers: string | null = null;
  /** The saved functions, asked for at the start of every block, which has them as `fn`. */
  functions: () => Source[] = () => [];
  /** The helpers.js of each skill the agent loaded, asked for at the start of every block. */
  skillHelpers: () => Source[] = () => [];
  readonly #engine: Engine;

  constructor(readonly agent: string, readonly profile: EngineProfile, readonly bus: EventBus, readonly origin: () => Origin, options: Options = {}) {
    this.#engine = new Engine(profile.limits, options);
  }

  /** Runs one block in a process of its own. Never throws for what the script does. */
  async run(code: string, host: Host): Promise<RunResult> {
    this.#publish("sandbox.run_started", { profile: this.profile.name, agent: this.agent });
    let call: Promise<string> | null = null, clock: Clock | null = null;
    const t = await this.#engine.run({ code, helpers: this.helpers, functions: listed(this.functions), skillHelpers: listed(this.skillHelpers) }, (...a) => {
      const answer = host(...a);
      clock = a[2];
      return answer instanceof Promise ? call = answer : answer;
    });
    // What the last call did is in the log before the run's end, and nothing of it reaches into the next run.
    const left = call && !await within(SYSTEM, clock!.endMs, call) ? clock!.unheard() : {};
    const bad = t.status !== "ok";
    const r: RunResult = {
      status: t.status, value: bad ? null : t.value, error: bad ? this.#message(t) : null, line: bad ? t.line : 0, limit: t.limit || null,
      output: t.output, durationMs: Math.floor(t.ms), ...t.unstarted && { unstarted: true },
    };
    if (t.limit === "wallClock") this.#publish("sandbox.watchdog", { step: "context_close", wallClockMs: this.profile.limits.wallMs });
    if (t.memory) this.#publish("memory.stopped", { ...t.memory });
    if (r.status === "limit") this.#publish("sandbox.limit_exceeded", { limit: r.limit, message: r.error });
    this.#publish("sandbox.run_completed", { status: r.status, durationMs: r.durationMs, ...bad && { error: r.error, line: r.line }, ...left });
    return r;
  }
  /** A CPU limit is named as the user wrote it. */
  #message(t: Result): string {
    const cpu = this.profile.values["sandbox.MaxCPUTime"];
    return t.limit === "sandbox.MaxCPUTime" && cpu !== undefined ? t.error.replace(/Maximum CPU time limit of \S+/, `Maximum CPU time limit of ${cpu}`) : t.error;
  }
  #publish(type: HostType, body: Fields): void { this.bus.publish(this.origin(), type, body); }

  /** Whether the code parses, without running it: null, or the message and line. */
  async check(code: string): Promise<{ error: string; line: number } | null> {
    const r = await this.#engine.check(code);
    return r.status === "ok" ? null : { error: r.error, line: r.line };
  }
  /** Esc: ends the running block, if any, which then returns `cancelled`. */
  cancel(): void { this.#engine.cancel(); }
  /** Why no engine can start here, where that is known only now. */
  set without(why: string | null) { this.#engine.without = why; }
  /** Between two turns no process waits for the next block. */
  rest(): void { this.#engine.rest(); }
  wake(): void { this.#engine.wake(); }
  close(): void { this.#engine.close(); }
}

/** A list that can't be read costs the block its functions, not the run. */
function listed(ask: () => Source[]): Source[] {
  try { return ask(); }
  catch { return []; }
}
