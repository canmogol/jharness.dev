// The microphone as the prompt's dictation has it: a process of our own records (recording.ts), so that no sound system holds up the prompt, and one that is
// stuck can be given up.
import * as Environment from "../events/environment.ts";
import { SYSTEM, type HostClock } from "../events/clock.ts";
import { asText, at } from "../net/jsonfields.ts";
import { parse } from "../events/json.ts";
import { userHome } from "../process/hostpaths.ts";
import { Child, reading } from "../process/runner.ts";
import { DictationError, Kept, type Recorder } from "./recorder.ts";
import { AUDIO, command, FAILED, OPENED } from "./recording.ts";

/** How long the microphone may take to open, and to give the last of the audio. */
export const OPEN_MS = 10_000, STOP_MS = 2000;
/** More than any piece of audio is long. */
const MAX_PIECE = 1 << 20;
/** What finds the user's sound server and its settings; nothing else of JHarness's environment, which may hold keys. */
const SOUND = /^(ALSA_|PULSE_|PIPEWIRE_|XDG_(RUNTIME_DIR|CONFIG_HOME)$|DBUS_SESSION_BUS_ADDRESS$|LANG$|LC_ALL$)/;

export class Microphone implements Recorder {
  readonly #kept = new Kept();
  readonly #opened = Promise.withResolvers<void>();
  #open = false;
  #child: Child | null = null;
  #over: Promise<void> = Promise.resolve();
  #lost: DictationError | null = null;
  #stopping = false;
  /** What came of the next piece. */
  #rest: Buffer = Buffer.alloc(0);
  ended = false;
  constructor(private readonly argv: readonly string[] = command(), private readonly openMs = OPEN_MS, private readonly clock: HostClock = SYSTEM) {}

  listen(block: (pcm: Buffer) => void): void { this.#kept.listener = block; }
  async start(): Promise<void> {
    const env = Object.fromEntries(Object.entries(Environment.all()).filter((e): e is [string, string] => SOUND.test(e[0]) && e[1] !== undefined));
    let child: Child;
    try { child = new Child(this.argv, { cwd: "/", env: { ...env, HOME: userHome(), PATH: "/usr/bin:/bin" }, pipeStdin: true, merge: false }); }
    catch (e) { throw new DictationError("no-device", "recording failed: " + (e as Error).message); }
    this.#child = child;
    // Read, so that it never waits for a reader, and not shown: a sound library writes what it likes there.
    const said = reading(child.stderr!, () => {}, () => {}), out = reading(child.stdout, b => this.#got(b), () => this.#gone());
    this.#over = Promise.all([out.done, said.done, child.ended]).then(() => {});
    const stop = this.clock.after(this.openMs, () => {
      this.#opened.reject(new DictationError("no-device", `the microphone didn't open within ${this.openMs / 1000} seconds`));
    });
    try { await this.#opened.promise; }
    catch (e) { this.cancel(); throw e; }
    finally { stop(); }
  }
  #got(b: Uint8Array): void {
    let all = Buffer.concat([this.#rest, b]);
    for (let n; all.length >= 5 && all.length >= 5 + (n = all.readUInt32LE(1)); all = all.subarray(5 + n)) this.#piece(all[0]!,
      Buffer.from(all.subarray(5, 5 + n)));
    this.#rest = all;
    if (all.length >= 5 && all.readUInt32LE(1) > MAX_PIECE) this.cancel();
  }
  #piece(kind: number, body: Buffer): void {
    if (kind === AUDIO) { this.#kept.add(body); return; }
    if (kind === OPENED) { this.#open = true; this.#opened.resolve(); return; }
    if (kind !== FAILED) return;
    const e = parse(body.toString());
    this.#lost = new DictationError(asText(at(e, "reason")), asText(at(e, "message")));
  }
  /** It wrote its last: it was stopped, the time is up, the device went, or it died. */
  #gone(): void {
    this.ended = true;
    if (!this.#stopping) this.#lost ??= new DictationError(this.#open ? "device-lost" : "no-device", this.#open ? "the microphone stopped"
      : "recording failed: the recorder ended");
    if (!this.#open) this.#opened.reject(this.#lost ?? new DictationError("cancelled", "cancelled"));
  }
  async stop(): Promise<Buffer> {
    this.#stopping = true;
    void this.#child?.stdin?.end();
    let late: () => void = () => {};
    await Promise.race([this.#over, new Promise<void>(done => { late = this.clock.after(STOP_MS, done); })]);
    late();
    this.cancel();
    if (this.#kept.size === 0 && this.#lost !== null) throw this.#lost;
    return this.#kept.all();
  }
  cancel(): void {
    this.#stopping = true;
    this.#kept.listener = () => {};
    const c = this.#child;
    this.#child = null;
    if (c === null) return;
    void c.stdin?.end();
    // Alive means not reaped, so its number is still its own.
    if (c.alive) process.kill(c.pid, "SIGKILL");
  }
}
