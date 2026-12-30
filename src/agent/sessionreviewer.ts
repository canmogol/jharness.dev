// The action reviewer of a session (specs 038 and 075, D-031): a server, or Laya in a process of jharness itself on this machine.
import { basename } from "node:path";
import { isLocal, isNamed, type ReviewerSettings } from "../config/reviewersettings.ts";
import type { Settings } from "../config/settings.ts";
import { rounded } from "../config/units.ts";
import { read as readUri } from "../config/uri.ts";
import type { BodyLog } from "../events/bodylog.ts";
import type { EventBus, Origin } from "../events/bus.ts";
import type { HostType } from "../events/eventtypes.ts";
import type { Fields } from "../events/json.ts";
import type { DecisionReviewer } from "../net/decisionreviewer.ts";
import { localReviewer } from "../net/localreviewer.ts";
import { folderOf, LAYA, ModelStore } from "../net/modelstore.ts";
import { isLocal as isLocalHost } from "../net/networkrules.ts";
import { systemOneReviewer } from "../net/systemonereviewer.ts";
import { reviewerProgram, type Executable } from "../process/executables.ts";
import { modelHelperOf, type ModelHelper } from "../process/modelhelper.ts";
import type { ProcessRunner } from "../process/runner.ts";
import type { PermissionEngine } from "../security/permissions.ts";
import type { Places } from "./extensionfiles.ts";

export interface Reviewing {
  readonly reviewer: DecisionReviewer;
  /** The local reviewer's model process, or null. */
  readonly helper: ModelHelper | null;
  /** Why the local reviewer can't run (no weights, or no program that may run them), or null. */
  readonly missing: string | null;
}
interface Options {
  readonly settings: Pick<Settings, "reviewer" | "models">;
  readonly key: string | null;
  readonly runner: ProcessRunner;
  readonly bodies: BodyLog;
  readonly bus: EventBus;
  readonly origin: () => Origin;
  readonly requests: ReadonlyMap<string, string>;
  /** Finds the program that runs the model, or says why there is none; tests give one of their own, as the running program there is Bun. */
  readonly locate?: ((workspace: string) => Executable | string) | undefined;
}
/** The reviewer that the settings name. The local one's model starts to load at once, so that the load overlaps the session's start. */
export function reviewing({ home, workspace }: Pick<Places, "home" | "workspace">, { settings, key, runner, bodies, bus, origin, requests,
  locate = reviewerProgram }: Options): Reviewing {
  const r = settings.reviewer, name = basename(workspace) || workspace, local = isLocal(r);
  let helper: ModelHelper | null = null, missing: string | null = null, reviewer: DecisionReviewer;
  if (local) {
    const store = new ModelStore(folderOf(home)), exe = locate(workspace);
    if (!store.present(LAYA)) missing = "Laya is not downloaded (run jharness models pull laya)";
    else if (typeof exe === "string") missing = "Laya can't run: " + exe;
    else helper = modelHelperOf(runner, exe, store.path(LAYA), bus, origin);
    reviewer = localReviewer(r, {
      ask: async (line, timeout, waited) => { if (helper === null) throw new Error(missing!); return helper.ask(line, timeout, waited); },
      // Spec 153: the text that fits about 3 s here, from the helper's calibration.
      requestChars: () => helper === null || helper.budget.fixedMs < 0 ? -1 : helper.budget.chars,
    }, bus, origin, name, requests);
  // Spec 206: a reviewer has no profile, so only --log-model-bodies logs what it sends and gets.
  } else reviewer = systemOneReviewer({ settings: r, apiKey: key, bus, origin, workspace: name, requests, bodies: () => settings.models.allBodiesLogged ?
    bodies : null });
  bus.publish(origin(), "reviewer.ready", { url: r.url, model: r.model, askBelow: r.askBelow, denyBelow: r.denyBelow, timeoutMs: r.timeout, onError: r.onError,
    checks: r.checks, askBelowByKind: Object.fromEntries(r.askBelowByKind), ...local && { missing } });
  helper?.start();
  return { reviewer, helper, missing };
}

/** What a switch did: `missing` when it is on and can't score, `none` when the settings name no reviewer to start. */
export type Switched = "on" | "off" | "started" | "missing" | "unchanged" | "none";
interface SwitchOptions {
  /** Null for a session whose gate is a test's. */
  readonly permissions: PermissionEngine | null;
  readonly settings: ReviewerSettings;
  /** Starts the reviewer that the settings name, or says why it can't. */
  readonly start: () => Reviewing;
  readonly publish: (type: HostType, body: Fields) => void;
}
/** The session's reviewer, and /reviewer on|off (spec 257), which only what the user types in the terminal reaches. */
export class ReviewerSwitch {
  readonly #o: SwitchOptions;
  #now: Reviewing | null = null;
  constructor(o: SwitchOptions) {
    this.#o = o;
    if (o.settings.enabled) this.#begin();
  }
  /** The reviewer that runs, its scores on or off; null when none was started. */
  get now(): Reviewing | null { return this.#now; }
  /** Whether there is none that can score, now or after its next start: the weights may be there by now, or the program mended. */
  get #lacking(): boolean { return this.#now === null || this.#now.missing !== null || this.#now.helper?.spent === true; }
  #begin(): void {
    const { permissions, start } = this.#o, old = this.#now?.helper;
    if (permissions === null) return;
    permissions.reviewer = (this.#now = start()).reviewer;
    // Its process has ended already; a failure to tidy up after it is nobody's concern.
    old?.close().catch(() => {});
  }
  turn(on: boolean, by: string): Switched {
    const { permissions, settings, publish } = this.#o, was = this.#now !== null && permissions!.scores, starts = on && this.#lacking;
    if (on === was && !starts) return "unchanged";
    if (permissions === null || starts && !isNamed(settings)) return "none";
    if (starts) this.#begin();
    permissions.scores = on;
    if (on !== was) publish("reviewer.toggled", { on, by, checks: settings.checks });
    return !on ? "off" : this.#now!.missing !== null ? "missing" : starts ? "started" : "on";
  }
}

const share = (n: number): string => rounded(n, 2);
/** Such as asks below 0.60 (0.15 for build, write), denies below 0.02 (spec 076): the kinds' own values, those with the same one together. */
export function thresholds(r: ReviewerSettings): string {
  const byValue = [...Map.groupBy([...r.askBelowByKind].sort(([a], [b]) => a < b ? -1 : 1), ([, v]) => v)].sort(([a], [b]) => a - b);
  const kinds = byValue.map(([v, own]) => `${share(v)} for ${own.map(([k]) => k).join(", ")}`).join("; ");
  return `asks below ${share(r.askBelow)}${kinds === "" ? "" : ` (${kinds})`}, denies below ${share(r.denyBelow)}`;
}
/** The line about the reviewer at the start. */
export function describe({ reviewer: { settings: r }, missing }: Reviewing): string {
  if (missing !== null) return `Action reviewer: ${missing}, so every review ${r.onError === "deny" ? "refuses" : "asks you"}`;
  const how = `${thresholds(r)} · rule checks ${r.checks ? "on" : "off"}`;
  if (isLocal(r)) return `Action reviewer: Laya on this machine · ${how} · nothing leaves the machine`;
  return `Action reviewer: ${r.model} at ${r.url} · ${how}${isLocalHost(readUri(r.url!).host ?? "") ? "" : " · actions and their context are sent to this server"}`;
}
