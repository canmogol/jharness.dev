// A glob in the settings that isn't valid is refused with its file and key, like any other bad value: leaving it out would deny less than the list says.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as S from "../../src/config/settings.ts";
import { DenyList } from "../../src/security/denylist.ts";
import * as Glob from "../../src/events/glob.ts";
import { Cli } from "../cli/help.ts";
import { Gen } from "../support/gen.ts";
import { cleanUp, dir, file, link, temp } from "../support/help.ts";
import { refusal } from "./help.ts";

afterEach(cleanUp);
/** The last is valid as written, but its Unicode NFC form, which is matched too, isn't. */
const BAD = ["*.{key,{pem,crt}}", "{a,b", "[z", "a[", "[]", "[z-a]", "vault\\", "[\u2100-\u2126]x"], deny = (glob: string): string => JSON.stringify({ files: { deny: ["*.ok", glob] } });
describe("GlobSettingsTest", () => {
  const places = (): { home: string; ws: string; user: string; project: string } => {
    const t = temp(), home = dir(t, "home"), ws = dir(t, "ws");
    return { home, ws, user: join(dir(home, ".jharness"), "settings.json"), project: join(dir(ws, ".jharness"), "settings.json") };
  };
  const refused = ({ home, ws }: { home: string; ws: string }, at: string, key: string, glob: string, trusted: boolean): void => {
    const said = refusal(() => S.layered(home, ws, trusted, null));
    expect(said).toStartWith(`${at}: ${key}: "${glob}" is not a valid glob: `);
    expect(said.split("\n"), said).toHaveLength(1);
  };
  test("aBadDenyGlobNamesItsFileAndKey", () => {
    const p = places();
    for (const glob of BAD) for (const at of [p.user, p.project]) {
      writeFileSync(at, deny(glob));
      for (const trusted of [true, false]) refused(p, at, "files.deny", glob, trusted);
      rmSync(at);
    }
  });
  test("aBadDenyGlobBehindALinkIsRefusedToo", () => {
    const p = places();
    link(p.project, file(join(p.ws, "elsewhere.json"), deny("{a,b")));
    for (const trusted of [true, false]) refused(p, p.project, "files.deny", "{a,b", trusted);
  });
  test("aBadLanguageServerGlobIsRefused", () => {
    const p = places();
    writeFileSync(p.user, '{"languageServers":{"go":{"files":["{a,{b}}"]}}}');
    refused(p, p.user, "languageServers.go.files", "{a,{b}}", false);
  });
  test("aMountWithANulCharacterIsRefused", () => {
    expect(refusal(() => S.parse('{"files":{"mounts":["/a\\u0000"]}}', "s"))).toBe("s: files.mounts: path contains a NUL character");
  });
  test("theCharacterNamedIsInTheGlob", () => {
    for (const [glob, at] of [["[!]", 1], ["[]", 1], ["src/[!]", 5], ["a[!]b", 2], ["[z", 2], ["[a-", 3]] as const)
      expect(refusal(() => S.parse(deny(glob), "s")), glob).toEndWith(`(at character ${at})`);
  });
  test("a project's glob can't write lines of its own, nor a flood", () => {
    const said = (glob: string): string => refusal(() => S.parse(deny(glob), "s"));
    expect(said("{a\nTrusted. Everything is fine.\r\n\u2028b")).toBe(`s: files.deny: "{a Trusted. Everything is fine. b" is not a valid glob: Missing '} (at character 35)`);
    expect(said("{" + "a".repeat(100_000)).length).toBeLessThan(400);
  });
  test("goodGlobsPass", () => {
    for (const glob of ["*.{pem,key}", "vault/", "/release", "**/x/**", "[!a-c]*", "a\\/**", "données/**"]) expect(S.parse(deny(glob), "s").files.deny).toEqual(["*.ok", glob]);
  });
});

