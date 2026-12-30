// The models JHarness can download for local use, and their folder (specs 075, 111). It is ~/.cache/jharness/models, outside
// ~/.jharness, because child processes can't read that folder (D-048) and the model helper must read the weights.
//
// A download goes through the session's proxy and the user's rules file. It is written to a temporary file in the folder while it
// is hashed, and moved into place only when its size and SHA-256 match, so a wrong or partial file is never kept.
import { createHash, randomBytes } from "node:crypto";
import { closeSync, mkdirSync, openSync, renameSync, rmSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { EventBus, Origin } from "../events/bus.ts";
import { isNotFound } from "../events/files.ts";
import { writeAll } from "../events/sessionlog.ts";
import { fetched, WAITS } from "./download.ts";
import type { HttpClient } from "./httpclient.ts";
import { rule, targetText, type RulesFile } from "./networkrules.ts";

export interface LocalModel {
  /** The name `jharness models` uses. */
  readonly name: string;
  readonly file: string;
  /** At a fixed revision. */
  readonly url: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly license: string;
  readonly source: string;
  /** One line on what it is and what JHarness uses it for. */
  readonly description: string;
}
/** The size as the command line shows it. */
export const sizeText = (m: LocalModel): string => Math.round(m.bytes / 1_000_000) + " MB";

export const LAYA: LocalModel = {
  name: "laya", file: "laya-q8_0.gguf", url: "https://huggingface.co/ggml-org/Laya-GGUF/resolve/845f314dd047fc2444a5289a4d50c1e1d59e27e1/Laya-Q8_0.gguf",
  sha256: "c06528c5746d3bb8baa72a27938be95abbfd0b226f8471e8a9e365ed0bb066d2", bytes: 449_397_600, license: "Apache-2.0",
    source: "https://huggingface.co/ggml-org/Laya-GGUF",
  description: "Laya Q8_0, a ModernBERT decision model (421M parameters), for the local action reviewer",
};
export const WHISPER_BASE_EN: LocalModel = {
  name: "whisper-base-en", file: "ggml-base.en.bin",
    url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-base.en.bin",
  sha256: "a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002", bytes: 147_964_211, license: "MIT",
    source: "https://huggingface.co/ggerganov/whisper.cpp",
  description: "Whisper base.en (74M parameters) for whisper.cpp, for dictation on the prompt (Ctrl+G)",
};
export const MODELS: readonly LocalModel[] = [LAYA, WHISPER_BASE_EN];
/** What a download needs allowed in the user's rules file: Hugging Face, and its CDN, where the pinned addresses redirect. */
export const HOSTS = ["huggingface.co", "*.hf.co"];
/** Those of HOSTS that no allow line of the rules file names. */
export const missingRules = (rules: RulesFile): string[] =>
  HOSTS.filter(h => !rules.rules.some(r => r.action === "allow" && r.port === 0 && targetText(r.target) === targetText(rule("allow", h, "models").target)));

export const folderOf = (home: string): string => join(home, ".cache", "jharness", "models");
/** What the Java model helper of 0.0.7 and earlier unpacked in this folder. */
const OLD_KERNELS = "kernels";

export class ModelStore {
  /** Tests give shorter waits. */
  constructor(readonly folder: string, private readonly waits = WAITS) {}
  path(m: LocalModel): string { return join(this.folder, m.file); }
  /** Whether the file is there with the right size; the checksum was checked when it was written. */
  present(m: LocalModel): boolean {
    try { const s = statSync(this.path(m)); return s.isFile() && s.size === m.bytes; }
    catch { return false; }
  }

  /** Downloads a model and checks it; tells `progress` the bytes written so far. Gives its path. */
  async pull(m: LocalModel, client: HttpClient, bus: EventBus, origin: Origin, progress: (bytes: number) => void, signal?: AbortSignal): Promise<string> {
    const from = performance.now();
    bus.publish(origin, "model.download.started", { model: m.name, url: m.url, bytes: m.bytes });
    let tmp: string | null = null;
    try {
      mkdirSync(this.folder, { recursive: true });
      const part = join(this.folder, `.${m.file}.${randomBytes(8).toString("hex")}.part`), fd = openSync(part, "wx", 0o600), hash = createHash("sha256");
      tmp = part;
      try { await fetched(client, m.url, { most: m.bytes, whole: true, waits: this.waits, signal }, (b, written) => { hash.update(b); writeAll(fd, b); progress(written); }); }
      finally { closeSync(fd); }
      const sha256 = hash.digest("hex"), path = this.path(m);
      if (sha256 !== m.sha256) throw new Error(`the checksum is wrong: SHA-256 ${sha256}, expected ${m.sha256}`);
      renameSync(part, path);
      tmp = null;
      bus.publish(origin, "model.download.completed", { model: m.name, path, bytes: m.bytes, sha256, durationMs: Math.trunc(performance.now() - from) });
      return path;
    } catch (e) {
      bus.publish(origin, "model.download.failed", { model: m.name, error: (e as Error).message });
      throw e;
    } finally { if (tmp !== null) rmSync(tmp, { force: true }); }
  }
  /** Deletes the model's file, and what an earlier version kept beside it for that model; says whether there was a file. */
  remove(m: LocalModel, bus: EventBus, origin: Origin): boolean {
    const path = this.path(m);
    try { unlinkSync(path); }
    catch (e) { if (isNotFound(e)) return false; throw e; }
    if (m.name === LAYA.name) rmSync(join(this.folder, OLD_KERNELS), { recursive: true, force: true });
    bus.publish(origin, "model.removed", { model: m.name, path });
    return true;
  }
}
