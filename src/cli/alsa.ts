// Records through ALSA's libasound.so.2, which every Linux desktop has, from the `default` capture device; PulseAudio and PipeWire provide it too. The device
// is opened so that no call waits for audio, and a timer takes what there is, so that a stop is heard meanwhile.
import { dlopen, FFIType, ptr, read, type Pointer } from "bun:ffi";
import { CHANNELS, DictationError, Kept, RATE, TAKE_MS, type Device } from "./recorder.ts";

const CAPTURE = 1, NONBLOCK = 1, FORMAT_S16_LE = 2, ACCESS_RW_INTERLEAVED = 3, LATENCY_US = 500_000, EAGAIN = -11;
const DEVICE = Buffer.from("default\0"), FRAME = 2 * CHANNELS, FRAMES = RATE / 10;
/** As much as the device's buffer holds, five blocks, is taken in one go; a device that always has more still leaves the program its turn. */
const MOST_BLOCKS = 5;

const load = () => {
  const { symbols: alsa } = dlopen("libasound.so.2", {
    snd_pcm_open: { args: ["ptr", "ptr", "i32", "i32"], returns: "i32" },
    snd_pcm_set_params: { args: ["ptr", "i32", "i32", "u32", "u32", "i32", "u32"], returns: "i32" },
    snd_pcm_readi: { args: ["ptr", "ptr", "u64"], returns: FFIType.i64_fast },
    snd_pcm_recover: { args: ["ptr", "i32", "i32"], returns: "i32" },
    snd_pcm_close: { args: ["ptr"], returns: "i32" },
    snd_strerror: { args: ["i32"], returns: "cstring" },
    snd_lib_error_set_handler: { args: ["ptr"], returns: "i32" },
  });
  // ALSA writes what is wrong to stderr, across the screen. A function that looks at none of its arguments takes its place; one of ours may only be called
  // on this thread, and PulseAudio's part has its own.
  const { symbols: c } = dlopen("libc.so.6", { getpid: { args: [], returns: "i32" } });
  alsa.snd_lib_error_set_handler((c.getpid as unknown as { ptr: Pointer }).ptr);
  return alsa;
};
let library: ReturnType<typeof load> | null = null;

export class AlsaRecorder implements Device {
  readonly #kept = new Kept();
  readonly #block = Buffer.allocUnsafeSlow(FRAMES * FRAME);
  #device: Pointer | null = null;
  #timer: ReturnType<typeof setInterval> | null = null;
  #lost: DictationError | null = null;
  ended = false;

  listen(block: (pcm: Buffer) => void): void { this.#kept.listener = block; }
  start(): void {
    const no = (why: string): never => { this.#close(); throw new DictationError("no-device", why); };
    try { library ??= load(); }
    catch { no("dictation needs ALSA's libasound.so.2 (the alsa-lib package), which isn't installed"); }
    const alsa = library!, out = new BigUint64Array(1);
    let rc = alsa.snd_pcm_open(ptr(out), ptr(DEVICE), CAPTURE, NONBLOCK);
    if (rc < 0) no(`no microphone: ALSA can't open the default capture device (${this.#error(rc)})`);
    this.#device = read.ptr(ptr(out)) as Pointer;
    rc = alsa.snd_pcm_set_params(this.#device, FORMAT_S16_LE, ACCESS_RW_INTERLEAVED, CHANNELS, RATE, 1, LATENCY_US);
    if (rc < 0) no(`the microphone can't record 16 kHz mono (${this.#error(rc)})`);
    this.#timer = setInterval(() => this.#take(), TAKE_MS);
  }
  #error(rc: number): string { return String(library!.snd_strerror(rc)); }
  #take(): void {
    const alsa = library!;
    for (let i = 0; i < MOST_BLOCKS && this.#device !== null; i++) {
      const n = Number(alsa.snd_pcm_readi(this.#device, ptr(this.#block), FRAMES));
      if (n === EAGAIN || n === 0) return;
      if (n < 0) {
        const r = alsa.snd_pcm_recover(this.#device, n, 1);
        if (r < 0) { this.#lost = new DictationError("device-lost", "the microphone stopped: " + this.#error(r)); this.#end(); }
        continue;
      }
      this.#kept.add(Buffer.from(this.#block.subarray(0, n * FRAME)));
      if (this.#kept.full) this.#end();
      if (n < FRAMES) return;
    }
  }
  #end(): void { this.ended = true; this.#close(); }
  #close(): void {
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
    const device = this.#device;
    this.#device = null;
    if (device !== null) library!.snd_pcm_close(device);
  }
  stop(): Buffer {
    // What came since the last time.
    this.#take();
    this.#close();
    if (this.#lost !== null && this.#kept.size === 0) throw this.#lost;
    return this.#kept.all();
  }
  cancel(): void { this.#close(); }
}
