// Keeps the session's list of what deny-listed links lead to (security/linkedfiles.ts) as new as its answers need (spec 254). Walking the workspace takes about
// 5 ms for 1,000 files, so it happens when something may have brought a link, and only once someone asks: a build that is followed by another costs none.
import * as F from "../events/files.ts";
import { Interrupted } from "../events/cancel.ts";
import * as P from "../events/paths.ts";
import * as RealPath from "../events/realpath.ts";
import { inSlices } from "../events/slices.ts";
import type { Links } from "../host/apiservices.ts";
import type { Policy } from "../process/policy.ts";
import { findLinks } from "../process/workspacehides.ts";
import type { Linked } from "../security/linkedfiles.ts";

/** A turn starts with a walk when the last one took less: the user may have made a link meanwhile. */
const QUICK_MS = 500;

export class LinkWalk implements Links {
  /** How often something changed, and up to which of those times a walk has looked since. */
  #changes = 1;
  #seen = 0;
  #running: Promise<void> | null = null;
  #tookMs = 0;
  #told = false;
  readonly #closed = new AbortController();
  /**
   * @param notice tells the user, once, that links may have been missed
   * @param find the walk; tests give their own
   */
  constructor(private readonly policy: Policy, private readonly notice: (text: string) => void, private readonly find: typeof findLinks = findLinks) {}

  get stale(): boolean { return this.#seen < this.#changes; }
  /** Ends a walk that runs; the session is over. */
  close(): void { this.#closed.abort(); }
  changed(): void { this.#changes++; }
  /** Waits until a walk has ended that began after all changes up to now. One that goes on when `signal` ends is there for the next who asks. */
  async fresh(signal?: AbortSignal): Promise<void> {
    if (!this.stale) return;
    const over = Promise.withResolvers<never>(), stop = (): void => over.reject(new Interrupted("interrupted"));
    signal?.addEventListener("abort", stop);
    if (signal?.aborted) stop();
    try { await Promise.race([this.#upTo(this.#changes), over.promise]); }
    finally { signal?.removeEventListener("abort", stop); }
  }
  async #upTo(changes: number): Promise<void> { while (this.#seen < changes) await (this.#running ??= this.#walk()); }
  /** `fresh`, but for so long at most. */
  async within(ms: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    try { await Promise.race([this.fresh(), new Promise<void>(done => { timer = setTimeout(done, ms); })]); }
    finally { clearTimeout(timer); }
  }
  /** A walk beside the turn's first request, unless one runs or the last was slow. */
  turnStarts(): void {
    if (this.#running || this.#tookMs >= QUICK_MS) return;
    this.changed();
    void this.fresh();
  }

  /** Never fails: the file calls go on with what was found, and with all that was found before. */
  async #walk(): Promise<void> {
    const changes = this.#changes, began = performance.now();
    let missed: string | null;
    try { missed = await inSlices(this.find(this.policy), this.#closed.signal); }
    catch (e) { missed = (e as Error).message; }
    this.#tookMs = performance.now() - began;
    this.#seen = changes;
    this.#running = null;
    if (missed === null || this.#told || this.#closed.signal.aborted) return;
    this.#told = true;
    this.notice(`Not all of the workspace could be searched for links that files.deny names, so the agent may see a file that only such a link hides. Why: ${missed}`);
  }
}

/** So many files are told of one by one; a listing may leave out thousands. */
const TOLD = 5;
/**
 * Tells the user what is hidden only because a deny-listed link leads to it, and which link that is, the first time it makes a difference: once for each link,
 * and once more when that is gone. The agent isn't told: the text goes to the user's views and the log alone.
 */
export function tellsOfLinks(workspace: string, notice: (text: string) => void): (l: Linked) => void {
  const told = new Set<string>();
  return ({ path, link }) => {
    if (told.size > TOLD) return;
    const leads = leadsTo(P.resolve(workspace, link), path), key = `${leads} ${link}`;
    if (told.has(key)) return;
    told.add(key);
    const inside = P.startsWith(path, workspace), shown = inside ? P.relativize(workspace, path) : path, hidden = `${shown} is hidden from the agent and from processes: the deny-listed link ${link}`;
    // Not at once: it may be found out in the middle of an event.
    setImmediate(notice, told.size > TOLD ? "More files are hidden from the agent and from processes, as deny-listed links lead to them."
      : leads ? `${hidden} leads to it.`
        : `${hidden} led to it, and it stays hidden until you start JHarness again.${inside ? ` To keep it hidden, add ${shown} to files.deny.` : ""}`);
  };
}
/** Whether the link still leads there; for another link on its way, whether it is still there. */
function leadsTo(link: string, path: string): boolean {
  if (!F.isLink(link)) return false;
  try { return F.isLink(path) || RealPath.of(link) === path; }
  catch { return false; }
}
