// Trust answers per folder (D-011, D-043), in ~/.jharness/trusted.json, keyed by RealPath.
import { join } from "node:path";
import type { Fields } from "./operation.ts";
import { changeJson, readJson } from "../events/privatefile.ts";
import * as RealPath from "../events/realpath.ts";

const object = (v: unknown): v is Fields => typeof v === "object" && v !== null && !Array.isArray(v);
/** Today in the system's time zone, as 2026-12-07. */
const today = (d = new Date()): string => [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, "0")).join("-");

export class TrustStore {
  readonly #file: string;
  #projects: Map<string, unknown>;
  private constructor(file: string) {
    this.#file = file;
    this.#projects = projectsIn(readJson(file));
  }
  static fileFor(home: string): string { return join(home, ".jharness", "trusted.json"); }
  static load(home: string): TrustStore { return new TrustStore(TrustStore.fileFor(home)); }
  #entry(workspace: string): Fields | null {
    const e = this.#projects.get(RealPath.of(workspace));
    return object(e) ? e : null;
  }

  /** The saved answer, or null if the folder was never asked about. */
  trusted(workspace: string): boolean | null {
    const e = this.#entry(workspace);
    return e === null || !("trusted" in e) ? null : e["trusted"] === true;
  }
  /** Saves the answer with the project tool files the user saw when trusting it (spec 028, D-066). */
  record(workspace: string, trusted: boolean, tools: ReadonlyMap<string, string> = new Map()): Promise<void> {
    return this.#change(now => now.set(RealPath.of(workspace), { trusted, date: today(), ...trusted ? { tools: Object.fromEntries(tools) } : {} }));
  }
  /** The project tool files the user confirmed, by tool name and SHA-256 (D-066). */
  confirmedTools(workspace: string): Map<string, string> {
    const tools = this.#entry(workspace)?.["tools"];
    return new Map(object(tools) ? Object.entries(tools).map(([k, v]) => [k, String(v)] as const).sort(([a], [b]) => a < b ? -1 : 1) : []);
  }
  /** Records the project tool files the user confirmed now; not when the folder's answer was taken back since. */
  confirmTools(workspace: string, tools: ReadonlyMap<string, string>): Promise<void> {
    return this.#change(now => {
      const real = RealPath.of(workspace), e = now.get(real);
      return object(e) && e["trusted"] === true ? now.set(real, { ...e, tools: Object.fromEntries(tools) }) : null;
    });
  }
  /** Changes the file as it is now, with what other sessions wrote since this one read it. */
  #change(change: (now: Map<string, unknown>) => Map<string, unknown> | null): Promise<void> {
    return changeJson(this.#file, root => {
      const now = this.#projects = projectsIn(root), next = change(now);
      return next === null ? undefined : { projects: Object.fromEntries(next) };
    });
  }
}
function projectsIn(root: unknown): Map<string, unknown> {
  const projects = object(root) ? root["projects"] : null;
  return new Map(object(projects) ? Object.entries(projects) : []);
}
