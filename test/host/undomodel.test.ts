import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EventBus, main } from "../../src/events/bus.ts";
import { same } from "../../src/security/spelling.ts";
import { Checkpoints, message, rootFor, stampOf } from "../../src/host/checkpoints.ts";
import { anyCase, spelled } from "../support/anycase.ts";
import { isThere, text } from "../support/files.ts";
import { Gen } from "../support/gen.ts";
import { cleanUp, dir, temp } from "../support/help.ts";

afterEach(() => { anyCase(null); cleanUp(); });
/** JHARNESS_UNDO_SEQUENCES makes it longer. */
const SEQUENCES = Number(process.env["JHARNESS_UNDO_SEQUENCES"] ?? 2500);
setDefaultTimeout(60_000 + 30 * SEQUENCES);
const NAMES = ["a", "b", "c", "d"], SPELLINGS = ["a", "A", "b", "B"];
type Files = Record<string, string>;
const markers = (s: string): Set<string> => new Set(s.match(/<user\d+>/g));

/** One sequence in a workspace of its own. */
class Run {
  readonly random: Gen;
  readonly ws: string;
  readonly root: string;
  readonly cp: Checkpoints;
  readonly log: string[] = [];
  /** The workspace before each turn, the first one's at 0. */
  readonly starts: Files[] = [];
  turn = 0;
  #texts = 0;
  userActed = false;
  /** The user deleted a file or put a text back, which may drop a text of theirs that a copy still has. */
  userDropped = false;

