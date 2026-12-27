// The plugins section (spec 128, D-167). Only the user's settings set it. Every limit is bounded, and 0 means none allowed,
// never unlimited.
import { duration, fail, flag, section, whole } from "./check.ts";
import { isText, type Node, write } from "./jsonread.ts";
import { MINUTE } from "./units.ts";

export interface PluginSettings {
  /** Whether plugins load at all, and the names never to load. */
  readonly enabled: boolean;
  readonly disabled: readonly string[];
  /** The shortest time between two onEvents runs of one plugin, in milliseconds. */
  readonly minInterval: number;
  readonly apiCallsPerRun: number;
  readonly apiCallsPerMinute: number;
  /** Events one plugin may emit in a minute. */
  readonly eventsPerMinute: number;
  /** Failed runs in a row that turn a plugin off for the session. */
  readonly failuresToDisable: number;
}
export const DEFAULTS: PluginSettings = {
  enabled: true, disabled: [], minInterval: 500, apiCallsPerRun: 20, apiCallsPerMinute: 60, eventsPerMinute: 120, failuresToDisable: 3,
};
const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

export function parse(n: Node | undefined, source: string): PluginSettings {
  const p = { ...DEFAULTS };
  for (const [key, v] of section(n, source, "plugins") ?? []) {
    const where = `${source}: plugins.${key}`;
    switch (key) {
      case "enabled": p.enabled = flag(v, `${where}=${write(v)}: expected true or false`); break;
      case "disabled":
        if (!Array.isArray(v)) fail(where + ": expected a list of plugin names");
        p.disabled = v.map(x => isText(x) && NAME.test(x) ? x : fail(`${where}: ${write(x)} is not a plugin name`));
        break;
      case "minInterval": p.minInterval = duration(v, 100, MINUTE) ?? fail(`${where}=${write(v)}: expected a duration from 100ms to 60s`); break;
      case "apiCallsPerRun": p.apiCallsPerRun = whole(where, v, 0, 100); break;
      case "apiCallsPerMinute": case "eventsPerMinute": p[key] = whole(where, v, 0, 600); break;
      case "failuresToDisable": p.failuresToDisable = whole(where, v, 1, 10); break;
      default: fail(where + " is not a known setting (known: enabled, disabled, minInterval, apiCallsPerRun, apiCallsPerMinute, eventsPerMinute, failuresToDisable)");
    }
  }
  return p;
}