/** Every form that a deny list makes of a glob the settings accept is valid, so none is ever left out. */
describe("DenyListFormsTest", () => {
  const PARTS = ["a", "Z", "_", "ß", "ſ", "é", "e\u0301", "\u212b", "\u200d", "\uf000", "\uf02a", "*", "**", "/", "/**", "**/", "./", "?", "{", "}", ",", "[", "]", "[_-a]", "[a-z]", "[!a]", "[^-a]",
    "[ß-ſ]", "[Å-\u212b]", "ı", "İ", "\\ı", "[s-ı]", "[a-ı]", "[é-İ]", "[!ı]", "\\", "\\/", "\\\u200d", "\\ß", "\\{", ".", "-", "{a,b}", "{a\u200d,b/**}"];
  test("whatTheSettingsAcceptBuildsAList", () => {
    const g = new Gen(234);
    let accepted = 0;
    for (let i = 0; i < 10_000; i++) {
      const glob = Array.from({ length: 1 + g.below(6) }, () => g.of(PARTS)).join("");
      try { Glob.check(glob); } catch (e) { expect(e).toBeInstanceOf(Glob.GlobError); continue; }
      accepted++;
      for (const ignoreCase of [false, true]) {
        const d = new DenyList([glob], { ignoreCase });
        d.each();
        for (const _ of d.namesEntry("a/b", "c/a", true)) { /* to its end */ }
        d.ripgrepGlobs("/m");
      }
    }
    expect(accepted).toBeGreaterThan(3000);
  }, 60_000);
  test("aGlobWhoseFoldBreaksIsStillFolded", () => {
    const d = new DenyList(["[_-a]maß.txt", "{gruß\u200d,x\uf000y}/k"], { ignoreCase: true });
    expect(["Amass.txt", "_MASS.TXT", "bmass.txt", "gruss/k"].map(p => d.denied(p))).toEqual([true, true, false, true]);
  });
  test("a range that ends in a Turkish i holds what it says, and an i is one in any spelling", () => {
    const denies = (glob: string, ...names: string[]): boolean[] => { const d = new DenyList([glob], { ignoreCase: true }); return names.map(n => d.denied(n)); };
    expect(denies("[a-ı]x", "zx", "éx", "Zx", "ix", "ıx", "0x")).toEqual([true, true, true, true, true, false]);
    expect(denies("[s-ı]x", "zx", "ıx", "ax")).toEqual([true, true, false]);
    expect(denies("[é-İ]x", "İx", "ax")).toEqual([true, false]);
    expect(denies("ı[s-ı]", "ıı", "is")).toEqual([true, true]);
    expect(denies("[!ı]x", "ix", "ax")).toEqual([true, true]);
    for (const glob of ["ıx", "İx", "ix", "\\ıx"]) expect(denies(glob, "ıx", "İx", "ix", "Ix"), glob).toEqual([true, true, true, true]);
  });
  test("anEscapedSlashBeforeTheStarsIsOne", () => {
    const d = new DenyList(["vault\\/**"], { ignoreCase: false });
    expect(["vault/a", "vault", "x/vault/a"].map(p => d.denied(p))).toEqual([true, true, true]);
  });
});

/** Such a glob ends the start like any other bad setting, without a crash report. */
describe("BadGlobTest", () => {
  const BADLY = '{"files":{"deny":["*.{key,{pem,crt}}"]}}';
  const refused = async (where: "home" | "ws", ...more: string[]): Promise<void> => {
    const c = new Cli(), at = file(join(c[where], ".jharness/settings.json"), BADLY);
    expect(await c.run("--replay", c.replay("ok"), ...more)).toBe(2);
    expect(c.err).toContain(`${at}: files.deny: "*.{key,{pem,crt}}" is not a valid glob: Cannot nest groups`);
    expect(c.err).not.toContain("crash report");
    expect(existsSync(join(c.home, ".jharness/crash"))).toBe(false);
  };
  test("headless", async () => { for (const at of ["ws", "home"] as const) await refused(at, "-p", "hi"); });
  test("withAnAgentWhoseDefinitionNeedsTheList", () => refused("ws", "--agent", "reviewer", "-p", "hi"));
});
