// `jharness update` (spec 218, D-253): finds, checks and installs a release in the place of this one. What a release says is taken only when one of the two
// keys built into this program signed it, what is downloaded only when it is what the release says, and nothing of it is started: the new programs run when the
// user starts them.
import { accessSync, constants as c, realpathSync } from "node:fs";
import { createHash, type Hash } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { generalRules } from "../agent/sessionnetwork.ts";
import { layered } from "../config/settings.ts";
import { INSTALLER, isHomebrews, ownProgram } from "../engine/engine.ts";
import { main, type EventBus } from "../events/bus.ts";
import * as Environment from "../events/environment.ts";
import { isObject, parse } from "../events/json.ts";
import { bytes } from "../events/safefs.ts";
import { read } from "../events/sessionlog.ts";
import { project } from "../events/sessionlogs.ts";
import { VERSION } from "../events/version.ts";
import type { HttpClient } from "../net/httpclient.ts";
import { load } from "../net/networkrules.ts";
import { asked, fileOf, KEYS, newer, Refused, type ReleaseFile, type ReleaseKey } from "../net/release.ts";
import { unpack } from "../net/releasearchive.ts";
import { archive, GITHUB, manifest, rulesFor, type Source } from "../net/releasefetch.ts";
import { logged, throughProxy } from "./ownlog.ts";
import { Progress } from "./progress.ts";
import { say, type Run, type Subcommand } from "./subcommand.ts";
import { InstallFolder, PROGRAMS, type Step } from "./updatefolder.ts";
import { hasLicenses, isLicense, writeLicenses } from "./updatelicenses.ts";

/** What tests put in the place of ours. Nothing else does: no option, variable, setting or file names a key, a server or an address. */
export interface Seams {
  readonly source: Source;
  readonly keys: readonly ReleaseKey[];
  /** The program to update, or null when this isn't a built one. */
  readonly program: string | null;
  /** What this program says that it is. */
  readonly version: string;
  readonly step: Step;
}
/** As scripts/package.sh names the systems. */
const TARGET = `${process.platform === "darwin" ? "macos" : process.platform}-${{ x64: "amd64", arm64: "aarch64" }[process.arch as string] ?? process.arch}`;
/** The most that the license files and the bill of materials may have together; they are held in memory. A release has 2 MB. */
const MAX_TEXTS = 32_000_000;
const BILL = "sbom.cdx.json", CHUNK = 1 << 18, ORIGIN = main(0);
const RESTART = "Sessions that are still open must be started again: jharness --resume goes on with one.";

export const update: Run = async command => {
  const { given, options, home, out, err } = command, no = (why: string, code = 1): number => { say(err, "jharness update: " + why); return code; };
  const seams: Seams = { source: GITHUB, keys: KEYS, program: ownProgram(), version: VERSION, step: () => {}, ...command.update }, { keys, program, version: current } = seams;
  const named = given["release"] as string | undefined, wanted = named === undefined ? null : asked(named);
  const [check, rollback, ids] = ["check", "rollback", "keys"].map(k => given[k] === true) as [boolean, boolean, boolean];
  if ([check, rollback, ids, named !== undefined].filter(x => x).length > 1) return no("--check, --version, --rollback and --keys don't go together", 2);
  if (named !== undefined && wanted === null) return no(`--version takes a release such as 0.0.8, not ${named}`, 2);
  if (ids) { say(out, ...keys.map(k => `${k.id}  ${k.name}`)); return 0; }
  if (program !== null && isHomebrews(dirname(program))) { say(out, "Homebrew installed this jharness and updates it: brew upgrade jharness"); return 0; }
  if (!check) {
    if (program === null || basename(program) !== "jharness")
      return no(`this jharness isn't an installed release (it runs from source or under another name), so there is nothing to replace. This installs one: ${INSTALLER}`);
    const folder = dirname(program);
    try { accessSync(folder, c.W_OK | c.X_OK); }
    catch { return no(`you can't write in ${folder}, so nothing was changed. Update it the way it was installed, or install one of your own in ~/.local/bin: ${INSTALLER}`); }
  }
  // The home as the workspace: the user's own settings and no project's.
  if (!rollback && (options.offline || layered(home, home, false).settings.offline)) return no("offline mode asks for no releases; --rollback works without the network", 2);
  const u = new Updating(command, seams);
  return logged(home, program === null ? home : dirname(program), async bus => {
    try { return rollback ? u.back(bus) : await u.get(bus, wanted, check); }
    catch (e) {
      const reason = u.reason(e);
      bus.publish(ORIGIN, "update.refused", { reason });
      const now = u.mixed ? `the two programs in ${dirname(program!)} are of different versions, so this jharness can't run the agent's code until an update works`
        : rollback ? "nothing was put back" : check ? "can't tell" : `JHarness ${current} stays`;
      return no(`${now}: ${reason}`);
    }
  });
};

