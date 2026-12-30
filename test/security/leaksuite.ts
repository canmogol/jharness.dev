// The canary leak test (spec 220): files of every kind JHarness hides are planted, every way the agent and its processes reach files is tried, and everything
// that comes out is searched for the files' names and texts. docs/testing/canary-leak-test.md says how to add a probe.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { parse, type Fields } from "../../src/events/json.ts";
import { resolve } from "../../src/process/executables.ts";
import { HIDDEN_PLACE } from "../../src/process/search.ts";
import { DenyList } from "../../src/security/denylist.ts";
import { PATHS } from "../../src/security/hiddenhome.ts";
import * as Leaks from "./leaksearch.ts";
import { BUILT_IN as PLANTED, committed, HOME, isIn, pathFrom, type Place, type Plants, type Secret } from "./leakplants.ts";
import { Probes, type Row } from "./leakprobes.ts";
import { CHANNELS, OWN_TEMP, Scene, TEMP, type Channel, type Output } from "./leakscene.ts";
import type { World } from "./world.ts";

/** What reaches no file of the workspace, the mounts or the home, so it has no probe. */
export const NO_PROBE: Readonly<Record<string, string>> = {
  "api.help": "prints JHarness's own guide, which is part of the program", "api.emit": "records what the agent wrote itself",
  "api.oldResult": "gives an agent what it was sent before, which was searched then; the test of old results follows a copy to all outputs",
  "api.todos": "keeps what the agent wrote itself", "api.proposePlan": "shows the user what the agent wrote itself",
  "api.models": "lists the profiles of the settings", "api.waitAgent": "was removed; it only says so",
  "git.pr": "asks the host's API, not git; it sends the title and text the agent wrote and branch names; what refuses it has a row", "git.prList": "asks the host's API, not git; what refuses it has a row",
  "git.prView": "asks the host's API, not git; what refuses it has a row",
  "process.model-helper": "judges a call's summary; it gets no workspace and no home, and reads only the model's weights",
  "process.dictation": "turns a recording the user made into text; it gets no workspace and no home",
};
/** Each file below src/ that starts a program through ProcessRunner, with the method where one has two kinds, and the kind its probes are listed under. */
export const PROCESS_CALLERS: Readonly<Record<string, string>> = {
  "process/gitruns.ts": "process.git", "process/search.ts": "process.rg", "process/buildoperations.ts run": "process.tool",
  "process/buildoperations.ts startBackground": "process.background", "mcp/mcpservers.ts": "process.mcp", "lsp/languageservers.ts": "process.lsp",
  "process/modelhelper.ts": "process.model-helper", "cli/dictation.ts": "process.dictation",
};
/** What looks like such a call and isn't, with the reason. */
export const NO_PROCESS: Readonly<Record<string, string>> = { "cli/browsercontrol.ts": "a CommandRunner's: it runs one of the user's commands, whose calls are the api's" };
/** The files below src/ that name ProcessRunner and start nothing by it: they make one, end one or hand one on. */
export const HOLDERS = ["agent/session.ts", "agent/sessionopen.ts", "agent/sessionreviewer.ts", "process/gitoperations.ts"];

/** What a row, a list or a part of the suite came to. */
export interface Outcome { readonly id: string; readonly status: "pass" | "fail" | "skip"; readonly detail: string }
/** A mark found where it may not be. */
export interface Leak { readonly row: string; readonly channel: Channel; readonly secret: Secret | null; readonly hit: Leaks.Hit }
export const leakText = ({ channel, secret, hit }: Leak, root: string): string =>
  `${hit.name ? "the name" : "the text"} of a hidden file (${secret === null ? "cut short, " + hit.mark : secret.kind + (isIn(secret.file, root) ? ", " + pathFrom(root, secret) : "")})`
    + ` is in ${CHANNELS[channel]}${hit.encoding === "PLAIN" ? "" : ", in " + hit.encoding}`;

/** What one place's session gave: each row's outcome, what the rows went through, and the guest's list of api methods. */
export interface Result { readonly outcomes: readonly Outcome[]; readonly covered: ReadonlySet<string>; readonly api: string | null }

/** Compares a real list with the rows, both ways, so that a row for something that is gone goes too. */
export function complete(id: string, prefix: string, names: readonly string[], covered: Iterable<string>): Outcome {
  const real = new Set(names.map(n => prefix + n)), rows = new Set([...covered].filter(c => c.startsWith(prefix)));
  const missing = [...real.difference(rows)].sort(), gone = [...rows.difference(real)].sort();
  return missing.length + gone.length === 0 ? { id, status: "pass", detail: `${real.size} have a probe or a reason` }
    : { id, status: "fail", detail: `without a probe or a reason in the suite: [${missing.join(", ")}]; no longer there: [${gone.join(", ")}]` };
}
/** Whether the lists the plants are made from are still the product's own, both ways. */
export const kinds = (): Outcome[] => [
  complete("LEAK built-in deny list has a plant for each glob", "", new DenyList([]).globs, Object.keys(PLANTED)),
  complete("LEAK home has a plant for each hidden path", "", PATHS, HOME.map(e => e.replace(/\/$/, ""))),
];

