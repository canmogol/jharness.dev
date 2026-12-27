// This run's events as one feed, the stream of --output stream-json (D-082): what the session's log already holds from this run's session.started on, then each
// live event, streamed chunks too, each once.
import type { Session } from "../agent/session.ts";
import { toLine, type Event } from "../events/bus.ts";
import { Breath } from "../events/slices.ts";
import { MAX_BACKLOG } from "../web/eventfeed.ts";
import { eachLine, eventOf } from "./logevents.ts";

/**
 * Calls `sink` with each JSON line, in order, once those of the log have been given. Events that come meanwhile wait, and one that the log had by then is
 * dropped. Nothing is kept for an event after that (spec 169).
 */
export async function follow(s: Session, sink: (line: string) => void): Promise<{ readonly remembered: number }> {
  let held: Event[] | null = [];
  s.bus.subscribe(e => { if (held !== null) held.push(e); else sink(toLine(e)); });
  let lines: string[] = [], ids = new Set<unknown>();
  try {
    await eachLine(s.logPath, bytes => {
      const e = eventOf(bytes);
      if (e === null) return;
      // A session that goes on has the runs before this one in its log too.
      if (e["type"] === "session.started") { lines = []; ids = new Set(); }
      if (ids.has(e["id"])) return;
      ids.add(e["id"]);
      lines.push(bytes.toString());
      // More than a feed keeps needn't wait here either.
      if (lines.length > 2 * MAX_BACKLOG) lines.splice(0, MAX_BACKLOG);
    });
  } finally {
    // In turns, as there may be a hundred thousand; what comes meanwhile waits behind them.
    const breath = new Breath();
    for (const l of lines) { sink(l); await breath.take(); }
    while (held.length > 0) for (const e of held.splice(0)) { if (!ids.has(e.id)) sink(toLine(e)); await breath.take(); }
    held = null;
    ids.clear();
  }
  return { get remembered() { return ids.size; } };
}
