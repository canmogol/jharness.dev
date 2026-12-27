// Live text while the user speaks (specs 145 and 147, D-180). Takes 16 kHz mono 16-bit PCM as it is recorded, and about every two seconds runs whisper-cli on
// the part that isn't final yet. At a pause, a run of quiet 20 ms frames, the text up to it becomes final, and that audio is never transcribed again; without
// pauses the audio is cut at its quietest point once the rest is about 25 seconds long. One pass runs at a time, and one that takes longer than the interval
// makes the next one wait longer, so that passes never pile up.
import { SYSTEM, within } from "../events/clock.ts";
import { oneLine } from "../agent/javatext.ts";
import { strip } from "../events/paths.ts";
import { BYTES_PER_SECOND, DictationError, samples, seconds } from "./recorder.ts";

/** 20 ms, in samples and in bytes. */
const FRAME = BYTES_PER_SECOND / 2 / 50, FRAME_BYTES = FRAME * 2;
/** A frame below this level is quiet whatever the others are (about -42 dBFS), and so is one below this share of the loudest. */
const QUIET_FLOOR = 260, QUIET_SHARE = 0.12;
/** The least audio that is worth a pass, and a last pass. */
const DRAFT_BYTES = BYTES_PER_SECOND / 2, LAST_BYTES = BYTES_PER_SECOND * 3 / 10;

/** Turns PCM into text, or fails with a DictationError; gives up when the signal is aborted. */
export type Whisper = (pcm: Buffer, signal: AbortSignal) => Promise<string>;
/**
 * What the user sees: `final` won't change any more, `draft` is the latest guess at the rest. A failure has its reason, as the event names it, and a message.
 */
export interface Update { readonly final: string; readonly draft: string; readonly done: boolean; readonly reason: string | null; readonly message: string }
export interface Tuning {
  /** How often a pass runs while audio comes in. */
  readonly intervalMs: number;
  /** The quiet that counts as a pause. */
  readonly pauseMs: number;
  /** The longest rest before it is cut anyway, and the shortest audio that a pause may make final. */
  readonly maxSegmentMs: number;
  readonly minSegmentMs: number;
}
export const TUNING: Tuning = { intervalMs: 2_000, pauseMs: 600, maxSegmentMs: 25_000, minSegmentMs: 1_000 };
export interface LiveOptions { readonly tuning?: Tuning; readonly now?: () => number; readonly listener?: (u: Update) => void }

export const join = (a: string, b: string): string => a === "" ? b : b === "" ? a : `${a} ${b}`;

export class LiveTranscriber {
  readonly #tuning: Tuning;
  readonly #now: () => number;
  readonly #listener: (u: Update) => void;
  readonly #ended = Promise.withResolvers<Update>();
  readonly #stop = new AbortController();
  #tail: Buffer[] = [];
  #length = 0;
  #total = 0;
  #final = "";
  #draft = "";
  /** How long the rest was that the draft was made from: an unchanged one isn't transcribed again. */
  #drafted = -1;
  #running = false;
  #due: number;
  #finishing = false;
  #end: Update | null = null;
  #loud = false;
  /** How many passes have begun. */
  passes = 0;

  constructor(private readonly whisper: Whisper, { tuning = TUNING, now = SYSTEM.now, listener = () => {} }: LiveOptions = {}) {
    this.#tuning = tuning;
    this.#now = now;
    this.#listener = listener;
    this.#due = now() + tuning.intervalMs;
  }

