// A session for tests: a home, a workspace, a model that plays given replies, and the events.
import { join } from "node:path";
import type { TurnOptions } from "../../src/agent/agentloop.ts";
import type { Session } from "../../src/agent/session.ts";
import { openSession, type SessionOptions } from "../../src/agent/sessionopen.ts";
import type { TurnResult } from "../../src/agent/turnstop.ts";
import { parse } from "../../src/config/settings.ts";
import type { AgentLoop } from "../../src/agent/agentloop.ts";
import type { Event, EventBus, Origin } from "../../src/events/bus.ts";
import type { Fields } from "../../src/events/json.ts";
import { ReplayProvider } from "../../src/llm/replay.ts";
import type { ModelProvider } from "../../src/llm/modelprovider.ts";
import { read } from "../../src/events/sessionlog.ts";
import type { Operation } from "../../src/security/operation.ts";
import { defaultGate, type Answer, type Prompter } from "../../src/security/permissions.ts";
import { ENGINE } from "../support/engine.ts";
import { dir, file, temp } from "../support/help.ts";

export const js = (code: string): string => "```js\n" + code + "\n```";
/** Runs each call of a list and gives what it ended in, one a line. */
export const tries = (...calls: string[]): string =>
  js(`const out = [];\nfor (const f of [${calls.map(c => `() => ${c}`).join(", ")}]) {\n  try { f(); out.push('ok'); } catch (e) { out.push(e.message); }\n}\nout.join('\\n')`);
export type Claims = Parameters<ReplayProvider["claim"]>[0];
export interface Places { readonly home: string; readonly root: string; readonly tmp: string }
export interface Setup extends Partial<Omit<SessionOptions, "settings" | "home" | "workspace" | "provider">>, Partial<Places> {
  readonly settings?: string;
  readonly replies?: readonly (string | Fields)[];
  readonly claims?: Claims;
  /** Another model than one that plays replies; null for the settings' own profile. */
  readonly provider?: ((bus: EventBus, origin: () => Origin) => ModelProvider) | null;
  /** Other settings than `settings`: as the program layers them, say. */
  readonly settingsOf?: () => SessionOptions["settings"];
  /** Writes what has to be there before the session opens. */
  readonly before?: (p: Places) => void;
}
export interface Opened extends AsyncDisposable, Places {
  readonly session: Session;
  readonly loop: AgentLoop;
  readonly bus: EventBus;
  readonly replay: ReplayProvider;
  /** From the session's first on. */
  readonly events: Event[];
  turn(prompt: string, o?: TurnOptions): Promise<TurnResult>;
  of(type: string): Fields[];
  /** The last message of the i-th request. */
  asked(i: number): string;
  close(): Promise<void>;
}
/** What tests pass to every engine: they run in Bun, which can't start itself as one. */
export const TEST_ENGINE = { program: ENGINE, cgroup: "none" } as const;
export async function open({ settings = "{}", replies = [], claims, provider, before, settingsOf, tmp = temp(), home = join(tmp, "home"), root = join(tmp, "ws"), ...o }: Setup = {}): Promise<Opened> {
  const places = { tmp, home: dir(home), root: dir(root) }, events: Event[] = [];
  file(join(root, "src/App.java"), "class App {\n  int answer() { return 41; }\n}\n");
  before?.(places);
  let replay!: ReplayProvider;
  const model = (bus: EventBus, origin: () => Origin): ModelProvider => {
    bus.subscribe(e => { events.push(e); });
    replay = new ReplayProvider(replies.map(r => typeof r === "string" ? { reply: r } : r), bus, origin, claims);
    return provider?.(bus, origin) ?? replay;
  };
  const session = await openSession({ home, workspace: root, settings: settingsOf?.() ?? parse(settings, "test"), engine: TEST_ENGINE, ...provider !== null && { provider: model },
    ...o, ...!o.gate && o.prompter === undefined && { gate: defaultGate } });
  if (provider === null) session.bus.subscribe(e => { events.push(e); });
  const { loop, bus } = session, close = (): Promise<void> => session.close();
  return { ...places, session, loop, bus, replay, events, turn: (p, t) => t ? loop.turn(p, t) : session.turn(p), of: type => events.filter(e => e.type === type).map(e => e.body),
    asked: i => replay.requests[i]!.messages.at(-1)!.content, close, [Symbol.asyncDispose]: close };
}
export const jh = (base: string, ...path: string[]): string => join(base, ".jharness", ...path);
/** A prompter that gives `answer`, which may change, and keeps what it was asked. */
export class Asking {
  readonly ops: Operation[] = [];
  constructor(public answer: Answer | ((op: Operation) => Answer) = "once") {}
  readonly prompter: Prompter = async op => { this.ops.push(op); return { answer: typeof this.answer === "function" ? this.answer(op) : this.answer }; };
  get apis(): string[] { return this.ops.map(o => o.api); }
}
/** The events of a closed session's log. */
export const logged = (s: Pick<Opened, "session">, type?: string): Fields[] =>
  (read(s.session.logPath) as Fields[]).filter(e => type === undefined || e["type"] === type);
