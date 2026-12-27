import { expect } from "bun:test";
import { readdirSync } from "node:fs";
import type { Fields } from "../../src/events/json.ts";
import { parse, write } from "../../src/events/json.ts";
import { at, forgeRepo, type Forge, type ForgeRepo, type Proposal } from "../../src/net/forge.ts";
import { ForgeClient, type Asked } from "../../src/net/forgeclient.ts";
import { HttpException, type HttpClient } from "../../src/net/httpclient.ts";
import * as Contracts from "../support/contracts.ts";
import { JsonSchema } from "../support/jsonschema.ts";
import { proxied } from "../support/proxied.ts";
import { later, listen, requestOf } from "./help.ts";

export interface Seen { readonly method: string; readonly path: string; readonly query: string | null; readonly headers: Map<string, string>; readonly body: string }
/** A stand-in for a git host's API on this machine, which records each request and gives a set answer. */
export class FakeForge {
  readonly seen: Seen[] = [];
  /** The API addresses that requests were meant for. */
  readonly routed: string[] = [];
  /** The answer to a path that has none of its own. */
  status = 201;
  answer = "{}";
  readonly #byPath = new Map<string, { status: number; body: string }>();
  readonly #headers = new Map<string, string>();
  /** Milliseconds between each byte of an answer, and which paths it is for. */
  trickle = 0;
  slow: (path: string) => boolean = () => true;
  port = 0;
  #open: () => number = () => 0;
  /** The connections still open. */
  get open(): number { return this.#open(); }
  static async start(): Promise<FakeForge> {
    const f = new FakeForge();
    later(await proxied());
    const { port, clients } = await listen(async c => {
      const { head, body } = await requestOf(c), [line = "", ...rest] = head.trimEnd().split("\r\n"), [method = "", target = ""] = line.split(" "), [path = "", query] = target.split("?");
      f.seen.push({ method, path, query: query ?? null, body, headers: new Map(rest.map(h => [h.slice(0, h.indexOf(":")).toLowerCase(), h.slice(h.indexOf(":") + 1).trim()])) });
      const a = f.#byPath.get(target) ?? f.#byPath.get(path) ?? { status: f.status, body: f.answer }, bytes = Buffer.from(a.body);
      c.send(`HTTP/1.1 ${a.status} X\r\nContent-Type: application/json; charset=utf-8\r\n${f.#headers.get(path) ?? ""}Content-Length: ${bytes.length}\r\n\r\n`);
      if (f.trickle > 0 && f.slow(path)) for (const b of bytes) { if (c.socket.destroyed) return; c.send(Uint8Array.of(b)); await Bun.sleep(f.trickle); }
      else c.send(bytes);
      c.socket.end();
    });
    f.port = port;
    f.#open = () => clients.filter(c => !c.socket.destroyed).length;
    return f;
  }
  get base(): string { return "http://127.0.0.1:" + this.port; }
  /** A path, with its query or without, answers so. */
  on(path: string, status: number, body: string): void { this.#byPath.set(path, { status, body }); }
  header(path: string, line: string): void { this.#headers.set(path, line + "\r\n"); }
  /** Answers with a contract's own fixture. */
  fixture(path: string, forge: string, operation: string, index: number): void {
    const { status, body } = fixture(forge, operation, index);
    this.on(path, status, body);
  }
  /** Sends to this server in place of the adapter's API, keeping the API's path. */
  client(more: { maxBytes?: number; client?: () => HttpClient; path?: boolean } = {}): ForgeClient {
    return new ForgeClient({ ...more, route: api => { this.routed.push(api); return this.base + (more.path === false ? "" : new URL(api).pathname.replace(/^\/$/, "")); } });
  }
  only(path: string): Seen {
    const s = this.seen.filter(x => x.path === path);
    expect(s, path).toHaveLength(1);
    return s[0]!;
  }
}

export const contract = (forge: string): Fields => Contracts.json("forges", forge, "contract.json");
export const contracts = (): string[] => readdirSync(Contracts.path("forges")).sort();
const file = (forge: string, name: string): string => write(Contracts.json("forges", forge, name));
/** An answer's text, checked against the contract's schema for its status when it is JSON and there is one. */
export function answer(forge: string, operation: string, status: number, body: string): string {
  const c = contract(forge), pointer = at(c, "operations", operation, "responses", String(status));
  let v: unknown;
  try { v = parse(body); } catch { return body; }
  if (typeof pointer === "string") new JsonSchema(c).require(pointer, v, `the fake ${forge}'s ${status}`);
  return body;
}
export const bodyOf = (forge: string, fx: unknown): string => typeof at(fx, "file") === "string" ? file(forge, at(fx, "file") as string) : write(at(fx, "body"));
export function fixture(forge: string, operation: string, index: number): { status: number; body: string } {
  const fx = at(contract(forge), "operations", operation, "fixtures", index), status = at(fx, "status") as number;
  return { status, body: answer(forge, operation, status, bodyOf(forge, fx)) };
}
/** A fixture's body to change and send. */
export const parsed = (forge: string, operation: string, index: number): any => JSON.parse(fixture(forge, operation, index).body);
export const fromFile = (forge: string, name: string): any => JSON.parse(file(forge, name));

export const TOKEN = "tok-sEcReT-123", SOURCE = 'the token in FORGE_TOKEN (git.credentials key "forge")';
export const REPOS = {
  github: forgeRepo("github.com", ["octocat", "Hello-World"]), ghes: forgeRepo("ghe.example.com", ["octocat", "Hello-World"]), gitlab: forgeRepo("gitlab.example.com", ["my-group", "my-project"]),
  gitea: forgeRepo("gitea.example.com", ["octo", "demo"]), codeberg: forgeRepo("codeberg.org", ["octo", "demo"]), cloud: forgeRepo("bitbucket.org", ["octo-workspace", "hello-world"]),
  dc: forgeRepo("bitbucket.example.com", ["PRJ", "my-repo"]),
};
export const asked = (forge: Forge, repo: ForgeRepo, more: Partial<Asked> = {}): Asked => ({ forge, repo, token: TOKEN, source: SOURCE, timeout: 10_000, ...more });
export const proposal = (more: Partial<Proposal> = {}): Proposal => ({ title: "Move the docs", body: "Why", base: "main", head: "docs-move", draft: false, ...more });
/** The HttpException that a call must end in. */
export async function refusal(call: () => Promise<unknown>): Promise<HttpException> {
  try { await call(); }
  catch (e) { if (e instanceof HttpException) return e; throw e; }
  throw new Error("nothing was refused");
}
/** A field by its JSON pointer. */
export const pick = (v: unknown, pointer: string): unknown => at(v, ...pointer.split("/").slice(1).map(p => /^\d+$/.test(p) ? Number(p) : p));
