// Records the default microphone as 16 kHz, 16-bit, mono PCM (spec 111, D-145) through the system's own audio API: alsa.ts on Linux, macrecorder.ts on macOS,
// both in a process of their own (recording.ts), which microphone.ts starts. One recording for each recorder.

/** The argument that makes this program the recorder. */
export const RECORD = "__record";
export const RATE = 16_000, CHANNELS = 1, BYTES_PER_SECOND = RATE * CHANNELS * 2;
/** The longest recording: it stops by itself after this many seconds. */
export const MAX_SECONDS = 300;

/** Why there is no text, as the event says it, and a message for the user. */
export class DictationError extends Error { constructor(readonly reason: string, message: string) { super(message); } }

export interface Recorder {
  /** Gets each block of audio as it is recorded, for the live text (spec 147); set before the start. A recorder that ignores it gives all at the stop. */
  listen(block: (pcm: Buffer) => void): void;
  /** Throws a DictationError when there is no input device, or no permission. */
  start(): void | Promise<void>;
  /** Stops, and gives the whole recording. */
  stop(): Buffer | Promise<Buffer>;
  /** Stops and drops the audio. */
  cancel(): void;
  /** Whether it stopped by itself: at the time limit, or because the device went away. */
  readonly ended: boolean;
}
/** One in this process, whose system may hold it for as long as it likes. */
export interface Device extends Recorder { start(): void; stop(): Buffer }
/** What the recorders of both systems do with the audio: keep it up to the limit, and hand it on. */
export class Kept {
  readonly #blocks: Buffer[] = [];
  #size = 0;
  listener: (pcm: Buffer) => void = () => {};
  get full(): boolean { return this.#size >= MAX_SECONDS * BYTES_PER_SECOND; }
  get size(): number { return this.#size; }
  add(block: Buffer): void {
    if (this.full) return;
    this.#blocks.push(block);
    this.#size += block.length;
    // The live text is a preview, and its failure doesn't stop the recording.
    try { this.listener(block); } catch { /* the whole of it comes from the stop */ }
  }
  all(): Buffer { return Buffer.concat(this.#blocks); }
}
/** How often a recorder takes what the system has, in milliseconds. */
export const TAKE_MS = 50;

// ---- WAV, which whisper-cli reads

/** A RIFF WAVE file around 16-bit little-endian PCM. */
export function wav(pcm: Buffer, rate = RATE, channels = CHANNELS): Buffer {
  const size = pcm.length - pcm.length % (2 * channels), b = Buffer.alloc(44);
  b.write("RIFF", 0, "ascii");
  b.writeUInt32LE(36 + size, 4);
  b.write("WAVEfmt ", 8, "ascii");
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(channels, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * channels * 2, 28);
  b.writeUInt16LE(channels * 2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36, "ascii");
  b.writeUInt32LE(size, 40);
  return Buffer.concat([b, pcm.subarray(0, size)]);
}
export const seconds = (bytes: number): number => bytes / BYTES_PER_SECOND;
/** The samples of PCM, which are little-endian like every system we build for. */
export const samples = (pcm: Buffer): Int16Array => {
  // They must start at an even address.
  const b = pcm.byteOffset % 2 === 0 ? pcm : Buffer.from(new Uint8Array(pcm).buffer);
  return new Int16Array(b.buffer, b.byteOffset, b.length >> 1);
};