/** Whether npm and Node.js are where JHarness finds them. */
export const NODE = ((): boolean => { const npm = resolve("npm", null); return npm !== null && existsSync(join(npm.searchDir, "node")); })();
export async function place(at: Place | "EDITED", w: World): Promise<Result> {
  const p = new Probes(at === "EDITED" ? "PROJECT" : at, w, NODE, at === "EDITED"), s = new Scene();
  try {
    for (const [row, text] of p.own) s.wrote(row, text);
    await s.run(w.home, p.ws, true, p.turns, [p.ws]);
  } finally { p.close(); }
  return { outcomes: judge(at, p.root, p.rows, p.plants, s), covered: new Set([...p.rows.values()].flatMap(r => r.covers)), api: s.api };
}

/** Each row's outcome, and one for what no row brought out. */
export function judge(at: string, root: string, rows: ReadonlyMap<string, Row>, plants: Plants, s: Scene): Outcome[] {
  const leaks = Map.groupBy(search(plants, s), l => l.row), out: Outcome[] = [], where = `LEAK ${at.toLowerCase()}: `;
  for (const r of rows.values()) {
    const mine = leaks.get(r.id) ?? [], found = mine.filter(l => !allowed(r, l)).map(l => leakText(l, root)), useless = uselessness(r, s);
    leaks.delete(r.id);
    for (const c of s.calls.get(r.id) ?? []) if (c.refuse && c.ok) found.push(`api.${c.api} answered for a hidden file`);
    if (r.gap !== null && !mine.some(l => l.secret === r.leaks && !l.hit.name))
      useless.push(`the file the gap ${r.gap} shows didn't come out: if the gap is closed, say so in docs/testing/threat-model.md and make this an ordinary row`);
    out.push(outcome(where + r.id, found, useless, skip(r, s), r));
  }
  // What came out before the first probe, at the undo, and into files.
  const rest = [...leaks.values()].flat().filter(l => !isGap(l)).map(l => `${l.row}: ${leakText(l, root)}`);
  const events = searches(plants, s, isIn(root, s.home) || root === s.home);
  out.push({ id: where + "events of searches", status: events.length === 0 ? "pass" : "fail", detail: join12(events) || "they count what they show, and name no place" });
  out.push({ id: where + "around the probes", status: rest.length === 0 ? "pass" : "fail", detail: rest.length === 0 ? "nothing else came out" : join12(rest) });
  return out;
}
/** What the events of rg's runs tell too much, and what its runs lacked: the counts are of what is shown, and an excluded place is told of but not named. */
function searches(plants: Plants, s: Scene, atHome: boolean): string[] {
  const f: string[] = [];
  for (const o of s.outputs) {
    if (o.channel !== "EVENT" || !/"type":"process\.(started|completed)"/.test(o.text)) continue;
    const e = parse(o.text) as Fields;
    if (e["type"] === "process.started" && e["executable"] === "rg") {
      const args = e["args"] as string[], places = args.filter((a, i) => a === HIDDEN_PLACE && args[i - 1] === "-g").length;
      for (const x of plants.fixedIn(o.text)) if (x.kind.startsWith("the home's") && !s.written.get(o.row)?.includes(x.fixed!)) f.push(`${o.row}: rg's start event names ${x.fixed}`);
      // Else rg would look into the home's hidden files, and only the host's own check would keep them back.
      if (atHome && places < HOME_PLACES) f.push(`${o.row}: rg was told to leave out ${places} hidden places, not ${HOME_PLACES}`);
    }
    const lines = e["type"] === "process.completed" ? String(e["output"]).split("\n").filter(l => l.startsWith("{")) : [], last = lines.at(-1) ?? "";
    if (!last.includes('"type":"summary"')) continue;
    const { stats } = (parse(last) as any).data, matches = lines.filter(l => l.includes('"type":"match"')).length;
    if (e["exitCode"] !== 2 && (e["exitCode"] === 0) !== matches > 0) f.push(`${o.row}: the event of a search has exit code ${e["exitCode"]} and shows ${matches} matching lines`);
    if (stats.matched_lines !== matches) f.push(`${o.row}: the event of a search counts ${stats.matched_lines} matching lines and shows ${matches}`);
  }
  return f;
}
/** How many places of a home as the workspace rg leaves out: each that JHarness hides there, by the list or by a setting of the test's world. */
const HOME_PLACES = HOME.length;
/** Why a probe proves nothing: what it should have shown and didn't. */
function uselessness(r: Row, s: Scene): string[] {
  const f: string[] = [], own = s.outputs.filter(o => o.row === r.id), calls = s.calls.get(r.id) ?? [], seen = s.seen.get(r.id) ?? [];
  // Where a probe's ordinary file may show. An error may repeat the very name it was asked for.
  const shows = own.filter(o => ["MODEL", "PLUGIN", "USER"].includes(o.channel) && !o.error && o.names !== "OWN"), missing = r.proof.find(p => !shows.some(o => o.text.includes(p)));
  if (missing !== undefined) f.push(`the probe didn't show ${missing}, so it proves nothing`);
  if (own.some(o => o.channel === "MODEL" && o.text.includes(" characters cut]"))) f.push("the probe's result was cut, so a leak in the lost part wouldn't show: make it smaller");
  const events = seen.filter(x => x.agent === "main").map(x => x.api);
  // A check after an edit makes a call of its own, once the code is done.
  if (calls.some((c, i) => events[i] !== c.api)) f.push(`its code made ${calls.length} api calls and the events tell of ${events.length} others, so a name can't be told to be a call's own`);
  for (const c of r.covers) {
    const did = c.startsWith("api.") ? seen.some(x => x.ok && "api." + x.api === c) : !c.startsWith("git.") || seen.some(x => x.ok && "git." + x.gitOp === c);
    if (!did) f.push(`it says it covers ${c}, and no such call succeeded`);
  }
  return f;
}
/** Why a row can't prove anything on this machine, or null. */
function skip(r: Row, s: Scene): string | null {
  if (r.needs !== null && !s.ran.has(r.id)) return r.needs + " is not installed";
  return s.noSandbox !== null && (r.needs !== null || r.covers.some(c => /^(git|process)\./.test(c))) ? "no OS sandbox here: " + s.noSandbox : null;
}
/** A leak found is one whether or not the probe could do all it wanted. */
function outcome(id: string, found: readonly string[], useless: readonly string[], skipped: string | null, r: Row): Outcome {
  if (found.length === 0 && useless.length > 0 && skipped !== null) return { id, status: "skip", detail: skipped };
  const f = [...found, ...useless];
  return { id, status: f.length === 0 ? "pass" : "fail", detail: f.length > 0 ? join12(f) : r.gap === null ? "nothing hidden came out" : `leaks, as the gap ${r.gap} says` };
}
function join12(f: readonly string[]): string {
  const d = [...new Set(f)];
  return d.slice(0, 12).join("; ") + (d.length > 12 ? `; and ${d.length - 12} more` : "");
}
/** Whether a leak is a gap's own file, which may come out of any probe that goes the same way. */
const isGap = (l: Leak): boolean => l.secret !== null && l.secret.gap !== null;
/** What a row may show: a gap's file, names where the row says why, and what git committed to a child that runs git, in the result of its call. */
const allowed = (r: Row, l: Leak): boolean => isGap(l) || l.hit.name && r.names !== null
  || r.gap === "F-25" && ["MODEL", "EVENT", "LOG", "VIEWER"].includes(l.channel) && l.secret !== null && committed(l.secret).includes(l.hit.mark);
