// The http section (spec 016, D-054): how much of a response api.http and api.fetch read, how many characters they return to
// the model, and, for debugging, whether the http.* events carry headers and bodies.
import { fail, flag, section } from "./check.ts";
import { isWhole, type Node, write } from "./jsonread.ts";
import { KB, MB } from "./units.ts";

export interface HttpSettings {
  readonly maxResponseBytes: number;
  readonly maxChars: number;
  readonly logHeaders: boolean;
  readonly logBodies: boolean;
  /** Whether secret headers are left out of what is logged. */
  readonly redactSecrets: boolean;
}
export const MIN_BYTES = 64 * KB, MAX_BYTES = 50 * MB, MIN_CHARS = 1000, MAX_CHARS = 1_000_000;
export const DEFAULTS: HttpSettings = { maxResponseBytes: 10 * MB, maxChars: 200_000, logHeaders: false, logBodies: false, redactSecrets: true };

export function parse(n: Node | undefined, source: string): HttpSettings {
  const h = { ...DEFAULTS };
  for (const [key, v] of section(n, source, "http") ?? []) {
    const where = `${source}: http.${key}`;
    switch (key) {
      case "maxResponseBytes":
        if (!isWhole(v) || v < MIN_BYTES || v > MAX_BYTES) fail(`${where}=${write(v)}: expected a whole number of bytes from ${MIN_BYTES} to ${MAX_BYTES}`);
        h.maxResponseBytes = Number(v);
        break;
      case "maxChars":
        if (!isWhole(v) || v < MIN_CHARS || v > MAX_CHARS) fail(`${where}=${write(v)}: expected a whole number from ${MIN_CHARS} to ${MAX_CHARS}`);
        h.maxChars = Number(v);
        break;
      case "logHeaders": case "logBodies": case "redactSecrets": h[key] = flag(v, `${where}=${write(v)}: expected true or false`); break;
      default: fail(where + " is not a known setting (known: maxResponseBytes, maxChars, logHeaders, logBodies, redactSecrets)");
    }
  }
  return h;
}
