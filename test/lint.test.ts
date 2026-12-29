// Holds bunfig.toml to its word: what only its owning module may do is refused however it is written, each file's permission is needed, and what is off says
// why. Bun's own rules are only planted once, to see that they are on.
import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BASE, BUNFIG, lint, MORE, OWNED, permissions } from "./support/permissions.ts";

const ROOT = join(import.meta.dir, ".."), FOLDERS = ["src", "test", "compare", "scripts"];

interface Found { rule: string; line: number; message: string }
/** What `bun lint` reports, by file. */
function found(cwd: string, args: readonly string[], config: readonly string[] = []): Map<string, Found[]> {
  const p = Bun.spawnSync([process.execPath, ...config, "lint", "--all", "--no-ignore", "-f", "json", ...args], { cwd, stdout: "pipe", stderr: "pipe", env: { PATH: process.env["PATH"] } });
  if (p.exitCode !== 0 && p.exitCode !== 1) throw new Error(p.stderr.toString());
  const files = JSON.parse(p.stdout.toString()) as { filePath: string; messages: { ruleId: string | null; line: number; message: string }[] }[];
  return new Map(files.map(f => [f.filePath.slice(cwd.length + 1), f.messages.map(m => ({ rule: (m.ruleId ?? "").replace("@typescript-eslint/no-restricted", "no-restricted"), line: m.line, message: m.message }))]));
}
const made: string[] = [];
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
/** A small repository with these files under the rules of this one. */
function planted(files: Record<string, string>): string {
  mkdirSync(join(ROOT, "work"), { recursive: true });
  const d = mkdtempSync(join(ROOT, "work", "lint-"));
  made.push(d);
  for (const f of ["bunfig.toml", "tsconfig.json"]) cpSync(join(ROOT, f), join(d, f));
  for (const [f, text] of Object.entries(files)) { mkdirSync(dirname(join(d, f)), { recursive: true }); writeFileSync(join(d, f), text); }
  return d;
}

