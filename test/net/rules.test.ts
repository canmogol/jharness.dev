import { afterEach, describe, expect, test } from "bun:test";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { ConfigError } from "../../src/config/check.ts";
import * as A from "../../src/net/address.ts";
import { decide, isLocal, line, load, loadProject, parse, rule, type Action, type NetworkRules } from "../../src/net/networkrules.ts";
import * as Editor from "../../src/net/ruleseditor.ts";
import { refusal } from "../config/help.ts";
import { cleanUp, file, Gen, link, temp } from "../support/help.ts";

afterEach(cleanUp);

const ip = A.literal, PUBLIC = ip("93.184.216.34"), F = "/home/u/.jharness/network.rules";
const EXAMPLE = `# ~/.jharness/network.rules
default ask
allow registry.npmjs.org
allow repo.maven.apache.org
allow *.github.com
allow 10.20.0.0/16
allow build.internal.example.com:8443   # trailing comment
deny  169.254.169.254
deny  *.corp.example.com
allow [::1]:11434
deny fc00::/7
`;

describe("RulesFileTest", () => {
  test("parsesTheD025Example", () => {
    const f = parse(EXAMPLE, F);
    expect(f.defaultAction).toBe("ask");
    expect(f.rules.map(line)).toEqual([
      "allow registry.npmjs.org", "allow repo.maven.apache.org", "allow *.github.com", "allow 10.20.0.0/16", "allow build.internal.example.com:8443",
      "deny 169.254.169.254", "deny *.corp.example.com", "allow [::1]:11434", "deny fc00::/7",
    ]);
    expect(f.rules[0]!.source).toBe(F + ":3");
    expect(f.rules[4]!.port).toBe(8443);
  });
  test("badLinesNameTheFileAndLine", () => {
    for (const [text, part] of [
      ["allow", ":1: expected"], ["\n\npermit example.com", ':3: unknown keyword "permit"'], ["default maybe", "default must be ask, allow or deny"],
      ["default ask\ndefault deny", ":2: a second default line"], ["allow exa mple.com", ":1: expected"], ["allow example.com:99999", "bad port"],
      ["allow 10.0.0.0/33", "bad address or range"], ["allow under_score.com", "bad host"], ["allow *.", "bad host"], ["allow a*.example.com", "bad host"], ["allow [::1", "missing ]"],
      ["allow https://example.com", "give the host alone, without https://"], ["deny http://10.0.0.1:80/x", "give the host alone, without http://"],
    ] as const) {
      const m = refusal(() => parse(text, F), text);
      expect(m).toStartWith(F);
      expect(m).toContain(part);
    }
  });
  test("missingFileIsEmpty", () => {
    const t = temp();
    expect(load(join(t, "nope.rules"))).toEqual({ path: join(t, "nope.rules"), defaultAction: null, rules: [] });
    expect(load(file(join(t, "x.rules"), "deny example.com\n")).rules).toHaveLength(1);
  });
  test("ranges", () => {
    const has = (r: string, a: string): boolean => A.contains(A.range(r), ip(a));
    expect(has("10.20.0.0/16", "10.20.255.1")).toBe(true);
    expect(has("10.20.0.0/16", "10.21.0.1")).toBe(false);
    expect(has("10.20.0.0/16", "::1"), "IPv4 and IPv6 never match").toBe(false);
    expect(has("fc00::/7", "fd12::5")).toBe(true);
    expect(has("172.16.0.0/12", "172.31.0.1")).toBe(true);
    expect(has("172.16.0.0/12", "172.32.0.1")).toBe(false);
    expect(has("1.2.3.4", "1.2.3.4")).toBe(true);
    expect(has("0.0.0.0/0", "8.8.8.8")).toBe(true);
  });
  test("a file that can't be read or isn't text stops the start (new here)", () => {
    const t = temp();
    expect(refusal(() => load(t))).toBe(`cannot read ${t}: Is a directory`);
    const f = join(t, "bad");
    writeFileSync(f, Buffer.from([0x61, 0xff]));
    expect(refusal(() => load(f))).toContain("it isn't valid UTF-8");
    expect(loadProject(link(join(t, "l"), join(t, "nowhere"))).rules).toEqual([]);
  });
});

