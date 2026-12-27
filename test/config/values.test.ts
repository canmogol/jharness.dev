import { describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { inspect } from "node:util";
import * as G from "../../src/config/gitcredentials.ts";
import * as J from "../../src/config/jsonread.ts";
import * as Secrets from "../../src/config/secrets.ts";
import * as Units from "../../src/config/units.ts";
import * as Uri from "../../src/config/uri.ts";
import { chmod, file, forAll, type Gen, link, temp } from "../support/help.ts";
import { refusal } from "./help.ts";

const message = (call: () => unknown): string => { try { call(); } catch (e) { return (e as Error).message; } throw new Error("not refused"); };

describe("SecretsTest", () => {
  const write = (home: string, text: string, rights = 0o600): string => { const f = file(Secrets.fileFor(home), text); chmod(f, rights); return f; }, none = (): null => null;
  test("environmentFirstThenFile", () => {
    const home = temp();
    write(home, "# keys\nANTHROPIC_API_KEY = sk-file\n\nOTHER=x=y\n");
    const s = Secrets.load(home, n => n === "ANTHROPIC_API_KEY" ? "sk-env" : undefined), fileOnly = Secrets.load(home, none);
    expect([s.get("ANTHROPIC_API_KEY"), s.get("OTHER"), s.get("MISSING"), fileOnly.get("ANTHROPIC_API_KEY")]).toEqual(["sk-env", "x=y", null, "sk-file"]);
    for (const shown of [String(fileOnly), JSON.stringify({ fileOnly }), inspect(fileOnly), Bun.inspect({ fileOnly }), JSON.stringify(Object.entries(fileOnly))]) expect(shown).not.toContain("sk-file");
    expect(String(fileOnly)).toBe("Secrets[ANTHROPIC_API_KEY, OTHER]");
  });
  test("missingFileIsFine", () => expect(Secrets.load(temp(), none).get("X")).toBeNull());
  test("readableFileIsRefused", () => {
    const home = temp();
    for (const [rights, shown] of [[0o644, "rw-r--r--"], [0o660, "rw-rw----"], [0o700, "rwx------"], [0o400, "r--------"], [0, "---------"]] as const) {
      const f = write(home, "K=v\n", 0o600);
      chmod(f, rights);
      expect(refusal(() => Secrets.load(home, none))).toBe(`${f} has mode ${shown}; secrets must be readable by you only: chmod 600 ${f}`);
      rmSync(f);
    }
  });
  test("symlinkAndBadLinesAreRefused", () => {
    const home = temp(), real = file(home + "/real", "K=v\n"), f = write(home, "");
    chmod(real, 0o600);
    rmSync(f);
    link(f, real);
    expect(refusal(() => Secrets.load(home, none))).toBe(f + " must be a regular file, not a link or folder");
    rmSync(f);
    // The line isn't shown: it may hold a secret.
    write(home, "A=1\nsk-made-up-key\n");
    expect(refusal(() => Secrets.load(home, none))).toBe(f + " line 2: expected NAME=value");
  });
});

describe("GitCredentialsTest", () => {
  const best = (keys: string[], url: string): string | null => G.best(keys.map(k => [G.parseKey(k), k] as const), G.targetOf(url))?.[1] ?? null;
  test("keysParseStrictly", () => {
    expect(G.parseKey("GitHub.com")).toEqual({ host: "github.com", owner: null, repo: null });
    expect(G.parseKey("github.com/CanMogol")).toEqual({ host: "github.com", owner: "canmogol", repo: null });
    expect(G.parseKey("github.com/acme/menu.stream")).toEqual({ host: "github.com", owner: "acme", repo: "menu.stream" });
    expect(G.text(G.parseKey("git.test:8443/a/X"))).toBe("git.test:8443/a/X");
    expect(G.rank(G.parseKey("h.io/a/b"))).toBe(3);
    for (const [key, why] of Object.entries({
      "": "empty", "https://github.com": "scheme", "user@github.com": "user name", "github.com/": "trailing /", "github.com/acme/": "trailing /", "github.com/a/b/c": "at most three", "github.com//b": "isn't a valid owner",
      "github.com/a b": "isn't a valid owner", "github.com/%61": "isn't a valid owner", "github.com/../x": "isn't a valid owner", "github.com/a/..": "isn't a valid repository", "github.com/a/x.git": "leave out .git",
      "github.com/a/x?y": "isn't a valid repository", "git hub.com": "isn't a host", "-github.com": "isn't a host",
    })) for (const says of [why, "HOST/OWNER/REPO"]) expect(message(() => G.parseKey(key)), key).toContain(says);
  });
  test("aRepositoryKeyMatchesOnlyThatRepository", () => {
    for (const url of ["https://github.com/a/x.git", "https://github.com/a/x", "https://github.com/a/x/", "https://GitHub.com/A/x.git", "https://github.com:443/a/x.git"]) expect(best(["github.com/a/x"], url), url).toBe("github.com/a/x");
    for (const url of ["https://github.com/a/y.git", "https://github.com/b/x.git", "https://github.com/a/X.git", "https://github.com/a/x.github.io.git", "https://github.com/a/xx", "https://github.com/a/x/y.git", "https://github.com/a",
      "https://github.com.evil.test/a/x.git", "https://evil.test/github.com/a/x.git", "https://github.com:8443/a/x.git", "https://github.com/a/%78.git", "https://github.com/a/./x.git", "https://github.com/a/../a/x.git",
      "https://github.com//a/x.git", "https://gitlab.com/a/x.git"]) expect(best(["github.com/a/x"], url), url).toBeNull();
  });
  test("theMostSpecificKeyWins", () => {
    const keys = ["github.com", "github.com/a", "github.com/a/x", "gitlab.com/group"];
    // An encoded path matches host keys only; one segment is no owner; an owner key covers nested paths.
    for (const [url, key] of [["github.com/a/x.git", "github.com/a/x"], ["github.com/a/y.git", "github.com/a"], ["github.com/A/y.git", "github.com/a"], ["github.com/b/x.git", "github.com"], ["github.com/a/%78.git", "github.com"],
      ["github.com/repo.git", "github.com"], ["gitlab.com/group/sub/repo.git", "gitlab.com/group"], ["gitlab.com/other/repo.git", null]] as const) expect(best(keys, "https://" + url), url).toBe(key);
    expect(G.keysFor(G.targetOf("https://github.com/a/x.git"))).toEqual(["github.com/a/x", "github.com/a", "github.com"]);
    expect(G.keysFor(G.targetOf("https://git.test:8443/repo.git"))).toEqual(["git.test:8443"]);
    expect(G.text(G.targetOf("https://gitlab.com/g/s/r.git"))).toBe("gitlab.com/g");
  });
  test("userInfoAndOtherSchemesHaveNoTarget", () => {
    for (const url of ["https://u:p@github.com/a/x.git", "https://u@github.com/a/x.git", "http://github.com/a/x.git", "ssh://git@github.com/a/x.git"]) expect(message(() => G.targetOf(url))).not.toContain("u:p");
  });
});
describe("GitHostsSettingsTest", () => {
  test("personalProjectKeys", () => {
    expect(G.text(G.parseKey("dc.acme.corp/~Jane/notes"))).toBe("dc.acme.corp/~jane/notes");
    const jane = G.parseKey("dc.acme.corp/~jane"), at = (owner: string): G.Target => ({ host: "dc.acme.corp", owner, repo: "notes" });
    for (const key of ["dc.acme.corp/~", "dc.acme.corp/~~jane", "dc.acme.corp/ja~ne", "dc.acme.corp/~jane/no~tes", "~dc.acme.corp", "dc.acme.corp/~./x", "dc.acme.corp/~../x"]) expect(message(() => G.parseKey(key)), key).toContain("HOST/OWNER");
    // ~jane is the personal project, not a project named jane.
    expect([G.text(jane), G.matches(jane, at("~JANE")), G.matches(jane, at("jane"))]).toEqual(["dc.acme.corp/~jane", true, false]);
  });
});

describe("UnitsPropertiesTest", () => {
  // 1, around 1024, around the 8589934592GB overflow found in spec 103, and the largest amount.
  const SPECIAL = [1, 2, 1023, 1024, 1025, 8_589_934_591, 8_589_934_592, 8_589_934_593, 999_999_999_999], edges = (units: string[]): string[] => SPECIAL.flatMap(n => units.map(u => n + u));
  const amount = (units: string[]) => (g: Gen): string => (g.below(2) === 0 ? g.of(SPECIAL) : 1 + g.below(10 ** (1 + g.below(12)) - 1)) + g.of(units), split = (v: string): [bigint, string] => [BigInt(parseInt(v)), v.replace(/^\d+/, "")];
  test("aSizeIsExactOrRefused", () => {
    const units = { B: 0n, KB: 10n, MB: 20n, GB: 30n };
    forAll(3000, edges(Object.keys(units)), amount(Object.keys(units)), v => {
      const [n, unit] = split(v), want = n << units[unit as keyof typeof units];
      if (want < 1n << 63n) expect(Units.bytes(v)).toBe(want); else { expect(() => Units.bytes(v)).toThrow(); expect(Units.size(v)).toBeNull(); }
    });
  });
  test("aDurationIsExactOrRefused", () => {
    const units = { ms: 1n, s: 1000n, m: 60_000n, h: 3_600_000n };
    forAll(3000, edges(Object.keys(units)), amount(Object.keys(units)), v => { const [n, unit] = split(v); expect(Units.millis(v)).toBe(Number(n * units[unit as keyof typeof units])); });
  });
});

describe("the JSON reader", () => {
  test("keeps what a number was written as, the order of keys and the last of two", () => {
    const n = J.parse('{"b": 1, "10": 5.0, "a": 12345678901234567890, "b": 1e10, "__proto__": -0.0} what follows is ignored');
    expect(J.write(n)).toBe('{"b":1.0E10,"10":5.0,"a":12345678901234567890,"__proto__":-0.0}');
  });
  test("words a refusal as Jackson does", () => {
    for (const [text, says] of [["", "empty JSON"], ["{\"a\":1,}", "invalid JSON: Unexpected character ('}' (code 125)): was expecting double-quote to start field name"],
      ["{\n \"a\": [1", "invalid JSON: Unexpected end-of-input: expected close marker for Array (start marker at [Source: REDACTED (`StreamReadFeature.INCLUDE_SOURCE_IN_LOCATION` disabled); line: 2, column: 7])"],
      ["\ufeff{}", "invalid JSON: Unexpected character ('\ufeff' (code 65279 / 0xfeff)): expected a valid value (JSON String, Number, Array, Object or token 'null', 'true' or 'false')"],
      ["[01]", "invalid JSON: Invalid numeric value: Leading zeroes not allowed"]] as const) expect(message(() => J.parse(text))).toBe(says);
    expect(message(() => J.parse("[".repeat(1001)))).toContain("nesting depth (1001)");
  });
});
test("a URI's host is what java.net.URI says", () => {
  for (const [text, host] of [["http://h:80/x", "h"], ["https://[::1]:8443/", "[::1]"], ["http://1.2.3.4", "1.2.3.4"], ["http://my_host/", null], ["http://1.2.3/", null], ["http:h", null], ["http://a@b@c/", null]] as const) expect(Uri.parse(text)?.host ?? null, text).toBe(host);
  for (const text of ["http://", "http://h/a b", "http://h/%zz", "1http://h/", "http://[::1", "http://h/\\x"]) expect(Uri.parse(text), text).toBeNull();
});
test("a URI's reasons and references are java.net.URI's", () => {
  const reason = (s: string): string => { try { Uri.read(s); return "none"; } catch (e) { return (e as Error).message; } };
  for (const [text, says] of [["http://h/a b", "Illegal character in path"], ["http://h/?a b", "Illegal character in query"], ["http://", "Expected authority"], ["http://h/%zz", "Malformed escape pair"], ["1x:y", "Illegal character in scheme name"], ["x:", "Expected scheme-specific part"]] as const)
    expect(reason(text), text).toBe(says);
  for (const [base, to, is] of [
    ["http://h/a/b?q", "c", "http://h/a/c"], ["http://h/a/b", "../../c", "http://h/../c"], ["http://h/a/b", "?x", "http://h/a/?x"], ["http://h", "c", "http://h/c"], ["http://h/a", "//k/z", "http://k/z"], ["http://h/a", "https://k", "https://k"],
    ["http://h/a/b", "/%2e%2e/c", "http://h/%2e%2e/c"], ["a/../:", "@x/../a:b", "./a:b"],
  ] as const) expect(Uri.text(Uri.resolve(Uri.read(base), Uri.read(to))), `${base} ${to}`).toBe(is);
});
