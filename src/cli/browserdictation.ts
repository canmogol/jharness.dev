// Dictation from the control link (spec 145, D-180). The page records, resamples to 16 kHz mono 16-bit and posts a piece a second, and each answer has the live
// text. One recording at a time for a session, of five minutes at most; audio can't come faster than it is spoken; and one that nobody sends to for 30 seconds
// is over. The events are the terminal's, with `source: browser`, and never have the text.
import { randomBytes } from "node:crypto";
import type { Session } from "../agent/session.ts";
import { SYSTEM, type HostClock } from "../events/clock.ts";
import { write } from "../events/json.ts";
import { Refused } from "../web/control.ts";
import { audioSeconds, whisperOf, type Host } from "./dictation.ts";
import { LiveTranscriber, type LiveOptions, type Update } from "./livetranscriber.ts";
import { BYTES_PER_SECOND, MAX_SECONDS } from "./recorder.ts";

export const MAX_BYTES = MAX_SECONDS * BYTES_PER_SECOND;
/** How far the audio may run ahead of the clock, as a network bunches it. */
const AHEAD_MS = 5_000;
export const IDLE_MS = 30_000;
const STOP_MS = 120_000;
/** Why the page may say that it cancels; anything else is `cancelled`. */
const CANCEL_REASONS = ["cancelled", "no-permission", "no-device", "device-lost", "insecure"];

interface Recording { readonly id: string; readonly started: number; readonly live: LiveTranscriber; next: number; bytes: number; stopping: boolean }
export class BrowserDictation {
  #active: Recording | null = null;
  #unwatch: () => void = () => {};
  constructor(private readonly host: Pick<Host, "missing" | "whisper" | "publish">, private readonly clock: HostClock = SYSTEM,
    private readonly tuning: LiveOptions = {}) {}

  handle(op: string, id: string | null, reason: string | null): string | Promise<string> {
    switch (op) {
      case "start": return this.start();
      case "stop": return this.stop(id);
      case "cancel": return this.cancel(id, reason);
      default: throw Refused.bad("unknown dictation op " + op);
    }
  }
  start(): string {
    if (this.#active !== null) throw Refused.notNow("Another recording is on (another tab or browser); stop it first.");
    const no = this.host.missing();
    if (no !== null) { this.#failed(no.reason); throw Refused.notNow(no.message); }
    const id = randomBytes(16).toString("base64url");
    this.#active = { id, started: this.clock.now(), live: new LiveTranscriber(this.host.whisper, { now: () => this.clock.now(), ...this.tuning }), next: 0,
      bytes: 0, stopping: false };
    this.#watch();
    this.host.publish("dictation.started", { source: "browser" });
    return write({ ok: true, id, maxSeconds: MAX_SECONDS });
  }
  /** The next piece of audio; the answer has the live text. */
  chunk(id: string | null, seq: number, pcm: Uint8Array): string {
    const r = this.#find(id);
    if (r.stopping) throw Refused.notNow("This recording is stopping.");
    if (seq !== r.next) throw Refused.notNow(`Chunk ${seq} came out of order; chunk ${r.next} was next.`);
    if (pcm.length % 2 !== 0) throw Refused.bad("Audio comes in whole 16-bit samples.");
    const bytes = r.bytes + pcm.length;
    if (bytes > MAX_BYTES) throw new Refused(413, `Recordings stop at ${MAX_SECONDS / 60} minutes.`);
    if (Math.trunc(bytes * 1000 / BYTES_PER_SECOND) > this.clock.now() - r.started + AHEAD_MS) throw new Refused(429,
      "Audio is arriving faster than it can be spoken.");
    r.next++;
    r.bytes = bytes;
    this.#watch();
    r.live.append(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.length));
    const { end } = r.live;
    if (end !== null && end.reason !== null) {
      this.#over();
      this.#failed(end.reason);
      throw Refused.notNow("Dictation stopped: " + end.message);
    }
    return this.#told(r, r.live.latest);
  }
  /** Ends the recording, and gives the whole text once the last pass is through. */
  async stop(id: string | null): Promise<string> {
    const r = this.#find(id), from = this.clock.now();
    if (r.stopping) throw Refused.notNow("This recording is stopping.");
    r.stopping = true;
    this.#unwatch();
    const u = await r.live.finish(STOP_MS);
    // A cancel meanwhile has said that it is over.
    if (this.#active === r) {
      this.#over();
      if (u.reason !== null) this.#failed(u.reason);
      else this.host.publish("dictation.completed", { source: "browser", audioSeconds: audioSeconds(r.live.seconds), chars: u.final.length,
        durationMs: Math.trunc(this.clock.now() - from) });
    }
    if (u.reason !== null) throw Refused.notNow(u.message);
    return this.#told(r, u);
  }
  cancel(id: string | null, reason: string | null): string {
    const known = reason !== null && CANCEL_REASONS.includes(reason), r = this.#active;
    if (r !== null && r.id === id) this.#drop(known ? reason : "cancelled");
    // One that never started, as the page may not use the microphone, is said all the same.
    else if (id === null && known) this.#failed(reason);
    return write({ ok: true, done: true });
  }
  get recording(): boolean { return this.#active !== null; }
  /** The viewer ended. */
  close(): void { if (this.#active !== null) this.#drop("cancelled"); }

  #find(id: string | null): Recording {
    if (id === null || this.#active?.id !== id) throw new Refused(404, "This recording is unknown or has ended.");
    return this.#active;
  }
  /** From now on nobody may be silent for longer than that: a closed tab, a lost network. */
  #watch(): void {
    this.#unwatch();
    this.#unwatch = this.clock.after(IDLE_MS, () => this.#drop("expired"));
  }
  #over(): void { this.#unwatch(); this.#active = null; }
  #drop(reason: string): void {
    const r = this.#active;
    this.#over();
    r?.live.cancel();
    this.#failed(reason);
  }
  #failed(reason: string): void { this.host.publish("dictation.failed", { source: "browser", reason }); }
  #told({ id, live }: Recording, { final, draft, done }: Update): string {
    return write({ ok: true, id, final, draft, done, seconds: audioSeconds(live.seconds) }); }
}
export const forSession = (s: Session): BrowserDictation => new BrowserDictation(whisperOf(s));
