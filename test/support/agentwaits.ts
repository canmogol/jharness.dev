// Waits in agent code, a hook or a command file that last until something is so, or until the test ends them. No clock can do that: agent code sees whole
// seconds only (src/engine/worker/realm.js), so a wait "for 700 ms" there ends at the next full second, after 0 to 1,000 ms.
import { join } from "node:path";
import type { Event } from "../../src/events/bus.ts";
import { file } from "./help.ts";

/** Runs until the JavaScript holds. The counting between two looks keeps the api calls and their events few; nothing may depend on how long it takes. */
export const runsUntil = (ok: string): string => `while (!(${ok})) { for (let i = 0, n = 0; i < 1e7; i++) n ^= i; }`;
/** Runs until the test calls `letGo` with the same name. It looks for a file in the workspace with `api.stat`, which asks nobody in any mode. */
export const runsUntilLetGo = (name = "go"): string => runsUntil(`JSON.parse(api.stat('${name}.now')).exists`);
export const letGo = (root: string, name = "go"): void => void file(join(root, name + ".now"), "");
/** How often code has looked whether it was let go: once it did, it is known to run. */
export const looks = (events: readonly Event[], name = "go"): number =>
  events.filter(e => e.type === "api.call" && e.body["summary"] === `stat ${name}.now`).length;
