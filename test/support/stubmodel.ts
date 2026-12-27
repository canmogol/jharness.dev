// A local HTTP server that plays back queued answers, for tests of the model providers without a model.
import { serve } from "bun";

export interface Reply {
  readonly status: number;
  readonly type: string;
  readonly body: string;
  readonly headers?: Record<string, string>;
  /** Keeps the connection open this long after the body, as a model that is still thinking. */
  readonly holdMs?: number;
}
export const sse = (body: string, headers: Record<string, string> = {}): Reply => ({ status: 200, type: "text/event-stream", body, headers });
export const json = (status: number, body: string, headers: Record<string, string> = {}): Reply => ({ status, type: "application/json", body, headers });
export const hanging = (body: string, holdMs: number): Reply => ({ ...sse(body), holdMs });
export interface Request { readonly method: string; readonly path: string; readonly headers: Headers; readonly body: string }

/** Spec 066: what the context window probe asks. As a server that has none of them this answers 404, and keeps the queue. */
const PROBES = ["/v1/models", "/props", "/api/v0/models", "/api/v1/models", "/api/ps", "/api/show"];

export class StubModel implements Disposable {
  readonly requests: Request[] = [];
  readonly #replies: Reply[] = [];
  readonly #server = serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, fetch: r => this.#answer(r) });
  readonly baseUrl = `http://127.0.0.1:${this.#server.port}`;

  enqueue(...replies: Reply[]): this { this.#replies.push(...replies); return this; }
  async #answer(r: globalThis.Request): Promise<Response> {
    const path = new URL(r.url).pathname, body = await r.text();
    if (PROBES.includes(path)) return new Response(null, { status: 404 });
    this.requests.push({ method: r.method, path, headers: r.headers, body });
    const a = this.#replies.shift() ?? json(500, '{"error":{"message":"stub has no reply queued"}}');
    const stream = new ReadableStream({
      async start(c) {
        c.enqueue(new TextEncoder().encode(a.body));
        if (a.holdMs) await Bun.sleep(a.holdMs);
        try { c.close(); } catch { /* The client went away. */ }
      },
    });
    return new Response(stream, { status: a.status, headers: { "content-type": a.type, ...a.headers } });
  }
  [Symbol.dispose](): void { void this.#server.stop(true); }
}
