// The action reviewer of a session (specs 038 and 075, D-031): a server, or Laya in jharness-model-helper on this machine.
import { basename } from "node:path";
import { isLocal, type ReviewerSettings } from "../config/reviewersettings.ts";
import type { Settings } from "../config/settings.ts";
import { rounded } from "../config/units.ts";
import { read as readUri } from "../config/uri.ts";
import type { BodyLog } from "../events/bodylog.ts";
import type { EventBus, Origin } from "../events/bus.ts";
import type { DecisionReviewer } from "../net/decisionreviewer.ts";
import { localReviewer } from "../net/localreviewer.ts";
import { folderOf, kernelCache, LAYA, ModelStore } from "../net/modelstore.ts";
import { isLocal as isLocalHost } from "../net/networkrules.ts";
import { systemOneReviewer } from "../net/systemonereviewer.ts";
import { MODEL_HELPER, modelHelper, type Executable } from "../process/executables.ts";
import { modelHelperOf, type ModelHelper } from "../process/modelhelper.ts";
import type { ProcessRunner } from "../process/runner.ts";
import type { Places } from "./extensionfiles.ts";

export interface Reviewing {
  readonly reviewer: DecisionReviewer;
  /** The local reviewer's model process, or null. */
  readonly helper: ModelHelper | null;
  /** Why the local reviewer can't run (no weights, no helper), or null. */
  readonly missing: string | null;
}
interface Options {
  readonly settings: Settings;
  readonly key: string | null;
  readonly runner: ProcessRunner;
  readonly bodies: BodyLog;
  readonly bus: EventBus;
  readonly origin: () => Origin;
  /** Finds jharness-model-helper; tests point it at one of their own, as the running program there is Bun. */
  readonly locate?: ((workspace: string) => Executable | null) | undefined;
}
/** The reviewer that the settings name. The local one's model starts to load at once, so that the load overlaps the session's start. */
export function reviewing({ home, workspace }: Pick<Places, "home" | "workspace">, { settings, key, runner, bodies, bus, origin,
  locate = modelHelper }: Options): Reviewing {
  const r = settings.reviewer, name = basename(workspace) || workspace, local = isLocal(r);
  let helper: ModelHelper | null = null, missing: string | null = null, reviewer: DecisionReviewer;
  if (local) {
    const store = new ModelStore(folderOf(home)), exe = locate(workspace);
    if (!store.present(LAYA)) missing = "Laya is not downloaded (run jharness models pull laya)";
    else if (exe === null) missing = MODEL_HELPER + " is not installed next to jharness (reinstall JHarness, or build it and copy it there: see the README)";
    else helper = modelHelperOf(runner, exe, { weights: store.path(LAYA), kernelCache: kernelCache(home), cwd: store.folder }, bus, origin);
    reviewer = localReviewer(r, {
      ask: async (line, timeout, waited) => { if (helper === null) throw new Error(missing!); return helper.ask(line, timeout, waited); },
      // Spec 153: the text that fits about 3 s here, from the helper's calibration.
      requestChars: () => helper === null || helper.budget.fixedMs < 0 ? -1 : helper.budget.chars,
    }, bus, origin, name);
  // Spec 206: a reviewer has no profile, so only --log-model-bodies logs what it sends and gets.
  } else reviewer = systemOneReviewer({ settings: r, apiKey: key, bus, origin, workspace: name, bodies: () => settings.models.allBodiesLogged ?
    bodies : null });
  bus.publish(origin(), "reviewer.ready", { url: r.url, model: r.model, askBelow: r.askBelow, denyBelow: r.denyBelow, timeoutMs: r.timeout, onError: r.onError,
    checks: r.checks, askBelowByKind: Object.fromEntries(r.askBelowByKind), ...local && { missing } });
  helper?.start();
  return { reviewer, helper, missing };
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