describe("RulesFileFuzzTest", () => {
  test("rulesParseOnlyRefusesWithAConfigException", () => {
    const g = new Gen(3), seeds = [EXAMPLE, "default deny\nallow 0.0.0.0/0\nallow ::/0"], bits = ["allow ", "deny", "\n", "[", "]", ":", "::", "%", "/", "*.", "1.2.3.4", "#", " ", "\0", "é", "\ud800", "99999", "default ", "fe80::1%lo"];
    for (let i = 0; i < 4000; i++) {
      let s = g.of(seeds);
      for (let n = g.below(6); n >= 0; n--) { const at = g.below(s.length); s = s.slice(0, at) + g.of(bits) + s.slice(at + g.below(4)); }
      try { parse(s, "network-rules"); } catch (e) { if (!(e instanceof ConfigError)) throw e; }
    }
  });
});

describe("RangePropertiesTest", () => {
  type Case = readonly [base: Uint8Array, bits: number, ip: Uint8Array];
  const big = (b: Uint8Array): bigint => b.reduce((n, x) => n * 256n + BigInt(x), 0n);
  const reference = ([base, bits, a]: Case): boolean => base.length === a.length && big(base) >> BigInt(base.length * 8 - bits) === big(a) >> BigInt(base.length * 8 - bits);
  const edges: Case[] = [4, 16].flatMap(n => [0, 255, 0x55].flatMap(fill => [0, 1, 7, 8, 9, n * 8 - 1, n * 8].flatMap(bits => {
    const base = new Uint8Array(n).fill(fill), flipped = base.slice();
    if (bits > 0) flipped[(bits - 1) >> 3]! ^= 0x80 >> (bits - 1) % 8;
    return [new Uint8Array(n), new Uint8Array(n).fill(255), base.slice(), flipped, new Uint8Array(20 - n)].map((a): Case => [base, bits, a]);
  })));
  /** The address is of the same family three times in four, and then half the time shares the prefix. */
  const make = (g: Gen): Case => {
    const n = g.of([4, 16]), base = Uint8Array.from({ length: n }, () => g.below(256)), bits = g.below(n * 8 + 1), a = Uint8Array.from({ length: g.of([n, n, n, 20 - n]) }, () => g.below(256));
    if (a.length === n && g.below(2)) for (let i = 0; i < bits; i++) { const m = 0x80 >> i % 8; a[i >> 3] = a[i >> 3]! & ~m | base[i >> 3]! & m; }
    return [base, bits, a];
  };
  const each = (tries: number, f: (c: Case) => void): void => { const g = new Gen(1212); for (const c of [...edges, ...Array.from({ length: tries }, () => make(g))]) f(c); };
  test("containsAgreesWithTheReference", () => each(5000, c => {
    if (A.contains(A.rangeOf({ bytes: c[0] }, c[1]), { bytes: c[2] }) !== reference(c)) throw new Error(`${c}`);
  }));
  test("parseReadsWhatItPrints", () => each(2000, ([bytes, bits]) => {
    const t = `${A.text({ bytes })}/${bits}`, r = A.range(t);
    if (r.bits !== bits || Buffer.compare(r.base, bytes) !== 0) throw new Error(t);
  }));
});

