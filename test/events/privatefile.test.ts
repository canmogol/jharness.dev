import { afterEach, describe, expect, test } from "bun:test";
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { lock } from "../../src/events/libc.ts";
import { alone, aloneNow, changeJson } from "../../src/events/privatefile.ts";
import { setUserValue } from "../../src/config/settings.ts";
import { add, remove } from "../../src/net/ruleseditor.ts";
import { ProjectRules } from "../../src/security/projectrules.ts";
import { TrustStore } from "../../src/security/truststore.ts";
import { cleanUp, dir, file, mode, temp } from "../support/help.ts";

afterEach(cleanUp);

test("sessions that change the user's files at the same moment lose nothing", async () => {
  const home = temp(), ws = dir(home, "ws"), n = 15, all = [0, 1, 2, 3].map(i => Bun.spawn([process.execPath, join(import.meta.dir, "answers.probe.ts"), home, ws,
    String(i)], { stdin: "pipe", stdout: "pipe", stderr: "inherit" }));
  for (const p of all) expect(new TextDecoder().decode((await p.stdout.getReader().read()).value)).toBe("open\n");
  for (const p of all) { void p.stdin.write("go"); await p.stdin.end(); }
  expect(await Promise.all(all.map(p => p.exited))).toEqual([0, 0, 0, 0]);
  for (let i = 0; i < 60; i++)
    expect(readFileSync(`${home}/.jharness/projects/p${i}/a/b/history`, "utf8").match(/line \d/g)?.sort()).toEqual(["line 0", "line 1", "line 2", "line 3"]);
  const names = all.flatMap((_, i) => Array.from({ length: n }, (_, k) => `${i}-${k}`)), trust = TrustStore.load(home), rules = ProjectRules.load(home, ws);
  expect(names.filter(x => trust.trusted(`${ws}/${x}`) !== true), "trust answers").toEqual([]);
  expect(names.filter(x => !rules.allows({ api: "writeFile", kind: "write", summary: "", detail: { path: x } })), "always answers").toEqual([]);
  const lines = readFileSync(home + "/.jharness/network.rules", "utf8").split("\n").filter(l => l !== "").sort();
  expect(lines).toEqual(names.map(x => x.split("-")).filter(([, k]) => Number(k) % 3 !== 0).map(([i, k]) => `allow h${k}.s${i}.org`).sort());
  const settings = JSON.parse(readFileSync(home + "/.jharness/settings.json", "utf8")) as { languageServers: Record<string, unknown> };
  expect(Object.keys(settings.languageServers).sort()).toEqual(all.flatMap((_, i) => Array.from({ length: 60 }, (_, k) => `s${i}-${k}`)).sort());
  expect(readdirSync(home + "/.jharness", { recursive: true }).filter(f => String(f).endsWith(".tmp")), "nothing is left over").toEqual([]);
}, 30_000);

