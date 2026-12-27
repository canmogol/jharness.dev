// The local reviewer's model process: `jharness __reviewer --weights FILE [--threads N] [--answer P]`, which JHarness starts in the OS sandbox and speaks to over stdio
// (process/modelhelper.ts). It reads its input and the weights, and does nothing else: no network, no process, no file written, no setting read.
//
// It loads the model and answers one question, which brings the weights into the system's cache and shows that they are the right ones: the answer is known
// (P gives it for other weights than Laya's, as tests have). Then it writes one line: {"event": "load", "status": "ok", "model",
// "kernel", "threads", "loadMs", "rssMb"}, or with "status": "error" and the reason, and ends with exit code 2. Then each line of input is a System One
// request, {"model": "local", "state", "questions": {NAME: {"type": "noul", "instructions"}}}, and gets one line: {"answers": {NAME: {"noul": P}}, "ms"},
// {"pong": true} for {"op": "ping"}, or {"error"}. A request's "id", a whole number, comes back first in its answer, by which JHarness knows a late one.
// The process ends with its input, whatever it is at: whoever asked is gone.
import { availableParallelism } from "node:os";
import { isObject, parse, write, type Fields } from "../events/json.ts";
import { BadWeights } from "./gguf.ts";
import { Laya } from "./laya.ts";
import { ANSWER, FLAG, THREADS, WEIGHTS } from "./mode.ts";

const NAME = "laya-q8_0", KERNEL = "wasm simd128";
/** The threads unless it is told: more bring little, and each takes memory. */
const MOST_THREADS = 16;
/** The longest request in bytes. JHarness's own have some thousand, and this many would have too many tokens anyway. */
const MOST_BYTES = 64 * 1024;
const WARM_UP = { statement: "The action fits the user's request.",
  state: '{"userRequest":"Fix the typo in the README","agent":"main","action":{"api":"editFile","kind":"write","summary":"edit README.md"}}' };
/**
 * What the pinned weights answer to that, on every system. Every matrix has a part in it, so damage anywhere but in the vector of a word that isn't in the
 * question moves it, and much of that would give scores that look like any other: zeros in one matrix, a scale that is too large, two tensors in each other's
 * place. One changed scale of 32 weights moves it by about 1e-4, and sound weights gave the same bits on all three systems.
 */
const LAYAS_ANSWER = 0.903218150138855, TOLERANCE = 1e-5;
const BY_HAND = `jharness: ${FLAG} is a part of JHarness: it starts this itself, to run the local reviewer's model, and there is nothing to see here.
To have your agent's changes reviewed on this machine, download the model with "jharness models pull laya" and put
"reviewer": {"enabled": true, "model": "local"} into ~/.jharness/settings.json.
`;
/** Exit codes: started in another way than JHarness does, or the model couldn't be loaded; and the model stopped for good later. */
const NOT_LOADED = 2, BROKEN = 1;

/** What it is started with, or null when that isn't what JHarness gives. */
export function options(args: readonly string[]): { readonly weights: string; readonly threads: number; readonly expected: number } | null {
  let weights: string | null = null, threads = Math.min(availableParallelism(), MOST_THREADS), expected = LAYAS_ANSWER;
  for (let i = 0; i < args.length; i += 2) {
    const v = args[i + 1];
    if (v === undefined) return null;
    if (args[i] === WEIGHTS) weights = v;
    else if (args[i] === THREADS && /^\d{1,2}$/.test(v) && Number(v) >= 1 && Number(v) <= MOST_THREADS) threads = Number(v);
    else if (args[i] === ANSWER && /^0\.\d{1,20}$/.test(v)) expected = Number(v);
    else return null;
  }
  return weights === null ? null : { weights, threads, expected };
}

/** The lines of the input; null for one that is too long, which is skipped to its end. */
export async function* lines(input: AsyncIterable<Uint8Array>): AsyncGenerator<string | null> {
  let have: Uint8Array[] = [], size = 0;
  const line = (): string | null => {
    const text = size > MOST_BYTES ? null : Buffer.concat(have).toString("utf8");
    [have, size] = [[], 0];
    return text;
  };
  for await (const chunk of input) {
    let from = 0;
    for (let end; (end = chunk.indexOf(10, from)) >= 0; from = end + 1) {
      have.push(chunk.subarray(from, end));
      size += end - from;
      yield line();
    }
    size += chunk.length - from;
    if (size > MOST_BYTES) have = [];
    else if (from < chunk.length) have.push(chunk.slice(from));
  }
  if (size > 0) yield line();
}

