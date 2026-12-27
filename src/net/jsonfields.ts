// Fields of an answer or an action's detail, read as the original's JSON library reads them: one that is missing or of another
// kind has a default instead of an error.
import { trim } from "../config/units.ts";
import { write } from "../events/json.ts";

const INT_MIN = -(2 ** 31), INT_MAX = 2 ** 31 - 1;
type Step = string | number;
/** A field, or an item of a list, some levels down; undefined when it isn't there. */
export function at(v: unknown, ...path: Step[]): unknown {
  for (const p of path) v = typeof v === "object" && v !== null && Object.hasOwn(v, p) && Array.isArray(v) === (typeof p === "number")
    ? (v as Record<Step, unknown>)[p] : undefined;
  return v;
}
/** Text, or a number or a boolean as text; else `otherwise`, and "" for a list or an object. */
export const asText = (v: unknown, otherwise = ""): string => v === undefined || v === null ? otherwise : typeof v === "object" ? "" : typeof v === "string" ? v : write(v);
/** A number without its fraction, also from a text such as 12 or 1e3; 0 for anything else. */
export function asInt(v: unknown): number {
  if (typeof v !== "string") return typeof v === "number" || typeof v === "boolean" ? Math.trunc(Number(v)) | 0 : 0;
  const t = trim(v), n = Number(t);
  if (/^[+-]?[0-9]+$/.test(t)) return n >= INT_MIN && n <= INT_MAX ? n : 0;
  return /^[+-]?([0-9]+\.?[0-9]*|\.[0-9]+)(e[+-]?[0-9]+)?$/i.test(t) ? Math.trunc(Math.min(Math.max(n, INT_MIN), INT_MAX)) : 0;
}
/** A count, such as of tokens; one past what the original's numbers hold is the largest of them, where asInt starts again from below. */
export const asCount = (v: unknown): number => typeof v === "number" ? Math.trunc(Math.min(Math.max(v, INT_MIN), INT_MAX)) : asInt(v);
/** A boolean, a whole number that isn't 0, or the text true or false. */
export const asBool = (v: unknown, otherwise = false): boolean => typeof v === "boolean" ? v : typeof v === "number" ? Number.isInteger(v) ? v !== 0 : otherwise
  : typeof v === "string" && ["true", "false"].includes(v.trim()) ? v.trim() === "true" : otherwise;
/** Only text; "" for anything else. */
export const str = (v: unknown): string => typeof v === "string" ? v : "";
/** The items of a list, or the values of an object; none for anything else. */
export const items = (v: unknown): unknown[] => typeof v === "object" && v !== null ? Object.values(v) : [];
