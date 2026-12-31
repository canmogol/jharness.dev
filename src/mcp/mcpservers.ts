// The session's MCP servers (spec 037, D-076), from the user's `mcp` settings only. A stdio server starts through ProcessRunner in the
// OS sandbox, with the workspace as its folder, the folders it names as writable and the network only through the egress proxy. An HTTP
// server is reached through the proxy. Each connects at session start; one that fails is listed with its error.
import { mkdirSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import type { McpServer, McpSettings } from "../config/mcpsettings.ts";
import type { Lookup } from "../config/secrets.ts";
import { read as readUri } from "../config/uri.ts";
import type { EventBus, Origin } from "../events/bus.ts";
import { SYSTEM, within } from "../events/clock.ts";
import type { Exact, Fields } from "../events/json.ts";
import { Mutex } from "../events/mutex.ts";
import * as P from "../events/paths.ts";
import * as RealPath from "../events/realpath.ts";
import { client } from "../net/httpclient.ts";
import type { Mechanism } from "../process/childsandbox.ts";
import { resolve, type Executable } from "../process/executables.ts";
import { isExecutable } from "../process/hostpaths.ts";
import { grants } from "../process/policy.ts";
import { soughtOnPath } from "../process/rootallowlist.ts";
import { BASE_PATH, type Live, type ProcessRunner } from "../process/runner.ts";
import { asBool, asText, at, said, type Json } from "../process/serverjson.ts";
import { McpClient, McpException } from "./mcpclient.ts";

/** The longest wait for each step of a server's start, and for its start as a whole after its process began. */
const START = 30_000, START_IN_ALL = START + 5000;
/** How long a server that closed its output is waited for, so that its stderr is there to quote. */
const LAST_WORDS = 500;

/** One server: its client and tools, or why it isn't available. */
export interface Server {
  readonly name: string;
  readonly kind: "stdio" | "http";
  readonly client: McpClient | null;
  /** As the server listed them, each with its input schema. */
  readonly tools: readonly Exact[];
  readonly error: string | null;
  /** In milliseconds. */
  readonly timeout: number;
  readonly process: Live | null;
}
/** What a reload did to a server, and its error if it didn't start. */
export interface Change { readonly change: "added" | "changed" | "removed"; readonly error: string | null }
export interface Session {
  readonly runner: ProcessRunner;
  readonly workspace: string;
  readonly home: string;
  /** Resolves a secret's name to its value, or null. */
  readonly secrets: Lookup;
}
/** A started server before its handshake. */
interface Opened { readonly client: McpClient; readonly live: Live | null }

export class McpServers {
  readonly #bus: EventBus;
  readonly #origin: () => Origin;
  readonly #session: Session | null;
  /** Replaced whole on a reload, so that a reader never sees it change under it. */
  #servers: ReadonlyMap<string, Server> = new Map();
  /** Spec 175: one reload at a time. */
  readonly #reloading = new Mutex();
  /** What was started and not stopped yet, so that closing leaves nothing of a start that is under way. */
  readonly #open = new Set<Opened>();
  #closed = false;

  private constructor(bus: EventBus, origin: () => Origin, session: Session | null) { this.#bus = bus; this.#origin = origin; this.#session = session; }
  /** For tests: servers already connected. */
  static of(servers: ReadonlyMap<string, Server>, bus: EventBus, origin: () => Origin): McpServers {
    const s = new McpServers(bus, origin, null);
    s.#servers = servers;
    return s;
  }
  /** Connects to every configured server, in parallel. */
  static async start(settings: McpSettings, session: Session, bus: EventBus, origin: () => Origin): Promise<McpServers> {
    const s = new McpServers(bus, origin, session);
    s.#servers = await s.#connect([...settings.values()]);
    return s;
  }

  /**
   * Spec 175: the servers in `next` that are new or whose settings differ from `before` start (a changed one stops first); those no
   * longer in `next` stop. Others keep running. Answers with each server that changed, by name.
   */
  reload(before: McpSettings, next: McpSettings): Promise<Map<string, Change>> {
    return this.#reloading.run(async () => {
      const out = new Map<string, Change>(), now = new Map(this.#servers), same = (a?: McpServer, b?: McpServer): boolean => isDeepStrictEqual(a, b);
      for (const old of before.values()) {
        const cfg = next.get(old.name);
        if (same(old, cfg)) continue;
        const running = now.get(old.name);
        now.delete(old.name);
        if (running) await this.#stop(running.client, running.process);
        this.#bus.publish(this.#origin(), "mcp.stopped", { server: old.name, reason: cfg ? "changed" : "removed" });
        if (!cfg) out.set(old.name, { change: "removed", error: null });
      }
      const start = [...next.values()].filter(cfg => !same(before.get(cfg.name), cfg)), started = await this.#connect(start);
      for (const { name } of start) out.set(name, { change: before.has(name) ? "changed" : "added", error: started.get(name)!.error });
      // The settings' order.
      this.#servers = new Map([...next.keys()].flatMap(name => { const s = started.get(name) ?? now.get(name); return s ? [[name, s]] : []; }));
      return out;
    });
  }

  async #stop(c: McpClient | null, live: Live | null): Promise<void> {
    for (const o of this.#open) if (o.client === c) this.#open.delete(o);
    await c?.close();
    await live?.close();
  }

  /** Opens each server in turn, then shakes hands in parallel; publishes `mcp.connected` for each. */
  async #connect(configs: readonly McpServer[]): Promise<Map<string, Server>> {
    const out = new Map<string, Server>(), starts: Promise<Server>[] = [];
    for (const cfg of configs) {
      try {
        if (this.#closed) throw new Error("the session is ending");
        const o = await this.#start(cfg);
        this.#open.add(o);
        // Nothing may outlive the session's end.
        if (this.#closed) await this.#stop(o.client, o.live);
        starts.push(this.#handshake(cfg, o));
      } catch (e) {
        // Not started (no program, no secret): nothing read the keychain, so no note.
        starts.push(Promise.resolve(failed(cfg, (e as Error).message || (e as Error).name)));
      }
    }
    for (const s of await Promise.all(starts)) {
      out.set(s.name, s);
      const error = s.error !== null && { error: s.error };
      this.#bus.publish(this.#origin(), "mcp.connected", { server: s.name, transport: s.kind, tools: s.tools.length, ...error });
    }
    return out;
  }

  async #start(cfg: McpServer): Promise<Opened> {
    const { runner, workspace, home, secrets } = this.#session!;
    if (cfg.command === null) {
      let token: string | null = null;
      readUri(cfg.url);
      if (cfg.tokenSecret !== null) token = secret(secrets, cfg.tokenSecret, "");
      return { client: McpClient.http(client(), cfg.url, token), live: null };
    }
    const exe = resolve(cfg.command, workspace), route = runner.sandbox.route();
    if (exe === null) throw new Error(cfg.command + " was not found on PATH outside the workspace");
    runner.sandbox.mustRun(exe.name);
    if (route === null) throw new Error("stdio servers need the egress proxy, and this session has none");
    const proxy = `http://${route.user}:${route.password}@127.0.0.1:${route.port}`, direct = "localhost,127.0.0.1";
    const env = new Map([
      ["PATH", pathOf(exe, workspace)],
      ["HTTP_PROXY", proxy], ["HTTPS_PROXY", proxy], ["http_proxy", proxy], ["https_proxy", proxy], ["NO_PROXY", direct], ["no_proxy", direct], ...cfg.env,
    ]);
    // The server holds the proxy password in its proxy variables, so whatever it answers has it replaced, like its own secrets.
    const hidden = [route.password];
    for (const [variable, name] of cfg.secretEnv) {
      const v = secret(secrets, name, " for " + variable);
      env.set(variable, v);
      hidden.push(v);
    }
    const writable = cfg.writable.map(w => {
      const p = P.resolve(home, w.slice(2));
      mkdirSync(p, { recursive: true });
      return p;
    });
    const live = await runner.start(exe, cfg.args, workspace, { env: Object.fromEntries(env), grants: grants({ writable, network: true }), secrets: hidden });
    return { client: McpClient.stdio(live.stdout, live.stdin, hidden), live };
  }

  async #handshake(cfg: McpServer, { client: c, live }: Opened): Promise<Server> {
    let why = `it didn't answer within ${START / 1000} s`;
    const hands = (async () => { await c.initialize(START); return c.listTools(START); })();
    try {
      if (await within(SYSTEM, START_IN_ALL, hands))
        return { name: cfg.name, kind: kind(cfg), client: c, tools: await hands, error: null, timeout: cfg.timeout, process: live };
    } catch (e) { why = (e as Error).message || (e as Error).name; }
    if (live) {
      if (why.startsWith("the server closed the connection")) await live.awaitExit(LAST_WORDS);
      const err = P.strip(live.stderr);
      if (err !== "") why += ` (stderr: ${err.length > 500 ? err.slice(-500) : err})`;
    }
    await this.#stop(c, live);
    return failed(cfg, handshakeError(cfg, why, mechanism(this.#session!.runner)));
  }

  get servers(): ReadonlyMap<string, Server> { return this.#servers; }
  get any(): boolean { return this.#servers.size > 0; }

  /** `api.mcp({list: true})`, or one server's tools, with their input schemas. Its texts are the servers' own, and may be long. */
  list(server: string | null = null): Fields[] {
    if (server !== null && !this.#servers.has(server)) throw new RangeError(this.#unknown(server));
    return [...this.#servers.values()].filter(s => server === null || s.name === server)
      .map(s => ({ server: s.name, transport: s.kind, available: s.error === null, ...s.error !== null && { error: s.error }, tools: s.tools }));
  }
  #unknown(server: string): string {
    return `no MCP server "${server}"` + (this.any ? ` (servers: ${[...this.#servers.keys()].join(", ")})`
      : ' (none are set up in ~/.jharness/settings.json "mcp")');
  }
  /** Checks a call before it is approved: the server is up and has the tool. */
  check(server: string, tool: string): Server {
    const s = this.#servers.get(server);
    if (!s) throw new RangeError(this.#unknown(server));
    if (s.error !== null) throw new RangeError(`MCP server ${server} isn't available: ${s.error}`);
    const ended = s.process?.endedFor ?? null;
    if (ended !== null) throw new RangeError(`MCP server ${server} isn't available: it was ended, as ${ended}. It starts again with the next session`);
    if (!s.tools.some(t => asText(at(t, "name")) === tool))
      throw new RangeError(said(`${server} has no tool "${tool}" (tools: ${s.tools.map(t => asText(at(t, "name"))).join(", ")}`) + ")");
    return s;
  }
  /** `tools/call`; the result as the server sent it. Throws an McpException. `timeout` is in milliseconds, or null for the server's own. */
  async call(server: string, tool: string, input: unknown, timeout: number | null = null): Promise<Json> {
    const s = this.check(server, tool), t0 = performance.now();
    const called = (body: Fields): void => {
      this.#bus.publish(this.#origin(), "mcp.called", { server, tool, ...body, durationMs: Math.trunc(performance.now() - t0) });
    };
    try {
      const r = await s.client!.callTool(tool, input, timeout ?? s.timeout);
      called({ isError: asBool(at(r, "isError")) });
      return r;
    } catch (e) {
      const ended = s.process?.endedFor ?? null, why = e instanceof McpException && ended !== null ? new McpException(`${e.message}: it was ended, as ${ended}`) : e;
      if (why instanceof McpException) called({ isError: true, error: why.message });
      throw why;
    }
  }

  /** Stops every server, one that is being started too. */
  async close(): Promise<void> {
    this.#closed = true;
    const known = [...this.#servers.values()].map(s => ({ client: s.client, live: s.process }));
    await Promise.all([...known, ...[...this.#open].filter(o => !known.some(k => k.client === o.client))].map(o => this.#stop(o.client, o.live)));
  }
}

const kind = (cfg: McpServer): Server["kind"] => cfg.command === null ? "http" : "stdio";
const failed = (cfg: McpServer, error: string): Server => ({ name: cfg.name, kind: kind(cfg), client: null, tools: [], error, timeout: cfg.timeout,
  process: null });
/**
 * A server's PATH: the system's folders. When it is a script whose first line has env look for a program that lies beside it and not in those, as npx does for
 * node, that folder comes first. Only then, as the Linux sandbox shows a PATH folder with all of its installation: ~/.local, for ~/.local/bin. By its real
 * path, which the sandbox has and which no link in the workspace can lead elsewhere later.
 */
function pathOf({ path, searchDir }: Executable, workspace: string): string {
  const name = soughtOnPath(path), real = RealPath.orAbsolute(searchDir), has = (folder: string): boolean => isExecutable(`${folder}/${name}`);
  const needed = name !== null && has(real) && !BASE_PATH.split(":").some(has);
  return needed && !real.includes(":") && ![searchDir, real].some(d => P.startsWith(d, workspace)) ? `${real}:${BASE_PATH}` : BASE_PATH;
}
function secret(secrets: Lookup, name: string, what: string): string {
  const v = secrets(name) ?? "";
  if (P.isBlank(v)) throw new Error(`secret ${name}${what} is not set (environment or ~/.jharness/secrets)`);
  return P.strip(v);
}

/** The OS sandbox the servers' processes run in. */
export const mechanism = (runner: ProcessRunner): Mechanism => runner.sandbox.mechanism;
/** Spec 184: a failed handshake's error; a stdio server's gets the keychain note on macOS. */
export const handshakeError = (cfg: McpServer, why: string, m: Mechanism): string => cfg.command === null ? why : why + keychainNote(m);
/**
 * Spec 184 (D-220): on macOS, every stdio server that started but failed its handshake is told what to do if it read its token from
 * the keychain. Keytar says only "An unknown error occurred.", so no output test can tell; the note is conditional.
 */
export const keychainNote = (m: Mechanism): string => m !== "seatbelt" ? ""
  : ". If it reads its token from the macOS keychain: the OS sandbox keeps the keychain"
  + ' out of reach of MCP servers; pass the token with "secretEnv" in ~/.jharness/settings.json and its value in ~/.jharness/secrets (the user'
  + ' guide\'s "Tokens kept in the keychain" section)';
