import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, openSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { lock } from "../../src/events/libc.ts";
import { alone, changeJson } from "../../src/events/privatefile.ts";
import { ProjectRules } from "../../src/security/projectrules.ts";
import { TrustStore } from "../../src/security/truststore.ts";
import { cleanUp, dir, file, mode, temp } from "../support/help.ts";

afterEach(cleanUp);

test("sessions that change the user's files at the same moment lose nothing", async () => {
  const home = temp(), ws = dir(home, "ws"), n = 15, all = [0, 1, 2, 3].map(i => Bun.spawn([process.execPath, join(import.meta.dir, "answers.probe.ts"), home, ws,
    String(i)], { stdin: "pipe", stdout: "pipe", stderr: "inherit" }));
  for (const p of all) expect(new TextDecoder().decode((await p.stdout.getReader().read()).value)).toBe("open\n");
  for (const p of all) { p.stdin.write("go"); await p.stdin.end(); }
  expect(await Promise.all(all.map(p => p.exited))).toEqual([0, 0, 0, 0]);
  for (let i = 0; i < 60; i++)
    expect(readFileSync(`${home}/.jharness/projects/p${i}/a/b/history`, "utf8").match(/line \d/g)?.sort()).toEqual(["line 0", "line 1", "line 2", "line 3"]);
  const names = all.flatMap((_, i) => Array.from({ length: n }, (_, k) => `${i}-${k}`)), trust = TrustStore.load(home), rules = ProjectRules.load(home, ws);
  expect(names.filter(x => trust.trusted(`${ws}/${x}`) !== true), "trust answers").toEqual([]);
  expect(names.filter(x => !rules.allows({ api: "writeFile", kind: "write", summary: "", detail: { path: x } })), "always answers").toEqual([]);
  const lines = readFileSync(home + "/.jharness/network.rules", "utf8").split("\n").filter(l => l !== "").sort();
  expect(lines).toEqual(names.map(x => x.split("-")).filter(([, k]) => Number(k) % 3 !== 0).map(([i, k]) => `allow h${k}.s${i}.org`).sort());
  expect(JSON.parse(readFileSync(home + "/.jharness/settings.json", "utf8")))
    .toEqual({ ui: { theme: "dracula", waitingLine: false, thinking: "show", events: "all" } });
  expect(readdirSync(home + "/.jharness", { recursive: true }).filter(f => String(f).endsWith(".tmp")), "nothing is left over").toEqual([]);
}, 30_000);

describe("sessions open at once", () => {
  test("each keeps the others' trust answers, and never brings one back", () => {
    const home = temp(), a = dir(home, "a"), b = dir(home, "b"), one = TrustStore.load(home), two = TrustStore.load(home);
    one.record(a, true, new Map([["go", "1"]]));
    two.record(b, true);
    expect([a, b].map(w => TrustStore.load(home).trusted(w))).toEqual([true, true]);
    // The user takes the first one back in another session, or by hand; what the first session knew doesn't count.
    two.record(a, false);
    one.record(b, true);
    expect(TrustStore.load(home).trusted(a)).toBe(false);
    one.confirmTools(a, new Map([["go", "2"]]));
    expect([TrustStore.load(home).trusted(a), TrustStore.load(home).confirmedTools(a).size]).toEqual([false, 0]);
    file(TrustStore.fileFor(home), '{"projects":{}}');
    one.confirmTools(a, new Map([["go", "2"]]));
    expect(TrustStore.load(home).trusted(a)).toBeNull();
  });
  test("each keeps the others' always answers, and never brings one back", () => {
    const home = temp(), ws = dir(home, "ws"), f = ProjectRules.fileFor(home, ws), one = ProjectRules.load(home, ws), two = ProjectRules.load(home, ws);
    one.add({ kind: "write", key: "one.txt" });
    two.add({ kind: "write", key: "two.txt" });
    expect(readFileSync(f, "utf8")).toBe('{"allow":[{"kind":"write","path":"one.txt"},{"kind":"write","path":"two.txt"}]}\n');
    file(f, '{"allow":[]}');
    one.add({ kind: "write", key: "three.txt" });
    expect(readFileSync(f, "utf8")).toBe('{"allow":[{"kind":"write","path":"three.txt"}]}\n');
    two.add({ kind: "write", key: "three.txt" });
    expect(readFileSync(f, "utf8"), "once").toBe('{"allow":[{"kind":"write","path":"three.txt"}]}\n');
  });
  test("a file that was damaged meanwhile stops the change and stays as it is", () => {
    const home = temp(), ws = dir(home, "ws"), trust = TrustStore.load(home), rules = ProjectRules.load(home, ws), f = ProjectRules.fileFor(home, ws);
    file(TrustStore.fileFor(home), "{oops");
    expect(() => trust.record(ws, true)).toThrow(TrustStore.fileFor(home) + ": ");
    expect(readFileSync(TrustStore.fileFor(home), "utf8")).toBe("{oops");
    for (const text of ["{oops", '{"allow":[{"kind":"everything"}]}']) {
      file(f, text);
      expect(() => rules.add({ kind: "write", key: text.length + ".txt" })).toThrow(f + ": ");
      expect(readFileSync(f, "utf8")).toBe(text);
    }
  });
});

describe("the lock", () => {
  test("a folder that another program keeps locked gives an error, not a change", () => {
    const home = temp(), f = home + "/.jharness/x.json";
    changeJson(f, () => ({ a: 1 }));
    const held = openSync(home + "/.jharness", "r"), start = performance.now();
    expect(lock(held)).toBe("ours");
    expect(() => changeJson(f, () => ({ a: 2 }))).toThrow(`another jharness is changing files in ${home}/.jharness; nothing was written`);
    expect(performance.now() - start).toBeLessThan(4000);
    expect(readFileSync(f, "utf8")).toBe('{"a":1}\n');
  }, 10_000);
  test("goes with an error in the change, and the file is the user's alone", () => {
    const home = temp(), d = home + "/.jharness/projects/p", f = d + "/x.json";
    expect(() => changeJson(f, () => { throw new Error("no"); })).toThrow("no");
    changeJson(f, now => ({ was: now }));
    expect(readFileSync(f, "utf8")).toBe('{"was":null}\n');
    expect([f, d, home + "/.jharness"].map(mode)).toEqual(["600", "700", "700"]);
    mkdirSync(home + "/plain");
    expect(alone(home + "/plain", () => 5)).toBe(5);
  });
});