/** What a release's archive holds that isn't a program: the license files, by their paths. */
type Texts = Map<string, Buffer>;

class Updating {
  readonly #c: Subcommand;
  readonly #s: Seams;
  #signal: AbortSignal | undefined;
  #install: InstallFolder | null = null;
  /** Which rule of the user's stopped a connection. */
  #blocked = "";
  constructor(command: Subcommand, seams: Seams) { this.#c = command; this.#s = seams; }
  get #folder(): string { return dirname(this.#s.program!); }

  /** Whether two versions are left in place. */
  get mixed(): boolean { return this.#install?.mixed === true; }
  reason(e: unknown): string { return this.#signal?.aborted ? "interrupted" : (e as Error).message + this.#blocked; }

  #open(): InstallFolder { return this.#install = InstallFolder.open(this.#folder, this.#s.step); }
  /** Undoes a change that was cut off, and says so where it did. */
  #mended(folder: InstallFolder, bus: EventBus): boolean {
    const { version: current } = this.#s, { path } = folder;
    if (!folder.mend()) return false;
    bus.publish(ORIGIN, "update.rolled_back", { from: current, to: current, path });
    say(this.#c.out, `A change that was cut off is undone: both programs in ${path} are of JHarness ${current}.`);
    return true;
  }
  back(bus: EventBus): number {
    const { out, ended } = this.#c, { version: current } = this.#s, path = this.#folder;
    // Nothing here waits, so a Ctrl-C from now on comes when both programs are in place.
    ended();
    using folder = this.#open();
    if (this.#mended(folder, bus)) return 0;
    const to = earlier(this.#c.home, path, current);
    folder.back();
    bus.publish(ORIGIN, "update.rolled_back", { from: current, to, path });
    say(out, `${to === UNKNOWN ? "The JHarness from before the last change" : "JHarness " + to} is back in ${path}, in the place of ${current}.`, RESTART,
      `The same command again brings ${current} back.`);
    this.#others();
    return 0;
  }

  async get(bus: EventBus, wanted: string | null, check: boolean): Promise<number> {
    const { home, out, ended } = this.#c, { source, version: current } = this.#s, rules = generalRules(home), users = load(rules);
    bus.subscribe(e => { if (e.type === "network.blocked") this.#blocked = `; the proxy refused it: ${e.body["reason"] as string}`; });
    this.#signal = ended();
    using folder = check ? null : this.#open();
    if (folder !== null) this.#mended(folder, bus);
    return await throughProxy({ rules: () => rulesFor(source, users), projectRules: rules, bus }, async client => {
      const { release, key } = await manifest(client, source, this.#s.keys, wanted, this.#signal), { version } = release;
      bus.publish(ORIGIN, "update.checked", { current: current, latest: version, key: key.id });
      // With another version's engine beside it, this one needs its own release once more.
      if (version === current && !this.mixed) say(out, wanted === null ? `JHarness ${current} is the newest release.` : `This is JHarness ${current} already.`);
      else if (wanted === null && version !== current && !newer(version, current)) {
        say(out, `There is no newer release: the newest is ${version}, and this is ${current}.`);
        if (this.mixed) say(out, `The two programs in ${this.#folder} are of different versions. This puts ${version} in place: jharness update --version ${version}`);
      }
      else {
        const name = `jharness-${TARGET}.tar.gz`, file = fileOf(release, name);
        if (folder === null) say(out, `JHarness ${version} is out, and this is ${current}. This installs it: jharness update`);
        else await this.#replace(bus, client, folder, version, name, file);
      }
      return 0;
    });
  }

  async #replace(bus: EventBus, client: HttpClient, folder: InstallFolder, version: string, name: string, file: ReleaseFile): Promise<void> {
    const { out, err, ask } = this.#c, { version: current } = this.#s, { path } = folder;
    say(out, `Downloading JHarness ${version}; this is ${current}.`);
    const fd = folder.scratch(), progress = new Progress(s => err.write(s), ask !== null, file.bytes);
    try { await archive(client, this.#s.source, version, name, file, fd, n => progress.update(n), this.#signal); }
    finally { progress.done(); }
    bus.publish(ORIGIN, "update.downloaded", { file: name, bytes: file.bytes, sha256: file.sha256 });
    const licenses = await this.#unpack(folder, fd, version, file);
    // From here on nothing waits, so that Ctrl-C comes before the change or after it.
    this.#signal?.throwIfAborted();
    const kept = folder.place();
    bus.publish(ORIGIN, "update.installed", { from: current, to: version, path });
    say(out, `JHarness ${version} is installed in ${path}, in the place of ${current}.`, RESTART, ...kept ? ["To go back: jharness update --rollback"] : []);
    if (hasLicenses(path)) try { writeLicenses(path, licenses); }
    catch (e) { say(err, `jharness update: warning: the license files of ${version} couldn't be written, and those of ${current} may still be there: ${(e as Error).message}`); }
    this.#others();
  }
  /** Stages the programs of the downloaded archive, and gives its license files. */
  async #unpack(folder: InstallFolder, fd: number, version: string, file: ReleaseFile): Promise<Texts> {
    // Once more, of the bytes that are unpacked: the file was written and is read again.
    const hash = createHash("sha256"), texts = new Map<string, Buffer[]>(), staged = new Set<string>();
    let held = 0;
    await unpack(reading(fd, file.bytes, hash), "jharness-" + TARGET, (path, size) => {
      const program = PROGRAMS.find(p => p === path);
      if (program !== undefined && size > 0) { staged.add(program); return folder.stage(program); }
      if (path !== BILL && !isLicense(path)) return null;
      if ((held += size) > MAX_TEXTS) throw new Refused(`the archive has more than ${MAX_TEXTS} bytes of license files`);
      const parts: Buffer[] = [];
      texts.set(path, parts);
      return b => { parts.push(Buffer.from(b)); };
    });
    if (hash.digest("hex") !== file.sha256) throw new Refused("the download changed while it was unpacked");
    for (const p of PROGRAMS) if (!staged.has(p)) throw new Refused(`the archive has no ${p}`);
    const whole: Texts = new Map(Array.from(texts, ([path, parts]) => [path, Buffer.concat(parts)])), holds = versionIn(whole.get(BILL));
    if (holds !== version) throw new Refused(`the archive's bill of materials is of ${holds === null ? "no version" : "version " + holds} and not of ${version}`);
    whole.delete(BILL);
    return whole;
  }

  /** Says when a shell would start another jharness than the one that was changed. */
  #others(): void {
    const first = Bun.which("jharness", { PATH: Environment.get("PATH") ?? "" });
    if (first === null) return;
    let real = first;
    try { real = realpathSync(first); } catch { /* gone meanwhile */ }
    if (real !== join(this.#folder, "jharness")) say(this.#c.out, `Note: ${first} comes first on your PATH, so jharness starts that one.`);
  }
}

/** A file from its start, in pieces that are added to `hash` as they go by. */
function reading(fd: number, size: number, hash: Hash): ReadableStream<Uint8Array<ArrayBuffer>> {
  let at = 0;
  return new ReadableStream({ pull(to) {
    const b = new Uint8Array(bytes(fd, at, Math.min(CHUNK, size - at)));
    at += b.length;
    hash.update(b);
    if (b.length > 0) to.enqueue(b); else to.close();
  } });
}
/** The version that a bill of materials is of, or null. */
function versionIn(bill: Buffer | undefined): string | null {
  let v: unknown;
  try { v = parse(bill?.toString() ?? ""); } catch { return null; }
  for (const k of ["metadata", "component"]) v = isObject(v) ? v[k] : null;
  return isObject(v) && v["name"] === "jharness" && typeof v["version"] === "string" ? v["version"] : null;
}

const UNKNOWN = "unknown";
/**
 * The version that the last change in a folder replaced, as its event says: the programs themselves aren't started to be asked. A change that ran with another
 * home isn't in this log, so the event counts only when it put `current` in place.
 */
function earlier(home: string, folder: string, current: string): string {
  for (const { file } of project(home, folder)) {
    let all: unknown[];
    try { all = read(file); } catch { continue; }
    const e = all.findLast(x => isObject(x) && (x["type"] === "update.installed" || x["type"] === "update.rolled_back") && x["path"] === folder && x["from"] !== x["to"]);
    if (isObject(e)) return e["to"] === current ? String(e["from"]) : UNKNOWN;
  }
  return UNKNOWN;
}
