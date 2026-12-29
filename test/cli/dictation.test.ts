// Dictation: whisper-cli's live passes, the prompt's and the browser's recordings, the key, and the recorder on Linux. No microphone and no model: a recorder
// that hands on what a test feeds it, and canned text.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BrowserDictation, IDLE_MS, MAX_BYTES } from "../../src/cli/browserdictation.ts";
import { openViewer } from "../../src/cli/browsercontrol.ts";
import { args, Dictation, dictation as forTui, forThisSystem, missing, previewRoom, previewRows, silent, transcript, whisperOf,
  type Host } from "../../src/cli/dictation.ts";
import { allowed, choose, dictationKey, taken, WIDGET } from "../../src/cli/dictationkey.ts";
import { Microphone } from "../../src/cli/microphone.ts";
import { ctrl } from "../../src/cli/keys.ts";
import { cut, LiveTranscriber, speech as heard, TUNING, type Update, type Whisper } from "../../src/cli/livetranscriber.ts";
import { BYTES_PER_SECOND, DictationError, Kept, RATE, RECORD, seconds, wav, type Recorder } from "../../src/cli/recorder.ts";
import { write, type Fields } from "../../src/events/json.ts";
import { Refused } from "../../src/web/control.ts";
import { WHISPER_BASE_EN } from "../../src/net/modelstore.ts";
import { logged, open } from "../agent/opened.ts";
import { cleanUp, dir, file, MAC, temp } from "../support/help.ts";
import { spent } from "../support/holds.ts";
import { SimClock } from "../support/simclock.ts";
import { until } from "../support/until.ts";
import { live, Ui, wait, type Key } from "./ui.ts";

afterEach(cleanUp);
/** A tone, loud enough or not to count as speech. */
function tone(s: number, amplitude: number): Buffer {
  const b = Buffer.alloc(Math.round(s * RATE) * 2);
  for (let i = 0; i < b.length / 2; i++) b.writeInt16LE(Math.trunc(amplitude * Math.sin(2 * Math.PI * 300 * i / RATE)), i * 2);
  return b;
}
const speech = (s: number): Buffer => tone(s, 8000), quiet = (s: number): Buffer => tone(s, 0), all = (...b: Buffer[]): Buffer => Buffer.concat(b);
/** Lets every pass that has its text go on to its end. */
const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const length = (pcm: Buffer): number => Math.round(pcm.length * 10 / BYTES_PER_SECOND) / 10;
const DEVICE = new DictationError("no-device", "no microphone: ALSA can't open the default capture device (No such file or directory)");

describe("LiveTranscriberTest", () => {
  let now: number, cost: number, windows: number[], updates: Update[];
  beforeEach(() => { [now, cost, windows, updates] = [0, 0, [], []]; });
  const whisper: Whisper = async pcm => { const s = length(pcm); windows.push(s); now += cost; return "s" + s; };
  const make = (w: Whisper = whisper): LiveTranscriber => new LiveTranscriber(w, { now: () => now, listener: u => updates.push(u) });
  /** A second at a time, and the clock with it. */
  const feed = async (t: LiveTranscriber, audio: Buffer): Promise<void> => {
    for (let at = 0; at < audio.length; at += BYTES_PER_SECOND) { now += 1000; t.append(audio.subarray(at, at + BYTES_PER_SECOND)); await settle(); }
  };
  test("draftsComeOnTheInterval", async () => {
    const t = make();
    await feed(t, speech(1));
    expect(t.passes, "not due before two seconds").toBe(0);
    await feed(t, speech(1));
    expect(windows).toEqual([2]);
    expect(updates.at(-1)).toMatchObject({ final: "", draft: "s2" });
    await feed(t, speech(2));
    expect(windows, "the whole rest again: nothing is final yet").toEqual([2, 4]);
    expect(t.latest.draft).toBe("s4");
  });
  test("aPauseMakesTheTextFinal", async () => {
    const t = make();
    await feed(t, all(speech(2), quiet(1), speech(1)));
    // At 2 s a draft; at 4 s the pause, from 2.0 s, is cut at 2.3 s, and the rest is a draft.
    expect(windows).toEqual([2, 2.3, 1.7]);
    expect(updates.at(-1)).toMatchObject({ final: "s2.3", draft: "s1.7" });
    await feed(t, speech(2));
    expect(windows.at(-1), "only what follows the pause").toBe(3.7);
    expect(t.latest.final).toBe("s2.3");
    expect(await t.finish(5000)).toEqual({ final: "s2.3 s3.7", draft: "", done: true, reason: null, message: "" });
    expect(windows, "no last pass over what didn't change").toHaveLength(4);
  });
  test("aLongTailIsCutAtItsQuietestPoint", async () => {
    const t = make();
    // A dip of 200 ms at 18 s: too short for a pause, and the quietest place.
    await feed(t, all(speech(18), quiet(0.2), speech(7.8)));
    expect(t.latest).toMatchObject({ final: "s18.1", draft: "s7.9" });
    expect(Math.max(...windows)).toBeLessThanOrEqual(26);
  });
  test("slowPassesWaitLongerInsteadOfPilingUp", async () => {
    cost = 3000;
    const t = make();
    await feed(t, speech(2));
    expect(t.passes).toBe(1);
    // It began at 2 s and ended at 5 s: the next is due at 8 s, not at 4 s.
    for (const [at, passes] of [[6000, 1], [7000, 1], [8000, 2]] as const) { now = at; t.append(speech(1)); await settle();
      expect(t.passes, `at ${at}`).toBe(passes); }
    [cost, now] = [0, 0];
    const gate = Promise.withResolvers<void>(), q = make(async (pcm, s) => { await gate.promise; return whisper(pcm, s); });
    await feed(q, speech(6));
    expect(q.passes, "one pass, however much audio came").toBe(1);
    gate.resolve();
    await settle();
    await feed(q, speech(4));
    expect(windows.at(-1), "the next one takes all there is").toBe(10);
  });
  test("finishTranscribesTheRest", async () => {
    const t = make();
    await feed(t, speech(2));
    t.append(speech(0.5));
    expect(await t.finish(5000)).toMatchObject({ final: "s2.5", done: true });
    expect(updates.at(-1)!.done).toBe(true);
    expect(t.append(speech(1)), "no audio after the stop").toBe(false);
  });
  test("finishAfterTheRunningPass", async () => {
    const gate = Promise.withResolvers<void>(), t = make(async pcm => { await gate.promise; return "s" + length(pcm); });
    await feed(t, speech(2));
    const end = t.finish(10_000);
    await settle();
    expect(t.passes, "no second pass beside it").toBe(1);
    gate.resolve();
    expect((await end).final, "the last pass keeps the unchanged draft").toBe("s2");
    expect(t.passes).toBe(2);
  });
  test("cancelDropsEverything", async () => {
    let given: AbortSignal | null = null;
    const gate = Promise.withResolvers<string>(), t = make((_, signal) => { given = signal; return gate.promise; });
    await feed(t, speech(2));
    t.cancel();
    expect(given!.aborted, "whisper-cli is stopped").toBe(true);
    gate.resolve("late");
    await settle();
    expect(updates).toEqual([]);
    expect((await t.finish(1000)).reason).toBe("cancelled");
    expect(t.append(speech(1))).toBe(false);
    expect(t.latest).toMatchObject({ final: "", draft: "" });
  });
  test("failuresAreSaid", async () => {
    const t = make();
    await feed(t, quiet(3));
    expect((await t.finish(5000)).reason).toBe("silence");
    expect(windows, "silence is never sent to whisper").toEqual([]);
    const f = make(async () => { throw new DictationError("whisper-failed", "whisper-cli failed (exit 1): bad model"); });
    await feed(f, speech(2));
    expect(updates.at(-1)!.reason).toBe("whisper-failed");
    expect(f.append(speech(1))).toBe(false);
    expect((await f.finish(1000)).reason).toBe("whisper-failed");
    for (const [s, reason] of [[1, "no-speech"], [0.1, "too-short"]] as const) { const e = make(async () => ""); e.append(speech(s));
      expect((await e.finish(1000)).reason).toBe(reason); }
  });
  test("cutPoints", () => {
    const at = (...b: Buffer[]): number => { const c = cut(all(...b), TUNING); return c < 0 ? c : c / BYTES_PER_SECOND; };
    expect(at(speech(3))).toBe(-1);
    expect(at(quiet(1), speech(2)), "silence at the start is no pause").toBe(-1);
    expect(at(speech(0.5), quiet(1), speech(1)), "too early").toBe(-1);
    expect(at(speech(2), quiet(0.4), speech(1)), "too short").toBe(-1);
    expect(at(speech(2), quiet(0.8), speech(1))).toBeCloseTo(2.3, 3);
    expect(at(speech(2), quiet(0.8), speech(2), quiet(0.8), speech(1)), "the last pause").toBeCloseTo(5.1, 3);
    expect(at()).toBe(-1);
    expect(heard(speech(0.1))).toBe(true);
    expect(heard(tone(1, 200)), "about -44 dBFS is quiet").toBe(false);
  });
  test("a pass that never answers ends at the time given, and its process with it", async () => {
    let signal: AbortSignal | null = null;
    const t = make((_, s) => { signal = s; return new Promise(() => {}); });
    t.append(speech(1));
    expect(await t.finish(30)).toMatchObject({ reason: "timeout", done: true });
    expect(signal!.aborted).toBe(true);
  });
  test("a long recording holds the thread for a moment only", async () => {
    // Twenty minutes, four times what one may have: a pass over all of it would take far longer than one over the 25 seconds that aren't final yet.
    const t = make(), audio = Buffer.alloc(1200 * BYTES_PER_SECOND, speech(1));
    let longest = 0;
    for (let at = 0; at < audio.length; at += BYTES_PER_SECOND) { now += 1000;
      longest = Math.max(longest, spent(() => t.append(audio.subarray(at, at + BYTES_PER_SECOND)))); await settle(); }
    await t.finish(5000);
    expect(longest, "processor time: up to 7 here, and 80 for a pass over all of it").toBeLessThan(40);
  });
});

