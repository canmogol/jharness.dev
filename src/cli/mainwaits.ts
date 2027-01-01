// What the main agent waits for (spec 263): the subagents that work, kept from their events, and the row that names them, such as `⧗ main waits for sub-5 ·
// 1m 36s · step 9 · TASK…   /follow sub-5`. When main won't go on by itself, the row says that and what to do. screen.ts draws it.
import { oneLine } from "../agent/javatext.ts";
import type { Event } from "../events/bus.ts";
import { strip } from "../events/paths.ts";
import { asBool, asInt, asText } from "../net/jsonfields.ts";
import { elapsed } from "./statusstate.ts";
import { nameOf } from "./talking.ts";
import { escape } from "./terminalsafe.ts";
import { cutTo, width, type Grouping } from "./width.ts";

/** What main does now: its turn runs; or it is idle and goes on by itself, once the user writes, or once the prompt is back at it. */
export type MainNow = "works" | "itself" | "written" | "switch";
export interface Worker {
  readonly name: string;
  /** Its custom agent's name, or sub-N where it has none or another one works by the same. */
  readonly label: string;
  readonly task: string;
  readonly since: number;
  readonly steps: number;
  /** Whether it waits for the user's answer. */
  readonly held: boolean;
}
export interface Waits {
  /** Main waits for these; or it goes on once written to or switched back to; or they are the user's, and main gets nothing of them. */
  readonly how: "waits" | "written" | "switch" | "user";
  /** Those that wait for an answer first. */
  readonly agents: readonly Worker[];
}
export interface RowOptions {
  readonly now: number;
  readonly columns: number;
  readonly unicode: boolean;
  readonly grouping: Grouping;
  /** The subagent that /follow shows: the row needn't say how to. */
  readonly following?: string | null;
  /** For a line that stays as it is printed: no times and steps. */
  readonly printed?: boolean;
}
type Run = Omit<Worker, "label"> & { readonly background: boolean; readonly byUser: boolean };
/** The least of a task that is worth its room. */
const TASK_MIN = 12;
const NEXT = { written: "write to main to go on", switch: "/switch main to go on" };

export class MainWaits {
  clock: () => number = Date.now;
  readonly #runs = new Map<string, Run>();
  /** What each subagent runs as: a follow-up's event doesn't say it. */
  readonly #custom = new Map<string, string>();

  /** Takes an event in; true when others work than before, or one waits for the user. */
  onEvent({ type, agent, body: b }: Event): boolean {
    const was = this.#runs.get(agent), begins = (task: string): true => {
      this.#runs.set(agent, { name: agent, task, background: asBool(b["background"]), byUser: b["by"] === "user",
        since: this.clock(), steps: 0, held: false });
      return true;
    };
    switch (type) {
      case "subagent.started": this.#custom.set(agent, asText(b["customAgent"])); return begins(asText(b["task"]));
      case "subagent.continued": return begins(asText(b["message"]));
      case "subagent.completed": return this.#runs.delete(agent);
      case "loop.code": if (was) this.#runs.set(agent, { ...was, steps: asInt(b["step"]) }); return false;
      case "subagent.waiting": case "subagent.wait_ended":
        if (was) this.#runs.set(agent, { ...was, held: type === "subagent.waiting" });
        return was !== undefined;
      default: return false;
    }
  }
  /** @param talking the agent that the prompt talks to, which shows its own work */
  waits(main: MainNow, talking = "main"): Waits | null {
    const all = [...this.#runs.values()].filter(r => r.name !== talking), behind = all.filter(r => r.background);
    const say = (how: Waits["how"], some: readonly Run[]): Waits | null => some.length === 0 ? null
      : { how, agents: [...some.filter(r => r.held), ...some.filter(r => !r.held)].map(r => this.#worker(r)) };
    if (main === "works") return say("waits", all.filter(r => !r.background));
    return say(main === "itself" ? "waits" : main, behind.filter(r => !r.byUser)) ?? say("user", behind);
  }
  #worker({ name, task, since, steps, held }: Run): Worker { return { name, task, since, steps, held, label: this.labels([name])[0]! }; }
  /** What these go by, next to each other and to those that work: a custom agent's name, or sub-N where it has none or two have the same. */
  labels(names: readonly string[]): string[] {
    const own = (n: string): string | null => nameOf(this.#custom.get(n) ?? ""), all = [...new Set([...this.#runs.keys(), ...names])].map(own);
    return names.map(n => { const o = own(n); return o === null || all.filter(x => x === o).length > 1 ? n : o; });
  }
}

/** The row, narrower than the window and safe to print: the longest form that fits. */
export function waitsRow({ how, agents }: Waits, { now, columns, unicode, grouping, following = null, printed = false }: RowOptions): string {
  const sep = unicode ? " · " : " - ", dots = unicode ? "…" : ".", sign = unicode ? "⧗ " : "* ", max = Math.max(1, columns - 1), waits = how === "waits";
  const wide = (s: string): number => width(s, grouping), cut = (s: string, most: number): string => wide(s) <= most ? s : cutTo(s, Math.max(0, most - 1), grouping) + dots;
  const safe = (s: string): string => escape(oneLine(strip(s))), time = (a: Worker): string => elapsed(Math.max(0, Math.trunc((now - a.since) / 1000)));
  const one = agents.length === 1, forms: string[] = [];
  if (one) {
    const a = agents[0]!, who = safe(a.label), at = printed ? "" : sep + time(a);
    if (!waits) {
      const next = sep + (how === "user" ? "its reply shows here" : NEXT[how]);
      forms.push(...(a.held ? ["waits for you"] : ["is still working", "works"]).flatMap(does => [who + " " + does + at + next, who + " " + does + next]), next.slice(sep.length));
    } else if (a.held) {
      const head = "main waits for " + who, you = sep + "it waits for you", hint = `   /answer ${a.name}`;
      forms.push(head + at + you + hint, head + you + hint, head + you, who + " waits for you");
    } else {
      const head = "main waits for " + who, hint = following === a.name ? "" : `   /follow ${a.name}`, step = printed || a.steps === 0 ? "" : `${sep}step ${a.steps}`,
        task = safe(a.task), room = max - wide(sign + head + at + step + sep + hint);
      if (task !== "" && room >= Math.min(TASK_MIN, wide(task))) forms.push(head + at + step + sep + cut(task, room) + hint);
      forms.push(head + at + step + hint, head + at + hint, head + at, head);
    }
  } else {
    const n = agents.length, held = agents.filter(a => a.held).length, you = held === 0 ? "" : `, ${held} ${held === 1 ? "waits" : "wait"} for you`;
    const head = waits ? `main waits for ${n} subagents` : `${n} subagents are still working`,
      next = waits ? "   /agents" : sep + (how === "user" ? "their replies show here" : NEXT[how]);
    const parts = agents.map(a => { const about = [...printed ? [] : [time(a)], ...a.held ? ["waits for you"] : []].join(", ");
      return safe(a.label) + (about === "" ? "" : ` (${about})`); });
    // Never cut before one that waits for the user.
    for (let k = n; k > 0 && k >= held; k--) forms.push(`${head}: ${parts.slice(0, k).join(sep)}${k < n ? `${sep}+${n - k} more` : ""}${next}`);
    forms.push(head + you + next, head + you, ...waits ? [`${n} subagents work${you}`] : [`${n} subagents work${next}`, next.slice(sep.length)]);
  }
  const all = forms.map(f => sign + f);
  return all.find(f => wide(f) <= max) ?? cut(all.at(-1)!, max);
}
