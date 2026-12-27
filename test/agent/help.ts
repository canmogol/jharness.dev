// What the tests of the agent's stores share.
import { join } from "node:path";
import { NO_MORE, type Definitions } from "../../src/agent/denieddefinitions.ts";
import type { RunScript } from "../../src/agent/commandrunner.ts";
import { AgentEngine } from "../../src/engine/agentengine.ts";
import { PROFILES, type Host } from "../../src/engine/engine.ts";
import { EventBus, main, type Event } from "../../src/events/bus.ts";
import { defaultGate } from "../../src/security/permissions.ts";
import { ENGINE } from "../support/engine.ts";
import { dir, file, temp } from "../support/help.ts";

export interface Setup extends Definitions { readonly tmp: string; readonly bus: EventBus; readonly events: Event[];
  readonly origin: () => { agent: string; turn: number }; of(type: string): Event["body"][] }
/** A home and a workspace, and a bus that keeps its events. */
export function setup(trusted = true): Setup {
  const tmp = temp(), bus = new EventBus("s-test"), events: Event[] = [];
  bus.subscribe(e => { events.push(e); });
  return { tmp, home: dir(tmp, "home"), workspace: dir(tmp, "ws"), trusted, deny: NO_MORE, bus, events, origin: () => main(1),
    of: type => events.filter(e => e.type === type).map(e => e.body) };
}
/** Writes a file below base/.jharness. */
export const put = (base: string, path: string, text: string): string => file(join(base, ".jharness", path), text);
/** The Error that a promise must end in, as its message. */
export async function refusal(p: Promise<unknown> | (() => unknown)): Promise<string> {
  try { await (typeof p === "function" ? p() : p); }
  catch (e) { return (e as Error).message; }
  throw new Error("it wasn't refused");
}
/** Runs scripts in real engines, whose api calls `host` answers. */
export const runs = (host: Host = () => JSON.stringify({ error: "no api here" }), cpuMs?: number): RunScript => async (name, js) => {
  const limits = { ...PROFILES.subagent, ...cpuMs !== undefined && { cpuMs } };
  const e = new AgentEngine("command-" + name, { name: "subagent", values: {}, limits }, new EventBus("s-run"), () => main(1),
    { program: ENGINE, cgroup: "none" });
  try { return await e.run(js, host); }
  finally { e.close(); }
};
export const gate = defaultGate;
/** The longest time in milliseconds that others waited for a turn while `f` ran. */
export async function longest(f: () => Promise<unknown>): Promise<number> {
  let last = performance.now(), held = 0, on = true;
  const tick = (): void => { const now = performance.now(); held = Math.max(held, now - last); last = now; if (on) setImmediate(tick); };
  setImmediate(tick);
  try { await f(); }
  finally { on = false; }
  tick();
  return held;
}
