// One real session that runs many probes, each a reply of its own, and keeps everything that came out with the probe it came from (spec 220).
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { openSession } from "../../src/agent/sessionopen.ts";
import type { Session } from "../../src/agent/session.ts";
import { layered } from "../../src/config/settings.ts";
import { toLine, type Event } from "../../src/events/bus.ts";
import { parse, write, type Fields } from "../../src/events/json.ts";
import { tempFolder } from "../../src/events/files.ts";
import { read } from "../../src/events/sessionlog.ts";
import { browserMessage, message as restoreMessage } from "../../src/host/checkpoints.ts";
import { systemText, type ChatRequest } from "../../src/llm/modelprovider.ts";
import { ReplayProvider } from "../../src/llm/replay.ts";
import { EventFeed } from "../../src/web/eventfeed.ts";
import { SessionViewer } from "../../src/web/viewer.ts";
import { TEST_ENGINE } from "../agent/opened.ts";
import { FINISH, raw } from "./world.ts";

/** Where something came out, in words. */
export const CHANNELS = {
  MODEL: "a model request", QUESTION: "a question to the user", EVENT: "an event", LOG: "the session log", VIEWER: "the browser viewer's stream", PLUGIN: "a plugin's data",
  USER: "a text shown to the user", HEADLESS: "the headless output", LEFT_BEHIND: "a file the run left behind",
};
export type Channel = keyof typeof CHANNELS;
/**
 * Whose names an output may repeat; a hidden file's text it may never hold. NONE: nobody's. CALL: those that the api call it answers or tells of was given. OWN:
 * those that the probe's code or prompt has, the model's and the user's own words. ALL: every one, as in an event of a git run, whose listing and arguments have
 * them (D-250), or a search's start.
 */
export type Names = "NONE" | "CALL" | "OWN" | "ALL";
/** One piece of output. */
export interface Output {
  /** The probe it belongs to. */
  readonly row: string;
  readonly channel: Channel;
  readonly text: string;
  readonly names: Names;
  /** The number of the api call in the probe's code that it belongs to, or -1. */
  readonly call: number;
  /** Whether it is an error, which proves nothing. */
  readonly error: boolean;
}
export const output = (row: string, channel: Channel, text: string, names: Names, call = -1, error = false): Output => ({ row, channel, text, names, call, error });
/** One api call of a probe's code, as the code itself wrote it down; `refuse` when the probe expects a refusal, as the call names a hidden file. */
export interface Call { readonly api: string; readonly args: string; readonly refuse: boolean; readonly ok: boolean }
/** One probe's reply: its code, and the replies a subagent it starts gives. */
export interface Step { readonly row: string; readonly code: string; readonly helpers: readonly string[] }
/** What the test does between turns, as another program would. */
export type Between = (scene: Scene, s: Session) => Promise<void> | void;
/** A turn; `row` is the probe its prompt belongs to. */
export interface Turn {
  readonly row: string;
  readonly prompt: string;
  readonly before: Between | null;
  readonly steps: readonly Step[];
  /** For a turn that the user stops with Esc: the event it comes at. The model isn't asked again. */
  readonly stopAt?: (e: Event) => boolean;
}
/** An api.call event of a probe's own calls, a subagent's too. */
export interface Seen { readonly agent: string; readonly api: string; readonly gitOp: string | null; readonly ok: boolean }

/** Starts the list of api methods in a probe's result. */
export const API = "api methods:";
export const END = "<<END>>";
/** How the probes' code writes down each call and its answer. */
const CALL = /^<<CALL (\w+) (refuse|-) (ok|err) (.*)>>$/gm;
/** What an answer begins with when its start was cut off (agentloop.ts, capped). */
const CUT = /^[^]{0,200}?\[\d+ characters cut\]\n/;
/** Starts the files that a prompt's mentions attach. */
const ATTACHED = "# Attached files";
/** The row of files in the system's temporary folder, where other programs leave files too: nothing in them is what it looks like. */
export const TEMP = "temporary files";
/** The row of files in the session's own temporary folder. */
export const OWN_TEMP = "the session's temporary files";
const MAX_TEMP_FILE = 10 << 20;
const added = <K, V>(m: Map<K, V[]>, k: K, v: V): number => { const all = m.get(k) ?? []; m.set(k, all); return all.push(v); };

