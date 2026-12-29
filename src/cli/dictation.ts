// Dictation on the prompt (specs 111 and 147, D-145): the key starts a recording, the key again stops it, and local whisper.cpp turns the speech into text,
// which goes into the prompt at the cursor; Esc cancels. Nothing is sent by itself, and the audio never leaves the machine. While it records, the text so far
// shows under dictation's line.
import { constants as c, mkdtempSync, writeFileSync } from "node:fs";
import { join as path } from "node:path";
import type { Session } from "../agent/session.ts";
import { SYSTEM } from "../events/clock.ts";
import type { HostType } from "../events/eventtypes.ts";
import * as F from "../events/files.ts";
import { double, Num, type Fields } from "../events/json.ts";
import { readText } from "../events/readtext.ts";
import { Folder } from "../events/safefs.ts";
import { inSlices } from "../events/slices.ts";
import { folderOf, ModelStore, WHISPER_BASE_EN } from "../net/modelstore.ts";
import { Cancel } from "../process/cancel.ts";
import { resolve, type Executable } from "../process/executables.ts";
import { join, LiveTranscriber, spaced, type Update, type Whisper } from "./livetranscriber.ts";
import { Microphone } from "./microphone.ts";
import { DictationError, MAX_SECONDS, samples, seconds, wav, type Recorder } from "./recorder.ts";
import type { Dictation as Seam } from "./seams.ts";
import { elapsed } from "./statusstate.ts";
import { escape } from "./terminalsafe.ts";
import type { Tui } from "./tui.ts";
import { ASCII_FRAMES, FRAMES } from "./waitingline.ts";

/** From when on it is said that the microphone isn't open yet. */
const SLOW_MS = 1000;
const WHISPER = "whisper-cli", MODEL = WHISPER_BASE_EN, TRANSCRIBE_MS = 180_000;
/** The most that is read of a transcript: five minutes of speech are a few thousand characters. */
const MOST_TEXT = 256 * 1024;

/** What dictation needs of the session and the screen. */
export interface Host {
  /** What is missing for a transcription, or null. */
  missing(): DictationError | null;
  readonly whisper: Whisper;
  publish(type: HostType, body: Fields): void;
  /** A line above the prompt. */
  notice(text: string): void;
  insert(text: string): void;
  redraw(): void;
}

// ---- whisper-cli

/** It for a session: from PATH, outside the workspace, in the children's sandbox without a network, with the model that `jharness models pull` fetched. */
export function whisperOf(s: Session): Pick<Host, "missing" | "whisper" | "publish"> {
  const store = new ModelStore(folderOf(s.home)), exe = (): Executable | null => resolve(WHISPER, s.workspace), model = (): string | null =>
    store.present(MODEL) ? store.path(MODEL) : null;
  return {
    missing: () => missing(exe() !== null, model() !== null),
    publish: (type, body) => { s.bus.publish({ agent: "dictation", turn: 0 }, type, body); },
    async whisper(pcm, signal) {
      const run = exe(), m = model();
      if (run === null) throw new DictationError("no-whisper", WHISPER + " went away");
      if (m === null) throw new DictationError("no-model", MODEL.name + " went away");
      let dir: string | null = null;
      try {
        dir = mkdtempSync(path(s.childTmp, "dictation-"));
        const at = path(dir, "speech.wav"), out = path(dir, "speech.txt"), cwd = dir;
        writeFileSync(at, wav(pcm), { mode: 0o600, flag: "wx" });
        const r = await Cancel.by(signal, () => s.dictationRunner.run(run, args(m, at), cwd, TRANSCRIBE_MS));
        if (r.exitCode !== 0) throw new DictationError("whisper-failed", `${WHISPER} failed (exit ${r.exitCode}): ${lastLine(r.output)}`);
        // Spec 112: the text is what it writes to a file; its output has log lines, its own and OpenMP's. It may leave a link there, which isn't followed.
        if (!F.linkInfo(out)?.isFile()) throw new DictationError("whisper-failed", `${WHISPER} wrote no transcript: ${lastLine(r.output)}`);
        return transcript(readText(out, { limit: MOST_TEXT, flags: c.O_NOFOLLOW }));
      } catch (e) { throw e instanceof DictationError ? e : new DictationError("whisper-failed", `${WHISPER} couldn't run: ${(e as Error).message}`); }
      finally { if (dir !== null) await inSlices(Folder.deletingTree(dir)); }
    },
  };
}
export function missing(whisper: boolean, model: boolean): DictationError | null {
  if (!whisper) return new DictationError("no-whisper",
    "dictation needs whisper.cpp's whisper-cli on PATH: brew install whisper-cpp on macOS; on Linux, build it" +
    " (github.com/ggml-org/whisper.cpp) and put build/bin/whisper-cli on PATH");
  return model ? null : new DictationError("no-model",
    `dictation needs the Whisper model: jharness models pull ${MODEL.name} (${Math.trunc(MODEL.bytes / 1_000_000)} MB)`);
}
/** English, plain text without times or progress, into a file next to the audio; on the CPU, as the GPU needs services that the sandbox doesn't open. */
export const args = (model: string, audio: string): string[] => ["-m", model, "-f", audio, "-l", "en", "-nt", "-np", "-ng", "-otxt", "-of",
  audio.replace(/\.wav$/, "")];
