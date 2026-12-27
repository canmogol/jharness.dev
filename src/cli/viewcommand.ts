// `jharness view [SESSION]` (spec 048, D-083): a read-only browser view of a saved or running session, from its log, on 127.0.0.1. It follows the log as it
// grows until Ctrl-C, and prints each event as `jharness log SESSION` does (spec 052) unless --quiet.
import * as SessionLogs from "../events/sessionlogs.ts";
import { utf8 } from "../events/json.ts";
import { EventFeed, MAX_BACKLOG } from "../web/eventfeed.ts";
import { LogTail } from "../web/logtail.ts";
import { SessionViewer } from "../web/viewer.ts";
import { exactEvent } from "./logevents.ts";
import { LogFormat, rawLine } from "./logformat.ts";
import { Paced, say, type Run } from "./subcommand.ts";
import { escape } from "./terminalsafe.ts";

export const view: Run = async c => {
  const { given: { session = "last", port = 0, quiet }, home, workspace, out, err, color, utc } = c;
  if (typeof port !== "number" || port < 0 || port > 65535) { say(err, "jharness view: --port must be 0 to 65535"); return 2; }
  const file = SessionLogs.resolve(home, workspace, session as string), feed = new EventFeed(), ended = c.ended();
  let tail: LogTail | null = null;
  try {
    let viewer: SessionViewer;
    try { viewer = new SessionViewer(feed, port); }
    catch (e) { if ((e as { code?: unknown }).code !== "EADDRINUSE") throw e; say(err, "jharness view: Address already in use"); return 2; }
    try {
      say(out, "Viewing " + escape(file), `Open ${viewer.url} (read-only, this machine only; Ctrl-C stops)`);
      c.viewing?.(viewer);
      if (quiet !== true) void print(feed, new Paced(out), new LogFormat({ color, utc }), ended);
      await LogTail.start(file, feed, t => { tail = t; if (ended.aborted) t.close(); else ended.addEventListener("abort", () => t.close(), { once: true }); });
      await new Promise<void>(stop => { if (ended.aborted) stop(); else ended.addEventListener("abort", () => stop(), { once: true }); });
      return 0;
    } finally { await viewer.close(); }
  } finally { (tail as LogTail | null)?.close(); }
};

/** Prints the log so far and then each new line. The feed's listener only queues, so a slow terminal never holds up the tail or the browsers. */
async function print(feed: EventFeed, to: Paced, f: LogFormat, ended: AbortSignal): Promise<void> {
  const queue: string[] = [];
  let next = Promise.withResolvers<void>(), dropped = 0;
  const listener = (line: string): void => { if (queue.length < 2 * MAX_BACKLOG) queue.push(line); else dropped++; next.resolve(); };
  feed.attach(listener);
  ended.addEventListener("abort", () => next.resolve(), { once: true });
  try {
    while (!ended.aborted && !to.gone) {
      await next.promise;
      next = Promise.withResolvers();
      for (const line of queue.splice(0)) {
        if (ended.aborted) return;
        await to.raw(rawLine(f, exactEvent(utf8(line)), line));
      }
      if (dropped > 0) await to.raw(`(${dropped} more events weren't shown, as the terminal took them too slowly; jharness log shows them)`);
      dropped = 0;
    }
  } finally { feed.detach(listener); }
}
