import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { VERSION } from "../../src/events/version.ts";
import { temp } from "./help.ts";

/** What a stand-in's script can use. Whatever it waits for ends: at the end of its input, or after 15 seconds. */
const PRELUDE = `import { appendFileSync, readFileSync, readSync, statSync, writeSync } from "node:fs";
const raw = b => { for (let at = 0; at < b.length;) at += writeSync(1, b, at); };
const head = (kind, length) => { const b = Buffer.alloc(5); b.writeUInt32LE(length, 0); b[4] = kind.charCodeAt(0); return b; };
const send = (kind, text) => raw(Buffer.concat([head(kind, Buffer.byteLength(text)), Buffer.from(text)]));
const read = n => { const b = Buffer.alloc(n); for (let at = 0; at < n;) { const r = readSync(0, b, at, n - at); if (r === 0) process.exit(0); at += r; } return b; };
const next = () => { const h = read(5); return read(h.readUInt32LE(0)).toString(); };
const job = () => JSON.parse(next());
const done = (value, ok = "ok", error = "", line = "0") => send("D", JSON.stringify([ok, value, error, line]));
const deaf = () => { Bun.sleepSync(15_000); process.exit(0); };
const log = pid => appendFileSync(LOG, pid + "\\n");
`;

/** A program in the engine's place, which sends the host whatever a test wants. Start it with `bare`: the sandbox holds no Bun. */
export interface StandIn {
  readonly program: string;
  /** The process ids that it wrote down: its own at each start, and those that its script logs. */
  readonly pids: () => number[];
}
/** @param script what it does once it runs; `ready()` tells the host so */
export function standIn(script: string): StandIn {
  const folder = temp(), program = join(folder, "engine.mjs"), log = join(folder, "log");
  writeFileSync(program, `#!${process.execPath}\n${PRELUDE.replace("LOG", JSON.stringify(log))}const ready = () => send("R", ${JSON.stringify("not locked " + VERSION)});\nlog(process.pid);\n${script}\n`, { mode: 0o755 });
  return { program, pids: () => existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map(Number) : [] };
}
/** Whether no such process runs any more. Signal 0 only asks. One that has ended and that nobody has asked about yet stays in Linux's list, as Z. */
export function gone(pid: number): boolean {
  try { process.kill(pid, 0); } catch { return true; }
  try { return process.platform === "linux" && readFileSync(`/proc/${pid}/stat`, "utf8").replace(/^.*\) /s, "").startsWith("Z"); } catch { return true; }
}
