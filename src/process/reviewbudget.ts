/**
 * How many characters of request text (the user's request and a subagent's task together) the local reviewer can send so that a review takes about TARGET_MS on
 * this machine (spec 153, D-189). Two calibration reviews give the time at a short and at a longer request; between and beyond them the time is taken to grow
 * as a + k·n^1.5, which fits the measured growth (faster than linear, since attention is quadratic and part of it runs on one thread).
 */
export interface ReviewBudget {
  /** From FLOOR to CEILING. */
  readonly chars: number;
  /** Whether a review at that budget is expected to take TARGET_MS or less; false when even the floor takes longer. */
  readonly reached: boolean;
  /** The expected time of a review with no request text: the question, the action, the summary. */
  readonly fixedMs: number;
}
/** The time a typical review should take. The timeout (10 s by default) stays the safety net. */
export const TARGET_MS = 3000;
/** Never less: enough of a request's start and end to judge an action against. */
export const FLOOR = 200;
/** Never more, however fast the machine. */
export const CEILING = 1000;
/** The request text of the two calibration reviews. */
export const SHORT_CHARS = 30, LONG_CHARS = 400;
/** Until the helper is calibrated: the floor. */
export const UNCALIBRATED: ReviewBudget = { chars: FLOOR, reached: false, fixedMs: -1 };

const POWER = 1.5, SHORT = Math.pow(SHORT_CHARS, POWER);
const growth = (shortMs: number, longMs: number): number => Math.max(longMs - shortMs, 1) / (Math.pow(LONG_CHARS, POWER) - SHORT);

/**
 * @param shortMs the model's time for a review with SHORT_CHARS of request text
 * @param longMs the time with LONG_CHARS, or null when it wasn't measured because the short one alone took TARGET_MS or more
 */
export function reviewBudget(shortMs: number, longMs: number | null): ReviewBudget {
  if (longMs === null) return { chars: FLOOR, reached: false, fixedMs: shortMs };
  const k = growth(shortMs, longMs), a = shortMs - k * SHORT, fixedMs = Math.max(0, Math.round(a)), n = a >= TARGET_MS ? 0
    : Math.pow((TARGET_MS - a) / k, 1 / POWER);
  return n < FLOOR ? { chars: FLOOR, reached: false, fixedMs } : { chars: Math.min(CEILING, Math.floor(n)), reached: true, fixedMs };
}
/** The expected time of a review with `chars` of request text, from the same two points. */
export const expectedMs = (shortMs: number, longMs: number, chars: number): number => shortMs + growth(shortMs, longMs) * (Math.pow(chars, POWER) - SHORT);
