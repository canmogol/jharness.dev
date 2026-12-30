import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { EventBus, main, type Event } from "../../src/events/bus.ts";
import { client } from "../../src/net/httpclient.ts";
import { follow, WAITS } from "../../src/net/download.ts";
import * as M from "../../src/net/modelstore.ts";
import { parse } from "../../src/net/networkrules.ts";
import { temp } from "../support/help.ts";
import { until } from "../support/until.ts";
import { proxied } from "../support/proxied.ts";
import { later, closeAll } from "./help.ts";

afterEach(closeAll);

describe("ModelStoreTest", () => {
  const body = Buffer.from("laya weights, or a stand-in"), sha = createHash("sha256").update(body).digest("hex");
  let base: string, bus: EventBus, events: Event[], store: M.ModelStore;
  beforeEach(async () => {
    later(await proxied());
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(r) {
      const { pathname } = new URL(r.url);
      return pathname === "/file" ? new Response(body) : pathname === "/moved" ? new Response(null, { status: 302, headers: { Location: "/file" } }) : pathname === "/loop" ? new Response(null, { status: 302, headers: { Location: "/loop" } }) : new Response(null, { status: 404 });
    } });
    later(() => server.stop(true));
    base = "http://127.0.0.1:" + server.port;
    bus = new EventBus("s-models");
    events = [];
    bus.subscribe(e => events.push(e));
    store = new M.ModelStore(join(temp(), "models"));
  });
  const model = (path: string, sha256 = sha, bytes = body.length): M.LocalModel => ({ name: "test", file: "test.gguf", url: base + path, sha256, bytes, license: "MIT", source: base, description: "a test model" });
  const pull = (m: M.LocalModel, seen: number[] = []): Promise<string> => store.pull(m, client(), bus, main(0), n => seen.push(n));
  const nothingLeft = (): void => expect(existsSync(store.folder) ? readdirSync(store.folder) : []).toEqual([]);
  test("keepsAFileWhoseChecksumMatches", async () => {
    const m = model("/moved"), seen: number[] = [];
    expect(store.present(m)).toBe(false);
    expect(readFileSync(await pull(m, seen))).toEqual(body);
    expect(store.present(m)).toBe(true);
    expect(seen.at(-1)).toBe(body.length);
    expect(events.map(e => e.type)).toEqual(["model.download.started", "model.download.completed"]);
    expect(events.at(-1)!.body["sha256"]).toBe(sha);
    expect(store.remove(m, bus, main(0))).toBe(true);
    expect(store.present(m)).toBe(false);
    expect(events.at(-1)!.type).toBe("model.removed");
    expect(store.remove(m, bus, main(0))).toBe(false);
  });
  test("aWrongChecksumLeavesNothing", async () => {
    await expect(pull(model("/file", "0".repeat(64)))).rejects.toThrow("checksum is wrong");
    nothingLeft();
    expect(events.at(-1)!.type).toBe("model.download.failed");
  });
  test("aWrongSizeOrStatusLeavesNothing", async () => {
    await expect(pull(model("/file", sha, body.length + 10))).rejects.toThrow("stopped at");
    await expect(pull(model("/file", sha, body.length - 1))).rejects.toThrow("larger than");
    await expect(pull(model("/missing"))).rejects.toThrow("HTTP 404");
    await expect(pull(model("/loop"))).rejects.toThrow("more than 5 redirects");
    nothingLeft();
  });
  test("a download is the user's alone while it comes, follows five redirects, and waits a minute at most for more", async () => {
    let asked = 0, mode = 0;
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(r) {
      if (new URL(r.url).pathname !== "/slow") { asked++; return new Response(null, { status: 302, headers: { Location: "/again" } }); }
      return new Response(new ReadableStream({ async start(c) {
        c.enqueue(body.subarray(0, 5));
        await until("the file", () => existsSync(store.folder) && readdirSync(store.folder).length === 1);
        mode = statSync(join(store.folder, readdirSync(store.folder)[0]!)).mode & 0o777;
        c.enqueue(body.subarray(5));
        c.close();
      } }));
    } });
    later(() => server.stop(true));
    base = "http://127.0.0.1:" + server.port;
    await pull(model("/slow"));
    expect(mode).toBe(0o600);
    store.remove(model("/slow"), bus, main(0));
    await expect(pull(model("/loop"))).rejects.toThrow("more than 5 redirects");
    expect(asked).toBe(6);
    expect(WAITS).toEqual({ head: 30_000, more: 60_000 });
  });
  test("a server that stalls is left, before its answer and in the middle of the file", async () => {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 0, fetch: r => new URL(r.url).pathname === "/head" ? new Promise<Response>(() => {})
      : new Response(new ReadableStream({ start(c) { c.enqueue(body.subarray(0, 5)); } })) });
    later(() => server.stop(true));
    base = "http://127.0.0.1:" + server.port;
    store = new M.ModelStore(store.folder, { head: 300, more: 300 });
    await expect(pull(model("/head"))).rejects.toThrow("request timed out");
    await expect(pull(model("/body"))).rejects.toThrow(`the download stopped at 5 of ${body.length} bytes: nothing came for 0.3 seconds`);
    nothingLeft();
  });
  test("anHttpsDownloadNeverRedirectsToHttp", () => {
    const hf = "https://huggingface.co/x/resolve/r/f.gguf";
    expect(follow(hf, "https://us.aws.cdn.hf.co/f")).toBe("https://us.aws.cdn.hf.co/f");
    expect(follow(hf, "/other")).toBe("https://huggingface.co/other");
    expect(() => follow(hf, "http://us.aws.cdn.hf.co/f")).toThrow("refused a redirect");
  });
  test("namesTheRulesADownloadNeeds", () => {
    for (const [rules, missing] of [["default ask\n", M.HOSTS], ["allow huggingface.co\n", ["*.hf.co"]], ["allow huggingface.co\nallow *.hf.co\n", []], ["deny huggingface.co\ndeny *.hf.co\n", M.HOSTS]] as const) expect(M.missingRules(parse(rules, "r"))).toEqual([...missing]);
  });
  test("layaIsPinned", () => {
    expect(M.LAYA.url).toContain("/resolve/845f314dd047fc2444a5289a4d50c1e1d59e27e1/");
    expect(M.LAYA.sha256).toHaveLength(64);
    expect(M.sizeText(M.LAYA)).toBe("449 MB");
    expect(M.MODELS).toEqual([M.LAYA, M.WHISPER_BASE_EN]);
  });
  test("whisperIsPinned", () => {
    expect(M.WHISPER_BASE_EN).toMatchObject({ name: "whisper-base-en", sha256: "a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002", bytes: 147_964_211, license: "MIT" });
    expect(M.WHISPER_BASE_EN.url).toStartWith("https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/");
  });
});
