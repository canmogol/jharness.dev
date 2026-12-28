// The constitution's quality gates, as the original's ArchitectureTest: what only its owning module may do.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";

const SRC = import.meta.dir + "/../src/";
const ORDER: Record<string, string[]> = { events: [], engine: ["events"], reviewer: ["events"], config: ["events"], security: ["config", "events"], web: ["events"] };
ORDER["net"] = ["security", ...ORDER["security"]!];
ORDER["process"] = ["reviewer", "net", ...ORDER["net"]];
ORDER["llm"] = ORDER["process"];
ORDER["mcp"] = ORDER["lsp"] = ["process", ...ORDER["process"]];
ORDER["host"] = ["engine", "mcp", "lsp", "llm", "process", ...ORDER["process"]];
ORDER["agent"] = ["host", ...ORDER["host"]];
ORDER["cli"] = ["agent", "web", ...ORDER["agent"]];

const files = (readdirSync(SRC, { recursive: true }) as string[]).filter(f => /\.[tj]s$/.test(f)).sort();
/** Without comments, so that prose may name what code may not. */
const code = (f: string): string => readFileSync(SRC + f, "utf8").replace(/\/\*[^]*?\*\//g, "").replace(/(^|[\s;{}(,])\/\/.*$/gm, "$1");

const RULES: { name: string; pattern: RegExp; allowed: string[] }[] = [
  { name: "process start", pattern: /\bBun\s*\.\s*(spawn|spawnSync|\$)|node:child_process|\bimport\s*\{[^}]*(?<![\w$])(spawn|spawnSync|\$)(?![\w$])[^}]*\}\s*from\s*"bun"/,
    allowed: ["engine/engine.ts", "process/runner.ts", "process/bridge.ts", "process/guard.ts"] },
  { name: "HTTP client", pattern: /(?<![.\w])fetch\s*\(|node:https?\b|new\s+WebSocket\b/, allowed: ["net/httpclient.ts"] },
  { name: "socket", pattern: /\bBun\s*\.\s*(connect|listen|serve|udpSocket)\b|node:(net|tls|dgram|dns)\b/,
    allowed: ["net/egressproxy.ts", "net/httpclient.ts", "process/bridge.ts", "process/portforward.ts", "web/viewer.ts"] },
  { name: "agent code in a context", pattern: /node:vm\b|\bnew\s+Function\b|(?<![.\w])eval\s*\(/,
    allowed: ["engine/worker/worker.ts", "engine/worker/realm.js"] },
  { name: "shell name", pattern: /"(\/bin\/|\/usr\/bin\/)?(sh|bash|dash|zsh|ksh|mksh|csh|tcsh|fish|ash|cmd|cmd\.exe|powershell|powershell\.exe|pwsh)"/,
    allowed: ["process/tooldefinition.ts"] },
  { name: "TLS checks", pattern: /rejectUnauthorized|NODE_TLS_REJECT_UNAUTHORIZED|checkServerIdentity/, allowed: [] },
  { name: "environment", pattern: /\bprocess\s*\.\s*env\b|\bBun\s*\.\s*env\b/, allowed: ["events/environment.ts"] },
  { name: "native calls", pattern: /bun:ffi/, allowed: ["engine/mac.ts", "engine/worker/lock.ts", "events/libc.ts", "cli/alsa.ts", "cli/macrecorder.ts",
    "cli/recording.ts"] },
  { name: "libc process start", pattern: /\b(posix_spawnp?|v?fork|fexecve|popen|execv[ep]*|execl[ep]*|system|execveat)\s*:\s*\{\s*args/, allowed: [] },
  { name: "home by $HOME", pattern: /\bhomedir\s*\(/, allowed: [] },
  { name: "thread", pattern: /node:worker_threads\b/, allowed: ["reviewer/crew.ts", "reviewer/worker.ts"] },
  { name: "WebAssembly module", pattern: /\bnew\s+WebAssembly\s*\.\s*(Module|Instance)\b|\bWebAssembly\s*\.\s*(compile|instantiate)/, allowed: ["reviewer/kernel.ts"] },
];

describe("ArchitectureTest", () => {
  test("sideEffectsStayInTheirModules", () => { for (const r of RULES) expect(files.filter(f => !r.allowed.includes(f) && r.pattern.test(code(f))),
    r.name).toEqual([]); });
  test("rulesCatchViolations", () => {
    const BAD: Record<string, string[]> = {
      "process start": ["Bun.spawn(['x'])", 'import { spawn } from "node:child_process"', 'import { $ } from "bun"'],
        "HTTP client": ["await fetch(u)", 'import "node:https"', "new WebSocket(u)"],
      socket: ["Bun.serve({})", 'import { connect } from "node:net"'], "agent code in a context": ["new Function(s)", "eval(s)", 'import "node:vm"'],
        "shell name": ['run("sh")', '"/bin/bash"'],
      "TLS checks": ["{ rejectUnauthorized: false }"], environment: ["process.env.X", "Bun.env"], "native calls": ['import { dlopen } from "bun:ffi"'],
        "libc process start": ["posix_spawn: { args: [] }"], "home by $HOME": ["homedir()"], thread: ['import { Worker } from "node:worker_threads"'], "WebAssembly module": ["new WebAssembly.Module(b)", "WebAssembly.instantiate(b)"],
    };
    expect(Object.keys(BAD)).toEqual(RULES.map(r => r.name));
    for (const r of RULES) for (const b of BAD[r.name]!) expect(b, r.name).toMatch(r.pattern);
  });
  /** What runs agent code has nothing of the host's: its program knows the engine's own files and Bun, and starts nothing. */
  test("theIsolateClassesUseNoProcessNetworkOrMcpCode", () => {
    const worker = files.filter(f => f.startsWith("engine/worker/"));
    expect(worker.length).toBeGreaterThan(0);
    for (const f of worker) {
      for (const [, to] of code(f).matchAll(/\bfrom\s*"(\.[^"]+)"/g)) expect(new URL(to!, "file:///" + f).pathname, f).toMatch(/^\/(engine|events)\//);
      for (const r of RULES.filter(r => ["process start", "HTTP client", "socket", "libc process start"].includes(r.name))) expect(code(f),
        `${f}: ${r.name}`).not.toMatch(r.pattern);
    }
  });
  /** What runs the local reviewer's model reads its input and the weights: nothing else of the host's, and nobody loads it but its own mode. */
  test("theModelHelperHasNoNetworkAndStartsNoProcess", () => {
    const own = files.filter(f => f.startsWith("reviewer/")), imports = (f: string): string[] => [...code(f).matchAll(/(?<![.\w])(?:from|import)\s*\(?\s*"([^"]+)"/g)].map(m => m[1]!);
    expect(own.length).toBeGreaterThan(5);
    for (const f of own) {
      for (const r of RULES.filter(r => !["thread", "WebAssembly module"].includes(r.name))) expect(code(f), `${f}: ${r.name}`).not.toMatch(r.pattern);
      expect(imports(f).filter(to => !/^\.\/|^\.\.\/events\/(json|files)\.ts$|^node:(crypto|fs|os|worker_threads)$/.test(to)), f).toEqual([]);
      for (const [, names] of code(f).matchAll(/import\s*\{([^}]*)\}\s*from\s*"node:fs"/g)) expect(names!.split(",").map(n => n.trim()).filter(n => !/^((open|close|read|stat|fstat|readFile)Sync|constants)$/.test(n)), f + " only reads").toEqual([]);
      for (const [, how] of code(f).matchAll(/openSync\([^,()]+,\s*([^)]*)\)/g)) expect(how, f + " opens for reading").toMatch(/^("r"|constants\.O_RDONLY( \| constants\.O_NONBLOCK)?)$/);
      expect(code(f).match(/openSync\(/g)?.length ?? 0, f + ": each open was looked at").toBe([...code(f).matchAll(/openSync\([^,()]+,\s*([^)]*)\)/g)].length);
    }
    const from = files.filter(f => !f.startsWith("reviewer/")).flatMap(f => imports(f).filter(to => to.includes("/reviewer/")).map(to => `${f} ${to}`));
    expect(from).toEqual(["cli/main.ts ../reviewer/mode.ts", "cli/main.ts ../reviewer/serve.ts", "process/modelhelper.ts ../reviewer/mode.ts"]);
    expect(code("cli/main.ts"), "only when the mode runs").toContain('await import("../reviewer/serve.ts")');
  });
  test("each folder imports only what lies below it", () => {
    const wrong = files.flatMap(f => {
      const from = f.split("/")[0]!;
      return [...code(f).matchAll(/from\s*"(\.\.\/[^"]+)"/g)].map(m => new URL(m[1]!, "file:///" + f).pathname.split("/")[1]!)
        .filter(to => to !== from && ORDER[to] !== undefined && !ORDER[from]?.includes(to)).map(to => `${f} -> ${to}`);
    });
    expect(wrong).toEqual([]);
  });
  test("noPackageAtRunTime", () => {
    const wrong = files.flatMap(f => [...code(f).matchAll(/(?<![.\w])(?:from|import)\s*\(?\s*"([\w@][\w@\/:.-]*)"/g)].map(m => m[1]!).filter(m =>
      !/^(node:|bun(:|$))/.test(m)).map(m => `${f}: ${m}`));
    expect(wrong).toEqual([]);
  });
});