/** Each on a line of its own, by what it needs: a rule, and the name that a list would have to hold. The first 22 all went round the regular expressions that this was checked with before. */
const WAYS: readonly (readonly [string, string, string])[] = [
  ["no-restricted-syntax", "", "{ const { spawn } = Bun; spawn(['x']); }"],
  ["no-restricted-properties", "Bun.spawn", 'Bun["spawn"](["x"]);'],
  ["no-restricted-syntax", "", "{ const B = Bun; B.spawn(['x']); }"],
  ["no-restricted-imports", "bun", 'import * as b1 from "bun";'],
  ["no-restricted-imports", "bun", 'import b2 from "bun";'],
  ["no-restricted-imports", "child_process", 'import { spawn as s1 } from "child_process";'],
  ["no-restricted-globals", "globalThis", "globalThis.fetch('u');"],
  ["no-restricted-globals", "fetch", "{ const f = fetch; f('u'); }"],
  ["no-restricted-globals", "EventSource", "new EventSource('u');"],
  ["no-restricted-imports", "https", 'import h1 from "https";'],
  ["no-restricted-imports", "net", 'import { connect as c1 } from "net";'],
  ["no-restricted-globals", "Function", "Function('s')();"],
  ["no-restricted-syntax", "", "(() => {}).constructor('s')();"],
  ["no-restricted-globals", "eval", "(0, eval)('s');"],
  ["no-restricted-imports", "vm", 'import v1 from "vm";'],
  ["no-restricted-properties", "process.env", 'process["env"];'],
  ["no-restricted-syntax", "", "{ const { env } = process; env; }"],
  ["no-restricted-imports", "node:process", 'import { env as e1 } from "node:process";'],
  ["no-restricted-globals", "Worker", "new Worker('u');"],
  ["no-restricted-syntax", "", 'await import("child_process");'],
  ["no-restricted-globals", "require", 'require("child_process");'],
  ["no-restricted-properties", "Bun.spawn", 'const a = "/*"; Bun.spawn(["x"]); const b = "*/";'],
  // What was caught before, and more ways.
  ["no-restricted-properties", "Bun.spawn", "Bun.spawn(['x']);"], ["no-restricted-properties", "Bun.spawn", "Bun?.spawn(['x']);"],
  ["no-restricted-properties", "Bun.spawnSync", "Bun.spawnSync(['x']);"], ["no-restricted-properties", "Bun.$", "Bun.$`x`;"],
  ["no-restricted-syntax", "", "Bun[('sp' + 'awn') as 'spawn'](['x']);"], ["no-restricted-syntax", "", "(Bun as any).spawn(['x']);"],
  ["no-restricted-syntax", "", "Bun!.spawn(['x']);"], ["no-restricted-syntax", "", "Reflect.get(Bun, 'spawn');"], ["no-restricted-syntax", "", "({ Bun }).Bun.spawn(['x']);"],
  ["no-restricted-syntax", "", "[process][0]!.env;"], ["no-restricted-syntax", "", "((p = process) => p.env)();"],
  ["no-restricted-properties", "Bun.env", "Bun.env;"], ["no-restricted-properties", "Bun.serve", "Bun.serve({ fetch: () => new Response() });"],
  ["no-restricted-properties", "Bun.connect", "Bun.connect({} as never);"], ["no-restricted-properties", "Bun.listen", "Bun.listen({} as never);"],
  ["no-restricted-properties", "Bun.udpSocket", "Bun.udpSocket({});"], ["no-restricted-properties", "Bun.sql", "Bun.sql;"],
  ["no-restricted-properties", "Bun.s3", "Bun.s3;"], ["no-restricted-properties", "Bun.write", "Bun.write('f', '');"], ["no-restricted-properties", "Bun.plugin", "Bun.plugin({} as never);"],
  ["no-restricted-properties", "process.kill", "process.kill(1);"], ["no-restricted-properties", "process.getBuiltinModule", "process.getBuiltinModule('child_process');"],
  ["no-restricted-properties", "process.dlopen", "process.dlopen({}, 'f');"], ["no-restricted-properties", "process.binding", "(process as never as { binding: any }) && process.binding('x');"],
  ["no-restricted-imports", "node:child_process", 'import { spawn as s2 } from "node:child_process";'], ["no-restricted-imports", "node:child_process", 'export { exec } from "node:child_process";'],
  ["no-restricted-imports", "node:child_process", 'export * from "node:child_process";'], ["no-restricted-imports", "node:cluster", 'import "node:cluster";'],
  ["no-restricted-imports", "node:net", 'import n1 from "node:net";'], ["no-restricted-imports", "node:tls", 'import t1 from "node:tls";'],
  ["no-restricted-imports", "node:http", 'import h2 from "node:http";'], ["no-restricted-imports", "node:https", 'import "node:https";'], ["no-restricted-imports", "node:http2", 'import h3 from "node:http2";'],
  ["no-restricted-imports", "node:dgram", 'import d1 from "node:dgram";'], ["no-restricted-imports", "node:dns", 'import d2 from "node:dns";'],
  ["no-restricted-imports", "node:dns/promises", 'import d3 from "node:dns/promises";'], ["no-restricted-imports", "node:vm", 'import v2 from "node:vm";'],
  ["no-restricted-imports", "bun:jsc", 'import j1 from "bun:jsc";'], ["no-restricted-imports", "node:worker_threads", 'import w1 from "node:worker_threads";'],
  ["no-restricted-imports", "bun:ffi", 'import { dlopen } from "bun:ffi";'], ["no-restricted-imports", "node:module", 'import { createRequire } from "node:module";'],
  ["no-restricted-imports", "bun:sqlite", 'import q1 from "bun:sqlite";'], ["no-restricted-imports", "a-package", 'import p1 from "a-package";'],
  ["no-restricted-globals", "fetch", "await fetch('u');"], ["no-restricted-globals", "WebSocket", "new WebSocket('u');"], ["no-restricted-globals", "XMLHttpRequest", "new XMLHttpRequest();"],
  ["no-restricted-globals", "Function", "new Function('s');"], ["no-restricted-globals", "eval", "eval('s');"], ["no-restricted-globals", "ShadowRealm", "new ShadowRealm();"],
  ["no-restricted-globals", "global", "global.fetch('u');"], ["no-restricted-globals", "self", "self.fetch('u');"], ["no-restricted-globals", "module", "module.require('fs');"],
  ["no-restricted-globals", "WebAssembly", "new WebAssembly.Module(new Uint8Array());"], ["no-restricted-globals", "WebAssembly", "{ const { compile } = WebAssembly; compile; }"],
  ["no-restricted-syntax", "", 'import.meta.require("child_process");'], ["no-restricted-syntax", "", "import.meta.env;"], ["no-restricted-syntax", "", 'import.meta["env"];'],
  ["no-restricted-syntax", "", "{ const { env } = import.meta; env; }"],
  ["no-restricted-syntax", "", 'await import("node:net");'], ["no-restricted-syntax", "", "await import(`node:${'net'}`);"], ["no-restricted-syntax", "", "{ const m = 'node:net'; await import(m); }"],
  ["no-restricted-syntax", "", "(() => {})['constructor'];"], ["no-restricted-syntax", "", "{ const { constructor: C } = () => {}; C('s'); }"], ["no-restricted-syntax", "", "Reflect.get(() => {}, 'constructor');"],
  ["no-restricted-syntax", "", 'import { homedir } from "node:os";'], ["no-restricted-syntax", "", "homedir();"], ["no-restricted-syntax", "", "os.homedir();"], ["no-restricted-syntax", "", 'os["homedir"]();'],
  ["no-restricted-syntax", "", "({ rejectUnauthorized: false });"], ["no-restricted-syntax", "", "({ 'checkServerIdentity': () => undefined });"], ["no-restricted-syntax", "", "'NODE_TLS_REJECT_UNAUTHORIZED';"],
  ["no-restricted-syntax", "", "({ posix_spawn: { args: [] } });"], ["no-restricted-syntax", "", "({ execve: { returns: 'i32', args: [] } });"],
  // Found in review: a value of a class, any name for node:os, what the engine's program requires, a global declared again or taken from globalThis, a name inside a text.
  ["no-restricted-syntax", "", "class C1 { readonly b = Bun; }"], ["no-restricted-syntax", "", "class C2 { static #p = process; }"], ["no-restricted-syntax", "", "class C3 { [process] = 1; }"],
  ["no-restricted-syntax", "", "system.homedir();"], ["no-restricted-syntax", "", "{ const { homedir: h } = nodeOs; h(); }"], ["no-restricted-syntax", "", 'export { homedir } from "node:os";'],
  ["no-restricted-syntax", "", '(require("node:child_process") as { spawnSync: (c: string) => unknown }).spawnSync("id");'], ["no-restricted-syntax", "", 'require("../../process/runner.ts");'],
  ["no-restricted-syntax", "", "{ const load = require; load('node:net'); }"], ["no-restricted-syntax", "", "require.resolve('node:net');"],
  ["no-restricted-syntax", "", "{ declare function fetch(u: string): Promise<Response>; void fetch('u'); }"], ["no-restricted-syntax", "", "{ declare const WebSocket: any; new WebSocket('u'); }"],
  ["no-restricted-syntax", "", "declare global { var other: any; }"],
  ["no-restricted-syntax", "", "globalThis.Bun.spawn(['id']);"], ["no-restricted-syntax", "", "globalThis['fetch']('u');"], ["no-restricted-syntax", "", "{ const { process: p } = globalThis; p; }"],
  ["no-restricted-syntax", "", "run('NODE_TLS_REJECT_UNAUTHORIZED=0');"], ["no-restricted-syntax", "", "run(`NODE_TLS_REJECT_UNAUTHORIZED=${0}`);"],
  ["no-restricted-properties", "Bun.file", "Bun.file('s3://bucket/key');"],
  ["no-restricted-syntax", "", 'import { go } from "../../assets/helper.ts";'], ["no-restricted-syntax", "", 'export * from "../../examples/helper.ts";'],
  ["no-restricted-syntax", "", 'export { go as g3 } from "../../assets/helper.ts";'],
  ["no-restricted-syntax", "", 'await import("../../assets/helper.ts");'], ["no-restricted-syntax", "", 'import { go as g2 } from "../../assets/helper.ts" with { type: "ts" };'],
  ["bun/no-restricted-text", "", "run('sh');"], ["bun/no-restricted-text", "", '["/bin/bash", "-c"];'], ["bun/no-restricted-text", "", "run(`/usr/bin/zsh`);"],
];
/** What may stand anywhere. */
const FINE = `import { Socket } from "./x.ts"; import type { Server } from "node:net"; import type { Subprocess } from "bun"; import { userInfo } from "node:os";
userInfo().homedir; process.platform; process.stdout.write("fetch"); await Bun.sleep(1); new URL("./x.ts", import.meta.url); await import("./x.ts"); import t from "../../assets/t.js" with { type: "text" };
const x = (e: Error, o: { readonly process: number; Bun?: Bun.Encoding }) => [e.constructor === Error, e.constructor.name, { process: 1 }];
class A { process = 1; static Bun = "x"; constructor(readonly fetch: () => void) { this.fetch(); } }
`;
/** The ways as a file's text. One that needs a type is left out of JavaScript, which couldn't be read with it. */
const typed = (way: string): boolean => / as |!\.|\bdeclare |readonly /.test(way), plants = (file: string): string => WAYS.map(w => file.endsWith(".js") && typed(w[2]) ? "" : w[2]).join("\n") + "\n";

