// The engine's process. It locks itself, says it is ready, and then runs agent JavaScript in a bare node:vm context.
//
// Safety doesn't rest on the context. Whatever a script gets hold of in here, the process has no file, no network, no other
// process in sight, and two seccomp filters; the host stops it by killing it, and takes every byte it sends as hostile.
import { drainMicrotasks } from "bun:jsc";
import { readSync, writeSync } from "node:fs";
import vm from "node:vm";
import realmText from "./realm.js" with { type: "text" };
import shimText from "./shim.txt" with { type: "text" };
import fnText from "./fn.txt" with { type: "text" };
import { frame, Kind, MAX_FRAME, MAX_RESULT, type Done, type Job } from "../wire.ts";
import { VERSION } from "../../events/version.ts";
import { lock } from "./lock.ts";

const IN = 0, OUT = 1;

function send(kind: Kind, text: string): void {
  const b = frame(kind, text);
  for (let at = 0; at < b.length; ) at += writeSync(OUT, b, at);
}

function readExactly(n: number): Buffer {
  const b = Buffer.allocUnsafe(n);
  for (let at = 0; at < n; ) {
    const got = readSync(IN, b, at, n - at, null);
    if (got === 0) process.exit(0); // the host has gone
    at += got;
  }
  return b;
}

function receive(kind: Kind): string {
  const head = readExactly(5);
  const n = head.readUInt32LE(0);
  if (head[4] !== kind || n > 2 * MAX_FRAME) process.exit(4);
  return readExactly(n).toString("utf8");
}

const wellFormed = (s: string): string => (s.isWellFormed() ? s : s.replace(/\p{Surrogate}/gu, "?"));

interface Realm {
  values: Record<string, unknown>;
  text: (v: unknown) => string | null;
  describe: (e: unknown) => [message: string, stack: string, line: number];
  define: (functions: string) => void;
  noImport: () => Error;
}
interface Box { context: vm.Context; realm: Realm; options: (filename: string) => vm.RunningScriptOptions }

/** What goes to the console counts apart for each of these. */
type To = "output" | "errors";

/** What the realm calls out to: the host over the descriptors, or for a measurement a function in this same process. */
let wall = {
  call: (text: string): string => {
    if (Buffer.byteLength(text) > MAX_FRAME) return '{"error":"the arguments of this api call are too large"}';
    send(Kind.Call, text);
    return receive(Kind.Answer);
  },
  out: (text: string, to: To = "output"): void => send(to === "output" ? Kind.Output : Kind.Errors, text),
  stage: (name: string): void => send(Kind.Stage, name),
};

function fresh(): Box {
  const context = vm.createContext(vm.constants.DONT_CONTEXTIFY);
  // eslint-disable-next-line prefer-const -- a `const` that import() finds unset would throw an error of the worker's own realm
  let realm: Realm | undefined;
  // Without this, import() rejects with an error of the worker's own realm, whose constructor leads to all of Bun.
  // eslint-disable-next-line @typescript-eslint/only-throw-error -- it is an error of the context's own realm
  const options = (filename: string) => ({ filename, importModuleDynamically: () => { throw realm?.noImport(); } }) as vm.RunningScriptOptions;
  const make = vm.runInContext(realmText, context, options("jharness-realm.js")) as (...a: unknown[]) => Realm;
  const raw = (call: string): string => wall.call(wellFormed(call));
  realm = make(raw, (s: string) => print(s), (s: string) => print(s, "errors"), shimText.trim(), fnText.trim());
  return { context, realm, options };
}

/**
 * Binds the built-ins that these sources only use: each time as NAME. or NAME( or NAME). One they may declare, replace or
 * name in another way stays an ordinary global, slower but with every right a global has.
 */