  /** @param any whether the disk ignores letter case */
  constructor(readonly top: string, seed: number, private readonly any = false) {
    this.random = new Gen(seed);
    this.ws = dir(top, "ws" + seed);
    this.root = rootFor(join(top, "home"), this.ws, "s");
    this.cp = new Checkpoints(this.root, this.ws, new EventBus("s"), () => main(1));
  }
  file(name: string): string { return join(this.ws, name); }
  /** Where the disk finds it. */
  at(name: string): string { return this.any ? spelled(this.ws, this.file(name)) : this.file(name); }
  isThere(name: string): boolean { return isThere(this.at(name)); }
  read(name: string): string { return text(this.at(name)); }
  put(name: string, s: string): void { writeFileSync(this.at(name), s); }
  files(): Files { return Object.fromEntries(readdirSync(this.ws).sort().map(n => [n, this.read(n)])); }
  /** One of the names of files that are there, as the disk has it, or of others. */
  #pick(there: boolean): string | null {
    const all = there ? readdirSync(this.ws).sort() : (this.any ? SPELLINGS : NAMES).filter(n => !this.isThere(n));
    return all.length === 0 ? null : this.random.of(all);
  }
  /** Any name, as the disk has it when it is there: the api takes a file by its real path. */
  #name(): string {
    const n = this.random.of(this.any ? SPELLINGS : NAMES);
    return this.any ? readdirSync(this.ws).find(there => same(there, n)) ?? n : n;
  }
  #before(name: string): Promise<boolean> { return this.cp.beforeChange(this.turn, this.file(name), name); }
  #after(name: string): Promise<void> { return this.cp.afterChange(this.turn, this.file(name)); }
  async #write(name: string, s: string): Promise<void> {
    await this.#before(name);
    this.put(name, s);
    await this.#after(name);
  }
  /** The file's text at the start of some turn. */
  #older(name: string): string | undefined {
    return Object.entries(this.starts[this.random.below(this.starts.length)]!).find(([n]) => n === name || this.any && same(n, name))?.[1];
  }

  /**
   * Spec 234: api.git restore of some files, which Esc may stop while copies are saved, while git is at work, or before what git left was read. The user may
   * change a file until git does. What they change later, or in one that git then doesn't get to, is taken for git's until git ends (docs/user-guide.md), so
   * that isn't done here.
   */
  async git(withUser = false): Promise<void> {
    const { cp, turn, random: g } = this, head = this.starts[0]!, stop = new AbortController(), stamps = new Map<string, string | null>(), saved = new Set<string>();
    const all: string[] = [];
    // One that someone else changed after the agent is left as it is.
    for (const n of Object.keys(head)) if (g.below(3) > 0 && !await cp.changedSince(turn, this.file(n))) all.push(n);
    const saves = g.below(4) === 0 ? g.below(all.length + 1) : all.length, changes = g.below(all.length + 1);
    this.log.push(`agent restores ${all.join(" ")}, ${saves < all.length ? `stopped after ${saves} copies` : `stopped after ${changes} files`}`);
    for (const n of all.slice(0, saves)) {
      const stamp = stampOf(this.file(n));
      if (withUser && g.below(6) === 0) this.#adds(n, "before its copy");
      if (await this.#before(n)) saved.add(this.file(n));
      stamps.set(this.file(n), stamp);
    }
    if (saves < all.length) return cp.unchanged(turn, stamps.keys(), saved);
    cp.gitStarts(stamps);
    if (withUser && changes > 0 && g.below(6) === 0) this.#adds(g.of(all.slice(0, changes)), "after its copy");
    for (const [i, n] of all.slice(0, changes).entries()) {
      const half = i === changes - 1 && g.below(4) === 0;
      if (half) this.log.push(`${n} is half written`);
      rmSync(this.at(n), { force: true });
      this.put(n, half ? head[n]!.slice(0, head[n]!.length >> 1) : head[n]!);
    }
    if (g.below(4) > 0) stop.abort();
    // One that couldn't be ended may write the others at any time.
    const gone = g.below(12) > 0;
    if (!gone) {
      this.log.push("and goes on");
      this.userActed = true;
      this.goingOn.push(...all.slice(changes));
    }
    await cp.settle(turn, stamps, saved, stop.signal, gone ? null : new Promise<void>(() => {}));
  }
  /** Files that a git which goes on may still write. */
  readonly goingOn: string[] = [];
  lateGit(): void {
    const n = this.goingOn.shift();
    if (n === undefined) return;
    this.log.push(`that git writes ${n}`);
    rmSync(this.at(n), { force: true });
    this.put(n, this.starts[0]![n]!);
  }

  async agent(): Promise<void> {
    const there = this.#pick(true), free = this.#pick(false), what = this.random.below(10), { cp, turn, log } = this;
    if (there === null || what < 2) {
      const n = this.#name();
      log.push("agent writes " + n);
      return this.#write(n, "agent" + ++this.#texts);
    }
    if (what < 4) {
      log.push("agent edits " + there);
      return this.#write(there, `${this.read(there)} agent${++this.#texts}`);
    }
    if (what < 5) {
      const first = this.#older(there);
      // Never a text of the user's: one they removed themselves isn't lost by the undo.
      if (first === undefined || markers(first).size > 0) return;
      log.push("agent writes an older text to " + there);
      return this.#write(there, first);
    }
    if (what < 6) {
      log.push("agent fails to change " + there);
      await this.#before(there);
      return;
    }
    const gone = async (): Promise<void> => { await this.#before(there); rmSync(this.at(there)); };
    if (what < 7) {
      log.push("agent deletes " + there);
      await gone();
      return this.#after(there);
    }
    if (free === null) return;
    const s = this.read(there), how = this.random.below(5), from = this.file(there), to = this.file(free), moves = new Map([[from, to]]);
    if (how === 0) {
      // api.moveFile when the old file can't be removed, and maybe the new one neither.
      const back = this.random.below(2) === 0;
      log.push(`agent fails to move ${there} to ${free}${back ? "" : ", both stay"}`);
      const first = await this.#before(free);
      this.put(free, s);
      await this.#after(free);
      await this.#before(there);
      if (!back) return cp.copied(turn, moves);
      rmSync(this.at(free));
      return first ? cp.forget(turn, to) : this.#after(free);
    }
    if (how < 3) {
      // The order of api.moveFile.
      log.push(`agent moves ${there} to ${free}`);
      await this.#write(free, s);
      await gone();
      await cp.moved(turn, moves);
      return this.#after(there);
    }
    // The order of a code rename, which may edit the file too.
    log.push(`agent renames ${there} to ${free}`);
    await gone();
    await this.#after(there);
    await this.#write(free, this.random.below(2) === 0 ? s : `${s} agent${++this.#texts}`);
    return cp.moved(turn, moves);
  }

  #adds(name: string, when: string): void {
    this.userActed = true;
    this.log.push(`user adds to ${name} ${when}`);
    this.put(name, `${this.isThere(name) ? this.read(name) : ""} <user${++this.#texts}>`);
  }
  /** What changes no text: a touch, or the same text saved again. Or another text of the same size, with the file's time put back. */
  #sameSize(name: string): void {
    const { log } = this, path = this.at(name), had = this.read(name), mark = `<user${this.#texts + 1}>`, { atime, mtime } = statSync(path), how = this.random.below(3);
    if (how === 0) {
      log.push("user touches " + name);
      utimesSync(path, new Date(), new Date());
    } else if (how === 1 || had.length < mark.length) {
      log.push("user saves the same text in " + name);
      this.put(name, had);
    } else {
      log.push("user writes as much to " + name);
      this.#texts++;
      this.userDropped = true;
      this.put(name, mark.padEnd(had.length));
      utimesSync(path, atime, mtime);
    }
  }
  user(): void {
    const there = this.#pick(true), what = this.random.below(12), { log } = this;
    this.userActed = true;
    if (this.any && there !== null && this.random.below(5) === 0) {
      const other = there === there.toLowerCase() ? there.toUpperCase() : there.toLowerCase();
      log.push(`user respells ${there}`);
      renameSync(this.file(there), this.file("between"));
      renameSync(this.file("between"), this.file(other));
    } else if (there !== null && what >= 10) this.#sameSize(there);
    else if (there === null || what < 2) {
      const n = this.#name();
      log.push("user writes " + n);
      this.userDropped ||= this.isThere(n);
      this.put(n, `<user${++this.#texts}>`);
    } else if (what < 7) {
      log.push("user adds to " + there);
      this.put(there, `${this.read(there)} <user${++this.#texts}>`);
    } else if (what < 8) {
      log.push("user sets bits of " + there);
      chmodSync(this.at(there), this.random.below(2) === 0 ? 0o700 : 0o644);
    } else {
      this.userDropped = true;
      const n = this.#name(), first = this.#older(n);
      if (what === 8 && first !== undefined) {
        log.push("user puts back " + n);
        this.put(n, first);
      } else {
        log.push("user deletes " + there);
        rmSync(this.at(there));
      }
    }
  }

  /** The user's texts in the copies of the turns after `keep`. */
  inCopies(keep: number): Set<string> {
    const all = new Set<string>();
    for (const t of this.cp.turns()) {
      const blobs = join(this.root, `${t}/blobs`);
      if (t > keep && isThere(blobs)) for (const b of readdirSync(blobs)) for (const m of markers(readFileSync(join(blobs, b), "utf8"))) all.add(m);
    }
    return all;
  }
}

