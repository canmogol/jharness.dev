// A lookup tells a name to whoever runs the name server of its domain, so it can carry a piece of a file out. The rules and the user come first.
import { afterEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import dns from "node:dns/promises";
import { existsSync, readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { literal, text, type Address } from "../../src/net/address.ts";
import { systemResolver, type Options } from "../../src/net/egressproxy.ts";
import { decide, parse, rule, type NetworkRules, type Rule } from "../../src/net/networkrules.ts";
import type { Operation } from "../../src/security/operation.ts";
import type { Answer, Prompter } from "../../src/security/permissions.ts";
import { Gen } from "../support/help.ts";
import { until } from "../support/until.ts";
import { always, auth, closeAll, start, through, type Started } from "./help.ts";

afterEach(closeAll);
setDefaultTimeout(60_000);

const PUBLIC = "93.184.216.34";
interface Names { readonly asked: string[]; readonly resolve: NonNullable<Options["resolve"]> }
/** A name server that keeps what it was asked. A name that isn't in `known` has no address. */
function names(known: Readonly<Record<string, readonly string[]>> = {}, wait?: Promise<unknown>): Names {
  const asked: string[] = [];
  return { asked, resolve: async host => { asked.push(host); await wait; return (known[host] ?? []).map(literal); } };
}
const rulesOf = (general: string, project = "", more: Partial<NetworkRules> = {}): { rules: () => NetworkRules } =>
  ({ rules: () => ({ general: parse(general, "general"), project: parse(project, "project"), trusted: true, ...more }) });
const reason = (s: Started, type: string): unknown[] => s.of(type).map(e => e.body["reason"]);
/** How a check ends: an address, "blocked", or what it throws. */
const ends = async (s: Started, host: string, port = 443, caller?: string): Promise<string> =>
  s.proxy.check(host, port, caller).then(a => a === null ? "blocked" : text(a), (e: Error) => e.message);

describe("a name that the rules refuse isn't looked up", () => {
  test("whichever line or mode says so", async () => {
    for (const [o, says] of [
      [rulesOf("deny *.evil.test"), "deny *.evil.test (general:1)"], [rulesOf("default allow\ndeny data.evil.test"), "deny data.evil.test (general:2)"],
      [rulesOf("default allow\ndeny data.evil.test:443"), "deny data.evil.test:443 (general:2)"],
      [rulesOf("default deny"), "default deny (general)"], [rulesOf("default ask", "default deny"), "default deny (project)"],
      [rulesOf("allow *.test", "deny *.evil.test", { trusted: false }), "deny *.evil.test (project:1)"],
      [rulesOf("", "default deny", { trusted: false, stricterDefault: true }), "default deny (project)"],
      [rulesOf("default allow", "", { offline: true }), "offline mode: no allow rule matches data.evil.test"],
    ] as const) {
      const n = names({ "data.evil.test": [PUBLIC] }), s = await start("", { ...o, resolve: n.resolve, prompter: always("always") });
      expect(await ends(s, "data.evil.test"), says).toBe("blocked");
      expect(s.events.map(e => [e.type, e.body]), "its rule is the reason").toEqual([["network.blocked", { host: "data.evil.test", port: 443, reason: says }]]);
      expect(n.asked).toEqual([]);
    }
  });
  test("over the wire, as a tunnel and as plain http", async () => {
    const n = names(), s = await start("default deny", { resolve: n.resolve });
    for (const r of ["CONNECT data.evil.test:443", "GET http://data.evil.test/x"])
      expect(await through(s.proxy, `${r} HTTP/1.1\r\n${auth(s.proxy.credentials)}\r\n`), r).toStartWith("HTTP/1.1 403");
    expect(n.asked).toEqual([]);
  });
});

describe("a name that no rule knows is looked up after a yes", () => {
  const asking = (answer: Answer, seen: () => void, ops: Operation[] = []): Prompter => async op => { ops.push(op); seen(); return { answer }; };
  test("never without one, whoever asks", async () => {
    for (const answer of ["deny", "unattended", "nobody"] as const) for (const caller of ["main", "sub-1"]) {
      const n = names({ "data.evil.test": [PUBLIC] }), s = await start("", { resolve: n.resolve, prompter: always(answer) });
      if (caller !== "main") s.proxy.askAs(async () => ({ answer }));
      expect(await ends(s, "data.evil.test", 443, caller), answer).toBe("blocked");
      expect([n.asked, s.types()], answer).toEqual([[], ["network.asked", "network.blocked"]]);
    }
    const n = names(), none = await start("", { resolve: n.resolve });
    expect([await ends(none, "data.evil.test"), n.asked]).toEqual(["blocked", []]);
  });
  test("the question comes first, without an address, and the yes is kept after the lookup", async () => {
    for (const [answer, caller] of [["once", "main"], ["always", "main"], ["once", "plugin-x"]] as const) {
      const n = names({ "api.test": [PUBLIC, "2606:2800::1"] }), ops: Operation[] = [], before: unknown[] = [];
      const s = await start("", { resolve: n.resolve, prompter: asking(answer, () => before.push(n.asked.length), ops) });
      s.proxy.askAs(async (_, op) => { ops.push(op); before.push(n.asked.length); return { answer }; });
      expect(await ends(s, "api.test", 443, caller)).toBe(PUBLIC);
      expect([before, n.asked]).toEqual([[0], ["api.test"]]);
      expect(ops.map(o => o.detail)).toEqual([{ host: "api.test", port: 443, ...caller !== "main" && { caller } }]);
      expect(s.events.map(e => [e.type, e.body["ip"]])).toEqual([["network.asked", undefined], ["network.allowed", PUBLIC]]);
      expect(JSON.stringify([ops, s.events.map(e => e.body)])).not.toContain("undefined");
      expect([...s.proxy.sessionAllows]).toEqual(["api.test:443"]);
      expect(existsSync(s.project) ? readFileSync(s.project, "utf8") : "").toBe(answer === "always" ? "allow api.test:443\n" : "");
      expect(await ends(s, "api.test", 443, caller), "allowed by now").toBe(PUBLIC);
      expect([ops.length, n.asked.length]).toEqual([1, 2]);
    }
  });
  // A line that names a host opens this machine and the private networks to it, so a yes may not become one.
  test("a yes to a name that leads inside opens nothing and isn't kept", async () => {
    for (const [ips, says] of [[["10.0.0.5"], "10.0.0.5"], [[PUBLIC, "127.0.0.1"], "127.0.0.1"], [["::ffff:169.254.169.254"], "169.254.169.254"],
      [["fd00::1"], "fd00:0:0:0:0:0:0:1"]] as const)
      for (const answer of ["once", "always"] as const) {
        const ops: Operation[] = [], n = names({ "evil.test": ips }), s = await start("", { resolve: n.resolve, prompter: asking(answer, () => {}, ops) });
        for (let i = 1; i <= 2; i++) {
          expect(await ends(s, "evil.test"), says).toBe("blocked");
          expect([ops.length, s.proxy.sessionAllows.size, existsSync(s.project)], "asked anew, as nothing was kept").toEqual([i, 0, false]);
        }
        expect(reason(s, "network.blocked")).toEqual(Array(2).fill(`built-in deny of internal addresses (${says})`));
        expect(s.of("session.log_notice")[0]!.body["notice"]).toBe(`evil.test:443 stays blocked, and your yes wasn't kept: evil.test leads to an internal address (${says}).`
          + " If it is a server of your own, /network allow evil.test:443 opens it");
        expect(s.types()).not.toContain("network.allowed");
      }
  });
  test("nor one to a name whose address a line denies, with too many, or without any", async () => {
    const many = Array.from({ length: 65 }, (_, i) => `8.8.4.${i}`);
    for (const [ips, how, says] of [[["203.0.113.9"], "blocked", "deny 203.0.113.0/24 (general:1)"],
      [many, "blocked", "evil.test has 65 addresses, more than the 64 that are checked"], [[], "cannot resolve evil.test", null]] as const) {
      const n = names({ "evil.test": ips }), s = await start("", { ...rulesOf("deny 203.0.113.0/24"), resolve: n.resolve, prompter: always("always") });
      expect(await ends(s, "evil.test")).toBe(how);
      expect([s.proxy.sessionAllows.size, existsSync(s.project), reason(s, "network.blocked")]).toEqual([0, false, says === null ? [] : [says]]);
      expect(s.of("session.log_notice").map(e => e.body["notice"])).toEqual(says === null ? [] : ["evil.test:443 stays blocked, and your yes wasn't kept: " + says]);
    }
  });
  // A line for a name that leads to one would open every other internal address to it. JHarness allows a local model's address by itself.
  test("a yes to a name that leads to an allowed internal address holds for the session alone", async () => {
    const model = { automatic: [rule("allow", "127.0.0.1:11434", "model")] };
    // With a line of the user's for an address, the name is looked up before the question.
    for (const [general, ips, o] of [["", ["127.0.0.1"], model], ["", [PUBLIC, "127.0.0.1"], model], ["", ["127.0.0.1", PUBLIC], model],
      ["allow 10.0.0.0/8", [PUBLIC, "10.0.0.5"], {}]] as const) {
      const n = names({ "evil.test": [...ips] }), local = await start("", { ...rulesOf(general, "", o), resolve: n.resolve, prompter: always("always") });
      expect(await ends(local, "evil.test", 11434)).toBe(ips[0]);
      expect([[...local.proxy.sessionAllows], existsSync(local.project)]).toEqual([["evil.test:11434"], false]);
      expect(local.of("session.log_notice").map(e => e.body["notice"])).toEqual(["The rule for evil.test:11434 wasn't saved, so it counts for this session only:"
        + " the name leads to an internal address, and a rule for it would open every other one too"]);
    }
    // Nor is one that a rule allows by the time it was looked up.
    let general = "";
    const s = await start("", { rules: () => ({ general: parse(general, "general"), project: parse("", "project"), trusted: true }),
      prompter: async () => { general = "allow *.test"; s.proxy.reload(); return { answer: "always" }; } });
    expect([await ends(s, "api.test"), existsSync(s.project)]).toEqual([PUBLIC, false]);
  });
  test("the way to open a host is named only where it would", async () => {
    for (const [general, project, denied] of [["deny 10.0.0.0/8", "", "deny 10.0.0.0/8 (general:1)"], ["", "deny 10.0.0.5", "deny 10.0.0.5 (project:1)"],
      ["deny 10.0.0.0/8:80\ndeny 127.0.0.1", "", null]] as const) {
      const n = names({ "evil.test": ["10.0.0.5"] }), s = await start("", { ...rulesOf(general, project), resolve: n.resolve, prompter: always("always") });
      expect(await ends(s, "evil.test")).toBe("blocked");
      expect(s.of("session.log_notice")[0]!.body["notice"]).toBe("evil.test:443 stays blocked, and your yes wasn't kept: evil.test leads to an internal address (10.0.0.5)"
        + (denied === null ? ". If it is a server of your own, /network allow evil.test:443 opens it" : `, which your rules deny: ${denied}`));
    }
  });
  test("what can't be a host is asked about by nobody and looked up nowhere", async () => {
    const long = "x".repeat(63), all = `${long}.${long}.${long}.${"y".repeat(61)}`;
    for (const h of ["x".repeat(16_384) + ".test", "x".repeat(64) + ".test", "a..test", ".test", "127.0.0.1.", "1.2.3.", all + "y", all + "y.", "a b.test"]) {
      const s = await start("", { resolve: systemResolver, prompter: always("once") });
      expect(await ends(s, h), h.slice(0, 80)).toBe("cannot resolve " + h);
      expect(s.types(), h.slice(0, 80)).toEqual([]);
    }
    for (const h of [all, all + ".", "my_host.test", "a-.test"]) {
      const n = names(), s = await start("", { resolve: n.resolve, prompter: always("once") });
      await ends(s, h);
      expect([s.types(), n.asked], h.slice(0, 80)).toEqual([["network.asked"], [h]]);
    }
  });
  test("a name that can't be found is a 502, as before", async () => {
    const s = await start("", { prompter: always("once") });
    const r = await through(s.proxy, `CONNECT bad.test:443 HTTP/1.1\r\n${auth(s.proxy.credentials)}\r\n`);
    expect(r).toStartWith("HTTP/1.1 502");
    expect(r).toContain("cannot resolve bad.test");
    expect(s.types()).toEqual(["network.asked", "network.failed"]);
  });
  test("a rule that came while the question waited counts", async () => {
    let general = "";
    const n = names({ "api.test": ["10.0.0.5"], "other.test": [PUBLIC] }), s = await start("", {
      rules: () => ({ general: parse(general, "general"), project: parse("", "project"), trusted: true }), resolve: n.resolve,
      prompter: async op => { general = op.summary.includes("api") ? "allow api.test" : "deny other.test"; s.proxy.reload(); return { answer: "once" }; },
    });
    expect([await ends(s, "api.test"), await ends(s, "other.test")]).toEqual(["10.0.0.5", "blocked"]);
  });
  // The host went inside, and a line for its domain came meanwhile: /network allow wouldn't open it.
  test("a deny line for the whole domain that came while the question waited is named", async () => {
    let general = "";
    const s = await start("", {
      rules: () => ({ general: parse(general, "general"), project: parse("", "project"), trusted: true }), resolve: names({ "data.evil.test": ["10.0.0.5"] }).resolve,
      prompter: async () => { general = "deny *.evil.test"; s.proxy.reload(); return { answer: "once" }; },
    });
    expect(await ends(s, "data.evil.test")).toBe("blocked");
    expect(s.of("session.log_notice").map(e => e.body["notice"])).toEqual(["data.evil.test:443 stays blocked, and your yes wasn't kept: data.evil.test leads to an"
      + " internal address (10.0.0.5), which your rules deny: deny *.evil.test (general:1)"]);
  });
});

describe("several at once", () => {
  test("one question, whose yes holds for all, also while the name is looked up", async () => {
    for (const ips of [[PUBLIC], ["10.0.0.5"], []]) {
      const gate = Promise.withResolvers<void>(), n = names({ "api.test": ips }, gate.promise);
      let questions = 0;
      const s = await start("", { resolve: n.resolve, prompter: async () => { questions++; await Bun.sleep(5); return { answer: "once" }; } });
      const all = Array.from({ length: 5 }, () => ends(s, "api.test"));
      await until("the lookups", () => n.asked.length === 5);
      // One that comes now finds the yes too.
      all.push(ends(s, "api.test"));
      await until("its lookup", () => n.asked.length === 6);
      gate.resolve();
      expect(await Promise.all(all)).toEqual(Array(6).fill(ips.length === 0 ? "cannot resolve api.test" : ips[0] === PUBLIC ? PUBLIC : "blocked"));
      const notices = s.of("session.log_notice").length;
      expect([questions, notices], "one question, and one notice that its yes was in vain").toEqual([1, ips[0] === "10.0.0.5" ? 1 : 0]);
      expect([...s.proxy.sessionAllows]).toEqual(ips[0] === PUBLIC ? ["api.test:443"] : []);
      // The yes was for those: what came to nothing is asked about again.
      await ends(s, "api.test");
      expect(questions).toBe(ips[0] === PUBLIC ? 1 : 2);
    }
  });
  test("one that is quicker under another's yes doesn't end it", async () => {
    const gates = [Promise.withResolvers<void>(), Promise.withResolvers<void>()], asked: string[] = [];
    let questions = 0;
    const s = await start("", { prompter: async () => { questions++; return { answer: "once" }; }, resolve: async h => {
      asked.push(h);
      await gates[asked.length - 1]?.promise;
      return asked.length === 2 ? [] : [literal(PUBLIC)];
    } });
    const first = ends(s, "api.test"), second = ends(s, "api.test");
    await until("both lookups", () => asked.length === 2);
    gates[1]!.resolve();
    expect(await second).toBe("cannot resolve api.test");
    // The first one is still looked up, and its yes still holds.
    expect(await ends(s, "api.test")).toBe(PUBLIC);
    gates[0]!.resolve();
    expect([await first, questions]).toEqual([PUBLIC, 1]);
  });
  test("a held question hears of a yes to another before that is looked up", async () => {
    const gate = Promise.withResolvers<void>(), n = names({ "api.test": [PUBLIC] }, gate.promise);
    const s = await start("", { resolve: n.resolve, prompter: always("once") });
    let held: (() => boolean) | undefined;
    const turn = Promise.withResolvers<void>();
    s.proxy.askAs(async (_, __, settled) => { held = settled; await turn.promise; return { answer: settled() ? "once" : "deny" }; });
    const sub = ends(s, "api.test", 443, "sub-1");
    await until("the held question", () => held !== undefined);
    expect(held!()).toBeFalse();
    const main = ends(s, "api.test");
    await until("the lookup", () => n.asked.length === 1);
    expect(held!()).toBeTrue();
    turn.resolve();
    gate.resolve();
    expect([await main, await sub]).toEqual([PUBLIC, PUBLIC]);
  });
  test("a lookup that takes long holds up no question about another", async () => {
    const gate = Promise.withResolvers<void>(), slow = names({ "slow.test": [PUBLIC] }, gate.promise);
    const s = await start("", { resolve: async h => h === "slow.test" ? slow.resolve(h) : [literal(PUBLIC)], prompter: always("once") });
    const first = ends(s, "slow.test");
    await until("the lookup", () => slow.asked.length === 1);
    expect(await ends(s, "api.test")).toBe(PUBLIC);
    gate.resolve();
    expect(await first).toBe(PUBLIC);
  });
});

describe("what is looked up before a question or a refusal", () => {
  test("a name that no line names, where the user's own lines allow an address for its port", async () => {
    for (const [general, project, more, looks] of [
      ["default deny\nallow 10.20.0.0/16", "", {}, true], ["allow 10.20.0.0/16", "", {}, true], ["default deny\nallow 10.20.0.0/16:443", "", {}, true],
      ["default deny", "allow 10.20.0.0/16", {}, true], ["allow 10.20.0.0/16", "", { offline: true }, true],
      // Not for another port, a project that isn't trusted, or what JHarness allows by itself, such as a local model.
      ["default deny\nallow 10.20.0.0/16:8080", "", {}, false], ["default deny", "allow 10.20.0.0/16", { trusted: false }, false],
      ["default deny", "", { automatic: [rule("allow", "127.0.0.1:443", "model"), rule("allow", "10.20.0.0:443", "model")] }, false],
      // A deny line for the name comes first, but a trusted project's file goes before the general one.
      ["default deny\nallow 10.20.0.0/16\ndeny *.corp.test", "", {}, false], ["", "allow 10.20.0.0/16\ndeny *.corp.test", {}, false],
      ["allow 10.20.0.0/16", "deny *.corp.test", {}, false], ["deny *.corp.test", "allow 10.20.0.0/16:8080", {}, false],
      ["deny *.corp.test", "allow 10.20.0.0/16", { trusted: false }, false], ["deny *.corp.test", "allow 10.20.0.0/16", {}, true],
    ] as const) {
      const n = names({ "git.corp.test": ["10.20.3.4"], "www.corp.test": [PUBLIC] }), what = `${general} | ${project} ${JSON.stringify(more)}`;
      const s = await start("", { ...rulesOf(general, project, more), resolve: n.resolve, prompter: always("deny") });
      expect([await ends(s, "git.corp.test"), n.asked.length], what).toEqual(looks ? ["10.20.3.4", 1] : ["blocked", 0]);
      expect([await ends(s, "www.corp.test"), n.asked.length], what).toEqual(["blocked", looks ? 2 : 0]);
      const asks = looks && !("offline" in more) && !general.includes("deny");
      expect(s.of("network.asked").length, what).toBe(asks ? 1 : 0);
    }
  });
  test("one without an address is blocked where the rules refuse its name, and the event says why", async () => {
    const n = names(), s = await start("", { ...rulesOf("default deny\nallow 10.20.0.0/16"), resolve: n.resolve });
    expect([await ends(s, "git.corp.test"), n.asked]).toEqual(["blocked", ["git.corp.test"]]);
    expect(reason(s, "network.blocked")).toEqual(["cannot resolve git.corp.test"]);
  });
  test("the system is asked for every address of a name, and never for this machine's", async () => {
    const all = [{ address: PUBLIC, family: 4 }, { address: "10.0.0.5", family: 4 }, { address: "fd00::1", family: 6 }];
    const lookup = spyOn(dns, "lookup").mockImplementation((async (_: string, o: { all?: boolean }) => o.all ? all : all[0]) as unknown as typeof dns.lookup);
    // What took `lookup` by its name sees the stand-in only after this.
    syncBuiltinESMExports();
    try {
      expect((await systemResolver("api.test")).map(text)).toEqual([PUBLIC, "10.0.0.5", "fd00:0:0:0:0:0:0:1"]);
      expect((await systemResolver("app.localhost")).map(text)).toEqual(["127.0.0.1"]);
      expect(lookup.mock.calls as unknown[]).toEqual([["api.test", { all: true, order: "ipv4first" }]]);
    } finally { lookup.mockRestore(); syncBuiltinESMExports(); }
  });
  test("addresses and this machine's names need no name server, and are refused without a question", async () => {
    const s = await start("", { prompter: always("always"), resolve: async h => [literal(/localhost/i.test(h) ? "127.0.0.1" : h)] });
    for (const h of ["10.0.0.5", "127.0.0.1", "::1", "localhost", "LOCALHOST", "app.localhost", "localhost.", "app.localhost."])
      expect(await ends(s, h), h).toBe("blocked");
    expect(s.types()).toEqual(Array(8).fill("network.blocked"));
    expect(await ends(s, "8.8.8.8")).toBe("8.8.8.8");
    expect(s.of("network.asked").map(e => e.body["ip"]), "one outside asks, and says which").toEqual(["8.8.8.8"]);
  });
  test("a model's endpoint asks nothing when the network is down", async () => {
    const n = names(), o = rulesOf("", "", { automatic: [rule("allow", "api.model.test:443", "model")] });
    const s = await start("", { ...o, resolve: n.resolve, prompter: always("deny") });
    expect([await ends(s, "api.model.test"), n.asked, s.types()]).toEqual(["cannot resolve api.model.test", ["api.model.test"], []]);
  });
});

/** What a check did before the order changed: the lookup, every address, then the question. */
async function before(r: NetworkRules, host: string, port: number, ips: readonly Address[], yes: boolean): Promise<{ end: string; asks: boolean }> {
  if (ips.length === 0) return { end: decide(r, host, port, literal("192.0.2.1")).action === "deny" ? "blocked" : "cannot resolve " + host, asks: false };
  const all = ips.map(ip => decide(r, host, port, ip).action);
  if (all.includes("deny")) return { end: "blocked", asks: false };
  const asks = all.includes("ask");
  return { end: asks && !yes ? "blocked" : text(ips[0]!), asks };
}
test("random rules and names: only the order is another", async () => {
  const g = new Gen(20270101), HOSTS = ["a.x.test", "x.test", "b.x.test", "y.test", "A.X.test", "y.test."];
  const RANGES = ["10.0.0.0/8", "10.1.0.0/16", "127.0.0.1", "93.184.0.0/16", "8.8.8.8", "fd00::/8"],
    IPS = ["10.1.2.3", "10.9.9.9", "127.0.0.1", PUBLIC, "8.8.8.8", "fd00::1", "2606:2800::1"];
  const target = (): string => {
    const t = g.below(3) === 0 ? g.of(RANGES) : g.of(["a.x.test", "x.test", "*.x.test", "*.test", "y.test"]), port = g.of(["", "", ":443", ":80"]);
    return t.includes(":") && port ? `[${t}]${port}` : t + port;
  };
  const text1 = (): string => [...g.below(2) ? ["default " + g.of(["ask", "allow", "deny"])] : [],
    ...Array.from({ length: g.below(4) }, () => `${g.of(["allow", "deny"])} ${target()}`)].join("\n");
  const seen = { looked: 0, unseen: 0, asked: 0, overruled: 0 };
  for (let i = 0; i < 3000; i++) {
    const general = text1(), project = text1(), trusted = g.below(2) === 0, offline = g.below(5) === 0;
    const r: NetworkRules = { general: parse(general, "general"), project: parse(project, "project"), trusted, offline, stricterDefault: g.below(2) === 0 };
    const host = g.of(HOSTS), port = g.of([443, 80]), ips = Array.from({ length: g.below(4) }, () => g.of(IPS)), yes = g.below(2) === 0;
    const n = names({ [host]: ips }), what = JSON.stringify({ general, project, trusted, offline, host, port, ips, yes });
    let asked = 0;
    const s = await start("", { rules: () => r, resolve: n.resolve, prompter: async () => { asked++; return { answer: yes ? "once" : "deny" }; } });
    const end = await ends(s, host, port), was = await before(r, host, port, ips.map(literal), yes);
    // No line has this address, so what is said of it is said of the name alone.
    const name = decide(r, host, port, literal("198.51.100.7"));
    const opens = (rules: readonly Rule[]): boolean => rules.some(x => x.action === "allow" && "range" in x.target && (x.port === 0 || x.port === port));
    const byProject = trusted && opens(r.project.rules), denied = /^deny .*\((project|general):/.exec(name.reason)?.[1];
    const closed = name.action !== "allow" && (denied === "project" || !byProject && (denied === "general" || !opens(r.general.rules)));
    const unseen = closed && (name.action === "deny" || !yes);
    expect(n.asked, what).toEqual(unseen ? [] : [host]);
    seen[unseen ? "unseen" : "looked"]++;
    if (asked > 0) seen.asked++;
    if (denied === "general" && was.end === ips[0]) seen.overruled++;
    // Without a yes nobody knows that it has no address.
    expect(end, what).toBe(closed && name.action === "ask" && !yes ? "blocked" : was.end);
    expect(s.proxy.sessionAllows.size, what).toBe(asked > 0 && yes && !["blocked", "cannot resolve " + host].includes(end) ? 1 : 0);
    await s.proxy.close();
  }
  expect(seen.overruled, "a trusted project's address against a general deny line").toBeGreaterThan(0);
  for (const k of ["looked", "unseen", "asked"] as const) expect(seen[k], k).toBeGreaterThan(200);
});
