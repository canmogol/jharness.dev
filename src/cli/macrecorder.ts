// Records through macOS's AudioQueue (AudioToolbox), from the default input. It hands each filled buffer to a callback in a run loop: one of our own mode,
// which a timer runs for a moment, so that the callback comes on the program's one thread and nothing else of the system's does. The first recording makes
// macOS ask whether the terminal may use the microphone; when it may not, the audio is silence, which the dictation reports.
import { dlopen, JSCallback, ptr, read, toArrayBuffer, type Pointer } from "bun:ffi";
import { BYTES_PER_SECOND, CHANNELS, DictationError, Kept, RATE, TAKE_MS, type Device } from "./recorder.ts";

const LINEAR_PCM = 0x6c70636d, SIGNED_PACKED = 4 | 8, BUFFERS = 5, UTF8 = 0x08000100, HANDLED_SOURCE = 4;
/** AudioQueueBuffer on 64 bits: where mAudioData and mAudioDataByteSize are. */
const DATA = 8, DATA_SIZE = 16;
/** Longer than a queue takes to go. */
const GONE_MS = 5000;

const load = () => {
  const { symbols: cf } = dlopen("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation", {
    CFRunLoopGetCurrent: { args: [], returns: "ptr" },
    CFRunLoopRunInMode: { args: ["ptr", "f64", "bool"], returns: "i32" },
    CFStringCreateWithCString: { args: ["ptr", "ptr", "u32"], returns: "ptr" },
  });
  const { symbols: queue } = dlopen("/System/Library/Frameworks/AudioToolbox.framework/AudioToolbox", {
    AudioQueueNewInput: { args: ["ptr", "ptr", "ptr", "ptr", "ptr", "u32", "ptr"], returns: "i32" },
    AudioQueueAllocateBuffer: { args: ["ptr", "u32", "ptr"], returns: "i32" },
    AudioQueueEnqueueBuffer: { args: ["ptr", "ptr", "u32", "ptr"], returns: "i32" },
    AudioQueueStart: { args: ["ptr", "ptr"], returns: "i32" },
    AudioQueueStop: { args: ["ptr", "bool"], returns: "i32" },
    AudioQueueDispose: { args: ["ptr", "bool"], returns: "i32" },
  });
  return { cf, queue, mode: cf.CFStringCreateWithCString(null, ptr(Buffer.from("jharness.dictation\0")), UTF8)! };
};
let library: ReturnType<typeof load> | null = null;

export class MacRecorder implements Device {
  readonly #kept = new Kept();
  #queue: Pointer | null = null;
  #callback: JSCallback | null = null;
  #timer: ReturnType<typeof setInterval> | null = null;
  #stopping = false;
  ended = false;

  listen(block: (pcm: Buffer) => void): void { this.#kept.listener = block; }
  start(): void {
    const no = (why: string): never => { this.#close(); throw new DictationError("no-device", why); };
    try { library ??= load(); } catch (e) { no("AudioQueue failed: " + (e as Error).message); }
    const { cf, queue: aq, mode } = library!, format = new DataView(new ArrayBuffer(40)), out = new BigUint64Array(1);
    // AudioStreamBasicDescription.
    format.setFloat64(0, RATE, true);
    for (const [i, v] of [LINEAR_PCM, SIGNED_PACKED, 2 * CHANNELS, 1, 2 * CHANNELS, CHANNELS, 16].entries()) format.setUint32(8 + 4 * i, v, true);
    this.#callback = new JSCallback((_user: Pointer, _queue: Pointer, buffer: Pointer) => this.#filled(buffer),
      { args: ["ptr", "ptr", "ptr", "ptr", "u32", "ptr"], returns: "void" });
    let rc = aq.AudioQueueNewInput(ptr(format), this.#callback.ptr, null, cf.CFRunLoopGetCurrent(), mode, 0, ptr(out));
    if (rc !== 0) no(`no microphone: AudioQueue can't record from the default input (OSStatus ${rc})`);
    this.#queue = read.ptr(ptr(out)) as Pointer;
    for (let i = 0; i < BUFFERS; i++) {
      rc = aq.AudioQueueAllocateBuffer(this.#queue, BYTES_PER_SECOND / 10, ptr(out)) || aq.AudioQueueEnqueueBuffer(this.#queue, read.ptr(ptr(out)) as Pointer,
        0, null);
      if (rc !== 0) no(`AudioQueue can't set up its buffers (OSStatus ${rc})`);
    }
    rc = aq.AudioQueueStart(this.#queue, null);
    if (rc !== 0) no(`the microphone didn't start (OSStatus ${rc}); is an input device connected and chosen in System Settings → Sound → Input?`);
    this.#timer = setInterval(() => this.#take(), TAKE_MS);
  }
  /** Runs the callbacks that wait. */
  #take(): void {
    if (this.#queue === null) return;
    const { cf, mode } = library!;
    for (let i = 0; i < BUFFERS && cf.CFRunLoopRunInMode(mode, 0, true) === HANDLED_SOURCE; i++);
    // Not from inside a callback, which the queue is in the middle of.
    if (this.ended) this.#close();
  }
  #filled(buffer: Pointer): void {
    // An error may not leave a callback: the program would end.
    try {
      const size = read.u32(buffer, DATA_SIZE);
      if (size > 0) this.#kept.add(Buffer.from(new Uint8Array(toArrayBuffer(read.ptr(buffer, DATA) as Pointer, 0, size))));
      // The stop hands back what was half full, which counts, but doesn't go into the queue again.
      if (this.#stopping) return;
      if (this.#kept.full || library!.queue.AudioQueueEnqueueBuffer(this.#queue, buffer, 0, null) !== 0) this.ended = true;
    } catch { this.ended = true; }
  }
  #close(): void {
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
    this.#stopping = true;
    const queue = this.#queue, callback = this.#callback;
    if (queue === null) { callback?.close(); this.#callback = null; return; }
    // The stop is at once, and the microphone is off after it. To dispose of the queue at once too would hold the program for half a second; it goes by itself.
    library!.queue.AudioQueueStop(queue, true);
    library!.queue.AudioQueueDispose(queue, false);
    this.#queue = this.#callback = null;
    // Nothing runs its run loop any more, so nothing calls this; freed once the queue is surely gone.
    setTimeout(() => callback?.close(), GONE_MS).unref();
  }
  stop(): Buffer {
    this.#take();
    this.#close();
    return this.#kept.all();
  }
  cancel(): void { this.#close(); }
}
