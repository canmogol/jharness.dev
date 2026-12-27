// The recorder's own process: `jharness __record` opens the default microphone, writes the audio to stdout as it comes, and ends when its stdin does, as it
// does
// when JHarness dies. A sound system may take seconds over a call, or never return from it, and the program that asked has one thread for everything.
import { dlopen } from "bun:ffi";
import { AlsaRecorder } from "./alsa.ts";
import { MacRecorder } from "./macrecorder.ts";
import { DictationError, RECORD, TAKE_MS, type Device } from "./recorder.ts";

/** What goes over stdout: one of these, the length of what follows in four bytes, and that. */
export const OPENED = 1, AUDIO = 2, FAILED = 3;
/** A process that its sound system holds for longer than this is ended by the kernel: nothing else could, when JHarness is gone. In seconds. */
const STUCK = 15;

export const command = (): string[] =>
  Bun.main.startsWith("/$bunfs/") ? [process.execPath, RECORD] : [process.execPath, "--no-env-file", "--config=/dev/null", import.meta.path];

export async function run(device: Device = process.platform === "darwin" ? new MacRecorder() : new AlsaRecorder()): Promise<number> {
  const { symbols: c } = dlopen(process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6",
    { alarm: { args: ["u32"], returns: "u32" }, setsid: { args: [], returns: "i32" } });
  // Out of the terminal's reach: its Ctrl-C and Ctrl-Z are JHarness's.
  c.setsid();
  c.alarm(STUCK);
  const send = (kind: number, body: Uint8Array): void => {
    const head = Buffer.alloc(5);
    head.writeUInt8(kind);
    head.writeUInt32LE(body.length, 1);
    process.stdout.write(Buffer.concat([head, body]));
  }, failed = (e: unknown): void => {
    const { reason, message } = e instanceof DictationError ? e : new DictationError("no-device", "recording failed: " + (e as Error).message);
    send(FAILED, Buffer.from(JSON.stringify({ reason, message })));
  };
  const over = Promise.withResolvers<void>();
  // Nobody reads any more: JHarness is gone.
  process.stdout.on("error", () => process.exit(0));
  process.stdin.on("error", over.resolve).on("end", over.resolve).on("close", over.resolve).resume();
  device.listen(pcm => send(AUDIO, pcm));
  try {
    device.start();
    send(OPENED, Buffer.alloc(0));
    const tick = setInterval(() => { c.alarm(STUCK); if (device.ended) over.resolve(); }, TAKE_MS);
    await over.promise;
    clearInterval(tick);
    device.stop();
  } catch (e) { failed(e); }
  c.alarm(STUCK);
  await new Promise<void>(done => process.stdout.write("", () => done()));
  return 0;
}

// Without a top-level await, which a program built with bytecode can't have.
if (import.meta.main) void run().then(code => process.exit(code));
