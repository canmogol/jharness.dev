// Spec 262: what JHarness itself asks git around a call of the agent's is no step of the agent's, so all of it shows as one line when the call ends. Each
// lookup is in the log, and the browser's line opens to them.
import type { Event } from "../events/bus.ts";
import type { Fields } from "../events/json.ts";
import { asBool, asCount, asInt, asText } from "../net/jsonfields.ts";

export interface Lookups { readonly what: string; readonly checks: number; readonly ms: number; readonly failed: number }
/** Such as `git add: 15 checks, 190 ms`; the browser says the same. */
export const lookupsLine = ({ what, checks, ms, failed }: Lookups): string =>
  `${what}: ${checks} check${checks === 1 ? "" : "s"}, ${ms} ms${failed === 0 ? "" : `, ${failed} failed`}`;

/** Whether a program's end is a failure: exit code 1 without a word is an answer (nothing found), and one that the user stopped didn't fail. */
export const programFailed = (b: Fields): boolean =>
  asBool(b["timedOut"]) || !asBool(b["cancelled"]) && asInt(b["exitCode"]) !== 0 && !(asInt(b["exitCode"]) === 1 && asText(b["output"]).trim() === "");

export class GitLookups {
  /** Those of each agent's call that isn't over, by what they were for: a call that goes on after its turn may have another beside it. */
  readonly #open = new Map<string, Map<string, Lookups>>();

  /** Counts a lookup's event; false for any other event. */
  took({ type, agent, body: b }: Event): boolean {
    const what = asText(b["lookup"]);
    if (what === "" || type !== "process.started" && type !== "process.completed") return false;
    if (type === "process.started") return true;
    let mine = this.#open.get(agent);
    if (!mine) this.#open.set(agent, mine = new Map<string, Lookups>());
    const { checks, ms, failed } = mine.get(what) ?? { checks: 0, ms: 0, failed: 0 };
    mine.set(what, { what, checks: checks + 1, ms: ms + asCount(b["durationMs"]), failed: failed + (programFailed(b) ? 1 : 0) });
    return true;
  }
  /** The line for what was counted, with the api.call that ends the call; null when that is another one, or there were none. */
  ended({ type, agent, body: b }: Event): string | null {
    const mine = this.#open.get(agent), l = type === "api.call" ? mine?.get(asText(b["lookup"])) : undefined;
    if (l === undefined) return null;
    mine!.delete(l.what);
    return lookupsLine(l);
  }
}
