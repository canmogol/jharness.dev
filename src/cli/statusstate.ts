// The status line's values (spec 042, D-080), kept from events, so that a refresh asks nobody and reads no file.
import { oneLine } from "../agent/javatext.ts";
import type { Event } from "../events/bus.ts";
import type { Fields } from "../events/json.ts";
import { strip } from "../events/paths.ts";
import { asBool, asInt, asText } from "../net/jsonfields.ts";
import { estimate } from "../llm/modelprovider.ts";
import { marked, millionths } from "./usage.ts";

/** The most of a branch's name that shows. */
export const BRANCH_MAX = 32;
const has = (b: Fields, k: string): boolean => b[k] !== undefined;
const int = (v: unknown, or: number): number => typeof v === "number" ? asInt(v) : or;

export class StatusState {
  profile: string | null = null;
  provider: string | null = null;
  model: string | null = null;
  contextTokens = 0;
  contextWindow = 0;
  contextEstimated = true;
  compactAt = 0;
  /** Where the price's first tier starts, or 0 (spec 204). */
  priceTier = 0;
  mode = "ask";
  plan = false;
  /** The agent that the prompt talks to (spec 067), and the name that stands for it (spec 152). */
  agent = "main";
  agentLabel: string | null = null;
  turn = 0;
  busy = false;
  /** Every agent's cost so far, and whether any request had a price (spec 049). */
  cost = 0;
  /** How many of its requests are estimated (spec 264). */
  estimated = 0;
  about = 0;
  priced = false;
  workspace = "";
  /** The workspace's branch, or the short commit of a detached HEAD; null outside git (spec 137). */
  branch: string | null = null;
  detached = false;
  /** The clock of the seconds shown. */
  clock: () => number = Date.now;
  /** Each agent with a question that waits, oldest first, and the question (spec 068). */
  readonly waiting = new Map<string, string>();
  /** How many subagents the idle main agent waits for, and how many of those wait for an answer themselves (spec 263); the screen sets it. */
  waitedFor: () => { readonly all: number; readonly held: number } = () => ({ all: 0, held: 0 });
  /** The background subagents, and whether each is held on a question. */
  readonly #agents = new Map<string, boolean>();
  #mainHeld = 0;
  #busySince = 0;
  /** When the main agent's request went out, while nothing has come back; else 0. */
  #waitingSince = 0;
  #cacheRead = 0;
  #cacheWrite = 0;
  #inputTokens = 0;
  #cacheReadTotal = 0;

