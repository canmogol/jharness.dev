// `jharness log [SESSION]` (spec 021): lists the sessions, or prints one as a timeline.
import { open, type FileHandle } from "node:fs/promises";
import { beside } from "../events/bodylog.ts";
import * as F from "../events/files.ts";
import { write, type Exact, type Fields } from "../events/json.ts";
import * as SessionLogs from "../events/sessionlogs.ts";
import { cut } from "../agent/javatext.ts";
import { blank, eachLine, eventOf, exactEvent, type Line } from "./logevents.ts";
import { intOf, isError, LogFormat, startedText, textOf, type Logged } from "./logformat.ts";
import { Paced, say, type Run, type Subcommand } from "./subcommand.ts";
import { escape, escapeJson } from "./terminalsafe.ts";

export const log: Run = async c => {
  const { given, workspace, home, err } = c, { session, limit = 20, source, all } = given as Args;
  const no = (why: string): number => { say(err, "jharness log: " + why); return 2; };
  if (limit < 1) return no("--limit must be at least 1");
  if (source !== undefined && source !== "host" && source !== "guest") return no("--source must be host or guest");
  if (session !== undefined) { await show(c, SessionLogs.resolve(home, workspace, session), given as Args); return 0; }
  if (all !== true && !F.isDirectory(workspace)) return no(workspace + " is not a folder");
  await list(c, limit, all === true);
  return 0;
};
interface Args {
  readonly session?: string; readonly limit?: number; readonly all?: unknown; readonly type?: readonly string[]; readonly agent?: readonly string[];
  readonly source?: string; readonly full?: unknown; readonly json?: unknown; readonly bodies?: unknown;
}

const STARTS: readonly unknown[] = ["session.started", "session.model_changed"];
/** What the list of sessions and that of their use say about one, from its events. */
export class Summary {
  model = "";
  workspace = "";
  turns = 0;
  events = 0;
  errors = 0;
  /** That of a log; `each` gets every event too. */
  static async of(file: string, each: (e: Fields) => void = () => {}): Promise<Summary> {
    const s = new Summary();
    // The few events whose texts are shown, or whose turn is no usual number, are read as they are written there; it takes several times as long.
    await eachLine(file, b => { const e = eventOf(b); if (e) { s.#add(STARTS.includes(e["type"]) || intOf(e, "turn") !== e["turn"] ? exactEvent(b)! : e);
      each(e); } });
    return s;
  }
  #add(e: Logged): void {
    this.events++;
    this.turns = Math.max(this.turns, intOf(e, "turn"));
    if (isError(e)) this.errors++;
    const type = textOf(e, "type");
    if (STARTS.includes(type)) this.model = `${textOf(e, "provider")}/${textOf(e, "model")}`;
    if (type === "session.started") this.workspace = textOf(e, "workspace");
  }
}
async function list({ out, home, workspace, utc }: Subcommand, limit: number, all: boolean): Promise<void> {
  const entries = all ? SessionLogs.all(home) : SessionLogs.project(home, workspace), line = (s: string): void => out.write(s + "\n");
  if (entries.length === 0) { line(all ? "No sessions yet." : `No sessions for ${escape(workspace)}.`); return; }
  line(`${all ? "Sessions of every project" : "Sessions in " + escape(workspace)}, newest first:`);
  const row = (id: string, started: string, model: string, turns: unknown, events: unknown, errors: unknown, more: string): void =>
    line(`${id.padEnd(26)}  ${started.padEnd(16)}  ${model.padEnd(32)}  ${String(turns).padStart(5)}  ${String(events).padStart(6)}  ${String(errors).padStart(
      6)}${more}`);
  row("ID", "STARTED", "MODEL", "TURNS", "EVENTS", "ERRORS", all ? "  WORKSPACE" : "");
  for (const e of entries.slice(0, limit)) {
    const s = await Summary.of(e.file);
    // Spec 206: a session with a body log says so, with its size.
    const bodies = F.linkInfo(beside(e.file)), note = bodies?.isFile() ? "  bodies " + size(Number(bodies.size)) : "";
    row(escape(e.id), startedText(e.started, utc), escape(cut(s.model, 32)), s.turns, s.events, s.errors, (all ? "  " + escape(s.workspace) : "") + note);
  }
  if (entries.length > limit) line(`${entries.length - limit} older; --limit N shows more.`);
  line('jharness log SESSION shows one (an id, a unique prefix or "last").');
}

/** A size as people read it. */
export const size = (bytes: number): string => bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KiB`
  : `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;

async function show({ out, color, utc }: Subcommand, file: string, { type: types = [], agent: agents = [], source, full, json: asJson,
  bodies }: Args): Promise<void> {
  const json = asJson === true, f = new LogFormat({ full: full === true, color: color && !json, utc }), p = new Paced(out);
  const bodyFile = beside(file), info = F.linkInfo(bodyFile), haveBodies = info?.isFile() ?? false;
  // Fails here when it can't be read, before anything is printed.
  await (await open(file)).close();
  if (!json) {
    await p.raw("Session log " + escape(file));
    if (haveBodies) await p.raw(`Body log ${escape(bodyFile)} (${size(Number(info!.size))})${bodies === true ? "" : "; --bodies shows it"}`);
    else if (bodies === true) await p.raw("No model bodies were logged in this session.");
  }
  const b = bodies === true && haveBodies ? await BodyLines.read(bodyFile, file) : null;
  try {
    await eachLine(file, async (bytes, { number }) => {
      if (p.gone || blank(bytes)) return;
      const e = exactEvent(bytes);
      if (e === null) { await p.raw(json ? escapeJson(bytes.toString()) : `line ${number}: not JSON`); return; }
      const type = textOf(e, "type");
      if (types.length > 0 && !types.some(t => type.startsWith(t)) || agents.length > 0 && !agents.includes(textOf(e, "agent", "main")) ||
        source !== undefined && source !== textOf(e, "source")) return;
      await p.raw(json ? escapeJson(write(e)) : f.line(e));
      const id = b === null ? "" : textOf(e, "bodyId", "");
      if (b === null || id === "") return;
      if (type === "model.request") {
        await b.show(p, json, id, "request");
        // No model.response came (the connection failed): its response line goes here.
        if (!b.answered.has(id)) await b.show(p, json, id, "response");
      } else if (type === "model.response") await b.show(p, json, id, "response");
    });
    await b?.rest(p, json, agents);
  } finally { await b?.close(); }
}

