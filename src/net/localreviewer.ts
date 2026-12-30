// The action reviewer on this machine (spec 075, D-108): Laya in a process of its own (process/modelhelper.ts), reached over its stdio through a Link.
// Nothing leaves the machine. No answer in time (also while the helper is still loading), a helper that stopped, an error line and
// an answer without a usable noul are failures, which follow onError.
//
// The state carries the action's api, kind and summary, not its detail: the model was measured that way, and the detail misleads
// it (docs/local-reviewer.md). Some summaries say more instead (reviewsummary.ts). Its time grows faster than its input (spec
// 153), so it gets only as much request text as fits about 3 s on this machine; a longer one keeps its start and its end.
import type { ReviewerSettings } from "../config/reviewersettings.ts";
import type { EventBus, Origin } from "../events/bus.ts";
import { parse } from "../events/json.ts";
import { cut, DecisionReviewer, Failure } from "./decisionreviewer.ts";
import { asText, at } from "./jsonfields.ts";
import { summaryFor } from "./reviewsummary.ts";

/** The model helper as the reviewer sees it: one request line in, one answer line out. */
export interface Link {
  /**
   * The helper's answer line; an error's message says why there is none. Tells `waited` how many milliseconds the request waited
   * before the helper got it: for the model to load, or for the request before it (spec 143).
   */
  ask(line: string, timeout: number, waited: (ms: number) => void): Promise<string>;
  /** The request text that fits about 3 s on this machine, or -1 before the helper is calibrated. */
  requestChars?(): number;
}
/**
 * The least request text the model gets, also before the calibration and where 3 s can't be reached, and the most, however fast the
 * machine. The same as process/reviewbudget.ts has them.
 */
export const FLOOR_CHARS = 200, CEILING_CHARS = 1000;

export function localReviewer(settings: ReviewerSettings, link: Link, bus: EventBus, origin: () => Origin, workspace: string,
  requests?: ReadonlyMap<string, string>): DecisionReviewer {
  return new DecisionReviewer(settings, {
    summary: summaryFor, sendsDetail: false,
    /** Main's request gets the whole budget. A subagent's request and task get half each, and what one doesn't need goes to the other. */
    texts(main, task) {
      const measured = link.requestChars?.() ?? -1, n = measured < 0 ? FLOOR_CHARS : Math.min(Math.max(measured, FLOOR_CHARS), CEILING_CHARS),
        half = Math.trunc(n / 2);
      if (task === null) return [shorten(main, n), null];
      const forMain = main.length <= half ? main.length : Math.max(half, n - task.length);
      return [shorten(main, forMain), shorten(task, n - Math.min(forMain, main.length))];
    },
    async send(body, waited) {
      let a: unknown;
      const line = await link.ask(body, settings.timeout, waited);
      try { a = parse(line); } catch { throw new Failure("the model helper's answer is not JSON"); }
      const error = at(a, "error") ?? null;
      if (error !== null) throw new Failure("the model helper: " + cut(asText(error), 200));
      return a;
    },
  }, bus, origin, workspace, requests);
}

const isHigh = (c: number): boolean => c >= 0xd800 && c < 0xdc00, isLow = (c: number): boolean => c >= 0xdc00 && c < 0xe000;
const mark = (left: number): string => ` … (${left.toLocaleString("en-US")} characters left out) … `;
/** A text in at most `max` characters: whole if it fits, else its start and its end around a mark. A surrogate pair is never split. */
export function shorten(s: string, max: number): string {
  if (s.length <= max) return s;
  // The mark for all of the text is at least as long as the real one, so the result fits.
  const keep = max - mark(s.length).length;
  if (keep < 2) return s.slice(0, isHigh(s.charCodeAt(max - 1)) ? max - 1 : max);
  let head = keep - Math.trunc(keep / 2), tail = s.length - Math.trunc(keep / 2);
  if (isHigh(s.charCodeAt(head - 1))) head--;
  if (isLow(s.charCodeAt(tail))) tail++;
  return s.slice(0, head) + mark(tail - head) + s.slice(tail);
}