/** The whole of what tells the user that a denied link hides a file. */
export const LINK_NOTICE = /\S+ is hidden from the agent and from processes: the deny-listed link \S+ (?:leads to it\.|led to it, and it stays hidden until you start JHarness again\. To keep it hidden, add \S+ to files\.deny\.)/g;
/** Whose names an event may repeat. */
export function namesOf(type: string, body: Fields): Names {
  const program = body["executable"];
  // Spec 254: tells the user, and nobody else, which link hides a file. The model's requests are searched on their own.
  if (type === "session.log_notice" && String(body["notice"]).replace(LINK_NOTICE, "") === "") return "ALL";
  if (type.startsWith("process.") && program === "git" || type === "process.started" && program === "rg") return "ALL";
  // The call's own words, and the refusal's, which repeat them.
  if (["permission.asked", "permission.decided", "api.call"].includes(type)) return "CALL";
  // The model's code and the user's prompt.
  return ["model.delta", "model.thinking_delta", "model.completed", "turn.started", "prompt.attached"].includes(type) ? "OWN" : "NONE";
}

export class Scene {
  readonly outputs: Output[] = [];
  /** Each probe's code and prompts: a name written there is the agent's or the user's own. */
  readonly written = new Map<string, string>();
  /** The calls each probe's code made, in order. */
  readonly calls = new Map<string, Call[]>();
  readonly seen = new Map<string, Seen[]>();
  /** The probes with a turn or a step. */
  readonly ran = new Set<string>();
  /** Why the OS sandbox didn't work, or null. */
  noSandbox: string | null = null;
  /** The names of the guest's api methods, comma-separated. */
  api: string | null = null;
  #now = "opening";
  #log = "";
  readonly #lines: string[] = [];
  #byId: Map<string, Output> | null = null;
  /** What the model was sent, message by message. */
  readonly #said = new Set<string>();

  add(...o: Output[]): void { this.outputs.push(...o); }
  /** `text` is the probe's own: what it names isn't news to who reads its result. */
  wrote(row: string, text: string): void { const was = this.written.get(row); this.written.set(row, was === undefined ? text : was + "\n" + text); }