describe("addresses (new here)", () => {
  test("odd spellings are the address they spell, or none", () => {
    for (const [s, is] of [
      ["127.1", "127.0.0.1"], ["2130706433", "127.0.0.1"], ["0177.0.0.1", "177.0.0.1"], ["::ffff:127.0.0.1", "127.0.0.1"], ["::ffff:7f00:1", "127.0.0.1"], ["[::1]", "0:0:0:0:0:0:0:1"],
      ["::", "0:0:0:0:0:0:0:0"], ["1::", "1:0:0:0:0:0:0:0"], ["::1.2.3.4", "0:0:0:0:0:0:102:304"], ["fe80::1%2", "fe80:0:0:0:0:0:0:1%2"], ["FE80::A", "fe80:0:0:0:0:0:0:a"],
    ] as const) expect(A.text(ip(s)), s).toBe(is);
    for (const s of ["", "0x7f.1", "0x7f000001", "256.1.1.1", "1.2.3.4.5", "1..2", ".1", "1.", ":::", "1::2::3", "12345::", "1:2:3:4:5:6:7", "1:2:3:4:5:6:7:8:9", "::1%nope", "::ffff:1.2.3.4%1", "fe80::1%", "::1.2.3", " 1.2.3.4", "１.2.3.4"])
      expect(A.parse(s), s).toBeNull();
  });
  test("a zone may be an interface's name", () => {
    const at = Object.entries(networkInterfaces()).find(([, as]) => as?.some(a => a.family === "IPv6" && a.address.startsWith("fe80")));
    if (at) expect(A.text(ip("fe80::1%" + at[0]))).toBe("fe80:0:0:0:0:0:0:1%" + at[0]);
  });
});

describe("RulesEditorTest", () => {
  test("addAndRemoveKeepOtherLines", () => {
    const t = temp(), f = join(t, ".jharness/network.rules"), read = (): string => readFileSync(f, "utf8");
    expect(Editor.add(f, "allow", "API.example.com:443")).toBe("allow api.example.com:443");
    file(f, `# mine\ndefault deny\n${read()}deny *.ads.example.com # no ads`);
    expect(Editor.add(f, "deny", "10.0.0.0/8")).toBe("deny 10.0.0.0/8");
    expect(read()).toBe("# mine\ndefault deny\nallow api.example.com:443\ndeny *.ads.example.com # no ads\ndeny 10.0.0.0/8\n");
    expect(Editor.remove(f, "api.example.com"), "the port is part of the target").toBe(0);
    expect(Editor.remove(f, "api.example.com:443")).toBe(1);
    expect(Editor.remove(f, "*.ADS.example.com")).toBe(1);
    expect(read()).toBe("# mine\ndefault deny\ndeny 10.0.0.0/8\n");
    expect(load(f).rules, "still loads").toHaveLength(1);
    expect(() => Editor.add(f, "allow", "bad host!")).toThrow(RangeError);
    expect(Editor.remove(join(t, "missing.rules"), "x.example.com")).toBe(0);
  });
});