  /** Adds recorded audio, and begins a pass when one is due; false once the recording has ended. */
  append(pcm: Buffer): boolean {
    if (this.#end !== null || this.#finishing) return false;
    const n = pcm.length - pcm.length % 2;
    if (n > 0) {
      // A copy: who gave it may use its memory again.
      const own = Buffer.from(pcm.subarray(0, n));
      this.#tail.push(own);
      this.#length += n;
      this.#total += n;
      this.#loud ||= speech(own);
    }
    if (!this.#running && this.#now() >= this.#due && this.#length !== this.#drafted && this.#length > 0) void this.#passing();
    return true;
  }
  get latest(): Update { return this.#end ?? this.#update(); }
  /** The last update, once the recording has ended. */
  get end(): Update | null { return this.#end; }
  get seconds(): number { return seconds(this.#total); }
  #update(more: Partial<Update> = {}): Update { return { final: this.#final, draft: this.#draft, done: false, reason: null, message: "", ...more }; }

  /** Takes no more audio, runs one last pass over the rest, after the one that runs, and gives the whole text, or why there is none. */
  async finish(ms: number): Promise<Update> {
    this.#finishing = true;
    if (this.#end === null && !this.#running) void this.#passing();
    if (await within(SYSTEM, ms, this.#ended.promise)) return this.#ended.promise;
    this.cancel();
    return this.#update({ done: true, reason: "timeout", message: `transcribing took longer than ${Math.trunc(ms / 1000)}s` });
  }
  /** Drops the audio and the text, and stops a pass that runs; nothing more is told. */
  cancel(): void {
    if (this.#end !== null) return;
    this.#close(this.#update({ done: true, reason: "cancelled", message: "cancelled" }));
    this.#final = this.#draft = "";
    this.#stop.abort();
  }
  #close(u: Update): void {
    this.#end = u;
    this.#tail = [];
    this.#length = 0;
    this.#ended.resolve(u);
  }

  /** One pass, and the last one after it when the recording ended meanwhile. */
  async #passing(): Promise<void> {
    this.#running = true;
    for (let last = false; !last && this.#end === null;) {
      last = this.#finishing;
      const from = this.#now();
      this.passes++;
      try { await (last ? this.#last() : this.#pass()); }
      catch (e) {
        // A cancel ends whisper-cli too, and has said all there is to say.
        if (this.#end === null) {
          const u = this.#update({ done: true, reason: e instanceof DictationError ? e.reason : "whisper-failed", message: (e as Error).message });
          this.#close(u);
          this.#listener(u);
        }
      }
      const now = this.#now(), took = now - from;
      this.#due = now + Math.max(this.#tuning.intervalMs - took, took);
      if (!this.#finishing) break;
    }
    this.#running = false;
  }
  #audio(): Buffer {
    const all = this.#tail.length === 1 ? this.#tail[0]! : Buffer.concat(this.#tail);
    this.#tail = [all];
    return all;
  }
  /** Makes what stands before a pause final, if there is one, or the rest is too long; then a draft of the rest. */
  async #pass(): Promise<void> {
    const pcm = this.#audio(), at = cut(pcm, this.#tuning), rest = pcm.subarray(Math.max(at, 0)), { signal } = this.#stop;
    const done = at > 0 && speech(pcm.subarray(0, at)) ? await this.whisper(pcm.subarray(0, at), signal) : "";
    const guess = this.#end === null && rest.length >= DRAFT_BYTES && speech(rest) ? await this.whisper(rest, signal) : "";
    if (this.#end !== null) return;
    if (at > 0) {
      this.#final = join(this.#final, done);
      this.#tail = [this.#audio().subarray(at)];
      this.#length -= at;
    }
    this.#draft = guess;
    this.#drafted = rest.length;
    this.#listener(this.#update());
  }
  async #last(): Promise<void> {
    const pcm = this.#audio();
    // An unchanged rest keeps its draft.
    const text = pcm.length === this.#drafted && this.#draft !== "" ? this.#draft : pcm.length >= LAST_BYTES && speech(pcm)
      ? await this.whisper(pcm, this.#stop.signal) : "";
    if (this.#end !== null) return;
    this.#final = join(this.#final, text);
    this.#draft = "";
    const none = (reason: string, message: string): Update => this.#update({ done: true, reason, message });
    const u = this.#final !== "" ? this.#update({ done: true }) : this.#total < LAST_BYTES ? none("too-short", "nothing recorded")
      : this.#loud ? none("no-speech", "no speech was heard") : none("silence", "only silence was recorded; check that the microphone may be used");
    this.#close(u);
    this.#listener(u);
  }
}

// ---- Loudness

/** The level (RMS) of each 20 ms frame. */
function levels(pcm: Buffer): Float64Array {
  const s = samples(pcm), out = new Float64Array(Math.trunc(s.length / FRAME));
  for (let f = 0, i = 0; f < out.length; f++) {
    let sum = 0;
    for (const end = i + FRAME; i < end; i++) sum += s[i]! * s[i]!;
    out[f] = Math.sqrt(sum / FRAME);
  }
  return out;
}
/** Whether somebody may speak in it: at least three frames above the quiet floor. */
export function speech(pcm: Buffer): boolean {
  let loud = 0;
  for (const l of levels(pcm)) if (l >= QUIET_FLOOR && ++loud >= 3) return true;
  return false;
}
/**
 * Where to cut the rest into final text, in bytes, or -1: the middle of the last pause, which is long enough, after speech and not too early; else, once the
 * rest is too long, the middle of its quietest 200 ms after the first 40%.
 */
export function cut(pcm: Buffer, t: Tuning): number {
  const level = levels(pcm), quiet = Math.max(QUIET_FLOOR, level.reduce((a, b) => Math.max(a, b), 0) * QUIET_SHARE),
    pause = Math.max(1, Math.trunc(t.pauseMs / 20));
  let best = -1, spoke = false, from = -1;
  for (let f = 0; f <= level.length; f++) {
    if (f < level.length && level[f]! < quiet) { if (from < 0) from = f; continue; }
    const middle = from + Math.trunc(pause / 2);
    if (from >= 0 && spoke && f - from >= pause && middle >= t.minSegmentMs / 20) best = middle;
    from = -1;
    spoke = true;
  }
  if (best > 0) return best * FRAME_BYTES;
  if (level.length === 0 || level.length < t.maxSegmentMs / 20) return -1;
  const window = 10;
  let quietest = -1, low = Infinity;
  for (let f = Math.trunc(level.length * 2 / 5); f + window <= level.length; f++) {
    let sum = 0;
    for (let i = f; i < f + window; i++) sum += level[i]!;
    if (sum < low) [low, quietest] = [sum, f];
  }
  return quietest < 0 ? -1 : (quietest + window / 2) * FRAME_BYTES;
}
/** Text with single spaces. */
export const spaced = (s: string): string => strip(oneLine(s));