type Kind = "request" | "response";
type Place = Pick<Line, "at" | "length"> & { readonly agent: string };
/** Spec 206: where the body log's lines are, by id, and which were shown under their events. The lines themselves stay in the file: they may be large. */
class BodyLines {
  readonly #lines = { request: new Map<string, Place>(), response: new Map<string, Place>() };
  readonly #notices: Place[] = [];
  readonly #shown = new Set<string>();
  /** Ids that a model.response event names. */
  readonly answered = new Set<string>();
  private constructor(private readonly file: FileHandle) {}

  static async read(path: string, events: string): Promise<BodyLines> {
    const b = new BodyLines(await open(path));
    try {
      await eachLine(path, (bytes, { at, length }) => {
        const n = eventOf(bytes);
        // A line torn by a crash.
        if (n === null) return;
        const kind = n["kind"], place = { at, length, agent: textOf(n, "agent", "main") };
        if (kind === "request" || kind === "response") b.#lines[kind].set(textOf(n, "id", ""), place); else if (kind === "notice") b.#notices.push(place);
      });
      await eachLine(events, bytes => { const e = eventOf(bytes); if (e?.["type"] === "model.response" && "bodyId" in e) b.answered.add(textOf(e, "bodyId"));
        });
      return b;
    } catch (e) { await b.close(); throw e; }
  }
  close(): Promise<void> { return this.file.close(); }

  async #at({ at, length }: Place): Promise<ReadonlyMap<string, Exact>> {
    const bytes = Buffer.alloc(length);
    await this.file.read(bytes, 0, length, at);
    return exactEvent(bytes) ?? new Map();
  }
  async show(p: Paced, json: boolean, id: string, kind: Kind): Promise<void> {
    const at = this.#lines[kind].get(id);
    if (at === undefined || this.#shown.has(`${kind} ${id}`) || p.gone) return;
    this.#shown.add(`${kind} ${id}`);
    const n = await this.#at(at);
    if (json) await p.raw(escapeJson(write(n))); else for (const line of exchange(n)) await p.raw(line);
  }
  /** The exchanges no event points at (context lookups, the reviewer) and the cap's notice, in the file's order. */
  async rest(p: Paced, json: boolean, agents: readonly string[]): Promise<void> {
    let first = !json;
    for (const [id, { agent }] of this.#lines.request) {
      if (this.#shown.has("request " + id) || agents.length > 0 && !agents.includes(agent)) continue;
      if (first) await p.raw("Logged exchanges no event points at (context lookups, the reviewer):");
      first = false;
      await this.show(p, json, id, "request");
      await this.show(p, json, id, "response");
    }
    for (const place of this.#notices) { const n = await this.#at(place); await p.raw(json ? escapeJson(write(n)) : "    ▸ " + escape(textOf(n, "notice"))); }
  }
}

/** One exchange as indented text: a heading, the headers, then the body or stream. */
function* exchange(n: ReadonlyMap<string, Exact>): Generator<string> {
  const t = (name: string): string => escape(textOf(n, name)), request = n.get("kind") === "request", reason = n.get("reason") ?? null;
  const cutTo = n.get("truncated") === true ? `  (cut at 8 MiB of ${size(intOf(n, "size"))})` : "";
  if (request) yield `    ▸ request ${t("id")}  ${t("method")} ${t("url")}  (${t("agent")}, profile ${t("profile")}, attempt ${intOf(n, "attempt")})${cutTo}`;
  else yield `    ▸ response ${t("id")}  ${n.get("status") === null ? "no response" : "HTTP " + intOf(n, "status")}  ${intOf(n, "durationMs")} ms  ` +
    `${t("end")}${reason === null ? "" : ": " + t("reason")}${cutTo}`;
  const headers = n.get("headers");
  if (headers instanceof Map) for (const k of headers.keys()) yield `      ${escape(k)}: ${escape(textOf(headers, k))}`;
  const body = n.get(request ? "body" : "stream") ?? null, text = body === null ? "" : typeof body === "string" ? body : pretty(body);
  if (text === "") return;
  yield "";
  for (const l of text.split("\n")) yield "      " + escape(l);
}
/** JSON over several lines, as Jackson's default pretty printer sets it. */
export function pretty(v: Exact, indent = ""): string {
  const more = indent + "  ";
  if (Array.isArray(v)) return v.length === 0 ? "[ ]" : `[ ${v.map(x => pretty(x, indent)).join(", ")} ]`;
  if (!(v instanceof Map)) return write(v);
  return v.size === 0 ? "{ }" : `{\n${[...v].map(([k, x]) => `${more}${write(k)} : ${pretty(x, more)}`).join(",\n")}\n${indent}}`;
}
