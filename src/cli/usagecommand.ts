// `jharness usage [SESSION]` (spec 049, D-084): tokens and cost added up from the session logs, a row for each session, or for each agent of one.
import { cut } from "../agent/javatext.ts";
import { instant } from "../events/clock.ts";
import * as F from "../events/files.ts";
import { write, type Fields } from "../events/json.ts";
import { fileName } from "../events/paths.ts";
import * as SessionLogs from "../events/sessionlogs.ts";
import { Summary } from "./logcommand.ts";
import { startedText } from "./logformat.ts";
import { say, type Run, type Subcommand } from "./subcommand.ts";
import { textTable } from "./table.ts";
import { escape, escapeJson } from "./terminalsafe.ts";
import { numbers, Tally, Usage, usageNotes, usageTable } from "./usage.ts";

const MAX_DAYS = 3650, DAY = 86_400_000;

export const usage: Run = async c => {
  const { given: { session, days = 30, all, json }, home, workspace, err } = c, no = (why: string): number => { say(err, "jharness usage: " + why); return 2; };
  if (typeof days !== "number" || days < 1 || days > MAX_DAYS) return no(`--days must be 1 to ${MAX_DAYS}`);
  if (typeof session === "string") { await one(c, SessionLogs.resolve(home, workspace, session), json === true); return 0; }
  if (all !== true && !F.isDirectory(workspace)) return no(workspace + " is not a folder");
  await list(c, days, all === true, json === true);
  return 0;
};

async function one({ out }: Subcommand, log: string, json: boolean): Promise<void> {
  const u = await Usage.ofLog(log), id = fileName(log)!.replace(/\.jsonl$/, "");
  if (json) { out.write(escapeJson(write({ session: id, agents: new Map([...u.agents].map(([k, t]) => [k, t.json()])), total: u.total.json() })) + "\n");
  return; }
  if (u.total.requests === 0) { say(out, `Session ${escape(id)} made no model requests.`); return; }
  say(out, `Usage of ${escape(id)}:`, ...usageTable("AGENT", u.agents, u.total), ...usageNotes(u.total));
}

async function list({ out, home, workspace, utc, now }: Subcommand, days: number, all: boolean, json: boolean): Promise<void> {
  const rows: { readonly id: string; readonly started: number; readonly s: Summary; readonly t: Tally }[] = [], total = new Tally();
  for (const { id, file, started } of all ? SessionLogs.all(home) : SessionLogs.project(home, workspace)) {
    if (started < now() - days * DAY) continue;
    const u = new Usage(), s = await Summary.of(file, e => u.log(e));
    if (u.total.requests > 0) { rows.push({ id, started, s, t: u.total }); total.sum(u.total); }
  }
  if (json) {
    const sessions = rows.map(({ id, started, s, t }): Fields =>
      ({ session: id, started: instant(started), model: s.model, ...all && { workspace: s.workspace }, usage: t.json() }));
    out.write(escapeJson(write({ days, sessions, total: total.json() })) + "\n");
    return;
  }
  const where = all ? "every project" : escape(workspace), last = (s: string): string[] => all ? [s] : [];
  if (rows.length === 0) { say(out, `No model requests in the last ${days} days in ${where}.`); return; }
  say(out, `Usage in ${where}, last ${days} days, newest first:`, ...textTable(
    ["SESSION", "STARTED", "MODEL", "REQUESTS", "INPUT", "OUTPUT", "CACHE-READ", "CACHE-WRITE", "COST", ...last("WORKSPACE")],
    ...rows.map(({ id, started, s, t }) => [id, startedText(started, utc), cut(s.model, 32), ...numbers(t), ...last(s.workspace)]),
    ...rows.length > 1 ? [["total", "", "", ...numbers(total), ...last("")]] : []), ...usageNotes(total), "jharness usage SESSION shows one session by agent.");
}
