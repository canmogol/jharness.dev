// What /reviewer prints (spec 143, D-178): what the action reviewer is and how its reviews went since the session started, from the log's events alone.
import { MAX_TIMEOUT_MS } from "../config/reviewersettings.ts";
import type { Fields } from "../events/json.ts";
import { counted, type Line, type Piece } from "../events/pieces.ts";
import { grouped } from "../agent/javatext.ts";
import { asBool, asCount, asText, at } from "../net/jsonfields.ts";

/** From this many failures on there is a hint, whatever their share. */
const MANY_FAILURES = 3;
const number = (v: unknown, or = 0): number => typeof v === "number" ? v : or;
const has = (v: unknown): boolean => v !== undefined && v !== null;
const plural = (n: number, one: string, many = one + "s"): string => n === 1 ? one : many;
/** 850 ms, 3 s, 2.5 s. */
export const seconds = (ms: number): string => ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`.replace(".0 s", " s");

export class ReviewerStatus {
  #ready: Fields | null = null;
  /** The local model's: loading, ready, failed, stopped or missing; null for a server. */
  #helper: string | null = null;
  #started: Fields = {};
  #helperError = "";
  #calibrated: Fields | null = null;
  #lastStop: string | null = null;
  #restarts = 0;
  #allowed = 0;
  #asked = 0;
  #refused = 0;
  #failed = 0;
  #failedRefused = 0;
  #timedOut = 0;
  #checks = 0;
  #skipped = 0;
  #lastError: string | null = null;
  readonly #durations: number[] = [];
  #slowest = -1;
  #slowestChars = -1;
  #longestWait = 0;
  #off = false;

  /** The status after these events; the counts start again at each start of the reviewer, as in a resumed session. */
  static of(events: Iterable<Fields>): ReviewerStatus {
    let s = new ReviewerStatus();
    for (const e of events) s = s.after(e);
    return s;
  }
  after(e: Fields): ReviewerStatus {
    switch (asText(e["type"])) {
      case "reviewer.ready": {
        const s = new ReviewerStatus();
        s.#ready = e;
        if (asText(e["model"]) === "local") s.#helper = has(e["missing"]) ? "missing" : "loading";
        return s;
      }
      case "reviewer.toggled": this.#off = !asBool(e["on"], true); break;
      case "reviewer.helper.started": this.#helper = "ready"; this.#started = e; break;
      case "reviewer.helper.failed": this.#helper = "failed"; this.#lastStop = this.#helperError = asText(e["error"]); break;
      case "reviewer.helper.restarted": this.#restarts++; this.#helper = "loading"; break;
      case "reviewer.helper.calibrated": this.#calibrated = e; break;
      case "reviewer.helper.stopped": this.#helper = "stopped"; break;
      case "review.verdict":
        if (e["outcome"] === "keep") this.#allowed++; else if (e["outcome"] === "deny") this.#refused++; else this.#asked++;
        this.#timing(e);
        break;
      case "review.failed": {
        const error = asText(e["error"]);
        this.#failed++;
        if (e["outcome"] === "deny") this.#failedRefused++;
        this.#lastError = `${asText(e["api"])}: ${error}`;
        // Spec 153 (F-06): one that ran out of time took the timeout's, not the model's, and counts apart.
        if (error.includes("no answer within") || error.includes("still loading after")) { this.#timedOut++; this.#waited(e); } else this.#timing(e);
        break;
      }
      case "review.check": this.#checks++; break;
      case "review.skipped": this.#skipped++; break;
    }
    return this;
  }
  #waited(e: Fields): void { this.#longestWait = Math.max(this.#longestWait, number(e["waitedMs"])); }
  #timing(e: Fields): void {
    if (!("durationMs" in e)) return;
    const d = number(e["durationMs"]);
    this.#durations.push(d);
    if (d > this.#slowest) { this.#slowest = d; this.#slowestChars = number(e["inputChars"], -1); }
    this.#waited(e);
  }
  get #reviews(): number { return this.#allowed + this.#asked + this.#refused + this.#failed; }
  get medianMs(): number {
    const d = this.#durations.toSorted((a, b) => a - b), n = d.length, half = n >> 1;
    return n === 0 ? -1 : n % 2 === 1 ? d[half]! : Math.trunc((d[half - 1]! + d[half]!) / 2);
  }

  lines(): Line[] {
    const r = this.#ready;
    if (r === null) return [[["dim", "The action reviewer is off."]]];
    const timeout = number(r["timeoutMs"]), out: Line[] = [[["heading", "Action reviewer:"], " ", ...this.#which(r)],
      ["  ", ...thresholds(r), " · rule checks ", asBool(r["checks"], true) ? ["step", "on"] : ["dim", "off"]],
      ["  timeoutMs ", ["code", String(timeout)], " · onError ", ["code", asText(r["onError"], "ask")]]];
    if (this.#off) out.splice(1, 0, ["  ", ["warning", "Scores off for this session"], ["dim", "; /reviewer on turns them on again"]]);
    if (this.#helper !== null && this.#helper !== "missing") out.push(["  ", ["heading", "Input:"], " " + this.#input()]);
    if (this.#lastStop !== null && this.#helper === "ready") out.push(["  ", ["heading", "Last stop:"], " ", ["warning", this.#lastStop],
      ["dim", "; it started again"]]);
    if (this.#restarts > 0) out.push(["  ", ["warning", `Restarted ${this.#restarts} ${plural(this.#restarts, "time")} after a review timed out`]]);
    const extras = (this.#checks > 0 ? ` · ${this.#checks} ${plural(this.#checks, "rule check")}` : "") +
      (this.#skipped > 0 ? ` · ${this.#skipped} skipped` : "");
    out.push([["heading", "Reviews:"], " ", ...this.#reviews === 0 ? [["dim", "none yet"]] as const
      : [`${this.#reviews} (`, counted(this.#allowed, "step", `${this.#allowed} allowed`), ", ", counted(this.#asked, "warning", `${this.#asked} asked`), ", ",
        counted(this.#refused, "error", `${this.#refused} refused`), ") · ",
        counted(this.#failed, "error", `${this.#failed} failed${this.#failedOutcome()}`)], ["dim", extras]]);
    if (this.#durations.length > 0 || this.#timedOut > 0) out.push(["  ", ["heading", "Time:"], " " + [
      ...this.#durations.length > 0 ?
      [`median ${seconds(this.medianMs)}, slowest ${seconds(this.#slowest)}${this.#slowestChars < 0 ? "" : ` (${grouped(this.#slowestChars)} characters)`}`] :
      [],
      ...this.#timedOut > 0 ? [`${this.#timedOut} timed out at ${seconds(timeout)}`] : [],
      ...this.#longestWait > 0 ? [`waited up to ${seconds(this.#longestWait)} for the model to load or an earlier review`] : []].join(" · ")]);
    if (this.#lastError !== null) out.push(["  ", ["heading", "Last failure:"], " ", ["error", this.#lastError]]);
    const hint = this.hint();
    if (hint !== null) out.push([["warning", hint]]);
    return [...out, [["heading", "Details:"], " ", ["code", "jharness log last --type review. --type reviewer."]]];
  }
  /** What the failures did, as onError said. */
  #failedOutcome(): string {
    const f = this.#failed, refused = this.#failedRefused;
    if (f === 0) return "";
    return refused === 0 ? " and asked you" : refused < f ? ` (${f - refused} asked you, ${refused} refused)` : f === 1 ? " and was refused" :
      " and were refused";
  }
  /** How much of a request's text the local model gets, from its calibration. */
  #input(): string {
    const c = this.#calibrated;
    if (c === null) return "200 characters of request per review until the model is calibrated";
    const n = grouped(asCount(c["inputBudgetChars"])), target = seconds(number(c["targetMs"], 3000)),
      short = "shortMs" in c ? seconds(number(c["shortMs"])) : null;
    if ("error" in c) return `${n} characters of request per review, the least: ${asText(c["error"])}`;
    return asBool(c["reached"]) ? `up to ${n} characters of request per review, for about ${target} here${short === null ? "" : ` (a short review takes ` +
      `${short})`}`
      : `${n} characters of request per review, the least; a review takes longer than ${target} here even so${short === null ? "" : ` (a short one takes ` +
        `${short})`}`;
  }
  #which(r: Fields): Piece[] {
    const missing = asText(r["missing"]), laya: Piece[] = [["code", "Laya on this machine"], ", "];
    switch (this.#helper) {
      case null: return [["code", asText(r["model"])], " at " + asText(r["url"])];
      case "missing": return missing.startsWith("Laya is not downloaded") ?
        [...laya, ["warning", "not downloaded"], " (run ", ["code", "jharness models pull laya"], ")"] : [...laya, ["error", "can't run: " + missing.replace(/^Laya can't run: /, "")]];
      case "ready": {
        const ms = number(this.#started["loadMs"], -1), mb = number(this.#started["rssMb"], -1);
        const how = [...ms >= 0 ? ["loaded in " + seconds(ms)] : [], ...mb >= 0 ? [grouped(mb) + " MB"] : []];
        return [...laya, ["step", "ready"], ["dim", how.length > 0 ? ` (${how.join(", ")})` : ""]];
      }
      case "failed": return [...laya, ["error", "failed: " + this.#helperError]];
      default: return [...laya, [this.#helper === "loading" ? "dim" : "warning", this.#helper]];
    }
  }
  /** A line for when many reviews fail, or most time out; else null. */
  hint(): string | null {
    const n = this.#reviews, late = this.#timedOut, r = this.#ready ?? {};
    if (late > 0 && (late >= MANY_FAILURES || 2 * late >= n)) {
      const slowest = this.#durations.length === 0 ? "none finished"
        : `the slowest that finished took ${seconds(this.#slowest)}${this.#slowestChars < 0 ? "" : ` with ${grouped(this.#slowestChars)} characters`}`;
      return `${late} of ${n} reviews timed out (${seconds(number(r["timeoutMs"]))}); ${slowest}` +
        (this.#longestWait > 0 ? `; one waited ${seconds(this.#longestWait)} before the model saw it` : "") +
        `. A larger reviewer.timeoutMs (at most ${MAX_TIMEOUT_MS}) gives each more time; a timeout restarts the model, so it doesn't delay the next review.`;
    }
    return this.#failed < MANY_FAILURES ? null
      : `${this.#failed} of ${n} reviews failed, so each ${r["onError"] === "deny" ? "was refused" : "asked you"}; see the last failure above.`;
  }
}
/** asks below 0.60 (0.15 for build, write), denies below 0.02 */
function thresholds(r: Fields): Piece[] {
  const by = new Map<number, string[]>(), two = (v: unknown): Piece => ["code", number(v).toFixed(2)];
  for (const [kind, v] of Object.entries((at(r, "askBelowByKind") ?? {}) as Fields)) by.set(number(v), [...by.get(number(v)) ?? [], kind]);
  const kinds = [...by].sort(([a], [b]) => a - b).flatMap(([v, all], i): Piece[] => [i === 0 ? " (" : "; ", two(v), ` for ${all.sort().join(", ")}`]);
  return ["asks below ", two(r["askBelow"]), ...kinds, `${kinds.length === 0 ? "" : ")"}, denies below `, two(r["denyBelow"])];
}
