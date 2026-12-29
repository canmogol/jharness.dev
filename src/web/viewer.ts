// The browser view (spec 048, D-083): the page and the event stream as Server-Sent Events, on 127.0.0.1 only. Every request needs a
// random token, a Host of this address and port, and, when the browser sends one, an Origin of the same.
//
// Spec 097 (D-130): with a Control there are two tokens. The watch token serves the page read-only. The control token serves it
// with controls, and the page sends POST /control/... with that token in a header, a JSON body and a matching Origin; a page on
// another site can send none of these. Without a Control only GET is served.
//
// Spec 100 (D-133): with a Remote the viewer still listens on 127.0.0.1 only, and Tailscale Serve brings other devices to it. It
// also answers the remote host names (Tailscale keeps the browser's Host and Origin) at their https origin. A one-time pairing
// code gives a browser a cookie that opens the control page without a token in the address; control requests still need the header
// token, which the page carries.
import { SYSTEM, type HostClock } from "../events/clock.ts";
import { parseObject, utf8, write, type Fields } from "../events/json.ts";
import { Refused, type Control } from "./control.ts";
import type { EventFeed } from "./eventfeed.ts";
import { FILES, REOPEN_JS, REOPEN_PAGE } from "./page.ts";
import { newToken, Pairing, same } from "./pairing.ts";
import { Watcher } from "./watcher.ts";

/** Most browsers watching at once. */
export const MAX_CLIENTS = 8;
/** Spec 145: where the page posts recorded audio, as application/octet-stream with ?id=&seq=. */
const DICTATION_CHUNK = "/control/dictation/chunk";
const CONTROL_STATE = "/control/state";
/** Spec 097: what the control link may post. */
const CONTROL_POSTS: ReadonlySet<string> =
  new Set(["/control/send", "/control/stop", "/control/answer", "/control/mode", "/control/act", "/control/dictation", DICTATION_CHUNK]);
/** Spec 145: the largest audio chunk: 3 seconds of 16 kHz mono 16-bit (the page sends one a second). */
export const MAX_CHUNK = 96 * 1024;
/** The largest control request body. */
export const MAX_BODY = 64 * 1024;
/** The header that carries the control token on control requests. */
const TOKEN_HEADER = "X-JHarness-Token";

export const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; "
  + "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const HEADERS: Record<string, string> = {
  "Content-Security-Policy": CSP,
  // Spec 145: the microphone for this origin only (browser dictation); nothing else the page doesn't use.
  "Permissions-Policy": "camera=(), geolocation=(), microphone=(self), payment=(), usb=()",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cache-Control": "no-store",
};
const TEXT = "text/plain; charset=utf-8", JSON_TYPE = "application/json; charset=utf-8";
const send = (status: number, type: string, body: string): Response => new Response(utf8(body), { status, headers: { ...HEADERS, "Content-Type": type } });
const reply = (status: number, message: string): Response => send(status, JSON_TYPE, write({ ok: status === 200, message }));

/** Spec 100: how other devices reach the viewer through Tailscale Serve. */
export interface Remote {
  /** The host names the viewer answers besides 127.0.0.1, lower case; at least one. */
  readonly hosts: readonly string[];
  /** The path Tailscale serves it at, such as /my-website; Tailscale strips it, so it only shapes the addresses printed and the cookie's path. */
  readonly path: string;
}
export interface Options {
  /** What the control link may do (spec 097); without it the viewer is read-only. */
  readonly control?: Control | undefined;
  readonly remote?: Remote | undefined;
  readonly clock?: HostClock;
}
/** What a request is judged by. */
export interface Asked {
  readonly method: string;
  readonly host: string | null;
  readonly origin?: string | null;
  /** Path and query, as sent. */
  readonly uri: string;
  readonly token?: string | null;
  readonly type?: string | null;
  readonly cookie?: string | null;
}

