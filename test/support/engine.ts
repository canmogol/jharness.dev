import { existsSync } from "node:fs";
import { AgentEngine, type EngineProfile } from "../../src/engine/agentengine.ts";
import { PROFILES, type Host, type Limits, type Options } from "../../src/engine/engine.ts";
import { EventBus, type Event } from "../../src/events/bus.ts";

/** The built engine: a test runs in Bun itself, which can't start itself as the engine. */
export const ENGINE = import.meta.dir + "/../../bin/here/jharness-engine";
if (!existsSync(ENGINE)) throw new Error("build first: ./build.sh");

/** An engine with small limits, a bus that keeps its events, and no systemd in the way. */
export function engine(limits: Partial<Limits> = {}, values: Record<string, string> = {}, o: { readonly [K in keyof Options]?: Options[K] | undefined } = {}): { e: AgentEngine; events: Event[]; types: () => string[] } {
  const events: Event[] = [], bus = new EventBus("s-test");
  bus.subscribe(x => { events.push(x); });
  const profile: EngineProfile = { name: "main", values, limits: { ...PROFILES.main, ...limits } };
  return { e: new AgentEngine("main", profile, bus, () => ({ agent: "main", turn: 1 }), { program: ENGINE, cgroup: "none", ...o } as Options), events, types: () => events.map(x => x.type) };
}
/** Answers stat and readFile from a few made-up files, and refuses the rest. */
export const files: Host = (method, [path]) => JSON.stringify(
  method === "stat" ? { value: JSON.stringify({ path, exists: path === "a.txt" }) } : method === "readFile" && path === "src/App.java" ? { value: "class App {}\n" } : { error: `no ${method} here` });