describe("LintTest: what a module may do", () => {
  test("everyWayToDoMoreIsRefusedWhereItMayNotBeDone", () => {
    const f = found(planted({ "src/agent/planted.ts": plants("planted.ts"), "src/agent/planted.js": "require('net'); const { spawn } = Bun; fetch('u');\n", "src/agent/x.ts": FINE }), ["src"]);
    const at = f.get("src/agent/planted.ts")!, missed = WAYS.filter(([rule, name], i) => !at.some(m => m.line === i + 1 && m.rule === rule && m.message.includes(name)));
    expect(missed.map(w => w[2])).toEqual([]);
    expect(f.get("src/agent/planted.js")!.filter(m => OWNED.test(m.rule)).map(m => m.rule).sort(), "the same in JavaScript").toEqual(["no-restricted-globals", "no-restricted-globals", "no-restricted-properties", "no-restricted-syntax", "no-restricted-syntax"]);
    expect(f.get("src/agent/x.ts")!.filter(m => OWNED.test(m.rule))).toEqual([]);
  });
  test("a type that has the name of a global doesn't hide it", () => {
    const names = (BASE["no-restricted-globals"] as string[]).slice(1).filter(n => n !== "eval"), ways = (n: string): string[] => [`import type { ${n} } from "./x.ts";`, `import { type x as ${n} } from "./x.ts";`, `import type ${n} from "./x.ts";`, `import type * as ${n} from "./x.ts";`];
    const threads = ['import type { Worker } from "node:worker_threads";', 'import { type Worker } from "node:worker_threads";'];
    const f = found(planted(Object.fromEntries([...names.flatMap(ways), ...threads].map((w, i) => [`src/agent/w${i}.ts`, w + "\n"]))), ["src"]);
    expect(names.length).toBeGreaterThan(10);
    expect([...f].filter(([, all]) => !all.some(m => m.rule === "no-restricted-syntax")).map(([file]) => file)).toEqual([]);
    expect(f.size).toBe(names.length * 4 + 2);
  });
  test("aFileThatMayDoMoreMayDoOnlyThat", () => {
    const all = [...new Set(MORE.flatMap(o => o.files))], f = found(planted(Object.fromEntries(all.map(p => [p, plants(p)]))), ["src"]);
    for (const p of all) {
      const may = new Map(permissions.filter(x => x.file === p).map(x => [x.rule, x.names])), at = f.get(p)!;
      for (const [i, [rule, name, way]] of WAYS.entries()) {
        const is = at.some(m => m.line === i + 1 && m.rule === rule), allowed = (may.get(rule) ?? []).includes(name);
        if (p.endsWith(".js") && typed(way)) continue;
        expect(is, `${p}: ${way}`).toBe(!allowed);
      }
    }
  });
  test("sideEffectsStayInTheirModulesAndEachPermissionIsNeeded", () => {
    // The rules for all of src, without the files that may do more. Nor is a comment heard: none may turn these off.
    const d = planted({}), config = join(d, "strict.toml"), start = BUNFIG.indexOf("\n# What only its owning"), end = BUNFIG.indexOf("\n[[lint.overrides]]", BUNFIG.indexOf('files = ["src/**"]'));
    writeFileSync(config, "[lint]\ntypeAware = false\n" + BUNFIG.slice(start, end));
    const f = found(ROOT, ["--no-inline-config", "src"], [`--config=${config}`]);
    expect(permissions.length).toBeGreaterThan(20);
    expect(permissions.filter(p => p.names.length === 0), "an entry that allows nothing").toEqual([]);
    expect(permissions.flatMap(p => p.names.filter(n => !f.get(p.file)?.some(m => m.rule === p.rule && m.message.includes(n))).map(n => `${p.file} no longer needs ${p.rule} ${n}`))).toEqual([]);
    const extra = [...f].flatMap(([file, all]) => all.filter(m => OWNED.test(m.rule) && !permissions.some(p => p.file === file && p.rule === m.rule && p.names.some(n => m.message.includes(n))))
      .map(m => `${file}:${m.line} ${m.message}`));
    expect(extra, "used, and not allowed, whatever a comment says").toEqual([]);
  });
  test("a permission is for files by their name, once for each rule", () => {
    for (const o of lint.overrides) expect([Object.keys(o).sort(), Object.keys(o.rules).filter(k => k.includes("*"))], "no file left out, no group of rules").toEqual([["files", "rules"], []]);
    for (const o of MORE) for (const f of o.files) expect(existsSync(join(ROOT, f)), f).toBe(true);
    const all = permissions.map(p => `${p.file} ${p.rule}`);
    expect(all.length).toBe(new Set(all).size);
    for (const [r, v] of Object.entries(BASE)) expect(Array.isArray(v) && v[0] === "error", r).toBe(true);
    expect(MORE.flatMap(o => Object.entries(o.rules)).filter(([r, v]) => !OWNED.test(r) || r !== "bun/no-restricted-text" && (v as unknown[])[0] !== "error")).toEqual([]);
  });
});