/** A recorder that hands on what the test feeds it, as a real one hands on each tenth of a second. */
class Fed implements Recorder {
  block: (pcm: Buffer) => void = () => {};
  parts: Buffer[] = [];
  streams = true;
  fails: DictationError | null = null;
  started = false;
  cancelled = false;
  ended = false;
  feed(pcm: Buffer): void { this.parts.push(pcm); if (this.streams) this.block(pcm); }
  listen(block: (pcm: Buffer) => void): void { this.block = block; }
  /** Until when the start waits, as that of a sound server that is stuck. */
  slow: Promise<void> | null = null;
  start(): void | Promise<void> { if (this.fails) throw this.fails; this.started = true; return this.slow ?? undefined; }
  stop(): Buffer { return Buffer.concat(this.parts); }
  cancel(): void { this.cancelled = true; }
}
/** Text by how loud and long the audio is: loud is "hello", from a second on "hello world"; quieter is "again". */
const canned = (pcm: Buffer): string => {
  let max = 0;
  for (let i = 0; i + 1 < pcm.length; i += 2) max = Math.max(max, Math.abs(pcm.readInt16LE(i)));
  return max > 6000 ? pcm.length >= BYTES_PER_SECOND ? "hello world" : "hello" : max > 2500 ? "again" : "";
};
/** A pass after each block, so that each step's text can be seen at once. */
const EAGER = { ...TUNING, intervalMs: 0 };

/** Dictation with a recorder, a clock and words of the test's. */
class Trial {
  now = 1_000_000;
  readonly events: string[] = [];
  readonly notices: string[] = [];
  readonly inserted: string[] = [];
  redraws = 0;
  readonly windows: number[] = [];
  no: DictationError | null = null;
  whisperFails: DictationError | null = null;
  readonly recorder = new Fed();
  readonly host: Host = {
    missing: () => this.no, publish: (type, body) => { this.events.push(`${type} ${write(body)}`); }, notice: t => { this.notices.push(t); }, insert: t =>
      { this.inserted.push(t); },
    redraw: () => { this.redraws++; }, whisper: async pcm => { this.windows.push(pcm.length); if (this.whisperFails) throw this.whisperFails;
      return canned(pcm); },
  };
  readonly d: Dictation;
  constructor(key = "Ctrl+G") {
    this.d = new Dictation(this.host, { key, recorder: () => this.recorder, now: () => this.now, live: (w, listener) =>
      new LiveTranscriber(w, { tuning: EAGER, now: () => this.now, listener }) });
  }
  async feed(pcm: Buffer): Promise<void> { this.recorder.feed(pcm); await settle(); }
  async stop(): Promise<void> { this.d.toggle(); await until("the end of the dictation", () => !this.d.active); }
}

