import { readFileSync } from "node:fs";
import { ENVELOPE } from "../../src/events/bus.ts";
import { parseObject, type Fields } from "../../src/events/json.ts";
import { events } from "./contracts.ts";

/**
 * Spec 163: what a session log must still be after any fault: every line one JSON object with the whole envelope, ids in order,
 * each turn that started also completed, and (spec 168) every event fits contracts/events. Returns the events, or throws an error
 * that names the first broken line.
 */
export function validLog(log: string): Fields[] {
  const out: Fields[] = [], open = new Map<string, number>();
  let last = "";
  for (const [i, line] of readFileSync(log, "utf8").replace(/\n$/, "").split("\n").entries()) {
    const at = `${log} line ${i + 1}`, shown = line.length > 200 ? line.slice(0, 200) + "…" : line;
    let e: Fields;
    try { e = parseObject(line); } catch (x) { throw new Error(`${at} is not JSON: ${shown}`, { cause: x }); }
    for (const f of ENVELOPE) if (!Object.hasOwn(e, f)) throw new Error(`${at} has no "${f}": ${shown}`);
    events.require(e, at);
    const id = e["id"] as string, agent = e["agent"] as string, type = e["type"];
    if (id <= last) throw new Error(`${at}: id ${id} is not after ${last}`);
    last = id;
    // A subagent's turns follow the main agent's number, so a background one may end in a later turn: per agent.
    const turns = (open.get(agent) ?? 0) + (type === "turn.started" ? 1 : type === "turn.completed" ? -1 : 0);
    if (turns < 0) throw new Error(`${at}: ${agent} completed a turn it never started`);
    open.set(agent, turns);
    out.push(e);
  }
  for (const [agent, n] of open) if (n !== 0) throw new Error(`${log}: ${agent} has ${n} more turn.started than turn.completed`);
  return out;
}
