// scripts/mutants.ts: it plants nothing where a fault could end the user's processes, what it plants elsewhere stays behind its wall, and it finds a hole in the tests.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { NOT_BESIDE, chosen, controlled, CONTROLS, listed, mutants, places, plainLimit, second, stale, testsOf, UNKNOWN_MS, wall, where, worth } from "../scripts/mutants.ts";
import type { FileResult, Machine, Options } from "../scripts/mutants.ts";
import { modules } from "../scripts/modules.ts";
import { cleanUp, dir, file, link, temp } from "./support/help.ts";

afterEach(cleanUp);
// Some of these start the linter forty times.
setDefaultTimeout(60_000);
const ROOT = join(import.meta.dir, ".."), LINUX = process.platform === "linux";
const mine: Machine = { platform: "linux", env: {}, bwrap: "/usr/bin/bwrap" }, ci: Machine = { ...mine, env: { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted" } };
/** A repository with these files. */
function repo(files: Record<string, string>): string {
  const root = realpathSync(temp());
  for (const [f, text] of Object.entries(files)) file(join(root, f), text);
  expect(Bun.spawnSync(["git", "init", "-q"], { cwd: root }).exitCode).toBe(0);
  return root;
}

describe("a file that may start or end processes", () => {
  const REFUSED = "planted on CI only";
  test("is refused outside CI, each that the linter lets do so", () => {
    const rules = Bun.TOML.parse(readFileSync(join(ROOT, "bunfig.toml"), "utf8")) as { lint: { overrides: { files: string[]; rules: Record<string, unknown> }[] } };
    const may = rules.lint.overrides.filter(o => { const r = JSON.stringify([o.rules["no-restricted-properties"], o.rules["no-restricted-imports"]]); return /"(kill|spawn|spawnSync)"|bun:ffi/.test(r); })
      .flatMap(o => o.files);
    expect(may).toContain("src/process/runner.ts");
    expect(may).toContain("src/cli/main.ts");
    expect(may.length).toBeGreaterThan(10);
    for (const f of may) expect(() => places(ROOT, [f], mine), f).toThrow(REFUSED);
    for (const f of ["src/process/any.ts", "src/engine/any.ts", "src/engine/worker/realm.js"]) expect(() => where(f, false, mine), f).toThrow(REFUSED);
  });
  test("is refused by what it says and by where it really lies", () => {
    const root = repo({ "src/process/a.ts": "export const a = 1;\n", "src/net/b.ts": "export const b = 1;\n" });
    link(join(root, "src/net/linked.ts"), "../process/a.ts");
    dir(root, "src/net");
    for (const f of ["src/net/linked.ts", "src/net/../process/a.ts", "./src/process/a.ts"]) expect(() => places(root, [f], mine), f).toThrow(REFUSED);
    for (const code of ["process.kill(1);", 'process["kill"](1);', "const { kill } = process;", "const { kill: end } = process;", "Bun.spawn([]);", "Bun.spawnSync([]);",
      'import { dlopen } from "bun:ffi";', 'import * as c from "node:child_process";', 'await import("child_process");', 'export * from "bun:ffi";',
      'import { kill } from "node:process";', 'import { kill as end } from "process";', 'import { spawn } from "bun";', 'import { $ } from "bun";', 'import * as b from "bun";',
      'import p from "node:process";', 'export { kill } from "node:process";', 'export * from "bun";', "Bun.$`true`;", "process[`kill`](1);",
      'process["ki" + "ll"](1);', "const { [`kill`]: end } = process;", 'const { ["ki" + "ll"]: end } = process;', "const p = process;",
      "globalThis.process.pid;", 'globalThis["Bun"].version;', 'require("node:child_process").exec("true");', "require(`child_process`);",
      'process.getBuiltinModule("node:child_process");',
      'const { getBuiltinModule } = process;', 'const m = "bun:ffi"; await import(m);', 'await import("bun");']) {
      file(join(root, "src/net/c.ts"), code);
      expect(() => places(root, ["src/net/c.ts"], mine), code).toThrow(REFUSED);
    }
    for (const code of ["process.pid;", 'process["pid"];', "Bun.version;", 'import { version } from "bun";', "const { pid } = o;", "o.process;",
      "const o = { process: 1 };", "interface T { process: number }", "const s = `child ${1} process`;", 'await import("./b.ts");']) {
      file(join(root, "src/net/c.ts"), code);
      expect(places(root, ["src/net/c.ts"], mine).get("src/net/c.ts")!.where, code).toBe("wall");
    }
    expect(places(root, ["src/net/b.ts"], mine).get("src/net/b.ts")!.where).toBe("wall");
    for (const f of ["test/a.ts", "src", "../x/src/a.ts", "/src/a.ts"]) expect(() => where(f, false, ci), f).toThrow("no file of src");
  });
  test("may be tried on GitHub's own machines, and nowhere else", () => {
    expect(where("src/process/a.ts", true, ci)).toBe("ci");
    for (const env of [{}, { CI: "true" }, { GITHUB_ACTIONS: "true" }, { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "self-hosted" }, { RUNNER_ENVIRONMENT: "github-hosted" }])
      expect(() => where("src/process/a.ts", false, { ...mine, env }), JSON.stringify(env)).toThrow(REFUSED);
  });
  test("any other is refused where no wall can be built", () => {
    for (const m of [{ ...mine, bwrap: null }, { ...mine, platform: "darwin" }]) expect(() => where("src/net/a.ts", false, m)).toThrow("only behind a wall");
  });
});

test("the places of a file, each with a fault that is still a program", () => {
  const code = 'type T = true;\nexport const f = (a: number, b?: { c: boolean }): unknown => {\n  if (!b || a < 1) return a - 1 >= 2;\n  return b.c && true ? a + 1 : b ?? a === 3;\n};\n';
  const root = repo({ "src/a.ts": code }), all = places(root, ["src/a.ts"], mine).get("src/a.ts")!.places;
  expect(all.map(p => `${p.line}:${p.column} ${p.code} → ${p.fault}`)).toEqual([
    "3:7 !b → (!!(b))", "3:7 !b || a < 1 → ((!b || a < 1), true)", "3:7 !b || a < 1 → ((!b || a < 1), false)", "3:7 !b || a < 1 → ((!b) && (a < 1))", "3:13 a < 1 → ((a) <= (1))",
    "3:27 a - 1 → ((a) + (1))", "3:27 a - 1 >= 2 → ((a - 1) > (2))",
    "4:10 b.c && true → ((b.c) || (true))", "4:17 true → false", "4:24 a + 1 → ((a) - (1))", "4:32 b ?? a === 3 → ((b) && (a === 3))", "4:37 a === 3 → ((a) !== (3))"]);
  // And so is each control: the code of the place in parentheses, which is the same program.
  const built = (at: string): string => new Bun.Transpiler({ loader: "ts", minifyWhitespace: true }).transformSync(at);
  for (const p of all) {
    expect(() => built(code.slice(0, p.start) + p.fault + code.slice(p.end)), p.fault).not.toThrow();
    expect(built(`${code.slice(0, p.start)}(${p.code})${code.slice(p.end)}`), p.code).toBe(built(code));
  }
});

test("the tests of a file are those that load it, through others too", () => {
  const root = repo({ "src/a.ts": "export const a = 1;\n", "src/b.ts": 'export * from "./a.ts";\n', "test/help.ts": 'import { a } from "../src/b.ts"; export const h = a;\n',
    "test/far.test.ts": 'import { h } from "./help.ts"; h;\n', "test/late.test.ts": 'await import("../src/a.ts");\n', "test/other.test.ts": "export {};\n" });
  const of = testsOf(modules(root, ["src", "test"]));
  expect([...of.get("src/a.ts")!].sort()).toEqual([["test/far.test.ts", 3], ["test/late.test.ts", 1]]);
  expect([...of.get("src/b.ts")!]).toEqual([["test/far.test.ts", 2]]);
});

test("a fault is tried with the nearest tests first, then the fastest, and one that takes too long leaves its room to the next", () => {
  const far = new Map([["far", 2], ["long", 1], ["slow", 1], ["quick", 1]]), known = new Map([["far", 20], ["long", 900], ["slow", 60], ["quick", 10]]);
  expect(chosen(far, known, 100)).toEqual(["quick", "slow", "far"]);
  expect(chosen(far, known, 10_000)).toEqual(["quick", "slow", "long", "far"]);
  expect(chosen(new Map([["new", 1]]), known, UNKNOWN_MS - 1), "one that CI hasn't measured isn't taken for a quick one").toEqual([]);
});

test("a test file that CI hasn't measured gets the time of a long one before it counts as failing without a fault", () => {
  // gitwords.test.ts had no time yet and takes 44 s on GitHub: with the limit of a quick one, 35 s, a night was red by chance.
  expect(plainLimit(undefined)).toBeGreaterThan(4 * 44_000);
  expect([plainLimit(100), plainLimit(20_000)]).toEqual([35_000, 110_000]);
});

test("a file's own tests aren't left out for their time: those that import it, are named for it, or are a suite of its folder", () => {
  const own = ["test/cli/b.test.ts", "test/host/rules.model.test.ts", "test/security/leaksuite.test.ts"];
  const far = new Map([["test/security/a.test.ts", 1], [own[0]!, 1], [own[1]!, 3], [own[2]!, 4], ["test/net/suite.test.ts", 4], ["test/cli/far.test.ts", 2]]);
  expect(second("src/security/rules.ts", far, ["test/security/a.test.ts"])).toEqual(own);
});
test("a test that can't run beside itself is in neither round, however near", () => {
  for (const [t, why] of NOT_BESIDE) {
    expect(existsSync(join(ROOT, t)), t).toBe(true);
    expect(why.length).toBeGreaterThan(20);
    const far = new Map([[t, 1], ["test/process/a.test.ts", 2]]);
    expect([chosen(far, new Map(), 60_000), second("src/process/runner.ts", far, [])]).toEqual([["test/process/a.test.ts"], []]);
  }
});
test("a reason is for one place only, by what is around it, and by which of several alike", () => {
  const line = "    if (a) return false;\n", one = `  #one(a: number): boolean {\n${line}    return true;\n  }\n`;
  const root = repo({ "src/a.ts": `export class C {\n${one}  two = (a: number): boolean => {\n${line}${line}    return this.#one(a);\n  };\n}\n` });
  const found = listed(root, ["src/a.ts"]), entry = { file: "src/a.ts", within: "if (a) return «false»;", fault: "true", reason: "so it is" };
  expect(found.get("src/a.ts")!.places.filter(p => p.within === entry.within).map(p => `${p.line} ${p.in}`)).toEqual(["3 C.#one", "7 C.two", "8 C.two"]);
  const fits = (more: object): boolean => stale([{ ...entry, in: "", ...more }], found).length === 0;
  expect([{ in: "C.#one" }, { in: "C.two", nth: "1 of 2" }, { in: "C.two", nth: "2 of 2" }].map(fits)).toEqual([true, true, true]);
  for (const more of [{}, { in: "C" }, { in: "C.two" }, { in: "C.#one", nth: "1 of 1" }, { in: "C.two", nth: "3 of 2" }, { in: "C.two", nth: "1 of 3" },
    { in: "C.#one", reason: " " }]) expect(fits(more), JSON.stringify(more)).toBeFalse();
});

test("a test has its turn by what it notices in a second, so a slow one waits for a faster one that notices as much", () => {
  const of = (test: string, ms: number, found = 0, spent = 0, near = false): Parameters<typeof worth>[0] => ({ test, run: { ms }, near, found, spent });
  const order = (...all: Parameters<typeof worth>[0][]): string[] => all.sort((a, b) => worth(b) - worth(a)).map(r => r.test);
  expect(order(of("slow", 30_000, 20, 400_000), of("fast", 1000, 15, 20_000)), "of the two that notice").toEqual(["fast", "slow"]);
  expect(order(of("far", 1000), of("near", 1000, 0, 0, true)), "before any had a turn").toEqual(["near", "far"]);
  expect(order(of("useless", 100, 0, 30_000, true), of("slow", 9000, 20, 100_000)), "one that notices nothing goes back").toEqual(["slow", "useless"]);
});
test("controls begin with the first fault noticed, go on through the night, and are enough to find a test that fails in one of ten runs", () => {
  const at = (ms: number, faults: number): number[] => {
    const out: number[] = [];
    for (let found = 1; found <= faults; found++) if (controlled(found, ms, out.length)) out.push(found);
    return out;
  };
  expect(1 - 0.9 ** CONTROLS).toBeGreaterThan(0.9);
  expect(at(10_000, 105).length).toBe(CONTROLS);
  expect(at(200, 42).length).toBe(CONTROLS);
  expect(at(10_000, 30)).toEqual([1, 5, 10, 15, 20, 25, 30]);
  for (const ms of [200, 10_000]) expect(at(ms, 300).at(-1), "none stops").toBe(300);
});

describe.if(LINUX)("planted faults", () => {
  const SMALL = "export const small = (n: number): boolean => n < 10;\n", head = 'import { expect, test } from "bun:test";\n';
  /** A test that loads the file and asks nothing of it. */
  const LOADS = `${head}import "../src/a.ts";\ntest("x", () => { expect(1).toBe(1); });\n`;
  const plant = (root: string, files = ["src/a.ts"], o: Options = {}): Promise<FileResult[]> => mutants(root, files, { jobs: 2, walled: true, ...o });
  const left = ([r]: FileResult[]): string[] => r!.faults.filter(f => f.result === "survived").map(f => f.fault);
  test("one that only one test notices survives without that test", async () => {
    const inner = `${head}import { small } from "../src/a.ts";\ntest("far from the edge", () => { expect([small(1), small(99)]).toEqual([true, false]); });\n`,
      edge = `${head}import { small } from "../src/a.ts";\ntest("at the edge", () => { expect(small(10)).toBe(false); });\n`;
    expect(left(await plant(repo({ "src/a.ts": SMALL, "test/inner.test.ts": inner, "test/edge.test.ts": edge })))).toEqual([]);
    const hole = { "src/a.ts": SMALL, "test/inner.test.ts": inner }, reason = (within: string, why: string): Record<string, string> =>
      ({ "scripts/mutant-reasons.json": JSON.stringify([{ file: "src/a.ts", in: "small", within, fault: "((n) <= (10))", reason: why }]) });
    const at = "export const small = (n: number): boolean => «n < 10»;";
    expect(left(await plant(repo(hole)))).toEqual(["((n) <= (10))"]);
    const [r] = await plant(repo({ ...hole, ...reason(at, "nobody asks for 10") }));
    expect(r!.faults.map(f => f.reason)).toEqual(["nobody asks for 10"]);
    for (const old of [reason(at.replace("10", "11"), "gone"), reason(at, " ")])
      await expect(plant(repo({ ...hole, ...old }))).rejects.toThrow("not exactly one such place: src/a.ts");
    expect(left(await plant(repo({ "src/a.ts": SMALL, "test/other.test.ts": `${head}test("x", () => { expect(1).toBe(1); });\n` })))).toEqual(["((n) <= (10))"]);
  });
  test("a night plants a piece of a file, stops when its time is over, and leaves out what has a reason", async () => {
    const within = "export const small = (n: number): boolean => «n < 10» && n > 1;", reason = "nobody asks for 10";
    const root = repo({ "src/a.ts": within.replace(/[«»]/g, "") + "\n",
      "test/a.test.ts": `${head}import { small } from "../src/a.ts";\ntest("small", () => { expect(small(5)).toBe(true); });\n`,
      "scripts/mutant-reasons.json": JSON.stringify([{ file: "src/a.ts", in: "small", within, fault: "((n) <= (10))", reason }]) });
    const night = async (o: object): Promise<FileResult> => (await mutants(root, ["src/a.ts"], { jobs: 2, walled: true, ...o }))[0]!;
    const all = await night({ trusting: true });
    expect(all.faults.map(f => [f.result, f.tried, f.reason])).toEqual([["survived", 0, reason], ["survived", 1, null], ["survived", 1, null]]);
    const pieces = await Promise.all([[0], [1]].map(mine => night({ pieces: new Map([["src/a.ts", { of: 2, mine }]]) })));
    expect(pieces.map(p => p.places)).toEqual([3, 3]);
    expect(pieces.map(p => p.faults.map(f => f.fault))).toEqual([[all.faults[0]!.fault, all.faults[2]!.fault], [all.faults[1]!.fault]]);
    expect(await night({ until: 0 })).toMatchObject({ places: 3, faults: [], seconds: 0 });
  });
  test("one that survives the near tests has a second round with the file's own, however long they take, and the others are named", async () => {
    const own = `${head}import { small } from "../src/a.ts";\ntest("at the edge", () => { expect(small(10)).toBe(false); });\n`;
    const root = repo({ "src/a.ts": SMALL, "test/own.test.ts": own, "src/b.ts": 'export * from "./a.ts";\n', "test/far.test.ts": own.replace("a.ts", "b.ts"),
      "test/near.test.ts": LOADS,
      "scripts/test-times-Linux.json": JSON.stringify({ files: { "test/own.test.ts": 900_000, "test/far.test.ts": 900_000, "test/near.test.ts": 10 } }) });
    const [r] = await plant(root);
    expect(r!.faults.map(f => [f.result, f.by])).toEqual([["noticed", "test/own.test.ts"]]);
    expect([r!.tests, r!.notRun, r!.alone]).toEqual([["test/near.test.ts", "test/own.test.ts"], ["test/far.test.ts"], { "test/own.test.ts": 1 }]);
  });
  test("a test that fails where nothing is changed doesn't count, is named with how often, and leaves its faults to the others", async () => {
    // It passes only while its lines are counted, which is the run without a fault that all others are held against.
    const chance = `${head}import { readFileSync } from "node:fs";\nimport { small } from "../src/a.ts";\n`
      + `test("by chance", () => { small(10); expect(readFileSync("/proc/self/cmdline", "utf8")).toContain("--coverage"); });\n`;
    const edge = `${head}import { small } from "../src/a.ts";\ntest("at the edge", () => { expect(small(10)).toBe(false); });\n`;
    const cases = [[{}, "survived", null], [{ "test/edge.test.ts": edge }, "noticed", "test/edge.test.ts"]] as const;
    for (const [others, result, by] of cases) for (const ms of [10, 900_000]) {
      const [r] = await plant(repo({ "src/a.ts": SMALL, "test/chance.test.ts": chance, ...others,
        "scripts/test-times-Linux.json": JSON.stringify({ files: { "test/chance.test.ts": ms, "test/edge.test.ts": 20 } }) }));
      expect(r!.faults.map(f => [f.result, f.by])).toEqual([[result, by]]);
      expect(Object.keys(r!.controls).includes("test/chance.test.ts")).toBe(r!.without.length > 0);
      if (by === null) expect([r!.controls, r!.without, r!.leftOut]).toEqual([{ "test/chance.test.ts": { failed: 1, of: 1 } }, ["test/chance.test.ts"], []]);
    }
  });
  test("what a test had noticed before a control showed that it fails by chance is asked of the others again", async () => {
    // It stands every change but the first control, so only the second one finds it out.
    const line = "export const a = (n: number): boolean => n < 10;\n", more = "export const b = (n: number): boolean => n > 5;\n";
    const chance = `${head}import { readFileSync } from "node:fs";\nimport { a, b } from "../src/a.ts";\ntest("by chance", () => { a(1); b(1);
  const s = readFileSync("src/a.ts", "utf8");
  expect(s === ${JSON.stringify(line + more)} || s.includes("=> (n < 10);")).toBeTrue(); });\n`;
    const [r] = await mutants(repo({ "src/a.ts": line + more, "test/chance.test.ts": chance }), ["src/a.ts"], { jobs: 1, walled: true });
    expect(r!.controls).toEqual({ "test/chance.test.ts": { failed: 1, of: 2 } });
    expect(r!.faults.map(f => f.result)).toEqual(["survived", "survived"]);
    expect(r!.without).toEqual(["test/chance.test.ts"]);
  });
  test("a run that never starts is no noticed fault: it is tried again, and then nothing is said at all", async () => {
    const root = repo({ "src/a.ts": SMALL, "test/a.test.ts": LOADS }), before = process.env["PATH"], real = Bun.which("systemd-run")!;
    const at = async (fails: string): Promise<FileResult[]> => {
      const bin = temp(), count = `echo x >> ${bin}/calls\ncase $(wc -l < ${bin}/calls) in ${fails}) echo "no bus" >&2; exit 1;; esac`;
      const stand = file(join(bin, "systemd-run"), `#!/bin/bash\n${count}\nexec ${real} "$@"\n`);
      chmodSync(stand, 0o755);
      process.env["PATH"] = `${bin}:${before}`;
      try { return await mutants(root, ["src/a.ts"], { jobs: 1, walled: true }); } finally { process.env["PATH"] = before; }
    };
    // The first call is the run without a fault.
    expect((await at("2|3"))[0]!.faults.map(f => f.result)).toEqual(["survived"]);
    await expect(at("[2-9]")).rejects.toThrow("the tests can't be started here: no bus");
    await expect(at("*")).rejects.toThrow("the tests can't be started here: no bus");
  });
  test("one that keeps the test file from loading is noticed", async () => {
    const root = repo({ "src/a.ts": 'const on = true;\nif (!on) throw new Error("no");\n', "test/a.test.ts": LOADS });
    expect((await plant(root))[0]!.faults.filter(f => f.fault === "false").map(f => f.result)).toEqual(["noticed"]);
  });
  test("a run sees nothing of the environment it was started from", async () => {
    const name = "MADE_UP_KEY", root = repo({ "src/a.ts": SMALL, "test/a.test.ts": `${head}import { readdirSync, readFileSync } from "node:fs";\nimport "../src/a.ts";
test("environ", () => { for (const p of readdirSync("/proc").filter(p => /^[0-9]+$/.test(p)))
  expect(readFileSync("/proc/" + p + "/environ", "utf8")).not.toContain("${name}"); });\n` });
    process.env[name] = "x";
    try { expect((await plant(root))[0]!.leftOut).toEqual([]); } finally { delete process.env[name]; }
  });
  test("one that never ends counts as noticed, and a test that fails without a fault is left out by name", async () => {
    const root = repo({ "src/a.ts": "export const up = (n: number): number => { let i = 0; while (!(i >= n)) i++; return i; };\nexport const off = (): boolean => false;\n",
      "test/a.test.ts": `${head}import { off, up } from "../src/a.ts";\ntest("up", () => { expect(up(0)).toBe(0); });\ntest("broken", () => { expect(off()).toBe(true); });\n` });
    const [r] = await plant(root);
    expect(r!.leftOut).toEqual(["test/a.test.ts: broken"]);
    expect(r!.faults.map(f => [f.fault, f.result])).toEqual([["(!!(i >= n))", "timed out"], ["((i) > (n))", "noticed"], ["true", "survived"]]);
  });
  test("one that is still at work when all has to end counts as not tried, and so does what comes after", async () => {
    const root = repo({ "src/a.ts": "export const up = (n: number): number => { let i = 0; while (!(i >= n)) i++; return i; };\n",
      "test/a.test.ts": `${head}import { up } from "../src/a.ts";\ntest("up", () => { expect(up(0)).toBe(0); });\n` });
    const [r] = await plant(root, ["src/a.ts"], { end: Date.now() + 4000, jobs: 1 });
    expect(r!.faults.filter(f => f.result === "timed out" || f.fault === "(!!(i >= n))")).toEqual([]);
    expect(r!.places).toBeGreaterThan(r!.faults.length);
    // Left alone it would have had 5 seconds and more.
    expect(r!.seconds).toBeLessThan(5);
  });
  test("what one writes doesn't get out", async () => {
    const marker = `.mutants-${crypto.randomUUID()}`, outside = join(userInfo().homedir, marker);
    // The fault turns the write on, and the test notices only a write that really went through: in the home that is there, which is empty.
    const root = repo({ "src/a.ts": `import { existsSync, readdirSync, writeFileSync } from "node:fs";\nimport { userInfo } from "node:os";
export function write(): string { const home = userInfo().homedir, f = home + "/${marker}"; if (false) try { writeFileSync(f, "x"); return existsSync(f) + " " + readdirSync(home).includes(".ssh"); } catch { return ""; } return ""; }\n`,
    "test/a.test.ts": `${head}import { write } from "../src/a.ts";\ntest("writes", () => { expect(write()).not.toBe("true false"); });\n` });
    try {
      const [r] = await plant(root);
      expect(r!.faults.filter(f => f.fault === "((false), true)").map(f => f.result)).toEqual(["noticed"]);
      expect(existsSync(outside)).toBeFalse();
      expect(readFileSync(join(root, "src/a.ts"), "utf8")).toContain("if (false)");
    } finally { rmSync(outside, { force: true }); }
  });
  test("the wall leaves no way to the machine", async () => {
    using server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("reached") });
    const root = repo({ "src/a.ts": SMALL }), copy = join(root, "work/copy"), run = process.env["XDG_RUNTIME_DIR"] ?? "/run/user/0";
    mkdirSync(copy, { recursive: true });
    // What is above the copy is an empty folder in there, which goes with the run.
    const real = [copy, root, ROOT, "/", "/etc", "/usr", "/opt"], name = `mutants-${crypto.randomUUID()}`, kept = [copy, "/", "/etc", "/usr", "/opt"];
    const code = (folders: string[]): string => `const fs = require("node:fs"), can = f => { try { f(); return true; } catch { return false; } };
      console.log(JSON.stringify([${JSON.stringify(folders)}.filter(d => can(() => fs.writeFileSync(d + "/${name}", "x"))),
        fs.existsSync(${JSON.stringify(run + "/bus")}), fs.readdirSync("/proc").filter(p => /^\\d+$/.test(p)).length < 5, can(() => process.kill(${process.pid}, 0)),
        await fetch("http://127.0.0.1:${server.port}").then(() => true, () => false), Object.keys(process.env).sort().join()]));`;
    const says = async (...command: string[]): Promise<unknown[]> => JSON.parse(await new Response(Bun.spawn(command).stdout).text()) as unknown[];
    // The same questions without the wall, so that a "no" below is the wall's. Nothing is written there.
    expect((await says(process.execPath, "-e", code([]))).slice(0, 5)).toEqual([[], existsSync(run + "/bus"), false, true, true]);
    expect(await says(...wall(Bun.which("bwrap")!, root, copy), process.execPath, "-e", code(real))).toEqual([real.filter(d => !kept.includes(d)), false, true, false, false, "HOME,LANG,PATH,PWD,TMPDIR"]);
    expect(real.filter(d => existsSync(join(d, name)))).toEqual([]);
  });
});
