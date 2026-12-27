// What every section of the settings uses to check its values.
import { isBlank } from "../events/paths.ts";
import { asText, isObject, isText, isWhole, type Node, type Obj } from "./jsonread.ts";
import * as Units from "./units.ts";

/** Settings are invalid; the message names the file and key. Start-up stops (D-003). */
export class ConfigError extends Error {}
export function fail(message: string): never { throw new ConfigError(message); }

/** A section's keys, or null when it isn't there. */
export function section(n: Node | undefined, source: string, name: string): Obj | null {
  if (n === undefined) return null;
  return isObject(n) ? n : fail(`${source}: "${name}" must be an object`);
}
/** A whole number from min to max; like the original, by its low 64 or 32 bits. */
export function whole(where: string, v: Node, min: number, max: number, bits = 64): number {
  const n = isWhole(v) ? Number(BigInt.asIntN(bits, v)) : NaN;
  return n >= min && n <= max ? n : fail(`${where}=${asText(v)}: expected a whole number from ${min} to ${max}`);
}
export const flag = (v: Node, otherwise: string): boolean => typeof v === "boolean" ? v : fail(otherwise);
/** The milliseconds of a duration written as text, or null when it isn't one from min to max. */
export function duration(v: Node | undefined, min: number, max: number): number | null {
  const d = isText(v) ? Units.duration(v) : null, ms = d === null ? NaN : Units.millis(d);
  return ms >= min && ms <= max ? ms : null;
}

/** As String.strip: a no-break space or a byte order mark stays, unlike for trim(). */
export const strip = (s: string): string => Units.cut(s, isBlank);
export const hasControl = (s: string): boolean => /[\x00-\x1f\x7f-\x9f]/.test(s);
/** Names in the order the original sorts them, by UTF-16 unit. */
export const sorted = (names: Iterable<string>): string => [...names].sort().join(", ");