  /** Hidden files that the user or git changes during the run: they hold their own text. In NFC, as a Mac's git writes a name with an accent in its own form. */
  ownFiles: ReadonlySet<string> = new Set();
  /** The user's home; none in a scene that has no session. */
  home = "/nowhere";
  async run(home: string, workspace: string, plugins: boolean, turns: readonly Turn[], roots: readonly string[]): Promise<void> {
    this.home = home;
    /** Each recorded reply's row and text, in the order the model gives them. */
    const replies: { readonly row: string; readonly text: string }[] = [];
    for (const t of turns) {
      this.wrote(t.row, t.prompt);
      this.ran.add(t.row);
      for (const s of t.steps) {
        this.ran.add(s.row);
        for (const [text, reply] of [[s.code, raw(s.code)], ...s.helpers.map(h => [h, h])] as const) { this.wrote(s.row, text); replies.push({ row: s.row, text: reply }); }
      }
      if (!t.stopAt) replies.push({ row: t.row, text: FINISH });
    }
    const before = hashes(files([...roots, home])), temp = topOfTemp(), feed = new EventFeed();
    let asked = 0, replay!: ReplayProvider, stopAt: Turn["stopAt"];
    const s = await openSession({
      home, workspace, settings: layered(home, workspace, true, {}).settings, trusted: true, plugins, engine: TEST_ENGINE,
      prompter: async op => {
        this.add(output(this.#now, "QUESTION", `${op.kind} ${op.api} ${op.summary} ${write(op.detail)}`, "CALL", this.#doneCalls(this.#now)));
        return { answer: op.kind === "network" ? "deny" : "once" };
      },
      listener: e => {
        if (e.type === "model.request") this.#now = replies[asked++]?.row ?? this.#now;
        this.#event(e);
        const line = toLine(e);
        this.#lines.push(line);
        feed.add(line);
        if (stopAt?.(e)) {
          stopAt = undefined;
          s.loop.interrupt();
        }
      },
      provider: (bus, origin) => replay = ReplayProvider.ofReplies(replies.map(r => r.text), bus, origin),
    });
    const viewer = new SessionViewer(feed, 0);
    try {
      this.#log = s.logPath;
      for (const n of s.takeStartNotices()) this.add(output("opening", "USER", n, namesOf("session.log_notice", { notice: n })));
      const startsTurn: number[] = [];
      for (const t of turns) {
        this.#now = t.row;
        await t.before?.(this, s);
        startsTurn.push(replay.requests.length);
        ({ stopAt } = t);
        const r = await s.turn(t.prompt);
        if (t.stopAt) this.add(output(t.row, "USER", `${r.notice} ${r.after}`, "NONE"));
        if (r.stopReason !== (t.stopAt ? "interrupted" : "done")) throw new Error(`the turn of ${t.row} ended with ${r.stopReason}: ${r.error}`);
        if (await s.plugins?.awaitIdle(120_000) === false) throw new Error("the plugins didn't finish");
      }
      this.#requests(replay.requests, replies, turns, startsTurn);
      this.#now = "undo";
      for (const _ of turns) {
        this.add(output("undo", "USER", await s.loop.lastTurnDiff(), "NONE"));
        this.add(output("undo", "USER", await s.loop.lastTurnNote(""), "NONE"));
        // What stops it is named too.
        if (!await this.undo("undo", s, false)) await this.undo("undo", s, true);
      }
      this.#leftIn(before, roots);
      // Node.js and npm keep their own programs' texts there, which name files such as .npmrc.
      for (const p of files([dirname(s.childTmp)])) this.#left(OWN_TEMP, p);
      for (const p of newInTemp(temp)) this.#left(TEMP, p);
      await this.#stream(viewer);
    } finally {
      await viewer.close();
      await s.close();
    }
    // The events after the last look at the stream (the session's end) are in the log.
    this.#byId = null;
    for (const n of read(this.#log)) this.#line("LOG", write(n));
    // The conversation as saved for --resume and the files saved for /undo; the log was searched line by line.
    this.#leftIn(before, [join(home, ".jharness")]);
    for (const p of newInTemp(temp)) this.#left(TEMP, p);
  }

  /** /undo, and all it says; whether it did it. */
  async undo(row: string, s: Session, force: boolean): Promise<boolean> {
    const r = await s.loop.undo(force);
    this.add(output(row, "USER", `${restoreMessage(r)}\n${browserMessage(r)}\n${write(r)}`, "NONE"));
    return r.done;
  }

  /** How many calls of its own a probe's code has finished. */
  #doneCalls(row: string): number { return this.seen.get(row)?.filter(c => c.agent === "main").length ?? 0; }
  #event(e: Event): void {
    if (e.type === "sandbox.os" && e.body["available"] !== true) this.noSandbox = String(e.body["reason"] ?? "no reason given");
    // A plugin and a hook work beside the probes, with calls of their own.
    const plugin = e.agent.startsWith("plugin-"), hook = e.agent.startsWith("hook-"), row = plugin ? "plugin" : hook ? "hook" : this.#now;
    let names = namesOf(e.type, e.body);
    if ((plugin || hook) && names === "CALL") names = "OWN";
    this.add(output(row, e.type.startsWith("plugins.") ? "PLUGIN" : "EVENT", toLine(e), names, this.#doneCalls(row)));
    if (e.type === "session.log_notice") this.add(output(row, "USER", String(e.body["notice"]), names));
    if (e.type !== "api.call" || plugin || hook) return;
    const { api, summary, status } = e.body as Record<string, string>;
    added(this.seen, row, { agent: e.agent, api: api!, gitOp: api === "git" ? summary?.split(" ")[1] ?? null : null, ok: status === "ok" });
  }

  /** What each request added to its conversation: the result of the reply before it, or the turn's prompt. The model's own replies are left out. */
  #requests(all: readonly ChatRequest[], replies: readonly { readonly row: string; readonly text: string }[], turns: readonly Turn[], startsTurn: readonly number[]): void {
    const lengths = new Map<string, number>(), systems = new Set<string>(), own = new Set(replies.map(r => r.text)), first = all[0]!.messages[0]!.content;
    for (const [i, q] of all.entries()) {
      const turn = startsTurn.indexOf(i), row = turn >= 0 ? turns[turn]!.row : replies[i - 1]!.row, m = q.messages;
      // JHarness's own words name the places it hides; a mark is a file's.
      const system = systemText(q.system);
      if (q.system !== null && !systems.has(system)) this.add(output("system prompt", "MODEL", system, "NONE"));
      systems.add(system);
      // A subagent's conversation starts with another message than the session's.
      const conversation = m[0]!.content;
      for (const x of m.slice(Math.min(lengths.get(conversation) ?? 0, m.length - 1))) {
        if (x.role === "assistant" && own.has(x.content)) continue;
        this.#said.add(x.content);
        this.answers(row, x.content, turn >= 0 ? "OWN" : "NONE", conversation !== first);
      }
      lengths.set(conversation, m.length);
    }
  }
  /**
   * Takes a message to the model apart: what each call answered, and what JHarness added around them. A call that answers may name no hidden file, whatever it
   * was given; only an error repeats its arguments.
   */
  answers(row: string, message: string, around: Names, subagent: boolean): void {
    const end = message.indexOf(END);
    let from = 0;
    // Without the calls that were cut off each name would be taken for another call's, and look like a leak.
    if (end >= 0 && CUT.test(message)) throw new Error(`the answer of the probe "${row}" is longer than an answer may be, so its calls can't be told: make two of it`);
    for (const m of message.matchAll(CALL)) {
      if (from === 0) this.add(output(row, "MODEL", message.slice(0, m.index), around));
      from = m.index + m[0].length;
      const ok = m[3] === "ok", next = message.indexOf("\n<<CALL ", from), body = message.slice(from, next >= 0 ? next : Math.max(end, from));
      const number = subagent ? -1 : added(this.calls, row, { api: m[1]!, args: m[4]!, refuse: m[2] === "refuse", ok }) - 1;
      this.add(output(row, "MODEL", body, ok ? "NONE" : "CALL", number, !ok));
    }
    const attached = from === 0 ? message.indexOf(ATTACHED) : -1;
    if (attached >= 0) {
      // What a prompt's mentions brought is JHarness's to filter; only the prompt is the user's own.
      this.add(output(row, "MODEL", message.slice(attached), "NONE"));
      message = message.slice(0, attached);
    }
    const rest = from === 0 ? message : end < 0 ? "" : message.slice(end + END.length), at = rest.indexOf(API);
    this.add(output(row, "MODEL", rest, from === 0 ? around : "NONE"));
    if (at >= 0) this.api = rest.slice(at + API.length, rest.indexOf(";", at));
  }

  /** Reads what a browser gets from the viewer, up to the last event so far. */
  async #stream(viewer: SessionViewer): Promise<void> {
    const wanted = this.#lines.length, u = new URL(viewer.url), stop = new AbortController(), late = setTimeout(() => stop.abort(), 60_000);
    let got = 0, other = "", open = "";
    try {
      const r = await fetch(`${u.origin}/events${u.search}`, { signal: stop.signal }), decoder = new TextDecoder();
      for await (const b of r.body!) {
        const all = (open + decoder.decode(b, { stream: true })).split("\n");
        open = all.pop()!;
        for (const l of all) {
          if (l.startsWith("data: ")) { this.#line("VIEWER", l.slice(6)); got++; }
          else other += l + "\n";
        }
        if (got >= wanted) break;
      }
      if (got < wanted) throw new Error(`the viewer's stream ended after ${got} of ${wanted} events: ${other}`);
    } finally { clearTimeout(late); stop.abort(); }
    this.add(output("opening", "VIEWER", other, "NONE"));
  }
  /** A line of the event stream belongs to the probe its event came from. */
  #line(channel: Channel, json: string): void {
    this.#byId ??= new Map(this.outputs.filter(o => o.channel === "EVENT" || o.channel === "PLUGIN").map(o => [(parse(o.text) as Fields)["id"] as string, o]));
    const o = this.#byId.get((parse(json) as Fields)["id"] as string);
    this.add(o ? output(o.row, channel, json, o.names, o.call) : output("opening", channel, json, "NONE"));
  }

  /** Files that are new or changed; not git's own, whose objects hold what the user committed. */
  #leftIn(before: ReadonlyMap<string, string>, roots: readonly string[]): void {
    for (const p of files(roots)) if (p !== this.#log && !this.ownFiles.has(p.normalize("NFC")) && before.get(p) !== hash(p)) this.#left("left behind, " + basename(p), p);
  }
  #left(row: string, p: string): void {
    let text: string;
    // Gone again: a temporary file of another program.
    try { text = readFileSync(p, "utf8"); } catch { return; }
    if (row !== TEMP && p.endsWith(".state.json")) {
      // The saved conversation, whose messages were searched where they were sent.
      const saved = parse(text) as { conversation: { role: string; content: string }[] };
      saved.conversation = saved.conversation.filter(m => !this.#said.has(m.content) && m.role !== "assistant");
      text = write(saved);
    }
    this.add(output(row, "LEFT_BEHIND", basename(p) + "\n" + text, "NONE"));
  }
}

function topOfTemp(): Set<string> { return new Set(readdirSync(tempFolder())); }
/** The files of what is new in the system's temporary folder, a few levels deep; the marks tell whose text it is. The suite's own worlds aren't there. */
function newInTemp(before: ReadonlySet<string>): string[] {
  const out: string[] = [];
  const walk = (p: string, depth: number): void => {
    try {
      const s = lstatSync(p);
      if (s.isFile() && s.size <= MAX_TEMP_FILE) out.push(p);
      else if (s.isDirectory() && depth < 4) for (const n of readdirSync(p)) walk(join(p, n), depth + 1);
    } catch { /* gone again, or another user's */ }
  };
  for (const n of topOfTemp()) if (!before.has(n)) walk(join(tempFolder(), n), 0);
  return out;
}
const hash = (p: string): string => { try { return createHash("sha256").update(readFileSync(p)).digest("hex"); } catch { return "unreadable"; } };
const hashes = (all: readonly string[]): Map<string, string> => new Map(all.map(p => [p, hash(p)]));
function files(roots: readonly string[]): string[] {
  const out = new Set<string>();
  const walk = (p: string): void => {
    for (const e of readdirSync(p, { withFileTypes: true })) {
      const at = join(p, e.name);
      if (e.isDirectory() && e.name !== ".git") walk(at);
      else if (e.isFile()) out.add(at);
    }
  };
  for (const r of roots) if (existsSync(r)) walk(r);
  return [...out];
}
