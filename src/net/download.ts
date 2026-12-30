// Downloads of files that are checked afterwards: the local models and JHarness's own releases. Through the session's proxy, with redirects, and without
// waiting for ever for a server that says nothing.
import { read as readUri, resolve, text } from "../config/uri.ts";
import { SYSTEM } from "../events/clock.ts";
import { header } from "./conn.ts";
import { HttpException, type Body, type HttpClient } from "./httpclient.ts";

const MAX_REDIRECTS = 5;
/** How long a server may take to begin its answer, and then, unlike in the original, to send more of it, in milliseconds. */
export const WAITS = { head: 30_000, more: 60_000 };
export interface Limits {
  /** The most bytes that are taken. */
  readonly most: number;
  /** Whether it must be that many. */
  readonly whole: boolean;
  readonly waits: typeof WAITS;
  readonly signal?: AbortSignal | undefined;
  /** Throws for an address that may not be asked, the first or a redirect's. */
  readonly allowed?: (url: string) => void;
}

/** Downloads what is at an address; `to` gets each piece, and how many bytes came with it. */
export async function fetched(client: HttpClient, url: string, limits: Limits, to: (b: Buffer, soFar: number) => void): Promise<void> {
  const { most, whole, waits: { more }, signal } = limits, wait = new Waiting(signal);
  let written = 0;
  const stopped = (): string => `the download stopped at ${written}${whole ? " of " + most : ""} bytes`, patience = (): void =>
    wait.atMost(more, `${stopped()}: nothing came for ${more / 1000} seconds`);
  try {
    const body = await open(client, url, limits, wait);
    patience();
    for await (const b of body) {
      written += b.length;
      if (written > most) throw new Error(`the download is larger than ${most} bytes`);
      to(b, written);
      patience();
    }
  } finally { wait.over(); }
  if (whole && written !== most) throw new Error(stopped());
}

/** Cuts a request off when the user gives it up, or when its server says nothing for too long. */
class Waiting {
  readonly #cut = new AbortController();
  readonly signal: AbortSignal;
  #cancel = (): void => {};
  constructor(readonly user: AbortSignal | undefined) { this.signal = user ? AbortSignal.any([user, this.#cut.signal]) : this.#cut.signal; }
  /** From now on; what was waited for before has come. */
  atMost(ms: number, message: string): void {
    this.#cancel();
    this.#cancel = SYSTEM.after(ms, () => this.#cut.abort(new Error(message)));
  }
  over(): void { this.#cancel(); }
}
/** GETs an address, following redirects. */
async function open(client: HttpClient, from: string, { waits: { head }, allowed }: Limits, wait: Waiting): Promise<Body> {
  let url = from;
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    const { host } = readUri(url);
    allowed?.(url);
    let r;
    wait.atMost(head, "request timed out");
    try { r = await client.send({ method: "GET", url, headers: [["User-Agent", "jharness"]] }, wait.signal); }
    catch (e) {
      if (wait.user?.aborted) throw new Error("interrupted");
      throw new Error(`cannot reach ${host}: ${(e as Error).message || (e as Error).name}`, { cause: e });
    }
    if (r.status === 200) return r.body;
    r.body.close();
    if (![301, 302, 303, 307, 308].includes(r.status))
      throw new HttpException(`HTTP ${r.status} from ${host}${r.status === 403 && !allowed ? " (if the proxy refused it, allow the host in ~/.jharness/network.rules)"
        : ""}`, r.status);
    const to = header(r.headers, "location");
    if (to === null) throw new Error("a redirect without a Location");
    url = follow(url, to);
  }
  throw new Error(`more than ${MAX_REDIRECTS} redirects`);
}
/** A redirect's target; an https download never moves to another scheme. */
export function follow(from: string, location: string): string {
  const old = readUri(from), next = resolve(old, readUri(location));
  if (old.scheme?.toLowerCase() === "https" && next.scheme?.toLowerCase() !== "https") throw new Error("refused a redirect from https to " + next.scheme);
  return text(next);
}