describe("DictationTest", () => {
  test("ctrlGRecordsThenCtrlGStopsAndTranscribes", async () => {
    const t = new Trial(), { d } = t;
    d.toggle();
    expect(d.state).toBe("recording");
    expect(t.recorder.started).toBe(true);
    await settle();
    t.now += 4000;
    expect(d.render(0, true, 80)).toBe("● recording · 4s · Ctrl+G stops · Esc cancels");
    expect(d.render(4, true, 80), "the dot blinks").toBe("  recording · 4s · Ctrl+G stops · Esc cancels");
    await t.feed(speech(1));
    d.toggle();
    expect(d.state).toBe("transcribing");
    t.now += 2000;
    expect(d.render(2, true, 80)).toBe("⠹ transcribing · 2s · Esc cancels");
    expect(t.events[0]).toStartWith("dictation.started");
    // Once more changes nothing.
    d.toggle();
    await until("the text", () => t.inserted.length > 0);
    expect(t.inserted).toEqual(["hello world"]);
  });
  test("escCancelsAndKeepsThePrompt", () => {
    const t = new Trial(), { d } = t;
    expect(d.cancel(), "Esc does its other job when dictation is off").toBe(false);
    d.toggle();
    expect(d.cancel()).toBe(true);
    expect(t.recorder.cancelled).toBe(true);
    expect(d.state).toBe("idle");
    expect(t.inserted).toEqual([]);
    expect(t.notices).toEqual(["▸ dictation cancelled"]);
    expect(t.events.at(-1)).toContain('"reason":"cancelled"');
    expect(d.render(0, true, 80)).toBeNull();
  });
  test("missingPiecesAreSaidWithTheFixAndNothingRecords", () => {
    const t = new Trial();
    for (const [whisper, model, says, reason] of [[false, true, "brew install whisper-cpp", "no-whisper"],
      [true, false, "jharness models pull whisper-base-en (147 MB)", "no-model"]] as const) {
      t.no = missing(whisper, model);
      t.d.toggle();
      expect(t.d.state).toBe("idle");
      expect(t.notices.at(-1)).toContain(says);
      expect(t.events.at(-1)).toContain(reason);
    }
    expect(t.recorder.started).toBe(false);
    expect(missing(true, true)).toBeNull();
  });
  test("noMicrophoneIsSaid", async () => {
    const t = new Trial();
    t.recorder.fails = DEVICE;
    t.d.toggle();
    await until("the end of it", () => !t.d.active);
    expect(t.d.state).toBe("idle");
    expect(t.notices.at(-1)).toStartWith("▸ dictation: no microphone");
    expect(t.events).toEqual(['dictation.failed {"reason":"no-device"}']);
  });
  test("a microphone that takes long to open is said after a second, and Esc or the key gives it up", async () => {
    for (const [end, says] of [[(t: Trial) => { t.d.cancel(); }, "▸ dictation cancelled"],
      [(t: Trial) => { t.d.toggle(); }, "▸ dictation: nothing recorded"]] as const) {
      const t = new Trial(), open = Promise.withResolvers<void>();
      t.recorder.slow = open.promise;
      t.d.toggle();
      expect(t.d.render(0, true, 80)).toStartWith("● recording · 0s");
      t.now += 3000;
      expect(t.d.render(0, true, 80)).toBe("⠋ opening the microphone · 3s · Esc cancels");
      end(t);
      open.resolve();
      await until("the end of it", () => !t.d.active);
      await settle();
      expect(t.notices).toEqual([says]);
      expect(t.events.length, "no start is told, and one end").toBe(1);
    }
  });
  test("silenceAndShortRecordingsAreSaid", async () => {
    for (const [pcm, says] of [[quiet(1), "Privacy & Security → Microphone"], [speech(0.1), "nothing recorded"]] as const) {
      const t = new Trial();
      t.d.toggle();
      await t.feed(pcm);
      await t.stop();
      expect(t.notices.at(-1)).toContain(says);
      expect(t.inserted).toEqual([]);
    }
  });
  test("whisperArgumentsAreTypedAndOffline", () => {
    expect(args("/m/ggml-base.en.bin", "/t/speech.wav")).toEqual(["-m", "/m/ggml-base.en.bin", "-f", "/t/speech.wav", "-l", "en", "-nt", "-np", "-ng", "-otxt",
      "-of", "/t/speech"]);
  });
  test("theTranscriptIsTheTextLines", () => {
    for (const [text, is] of [["\n Add a test for the parser.\n Then run it.\n", "Add a test for the parser. Then run it."], [" [BLANK_AUDIO]\n", ""],
      [" (wind blowing) hello\n", "hello"], ["whisper_init: x\nmain: y\nsystem_info z\nhi\n", "hi"],
      ["a\x1b[2Jb\x00\x9bc\r\nd", "a [2Jb c d"]]) expect(transcript(text!)).toBe(is!);
  });
  test("silenceIsTold", () => { expect([silent(Buffer.alloc(3200)), silent(speech(0.1)), silent(Buffer.alloc(0))]).toEqual([true, false, true]); });
  test("theWavHeaderIsSixteenKiloHertzMono", () => {
    const w = wav(speech(0.5));
    expect([w.toString("ascii", 0, 4), w.toString("ascii", 8, 12)]).toEqual(["RIFF", "WAVE"]);
    expect([w.readUInt16LE(20), w.readUInt16LE(22), w.readUInt32LE(24), w.readUInt16LE(34), w.readUInt32LE(40), w.length]).toEqual([1, 1, 16_000, 16, 16_000,
      44 + 16_000]);
    expect(seconds(16_000)).toBe(0.5);
  });
  test("asciiAndNarrow", () => {
    const { d } = new Trial();
    d.toggle();
    expect(d.render(0, false, 80)).toBe("* recording - 0s - Ctrl+G stops - Esc cancels");
    expect(d.render(0, true, 20)).toMatch(/^.{18}…$/);
    d.cancel();
  });
  test("anotherRecorderCanSayItIsntAvailable",
    () => { expect(() => { void forThisSystem("plan9").start(); }).toThrow("dictation records on macOS and Linux only"); });
  test("a recording ends by itself at five minutes, or when the device goes", async () => {
    for (const over of [(t: Trial) => { t.now += 300_000; }, (t: Trial) => { t.recorder.ended = true; }]) {
      const t = new Trial();
      t.d.toggle();
      await t.feed(speech(1));
      over(t);
      await until("the text", () => t.inserted.length > 0);
      expect(t.d.state).toBe("idle");
    }
  });
});

