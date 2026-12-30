// How a release is fetched (spec 218): which addresses are asked, what a redirect may lead to, and how much is taken.
import { afterEach, describe, expect, test } from "bun:test";
import { openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { EventBus, main, type Event } from "../../src/events/bus.ts";
import { EgressProxy } from "../../src/net/egressproxy.ts";
import { client, stopProxy, useProxy, type HttpClient } from "../../src/net/httpclient.ts";
import { decide, parse } from "../../src/net/networkrules.ts";
import { literal } from "../../src/net/address.ts";
import { Refused } from "../../src/net/release.ts";
import * as F from "../../src/net/releasefetch.ts";
import { temp } from "../support/help.ts";
import { sha256, signed, signer } from "../support/signedrelease.ts";
import { closeAll, later } from "./help.ts";

afterEach(closeAll);
const BY = signer(), KEYS = [BY.key], NAME = "jharness-linux-amd64.tar.gz", ARCHIVE = Buffer.from("an archive"), FILE = { sha256: sha256(ARCHIVE), bytes: ARCHIVE.length };
const TEXT = JSON.stringify({ name: "jharness", version: "0.0.8", channel: "stable", files: { [NAME]: FILE } });
const LATEST = "https://github.com/canmogol/jharness.dev/releases/latest/download/", V8 = "https://github.com/canmogol/jharness.dev/releases/download/v0.0.8/",
  ASSETS = "https://release-assets.githubusercontent.com/x/";
type Answer = Uint8Array | string | number | { readonly to: string };
/** A client that has these answers, and notes what it was asked. */
function answering(answers: Readonly<Record<string, Answer>>): { asked: string[]; client: HttpClient } {
  const asked: string[] = [];
  return { asked, client: { send: async ({ url }) => {
    asked.push(url);
    const a = answers[url] ?? 404, bytes = Buffer.from(typeof a === "string" || a instanceof Uint8Array ? a as string : "");
    const [status, headers] = typeof a === "number" ? [a, []] : typeof a === "object" && "to" in a ? [302, [["location", a.to] as const]] : [200, []];
    return { status, headers, body: { close() {}, async *[Symbol.asyncIterator]() { for (let at = 0; at < bytes.length; at += 50) yield bytes.subarray(at, at + 50); } } as never };
  } } };
}
const good = (base: string): Record<string, Answer> => ({ [base + "release.json"]: TEXT, [base + "release.json.sig"]: signed(TEXT, BY), [base + NAME]: ARCHIVE });
const manifest = (c: HttpClient, wanted: string | null = null): ReturnType<typeof F.manifest> => F.manifest(c, F.GITHUB, KEYS, wanted);
const why = async (p: Promise<unknown>): Promise<string> => { const e = await p.then(() => null, (x: unknown) => x); expect(e).toBeInstanceOf(Error); return (e as Error).message; };

describe("ReleaseFetchTest", () => {
  test("asksForTheNewestOrTheOneNamedAndFollowsToTheAssets", async () => {
    const newest = answering({ [LATEST + "release.json"]: { to: V8 + "release.json" }, [V8 + "release.json"]: { to: ASSETS + "1" }, [ASSETS + "1"]: TEXT, [LATEST + "release.json.sig"]: signed(TEXT, BY) });
    expect(await manifest(newest.client)).toMatchObject({ release: { version: "0.0.8" }, key: BY.key });
    expect(newest.asked).toEqual([LATEST + "release.json", V8 + "release.json", ASSETS + "1", LATEST + "release.json.sig"]);
    const named = answering(good(V8));
    expect((await manifest(named.client, "0.0.8")).release.version).toBe("0.0.8");
    expect(named.asked).toEqual([V8 + "release.json", V8 + "release.json.sig"]);
  });
  test("aRedirectToAnotherServerIsRefusedBeforeItIsAsked", async () => {
    for (const to of ["https://evil.example/x", "http://github.com/x", "http://release-assets.githubusercontent.com/x", "https://github.com:8443/x", "https://github.com.evil.example/", "https://github.com@evil.example/", "https://evil.example\\@github.com/", "https://api.github.com/x",
      "https://github.com./x", "https://127.0.0.1/x", "//evil.example/x", "ftp://github.com/x", "file:///etc/passwd", "https:github.com"]) {
      const c = answering({ ...good(LATEST), [LATEST + "release.json"]: { to } });
      await why(manifest(c.client));
      expect(c.asked.filter(u => u !== LATEST + "release.json"), to).toEqual([]);
    }
    const c = answering({ ...good(LATEST), [LATEST + "release.json"]: { to: "https://evil.example/x" } });
    expect(await why(manifest(c.client))).toBe("refused a redirect to https://evil.example: a release comes from https://github.com and https://release-assets.githubusercontent.com alone");
    for (const to of ["HTTPS://GitHub.COM/ok", "https://github.com:443/ok"]) expect((await manifest(answering({ ...good(LATEST), [LATEST + "release.json"]: { to }, [to]: TEXT }).client)).release.version).toBe("0.0.8");
  });
  test("noMoreIsTakenThanTheTwoSmallFilesMayHave", async () => {
    const big = TEXT + " ".repeat(65_536 - TEXT.length), of = (text: string, sig: Uint8Array = signed(text, BY)): HttpClient => answering({ [LATEST + "release.json"]: text, [LATEST + "release.json.sig"]: sig }).client;
    expect((await manifest(of(big))).release.version).toBe("0.0.8");
    expect(await why(manifest(of(big + " ")))).toBe("the download is larger than 65536 bytes");
    expect(await why(manifest(of(TEXT, Buffer.concat([signed(TEXT, BY), Buffer.from("x")]))))).toBe("the download is larger than 64 bytes");
    expect(await why(manifest(of(TEXT, signed(TEXT, BY).subarray(1))))).toBe("release.json.sig has 63 bytes and not 64");
  });
  test("aReleaseWithoutThemSaysSo", async () => {
    expect(await why(manifest(answering({}).client))).toBe("the newest release isn't signed: it has no release.json (0.0.7 and earlier have none)");
    expect(await why(manifest(answering({}).client, "0.0.7"))).toBe("there is no release 0.0.7, or it isn't signed: it has no release.json (0.0.7 and earlier have none)");
    expect(await why(manifest(answering({ [LATEST + "release.json"]: TEXT }).client))).toBe("the release isn't signed: it has no release.json.sig");
    expect(await why(manifest(answering({ [LATEST + "release.json"]: 503 }).client))).toBe("HTTP 503 from github.com");
    expect(await why(manifest(answering({ [LATEST + "release.json"]: 403 }).client))).toBe("HTTP 403 from github.com");
  });
  test("theSignatureIsCheckedBeforeTheText", async () => {
    const c = answering({ [LATEST + "release.json"]: "{not json", [LATEST + "release.json.sig"]: signed(TEXT, BY) });
    expect(await why(manifest(c.client))).toContain("the signature of release.json isn't by a key");
  });
  test("anArchiveOfTheVersionIsTakenWhenItsSizeAndChecksumFit", async () => {
    const at = join(temp(), "a"), get = (a: Answer, file = FILE): Promise<void> => F.archive(answering({ [V8 + NAME]: a }).client, F.GITHUB, "0.0.8", NAME, file, openSync(at, "w"), () => {});
    await get(ARCHIVE);
    expect(readFileSync(at)).toEqual(ARCHIVE);
    expect(await why(get("an archivE"))).toStartWith("the checksum of jharness-linux-amd64.tar.gz is wrong: SHA-256 ");
    await expect(get("an archivE")).rejects.toBeInstanceOf(Refused);
    expect(await why(get("an archive!"))).toBe("the download is larger than 10 bytes");
    expect(await why(get("an archiv"))).toBe("the download stopped at 9 of 10 bytes");
    expect(await why(get({ to: "https://evil.example/x" }))).toStartWith("refused a redirect to https://evil.example");
  });

  test("theProxyLetsTheTwoServersThroughAndNoOther", () => {
    const users = parse("default allow\nallow evil.example\nallow 140.82.121.3", "u"), ip = literal("140.82.121.3"), may = (host: string, port = 443, rules = users): string => decide(F.rulesFor(F.GITHUB, rules), host, port, ip).action;
    expect([may("github.com"), may("release-assets.githubusercontent.com")]).toEqual(["allow", "allow"]);
    for (const [host, port] of [["evil.example", 443], ["api.github.com", 443], ["github.com", 80], ["github.com", 22], ["x.release-assets.githubusercontent.com", 443]] as const) expect(may(host, port), host + port).toBe("deny");
    expect(decide(F.rulesFor(F.GITHUB, parse("deny *.com", "u")), "github.com", 443, ip).reason).toBe("deny *.com (u:1)");
    for (const line of ["deny github.com", "deny github.com:443", "deny *.com", "deny 140.82.0.0/16"]) expect(may("github.com", 443, parse(line, "u")), line).toBe("deny");
    expect(may("github.com", 443, parse("default deny", "u")), "what a default says is of hosts that no rule names").toBe("allow");
  });
  test("aRequestGoesThroughTheProxyWhichSaysWhatADenyLineRefused", async () => {
    using server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: r => { const { pathname: p } = new URL(r.url);
      return p === "/latest/download/release.json" ? new Response(TEXT) : p.endsWith(".sig") ? new Response(new Uint8Array(signed(TEXT, BY))) : new Response(null, { status: 404 }); } });
    const base = `http://127.0.0.1:${server.port}`, source = { base, servers: [base] }, events: Event[] = [];
    const through = async (rules: string): Promise<string> => {
      const bus = new EventBus("s-update");
      events.length = 0;
      bus.subscribe(e => events.push(e));
      const proxy = await EgressProxy.start({ rules: () => F.rulesFor(source, parse(rules, "u")), prompter: null, bus, origin: () => main(0), projectRules: "/nonexistent" });
      useProxy(proxy.address, proxy.credentials);
      later(async () => { stopProxy(proxy.address); await proxy.close(); });
      return F.manifest(client(), source, KEYS, null).then(r => r.release.version, (e: Error) => e.message);
    };
    expect(await through("")).toBe("0.0.8");
    expect(events.map(e => e.type)).toEqual(["network.allowed", "network.allowed"]);
    expect(await through("deny 127.0.0.1")).toStartWith("HTTP 403 from 127.0.0.1");
    expect(events.map(e => [e.type, e.body["reason"]])).toEqual([["network.blocked", "built-in deny of internal addresses (127.0.0.1)"]]);
  });
});
