// The prompt's history, and its file (spec 129), in the original's format: a line for each entry, `MILLIS:TEXT`, with line ends and backslashes escaped.
import { appendFileSync, chmodSync, closeSync, constants, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import * as F from "../events/files.ts";
import * as P from "../events/paths.ts";
import { trim } from "../config/units.ts";

export interface Entry { readonly time: number; readonly line: string }
/** How many entries are kept in memory, and in the file, which is shortened when it has a quarter more. */
const KEPT = 500, KEPT_IN_FILE = 10_000;

const escape = (s: string): string => s.replace(/[\n\r\\]/g, c => c === "\n" ? "\\n" : c === "\r" ? "\\r" : "\\\\");
const unescape = (s: string): string => s.replace(/\\([^])/g, (_, c: string) => c === "n" ? "\n" : c === "r" ? "\r" : c);
const format = (e: Entry): string => `${e.time}:${escape(e.line)}\n`;
function parse(line: string): Entry | null {
  const m = /^([+-]?[0-9]{1,18}):([^]*)$/.exec(line);
  return m ? { time: Number(m[1]), line: unescape(m[2]!) } : null;
}

/** Another session may make the same thing at the same moment. */
function unlessThere(make: () => void): void {
  try { make(); } catch (e) { if ((e as { code?: string }).code !== "EEXIST") throw e; }
}
/** Makes each missing folder with mode 0700, and the file with 0600; folders that are there keep their mode. */
function makePrivate(file: string): void {
  const missing: string[] = [];
  for (let d = P.parent(file); d !== null && !F.isDirectory(d); d = P.parent(d)) missing.unshift(d);
  for (const d of missing) unlessThere(() => { mkdirSync(d, { mode: 0o700 }); chmodSync(d, 0o700); });
  if (!F.exists(file)) unlessThere(() => closeSync(openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600)));
  chmodSync(file, 0o600);
}

export class History {
  #items: Entry[] = [];
  /** The first entry's number: entries that went keep theirs. */
  #first = 0;
  /** Where going up and down is; past the last entry when the line is a new one. */
  #at = 0;
  /** How many of the entries the file has, and how many lines it has. */
  #saved = 0;
  #inFile = 0;
  /** What was typed over an entry while going up and down, until the line is sent. */
  readonly edited = new Map<number, string>();

  constructor(private readonly file: string | null) {
    if (file === null) return;
    makePrivate(file);
    try { this.#load(file); } catch { this.#items = []; this.#at = 0; }
  }
  #load(file: string): void {
    const lines = readFileSync(file, "utf8").split(/\r?\n/), read = lines.slice(0, lines.at(-1) === "" ? -1 : undefined).map(parse),
      good = read.filter(e => e !== null);
    this.#items = good.slice(-KEPT);
    this.#first = good.length - this.#items.length;
    this.#saved = this.#items.length;
    this.#inFile = good.length;
    this.toEnd();
    // A line that isn't an entry goes.
    if (good.length < read.length) this.#rewrite(file, good);
  }
  #rewrite(file: string, all: readonly Entry[]): void {
    const next = `${file}.${process.pid}.tmp`;
    try {
      writeFileSync(next, all.map(format).join(""), { mode: 0o600, flag: "wx" });
      renameSync(next, file);
    } catch (e) { rmSync(next, { force: true }); throw e; }
  }
  /** Adds the new entries to the file. */
  save(): void {
    const { file } = this;
    if (file !== null) {
      makePrivate(file);
      appendFileSync(file, this.#items.slice(this.#saved).map(format).join(""));
      this.#inFile += this.#items.length - this.#saved;
      if (this.#inFile > KEPT_IN_FILE + KEPT_IN_FILE / 4) this.#shorten(file);
    }
    this.#saved = this.#items.length;
  }
  /** Each line once, where it was last, and the newest of them. */
  #shorten(file: string): void {
    const seen = new Set<string>(), all: Entry[] = [];
    for (const e of readFileSync(file, "utf8").split("\n").map(parse).reverse()) if (e && !seen.has(trim(e.line))) { seen.add(trim(e.line)); all.unshift(e); }
    const kept = all.slice(-KEPT_IN_FILE);
    this.#rewrite(file, kept);
    this.#inFile = kept.length;
  }

  /** A line that was sent; one that starts with a space, or is the last one again, isn't kept. */
  add(line: string, time = Date.now()): void {
    if (line === "" || line.startsWith(" ")) return;
    line = trim(line);
    if (line === this.#items.at(-1)?.line) return;
    this.#items.push({ time, line });
    while (this.#items.length > KEPT) { this.#items.shift(); this.#first++; this.#saved = Math.max(0, this.#saved - 1); }
    this.toEnd();
    // A disk that is full costs the history, not the line.
    try { this.save(); } catch { /* tried again with the next one */ }
  }

  get lines(): string[] { return this.#items.map(e => e.line); }
  get size(): number { return this.#items.length; }
  get index(): number { return this.#first + this.#at; }
  get last(): number { return this.#first + this.#items.length - 1; }
  /** The entry with a number, or undefined. */
  get(index: number): string | undefined { return this.#items[index - this.#first]?.line; }
  /** The entry that going up and down is at, "" past the last. */
  get current(): string { return this.#items[this.#at]?.line ?? ""; }
  toEnd(): void { this.#at = this.#items.length; }
  moveTo(index: number): boolean {
    const i = index - this.#first;
    if (i < 0 || i >= this.#items.length) return false;
    this.#at = i;
    return true;
  }
  toFirst(): boolean { return this.#items.length > 0 && this.#at !== 0 && this.moveTo(this.#first); }
  toLast(): boolean { return this.#items.length > 0 && this.#at !== this.#items.length - 1 && this.moveTo(this.last); }
  previous(): boolean { if (this.#at <= 0) return false; this.#at--; return true; }
  next(): boolean { if (this.#at >= this.#items.length) return false; this.#at++; return true; }

  /** The number of the last entry before `from` that holds or starts with a text, or -1. */
  searchBack(what: string, from = this.index, starts = false): number {
    for (let i = Math.min(from, this.last + 1) - 1; i >= this.#first; i--) if (starts ? this.get(i)!.startsWith(what) : this.get(i)!.includes(what)) return i;
    return -1;
  }
  searchOn(what: string, from: number, starts = false): number {
    for (let i = Math.max(from, this.#first); i <= this.last; i++) if (starts ? this.get(i)!.startsWith(what) : this.get(i)!.includes(what)) return i;
    return -1;
  }
}