describe("sessions open at once", () => {
  test("each keeps the others' trust answers, and never brings one back", async () => {
    const home = temp(), a = dir(home, "a"), b = dir(home, "b"), one = TrustStore.load(home), two = TrustStore.load(home);
    await one.record(a, true, new Map([["go", "1"]]));
    await two.record(b, true);
    expect([a, b].map(w => TrustStore.load(home).trusted(w))).toEqual([true, true]);
    // The user takes the first one back in another session, or by hand; what the first session knew doesn't count.
    await two.record(a, false);
    await one.record(b, true);
    expect(TrustStore.load(home).trusted(a)).toBe(false);
    await one.confirmTools(a, new Map([["go", "2"]]));
    expect([TrustStore.load(home).trusted(a), TrustStore.load(home).confirmedTools(a).size]).toEqual([false, 0]);
    file(TrustStore.fileFor(home), '{"projects":{}}');
    await one.confirmTools(a, new Map([["go", "2"]]));
    expect(TrustStore.load(home).trusted(a)).toBeNull();
  });
  test("each keeps the others' always answers, and never brings one back", async () => {
    const home = temp(), ws = dir(home, "ws"), f = ProjectRules.fileFor(home, ws), one = ProjectRules.load(home, ws), two = ProjectRules.load(home, ws);
    await one.add({ kind: "write", key: "one.txt" });
    await two.add({ kind: "write", key: "two.txt" });
    expect(readFileSync(f, "utf8")).toBe('{"allow":[{"kind":"write","path":"one.txt"},{"kind":"write","path":"two.txt"}]}\n');
    file(f, '{"allow":[]}');
    await one.add({ kind: "write", key: "three.txt" });
    expect(readFileSync(f, "utf8")).toBe('{"allow":[{"kind":"write","path":"three.txt"}]}\n');
    await two.add({ kind: "write", key: "three.txt" });
    expect(readFileSync(f, "utf8"), "once").toBe('{"allow":[{"kind":"write","path":"three.txt"}]}\n');
  });
  test("a file that was damaged meanwhile stops the change and stays as it is", async () => {
    const home = temp(), ws = dir(home, "ws"), trust = TrustStore.load(home), rules = ProjectRules.load(home, ws), f = ProjectRules.fileFor(home, ws);
    file(TrustStore.fileFor(home), "{oops");
    await expect(trust.record(ws, true)).rejects.toThrow(TrustStore.fileFor(home) + ": ");
    expect(readFileSync(TrustStore.fileFor(home), "utf8")).toBe("{oops");
    for (const text of ["{oops", '{"allow":[{"kind":"everything"}]}']) {
      file(f, text);
      await expect(rules.add({ kind: "write", key: text.length + ".txt" })).rejects.toThrow(f + ": ");
      expect(readFileSync(f, "utf8")).toBe(text);
    }
  });
});

describe("the lock", () => {
  test("a folder that another program keeps locked gives an error, not a change", async () => {
    const home = temp(), f = home + "/.jharness/x.json";
    await changeJson(f, () => ({ a: 1 }));
    const held = openSync(home + "/.jharness", "r"), busy = `another jharness is changing files in ${home}/.jharness; nothing was written`;
    expect(lock(held)).toBe("ours");
    // The prompt lives on while an answer waits.
    let turns = 0;
    const beside = setInterval(() => { turns++; }, 10);
    await expect(changeJson(f, () => ({ a: 2 }))).rejects.toThrow(busy);
    clearInterval(beside);
    expect(turns).toBeGreaterThan(50);
    const rules = file(home + "/.jharness/network.rules", "default ask\n"), settings = file(home + "/.jharness/settings.json", "{}"), start = performance.now();
    expect(() => add(rules, "allow", "a.example.com")).toThrow(busy);
    expect(() => remove(rules, "a.example.com")).toThrow(busy);
    expect(() => setUserValue(home, "ui", "theme", "dracula")).toThrow(busy);
    expect(performance.now() - start, "a command's wait holds the prompt, so it is short").toBeLessThan(1500);
    expect([f, rules, settings].map(x => readFileSync(x, "utf8"))).toEqual(['{"a":1}\n', "default ask\n", "{}"]);
    // One that is given back in time is only waited for.
    setTimeout(() => closeSync(held), 100);
    await changeJson(f, () => ({ a: 3 }));
    expect(readFileSync(f, "utf8")).toBe('{"a":3}\n');
  }, 10_000);
  test("goes with an error in the change, and the file is the user's alone", async () => {
    const home = temp(), d = home + "/.jharness/projects/p", f = d + "/x.json";
    await expect(changeJson(f, () => { throw new Error("no"); })).rejects.toThrow("no");
    await changeJson(f, now => ({ was: now }));
    expect(readFileSync(f, "utf8")).toBe('{"was":null}\n');
    expect([f, d, home + "/.jharness"].map(mode)).toEqual(["600", "700", "700"]);
    mkdirSync(home + "/plain");
    expect([await alone(home + "/plain", () => 5), aloneNow(home + "/plain", () => 6)]).toEqual([5, 6]);
  });
});