  /** Takes one event in; true when the line may look different. */
  apply({ type, agent, turn, body: b }: Event): boolean {
    const main = agent === "main";
    switch (type) {
      case "turn.started":
        if (!main) return false;
        this.turn = turn;
        this.busy = true;
        this.#busySince = this.clock();
        this.#waitingSince = 0;
        return true;
      case "turn.completed":
        if (!main) return false;
        this.busy = false;
        this.#waitingSince = 0;
        if (has(b, "contextTokens")) { this.contextTokens = asInt(b["contextTokens"]); this.contextEstimated = b["contextEstimated"] === true; }
        if (has(b, "contextWindow")) this.contextWindow = asInt(b["contextWindow"]);
        return true;
      case "model.request":
        if (!main || !this.busy) return false;
        this.#waitingSince = this.clock();
        return true;
      case "model.delta": case "model.thinking_delta":
        // Only the first piece of a reply changes the line: it ends the wait.
        if (!main || this.#waitingSince === 0) return false;
        this.#waitingSince = 0;
        return true;
      case "model.completed": {
        const costed = has(b, "costUsd");
        if (costed) { this.cost += typeof b["costUsd"] === "number" ? b["costUsd"] : 0; this.priced = true; }
        if (b["usageEstimated"] === true) this.estimated++;
        if (b["inputEstimated"] === true) this.about++;
        if (!main) return costed;
        this.#waitingSince = 0;
        const input = asInt(b["inputTokens"]);
        if (input > 0) { this.#inputTokens = input; this.contextTokens = input + (b["usageEstimated"] === true ? estimate(asText(b["text"])) : asInt(b["outputTokens"])); this.contextEstimated = b["inputEstimated"] === true; }
        this.#cacheRead = asInt(b["cacheReadTokens"]);
        this.#cacheWrite = asInt(b["cacheWriteTokens"]);
        this.#cacheReadTotal += this.#cacheRead;
        return true;
      }
      case "conversation.cleared":
        if (!main) return false;
        this.contextTokens = 0;
        this.contextEstimated = true;
        return true;
      case "context.compacted": case "context.let_go":
        if (!main) return false;
        this.contextTokens = int(b["tokensAfter"], this.contextTokens);
        this.contextEstimated = true;
        return true;
      case "session.model_changed":
        this.profile = asText(b["profile"], this.profile ?? "");
        this.provider = asText(b["provider"], this.provider ?? "");
        this.model = asText(b["model"], this.model ?? "");
        this.contextWindow = int(b["contextWindow"], this.contextWindow);
        this.compactAt = int(b["compactAtTokens"], this.compactAt);
        if (has(b, "priceTier")) this.priceTier = int(b["priceTier"], 0);
        return true;
      case "permission.mode":
        this.mode = asText(b["mode"], this.mode);
        this.plan = this.mode === "plan";
        return true;
      case "plan.mode": this.plan = asBool(b["plan"]); return true;
      case "subagent.started": case "subagent.continued":
        if (!asBool(b["background"])) return false;
        this.#agents.set(agent, false);
        return true;
      case "subagent.waiting":
        this.waiting.set(agent, asText(b["summary"]));
        if (this.#agents.has(agent)) this.#agents.set(agent, true);
        return true;
      case "subagent.wait_ended":
        this.waiting.delete(agent);
        if (this.#agents.has(agent)) this.#agents.set(agent, false);
        return true;
      case "subagent.completed": { const was = this.waiting.delete(agent); return this.#agents.delete(agent) || was; }
      case "git.branch":
        this.branch = typeof b["branch"] === "string" ? b["branch"] : null;
        this.detached = asBool(b["detached"]);
        return true;
      case "question.waiting":
        this.#mainHeld++;
        this.waiting.set("main", asText(b["summary"]));
        return true;
      case "question.wait_ended":
        this.#mainHeld = Math.max(0, this.#mainHeld - 1);
        if (this.#mainHeld === 0) this.waiting.delete("main");
        return true;
      default: return false;
    }
  }
  /** How many background subagents run, and how many questions are held, main's too. */
  #counts(): { running: number; held: number } {
    const held = [...this.#agents.values()].filter(Boolean).length;
    return { running: this.#agents.size - held, held: held + this.#mainHeld };
  }
  get #percent(): number { return Math.round(100 * this.contextTokens / this.contextWindow); }

  /** What a statusline.js gets. */
  snapshot(items: readonly string[]): Fields {
    return {
      profile: this.profile, provider: this.provider, model: this.model,
      context: { tokens: this.contextTokens, window: this.contextWindow, percent: this.contextWindow > 0 ? this.#percent : 0, estimated: this.contextEstimated,
      compactAt: this.compactAt,
        priceTier: this.priceTier > 0 ? this.priceTier : null },
      mode: this.mode, plan: this.plan, agent: this.agent, agents: { ...this.#counts(), names: [...this.#agents.keys()], waitedFor: this.waitedFor().all },
      cache: { readTokens: this.#cacheRead, writeTokens: this.#cacheWrite, inputTokens: this.#inputTokens, readTotal: this.#cacheReadTotal },
      costUsd: this.priced ? millionths(this.cost) : null, turn: this.turn, busy: this.busy, waiting: this.busy && this.#waitingSince !== 0,
      busySeconds: this.busy ?
        this.#seconds(this.#busySince) : 0, workspace: this.workspace, branch: this.branch, detached: this.branch !== null && this.detached,
        line: this.line(items),
    };
  }
  /**
   * The row of waiting questions, `? 2 waiting: main (SUMMARY) · sub-3 (SUMMARY)  /answer NAME`, cut to the width with `+K more`; null when none waits for
   * another agent than the one the prompt talks to.
   */
  waitingRow(width: number): string | null {
    const parts = [...this.waiting].filter(([who]) => who !== this.agent).map(([who, summary]) => {
      const s = oneLine(strip(summary));
      return who + (s === "" ? "" : ` (${s.length > 60 ? s.slice(0, 60) + "…" : s})`);
    });
    if (parts.length === 0) return null;
    const tail = `  /answer ${parts.length === 1 ? parts[0]!.split(" ", 1)[0] : "NAME"}`, room = Math.max(20, width) - 1;
    let row = `? ${parts.length} waiting: `;
    for (const [i, p] of parts.entries()) {
      const sep = i === 0 ? "" : " · ", left = parts.length - i - 1, more = left > 0 ? ` · +${left} more` : "";
      if (i > 0 && row.length + sep.length + p.length + more.length + tail.length > room) { row += ` · +${left + 1} more`; break; }
      row += sep + p;
    }
    row += tail;
    return row.length > room ? row.slice(0, room - 1) + "…" : row;
  }
  /** The built-in line: the items that have something to say. */
  line(items: readonly string[]): string { return items.map(i => this.#item(i)).filter(p => p !== null && p !== "").join(" · "); }
  #item(item: string): string | null {
    switch (item) {
      case "model": return this.profile === null || this.profile === this.model ? this.model : `${this.profile} (${this.model})`;
      case "context": return this.contextWindow <= 0 ? null : `${this.contextEstimated ? "~" : ""}${this.#percent}% of ${kilo(this.contextWindow)}`;
      case "agent": return this.agentLabel !== null && this.agent !== "main" ? this.agentLabel : this.agent;
      case "mode": return this.plan ? "plan" : this.mode;
      case "agents": case "otherAgents": {
        const { running, held } = this.#counts(), { all, held: asks } = this.waitedFor(), others = Math.max(0, running - (all - asks));
        // The browser's header says in another place what main waits for.
        return [...all > 0 && item === "agents" ? [waitingFor(all)] : [], ...others > 0 ? [others + " running"] : [], ...held > 0 ? [held + " held"] : []].join(", ");
      }
      case "cache": return this.#cacheRead > 0 ? `cache ${kilo(this.#cacheRead)} read` : null;
      case "cost": return this.priced ? marked(this.cost, this) : null;
      case "turn": return [...this.turn > 0 ? ["turn " + this.turn] : [], ...this.busy ? [this.#doing()] : []].join(" · ");
      case "workspace": return this.workspace === "" ? null : this.branch === null || this.branch === "" ? this.workspace :
        `${this.workspace} (${cutBranch(this.branch)})`;
      default: return null;
    }
  }
  /** Spec 078: what the turn waits for, or how long it has worked. */
  #doing(): string {
    return this.#waitingSince !== 0 ? "waiting for the model " + elapsed(this.#seconds(this.#waitingSince)) : "working " +
      elapsed(this.#seconds(this.#busySince));
  }
  #seconds(since: number): number { return since <= 0 ? 0 : Math.max(0, Math.trunc((this.clock() - since) / 1000)); }
}
export const waitingFor = (n: number): string => `waiting for ${n} subagent${n === 1 ? "" : "s"}`;
export function cutBranch(name: string): string {
  if (name.length <= BRANCH_MAX) return name;
  const end = BRANCH_MAX - 1;
  // Never half of a surrogate pair.
  return name.slice(0, /[\ud800-\udbff]/.test(name[end - 1]!) ? end - 1 : end) + "…";
}
/** 4 is 4s, 65 is 1m 05s, 3700 is 1h 01m. */
export const elapsed = (s: number): string => {
  const two = (n: number): string => String(n).padStart(2, "0");
  return s < 60 ? s + "s" : s < 3600 ? `${Math.trunc(s / 60)}m ${two(s % 60)}s` : `${Math.trunc(s / 3600)}h ${two(Math.trunc(s / 60) % 60)}m`;
};
/** 200,000 is 200K, 1,500 is 1.5K, 1,000,000 is 1M. */
export function kilo(n: number): string {
  const short = (v: number): string => v >= 10 || Math.abs(v - Math.round(v)) < 0.05 ? String(Math.round(v)) : v.toFixed(1);
  return n >= 1_000_000 ? short(n / 1_000_000) + "M" : n >= 1000 ? short(n / 1000) + "K" : String(n);
}
