// jsbox runs one script in the engine and prints one JSON object: for the hostile tests, each in its own process.
//
//   jsbox [flags] FILE.js   (- for stdin)
import { closeSync, lstatSync, openSync, readFileSync, readSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Engine, PROFILES, type Host, type Options } from "./engine.ts";
import { MB } from "./wire.ts";
import { worker } from "./worker/worker.ts";

if (process.argv[2] === "--engine-worker") worker(process.argv[3] ?? "");

const { values: f, positionals } = parseArgs({
  args: process.argv.slice(2), allowPositionals: true,
  options: {
    cpu: { type: "string", default: "30" }, wall: { type: "string", default: "900" }, heap: { type: "string", default: "256" }, mem: { type: "string", default: "512" },
    stop: { type: "string" }, ws: { type: "string", default: "." }, host: { type: "string", default: "" }, reuse: { type: "boolean", default: false },
    parse: { type: "boolean", default: false }, after: { type: "string", default: "'alive:' + (6 * 7)" }, first: { type: "string" }, other: { type: "string" },
    owned: { type: "boolean", default: false }, bare: { type: "boolean", default: false }, "no-cgroup": { type: "boolean", default: false }, scan: { type: "string" },
  },
});
const reply = (k: "value" | "error", v: string): string => JSON.stringify({ [k]: v });
const host: Host = async (method, args) => {
  if (f.host === "block") return new Promise<string>(() => {});
  const p = args[0] ?? "";
  switch (method) {
    case "stat": {
      const s = lstatSync(join(f.ws, p), { throwIfNoEntry: false });
      return reply("value", JSON.stringify(s ? { path: p, exists: true, type: s.isDirectory() ? "folder" : "file", bytes: s.size, modified: s.mtime } : { path: p, exists: false, type: null }));
    }
    case "readFile":
      try { return reply("value", readFileSync(join(f.ws, p), "utf8")); } catch { return reply("error", "no such file: " + p); }
    case "big": return reply("value", "x".repeat(MB));
    case "listFiles":
      await Bun.sleep(20);
      return reply("value", '{"files":[],"truncated":false}');
  }
  return reply("error", "permission denied: " + method);
};
const rss = (pid: number | "self", key: string): number => {
  try { return Number(new RegExp(key + ":\\s+(\\d+)").exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1] ?? 0) / 1024; } catch { return 0; }
};
/** Does a process's memory hold this text? The host is the worker's ancestor, so Yama lets it look. */
function holds(pid: number, text: string): boolean {
  const mem = openSync(`/proc/${pid}/mem`, "r"), forms = [Buffer.from(text), Buffer.from(text, "utf16le")], b = Buffer.alloc(64 * MB);
  let read = 0, found = false;
  for (const l of readFileSync(`/proc/${pid}/maps`, "utf8").split("\n")) {
    const m = /^([0-9a-f]+)-([0-9a-f]+) r\S+ \S+ \S+ \S+\s*(.*)$/.exec(l);
    if (!m || m[3]!.startsWith("[v") || m[3]!.startsWith("/")) continue;
    for (let at = BigInt("0x" + m[1]), end = BigInt("0x" + m[2]); at < end && !found; ) {
      let n = 0;
      if (end - at > 1n << 30n) break; // a reservation, not memory in use; smaller pieces of it are listed on their own
      try { n = readSync(mem, b, 0, Number(end - at < BigInt(b.length) ? end - at : BigInt(b.length)), at as unknown as number); } catch { break; }
      if (!n) break;
      found = forms.some((f) => b.subarray(0, n).includes(f));
      at += BigInt(n);
      read += n;
    }
  }
  closeSync(mem);
  if (read < MB) throw new Error("the memory could not be read");
  return found;
}

const code = positionals[0] === "-" || !positionals[0] ? await Bun.stdin.text() : readFileSync(positionals[0], "utf8");
const limits = { ...PROFILES.main, cpuMs: Number(f.cpu) * 1000, wallMs: Number(f.wall) * 1000, heap: Number(f.heap) * MB, memory: Number(f.mem) * MB };
const notices: string[] = [];
const o: Options = { onNotice: (n) => { notices.push(n); }, reuse: f.reuse, bare: f.bare, cgroup: f["no-cgroup"] ? "none" : "scope", spare: true };
const t0 = performance.now();
const e = new Engine(limits, { ...o, owned: f.owned });
let id = await e.idle();
const createMs = performance.now() - t0;
const idleRssMB = rss("self", "VmRSS") + rss(id.pid, "VmRSS");
let scan = "";
let other: Engine | null = null;
if (f.first) {
  const plain = f.owned ? new Engine(limits, o) : e;
  const r = await plain.run(readFileSync(f.first, "utf8"), host);
  if (r.status !== "ok") throw new Error(f.first + ": " + r.error);
}
if (f.other) {
  other = new Engine(limits, { ...o, reuse: true });
  const r = await other.run(readFileSync(f.other, "utf8"), host);
  if (r.status !== "ok") throw new Error(f.other + ": " + r.error);
  if (f.scan) scan += `in the process that held it: ${holds((await other.idle()).pid, f.scan)}; `;
}
if (f.first || f.other) id = await e.idle();
if (f.scan) scan += `in the process the next script gets: ${holds(id.pid, f.scan)}`;
let stopAt = 0;
if (f.stop) setTimeout(() => { stopAt = performance.now(); e.cancel(); }, Number(f.stop) * 1000);
const r = f.parse ? await e.check(code) : await e.run(code, host);
const stopMs = stopAt ? performance.now() - stopAt : undefined;
const hostPeak = rss("self", "VmHWM");
const n = f.after && !f.owned ? await e.run(f.after, host) : null;
console.log(JSON.stringify({
  ...r, value: r.value && r.value.length > 60000 ? r.value.slice(0, 4000) + "..." : r.value, output: r.output.length < 20000 ? r.output : undefined, outputBytes: r.output.length,
  createMs, stopMs, idleRssMB, hostPeakMB: hostPeak, hostMB: rss("self", "VmRSS"), scan: scan || undefined, notices: notices.length ? notices : undefined, next: n ? n.value ?? n.status + ": " + n.error : undefined,
}));
e.close();
other?.close();
process.exit(0);