/** Each file with code in the folders that are linted. */
const CODE = FOLDERS.flatMap(d => (readdirSync(join(ROOT, d), { recursive: true }) as string[]).map(f => join(d, f))).filter(f => /\.[cm]?[jt]s$/.test(f)).sort();
describe("the other rules", () => {
  test("a warning fails the check, and the rules that need types are on", () => { expect([lint.maxWarnings, lint.typeAware]).toEqual([0, true]); });
  test("no file is left out", () => {
    const p = Bun.spawnSync([process.execPath, "lint", "--list-files"], { cwd: ROOT, stdout: "pipe", stderr: "pipe", env: { PATH: process.env["PATH"] } });
    expect(p.stdout.toString().trim().split("\n").map(f => f.slice(ROOT.length + 1)).sort()).toEqual(CODE);
  });
  test("find a promise nobody awaits, a callback, a field and an await that do nothing", () => {
    const f = found(planted({ "src/a.ts": `const later = async (): Promise<number> => { await Promise.resolve(); return 1; };
later();
[1].forEach(async () => { await later(); });
export class A { #unused = 1; }
await 5;
void later();
` }), ["src"]).get("src/a.ts")!;
    expect(f.map(m => `${m.line} ${m.rule}`).sort()).toEqual(["2 @typescript-eslint/no-floating-promises", "3 @typescript-eslint/no-misused-promises", "4 no-unused-private-class-members",
      "5 @typescript-eslint/await-thenable"]);
  });
  test("one that is off says why", () => {
    const lines = BUNFIG.split("\n"), off = lines.flatMap((l, i) => / = "off"$/.test(l) ? [i] : []);
    expect(off.length).toBeGreaterThan(5);
    // The comment stands above the rule, or above the group or the override that the rule is in.
    const why = (i: number): boolean => { let at = i - 1; while (/ = "off"$|^\[|^files = /.test(lines[at]!)) at--; return /^# \S.{20,}/.test(lines[at]!); };
    expect(off.filter(i => !why(i)).map(i => lines[i])).toEqual([]);
  });
  test("a comment that turns one off names it, for one line, and says why", () => {
    const comments = CODE.filter(f => f !== "test/lint.test.ts").flatMap(f => readFileSync(join(ROOT, f), "utf8").split("\n").filter(l => /\b(es|ox)lint-(disable|enable)|\/\*\s*eslint\b|@ts-(ignore|nocheck|expect-error)/.test(l)).map(l => `${f}: ${l.trim()}`));
    expect(comments.length).toBeGreaterThan(5);
    expect(comments.filter(c => !/: \/\/ (eslint-disable-next-line [\w@/-]+ -- |@ts-expect-error TS\d+: )\S.{8,}$/.test(c))).toEqual([]);
  });
});
