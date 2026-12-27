// ~/.jharness/statusline.js (spec 042, D-080): `status(snapshot)` gives the whole status line. It runs in an engine of its own with the subagents' limits and
// no api, and the engine's events go nowhere, so that a refresh adds nothing to the session's log and starts no other refresh.
import { lstatSync } from "node:fs";
import { join } from "node:path";
import type { SandboxSettings } from "../config/sandboxsettings.ts";
import type { AgentEngine } from "../engine/agentengine.ts";
import type { Options } from "../engine/engine.ts";
import { EventBus, main } from "../events/bus.ts";
import { SYSTEM, within } from "../events/clock.ts";
import * as F from "../events/files.ts";
import { parse, write, type Fields } from "../events/json.ts";
import { readText } from "../events/readtext.ts";
import { agentEngine } from "../host/hostapi.ts";
import { asText, at } from "../net/jsonfields.ts";
import { check } from "../security/userfiles.ts";
import { escape } from "./terminalsafe.ts";

const MAX_FILE_BYTES = 64 * 1024, MAX_CHARS = 1000;
/** How long a refresh may take before the script is off for the session; the first one may take longer. */
const TIMEOUT_MS = 1000, FIRST_TIMEOUT_MS = 10_000;

/** The line, or why there is none. */
export type Outcome = { readonly line: string } | { readonly reason: "error" | "limit" | "timeout" | "type"; readonly error: string };
export const file = (home: string): string => join(home, ".jharness", "statusline.js");

export class StatusScript {
  /** Whether a timeout turned it off for the rest of the session. */
  off = false;
  #warm = false;
  readonly #engine: AgentEngine;
  private constructor(readonly source: string, sandbox: SandboxSettings, options: Options) {
    this.#engine = agentEngine("statusline", sandbox.subagent, new EventBus("statusline"), () => main(0), options);
  }
  /** The script, or null when there is no file; an error says why it can't be used. */
  static load(home: string, sandbox: SandboxSettings, options: Options = {}): StatusScript | null {
    const f = file(home);
    if (!F.isThere(f)) return null;
    const s = lstatSync(f);
    if (!s.isFile()) throw new Error("must be a regular file, not a link");
    if (s.size > MAX_FILE_BYTES) throw new Error("is larger than 64 KB");
    // Spec 179 (D-215): it is the user's or root's, and others can write neither it nor ~/.jharness.
    check([join(home, ".jharness"), f]);
    return new StatusScript(readText(f, { limit: MAX_FILE_BYTES }), sandbox, options);
  }
  async run(snapshot: Fields): Promise<Outcome> {
    if (this.off) return { reason: "timeout", error: "turned off after a timeout" };
    const js = `delete globalThis.api;\n${this.source}\n;(function () {\n  if (typeof status !== 'function') { throw new Error('statusline.js defines no ` +
      `status(s) function'); }\n` +
      `  const r = status(${write(snapshot)});\n  return JSON.stringify(typeof r === 'string' ? {line: r} : {type: r === null ? 'null' : typeof r});\n})()`;
    const limit = this.#warm ? TIMEOUT_MS : FIRST_TIMEOUT_MS, running = this.#engine.run(js, () => { throw new Error("no api here"); });
    if (!await within(SYSTEM, limit, running)) {
      this.off = true;
      this.#engine.cancel();
      return { reason: "timeout", error: `took longer than ${limit} ms; the default line is used for this session` };
    }
    this.#warm = true;
    const r = await running;
    if (r.status !== "ok") return { reason: r.limit !== null || r.status === "limit" ? "limit" : "error", error: r.error ?? r.status };
    let v: unknown;
    try { v = parse(r.value ?? ""); } catch { return { reason: "type", error: "status(s) gave something that isn't a string" }; }
    const line = at(v, "line");
    if (typeof line !== "string") return { reason: "type", error: `status(s) returned ${asText(at(v, "type"), "nothing")}, not a string` };
    return { line: escape(line.split("\n", 1)[0]!.slice(0, MAX_CHARS)) };
  }
  close(): void { this.#engine.close(); }
}