/** The text lines of a transcript as one, without log lines, marks such as [BLANK_AUDIO], and control characters. */
export const transcript = (text: string): string =>
  spaced(text.split(/\r\n|[\n\x0b\f\r\u0085\u2028\u2029]/).filter(l => !/^(?:whisper_|main:|system_info)/.test(l))
  .map(l => spaced(l.replace(/\[[A-Z_ ]+\]|\([a-z ]+\)/g, "").replace(/[\0-\x1f\x7f-\x9f]+/g, " "))).filter(l => l !== "").join(" "));
const lastLine = (output: string): string => output.trimEnd().split(/[\r\n]/).at(-1)!.trim();
/** Whether the loudest sample is below about -60 dBFS: what macOS gives when the terminal may not use the microphone. */
export const silent = (pcm: Buffer): boolean => samples(pcm).every(s => Math.abs(s) < 33);
/** Seconds of audio as the events say them, to a tenth. */
export const audioSeconds = (s: number): Num => new Num(double(Math.round(s * 10) / 10), false);

export function forThisSystem(system: string = process.platform): Recorder {
  if (system === "darwin" || system === "linux") return new Microphone();
  return { ended: true, listen() {}, cancel() {}, stop: () => Buffer.alloc(0),
    start() { throw new DictationError("no-recorder", "dictation records on macOS and Linux only"); } };
}

// ---- The dictation

/** One recording: the live transcriber, and how much of the audio it got as it came. */
interface Take { readonly recorder: Recorder; readonly live: LiveTranscriber; fed: number; open: boolean }
export interface DictationOptions {
  readonly recorder?: () => Recorder;
  /** In milliseconds, for the times shown. */
  readonly now?: () => number;
  readonly live?: (whisper: Whisper, listener: (u: Update) => void) => LiveTranscriber;
  /** The key's name in the hints. */
  readonly key?: string;
}
export class Dictation implements Seam {
  readonly #recorder: () => Recorder;
  readonly #now: () => number;
  readonly #live: NonNullable<DictationOptions["live"]>;
  readonly #key: string;
  state: "idle" | "recording" | "transcribing" = "idle";
  /** The recording that goes on; what an earlier one still does finds another here, and does nothing more. */
  #take: Take | null = null;
  #preview: Update | null = null;
  #since = 0;
  #unwatch: () => void = () => {};
  constructor(private readonly host: Host, { recorder = forThisSystem, now = SYSTEM.now, live = (w, listener) => new LiveTranscriber(w, { listener }),
    key = "Ctrl+G" }: DictationOptions = {}) {
    [this.#recorder, this.#now, this.#live, this.#key] = [recorder, now, live, key];
  }

  get active(): boolean { return this.state !== "idle"; }
  /** The live text while dictation is on, or null. */
  get preview(): Update | null { const p = this.#preview; return p !== null && this.active && join(p.final, p.draft) !== "" ? p : null; }

  toggle(): void {
    if (this.state === "idle") void this.#start();
    else if (this.state === "recording") void this.#transcribe();
  }
  cancel(): boolean {
    if (this.state === "idle") return false;
    this.#end()?.cancel();
    this.#failed("cancelled", "▸ dictation cancelled");
    return true;
  }
  /** Ends what goes on; gives the recorder, which still holds the device. */
  #end(): Recorder | null {
    const t = this.#take;
    this.#unwatch();
    this.state = "idle";
    this.#take = this.#preview = null;
    t?.live.cancel();
    return t?.recorder ?? null;
  }
  #failed(reason: string, notice: string): void {
    this.host.publish("dictation.failed", { reason });
    this.host.notice(notice);
    this.host.redraw();
  }
  #fail(e: DictationError): void { this.#failed(e.reason, "▸ dictation: " + e.message); }

