// The workspace's git branch as the status line shows it (spec 137, D-172): read again now and then, for a switch outside JHarness, and after each api.git call.
import type { EventBus, Origin } from "../events/bus.ts";
import * as GitHead from "./githead.ts";

export class BranchWatch {
  #head: GitHead.Head | null;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #closed = false;
  constructor(private readonly workspace: string, private readonly bus: EventBus, private readonly origin: () => Origin) { this.#head = GitHead.read(workspace); }
  /** The branch or detached commit as last read, or null outside git. */
  get head(): GitHead.Head | null { return this.#head; }
  /** Reads HEAD again and publishes git.branch when it changed; true then. Two small files at most, and no process. */
  check(): boolean {
    const before = this.#head, now = GitHead.read(this.workspace);
    if (now?.name === before?.name && now?.detached === before?.detached) return false;
    this.#head = now;
    this.bus.publish(this.origin(), "git.branch", { branch: now?.name ?? null, detached: now?.detached ?? false, before: before?.name ?? null });
    return true;
  }
  /** Checks every `ms` until the session closes. Not for -p, which nobody watches. */
  watch(ms: number): void {
    if (this.#timer !== null || this.#closed) return;
    const again = (): void => { this.#timer = setTimeout(() => { this.#quietly(); if (!this.#closed) again(); }, ms); };
    again();
    // Not inside the event: one published there would reach the later subscribers before the one that caused it.
    this.bus.subscribe(e => { if (e.type === "api.call" && e.body["api"] === "git") setTimeout(() => this.#quietly(), 0); });
  }
  #quietly(): void {
    if (this.#closed) return;
    try { this.check(); }
    catch { /* the next check tries again */ }
  }
  close(): void {
    this.#closed = true;
    if (this.#timer !== null) clearTimeout(this.#timer);
  }
}