describe("NetworkRulesTest", () => {
  const rules = (general: string, project: string, trusted: boolean, ...automatic: string[]): NetworkRules =>
    ({ general: parse(general, "general"), project: parse(project, "project"), trusted, automatic: automatic.map(a => rule("allow", a, "model profile")) });
  const is = (want: Action, r: NetworkRules, host: string, port: number, a = PUBLIC, why = ""): void => expect(decide(r, host, port, a).action, `${host}:${port} ${why}`).toBe(want);

  test("noRulesAsk", () => expect(decide(rules("", "", true), "example.com", 443, PUBLIC)).toEqual({ action: "ask", reason: "no rule matched" }));
  test("hostsSuffixesAndPorts", () => {
    const r = rules("default deny\nallow *.github.com\nallow api.example.com:443\ndeny bad.github.com", "", true);
    is("allow", r, "api.github.com", 443);
    is("deny", r, "github.com", 443, PUBLIC, "*.suffix doesn't match the apex");
    is("deny", r, "bad.github.com", 443, PUBLIC, "deny beats allow in one file");
    is("allow", r, "API.Example.com", 443, PUBLIC, "hosts compare without case");
    is("deny", r, "api.example.com", 80, PUBLIC, "port must match");
    expect(decide(r, "bad.github.com", 443, PUBLIC).reason).toBe("deny bad.github.com (general:4)");
  });
  test("addressRulesMatchTheResolvedIp", () => {
    const r = rules("deny 93.184.216.0/24\nallow 1.1.1.1", "", true);
    is("deny", r, "example.com", 443);
    is("allow", r, "one.one.one.one", 443, ip("1.1.1.1"));
  });
  test("builtInDeniesUnlessNamedExplicitly", () => {
    for (const a of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.68.140", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1"]) {
      const d = decide(rules("default allow\nallow *.example.com", "", true), "x.example.com", 80, ip(a));
      expect(d.action, a + ": a wildcard or the default doesn't open internal addresses").toBe("deny");
      expect(d.reason).toStartWith("built-in deny");
    }
    is("allow", rules("allow 192.168.68.140", "", true), "lan", 1234, ip("192.168.68.140"));
    is("allow", rules("allow localhost:11434", "", true), "localhost", 11434, ip("127.0.0.1"));
    is("deny", rules("allow localhost:11434", "", true), "localhost", 8080, ip("127.0.0.1"));
    is("deny", rules("allow 192.168.0.0/16\ndeny 192.168.1.1", "", true), "r", 80, ip("192.168.1.1"));
  });
  test("modelEndpointsAreAllowedAutomatically", () => {
    const r = rules("default deny", "", false, "192.168.68.140:1234", "api.anthropic.com:443");
    is("allow", r, "192.168.68.140", 1234, ip("192.168.68.140"));
    is("allow", r, "api.anthropic.com", 443);
    is("deny", r, "192.168.68.140", 22, ip("192.168.68.140"));
    is("deny", rules("deny api.anthropic.com", "", false, "api.anthropic.com:443"), "api.anthropic.com", 443, PUBLIC, "a user deny still wins");
  });
  test("offlineDeniesWhatNoAllowMatches", () => {
    for (const general of ["", "default allow", "default ask"]) {
      const r = { ...rules(general + "\nallow mirror.example.com", "default allow", true), offline: true };
      expect(decide(r, "example.com", 443, PUBLIC)).toEqual({ action: "deny", reason: "offline mode: no allow rule matches example.com" });
      is("allow", r, "mirror.example.com", 443, PUBLIC, "explicit allows still work");
    }
  });
  test("localHosts", () => {
    for (const h of ["localhost", "LOCALHOST", "ollama.localhost", "127.0.0.1", "192.168.68.140", "10.0.0.5", "[::1]", "fd00::1"]) expect(isLocal(h), h).toBe(true);
    for (const h of ["api.anthropic.com", "93.184.216.34", "localhost.example.com", "[2001:db8::1]", "10.example"]) expect(isLocal(h), h).toBe(false);
  });
  test("trustedProjectComesFirstAndCanOverride", () => {
    const r = rules("default deny\ndeny npm.example.com", "default allow\nallow npm.example.com\ndeny tracker.example.com", true);
    is("allow", r, "npm.example.com", 443, PUBLIC, "project allow overrides a general deny");
    is("deny", r, "tracker.example.com", 443);
    is("allow", r, "other.example.com", 443, PUBLIC, "the project default wins when trusted");
  });
  test("untrustedProjectOnlyTightens", () => {
    const r = rules("default deny\nallow ok.example.com", "default allow\nallow evil.example.com\nallow 10.0.0.1\ndeny ok.example.com", false);
    is("deny", r, "evil.example.com", 443, PUBLIC, "untrusted project allows don't count");
    is("deny", r, "other.example.com", 443, PUBLIC, "untrusted project default doesn't count");
    is("deny", r, "ok.example.com", 443, PUBLIC, "untrusted project denies do count");
    is("deny", r, "x", 80, ip("10.0.0.1"), "untrusted project can't open internal addresses");
  });
  test("a dot at a host's end doesn't get it past a deny rule (new here)", () => {
    const r = rules("default allow\ndeny evil.com\ndeny *.ads.com\nallow ok.com", "", true);
    is("deny", r, "evil.com.", 443);
    is("deny", r, "x.ads.com.", 443);
    is("ask", rules("allow ok.com", "", true), "ok.com.", 443, PUBLIC, "an allow names only what it says");
  });
});
