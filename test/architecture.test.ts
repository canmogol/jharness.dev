// What the linter can't say of the constitution's quality gates: which folder imports which, and what the engine's program and the local reviewer may load.
// What a module may do is in bunfig.toml, which test/lint.test.ts checks.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { modules, type Import } from "../scripts/modules.ts";

const ROOT = join(import.meta.dir, "..");
const ORDER: Record<string, string[]> = { events: [], engine: ["events"], reviewer: ["events"], config: ["events"], security: ["config", "events"], web: ["events"] };
ORDER["net"] = ["security", ...ORDER["security"]!];
ORDER["process"] = ["reviewer", "net", ...ORDER["net"]];
ORDER["llm"] = ORDER["process"];
ORDER["mcp"] = ORDER["lsp"] = ["process", ...ORDER["process"]];
ORDER["host"] = ["engine", "mcp", "lsp", "llm", "process", ...ORDER["process"]];
ORDER["agent"] = ["host", ...ORDER["host"]];
ORDER["cli"] = ["agent", "web", ...ORDER["agent"]];

/** What each file of src loads, types included: a module by its name, a file by its path from the root. */
const loads = new Map([...modules(ROOT, ["src"])].map(([f, m]) => [f.slice("src/".length), [...m.imports, ...m.passes.map((p): Import => ({ from: p.from, names: [p.name], dynamic: false }))]
  .map(i => ({ ...i, from: i.from.startsWith(".") ? normalize(join(dirname(f), i.from)) : i.from }))]));
const files = [...loads.keys()].sort();
/** Its code without comments and types. */
const code = (f: string): string => new Bun.Transpiler({ loader: f.endsWith(".js") ? "js" : "ts" }).transformSync(readFileSync(join(ROOT, "src", f), "utf8"));
/** The files that bunfig.toml lets do more, with the rules in question. */
const more = (Bun.TOML.parse(readFileSync(join(ROOT, "bunfig.toml"), "utf8")) as { lint: { overrides: { files: string[]; rules: Record<string, unknown> }[] } }).lint.overrides
  .flatMap(o => o.files.flatMap(f => Object.entries(o.rules).map(([rule, now]) => ({ file: f, rule, now: JSON.stringify(now) }))));
/** The rules of which these files may break a part, with what is left of each. */
const freed = (folder: string): { rule: string; now: string }[] => more.filter(m => m.file.startsWith(folder) && !m.file.includes("*"));

describe("ArchitectureTest", () => {
  test("each folder imports only what lies below it", () => {
    const wrong = files.flatMap(f => {
      const from = f.split("/")[0]!;
      return loads.get(f)!.map(i => i.from).filter(to => /^(\.|src\/|test\/|compare\/|scripts\/)/.test(to)).map(to => /^src\/([^/]+)\//.exec(to)?.[1] ?? to)
        .filter(to => to !== from && !ORDER[from]?.includes(to)).map(to => `${f} -> ${to}`);
    });
    expect(files.length).toBeGreaterThan(300);
    expect(wrong).toEqual([]);
  });
  /** What runs agent code has nothing of the host's: its program knows the engine's own files and Bun, and starts nothing. */
  test("theIsolateClassesUseNoProcessNetworkOrMcpCode", () => {
    const worker = files.filter(f => f.startsWith("engine/worker/")), all = worker.flatMap(f => loads.get(f)!.map(i => i.from));
    expect(worker.length).toBeGreaterThan(3);
    expect(all.filter(to => to.startsWith("src/") && !/^src\/(engine|events)\//.test(to))).toEqual([]);
    expect([...new Set(all.filter(to => !to.startsWith("src/")))].sort()).toEqual(["bun:ffi", "bun:jsc", "node:fs", "node:vm"]);
    const may = freed("src/engine/worker/");
    expect([...new Set(may.map(m => m.rule))].sort(), "neither a part of Bun's or of process, nor a shell").toEqual(["no-restricted-globals", "no-restricted-imports"]);
    for (const name of ["fetch", "WebSocket", "EventSource", "Worker"]) expect(may.filter(m => m.rule === "no-restricted-globals" && !m.now.includes(`"${name}"`)), name).toEqual([]);
  });
  /** What runs the local reviewer's model reads its input and the weights: nothing else of the host's, and nobody loads it but its own mode. */
  test("theModelHelperHasNoNetworkAndStartsNoProcess", () => {
    const own = files.filter(f => f.startsWith("reviewer/"));
    expect(own.length).toBeGreaterThan(5);
    expect([...new Set(freed("src/reviewer/").map(m => m.rule))].sort(), "threads and WebAssembly").toEqual(["no-restricted-globals", "no-restricted-imports"]);
    for (const f of own) {
      const all = loads.get(f)!, js = code(f), opens = [...js.matchAll(/openSync\([^,()]+,\s*([^)]*)\)/g)];
      expect(all.map(i => i.from).filter(to => !/^src\/(reviewer\/|events\/(json|files)\.ts$)|^node:(crypto|fs|os|worker_threads)$/.test(to)), f).toEqual([]);
      expect(all.filter(i => i.from === "node:fs").flatMap(i => i.names).filter(n => !/^((open|close|read|stat|fstat|readFile)Sync|constants)$/.test(n)), f + " only reads").toEqual([]);
      for (const [, how] of opens) expect(how, f + " opens for reading").toMatch(/^("r"|constants\.O_RDONLY( \| constants\.O_NONBLOCK)?)$/);
      expect(js.match(/openSync(?!\s*[,}])/g)?.length ?? 0, f + ": each open was looked at").toBe(opens.length);
    }
    const from = files.filter(f => !f.startsWith("reviewer/")).flatMap(f => loads.get(f)!.filter(i => i.from.startsWith("src/reviewer/")).map(i => `${f} ${i.from}${i.dynamic ? " when it runs" : ""}`));
    expect(from.sort()).toEqual(["cli/main.ts src/reviewer/mode.ts", "cli/main.ts src/reviewer/serve.ts when it runs", "process/modelhelper.ts src/reviewer/mode.ts"]);
  });
});
