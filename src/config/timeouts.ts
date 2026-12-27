// The timeouts section (D-028): per-operation timeouts, in milliseconds, and the output returned to the model.
import { fail, section } from "./check.ts";
import { asInt, asText, fitsInt, type Node } from "./jsonread.ts";
import * as Units from "./units.ts";

export interface Timeouts {
  /** Default timeout for git and build tools, and the most a single call may ask for. */
  readonly process: number;
  readonly processMax: number;
  readonly rg: number;
  /** Characters of output returned to the model. */
  readonly outputChars: number;
  /** Default timeout for api.http and api.fetch (spec 016), and the most a single call may ask for. */
  readonly http: number;
  readonly httpMax: number;
}
export const MAX_OUTPUT_CHARS = 150_000;
const { SECOND, MINUTE } = Units;
export const DEFAULTS: Timeouts = { process: 2 * MINUTE, processMax: 10 * MINUTE, rg: MINUTE, outputChars: 30_000, http: 30 * SECOND, httpMax: 2 * MINUTE };

export function parse(n: Node | undefined, source: string): Timeouts {
  const t = { ...DEFAULTS };
  for (const [key, node] of section(n, source, "timeouts") ?? []) {
    const where = `${source}: timeouts.${key}`, v = asText(node);
    switch (key) {
      case "process": case "processMax": case "rg": case "http": case "httpMax":
        t[key] = Units.millis(Units.duration(v) ?? fail(`${where}=${v}: expected a duration above zero such as 30s or 2m`));
        break;
      case "outputChars": {
        const chars = fitsInt(node) ? asInt(node) : 0;
        if (chars <= 0 || chars > MAX_OUTPUT_CHARS) fail(`${where}=${v}: expected a whole number from 1 to ${MAX_OUTPUT_CHARS}`);
        t.outputChars = chars;
        break;
      }
      default: fail(where + " is not a known setting (known: process, processMax, rg, outputChars, http, httpMax)");
    }
  }
  if (t.process > t.processMax) fail(source + ": timeouts.process must not exceed timeouts.processMax");
  if (t.http > t.httpMax) fail(source + ": timeouts.http must not exceed timeouts.httpMax");
  return t;
}
