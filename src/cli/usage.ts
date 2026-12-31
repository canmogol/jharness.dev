// Token use and cost (spec 049), added up from model.completed events.
import { rounded } from "../config/units.ts";
import { double, Num, type Fields } from "../events/json.ts";
import { grouped } from "../agent/javatext.ts";
import { asInt, asText } from "../net/jsonfields.ts";
import { eachEvent } from "./logevents.ts";
import { textTable } from "./table.ts";

const LONG = 2 ** 63;
/** A count of tokens; a log from elsewhere may say anything. */
const long = (v: unknown): number => typeof v === "number" ? Math.trunc(Math.min(Math.max(v, -LONG), LONG)) : asInt(v);
/** One agent's numbers, or all of them. */
export class Tally {
  requests = 0;
  input = 0;
  output = 0;
  cacheRead = 0;
  cacheWrite = 0;
  cost = 0;
  /** Requests of a profile that sets no price. */
  unpriced = 0;
  /** Requests whose stream was closed before the provider said what they took (spec 264): they count with at least what it was. */
  estimated = 0;
  /** Those of them whose prompt is an estimate too: they count with about what it was, more or less. */
  about = 0;
  add(b: Fields): void {
    this.requests++;
    this.input += long(b["inputTokens"]);
    this.output += long(b["outputTokens"]);
    this.cacheRead += long(b["cacheReadTokens"]);
    this.cacheWrite += long(b["cacheWriteTokens"]);
    if (b["usageEstimated"] === true) this.estimated++;
    if (b["inputEstimated"] === true) this.about++;
    const cost = b["costUsd"];
    if (cost === undefined) this.unpriced++; else this.cost += typeof cost === "number" ? cost : Number(asText(cost)) || 0;
  }
  sum(t: Tally): void { for (const k of ["requests", "input", "output", "cacheRead", "cacheWrite", "cost", "unpriced", "estimated", "about"] as const) this[k] += t[k]; }
  json(): Fields {
    return { requests: this.requests, inputTokens: this.input, outputTokens: this.output, cacheReadTokens: this.cacheRead, cacheWriteTokens: this.cacheWrite,
      ...this.requests > this.unpriced && { costUsd: new Num(double(millionths(this.cost)), false) }, unpricedRequests: this.unpriced,
      ...this.estimated > 0 && { estimatedRequests: this.estimated }, ...this.about > 0 && { inputEstimatedRequests: this.about } };
  }
}
/** Dollars to six places, as they go into JSON. */
export const millionths = (dollars: number): number => Math.min(Math.round(dollars * 1e6), LONG) / 1e6;
/** Dollars to four places. */
export const dollars = (n: number): string => "$" + rounded(n, 4);
/** For people: $0.0123, $4.56, $1,234.50. */
export const cost = (d: number): string => !Number.isFinite(d) ? "$" + d : d < 1 ? dollars(d) : "$" + rounded(d, 2).replace(/\B(?=(\d{3})+\.)/g, ",");
/** A cost with what is known of it: ~ when it is about that, + when it was more, as some requests had no price or no count of their output. */
export const marked = (d: number, { unpriced = 0, estimated, about }: { unpriced?: number; estimated: number; about: number }): string =>
  (about > 0 ? "~" : "") + cost(d) + (unpriced > 0 || about === 0 && estimated > 0 ? "+" : "");
/** $0.0123 or $4.56, marked; - without a price. */
const costText = (t: Tally): string => t.requests > t.unpriced ? marked(t.cost, t) : "-";

/** A session's use, in all and by agent in the order they first asked a model. */
export class Usage {
  readonly total = new Tally();
  readonly agents = new Map<string, Tally>();
  add(type: string, agent: string, body: Fields): void {
    if (type !== "model.completed") return;
    this.total.add(body);
    const who = agent === "" ? "main" : agent;
    let t = this.agents.get(who);
    if (!t) this.agents.set(who, t = new Tally());
    t.add(body);
  }
  /** One event of a log. */
  log(e: Fields): void { this.add(asText(e["type"]), asText(e["agent"], "main"), e); }
  /** That of a session's log, or an error when it can't be read. */
  static async ofLog(path: string): Promise<Usage> {
    const u = new Usage();
    await eachEvent(path, e => u.log(e));
    return u;
  }
}
/** The columns with numbers. */
export const numbers = (t: Tally): string[] => [...[t.requests, t.input, t.output, t.cacheRead, t.cacheWrite].map(grouped), costText(t)];
/** A row for each key, and one for all of them when there are several. */
export function usageTable(first: string, rows: ReadonlyMap<string, Tally>, total: Tally): string[] {
  const row = (name: string, t: Tally): string[] => [name, ...numbers(t)];
  return textTable([first, "REQUESTS", "INPUT", "OUTPUT", "CACHE-READ", "CACHE-WRITE", "COST"], ...[...rows].map(([k, t]) => row(k, t)),
    ...rows.size > 1 ? [row("total", total)] : []);
}
/** What INPUT counts, and how to give requests a price. */
export const usageNotes = ({ unpriced, estimated, about }: Tally): string[] => ["INPUT is the whole prompt, cached tokens included.", ...estimated === 0 ? [] : [
  `${estimated === 1 ? "1 reply was" : `${estimated} replies were`} ended where a second code block or a made-up result began, before the provider said what ` +
  `${estimated === 1 ? "it" : "they"} took: ` + (about === 0 ? "OUTPUT and COST have at least that." : "OUTPUT has at least that, INPUT and COST about that.")], ...unpriced === 0 ? [] : [unpriced === 1
  ? '1 request has no price: set "price" in its model profile, in US dollars per million tokens.'
  : `${unpriced} requests have no price: set "price" in their model profiles, in US dollars per million tokens.`]];
