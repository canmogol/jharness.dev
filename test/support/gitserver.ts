import { copyFileSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import type { IncomingMessage, ServerResponse } from "node:http";
import { EventBus, type Event } from "../../src/events/bus.ts";
import { selfBridgeCommand } from "../../src/process/bridge.ts";
import type { ChildSandbox } from "../../src/process/childsandbox.ts";
import { basic, type GitOperations } from "../../src/process/gitoperations.ts";
import type { Policy } from "../../src/process/policy.ts";
import { boxOf, GIT, gitIn, HOST_ENV, repository, sh, type Setup } from "./git.ts";
import { dir, file, temp } from "./help.ts";
import { host, LINUX, sandbox } from "./sandbox.ts";
import { TestProxy } from "./testproxy.ts";

export const HOST = "git.test", TOKEN = "ghp_test_token_0123456789";

/**
 * Spec 017: an HTTPS git server (git http-backend as a CGI) for git.test, with a self-signed certificate, behind the test proxy, which lets git.test
 * through. Pushes need an Authorization with TOKEN, or with their repository's own token.
 */
export class GitServer {
  readonly events: Event[] = [];
  readonly bus = new EventBus("s-gitnet");
  readonly root: string;
  readonly ws: string;
  readonly authorizations: string[] = [];
  /** Spec 134: every request as "PATH AUTHORIZATION", the second part "-" when none was sent. */
  readonly requests: string[] = [];
  /** Spec 134: the token a push to a repository path (such as /a/x.git) needs. */
  readonly repoTokens = new Map<string, string>();
  /** Spec 134: path prefixes answered with a redirect to another path, such as /moved/ to /b/. */
  readonly redirects = new Map<string, string>();
  /** When set, every request fails with this text, which git prints as `remote:` lines. */
  failure: string | null = null;
  /** Runs before a request is answered. */
  beforeAnswer: () => void | Promise<void> = () => {};
  proxy!: TestProxy;
  sandbox!: ChildSandbox;
  #server!: Server;
  #ca = "";
  private constructor(tmp: string) {
    this.root = dir(tmp, "srv");
    this.ws = dir(tmp, "ws");
    this.bus.subscribe(e => { this.events.push(e); });
  }

  static async open(): Promise<GitServer> {
    const tmp = temp(), s = new GitServer(tmp), seed = repository(tmp + "/seed"), net = temp();
    file(seed + "/README.md", "seed\n");
    sh(seed, "add", ".");
    sh(seed, "commit", "-q", "-m", "seed");
    // Spec 134: owner/repository paths for per-owner and per-repository tokens.
    for (const r of ["repo.git", "a/x.git", "a/y.git", "b/x.git"]) {
      const at = dir(s.root, r);
      sh(at, "init", "-q", "--bare", "-b", "main");
      sh(at, "config", "http.receivepack", "true");
      sh(seed, "push", "-q", at, "main");
    }
    await host(tmp, "/usr/bin/openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", tmp + "/key.pem", "-out", tmp + "/ca.pem", "-days", "2",
      "-subj", "/CN=" + HOST, "-addext", "subjectAltName=DNS:" + HOST);
    // Next to the proxy socket, which the sandbox binds read-only; a bubblewrap child doesn't see the host's /tmp (spec 101).
    copyFileSync(tmp + "/ca.pem", s.#ca = net + "/ca.pem");
    s.#server = createServer({ key: readFileSync(tmp + "/key.pem"), cert: readFileSync(tmp + "/ca.pem") },
      (q, a) => { s.#cgi(q, a).catch(() => a.destroy()); });
    await new Promise<void>(done => { s.#server.listen({ host: "127.0.0.1", port: 0 }, done); });
    s.proxy = await TestProxy.open(await boxOf(s.ws), net, s.bus);
    s.proxy.allow(s.hostKey);
    s.sandbox = s.proxy.sandbox;
    return s;
  }
  close(): void { void this.proxy.close(); this.#server.close(); }

  get port(): number { return (this.#server.address() as AddressInfo).port; }
  /** The host key for git.credentials: host and port. */
  get hostKey(): string { return `${HOST}:${this.port}`; }
  url(path = "repo.git"): string { return `https://${this.hostKey}/${path}`; }
  /** The requests whose path starts with the prefix, such as /a/x.git/. */
  requestsTo(prefix: string): string[] { return this.requests.filter(r => r.startsWith(prefix)); }
  log(): string { return sh(this.root + "/repo.git", "log", "--oneline", "main"); }
  /** What makes git trust the certificate. */
  get trusts(): readonly [string, string] { return ["http.sslCAInfo", this.#ca]; }
  /** A sandbox for another policy that leads to the same proxy. */
  async boxFor(p: Policy): Promise<ChildSandbox> { return (await sandbox(p)).withProxy(this.sandbox.route()!, LINUX ? selfBridgeCommand() : []); }
  /** Git operations through the proxy that trust the certificate, by default with the server's token. */
  ops(at = this.ws, o: Setup = {}): Promise<GitOperations> {
    return gitIn(at, { sandbox: this.sandbox, events: this.events, tokens: { [this.hostKey]: TOKEN }, extraConfig: [["http.sslCAInfo", this.#ca]], ...o });
  }

  async #cgi(q: IncomingMessage, a: ServerResponse): Promise<void> {
    const auth = q.headers.authorization, [path = "", query = ""] = q.url!.split("?");
    if (auth !== undefined) this.authorizations.push(auth);
    this.requests.push(`${path} ${auth ?? "-"}`);
    await this.beforeAnswer();
    const body: Buffer[] = [];
    for await (const b of q) body.push(b as Buffer);
    if (this.failure !== null) return void a.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" }).end(this.failure);
    for (const [from, to] of this.redirects) if (path.startsWith(from)) return void a.writeHead(302, { Location: `https://${this.hostKey}${to}${path.slice(from.length)}${query && "?" + query}` }).end();
    const push = path.endsWith("/git-receive-pack") || query === "service=git-receive-pack",
      needed = this.repoTokens.get(path.slice(0, path.indexOf(".git/") + 4)) ?? TOKEN;
    if (push && auth !== "Basic " + basic(needed)) return void a.writeHead(401, { "WWW-Authenticate": "Basic realm=\"git\"" }).end();
    const input = Buffer.concat(body), head = (name: string): string => String(q.headers[name] ?? "");
    const p = Bun.spawn([GIT.path, "http-backend"], {
      stdin: input, stdout: "pipe", stderr: "ignore",
      env: {
        ...HOST_ENV, GIT_PROJECT_ROOT: this.root, GIT_HTTP_EXPORT_ALL: "1", REQUEST_METHOD: q.method!, PATH_INFO: path, QUERY_STRING: query,
          CONTENT_LENGTH: String(input.length), REMOTE_USER: "test",
        REMOTE_ADDR: "127.0.0.1", CONTENT_TYPE: head("content-type"), HTTP_CONTENT_ENCODING: head("content-encoding"), GIT_PROTOCOL: head("git-protocol"),
      },
    });
    const out = Buffer.from(await new Response(p.stdout).arrayBuffer()), split = out.indexOf("\r\n\r\n");
    let status = 200;
    for (const line of out.toString("latin1", 0, split).split("\r\n")) {
      const colon = line.indexOf(":"), k = line.slice(0, colon), v = line.slice(colon + 1).trim();
      if (k === "Status") status = Number.parseInt(v, 10); else a.setHeader(k, v);
    }
    a.writeHead(status).end(out.subarray(split + 4));
  }
}