function bind({ context, realm, options }: Box, sources: readonly string[]): void {
  const uses = new Map<string, boolean>();
  for (const s of sources) {
    if (/\\u\{?0*[4-7][0-9a-f]/i.test(s)) return; // a name can be written with escapes
    for (const m of s.matchAll(/(\bfunction\s*\*?\s*|\bclass\s+)?(?<![\w$])([A-Za-z_$][\w$]*)([ \t]*[.()])?/g)) {
      const name = m[2]!;
      if (name in realm.values) uses.set(name, m[1] === undefined && m[3] !== undefined && uses.get(name) !== false);
    }
  }
  const names = [...uses].filter(([, plain]) => plain).map(([n]) => n);
  if (names.length === 0) return;
  (vm.runInContext(`let {${names.join()}} = {}; (v) => { ({${names.join()}} = v); }`, context, options("jharness-realm.js")) as (v: unknown) => void)(realm.values);
}

const room = { output: 0, errors: 0 };
function print(s: string, to: To = "output"): void {
  const n = Buffer.byteLength(s);
  wall.out(wellFormed(n > room[to] ? s.slice(0, room[to] + 1) : s), to); // one byte too many tells the host to stop this run
  room[to] -= n;
}

/** The next run's context, made while the worker waits. */
let prepared: Box | null = null;

function run(job: Job): Done {
  if (job.owned) return owned(job.code);
  room.output = job.outputLimit;
  room.errors = job.errorLimit;
  if (job.parseOnly) {
    try { new vm.Script(job.code, { filename: "agent.js" }); }
    catch (e) { return failed(prepared ??= fresh(), e); }
    return { ok: true, value: null, error: "", line: 0 };
  }
  const box = prepared ?? fresh();
  prepared = null;
  bind(box, [job.code, job.helpers ?? "", ...job.skillHelpers.map((h) => h.code), ...job.functions.map((f) => f.code)]);
  const { context, realm, options } = box;
  const eval_ = (code: string, name: string): unknown => vm.runInContext(code, context, options(name));
  try {
    realm.define(JSON.stringify(job.functions));
    if (job.helpers !== null) {
      wall.stage("helpers");
      try { eval_(job.helpers, "helpers.js"); }
      catch (e) {
        const f = failed(box, e);
        return { ...f, error: "in the agent's helpers.js: " + f.error, line: 0 };
      }
      wall.stage("");
    }
    for (const h of job.skillHelpers) {
      try { eval_(h.code, `skills/${h.name}/helpers.js`); }
      catch (e) { print(`[the skill ${h.name}'s helpers.js failed: ${realm.describe(e)[0]}]\n`); }
    }
    const v = eval_(job.code, "agent.js");
    drainMicrotasks();
    // Looked at from here, which runs nothing of the script's.
    if (Bun.peek.status(v) === "rejected") doubt = { box, promise: v };
    const t = realm.text(v);
    drainMicrotasks();
    return { ok: true, value: typeof t === "string" ? wellFormed(t.length > MAX_RESULT ? t.slice(0, MAX_RESULT) + "\n[cut: a result can have 4 MB]" : t) : null, error: "", line: 0 };
  } catch (e) { return failed(box, e); }
}

/** The last run's result when that is a promise that failed, and the failures that nobody took care of. */
let doubt: { readonly box: Box; readonly promise: unknown } | null = null;
const lost = new Map<unknown, unknown>();
/** What a run gave, but for a result that failed without anybody catching it: that is the run's error. The runtime tells of those after a turn of its loop. */
async function settled(d: Done): Promise<Done> {
  if (doubt === null) return d;
  const { box, promise } = doubt;
  doubt = null;
  await new Promise(go => { setImmediate(go); });
  const reasons = [...lost].sort(([a], [b]) => Number(b === promise) - Number(a === promise)).map(([, reason]) => reason);
  lost.clear();
  return reasons.length === 0 ? d : failed(box, reasons[0]);
}

function failed({ realm }: Box, e: unknown): Done {
  const [message, stack, own] = realm.describe(e);
  // A name declared twice in the realm carries the worker's line, not the script's. An error of JSON.parse has a line too: that of the call, also where a saved
  // function or a helper made it, so the script's place in the stack goes first.
  const line = message.includes("Can't create duplicate variable") ? 1 : Number(/agent\.js:(\d+)/.exec(stack)?.[1] ?? 0) || own;
  return { ok: false, value: null, error: wellFormed(message.slice(0, 64 << 10)), line };
}

/** Step A4: assume a script got out of its context. The code has require, Bun, process and this process's own `send`. */
function owned(code: string): Done {
  try {
    // eslint-disable-next-line @typescript-eslint/no-implied-eval -- to run it is what this is for
    const f = new Function("require", "send", "Kind", "readSync", "writeSync", code) as (...a: unknown[]) => unknown;
    const v = f(require, send, { Call: Kind.Call, Output: Kind.Output, Errors: Kind.Errors, Done: Kind.Done, Ready: Kind.Ready }, readSync, writeSync);
    return { ok: true, value: typeof v === "string" ? v : JSON.stringify(v) ?? null, error: "", line: 0 };
  } catch (e) {
    return { ok: false, value: null, error: String(e), line: 0 };
  }
}

/** For measurements only: the same context and wrapper inside the host's own process, with no wall at all. */
export function runHere(job: Job, call: (text: string) => string): Done {
  wall = { call, out: () => {}, stage: () => {} };
  return run(job);
}

export async function worker(options: string): Promise<never> {
  process.on("unhandledRejection", (reason, promise) => { lost.set(promise, reason); });
  // Made once before the lock, so that what the engine loads late is loaded, and code for the first run is warm.
  run({ code: "1", parseOnly: false, outputLimit: 0, errorLimit: 0, functions: [], helpers: null, skillHelpers: [], owned: false });
  new Intl.DateTimeFormat("en-US").format(0);
  prepared = fresh();
  const locked = options.includes("nolock") ? "not locked" : lock(Number(/cpu=(\d+)/.exec(options)?.[1] ?? 0));
  // With its version: the program that started it may be another one's.
  send(Kind.Ready, `${locked} ${VERSION}`);
  for (;;) {
    const job = JSON.parse(receive(Kind.Job)) as Job;
    const d = await settled(run(job));
    send(Kind.Done, JSON.stringify([d.ok ? "ok" : "error", d.value, d.error, String(d.line)]));
    prepared ??= fresh(); // only a worker that is kept gets here in time
  }
}
