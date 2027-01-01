// The host egress proxy (D-025, spec 011): an HTTP/1.1 forward proxy on 127.0.0.1 with per-session credentials. CONNECT tunnels
// HTTPS without decrypting it; absolute-form requests carry plain HTTP, one request per client connection. A name is looked up only
// once the rules or the user allow it, as the lookup itself tells the name to a server outside. Then every resolved address is
// checked against the rules, and the connection goes to a checked address, never to a name.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import { constants as c, closeSync, mkdirSync, openSync, rmSync, writeSync } from "node:fs";
import { connect as dial, createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { dirname } from "node:path";
import { link } from "../config/projectfolder.ts";
import * as Uri from "../config/uri.ts";
import type { EventBus, Origin } from "../events/bus.ts";
import { sleep, SYSTEM, within } from "../events/clock.ts";
import type { HostType } from "../events/eventtypes.ts";
import { exists } from "../events/files.ts";
import type { Fields } from "../events/json.ts";
import { Mutex } from "../events/mutex.ts";
import * as P from "../events/paths.ts";
import { alone } from "../events/privatefile.ts";
import { readText, reason as fileReason } from "../events/readtext.ts";
import { noPrompter, type Answer, type Prompter, type Reply } from "../security/permissions.ts";
import type { Operation } from "../security/operation.ts";
import * as A from "./address.ts";
import {
  BadHead, BAD_HEADER_NAME, Conn, ConnError, connError, contentLength, FOLDED_HEADER, header, HEAD_TOO_LONG, isToken, NO_HEADER_NAME, readHead,
    TWO_AUTHORIZATIONS, type Head,
} from "./conn.ts";
import { decide, decideByName, firstMatch, isInternal, isLocal, line, parse, type NetworkRules } from "./networkrules.ts";
import { refuseLink } from "./ruleseditor.ts";

/** Turns a host name into addresses; tests replace the system's. */
export type Resolver = (host: string) => Promise<readonly A.Address[]>;
/**
 * Asks the question for a connection opened with a caller's own credentials (`credentialsFor`): a plugin's is held and takes yes
 * or no; a background subagent's waits for the user.
 */
export type CallerAsker = (caller: string, op: Operation, settled: () => boolean) => Promise<Reply>;
export interface Credentials { readonly user: string; readonly password: string }
export interface ProxyAddress { readonly host: string; readonly port: number }
export interface Options {
  /** Reads the rules files, again after /network edits and an "always" answer. */
  readonly rules: () => NetworkRules;
  /** Null for a run with no one to ask. */
  readonly prompter: Prompter | null;
  readonly bus: EventBus;
  readonly origin: () => Origin;
  /** The project's .jharness/network.rules, where "always" answers go (D-047). */
  readonly projectRules: string;
  readonly resolve?: Resolver;
  /** Tests give less. */
  readonly timeouts?: Partial<typeof TIMEOUTS>;
}

/**
 * How long a connection to a server may take to open, a client to send the next bytes of its request, and a server to say or take
 * something for a client that has ended its side: that client may be gone, which its end alone doesn't tell. And how long what a client still
 * sends is read after the proxy's own answer.
 */
const TIMEOUTS = { connect: 10_000, read: 30_000, silent: 600_000, drain: 2000 };
/** How long the last bytes of a client that is gone may take to the server. */
const GONE_MS = 1000;
/** The most addresses of a name that are checked, as each is before any is connected to. */
const MAX_ADDRESSES = 64;
export const USER = "jharness";
export const basic = ({ user, password }: Credentials): string => "Basic " + Buffer.from(`${user}:${password}`).toString("base64");

/** Every reason a refusal is logged with (D-222): the proxy's own fixed texts, never a request's, so the limit's keys stay this few. */
const NO_CREDENTIALS = "the request came without proxy credentials", WRONG_CREDENTIALS = "the request's proxy credentials are not this session's",
  BAD_REQUEST_LINE = "the request line is not METHOD TARGET VERSION", NOT_PROXIED = "only CONNECT and absolute http:// requests are proxied",
  BAD_CONNECT_TARGET = "the CONNECT target is not host:port", BAD_URL = "the request's URL is not valid", NO_HOST = "the request's URL has no host",
  NO_LENGTH = "a request body must have a Content-Length", BAD_LENGTH = "the request's Content-Length is not 1 to 18 digits",
  TWO_LENGTHS = "the request has more than one Content-Length", CONTROL_CHARACTER = "a line of the request head has a control character",
  METHOD_NOT_TOKEN = "the request's method is not a token", BAD_VERSION = "the request's version is not HTTP/1.0 or HTTP/1.1",
  BODY_STALLED = "the request body stalled or broke off", BODY_SHORT = "the request body ended before its Content-Length",
    OTHER_REFUSAL = "the request was refused";
export const REFUSAL_REASONS: ReadonlySet<string> = new Set([
  NO_CREDENTIALS, WRONG_CREDENTIALS, HEAD_TOO_LONG, BAD_REQUEST_LINE, NOT_PROXIED, BAD_CONNECT_TARGET, BAD_URL, NO_HOST, NO_LENGTH, BAD_LENGTH, TWO_LENGTHS,
    CONTROL_CHARACTER, METHOD_NOT_TOKEN,
  BAD_VERSION, BODY_STALLED, BODY_SHORT, FOLDED_HEADER, NO_HEADER_NAME, BAD_HEADER_NAME, TWO_AUTHORIZATIONS, OTHER_REFUSAL,
]);
/**
 * At most this many network.refused events a minute for each status and reason (D-221): any local process can open the proxy's
 * port, so a flood of bad requests would otherwise flood the session log. Past it, one summary says how many weren't logged. The
 * reason is part of the key because Maven and others send credentials only after a 407, a normal challenge each time, which must
 * not use up the budget of a wrong password.
 */
export const REFUSALS_PER_MINUTE = 20, MINUTE_MS = 60_000;
/** A summary names at most this many of the hosts it left out, each cut to this length. */
export const SUMMARY_HOSTS = 3, SUMMARY_HOST_LENGTH = 64;
/** How much of what a client still sends is read after the proxy's own answer. */
export const DRAIN_BYTES = 16 * 1024 * 1024;
/** Marks the proxy's own refusals, so that a client can tell them from a server's 403 (spec 016). */
export const DENIED = "X-JHarness-Proxy";

/**
 * In a CONNECT request: the client never ends only its side, so its end means that it is gone. Our own says so, as inside TLS Bun
 * can't reset a connection, and an end would leave the proxy waiting for a server that says nothing.
 */
export const NO_HALF_CLOSE = "Proxy-No-Half-Close";

/** Reading the client's request body failed: the client's fault, not the host's. */
class ClientSide extends Error {}
interface Counts { logged: number; left: number; readonly hosts: Set<string> }
/** What an "always" counts for. */
type Always = "session" | "project" | "every project";

/**
 * Whether it is a name to look up, as long as a name and its parts may be. 0x7f.1 is an address to some and a name to none; with other characters, a resolver
 * and the rules could read two names.
 */
const isName = (host: string): boolean => host.replace(/\.$/, "").length <= 253 && /^[A-Za-z0-9_-]{1,63}(\.[A-Za-z0-9_-]{1,63})*\.?$/.test(host)
  && !/^(0x[0-9a-f]*|[0-9]+)(\.(0x[0-9a-f]*|[0-9]+))*\.?$/i.test(host);
/** Whether a name server is asked for it: not for an address, this machine, or what is no name. */
const goesOutside = (host: string): boolean => !isLocal(host) && isName(host);
/** As the system's own name service answers, IPv4 first; the texts that spell an address are read here, so that no other reader of odd ones is asked. */
export const systemResolver: Resolver = async host => {
  const ip = A.parse(host);
  if (ip) return [ip];
  if (!isName(host)) return [];
  // RFC 6761: not every system answers these itself, and would ask a name server outside for what stands before .localhost.
  if (isLocal(host)) return [A.literal("127.0.0.1")];
  return (await lookup(host, { all: true, order: "ipv4first" })).map(a => A.literal(a.address));
};

class Unresolved extends Error {}
/** What the addresses of a host say: the one to connect to, whether to ask, and whether any of them is internal; or why it is refused. */
interface Checked { readonly ip: A.Address; readonly ask: boolean; readonly inside: boolean; readonly reason: string | null }
type Found = Checked | { readonly no: string; readonly ip: A.Address | null };
/** Why an "always" counts for this session only, if it does. A line for a name opens every internal address to it, so none is saved once it leads to one. */
const unsaved = (f: Checked): string | null => f.inside ? "the name leads to an internal address, and a rule for it would open every other one too"
  : f.ask ? null : "the rules already allow where it leads";
/** An answer, and what the question said that an "always" counts for. */
interface Given { readonly answer: Answer; readonly offered: Always; /** Whether it was another question's. */ readonly before?: true }
const BEFORE = "allowed for this session";
/** An address of no network (RFC 5737), to judge a host by its name alone. */
const NOWHERE = A.literal("192.0.2.1");

export class EgressProxy {
  readonly #server: Server;
  readonly #o: Options;
  readonly #prompter: Prompter;
  readonly #resolve: Resolver;
  readonly timeouts: typeof TIMEOUTS;
  #rules: NetworkRules;
  /** A caller's name to its password; main's is the session's own. */
  readonly #tokens = new Map<string, string>([["main", randomBytes(32).toString("hex")]]);
  /** Who answers a question for a caller with its own credentials; null asks the session's prompter. */
  #callerAsker: CallerAsker | null = null;
  readonly #sessionAllows = new Set<string>();
  /** Those that the user said yes to, while they are looked up: others who wait to ask for the same don't ask again. */
  readonly #yes = new Set<string>();
  readonly #asking = new Mutex();
  #unix: Server | null = null;
  #unixPath = "";
  #closed = false;
  /** The clients' connections and those to servers, which are cut first when the proxy closes: the outside goes before the inside. */
  readonly #live = new Set<Conn>();
  readonly #upstreams = new Set<Conn>();
  #everywhere: () => boolean = () => false;
  readonly #refusals = new Map<string, Counts>();
  #window = -Infinity;
  /** The clock that the refusal limit counts minutes with; tests replace it. */
  now: () => number = () => performance.now();
  /** Runs in `close` between closing the servers' connections and the clients'; tests order against it. */
  afterUpstreamsClosed: () => Promise<void> = async () => {};
  /** Runs right before a tunnel connects to its server; tests hold it there. */
  beforeTunnelConnects: () => void | Promise<void> = () => {};

  private constructor(server: Server, o: Options, rules: NetworkRules) {
    this.#server = server;
    this.#o = o;
    this.#rules = rules;
    this.#prompter = o.prompter ?? noPrompter;
    this.#resolve = o.resolve ?? systemResolver;
    this.timeouts = { ...TIMEOUTS, ...o.timeouts };
  }
  static async start(o: Options): Promise<EgressProxy> {
    const rules = o.rules(), server = createServer({ allowHalfOpen: true }, s => proxy.#accept(s)), proxy = new EgressProxy(server, o, rules);
    await listening(server, () => server.listen(0, "127.0.0.1"));
    return proxy;
  }

  get address(): ProxyAddress { return { host: "127.0.0.1", port: this.#port }; }
  get #port(): number { return this.#portNow ??= (this.#server.address() as AddressInfo).port; }
  #portNow: number | undefined;
  get credentials(): Credentials { return this.credentialsFor("main"); }
  /**
   * Credentials that mark the connections they open as `caller`'s (an agent other than main, or a plugin), so that a question
   * names who opened the connection.
   */
  credentialsFor(caller: string | null): Credentials {
    const name = caller ?? "main", password = this.#tokens.get(name) ?? randomBytes(32).toString("hex");
    this.#tokens.set(name, password);
    return { user: USER, password };
  }
  askAs(asker: CallerAsker): void { this.#callerAsker = asker; }
  get rules(): NetworkRules { return this.#rules; }
  /** host:port pairs allowed for this session by a "once" answer. */
  get sessionAllows(): ReadonlySet<string> { return new Set(this.#sessionAllows); }
  reload(): void { this.#rules = this.#o.rules(); }
  /** Whether the project's rules are the user's own, as in the home folder; an "always" then counts in every project. */
  rulesCountEverywhere(everywhere: () => boolean): void { this.#everywhere = everywhere; }

  /** Also takes connections on a Unix socket, with the same credentials and rules: the Linux sandbox's only way out (D-049). */
  async serveUnix(socket: string): Promise<void> {
    if (this.#unix) throw new Error("already serving " + this.#unixPath);
    rmSync(socket, { force: true });
    const s = createServer({ allowHalfOpen: true }, x => this.#accept(x));
    this.#unix = s;
    this.#unixPath = socket;
    try { await listening(s, () => s.listen(socket)); }
    catch (e) { this.#unix = null; s.close(); throw e; }
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    void this.#port;
    for (const summary of this.#pending()) this.#publish(null, "network.refused", summary);
    this.#closed = true;
    this.#server.close();
    if (this.#unix) { this.#unix.close(); rmSync(this.#unixPath, { force: true }); }
    for (const u of this.#upstreams) u.destroy();
    await this.afterUpstreamsClosed();
    for (const l of this.#live) l.destroy();
  }
  /** The connections still open. */
  get openConnections(): number { return this.#live.size + this.#upstreams.size; }

  // --- One client connection

  #accept(s: Socket): void {
    const client = new Conn(s.setNoDelay(true));
    if (this.#closed) return client.destroy();
    this.#live.add(client);
    // What is thrown here is the client's or the server's going away.
    this.#handle(client).catch(() => {}).finally(() => { client.destroy(); this.#live.delete(client); });
  }
  /**
   * Handles the one request of a connection. When the proxy answered it itself, what the client still sends is read before the connection closes: `#serve`,
   * `#connect` and `#plain` say whether it did.
   */
  async #handle(client: Conn): Promise<void> {
    let head: Head | null;
    try { head = await readHead(client, this.timeouts.read); }
    catch (e) {
      if (e instanceof BadHead) {
        await this.#refuse(client, null, 400, "Bad Request", e.message, null);
        return new Body(client, null).drain(this.timeouts.drain);
      }
      // No answer fits after a head this long, but the refusal is still logged.
      if ((e as Error).message.startsWith("head over")) this.refusedEvent(null, 431, HEAD_TOO_LONG, null);
      throw e;
    }
    if (head === null) return;
    const body = new Body(client, head);
    if (await this.#serve(client, head, body)) await body.drain(this.timeouts.drain);
  }
  async #serve(client: Conn, head: Head, body: Body): Promise<boolean> {
    const { start, headers } = head, caller = this.#caller(head);
    if (caller === null) {
      // D-221: logged too, so that a tool that never sends its credentials shows in the log.
      return this.#refuse(client, null, 407, "Proxy Authentication Required", header(headers, "proxy-authorization") === null ? NO_CREDENTIALS
        : WRONG_CREDENTIALS, start,
        'Proxy-Authenticate: Basic realm="jharness"\r\n');
    }
    const bad = (why: string): Promise<true> => this.#refuse(client, caller, 400, "Bad Request", why, start);
    // RFC 9112 2.2: a bare CR or LF inside a line could carry a second Host or a Transfer-Encoding past these checks to a server
    // that reads it as a line's end; so could NUL and the other controls. A tab may stand in a value.
    if (/[\0-\x1f\x7f]/.test(start) || headers.some(([, v]) => /[\0-\x08\x0a-\x1f\x7f]/.test(v))) return bad(CONTROL_CHARACTER);
    const parts = start.split(" ");
    while (parts.at(-1) === "") parts.pop();
    const [method = "", target = "", version = ""] = parts;
    if (parts.length !== 3) return bad(BAD_REQUEST_LINE);
    if (method === "" || !isToken(method)) return bad(METHOD_NOT_TOKEN);
    if (version !== "HTTP/1.1" && version !== "HTTP/1.0") return bad(BAD_VERSION);
    if (method === "CONNECT") return this.#connect(client, target, caller, header(headers, NO_HALF_CLOSE.toLowerCase()) !== null);
    if (/^http:\/\//i.test(target)) return this.#plain(client, head, body, method, target, version, caller);
    return bad(NOT_PROXIED);
  }
  /** The caller that the credentials name; null for none or wrong ones. */
  #caller({ headers }: Head): string | null {
    const given = Buffer.from(P.strip(header(headers, "proxy-authorization") ?? ""));
    for (const [caller, password] of this.#tokens) {
      const want = Buffer.from(basic({ user: USER, password }));
      if (want.length === given.length && timingSafeEqual(want, given)) return caller;
    }
    return null;
  }

  async #connect(client: Conn, authority: string, caller: string, endIsGone: boolean): Promise<boolean> {
    const to = hostPort(authority);
    if (!to) return this.#refuse(client, caller, 400, "Bad Request", BAD_CONNECT_TARGET, "CONNECT " + authority);
    const ip = await this.#address(client, to, caller);
    if (ip === undefined) return true;
    if (!ip) return respond(client, 403, "Forbidden", DENIED + ": denied\r\n");
    return this.#withUpstream(client, async open => {
      let up: Conn;
      try {
        await this.beforeTunnelConnects();
        up = await open(ip, to.port);
      } catch (e) {
        // Only a failure to reach the host is the host's; the client's own failures below aren't logged as it.
        this.#failed(caller, to, e as Error);
        if (this.#closed || client.destroyed) return false;
        await client.write(badGateway(to.host + ":" + to.port, e as Error));
        return true;
      }
      await client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      const idle = new Idle(this.timeouts.silent, () => up.destroy());
      try {
        const toUp = pipe(client, up, b => idle.during(() => up.write(b))).then(() => idle.start(endIsGone ? GONE_MS : undefined));
        await pipe(up, client, b => idle.not(() => client.write(b)));
        // Once the server has said all, the client has a moment to say the rest.
        await within(SYSTEM, GONE_MS, toUp);
      } finally { idle.end(); }
      return false;
    });
  }

  async #plain(client: Conn, head: Head, body: Body, method: string, target: string, version: string, caller: string): Promise<boolean> {
    const asked = `${method} ${target}`, bad = (why: string): Promise<true> => this.#refuse(client, caller, 400, "Bad Request", why, asked);
    const u = Uri.parse(target);
    if (!u) return bad(BAD_URL);
    if (u.host === null) return bad(NO_HOST);
    if (header(head.headers, "transfer-encoding") !== null) return this.#refuse(client, caller, 411, "Length Required", NO_LENGTH, asked);
    // RFC 9112 6.3: one Content-Length of plain digits, or the proxy and the server could split the body differently; anything else
    // is refused before any rule or connection.
    const lengths = head.headers.filter(([n]) => n.toLowerCase() === "content-length");
    if (lengths.length > 1) return bad(TWO_LENGTHS);
    if (lengths[0] && contentLength(lengths[0][1]) < 0) return bad(BAD_LENGTH);
    const to = { host: u.host.replace(/^\[(.*)\]$/, "$1"), port: u.port < 0 ? 80 : u.port }, ip = await this.#address(client, to, caller);
    if (ip === undefined) return true;
    if (!ip) return respond(client, 403, "Forbidden", DENIED + ": denied\r\n");
    /** Set once the answer's head is on its way: after that a 502 would land inside the body, and a failure to write is the client's. */
    let answering = false;
    /** A look for a client that is gone, which nothing else may be written into. */
    let looking: Promise<unknown> = Promise.resolve(), idle: Idle | undefined;
    try {
      await this.#withUpstream(client, async open => {
        const up = await open(ip, to.port);
        const silence = idle = new Idle(this.timeouts.silent, () => up.destroy());
        // The Host is the target that the rules checked, never one the client sent.
        const kept = head.headers.filter(([n]) => !/^(proxy-.*|connection|keep-alive|host)$/i.test(n)).map(([n, v]) => `${n}: ${v}\r\n`).join("");
        await up.write(Buffer.from(`${method} ${u.path || "/"}${u.query === null ? "" : "?"
          + u.query} ${version}\r\nHost: ${hostHeader(u)}\r\n${kept}Connection: close\r\n\r\n`, "latin1"));
        await body.relay(b => silence.during(() => up.write(b)), this.timeouts.read);
        void drained(client).then(ended => {
          if (!ended) return;
          silence.start();
          if (!answering && version === "HTTP/1.1") looking = probe(client);
        });
        const answer = await readHead(up);
        if (answer === null) throw new ConnError("the server closed the connection without an answer");
        answering = true;
        await looking;
        await client.write(Buffer.from(answer.start + "\r\n"
          + answer.headers.filter(([n]) => !/^(connection|keep-alive)$/i.test(n)).map(([n, v]) => `${n}: ${v}\r\n`).join("") + "Connection: close\r\n\r\n",
          "latin1"));
        for (let b = await up.read(); b !== null; b = await up.read()) await silence.not(() => client.write(b));
      });
    } catch (e) {
      if (answering) return false;
      answering = true;
      await looking;
      // The client's body ended early or stalled: the host did nothing wrong. A connection that the close cut isn't answered.
      if (e instanceof ClientSide) return this.#closed || client.destroyed ? false : bad(e.message);
      this.#failed(caller, to, e as Error);
      if (this.#closed || client.destroyed) return false;
      await client.write(badGateway(to.host + ":" + to.port, e as Error));
      return true;
    } finally { idle?.end(); }
    return false;
  }
  /** Runs `body` with a way to open one connection to a checked address, which ends with it, or a moment after the client is gone. */
  async #withUpstream<T>(client: Conn, body: (open: (ip: A.Address, port: number) => Promise<Conn>) => Promise<T>): Promise<T> {
    let up: Conn | undefined, cancel = (): void => {}, over = false;
    try {
      return await body(async (ip, port) => {
        const s = dial({ host: A.text(ip), port, allowHalfOpen: true, noDelay: true });
        up = new Conn(s);
        this.#upstreams.add(up);
        if (this.#closed || client.destroyed) up.destroy();
        void client.closed.then(() => { if (!over) cancel = SYSTEM.after(GONE_MS, () => up!.destroy()); });
        await connected(s, up, this.timeouts.connect);
        return up;
      });
    } finally {
      over = true;
      cancel();
      if (up) { up.destroy(); this.#upstreams.delete(up); }
    }
  }

  // --- Decisions

  /**
   * The checked address to connect to, or null when it is blocked; an event says which. Throws Unresolved when the host has none.
   *
   * A name that the rules refuse is never looked up, and one that they don't know only after a yes: whoever runs the name server of a domain reads what the
   * names below it say.
   */
  async check(host: string, port: number, caller = "main"): Promise<A.Address | null> {
    const d = goesOutside(host) ? decideByName(this.#rules, host, port) : "look up";
    if (d !== "look up" && d.action === "deny") return this.#blocked(caller, host, port, null, d.reason);
    if (d !== "look up" && !this.#sessionAllows.has(keyOf(host, port))) return this.#askFirst(host, port, caller);
    const f = await this.#find(host, port);
    if ("no" in f) return this.#blocked(caller, host, port, f.ip, f.no);
    const reason = f.ask ? await this.#ask(host, port, f, caller) : f.reason;
    if (reason === null) return null;
    this.#publish(caller, "network.allowed", about(host, port, f.ip, reason));
    return f.ip;
  }
  /** Looks a host up and checks every address. */
  async #find(host: string, port: number): Promise<Found> {
    const ips = await this.#resolve(host).catch(() => []), [pinned] = ips;
    if (!pinned) {
      // Without an address only its name can be judged. One that no rule refuses failed for want of a network or a name server, and the client is told so.
      if (decide(this.#rules, host, port, NOWHERE).action !== "deny") throw new Unresolved("cannot resolve " + host);
      return { no: "cannot resolve " + host, ip: null };
    }
    if (ips.length > MAX_ADDRESSES) return { no: `${host} has ${ips.length} addresses, more than the ${MAX_ADDRESSES} that are checked`, ip: pinned };
    let ask = false, reason: string | null = null;
    for (const ip of ips) {
      const d = decide(this.#rules, host, port, ip);
      if (d.action === "deny") return { no: d.reason, ip };
      if (d.action === "ask") ask = true;
      else reason ??= d.reason;
    }
    return { ip: pinned, ask, inside: ips.some(isInternal), reason };
  }
  /** As `check`; a host without an address is logged and answered here, and gives undefined. */
  async #address(client: Conn, to: ProxyAddress, caller: string): Promise<A.Address | null | undefined> {
    try { return await this.check(to.host, to.port, caller); }
    catch (e) {
      if (!(e instanceof Unresolved)) throw e;
      this.#failed(caller, to, e);
      if (!this.#closed && !client.destroyed) await client.write(badGateway(to.host + ":" + to.port, e));
      return undefined;
    }
  }
  /** The reason for an allow, or null when the user (or no one) said no. */
  async #ask(host: string, port: number, f: Checked, caller: string): Promise<string | null> {
    if (this.#sessionAllows.has(keyOf(host, port))) return BEFORE;
    return this.#inTurn(caller, async () => {
      const a = await this.#question(host, port, f.ip, caller);
      return a.before ? BEFORE : this.#answered(a, caller, host, port, f.ip, unsaved(f));
    });
  }
  /**
   * Asks about a name, and looks it up after a yes. Only what its addresses are decides whether the yes is kept: a line that allows a name opens this machine
   * and the private networks to it too.
   */
  async #askFirst(host: string, port: number, caller: string): Promise<A.Address | null> {
    const key = keyOf(host, port), a = await this.#inTurn(caller, async () => {
      const given = await this.#question(host, port, null, caller);
      if (isYes(given.answer)) this.#yes.add(key);
      return given;
    });
    if (!isYes(a.answer)) { await this.#answered(a, caller, host, port, null); return null; }
    try {
      const f = await this.#find(host, port);
      if ("no" in f) {
        if (!a.before) this.#publish(caller, "session.log_notice", { notice: this.#inVain(host, port, f) });
        return this.#blocked(caller, host, port, f.ip, f.no);
      }
      const reason = a.before ? BEFORE : await this.#answered(a, caller, host, port, f.ip, unsaved(f));
      this.#publish(caller, "network.allowed", about(host, port, f.ip, reason!));
      return f.ip;
    } finally {
      // The one whose question it was is the last that may need it.
      if (!a.before) this.#yes.delete(key);
    }
  }
  /** What the user hears when a host stays closed after their yes. */
  #inVain(host: string, port: number, { no, ip }: { readonly no: string; readonly ip: A.Address | null }): string {
    const key = keyOf(host, port), head = `${key} stays blocked, and your yes wasn't kept: `;
    if (ip === null || !isInternal(ip)) return head + no;
    const at = `${head}${host} leads to an internal address (${A.text(ip)})`, { general, project } = this.#rules;
    // No allow line goes before a deny line of the same file.
    const denied = [project, general].map(f => firstMatch(f.rules, "deny", host, port, ip, false)).find(r => r !== undefined);
    if (denied) return `${at}, which your rules deny: ${line(denied)} (${denied.source})`;
    return at + "." + (lineFor(host, port) === null ? "" : ` If it is a server of your own, /network allow ${key} opens it`);
  }
  /** Another agent's or a plugin's question goes where its others go. It may be held for a while, so it holds up no one else's. */
  #inTurn<T>(caller: string, question: () => Promise<T>): Promise<T> { return this.#asksApart(caller) ? question() : this.#asking.run(question); }
  #asksApart(caller: string): boolean { return caller !== "main" && this.#callerAsker !== null; }
  /** Puts the question, unless a yes to another one answers it by now. */
  async #question(host: string, port: number, ip: A.Address | null, caller: string): Promise<Given> {
    const key = keyOf(host, port), offered = this.#always(), others = this.#asksApart(caller);
    const allowed = (): boolean => this.#sessionAllows.has(key) || this.#yes.has(key);
    if (allowed()) return { answer: "once", offered, before: true };
    this.#publish(others ? caller : "main", "network.asked", { ...about(host, port, ip, "no rule matched"), ...others && { caller } });
    const says = this.#says(offered);
    const op: Operation = {
      api: "network", kind: "network", summary: `connect ${key}${others ? ` (for ${caller})` : ""}`,
      detail: { host, port, ...ip && { ip: A.text(ip) }, ...others && { caller }, ...says !== null && { always: says } },
    };
    const { answer } = await (others ? this.#callerAsker!(caller, op, allowed) : this.#prompter(op));
    return { answer, offered };
  }
  /**
   * Keeps a yes, or says why there is none.
   *
   * @param ip one that was checked, for a yes
   * @param session why an "always" counts for this session only, if it does
   */
  async #answered(
    { answer, offered }: Given, caller: string, host: string, port: number, ip: A.Address | null, session: string | null = null,
  ): Promise<string | null> {
    const key = keyOf(host, port), file = this.#o.projectRules, no = (why: string): null => this.#blocked(caller, host, port, ip, why);
    const notice = (text: string): void => this.#publish(caller, "session.log_notice", { notice: text });
    switch (answer) {
      case "once":
        this.#sessionAllows.add(key);
        return "allowed by the user for this session";
      case "always":
        this.#sessionAllows.add(key);
        try {
          if (session !== null) throw new Error(session);
          refuseLink(file);
          // The files may have changed while the question waited, and the save keeps to what it said.
          if (this.#always() !== offered) throw new Error(file + " changed while the question waited");
          const line = lineFor(host, port);
          if (line === null) throw new Error("a line of a rules file can't name exactly this host");
          await appendRule(file, line);
        } catch (e) {
          const why = fileReason(e, file);
          notice(`The rule for ${key} wasn't saved, so it counts for this session only: ${why}`);
          return `allowed by the user for this session (could not save the rule: ${why})`;
        }
        try { this.reload(); }
        catch (e) {
          notice(`The rule for ${key} was saved to ${file}, but the rules can't be read again,`
            + ` so for now it counts for this session: ${(e as Error).message}`);
        }
        return "allowed by the user; saved to " + file;
      case "unattended": return no("no one could answer (no turn was running, or a background subagent asked)");
      case "nobody": return no("no one could answer, as this run has no prompt");
      case "deny": return no("denied by the user");
    }
  }
  #always(): Always { return link(this.#o.projectRules) !== null ? "session" : this.#everywhere() ? "every project" : "project"; }
  /** What the question says an "always" counts for; null when it is simply this project. */
  #says(a: Always): string | null {
    if (a === "every project") return "for every project";
    if (a === "project") return this.#rules.trusted ? null : "for this project, once you trust it";
    const l = link(this.#o.projectRules);
    return "for this session" + (l === null ? "" : ` (${P.fileName(l)} is a link)`);
  }

  // --- Events

  /** An event with the session's origin for main's connections, and the caller's own for another agent's or a plugin's. */
  #publish(caller: string | null, type: HostType, body: Fields): void {
    const o = this.#o.origin();
    this.#o.bus.publish(caller === null || caller === "main" ? o : { agent: caller, turn: o.turn }, type, body);
  }
  #blocked(caller: string, host: string, port: number, ip: A.Address | null, reason: string): null {
    this.#publish(caller, "network.blocked", about(host, port, ip, reason));
    return null;
  }
  /** An allowed connection that failed at the server, answered with a 502. Not one that the close of the proxy broke off. */
  #failed(caller: string, { host, port }: ProxyAddress, e: Error): void {
    if (!this.#closed) this.#publish(caller, "network.failed", { host, port, reason: oneLine(e) });
  }
  /** Answers with `status` and logs it, for a request turned away before the rules. `request` is the method and target, never a header. */
  async #refuse(client: Conn, caller: string | null, status: number, text: string, reason: string, request: string | null, extra = ""): Promise<true> {
    this.refusedEvent(caller, status, reason, request);
    return respond(client, status, text, extra);
  }
  refusedEvent(caller: string | null, status: number, given: string, request: string | null): void {
    const reason = REFUSAL_REASONS.has(given) ? given : OTHER_REFUSAL;
    if (this.#closed || !this.#admit(status, reason, request)) return;
    this.#publish(caller, "network.refused", { status, reason, ...request !== null && { request: requestSummary(request) }, ...caller !== null
      && caller !== "main" && { caller } });
  }
  /** Whether this refusal is logged; publishes the last minute's summaries when a new minute starts. */
  #admit(status: number, reason: string, request: string | null): boolean {
    const now = this.now(), summaries = now - this.#window >= MINUTE_MS ? this.#pending() : null, key = `${status} ${reason}`;
    if (summaries) this.#window = now;
    const n = this.#refusals.get(key) ?? { logged: 0, left: 0, hosts: new Set() }, admit = n.logged < REFUSALS_PER_MINUTE;
    this.#refusals.set(key, n);
    if (admit) n.logged++;
    else {
      n.left++;
      const host = request === null ? null : summaryHost(request);
      if (host !== null && n.hosts.size < SUMMARY_HOSTS) n.hosts.add(host);
    }
    for (const s of summaries ?? []) this.#publish(null, "network.refused", s);
    return admit;
  }
  /** The summaries of the refusals that weren't logged, whose counts start again. */
  #pending(): Fields[] {
    const all = [...this.#refusals].filter(([, n]) => n.left > 0).sort(([a], [b]) => a < b ? -1 : 1);
    this.#refusals.clear();
    return all.map(([key, { left, hosts }]) => {
      const at = key.indexOf(" ");
      return {
        status: Number(key.slice(0, at)), reason: `${left} more in a minute weren't logged one by one: ${key.slice(at + 1)}`, suppressed: left,
        ...hosts.size > 0 && { hosts: [...hosts] },
      };
    });
  }
}

// --- Plumbing

const isYes = (a: Answer): boolean => a === "once" || a === "always";

const about = (host: string, port: number, ip: A.Address | null, reason: string): Fields => ({ host, port, ...ip && { ip: A.text(ip) }, reason });
/** host:port, with brackets around an IPv6 address. */
export const keyOf = (host: string, port: number): string => `${host.includes(":") ? `[${host}]` : host}:${port}`;
/** The Host of a plain request: the checked URL's host, and its port if the URL names one. */
export const hostHeader = (u: Uri.Uri): string => u.host + (u.port < 0 ? "" : ":" + u.port);

/** host:port or [v6]:port, or null when it is neither. */
export function hostPort(s: string): ProxyAddress | null {
  const m = /^(?:\[([^\]]*)\]|([^[][^]*|)):([0-9]{1,5})$/.exec(s), host = m?.[1] ?? m?.[2] ?? "", port = Number(m?.[3]);
  return host !== "" && port >= 1 && port <= 65535 ? { host, port } : null;
}

/**
 * The line that allows exactly this, or null when it would be read as something else, or not at all: a host can come as `x.com#y`,
 * `*.com` or `my_host`, and a file with a line that can't be read stops the next start.
 */
export function lineFor(host: string, port: number): string | null {
  const name = host.toLowerCase(), written = "allow " + keyOf(name, port);
  try {
    const { rules, defaultAction } = parse(written, "the new line"), [r] = rules, ip = A.parse(host);
    if (!r || rules.length > 1 || defaultAction !== null || r.port !== port) return null;
    if (!("range" in r.target)) return "host" in r.target && r.target.host === name ? written : null;
    const { base, bits } = r.target.range;
    return ip !== null && ip.zone === undefined && bits === ip.bytes.length * 8 && Buffer.compare(base, ip.bytes) === 0 ? written : null;
  } catch { return null; }
}
/** Appends a line to the project's rules file (D-047); never through a link, which a project could bring. */
async function appendRule(file: string, line: string): Promise<void> {
  mkdirSync(dirname(file), { recursive: true });
  await alone(dirname(file), () => {
    const text = exists(file) ? readText(file) : "";
    const fd = openSync(file, c.O_WRONLY | c.O_CREAT | c.O_APPEND | c.O_NOFOLLOW, 0o666);
    try { writeSync(fd, `${text !== "" && !text.endsWith("\n") ? "\n" : ""}${line}\n`); }
    finally { closeSync(fd); }
  });
}

/**
 * The method and where a request goes, for an event: CONNECT host:port or GET http://host:port. The path, the query and any user
 * part are left out, since a URL can carry a token.
 */
export function requestSummary(request: string): string {
  const [first = "", target] = P.strip(request.replace(/[\0-\x1f\x7f]/g, " ")).split(/ +/), method = first.slice(0, 20);
  if (target === undefined) return method;
  if (method === "CONNECT") return `${method} ${target.slice(target.lastIndexOf("@") + 1).slice(0, 200)}`;
  const u = Uri.parse(target);
  return u?.scheme && u.host !== null ? `${method} ${u.scheme}://${hostHeader(u)}` : method + NOT_ABSOLUTE;
}
const NOT_ABSOLUTE = " (a target that is not an absolute URL)";
/** The host and port that a refused request went to, for a summary; null when it names none. */
export function summaryHost(request: string): string | null {
  const r = requestSummary(request), at = r.indexOf(" ");
  return at < 0 || r.endsWith(NOT_ABSOLUTE) ? null : r.slice(at + 1).replace(/^.*?:\/\//, "").slice(0, SUMMARY_HOST_LENGTH) || null;
}

const oneLine = (e: Error): string => (P.isBlank(e.message) ? e.name : e.message).replace(/[\r\n]+/g, " ");
/** A 502 that says what failed, so that the client's error names it instead of an empty body. */
export function badGateway(target: string, e: Error): Buffer {
  const body = Buffer.from(`jharness egress proxy: cannot reach ${target}: ${oneLine(e)}\n`);
  return Buffer.concat([Buffer.from(`HTTP/1.1 502 Bad Gateway\r\n${DENIED}: upstream\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length:`
    + ` ${body.length}\r\nConnection: close\r\n\r\n`), body]);
}
async function respond(to: Conn, code: number, text: string, extra = ""): Promise<true> {
  await to.write(`HTTP/1.1 ${code} ${text}\r\n${extra}Content-Length: 0\r\nConnection: close\r\n\r\n`);
  return true;
}

/** What follows a request's head on the client's connection, and how much of it is still to come. */
export class Body {
  readonly #client: Pick<Conn, "read" | "end">;
  /**
   * The bytes that weren't read yet; Infinity when their number isn't known: of a chunked body, with a length that is refused, and after a CONNECT, whose
   * client may send the tunnel's first bytes without waiting for the answer.
   */
  #left = Infinity;
  /** @param head the request's, or null for one that can't be read */
  constructor(client: Pick<Conn, "read" | "end">, head: Head | null) {
    this.#client = client;
    if (head === null || head.start.startsWith("CONNECT ") || header(head.headers, "transfer-encoding") !== null) return;
    const lengths = head.headers.filter(([n]) => n.toLowerCase() === "content-length").map(([, v]) => contentLength(v));
    if (lengths.length === 0) this.#left = 0;
    else if (lengths.length === 1 && lengths[0]! >= 0) this.#left = lengths[0]!;
  }
  /** Gives the whole body to `write`; what was read counts as read, also when passing it on fails. */
  async relay(write: (b: Buffer) => Promise<void>, ms: number): Promise<void> {
    while (this.#left > 0) {
      const b = await this.#client.read(this.#left, ms).catch(e => { throw new ClientSide(BODY_STALLED, { cause: e }); });
      if (b === null) throw new ClientSide(BODY_SHORT);
      this.#left -= b.length;
      await write(b);
    }
  }
  /**
   * After the proxy's own answer, ends this side, so that the client sees the answer's end at once, and reads what the client still sends: closing a connection
   * with unread bytes, or before more arrive, resets it, and the client then often loses the answer. Bounded in time and bytes, so no client holds the
   * connection open.
   */
  async drain(ms: number): Promise<void> {
    const until = performance.now() + ms;
    this.#client.end();
    try {
      for (let left = Math.min(this.#left, DRAIN_BYTES); left > 0;) {
        const b = await this.#client.read(left, until - performance.now());
        if (b === null) return;
        left -= b.length;
      }
    } catch { /* the time is up, or the client went away: it had its answer */ }
  }
}
/** Copies until the end, then ends the other side, so that the peer sees it. */
async function pipe(from: Conn, to: Conn, write: (b: Buffer) => Promise<void>): Promise<void> {
  try { for (let b = await from.read(); b !== null; b = await from.read()) await write(b); }
  catch { /* either side closed */ }
  finally { to.end(); }
}
/** Reads what a client still sends after its request, which means nothing; says whether it ended its side, and not the connection. */
async function drained(client: Conn): Promise<boolean> {
  try {
    while (await client.read() !== null) { /* nothing to do with it */ }
    return !client.destroyed;
  } catch { return false; }
}
/**
 * Finds out whether a client that ended its side is gone, as one that was killed is, or waits for its answer: to a connection that no
 * one has any more, a second write fails. An interim answer in two parts is what every HTTP/1.1 client has to pass over.
 */
async function probe(client: Conn): Promise<void> {
  try {
    await client.write("HTTP/1.1 100 Continue\r\n");
    await sleep(SYSTEM, 50);
    await client.write("\r\n");
  } catch { client.destroy(); }
}
/** Ends a connection to a server that neither says nor takes anything for `ms`, once `start` was called or while `during` runs. */
class Idle {
  #ms: number;
  readonly #over: () => void;
  #cancel = (): void => {};
  #started = false;
  #ended = false;
  /** Whether bytes are on their way to the server, and to the client: then it is the client that is waited for. */
  #up = false;
  #down = false;
  constructor(ms: number, over: () => void) { this.#ms = ms; this.#over = over; }
  /** Counts from now on, or not at all. */
  #again(): void {
    this.#cancel();
    this.#cancel = (this.#started || this.#up) && !this.#down && !this.#ended ? SYSTEM.after(this.#ms, this.#over) : () => {};
  }
  start(ms = this.#ms): void { this.#ms = ms; this.#started = true; this.#again(); }
  end(): void { this.#ended = true; this.#again(); }
  async during(f: () => Promise<void>): Promise<void> {
    this.#up = true;
    this.#again();
    try { await f(); } finally { this.#up = false; this.#again(); }
  }
  async not(f: () => Promise<void>): Promise<void> {
    this.#down = true;
    this.#again();
    try { await f(); } finally { this.#down = false; this.#again(); }
  }
}

/** Waits until the socket is connected, for `ms` at most. */
function connected(s: Socket, conn: Conn, ms: number): Promise<void> {
  return new Promise((done, failed) => {
    const no = (e: unknown): void => { clearTimeout(t); failed(e); };
    const t = setTimeout(() => { no(new ConnError("Connect timed out", "timeout")); conn.destroy(); }, ms);
    s.once("connect", () => { clearTimeout(t); done(); });
    s.once("error", e => no(connError(e, "refused")));
    void conn.closed.then(() => no(new ConnError("Socket closed")));
  });
}
function listening(s: Server, listen: () => void): Promise<void> {
  return new Promise((done, failed) => {
    s.on("error", failed);
    s.once("listening", done);
    listen();
  });
}