/**
 * Spec 231: random turns of the agent's writes, moves and deletions with the user's edits, deletions and put-backs in between, then an undo, forced or not.
 * Every text of the user's is a marker of its own, so a lost one shows. The seeds are fixed: a failure names its sequence and repeats.
 */
describe("UndoModelTest", () => {
  test.each([["anUndoThatRunsLosesNoTextOfTheUsers", false, false], ["nor with restores of git's that Esc stops in between", true, false],
    ["nor where names differ in letter case only, on a disk that ignores it", false, true], ["nor there with restores of git's", true, true]] as const)("%s",
  async (_, git, any) => {
    const top = temp();
    let ran = 0, refused = 0;
    for (let seed = 0; seed < SEQUENCES; seed++) {
      const r = new Run(top, seed, any), g = r.random;
      if (any) anyCase(r.ws);
      for (const n of any ? SPELLINGS : NAMES) if (g.below(2) === 0 && !r.isThere(n)) r.put(n, "first " + n);
      // Some sequences have no user at all: nothing may hold their undo back.
      const withUser = g.below(5) > 0, turns = 1 + g.below(4);
      for (r.turn = 1; r.turn <= turns; r.turn++) {
        r.starts.push(r.files());
        r.log.push("turn " + r.turn);
        for (let i = 1 + g.below(4); i > 0; i--) {
          if (git && g.below(3) === 0) await r.git(withUser); else await r.agent();
          // Right after a restore that was stopped nothing has read yet what git left.
          if (withUser && g.below(git ? 3 : 4) === 0) r.user();
          if (git && g.below(3) === 0) r.lateGit();
        }
      }
      // The user may act on a refusal, then try again.
      for (let tries = 0; tries < 3 && r.cp.turns().length > 0; tries++) {
        if (g.below(3) === 0) r.lateGit();
        const keep = g.below(turns), before = r.files(), copies = r.inCopies(keep), force = g.below(4) === 0;
        const done = await r.cp.restore(keep, force), after = r.files();
        const told = `seed ${seed}: ${r.log.join(", ")}, ${force ? "forced " : ""}back to ${keep}: ${JSON.stringify(before)} -> ${JSON.stringify(after)}: ${message(done)}`;
        if (!done.done) {
          refused++;
          expect(r.userActed, "nobody else changed anything: " + told).toBe(true);
          expect(after, "a refused undo changes nothing: " + told).toEqual(before);
          r.log.push("refused");
          r.user();
          continue;
        }
        ran++;
        const kept = markers(JSON.stringify(after)), lost = (of: Set<string>): string[] => [...of.difference(kept)];
        // A forced one names each file whose text it took.
        const unnamed = Object.entries(before).filter(([n]) => !done.conflicts.some(c => c === n || any && same(c, n))).map(([, s]) => s).join("");
        expect(lost(markers(unnamed)), "in a file before: " + told).toEqual([]);
        if (!r.userDropped && done.conflicts.length === 0) expect(lost(copies), "in a copy before: " + told).toEqual([]);
        expect(done.conflicts.length > 0 || r.goingOn.length === 0 || !r.goingOn.some(n => done.restored.includes(n)), "git may still write it: " + told).toBeTrue();
        if (!r.userActed) expect(after, told).toEqual(r.starts[keep]!);
        break;
      }
      // Thousands of workspaces together would fill a small temp folder.
      for (const d of [r.ws, join(top, "home")]) rmSync(d, { recursive: true, force: true });
    }
    expect(Math.min(ran, refused), `${ran} ran, ${refused} refused`).toBeGreaterThan(SEQUENCES / 4);
  });
});
