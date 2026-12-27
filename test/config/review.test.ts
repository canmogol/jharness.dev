// What the review of this part found: each of these failed before it was fixed.
import { describe, expect, test } from "bun:test";
import { chmodSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { userInfo } from "node:os";
import * as ProjectFolder from "../../src/config/projectfolder.ts";
import * as Secrets from "../../src/config/secrets.ts";
import * as S from "../../src/config/settings.ts";
import * as Themes from "../../src/config/themes.ts";
import { strip } from "../../src/config/check.ts";
import * as G from "../../src/config/gitcredentials.ts";
import * as Units from "../../src/config/units.ts";
import { DenyList } from "../../src/security/denylist.ts";
import { dir, file, link, temp } from "../support/help.ts";
import { layers, LOCAL, parse, profile, refusal } from "./help.ts";

const LINUX = process.platform === "linux";
/** Fails when the call takes longer than a second, which on this input is a wrong algorithm and not a slow machine. */
function quick<T>(call: () => T, what: string): T {
  const from = performance.now(), v = call();
  expect(performance.now() - from, what + ": milliseconds").toBeLessThan(1000);
  return v;
}

describe("files that aren't what they say", () => {
  // Its size is 0 and its content has no end worth waiting for.
  test.if(LINUX)("a file that is longer than its size says is read only up to the limit", () => {
    const t = temp(), l = layers(t), f = S.projectFile(l.ws), name = join(Themes.dir(l.home), "big.json");
    link(f, "/proc/self/pagemap");
    expect(quick(() => refusal(() => l.get(false)), "settings")).toStartWith(`cannot read ${f}: it is larger than 8 MB. Put a real file`);
    dir(dirname(name));
    link(name, "/proc/self/pagemap");
    expect(quick(() => Themes.resolve(l.home, "big").problem, "theme")).toBe(name + ": larger than 65536 bytes");
  });
  test("a project whose .jharness is a plain file has no settings", () => {
    const t = temp(), { home } = layers(t, { agent: { maxSteps: 7 } }), ws = dir(t, "plain");
    file(ws + "/.jharness", "x");
    for (const trusted of [true, false]) expect(S.layered(home, ws, trusted).settings.agent.maxSteps).toBe(7);
    // The user's own is another matter: leaving it out would leave out what it denies.
    expect(refusal(() => S.load(ws))).toBe(`cannot read ${ws}/.jharness/settings.json: ${ws}/.jharness/settings.json: Not a directory`);
    expect(Themes.resolve(ws, "mine").problem).toStartWith("no theme mine (built in: ");
  });
});

describe("time", () => {
  const long = " ".repeat(100_000), slashes = "/".repeat(100_000);
  test("a deny glob is matched without backtracking", () => {
    for (const ignoreCase of [true, false]) {
      const name = "a".repeat(160), ask = (g: string, path: string): boolean => quick(() => new DenyList([g], { ignoreCase }).denied(path), g);
      expect(ask("*a*a*a*a*b", name)).toBe(false);
      expect(ask("*a*a*a*a*b", name + "b")).toBe(true);
      expect(ask("x/**/*a*a*a*a*a*b/**", "x/" + name + "/y")).toBe(false);
      expect(ask("{*a,*aa}*{*a,*aa}*{a*,b}c", name)).toBe(false);
    }
  });
  test("cutting the ends off a text takes time by its length", () => {
    expect(quick(() => Units.trim(`\t x${long}y \0`), "trim")).toBe(`x${long}y`);
    expect(quick(() => strip(`\u2003x${long}y\v`), "strip")).toBe(`x${long}y`);
    expect(quick(() => new DenyList([`${slashes}x`]).denied("x"), "a deny glob with slashes")).toBe(true);
    expect(quick(() => profile({ ...LOCAL, baseUrl: `http://h${slashes}x//` }).baseUrl, "baseUrl")).toBe(`http://h${slashes}x`);
    expect(quick(() => G.targetOf(`https://h${slashes}x`).owner, "a remote's path")).toBeNull();
  });
});

test("a language server's options are sent as they were written", () => {
  const { languageServers } = parse('{"languageServers":{"typescript":{"initializationOptions":{"n":12345678901234567890,"x":5.0,"2":1,"1":2}}}}');
  expect(languageServers.get("typescript")!.initializationOptions).toBe('{"tsserver":{"useSyntaxServer":"never"},"n":12345678901234567890,"x":5.0,"2":1,"1":2}');
});

describe("rules that nothing tested", () => {
  const none = (): null => null, me = userInfo();
  const secrets = (text = "K=v\n"): { home: string; f: string } => { const home = temp(), f = file(Secrets.fileFor(home), text); chmodSync(f, 0o600); return { home, f }; };
  test("secrets of another user are refused, by the file that was opened", () => {
    const { home, f } = secrets();
    expect(Secrets.load(home, none, me).get("K")).toBe("v");
    expect(refusal(() => Secrets.load(home, none, { uid: me.uid + 1, username: "someone" }))).toBe(`${f} is owned by ${LINUX ? me.username : me.uid}, not someone`);
  });
  test("secrets are read through no link and from no pipe or folder", () => {
    const { home, f } = secrets(), says = f + " must be a regular file, not a link or folder", real = file(home + "/real", "K=v\n");
    chmodSync(real, 0o600);
    for (const make of [() => symlinkSync(real, f), () => Bun.spawnSync(["mkfifo", f]), () => dir(f), () => symlinkSync(f, f)]) {
      rmSync(f, { recursive: true });
      make();
      expect(refusal(() => Secrets.load(home, none))).toBe(says);
    }
  });
  test("a theme file is read up to its limit, and at most a hundred of them", () => {
    const home = temp(), theme = (name: string, pad = 0): string => file(join(Themes.dir(home), name + ".json"), JSON.stringify({ name, kind: "dark", colors: {} }) + " ".repeat(pad));
    const f = theme("big", Themes.MAX_BYTES);
    expect(Themes.resolve(home, "big").problem).toBe(`${f}: larger than 65536 bytes`);
    rmSync(f);
    for (let i = 0; i < 102; i++) theme("t" + String(i).padStart(3, "0"));
    const { themes, problems } = Themes.list(home);
    expect(themes.filter(t => !t.builtIn)).toHaveLength(100);
    expect([...problems]).toEqual(["t100", "t101"].map(n => [join(Themes.dir(home), n + ".json"), "skipped: more than 100 theme files"]));
  });
  test("a folder is looked through for links up to ten thousand entries", () => {
    const t = temp(), ws = dir(t, "ws"), hooks = dir(ws, ".jharness/hooks");
    for (let i = 0; i < 10_010; i++) symlinkSync("nowhere", `${hooks}/${i}.js`);
    expect(ProjectFolder.links(dir(t, "home"), ws)).toHaveLength(10_000);
  });
});