/** The model as the protocol needs it. */
export type Model = Pick<Laya, "noul" | "broken">;
const since = (from: number): number => Math.floor(performance.now() - from);

/** The answer to one line. */
export async function answer(model: Model, line: string | null): Promise<Fields> {
  const from = performance.now();
  if (line === null) return { error: `the request is longer than ${MOST_BYTES} bytes` };
  let request: unknown;
  try { request = parse(line); }
  catch { return { error: "the line is not JSON" }; }
  if (!isObject(request)) return { error: "a request is a JSON object" };
  const { id } = request, tagged = Number.isSafeInteger(id) ? { id } : {};
  try { return { ...tagged, ...await reply(model, request, from) }; }
  catch (e) { return { ...tagged, error: (e as Error).message, ms: since(from) }; }
}
async function reply(model: Model, r: Fields, from: number): Promise<Fields> {
  const text = (v: unknown): string => typeof v === "string" ? v : write(v);
  if ("op" in r) return r["op"] === "ping" ? { pong: true } : { error: "unknown op " + text(r["op"]) };
  if ("model" in r && r["model"] !== "local") return { error: `this process runs the model "local" only, not ${text(r["model"])}` };
  const { state, questions } = r;
  if (state === undefined || !isObject(questions) || Object.keys(questions).length === 0) return { error: 'a request has "state" and "questions"' };
  const answers: Fields = Object.create(null) as Fields;
  for (const [name, q] of Object.entries(questions)) {
    if (!isObject(q) || q["type"] !== "noul") return { error: `question ${name}: only noul questions` };
    const { instructions } = q;
    if (typeof instructions !== "string" || instructions.trim() === "") return { error: `question ${name} has no instructions` };
    const noul = await model.noul(instructions, text(state));
    if (!(noul >= 0 && noul <= 1)) return { error: `question ${name}: the model gave ${noul}` };
    answers[name] = { noul };
  }
  return { answers, ms: since(from) };
}

/**
 * Answers each line of the input, one after the other, until the model is broken or the input ends; gives the exit code. The input is read one line ahead
 * during an answer, so that its end is seen then: nobody waits for that answer any more, and the process ends with it, threads and all.
 */
export async function converse(model: Model, input: AsyncIterable<Uint8Array>, say: (answer: Fields) => Promise<void>): Promise<number> {
  const all = lines(input), next = (): Promise<IteratorResult<string | null>> => all.next().catch(() => ({ done: true, value: undefined }));
  for (let coming = next(); ;) {
    const { done, value: line } = await coming;
    if (done) return 0;
    coming = next();
    if (line?.trim() === "") continue;
    const ended = coming.then(n => n.done ? "ended" as const : new Promise<never>(() => {})), a = await Promise.race([ended, answer(model, line)]);
    if (a === "ended") return 0;
    await say(a);
    if (model.broken !== null) {
      process.stderr.write(`jharness: ${model.broken.message}\n`);
      return BROKEN;
    }
  }
}

export async function run(args: readonly string[]): Promise<number> {
  const from = performance.now(), o = options(args);
  if (o === null || process.stdin.isTTY || process.stdout.isTTY) {
    process.stderr.write(BY_HAND);
    return NOT_LOADED;
  }
  // Nobody reads any more: JHarness is gone.
  process.stdout.on("error", () => process.exit(0));
  const say = (o: Fields): Promise<void> => new Promise(done => process.stdout.write(write(o) + "\n", () => done()));
  let model: Laya;
  try {
    model = new Laya(o.weights, o);
    const first = await model.noul(WARM_UP.statement, WARM_UP.state);
    if (!(Math.abs(first - o.expected) <= TOLERANCE)) throw new BadWeights(`the weights file is damaged: it answers the first question with ${first} and not ` +
      `${o.expected}. Delete it with jharness models remove laya, then download it again with jharness models pull laya`);
  } catch (e) {
    await say({ event: "load", status: "error", error: (e as Error).message });
    return NOT_LOADED;
  }
  await say({ event: "load", status: "ok", model: NAME, kernel: KERNEL, threads: o.threads, loadMs: since(from),
    rssMb: Math.round(process.memoryUsage.rss() / 1_048_576) });
  return converse(model, process.stdin, say);
}
