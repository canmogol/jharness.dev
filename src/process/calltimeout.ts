import type { Fields } from "../events/json.ts";
import { OperationException } from "./operationexception.ts";

export const TIMEOUT_FIELD = "timeoutMs";
/** The timeoutMs field of a git or build request (D-028), in ms: the default when absent, never above the maximum. */
export function callTimeout(req: Fields, dflt: number, max: number): number {
  const n = req[TIMEOUT_FIELD];
  if (n === undefined || n === null) return Math.min(dflt, max);
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > max)
    throw new OperationException(`"${TIMEOUT_FIELD}" must be a whole number of milliseconds from 1 to ${max} (timeouts.processMax)`);
  return n;
}