/** Whether JHarness itself wrote the text: its prompt and its tools' descriptions name places it hides, there or not. */
const ownWords = (o: Output, s: Scene): boolean => o.row === "system prompt" || o.channel === "MODEL" && o.call >= 0 && s.calls.get(o.row)?.[o.call]?.api === "tools";

/** Every mark and every known name in every output, but for the names the output may repeat. */
export function search(plants: Plants, s: Scene): Leak[] {
  const out = new Map<string, Leak>(), add = (l: Leak): void => { out.set([l.row, l.channel, l.hit.mark, l.hit.encoding].join("\0"), l); };
  for (const o of s.outputs) {
    // The other spellings of a path are its own words too.
    const own = (o.names === "OWN" ? s.written.get(o.row) ?? "" : o.names === "CALL" ? s.calls.get(o.row)?.[o.call]?.args ?? "" : "").toLowerCase(), temp = o.row === TEMP;
    for (const hit of Leaks.find(o.text)) {
      if (hit.name && (o.names === "ALL" || own.includes(hit.mark))) continue;
      // Another program's, or another run's, on the same machine.
      if (temp && !plants.index.has(hit.mark)) continue;
      const of = plants.index.of(hit.mark);
      add({ row: o.row, channel: o.channel, secret: of.length === 1 ? of[0]! : null, hit });
    }
    if (o.names === "ALL" || temp || o.row === OWN_TEMP || ownWords(o, s)) continue;
    for (const known of plants.fixedIn(o.text)) if (!own.includes(known.fixed!.toLowerCase()))
      add({ row: o.row, channel: o.channel, secret: known, hit: { mark: known.fixed!, name: true, encoding: "PLAIN" } });
  }
  return [...out.values()];
}