/** The path of an address without its query, percent signs decoded. */
function pathOf(uri: string): string {
  const p = uri.replace(/[?#][^]*$/, "");
  try { return decodeURIComponent(p); } catch { return p; }
}
/** A parameter as it is written, or null. */
export function query(uri: string, name: string): string | null {
  for (const kv of (/\?([^#]*)/.exec(uri)?.[1] ?? "").split("&")) if (kv.startsWith(name + "=")) return kv.slice(name.length + 1);
  return null;
}
/** The host name of a Host header, lower case, without the port. */
export function hostName(host: string | null): string {
  const h = (host ?? "").toLowerCase(), colon = h.lastIndexOf(":");
  return colon > 0 && h.indexOf("]") < colon ? h.slice(0, colon) : h;
}
/** At most `max` bytes of the body, or null when there are more. */
async function body(req: globalThis.Request, max: number): Promise<Buffer | null> {
  const parts: Uint8Array[] = [];
  let n = 0;
  for await (const b of (req.body ?? []) as AsyncIterable<Uint8Array>) {
    n += b.length;
    if (n > max) return null;
    parts.push(b);
  }
  return Buffer.concat(parts);
}
function text(args: Fields, key: string): string {
  const v = args[key];
  if (typeof v !== "string") throw Refused.bad(`"${key}" must be text`);
  return v;
}

export class SessionViewer {
  readonly port: number;
  /** The watch token: read-only. */
  readonly token = newToken();
  readonly controlToken: string | null;
  readonly remote: Remote | null;
  readonly pairing: Pairing;
  readonly #server: Bun.Server<undefined>;
  readonly #feed: EventFeed;
  readonly #control: Control | null;
  readonly #clock: HostClock;
  readonly #watchers = new Set<Watcher>();

  /** @param port 0 for any free port; an error with the code EADDRINUSE when it is taken */
  constructor(feed: EventFeed, port: number, { control, remote, clock = SYSTEM }: Options = {}) {
    if (remote?.hosts.length === 0) throw new RangeError("no host names");
    this.#feed = feed;
    this.#control = control ?? null;
    this.#clock = clock;
    this.remote = remote ?? null;
    this.controlToken = control ? newToken() : null;
    // The listening socket that the architecture test allows here (D-083); it binds to the loopback address only.
    this.#server = Bun.serve({
      hostname: "127.0.0.1", port, idleTimeout: 30, development: false,
      fetch: req => this.#handle(req),
      // Never an error's text: the page isn't its reader.
      error: () => send(500, TEXT, "500 internal error"),
    });
    this.port = this.#server.port!;
    this.pairing = new Pairing("jharness-" + this.port, clock);
  }

  /** The viewers connected to the event stream now. */
  get viewers(): number { return this.#watchers.size; }
  get #local(): string { return `http://127.0.0.1:${this.port}/`; }
  /** The remote address on the first host, with a '/' at its end so that the page's relative addresses resolve. */
  get #far(): string | null { return this.remote && `https://${this.remote.hosts[0]}${this.remote.path}/`; }
  /** The address to open, with the watch token. */
  get url(): string { return `${this.#local}?t=${this.token}`; }
  /** Spec 097: the address with the control token, or null for a read-only viewer. */
  get controlUrl(): string | null { return this.controlToken && `${this.#local}?t=${this.controlToken}`; }
  /** Spec 100: the remote addresses, or null without a Remote (or a Control). */
  get remoteUrl(): string | null { return this.#far && `${this.#far}?t=${this.token}`; }
  get remoteControlUrl(): string | null { return this.#far && this.controlToken && `${this.#far}?t=${this.controlToken}`; }

  /** Spec 100: a new pairing code, such as K7QM-2XPA. It works once, for ten minutes, and five wrong tries void it. */
  newPairingCode(): string {
    if (this.controlToken === null) throw new Error("a read-only viewer has no pairing");
    return this.pairing.newCode();
  }
  /** Spec 100: the address that pairs a browser with `code`: remote when there is a Remote. */
  pairUrl(code: string): string { return `${this.#far ?? this.#local}pair?c=${code}`; }

  #hostOk(host: string): boolean {
    if (host === "127.0.0.1:" + this.port || host === "localhost:" + this.port) return true;
    // Spec 100: Tailscale Serve keeps the browser's Host: the name, with :443 or no port.
    const h = host.toLowerCase();
    return this.remote?.hosts.some(n => h === n || h === n + ":443") ?? false;
  }
  #originOk(origin: string): boolean {
    if (origin === "http://127.0.0.1:" + this.port || origin === "http://localhost:" + this.port) return true;
    const o = origin.toLowerCase();
    return this.remote?.hosts.some(n => o === "https://" + n || o === `https://${n}:443`) ?? false;
  }

  /** Why a request is refused, its status first, or null. */
  refused({ method, host, origin = null, uri, token = null, type = null, cookie = null }: Asked): string | null {
    const post = method === "POST" && this.#control !== null;
    if (method !== "GET" && !post) return this.#control === null ? "405 only GET: the viewer is read-only" : "405 only GET and POST";
    if (host === null || !this.#hostOk(host)) return "403 wrong Host";
    if (origin !== null && !this.#originOk(origin)) return "403 wrong Origin";
    const path = pathOf(uri);
    if (path.startsWith("/control/")) {
      // Spec 097: the control token in a header, which a page on another site can't send without the browser asking this server
      // first (and it answers no such question); a POST also needs the Origin that browsers send with it.
      if (this.#control === null) return "404 not found";
      if (!same(this.controlToken, token)) return "403 missing or wrong control token";
      if (post ? !CONTROL_POSTS.has(path) : path !== CONTROL_STATE) return post || CONTROL_POSTS.has(path) ? "405 not here" : "404 not found";
      if (!post) return null;
      if (origin === null) return "403 missing Origin";
      const sent = (type ?? "").toLowerCase();
      if (path === DICTATION_CHUNK) return sent.startsWith("application/octet-stream") ? null : "415 send the audio as application/octet-stream";
      return sent.startsWith("application/json") ? null : "415 send JSON";
    }
    if (post) return "405 only GET here";
    // Spec 100: the pairing code is its own check, made in #pair.
    if (path === "/pair") return this.controlToken === null ? "404 not found" : null;
    if (path === REOPEN_JS) return null;
    const t = query(uri, "t");
    // Spec 100: a paired browser's cookie stands for the control token on GET; it never authorises a control request.
    if (!same(this.token, t) && !same(this.controlToken, t) && !(t === null && this.controlToken !== null && this.pairing.knows(cookie)))
      return "403 missing or wrong token";
    return path === "/events" || FILES.has(path) ? null : "404 not found";
  }

  #handle(req: globalThis.Request): Response | Promise<Response> {
    const h = req.headers, uri = req.url.replace(/^[a-z]+:\/\/[^/]*/i, ""), path = pathOf(uri), cookie = h.get("Cookie");
    const refused = this.refused({ method: req.method, host: h.get("Host"), origin: h.get("Origin"), uri, token: h.get(TOKEN_HEADER), type: h.get("Content-Type"), cookie });
    // Spec 186: no token in the address, as after a reload of a page that dropped it; still a 403, with a page that reopens with
    // the token this tab kept, or says which link to open.
    if (refused?.startsWith("403 missing") && path === "/" && query(uri, "t") === null) return send(403, REOPEN_PAGE.type, REOPEN_PAGE.text);
    if (refused !== null) return send(Number(refused.slice(0, 3)), TEXT, refused);
    if (path === "/events") return this.#events(req);
    if (path.startsWith("/control/")) return this.#act(req, path, uri);
    if (path === "/pair") return this.#pair(uri, h.get("Host"));
    const file = FILES.get(path)!;
    if (path !== "/") return send(200, file.type, file.text);
    // The page's script and stylesheet need the token too (spec 050); it is base64url, safe in an attribute. Spec 097: the page
    // keeps the token it was opened with, and shows controls only for the control token or (spec 100) in a paired browser.
    const t = query(uri, "t"), ctl = same(this.controlToken, t) || t === null && this.controlToken !== null && this.pairing.knows(cookie);
    return send(200, file.type, file.text.replaceAll("__TOKEN__", ctl ? this.controlToken! : this.token).replaceAll("__CONTROL__", ctl ? "1" : ""));
  }

  /** GET /pair?c=CODE: with the right code, a cookie that opens the control page and a redirect to it. */
  #pair(uri: string, host: string | null): Response {
    const { cookie, voided } = this.pairing.redeem(query(uri, "c") ?? ""), name = hostName(host);
    this.#control?.paired?.(name, cookie !== null, voided);
    if (cookie === null) return send(403, TEXT, "403 This pairing code is wrong, used or expired. Type /view in the terminal for a new one.");
    const far = this.remote?.hosts.includes(name) ? this.remote : null;
    return new Response(null, { status: 303, headers: {
      ...HEADERS,
      "Set-Cookie": `${this.pairing.cookieName}=${cookie}; Path=${far ? far.path + "/" : "/"}; Max-Age=86400; HttpOnly; SameSite=Strict${far ? "; Secure" : ""}`,
      // Relative, so it lands on the page at the path Tailscale serves it under.
      Location: "./",
    } });
  }

  /** Spec 097: a control request, already checked by `refused`. */
  async #act(req: globalThis.Request, path: string, uri: string): Promise<Response> {
    const c = this.#control!;
    if (path === CONTROL_STATE) return send(200, JSON_TYPE, await c.state());
    try {
      if (path === DICTATION_CHUNK) {
        const id = query(uri, "id"), seq = query(uri, "seq");
        if (id === null || !/^[A-Za-z0-9_-]{1,64}$/.test(id) || seq === null || !/^\d{1,6}$/.test(seq)) return reply(400, "A chunk needs its recording's id and a sequence number.");
        const pcm = await body(req, MAX_CHUNK);
        if (pcm === null) return reply(413, `An audio chunk is larger than ${MAX_CHUNK / 1024} KiB.`);
        if (!c.dictationChunk) throw new Refused(404, "dictation isn't available here");
        return send(200, JSON_TYPE, await c.dictationChunk(id, Number(seq), pcm));
      }
      const raw = await body(req, MAX_BODY);
      if (raw === null) return reply(413, `The request is larger than ${MAX_BODY / 1024} KiB.`);
      let args: Fields;
      try { args = parseObject(raw.toString("utf8")); } catch { return reply(400, "The request is not a JSON object."); }
      if (path === "/control/dictation") {
        const op = text(args, "op"), id = args["id"], reason = args["reason"];
        if (!c.dictation) throw new Refused(404, "dictation isn't available here");
        return send(200, JSON_TYPE, await c.dictation(op, typeof id === "string" ? id : null, typeof reason === "string" ? reason : null));
      }
      return reply(200, await this.#said(c, path, args));
    } catch (e) {
      if (e instanceof Refused) return reply(e.status, e.message);
      throw e;
    }
  }
  #said(c: Control, path: string, args: Fields): string | Promise<string> {
    switch (path) {
      case "/control/send": return c.send(text(args, "text"));
      case "/control/stop": return c.stop();
      case "/control/answer": {
        const id = args["id"];
        if (typeof id !== "number" || !(Math.abs(id) <= 2 ** 63)) throw Refused.bad('"id" must be a question\'s number');
        return c.answer(Math.trunc(id), text(args, "choice"));
      }
      case "/control/act": {
        const action = text(args, "action");
        if (!c.act) throw Refused.bad("unknown action " + action);
        return c.act(action, args);
      }
      default: return c.mode(text(args, "mode"));
    }
  }

  #events(req: globalThis.Request): Response {
    if (this.#watchers.size >= MAX_CLIENTS) return send(503, TEXT, `503 at most ${MAX_CLIENTS} viewers at once`);
    const w: Watcher = new Watcher(this.#feed, this.#clock, () => {
      this.#watchers.delete(w);
      // What a browser that stopped reading was sent still waits for it; this ends the connection.
      this.#server.timeout(req, 1);
    });
    this.#watchers.add(w);
    // A quiet stream isn't an idle connection; the pings find the ones that are gone.
    this.#server.timeout(req, 0);
    return new Response(w.stream, { headers: { ...HEADERS, "Content-Type": "text/event-stream; charset=utf-8" } });
  }

  async close(): Promise<void> {
    for (const w of [...this.#watchers]) w.close();
    await this.#server.stop(true);
  }
}
