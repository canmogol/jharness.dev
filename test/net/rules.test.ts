import { afterEach, describe, expect, test } from "bun:test";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { ConfigError } from "../../src/config/check.ts";
import * as A from "../../src/net/address.ts";
import { decide, isLocal, line, load, loadProject, MAX_PROJECT_CHARS, parse, rule, type Action, type NetworkRules } from "../../src/net/networkrules.ts";
import * as Editor from "../../src/net/ruleseditor.ts";
import { refusal } from "../config/help.ts";
import { cleanUp, dir, file, Gen, link, temp } from "../support/help.ts";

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
  test("a port is a whole number from 1 to 65535, and stands behind a colon", () => {
    for (const port of [1, 80, 65535]) for (const target of ["a.com", "10.0.0.0/8", "[::1]"]) expect(rule("allow", `${target}:${port}`, "f"), target).toMatchObject({ port });
    // One that was read as 0 would stand for every port.
    for (const port of ["0", "00000", "65536", "99999", "1e3", "0x50", "+80", "80.0", "-1", ""])
      for (const target of ["a.com", "10.0.0.0/8", "[::1]"]) expect(() => rule("allow", `${target}:${port}`, "f"), `${target}:${port}`).toThrow(`bad port in ${target}:${port}`);
    for (const rest of ["443", "x", " :443"]) expect(() => rule("allow", `[::1]${rest}`, "f"), rest).toThrow(`expected :port after ] in [::1]${rest}`);
  });
  test("a line is written as it is read, a range of IPv4 without brackets", () => {
    for (const l of ["allow 10.0.0.0/8:80", "deny 1.2.3.4:443", "allow [fc00::/7]:80", "deny ::1", "allow *.a.com:8080"]) expect(line(parse(l, F).rules[0]!)).toBe(l);
  });
  test("a project's file may be as long as the limit, and no longer", () => {
    const f = join(temp(), "network.rules"), of = (n: number): string => { writeFileSync(f, "deny a.com\n".padEnd(n, "#")); return f; };
    expect(loadProject(of(MAX_PROJECT_CHARS)).rules).toHaveLength(1);
    expect(refusal(() => loadProject(of(MAX_PROJECT_CHARS + 1)))).toBe(f + ": is larger than 128 KB");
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
  test("a part that is one too large, a group too many or half a bracket spells none", () => {
    for (const [s, is] of [["1.2.3.255", "1.2.3.255"], ["1.2.65535", "1.2.255.255"], ["1.16777215", "1.255.255.255"], ["4294967295", "255.255.255.255"], ["1:2:3:4:5:6:1.2.3.4", "1:2:3:4:5:6:102:304"]] as const)
      expect(A.text(ip(s)), s).toBe(is);
    for (const s of ["1.2.3.256", "1.2.65536", "1.16777216", "4294967296", ":1:2:3:4:5:6:7:8", "1:2:3:4:5:6:7:8:", "1::2:3:4:5:6:7:8:9", "1:2:3:4::5:6:7:8", "1:2:3:4:5:6:7:1.2.3.4",
      "1::2:3:4:5:6:7:1.2.3.4", "[::1", "1::1]"]) expect(A.parse(s), s).toBeNull();
    expect(() => ip("nope")).toThrow(new RangeError("Invalid IP address literal: nope"));
  });
  test("a range's length is digits, and never left out", () => {
    // Read as a number, an empty one would be 0, and the range every address.
    for (const bits of ["", "x", "1e1", "+8", "-1", " 8", "0008"]) for (const base of ["10.0.0.0", "fc00::"])
      expect(() => A.range(`${base}/${bits}`), `${base}/${bits}`).toThrow(new RangeError("bad prefix length " + bits));
  });
  test("a zone that is a number is one of 31 bits", () => {
    expect(A.text(ip("fe80::1%2147483647"))).toBe("fe80:0:0:0:0:0:0:1%2147483647");
    for (const zone of ["2147483648", "0x2", "1e1", " 2", "-1"]) expect(A.parse("fe80::1%" + zone), zone).toBeNull();
  });
  test("a zone that is a name is an interface's that has such an address", async () => {
    // In a process of its own, as it puts other interfaces in the place of this machine's.
    const four = { family: "IPv4", address: "10.0.0.2" }, six = (...all: string[]): object[] => all.map(address => ({ family: "IPv6", address }));
    const links = { eth0: [four, ...six("fe80::2%eth0", "2001:db8::1")], lo: [four, ...six("::1")], old: six("fec0::1"), v4: [four] };
    const code = `const os = require("node:os"); os.networkInterfaces = () => (${JSON.stringify(links)}); require("node:module").syncBuiltinESMExports?.();
      const { parse } = await import(${JSON.stringify(join(import.meta.dir, "../../src/net/address.ts"))});
      console.log(JSON.stringify(["fe80::1", "fec0::1", "::1", "fe00::1"].map(a => ${JSON.stringify([...Object.keys(links), "none"])}.filter(z => parse(a + "%" + z)?.zone === z))));`;
    const p = Bun.spawn([process.execPath, "-e", code], { env: { PATH: process.env["PATH"]! }, stdout: "pipe", stderr: "pipe" });
    expect(await new Response(p.stdout).text() || await new Response(p.stderr).text()).toBe('[["eth0"],["old"],["eth0","lo","old"],["eth0","lo","old"]]\n');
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
    expect(existsSync(join(t, "missing.rules")), "what removes nothing writes nothing").toBe(false);
  });
  test("a line that isn't an allow or a deny of one thing stays, whatever is removed", () => {
    const other = "default deny\npermit a.com\nallow a.com b.com\nallow bad_host\nallow\n", f = file(join(temp(), "x.rules"), other + "allow a.com\n");
    expect(Editor.remove(f, "a.com")).toBe(1);
    expect(Editor.remove(f, "deny")).toBe(0);
    expect(readFileSync(f, "utf8")).toBe(other);
  });
  test("a file that can't be read is left as it is, and its reason told", () => {
    const f = join(temp(), "x.rules"), bytes = Buffer.from([0x23, 0xff, 0x0a]);
    writeFileSync(f, bytes);
    for (const change of [() => Editor.add(f, "deny", "a.com"), () => Editor.remove(f, "a.com")]) expect(change).toThrow("it isn't valid UTF-8");
    expect(readFileSync(f).equals(bytes)).toBe(true);
  });
  test("a project's rules aren't written through a link, its folder's neither", () => {
    const t = temp(), real = file(join(t, "a/.jharness/network.rules"), ""), linked = link(join(dir(t, "b/.jharness"), "network.rules"), real);
    link(join(dir(t, "c"), ".jharness"), join(t, "a/.jharness"));
    expect(() => Editor.refuseLink(real)).not.toThrow();
    expect(() => Editor.refuseLink(join(t, "b/.jharness/none"))).not.toThrow();
    expect(() => Editor.refuseLink(linked)).toThrow(new Error(linked + " is a link; JHarness doesn't write through it"));
    expect(() => Editor.refuseLink(join(t, "c/.jharness/network.rules"))).toThrow(new Error(join(t, "c/.jharness") + " is a link; JHarness doesn't write through it"));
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
    // What stands in one bracket only is no address, and nothing is cut off it to make one.
    for (const h of ["[127.0.0.12", "127.0.0.1]", "x127.0.0.1]", "[localhostx", "xlocalhost]"]) expect(isLocal(h), h).toBe(false);
  });
  test("trustedProjectComesFirstAndCanOverride", () => {
    const r = rules("default deny\ndeny npm.example.com", "default allow\nallow npm.example.com\ndeny tracker.example.com", true);
    is("allow", r, "npm.example.com", 443, PUBLIC, "project allow overrides a general deny");
    is("deny", r, "tracker.example.com", 443);
    is("allow", r, "other.example.com", 443, PUBLIC, "the project default wins when trusted");
  });
  test("a project's wildcards count as its other lines do, and open no internal address", () => {
    const lines = "deny *.ads.com\nallow *.lan.example.com", inside = ip("10.0.0.1");
    for (const trusted of [true, false]) is("deny", rules("default allow", lines, trusted), "x.ads.com", 443, PUBLIC, `trusted: ${trusted}`);
    is("allow", rules("default deny", lines, true), "a.lan.example.com", 443);
    is("deny", rules("default deny", lines, false), "a.lan.example.com", 443);
    is("deny", rules("default allow", lines, true), "a.lan.example.com", 443, inside, "a wildcard doesn't name an internal address");
    is("allow", rules("default deny", lines + "\nallow a.lan.example.com", true), "a.lan.example.com", 443, inside, "its exact name does");
  });
  test("the default of a project that isn't trusted counts when it is the stricter one, and only then", () => {
    const by = (users: string, own: string, stricterDefault = true): string => {
      const d = decide({ ...rules(users && "default " + users, own && "default " + own, false), stricterDefault }, "example.com", 443, PUBLIC);
      return `${d.action} ${/ \((\w+)\)$/.exec(d.reason)?.[1] ?? ""}`.trim();
    };
    expect(["", "allow", "ask", "deny"].map(users => ["", "allow", "ask", "deny"].map(own => by(users, own)))).toEqual([
      ["ask", "ask", "ask", "deny project"], ["allow general", "allow general", "ask project", "deny project"], ["ask general", "ask general", "ask general", "deny project"],
      ["deny general", "deny general", "deny general", "deny general"]]);
    expect(by("allow", "deny", false), "where that isn't asked for, it never counts").toBe("allow general");
  });
  test("the first of two equal lines is named, and a host that starts with a dot is still denied", () => {
    const r = rules("deny a.com\ndeny a.com\ndeny *.b.com", "", true);
    expect(decide(r, "a.com", 443, PUBLIC).reason).toBe("deny a.com (general:1)");
    is("deny", r, ".b.com", 443);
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