describe("DictationLiveTest", () => {
  const recording = (): Trial => { const t = new Trial(); t.d.toggle(); return t; };
  test("theDraftThenFinalTextShowWhileRecordingAndStopInsertsTheWhole", async () => {
    const t = recording(), { d } = t;
    expect(d.preview, "nothing to show yet").toBeNull();
    for (const [pcm, final, draft] of [[speech(0.6), "", "hello"], [speech(0.6), "", "hello world"], [quiet(0.8), "hello world", ""],
      [tone(1, 4000), "hello world", "again"]] as const) {
      await t.feed(pcm);
      expect(d.preview).toMatchObject({ final, draft });
    }
    expect(t.redraws).toBeGreaterThan(4);
    expect(t.inserted).toEqual([]);
    const passes = t.windows.length;
    d.toggle();
    expect(d.preview!.draft, "it stays while the last pass runs").toBe("again");
    await until("the end", () => !d.active);
    expect(t.inserted).toEqual(["hello world again"]);
    expect(t.windows, "an unchanged rest keeps its draft").toHaveLength(passes);
    expect(d.preview).toBeNull();
    expect(t.events.at(-1)).toMatch(/^dictation\.completed \{"audioSeconds":3\.0,"chars":17,/);
    expect(t.events.join()).not.toContain("hello");
  });
  test("aRecorderThatDoesntStreamStillGetsItsText", async () => {
    const t = recording();
    t.recorder.streams = false;
    await t.feed(speech(1.2));
    expect(t.d.preview).toBeNull();
    await t.stop();
    expect(t.inserted).toEqual(["hello world"]);
  });
  test("escClearsThePreviewAndInsertsNothing", async () => {
    const t = recording();
    await t.feed(speech(0.6));
    expect(t.d.preview).not.toBeNull();
    expect(t.d.cancel()).toBe(true);
    await t.feed(speech(0.6));
    expect(t.d.preview, "audio after Esc goes nowhere").toBeNull();
    expect(t.recorder.cancelled).toBe(true);
    expect(t.inserted).toEqual([]);
    expect(t.notices.at(-1)).toBe("▸ dictation cancelled");
  });
  test("escWhileTheLastPassRunsDropsItsText", async () => {
    const t = recording();
    await t.feed(speech(0.6));
    t.d.toggle();
    expect(t.d.cancel()).toBe(true);
    await settle();
    expect(t.inserted).toEqual([]);
    expect(t.d.preview).toBeNull();
    expect(t.events.filter(e => e.startsWith("dictation.failed")), "said once").toHaveLength(1);
  });
  test("whisperFailingWhileRecordingEndsTheDictationWithItsMessage", async () => {
    const t = recording();
    t.whisperFails = new DictationError("whisper-failed", "whisper-cli failed (exit 3): bad model");
    await t.feed(speech(0.6));
    expect(t.d.state).toBe("idle");
    expect(t.recorder.cancelled).toBe(true);
    expect(t.notices.at(-1)).toBe("▸ dictation: whisper-cli failed (exit 3): bad model");
    expect(t.events.at(-1)).toContain("whisper-failed");
    expect(t.d.preview).toBeNull();
  });
  test("silenceIsSaidAsBefore", async () => {
    const t = recording();
    await t.feed(quiet(1));
    await t.stop();
    expect(t.notices.at(-1)).toContain("Privacy & Security → Microphone");
    expect(t.windows).toEqual([]);
  });
  test("quietSoundWithoutSpeechIsNoSpeech", async () => {
    const t = recording();
    await t.feed(tone(1, 100));
    await t.stop();
    expect(t.notices.at(-1)).toBe("▸ dictation: no speech was heard");
  });
  test("theHintNamesTheConfiguredKey", () => {
    const { d } = new Trial("Ctrl+T");
    d.toggle();
    expect(d.render(0, true, 80)).toBe("● recording · 0s · Ctrl+T stops · Esc cancels");
    d.cancel();
  });
  test("previewRowsWrapAtSpacesAndKeepTheTail", () => {
    for (const [final, draft, width, room, unicode, ...rows] of [["hello world", "again", 80, 3, true, ["hello world again", 11]],
      ["hello world", "again", 12, 3, true, ["hello world", 11], ["again", 0]],
      ["hello world", "again", 12, 1, true, ["…again", 0]], ["hello world", "again", 12, 1, false, ["...again", 0]],
        ["one two three four", "", 10, 2, true, ["…three", 6], ["four", 4]],
      ["", " draft  only ", 80, 3, true, ["draft only", 0]], ["", "", 80, 3, true], ["text", "", 80, 0, true]] as const)
      expect(previewRows(final, draft, width, room, unicode).map(r => [r.text, r.split]), `${final}|${draft} in ${width}`).toEqual(rows as never);
    for (let w = 2; w < 30; w++) for (const r of previewRows("a few final words", "and a draft tail of words", w, 3, true)) {
      expect(r.text.length).toBeLessThanOrEqual(Math.max(1, w - 1));
      expect(r.split).toBeGreaterThanOrEqual(0);
      expect(r.split).toBeLessThanOrEqual(r.text.length);
    }
  });
  test("previewRoomFollowsTheWindow", () => { expect([24, 12, 7].map(previewRoom)).toEqual([3, 1, 0]); });
});

describe("DictationKeyTest", () => {
  const keys = () => new Ui().tui.reader.keys, no = new Map([["C", "the interrupt key"]]);
  const FREE = ["E", "F", "G", "K", "L", "N", "O", "P", "R", "T", "U", "V", "W", "Y"].map(c => "Ctrl+" + c);
  test("theTuiKeyMapLeavesTheseKeys", () => {
    const t = taken(keys());
    expect(allowed(t)).toEqual(FREE);
    expect(t.get("X")).toContain("longer keys");
    for (const c of "ABCDHIJMQSZ") expect(t.has(c), c).toBe(true);
  });
  test("everyOtherJHarnessKeyIsTakenAsTheKeyMapSays", () => {
    const k = keys(), before = taken(k);
    for (let i = 1; i <= 26; i++) { const c = String.fromCharCode(64 + i), w = k.bound(ctrl(c));
      if (w?.startsWith("jharness-") && w !== WIDGET) expect(before.has(c), w).toBe(true); }
    // One that is bound later is refused without a change here.
    k.bind("jharness-later", ctrl("O"));
    expect(taken(k).get("O")).toBe("JHarness's later key");
    expect(allowed(taken(k))).not.toContain("Ctrl+O");
  });
  test("namesAreReadInTheUsualForms", () => {
    for (const v of ["Ctrl+T", "ctrl+t", "CTRL-T", "Ctrl + T", "C-t", "^T", " ctrl+t "]) expect(choose(v, no), v).toEqual({ name: "Ctrl+T", sequence: "\x14",
      warning: null });
  });
  test("aKeyThatCantBeUsedFallsBackToCtrlGWithTheAllowedKeys", () => {
    const t = taken(keys()), warning = (v: string): string => { const c = choose(v, t); expect(c).toMatchObject({ name: "Ctrl+G", sequence: "\x07" });
      return c.warning!; };
    expect(warning("Ctrl+C")).toBe(`ui.dictationKey "Ctrl+C" can't be used: Ctrl+C is the interrupt key. Allowed: ${FREE.join(", ")}. Using Ctrl+G.`);
    for (const v of ["F5", "Alt+G", "", "Ctrl+", "Ctrl+É"]) expect(warning(v)).toContain("isn't a Ctrl+letter key");
    expect(warning("Ctrl+X")).toContain("Ctrl+X is the start of longer keys");
    expect(warning("Ctrl+B")).toContain("tmux");
    expect(warning("x".repeat(60))).toContain("x".repeat(40) + '…"');
  });
  const withKey = async (setting: string): Promise<Ui> => { const u = live([], { dictationKey, dictation: forTui });
    await u.run({ settings: JSON.stringify({ ui: { dictationKey: setting } }) }); return u; };
  test("anotherKeyMovesDictationAndCtrlGOnlyBeeps", async () => {
    expect(new Ui().tui.reader.keys.bound(ctrl("G"))).toBe(WIDGET);
    const { reader } = (await withKey("Ctrl+T")).tui;
    expect([reader.keys.bound(ctrl("T")), reader.keys.bound(ctrl("G"))]).toEqual([WIDGET, "beep"]);
  });
  test("aBadKeyLeavesCtrlG", async () => {
    const u = await withKey("Ctrl+J"), { keys: k } = u.tui.reader;
    expect(u.plain).toContain("Ctrl+J is a new line");
    expect([k.bound(ctrl("G")), k.bound(ctrl("J"))]).toEqual([WIDGET, "jharness-newline"]);
  });
});

describe("BrowserDictationTest", () => {
  let clock: SimClock, events: string[], windows: number[], no: DictationError | null, d: BrowserDictation;
  beforeEach(() => {
    [clock, events, windows, no] = [new SimClock(), [], [], null];
    d = new BrowserDictation({ missing: () => no, publish: (type, body) => { events.push(`${type} ${write(body)}`); }, whisper: async pcm =>
      { const s = length(pcm); windows.push(s); return "said " + s; } }, clock);
  });
  const start = (): string => (JSON.parse(d.start()) as { id: string }).id;
  const status = async (body: () => unknown): Promise<number> => { try { await body(); } catch (e) { if (e instanceof Refused) return e.status; throw e;
    } return 200; };
  const said = (s: string): Fields => JSON.parse(s) as Fields;
  test("chunksGiveLiveTextAndStopGivesItAll", async () => {
    const id = start();
    expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(events).toEqual(['dictation.started {"source":"browser"}']);
    for (const seq of [0, 1]) { clock.advance(1000); d.chunk(id, seq, speech(1)); }
    await settle();
    clock.advance(100);
    const now = d.chunk(id, 2, Buffer.alloc(0));
    expect(said(now)).toMatchObject({ draft: "said 2", final: "" });
    expect(now, "as the original writes it").toContain('"seconds":2.0');
    expect(said(await d.stop(id))).toMatchObject({ final: "said 2", done: true });
    expect(events.at(-1)).toStartWith('dictation.completed {"source":"browser","audioSeconds":2.0,"chars":6,');
    expect(events.join()).not.toContain("said");
    expect(d.recording).toBe(false);
    expect(await status(() => d.chunk(id, 3, speech(1)))).toBe(404);
  });
  test("oneRecordingAtATime", async () => {
    const id = start();
    expect(await status(() => d.start())).toBe(409);
    d.cancel(id, null);
    expect(events.at(-1)).toContain('"reason":"cancelled"');
    expect(start(), "a new one has a new id").not.toBe(id);
  });
  test("limits", async () => {
    const id = start(), chunk = (seq: number, bytes: number, of: string | null = id): Promise<number> => status(() => d.chunk(of, seq, new Uint8Array(bytes)));
    expect(await chunk(0, 2, "nope")).toBe(404);
    expect(await chunk(0, 2, null)).toBe(404);
    expect(await chunk(1, 2), "a gap").toBe(409);
    clock.advance(1000);
    expect(await chunk(0, 3), "half a sample").toBe(400);
    expect(await chunk(0, 2), "what was refused didn't count").toBe(200);
    expect(await chunk(0, 2), "a repeat").toBe(409);
    // A second since the start and five of slack: six are faster than anyone speaks.
    expect(await chunk(1, 6.1 * BYTES_PER_SECOND)).toBe(429);
    expect(await chunk(1, 5 * BYTES_PER_SECOND)).toBe(200);
    let seq = 2;
    for (let left = MAX_BYTES - 5 * BYTES_PER_SECOND - 2; left > 0; left -= 3 * BYTES_PER_SECOND) { clock.advance(3000);
      expect(await chunk(seq++, Math.min(left, 3 * BYTES_PER_SECOND))).toBe(200); }
    expect(await chunk(seq, 2)).toBe(413);
  });
  test("anAbandonedRecordingExpires", async () => {
    const id = start();
    clock.advance(IDLE_MS + 1);
    expect(events.at(-1), "also when nobody asks any more").toContain('"reason":"expired"');
    expect(await status(() => d.chunk(id, 0, new Uint8Array(2)))).toBe(404);
    start();
  });
  test("a recording ends with the viewer, and one that stops takes no more audio", async () => {
    const id = start();
    clock.advance(1000);
    d.chunk(id, 0, speech(1));
    const stopped = d.stop(id).then(() => 200, (e: Refused) => e.status);
    expect(await status(() => d.chunk(id, 1, speech(1)))).toBe(409);
    expect(() => d.chunk(id, 1, speech(1))).toThrow("This recording is stopping.");
    expect(await status(() => d.stop(id)), "a second stop").toBe(409);
    await stopped;
    const next = start();
    d.close();
    expect(d.recording).toBe(false);
    expect(events.at(-1)).toContain('"reason":"cancelled"');
    expect(await status(() => d.chunk(next, 0, speech(1)))).toBe(404);
    const n = events.length;
    d.close();
    expect(events).toHaveLength(n);
  });
  test("missingPiecesAreSaidAtTheStart", () => {
    no = missing(true, false);
    expect(() => d.start()).toThrow("jharness models pull whisper-base-en");
    expect(events).toEqual(['dictation.failed {"source":"browser","reason":"no-model"}']);
    expect(d.recording).toBe(false);
  });
  test("cancelReasons", () => {
    for (const [reason, logs] of [["no-permission", "no-permission"], ["<script>", "cancelled"]] as const) { d.cancel(start(), reason);
      expect(events.at(-1)).toContain(`"reason":"${logs}"`); }
    d.cancel(null, "insecure");
    expect(events.at(-1)).toContain('"reason":"insecure"');
    const n = events.length;
    d.cancel("unknown", "no-device");
    expect(events, "an unknown id says nothing").toHaveLength(n);
  });
  test("silenceIsSaidAtTheStop", async () => {
    const id = start();
    clock.advance(2000);
    d.chunk(id, 0, quiet(2));
    await expect(d.stop(id)).rejects.toThrow(/^only silence/);
    expect(events.at(-1)).toContain('"reason":"silence"');
    expect(windows).toEqual([]);
  });
  test("unknownOpsAreRefused", async () => {
    expect(await status(() => d.handle("record", null, null))).toBe(400);
    expect(await status(() => d.handle("stop", "nope", null))).toBe(404);
  });
});

/** In the terminal UI, with a recorder and words of the test's. */
describe("TuiDictationTest", () => {
  const CLEAR = "\x15", G = "\x07";
  async function dictating(keys: (u: Ui, at: { feed(pcm: Buffer): () => boolean; is(state: string): () => boolean; draft(text: string): () => boolean;
    typed(text: string): () => boolean }) => Key[], settings = "{}", replies: string[] = [], size = { columns: 120, rows: 30 }): Promise<Ui> {
    const recorder = new Fed(), d = (): Dictation => u.tui.dictation as Dictation;
    const u: Ui = new Ui({ ...size, dictationKey, dictation: (tui, s) =>
      forTui(tui, s, { recorder: () => recorder, live: (w, listener) => new LiveTranscriber(w, { tuning: EAGER, listener, now: () => 0 }) },
      { missing: () => null, whisper: async pcm => canned(pcm) }), keys: [] });
    const all = [() => u.tui.reader.reading && u.tui.dictation !== null, ...keys(u, {
      feed: pcm => { let done = false; return () => { if (!done) recorder.feed(pcm); return done ||= true; }; }, is: state => () => d().state === state,
        draft: text => () => d().preview?.draft === text,
      typed: text => () => u.tui.reader.buffer.text === text })];
    await u.run({ settings, replies }, { also: async () => {
      for (const [i, k] of all.entries()) if (typeof k === "string") u.term.input.type(k);
        else await until(`step ${i} of ${all.map(x => typeof x === "string" ? JSON.stringify(x) : "…").join(" ")}`, k, 4000);
      await until("the settled prompt", u.settled());
      u.term.input.type("/exit\r");
    } });
    return u;
  }
  const prompts = (u: Ui): unknown[] => logged(u.opened, "turn.started").map(e => e["prompt"]);
  test("liveTextShowsWhileRecordingAndTheStopInsertsItUnsent", async () => {
    const u = await dictating((u, a) => ["typed ", G, a.is("recording"), a.feed(speech(0.6)), a.draft("hello"), u.shows("hello"), a.feed(speech(0.6)),
      a.draft("hello world"), a.feed(quiet(0.8)), a.draft(""), a.feed(tone(1, 4000)), a.draft("again"),
      u.shows("again"), "and more", G, a.is("idle"), a.typed("typed and more hello world again"), wait(100), "\r", u.shows("Got it.")], "{}", ["Got it."]);
    expect(u.screen, "the draft is dimmed").toMatch(/\x1b\[[0-9;]*\b2m(\x1b\[[0-9;]*m)* ?again/);
    expect(u.plain).toContain("Ctrl+G stops");
    expect(prompts(u), "sent with Enter only, the text at the cursor").toEqual(["typed and more hello world again"]);
    const [done, ...more] = logged(u.opened, "dictation.completed");
    expect(more).toEqual([]);
    expect(JSON.stringify(done)).not.toContain("hello");
  });
  test("escClearsThePreviewAndThePromptKeepsWhatWasTyped", async () => {
    const u = await dictating((u, a) => [G, a.is("recording"), a.feed(speech(0.6)), a.draft("hello"), "\x1b", a.is("idle"), u.shows("dictation cancelled"),
      "ok\r", u.shows("Fine.")], "{}", ["Fine."]);
    expect(prompts(u)).toEqual(["ok"]);
    expect(logged(u.opened, "dictation.failed").at(-1)!["reason"]).toBe("cancelled");
  });
  test("aResizeWhileRecordingKeepsTheLiveText", async () => {
    const size = (u: Ui, columns: number, rows: number): (() => boolean) => { let done = false; return () => { if (!done) u.term.resize(columns, rows);
      return done ||= true; }; };
    const u = await dictating((u, a) => [G, a.is("recording"), a.feed(speech(0.6)), a.draft("hello"), size(u, 24, 12), wait(100), a.feed(speech(0.6)),
      a.draft("hello world"), size(u, 80, 24), wait(100), G, a.is("idle"),
      a.typed("hello world"), CLEAR]);
    expect(u.plain).not.toContain("internal error");
  });
  test("theConfiguredKeyDictatesAndHelpNamesIt", async () => {
    const u = await dictating((u, a) => ["/help\r", u.shows("dictate: start"), G, wait(100), a.is("idle"), "\x14", a.is("recording"), u.shows("Ctrl+T stops"),
      a.feed(speech(0.6)), "\x14", a.is("idle"), a.typed("hello"), CLEAR], '{"ui": {"dictationKey": "Ctrl+T"}}');
    expect(u.plain).toContain("Ctrl+T          dictate");
    expect(u.plain).not.toContain("Ctrl+G          dictate");
  });
  test("aBadKeyWarnsAtTheStartAndCtrlGStillDictates", async () => {
    const u = await dictating((u, a) => [G, a.is("recording"), u.shows("Ctrl+G stops"), "\x1b", a.is("idle")], '{"ui": {"dictationKey": "Ctrl+C"}}', [],
      { columns: 200, rows: 30 }), said = u.plain.replace(/\s+/g, " ");
    expect(said).toContain('ui.dictationKey "Ctrl+C" can\'t be used: Ctrl+C is the interrupt key. Allowed: Ctrl+E,');
    expect(said).toContain("Using Ctrl+G.");
  });
  test("a session that ends takes the microphone back", async () => {
    let r: Fed | null = null;
    const u: Ui = new Ui({ dictation: (tui, s) => forTui(tui, s, { recorder: () => r = new Fed() }, { missing: () => null }),
      keys: [() => u.tui.dictation !== null, G, () => r?.started ?? false, "/exit\r"] });
    await u.run();
    expect(r!.cancelled).toBe(true);
  });
});

/** whisper-cli itself: a stand-in on PATH, run in the children's sandbox. */
describe("whisper-cli", () => {
  const stand = (body: string): string =>
    `#!/bin/sh\nout=\nwhile [ $# -gt 0 ]; do case "$1" in -of) out=$2; shift;; -f) wav=$2; shift;; esac; shift; done\n${body}\n`;
  async function transcribed(body: string, signal = new AbortController().signal): Promise<{ text: string; left: string[]; events: Fields[] }> {
    const tmp = temp(), bin = dir(tmp, "bin"), path = process.env["PATH"];
    chmodSync(bin, 0o755);
    chmodSync(file(join(bin, "whisper-cli"), stand(body)), 0o755);
    await using o = await open({ before: ({ home }) => {
      const m = file(join(home, ".cache/jharness/models", WHISPER_BASE_EN.file), "");
      Bun.spawnSync(["truncate", "-s", String(WHISPER_BASE_EN.bytes), m]);
    } });
    process.env["PATH"] = `${bin}:${path}`;
    try {
      const w = whisperOf(o.session);
      expect(w.missing()).toBeNull();
      let text: string;
      try { text = await w.whisper(speech(1), signal); } catch (e) { text = `${(e as DictationError).reason}: ${(e as Error).message}`; }
      return { text, left: readdirSync(o.session.childTmp), events: o.events.filter(e => e.agent === "dictation").map(e => e.body) };
    } finally { process.env["PATH"] = path; }
  }
  test("its text comes from the file it writes, and nothing is left", async () => {
    const { text, left, events } = await transcribed(
      `echo 'whisper_init: loading' >&2; size=$(wc -c < "$wav"); printf ' Heard %s bytes.\\n Done.\\n' "$size" > "$out.txt"; echo noise`);
    expect(text).toBe("Heard 32044 bytes. Done.");
    expect(left).toEqual([]);
    expect(events.length, "its process is in the log").toBeGreaterThanOrEqual(2);
  });
  test("only the user may read the audio while it is there", async () => {
    expect((await transcribed(`ls -l "$wav" | cut -c1-10 > "$out.txt"`)).text).toBe("-rw-------");
  });
  test("one that lies, fails or never ends is an error with a reason", async () => {
    expect((await transcribed("echo 'bad model' >&2; exit 3")).text).toBe("whisper-failed: whisper-cli failed (exit 3): bad model");
    expect((await transcribed("echo nothing")).text).toBe("whisper-failed: whisper-cli wrote no transcript: nothing");
    expect((await transcribed('ln -s /etc/passwd "$out.txt"')).text, "a link isn't followed").toStartWith("whisper-failed: whisper-cli wrote no transcript");
    expect((await transcribed('head -c 3000000 /dev/zero | tr "\\0" a > "$out.txt"')).text).toStartWith("whisper-failed: whisper-cli couldn't run");
    const end = new AbortController();
    setTimeout(() => end.abort(), 500);
    const from = performance.now(), { text, left } = await transcribed("sleep 60", end.signal);
    expect(text).toStartWith("whisper-failed");
    expect(left).toEqual([]);
    expect(performance.now() - from).toBeLessThan(10_000);
  }, 60_000);
});

const ALSA = "/usr/share/alsa/alsa.conf", hasAlsa = !MAC &&
  Bun.spawnSync(["sh", "-c", `test -e ${ALSA} && ls /usr/lib/*/libasound.so.2 /usr/lib/libasound.so.2 /usr/lib64/libasound.so.2`],
    { stderr: "ignore" }).stdout.length > 0;
test("no more than five minutes are kept, whatever a device gives", () => {
  const k = new Kept(), minute = Buffer.alloc(60 * BYTES_PER_SECOND);
  let heard = 0;
  k.listener = () => { heard++; };
  for (let i = 0; i < 9; i++) k.add(minute);
  expect([k.size, k.full, heard]).toEqual([5 * minute.length, true, 5]);
});
describe("the recorders", () => {
  const RECORD = `const { forThisSystem } = await import(${JSON.stringify(join(import.meta.dir, "../../src/cli/dictation.ts"))});
    const r = forThisSystem(); let heard = 0; r.listen(b => { heard += b.length; });
    try { await r.start(); await Bun.sleep(Number(process.argv[1])); const longest = r.ended, pcm = await r.stop(); console.log(JSON.stringify({ size: pcm.length, heard, ended: longest, start: pcm.toString("hex", 0, 32) })); }
    catch (e) { console.log(JSON.stringify({ reason: e.reason, message: e.message })); }`;
  const record = (config: string | null, ms = 400): { out: Fields; err: string } => {
    const { PATH = "" } = process.env, env = { PATH, ...config !== null && { ALSA_CONFIG_PATH: config } },
      r = Bun.spawnSync([process.execPath, "-e", RECORD, String(ms)], { env });
    return { out: JSON.parse(r.stdout.toString()) as Fields, err: r.stderr.toString() };
  };
  /** ALSA's own stand-in for a device: a file is what the microphone hears. */
  test.skipIf(!hasAlsa)("ALSA's default device is read as it is, up to five minutes", () => {
    const tmp = temp(), heard = tone(20, 9000), raw = join(tmp, "heard.raw");
    writeFileSync(raw, heard);
    const config = file(join(tmp, "asound.conf"), `<${ALSA}>\npcm.!default { type file slave.pcm "null" file "/dev/null" infile "${raw}" format "raw" }\n`),
      { out, err } = record(config);
    expect(err).toBe("");
    expect(out["start"]).toBe(heard.toString("hex", 0, 32));
    expect(out["size"]).toBe(out["heard"]);
    expect(out["ended"]).toBe(false);
    // This device never waits, so that five minutes pass in some thirty seconds; the limit is tested on what is kept.
    expect(out["size"] as number).toBeGreaterThan(BYTES_PER_SECOND / 2);
  });
  test.skipIf(!hasAlsa)("no microphone is an error with ALSA's reason, and nothing of its own on the screen", () => {
    const { out, err } = record(file(join(temp(), "asound.conf"), `<${ALSA}>\npcm.!default { type hw card 31 }\n`));
    expect(out).toMatchObject({ reason: "no-device" });
    expect(out["message"]).toMatch(/^no microphone: ALSA can't open the default capture device \(.+\)$/);
    expect(err).toBe("");
  });
  test.skipIf(!MAC)("AudioQueue records or says why it can't", () => {
    const { out, err } = record(null, 700);
    expect(err).toBe("");
    if (out["reason"] === undefined) { expect(out["size"]).toBe(out["heard"]); expect(out["size"] as number % 2).toBe(0);
    } else expect(out).toMatchObject({ reason: "no-device" });
  });
});

/** The recorder's own process, with a stand-in for it: what it writes, or that it hangs. */
describe("the microphone's process", () => {
  const BUILT = join(import.meta.dir, "../../bin/here/jharness");
  const stand = (code: string): string[] =>
    [process.execPath, "-e", `const piece = (k, b) => { const h = Buffer.alloc(5); h[0] = k; h.writeUInt32LE(b.length, 1);
    process.stdout.write(Buffer.concat([h, b])); }; ${code}`];
  const HANG = "setInterval(() => {}, 1000);", gone = (pid: number): boolean => { try { process.kill(pid, 0); return false; } catch { return true; } };
  test("one that is stuck holds up nothing, and is ended at the limit or when it is given up", async () => {
    let longest = 0, last = performance.now();
    const tick = setInterval(() => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; }, 5);
    const at = join(temp(), "pid"), argv = stand(`require("node:fs").writeFileSync(${JSON.stringify(at)}, String(process.pid)); ${HANG}`),
      pid = (): number => Number(readFileSync(at, "utf8"));
    await expect(new Microphone(argv, 1000).start()).rejects.toMatchObject({ reason: "no-device", message: "the microphone didn't open within 1 seconds" });
    await until("its end", () => gone(pid()));
    rmSync(at);
    const m = new Microphone(argv), opened = m.start().then(() => null, (e: Error) => e);
    await until("its start", () => existsSync(at) && pid() > 0);
    m.cancel();
    expect(await opened).toBeInstanceOf(DictationError);
    await until("its end", () => gone(pid()));
    clearInterval(tick);
    // Who waited for the process would stand still for the whole second that it may take to open. A busy machine alone was seen to take 230 ms.
    expect(longest).toBeLessThan(500);
  });
  test("pieces are put together, and a stop gives what came, also from one that doesn't end", async () => {
    const m = new Microphone(stand(`const b = Buffer.from([1, 0, 0, 0, 0]); process.stdout.write(b.subarray(0, 3));
      setTimeout(() => { process.stdout.write(b.subarray(3)); piece(2, Buffer.from("abcd")); piece(2, Buffer.from("ef")); }, 50); process.on("SIGTERM", () => {}); ${HANG}`));
    const heard: string[] = [];
    m.listen(b => heard.push(b.toString()));
    await m.start();
    await until("the audio", () => heard.length === 2);
    expect(m.ended).toBe(false);
    expect((await m.stop()).toString()).toBe("abcdef");
  });
  test("its reason is told, and one that dies is a device that went", async () => {
    await expect(new Microphone(stand('piece(3, Buffer.from(JSON.stringify({ reason: "no-device", message: "no microphone: x" })));')).start())
      .rejects.toMatchObject({ reason: "no-device", message: "no microphone: x" });
    await expect(new Microphone(stand("")).start()).rejects.toMatchObject({ reason: "no-device", message: "recording failed: the recorder ended" });
    await expect(new Microphone(["/nonexistent/x"]).start()).rejects.toMatchObject({ reason: "no-device" });
    const m = new Microphone(stand("piece(1, Buffer.alloc(0));"));
    await m.start();
    await until("its end", () => m.ended);
    await expect(m.stop()).rejects.toThrow("the microphone stopped");
    const huge = new Microphone(stand(`piece(1, Buffer.alloc(0)); const h = Buffer.from([2, 255, 255, 255, 255]); process.stdout.write(h); ${HANG}`));
    await huge.start();
    await until("its end", () => huge.ended);
  });
  test("it gets no key of the environment", async () => {
    process.env["SECRET_API_KEY"] = "made-up";
    process.env["PULSE_SERVER"] = "unix:/made-up";
    try {
      const m = new Microphone(stand('piece(1, Buffer.alloc(0)); piece(2, Buffer.from(Object.keys(process.env).sort().join()));'));
      await m.start();
      expect((await m.stop()).toString().split(",")).toEqual(expect.arrayContaining(["HOME", "PATH", "PULSE_SERVER"]));
      expect((await m.stop()).toString()).not.toContain("KEY");
    } finally { delete process.env["SECRET_API_KEY"]; delete process.env["PULSE_SERVER"]; }
  });
  test.skipIf(!hasAlsa || !existsSync(BUILT))("the built program is its own recorder", async () => {
    const tmp = temp(), raw = join(tmp, "heard.raw"), config = file(join(tmp, "asound.conf"),
      `<${ALSA}>\npcm.!default { type file slave.pcm "null" file "/dev/null" infile "${raw}" format "raw" }\n`), heard = tone(20, 9000);
    writeFileSync(raw, heard);
    process.env["ALSA_CONFIG_PATH"] = config;
    try {
      const m = new Microphone([BUILT, RECORD]);
      let n = 0;
      m.listen(b => { n += b.length; });
      await m.start();
      await until("some audio", () => n > 6400);
      const all = await m.stop();
      expect(all.subarray(0, 6400).equals(heard.subarray(0, 6400))).toBe(true);
      expect(all.length).toBe(n);
    } finally { delete process.env["ALSA_CONFIG_PATH"]; }
  });
  test.skipIf(!hasAlsa)("an ALSA device that never opens is given up, and ends when JHarness is killed", async () => {
    const tmp = temp(), fifo = join(tmp, "fifo");
    Bun.spawnSync(["mkfifo", fifo]);
    const config = file(join(tmp, "asound.conf"), `<${ALSA}>\npcm.!default { type file slave.pcm "null" file "/dev/null" infile "${fifo}" format "raw" }\n`);
    // Opened on the prompt's own thread, it would hold that for the 1.5 seconds at least; a busy machine may hold it for 300 ms.
    const code = `const { Microphone } = await import(${JSON.stringify(join(import.meta.dir, "../../src/cli/microphone.ts"))});
      let last = performance.now(), longest = 0; setInterval(() => { const n = performance.now(); longest = Math.max(longest, n - last); last = n; }, 5);
      const m = new Microphone(undefined, 1500);
      await m.start().catch(e => console.log(e.message)); console.log(longest < 1000); void new Microphone().start(); setTimeout(() => process.kill(process.pid, "SIGKILL"), 1000);`;
    const p = Bun.spawn([process.execPath, "-e", code], { env: { PATH: process.env["PATH"]!, ALSA_CONFIG_PATH: config }, stderr: "ignore" });
    expect(await new Response(p.stdout).text()).toBe("the microphone didn't open within 1.5 seconds\ntrue\n");
    // The kernel ends the one that is stuck; its environment names this test's own file.
    const left = (): boolean => readdirSync("/proc").some(n => { try { return /^\d+$/.test(n) && readFileSync(`/proc/${n}/environ`, "utf8").includes(config);
      } catch { return false; } });
    await until("its end", () => !left(), 20_000);
  }, 40_000);
});

/** The page's dictation through a real session and server, whisper-cli replaced. */
test("the control link dictates, and a recording ends with the session", async () => {
  let done = false;
  const u: Ui = new Ui({ viewer: openViewer, keys: ["/view\r", () => u.shows("Control: ")(), () => done, "/exit\r"] });
  await u.run({ trusted: true }, { also: async () => {
    await until("the view", () => u.tui.viewer !== null);
    const { port, controlUrl } = u.tui.viewer!, headers = { "X-JHarness-Token": controlUrl!.split("?t=")[1]!, Origin: "http://127.0.0.1:" + port };
    try {
      const post = async (path: string, type: string, body: string | Buffer): Promise<[number, Fields]> =>
        { const r = await fetch(`http://127.0.0.1:${port}/control/dictation${path}`, { method: "POST", body, headers: { ...headers, "Content-Type": type } });
        return [r.status, await r.json() as Fields]; };
      const [status, said] = await post("", "application/json", '{"op":"start"}');
      // Neither whisper-cli nor the model is there.
      expect(status).toBe(409);
      expect(said["message"]).toMatch(/^dictation needs /);
      expect((await post("/chunk?id=x&seq=0", "application/octet-stream", Buffer.alloc(2)))[0]).toBe(404);
      expect((await post("", "application/json", '{"op":"nope"}'))[0]).toBe(400);
    } finally { done = true; }
  } });
  expect(logged(u.opened, "dictation.failed")[0]).toMatchObject({ agent: "dictation" });
  expect(readFileSync(u.opened.session.logPath, "utf8")).not.toContain("control?t=");
});