  async #start(): Promise<void> {
    // Asked first, so that nothing is recorded that can't be turned into text.
    const no = this.host.missing();
    if (no !== null) { this.#fail(no); return; }
    const recorder = this.#recorder(), take: Take = { recorder, fed: 0, open: false, live: this.#live(this.host.whisper, u => this.#updated(take, u)) };
    recorder.listen(b => { if (take.live.append(b)) take.fed += b.length; });
    this.#take = take;
    this.state = "recording";
    this.#since = this.#now();
    this.host.redraw();
    try { await recorder.start(); }
    catch (e) {
      // Esc was faster, and has said so.
      if (this.#take !== take || this.state !== "recording") return;
      this.#end();
      this.#fail(e instanceof DictationError ? e : new DictationError("no-device", "recording failed: " + String(e)));
      return;
    }
    if (this.#take !== take || this.state !== "recording") return;
    take.open = true;
    this.#since = this.#now();
    this.host.publish("dictation.started", {});
    // It stops by itself at the limit, or when the device goes.
    const watch = setInterval(() => { if (recorder.ended || this.#now() - this.#since >= MAX_SECONDS * 1000) void this.#transcribe(); }, 200);
    this.#unwatch = () => clearInterval(watch);
  }
  #updated(take: Take, u: Update): void {
    if (this.#take !== take) return;
    if (!u.done) { this.#preview = u; this.host.redraw(); return; }
    // The last pass's text is put in by the stop. One that fails while the user speaks ends the dictation.
    if (u.reason === null || this.state !== "recording") return;
    this.#end()?.cancel();
    this.#fail(new DictationError(u.reason, u.message));
  }
  /** After the stop: the rest of the audio goes to the transcriber, whose last pass gives the whole text. */
  async #transcribe(): Promise<void> {
    const take = this.#take!, from = this.#now(), { recorder, live } = take;
    this.#unwatch();
    this.state = "transcribing";
    this.#since = from;
    this.host.redraw();
    let length: number, text: string;
    try {
      let pcm: Buffer;
      try { pcm = await recorder.stop(); }
      catch (e) { throw e instanceof DictationError ? e : new DictationError("device-lost", "recording failed: " + String(e)); }
      if (this.#take !== take) return;
      length = seconds(pcm.length);
      if (length < 0.3) throw new DictationError("too-short", "nothing recorded");
      if (silent(pcm)) throw new DictationError("silence",
        "only silence was recorded; on macOS, check that the terminal may use the microphone (System Settings → Privacy & Security → Microphone)");
      // What the recorder kept but didn't hand on, up to the stop.
      if (pcm.length > take.fed) live.append(pcm.subarray(take.fed));
      const u = await live.finish(TRANSCRIBE_MS);
      if (u.reason !== null) throw ["silence", "no-speech"].includes(u.reason) ? new DictationError("no-speech", "no speech was heard")
        : new DictationError(u.reason, u.message);
      text = u.final;
    } catch (e) {
      // Esc has ended it, and said so.
      if (this.#take !== take) return;
      this.#end();
      this.#fail(e instanceof DictationError ? e : new DictationError("whisper-failed", (e as Error).message));
      return;
    }
    if (this.#take !== take) return;
    this.#end();
    this.host.insert(text);
    this.host.publish("dictation.completed", { audioSeconds: audioSeconds(length), chars: text.length, durationMs: Math.trunc(this.#now() - from) });
    this.host.redraw();
  }

  // ---- What shows

  /** Its line: `● recording · 4s · Ctrl+G stops · Esc cancels`, then `⠹ transcribing · 2s · Esc cancels`; null when nothing goes on. */
  render(frame: number, unicode: boolean, width: number): string | null {
    if (this.state === "idle") return null;
    const sep = unicode ? " · " : " - ", time = elapsed(Math.max(0, Math.trunc((this.#now() - this.#since) / 1000))), frames = unicode ? FRAMES : ASCII_FRAMES,
      max = Math.max(1, width - 1);
    // The dot blinks: four frames on, four off.
    const opening = this.state === "recording" && this.#take?.open === false && this.#now() - this.#since >= SLOW_MS;
    const line = opening ? `${frames[frame % frames.length]} opening the microphone${sep}${time}${sep}Esc cancels` : this.state === "recording"
      ? `${frame % 8 < 4 ? unicode ? "●" : "*" : " "} recording${sep}${time}${sep}${this.#key} stops${sep}Esc cancels`
      : `${frames[frame % frames.length]} transcribing${sep}${time}${sep}Esc cancels`;
    return line.length <= max ? line : line.slice(0, max - 1) + (unicode ? "…" : ".");
  }
  /** Styles its rows; set by the UI. */
  style: { mark(s: string): string; dim(s: string): string } = { mark: s => s, dim: s => s };
  rows(frame: number, unicode: boolean, columns: number, rows: number): string[] {
    const line = this.render(frame, unicode, columns), p = this.preview;
    if (line === null) return [];
    const at = line.indexOf(" "), text = p === null ? [] : previewRows(escape(p.final), escape(p.draft), columns, previewRoom(rows), unicode);
    return [this.style.mark(line.slice(0, at)) + line.slice(at),
      ...text.map(r => r.text.slice(0, r.split) + (r.split < r.text.length ? this.style.dim(r.text.slice(r.split)) : ""))];
  }
}
/** How many rows the live text may take in a window so many rows high. */
export const previewRoom = (rows: number): number => rows < 8 ? 0 : rows < 16 ? 1 : 3;
/** A row of live text: up to `split` it is final, the rest is a draft. */
export interface PreviewRow { readonly text: string; readonly split: number }
/** The live text wrapped at spaces, one column short of the window: its last `room` rows. When there are more, the first one shown begins with an ellipsis. */
export function previewRows(final: string, draft: string, width: number, room: number, unicode: boolean): PreviewRow[] {
  const f = spaced(final), text = join(f, spaced(draft)), max = Math.max(1, width - 1), more = unicode ? "…" : "...",
    clamp = (n: number, most: number): number => Math.min(Math.max(n, 0), most);
  if (text === "" || room <= 0) return [];
  // Only the end shows, however long the text is.
  const spans: [from: number, to: number][] = [];
  for (let at = 0; at < text.length;) {
    let end = Math.min(text.length, at + max);
    if (end < text.length) { const space = text.lastIndexOf(" ", end); if (space > at) end = space; }
    spans.push([at, end]);
    for (at = end; text[at] === " ";) at++;
  }
  const cut = spans.length > room;
  return spans.slice(-room).map(([from, to], i) => {
    const row = text.slice(from, to), split = clamp(f.length - from, row.length);
    if (i > 0 || !cut) return { text: row, split };
    const drop = clamp(more.length + row.length - max, row.length), rest = row.slice(drop);
    // Where all of the row is a draft, the ellipsis is too.
    return { text: more + rest, split: f.length <= from + drop ? 0 : clamp(split - drop, rest.length) + more.length };
  });
}

/** What the terminal UI adds for a session. */
export function dictation(tui: Tui, s: Session, o: DictationOptions = {}, host: Partial<Host> = {}): Dictation {
  const d = new Dictation({ ...whisperOf(s), notice: t => tui.screen.notice(t), insert: t => tui.insertText(t), redraw: () => tui.screen.redraw(), ...host },
    { key: tui.keyName, ...o });
  d.style = { mark: t => tui.styler.bold("error", t), dim: t => tui.styler.dim(t) };
  return d;
}
