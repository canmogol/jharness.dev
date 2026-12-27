// A session for tests whose subagents each play replies of their own.
import type { SessionSubagents } from "../../src/agent/sessionparts.ts";
import { subagents, type SubagentOptions } from "../../src/agent/subagentrunner.ts";
import type { Fields } from "../../src/events/json.ts";
import { ReplayProvider } from "../../src/llm/replay.ts";
import { until } from "../support/until.ts";
import { Asking, open, type Opened, type Setup } from "./opened.ts";

type Model = NonNullable<SubagentOptions["provider"]>;
export interface WithSubs extends Omit<Setup, "subagents"> {
  /** Each subagent's replies, by its name; "no reply" for one that isn't here. Without it they share main's. */
  readonly subs?: Readonly<Record<string, readonly (string | Fields)[]>>;
  readonly ask?: Asking;
  /** Other models for some of them. */
  readonly models?: (usual: Model) => Model;
  readonly made?: SubagentOptions;
}
export interface OpenedSubs extends Opened {
  readonly ask: Asking;
  readonly agents: SessionSubagents;
  /** The i-th request's last message of a subagent. */
  told(name: string, i: number): string;
  readonly subs: ReadonlyMap<string, ReplayProvider>;
}
export async function openSubs({ subs: replies, ask = new Asking(), made, models = m => m, ...o }: WithSubs = {}): Promise<OpenedSubs> {
  const subs = new Map<string, ReplayProvider>(), s = await open({ prompter: ask.prompter, ...o, subagents: p => subagents({ ...replies &&
    { provider: models(t => {
    const r = new ReplayProvider((replies[t.agent] ?? ["no reply"]).map(x => typeof x === "string" ? { reply: x } : x), p.bus, t.origin);
    subs.set(t.agent, r);
    return r;
  }) }, ...made })(p) });
  return Object.assign(s, { ask, agents: s.session.subagents!, subs, told: (name: string,
    i: number) => subs.get(name)!.requests[i]!.messages.at(-1)!.content });
}
export const quiet = (s: OpenedSubs): Promise<void> => until("background subagents to finish", () => s.agents.running().length === 0);
export const status = (s: OpenedSubs, i = 0): string => s.agents.list()[i]!.status;
export const waits = (s: OpenedSubs, i = 0): Promise<void> => until("a held question", () => s.agents.list()[i]?.status === "waiting");
/** The id of the question that an agent holds. */
export const held = (s: Pick<Opened, "session">, agent: string): string => s.session.heldQuestions().get(agent)!.id;
/** A block that starts a subagent in the background. */
export const background = (task = "work"): string => "```js\napi.spawnAgent({task: '" + task + "', background: true}); 'started'\n```";
