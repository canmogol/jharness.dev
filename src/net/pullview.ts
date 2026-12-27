// A pull request as api.git({op: "prView"}) returns it (spec 200), built by an adapter from the host's answers. States are the
// same words on every host; text is cut to the spec's bounds.
import type { Fields } from "../events/json.ts";
import { isBlank, strip } from "../events/paths.ts";
import { shaOf, type Forge } from "./forge.ts";

export const TITLE_CHARS = 256, BODY_CHARS = 4000, NAME_CHARS = 200, URL_CHARS = 2048;
/** The most checks and reviewers a result holds. */
export const MAX_ITEMS = 100;
export type CheckState = "passed" | "failed" | "pending" | "skipped";
export type ReviewState = "approved" | "changes_requested" | "commented" | "pending";
/** A pull request in a list. */
export interface Listed {
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly state: "open" | "closed" | "merged";
  readonly draft: boolean;
  readonly head: string;
  readonly base: string;
  readonly author: string;
  readonly updatedAt: string;
}
/** Cut to `max` characters; a cut ends in "…". */
export const cut = (s: string, max: number): string => s.length <= max ? s : s.slice(0, max - 1) + "…";
/** For a line of output: white space and control characters made one space, then cut. */
export const line = (s: string, max: number): string => cut(strip(s.replace(/[\0- \x7f\x85\u2028\u2029]+/g, " ")), max);
export const listedJson = (p: Listed): Fields => ({
  number: p.number, title: cut(p.title, TITLE_CHARS), url: cut(p.url, URL_CHARS), state: p.state, draft: p.draft, head: cut(p.head, NAME_CHARS),
    base: cut(p.base, NAME_CHARS),
  author: cut(p.author, NAME_CHARS), updatedAt: cut(p.updatedAt, NAME_CHARS),
});

export class PullView {
  pull: Listed = { number: 0, title: "", url: "", state: "open", draft: false, head: "", base: "", author: "", updatedAt: "" };
  body = "";
  mergeable: boolean | null = null;
  /** GitLab's head pipeline: its id, and its status, which is then the checks' overall state. */
  pipeline: number | null = null;
  pipelineStatus: string | null = null;
  readonly checks: { readonly name: string; readonly state: CheckState; readonly url: string }[] = [];
  /** The host has more checks than were read, or more than fit. */
  checksTruncated = false;
  /** A call for checks was refused or couldn't be made. */
  checksUnknown = false;
  /** In the order first seen. */
  readonly reviewers = new Map<string, ReviewState>();
  reviewUnknown = false;
  reviewTruncated = false;
  readonly notes: string[] = [];
  #sha: string | null = null;

  /** The head commit, checked; null when the answer had none. */
  get sha(): string | null { return this.#sha; }
  set sha(s: unknown) { this.#sha = shaOf(s); }

  check(name: string, state: CheckState, url: string): void {
    if (this.checks.length >= MAX_ITEMS) this.checksTruncated = true;
    else this.checks.push({ name: cut(name, NAME_CHARS), state, url: cut(url, URL_CHARS) });
  }
  /** A reviewer's latest state. */
  reviewer(name: string, state: ReviewState): void {
    if (isBlank(name)) return;
    if (!this.reviewers.has(name) && this.reviewers.size >= MAX_ITEMS) this.reviewTruncated = true;
    else this.reviewers.set(cut(name, NAME_CHARS), state);
  }
  /** Someone asked for a review, unless they have a state already. */
  requested(name: string): void { if (!this.reviewers.has(name)) this.reviewer(name, "pending"); }
  /** A comment changes no state but that of someone who was only asked. */
  commented(name: string): void { if ((this.reviewers.get(name) ?? "pending") === "pending") this.reviewer(name, "commented"); }
  noHead(): void {
    this.checksUnknown = true;
    this.notes.push("the answer named no head commit, so its checks weren't read");
  }
  /** A call that failed: its part is unknown, and the reason is a note. */
  failed(call: string, why: string): void {
    if (["checks", "statuses", "jobs", "builds"].includes(call)) this.checksUnknown = true;
    else if (call !== "merge") this.reviewUnknown = true;
    this.notes.push(why);
  }

  /** A failure is known even when a source was refused; anything else may then hide one. */
  get checksState(): string {
    // The pipeline's own status counts downstream pipelines and manual jobs, which the list of jobs doesn't show.
    if (this.pipelineStatus !== null) return ({ success: "passing", failed: "failing", canceled: "failing", skipped: "none" } as Record<string,
      string>)[this.pipelineStatus] ?? "pending";
    if (this.#count("failed") > 0) return "failing";
    return this.checksUnknown ? "unknown" : this.#count("pending") > 0 ? "pending" : this.checks.length === 0 ? "none" : "passing";
  }
  get reviewState(): string {
    if (this.#reviews("changes_requested") > 0) return "changes_requested";
    return this.reviewUnknown ? "unknown" : this.#reviews("approved") > 0 ? "approved" : this.reviewers.size === 0 ? "none" : "pending";
  }
  #count(s: CheckState): number { return this.checks.filter(c => c.state === s).length; }
  #reviews(s: ReviewState): number { return [...this.reviewers.values()].filter(x => x === s).length; }

  /** The result's fields, without git's. */
  json(): Fields {
    return {
      ...listedJson(this.pull), headSha: this.sha, body: cut(this.body, BODY_CHARS), mergeable: this.mergeable,
      checks: {
        state: this.checksState, total: this.checks.length, passed: this.#count("passed"), failed: this.#count("failed"), pending: this.#count("pending"),
          skipped: this.#count("skipped"),
        runs: this.checks.map(({ name, state, url }) => ({ name, state, url })), truncated: this.checksTruncated,
      },
      review: {
        state: this.reviewState, approvals: this.#reviews("approved"), changesRequested: this.#reviews("changes_requested"),
        reviewers: [...this.reviewers].map(([name, state]) => ({ name, state })), truncated: this.reviewTruncated,
      },
      notes: [...this.notes],
    };
  }
  /** The result's output: the pull request, its link, its checks and its review, a line each. */
  output(f: Pick<Forge, "mark">): string {
    const { pull: p } = this, approvals = this.#reviews("approved"), changes = this.#reviews("changes_requested");
    const review = approvals + changes === 0 ? "" : ` (${approvals} approval${approvals === 1 ? "" : "s"}${changes > 0 ? `, ${changes} asked for changes`
      : ""})`;
    return [
      `${f.mark}${p.number} ${p.state}${p.draft ? " (draft)" : ""}: ${line(p.title, TITLE_CHARS)} (${line(p.head, NAME_CHARS)} → ${line(p.base, NAME_CHARS)})`,
        line(p.url, URL_CHARS),
      `checks: ${this.checksState}${this.checks.length === 0 ? ""
        : ` (${this.#count("passed")} passed, ${this.#count("failed")} failed, ${this.#count("pending")} pending)`}`,
      `review: ${this.reviewState}${review}`, ...this.notes.map(n => "note: " + line(n, BODY_CHARS)),
    ].join("\n") + "\n";
  }
}
