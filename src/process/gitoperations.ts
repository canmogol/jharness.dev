// Typed git operations (D-008, D-039, D-055), checked and run. fetch, pull, push and clone reach HTTPS remotes through the egress proxy only
// (spec 017); the rest never touch the network. Pull requests go through the git host's API (src/net), which gets its checked request here.
import { randomBytes } from "node:crypto";
import { closeSync, constants, lstatSync, openSync, readSync } from "node:fs";
import { best, keysFor, parseKey, targetOf, text as keyText, type Key, type Target } from "../config/gitcredentials.ts";
import * as Uri from "../config/uri.ts";
import { write, type Fields } from "../events/json.ts";
import * as F from "../events/files.ts";
import * as P from "../events/paths.ts";
import type { Takes } from "../events/safefs.ts";
import { inSlices, pacer } from "../events/slices.ts";
import { fullName, target, type Forge, type ForgeRepo } from "../net/forge.ts";
import { find, type Forges } from "../net/forges.ts";
import { parse as parseRemote } from "../net/gitremote.ts";
import * as Spelling from "../security/spelling.ts";
import { PathError, type Workspace } from "../security/workspace.ts";
import { callTimeout } from "./calltimeout.ts";
import { Cancel, Interrupted } from "./cancel.ts";
import * as CloneFolder from "./clonefolder.ts";
import { turned } from "./clonesettings.ts";
import { userHome } from "./hostpaths.ts";
import type { Executable } from "./executables.ts";
import { setup, shownRepo, suggestedSecret } from "./forge.ts";
import { GitClosing, killed, type Ended, type Head, type Left, type Repository } from "./gitclosing.ts";
import { checkRemote, copied, known, ofRemote, refused } from "./gitconfig.ts";
import { COMMITTED, GitOutputFilter, onlyCommits, STAGED } from "./gitoutputfilter.ts";
import { GitWords, HIDDEN, hidesAddress, namesHidden, SOMEWHERE_HIDDEN, type HidesPath } from "./gitwords.ts";
import * as Request from "./gitrequest.ts";
import { HARDENING, NETWORK, STATUS } from "./gitrequest.ts";
import { answered, ENV, GitRuns, LOCAL, saidNo, WORK } from "./gitruns.ts";
import { changedProjectFile, configMessage, FAST_FORWARD, GitSwitch, type FastForward, prefixed, type SamePlace } from "./gitswitch.ts";
import { clean, count, GitWorkFiles, groups, leftOut, names, refusedWith, shownArguments, Unlisted, type RestoreLimits,
  type Selection } from "./gitworkfiles.ts";
import { GitSaid, inTime, LOOKING_AT_HEAD, OperationException, OutOfTime, SaysWhere } from "./operationexception.ts";
import { samePlace } from "./otherspellings.ts";
import type { Grants, ProxyRoute } from "./policy.ts";
import { endAfter, proxyRefused, type ProcessResult, type ProcessRunner } from "./runner.ts";

export { checkCount, kind, network, pullRead } from "./gitrequest.ts";

export interface GitOptions {
  /** How long a call may take without a timeoutMs of its own, and the most that may ask for (D-028), in ms. */
  readonly timeoutMs: number;
  readonly maxMs?: number;
  /** Refuse network operations at once (D-033, D-055). */
  readonly offline?: boolean;
  /** From the user's git.credentials (AC-06): HOST, HOST/OWNER or HOST/OWNER/REPO (spec 134) to a token, and to its secret's name, for messages. */
  readonly tokens?: Readonly<Record<string, string>>;
  readonly secretNames?: Readonly<Record<string, string>>;
  /** More GIT_CONFIG_* entries for network operations. Only tests pass any (a CA file for their local HTTPS server); sessions never do. */
  readonly extraConfig?: readonly (readonly [string, string])[];
  /** The user's own settings files, when they aren't those in the home. Only tests pass any; one alone git gets as the only one. */
  readonly settingsFiles?: readonly string[];
  /** Spec 172: the built-in git hosts and the user's git.hosts, for pull requests. */
  readonly forges: Forges;
  /** For tests on a disk that tells names apart: as on one that takes other names for one. */
  readonly samePlace?: SamePlace;
}
/** Spec 227: how /undo saves the files a restore is about to change. */
export interface Undo {
  /** The most files one call saves. */
  readonly maxFiles: number;
  /** The largest file it saves. */
  readonly maxBytes: number;
  /**
   * Whether the agent changed this file earlier in the turn and it no longer holds what the agent left: /undo keeps one copy for each turn, so
   * whoever's text it holds now would be lost.
   */
  changedSince(file: string): boolean | Promise<boolean>;
  /**
   * Saves these workspace-relative files; called once, right before git changes them. What it throws stops the call, also because that was cancelled; then it
   * keeps nothing of what it saved.
   */
  save(files: readonly string[]): void | Promise<void>;
  /**
   * Notes what git left of the saved files, however it ended; called once after `save`. For a cancelled call it returns without reading them. Gives how many
   * changed, or -1 when that isn't known, or "undone" when the user undid the turn meanwhile.
   *
   * @param end null when git has ended; else the end of one that couldn't be ended, which may change any of them until then
   */
  settle?(end: Promise<void> | null): number | "undone" | Promise<number | "undone">;
}
/** Spec 114: a pull request to open, checked, with the repository from the remote's push URL and the adapter for its host (spec 172). */
export interface PullRequest {
  readonly title: string;
  readonly body: string | null;
  readonly base: string;
  readonly head: string;
  readonly draft: boolean;
  readonly forge: Forge;
  readonly repo: ForgeRepo;
}
/** Spec 200: the repository a prList or prView reads, and its op's max or number (else 0). */
export interface PullTarget {
  readonly op: "prList" | "prView";
  readonly forge: Forge;
  readonly repo: ForgeRepo;
  readonly max: number;
  readonly number: number;
}
/** What the question about a pull request says: made from the very request that is sent after it. */
export const pullRequestText = ({ forge, repo, head, base, draft, title }: PullRequest): string =>
  `${forge.product} ${forge.noun} on ${shownRepo(forge, repo)}: ${head} → ${base}${draft ? " (draft)" : ""}: ${title}`;
export const pullTargetText = ({ op, forge, repo, max, number }: PullTarget): string =>
  op === "prList" ? `list open ${forge.product} ${forge.noun}s on ${shownRepo(forge, repo)} (up to ${max})`
    : `view ${forge.product} ${forge.noun} ${forge.mark}${number} on ${shownRepo(forge, repo)}`;
/** Spec 134: a git failure that looks like a missing or refused token: the message for the agent and a short one for the user. */
export interface CredentialHint {
  readonly op: string;
  readonly target: string;
  readonly key: string | null;
  readonly secret: string | null;
  readonly refused: boolean;
  readonly message: string;
  readonly notice: string;
}

/**
 * What an approval question says. The user approves this and nothing else, so `run` takes it back and refuses when it would do something else by now: whoever
 * can write to the repository can change a remote's URL, a branch or a file while the question waits.
 */
export interface Question {
  readonly text: string;
  /** What it stands for in full, such as the commit a push sends. */
  readonly terms: string;
}
/** What a question says of the files, beside the request's own words. */
const NO_FILES: Question = { text: "", terms: "" };
/** Refuses a call that would do something else than the user said yes to; it gets what the call is about to act on. */
type Agrees = (acts: Question, ff?: FastForward | null) => Promise<void>;
/** A network operation, checked and resolved. */
interface Plan extends Question {
  readonly op: string;
  /** The runs that checked the repository, for the rest of the call: what comes after is compared with what they saw. A clone's checked none. */
  readonly runs: GitRuns;
  /** Null for a clone. */
  readonly remote: string | null;
  readonly url: string;
  /** The argv after the options for every network operation; it names the remote as `alias`. */
  readonly args: readonly string[];
  /** For a remote, the name git gets for it in this run, and the settings that go with the name. */
  readonly alias: string;
  readonly settings: readonly (readonly [string, string])[];
  /** The branch whose upstream a push sets when it is done. */
  readonly track: string | null;
  /** Whether the user's own settings say how certificates are checked. */
  readonly ownVerify: boolean;
  readonly env?: Readonly<Record<string, string>>;
}

/** Spec 216: ops whose output names changed files (`create mode ...`, `M\tpath`), with no file text. */
const NAMING = ["commit", "switch", "pull"];
/** The most time each lookup gets that says what a stopped call left: the user waits for the turn to end. */
const AFTER_A_STOP = 2000;
/** Ops that list commits or branches, so only an error of theirs can name a file. */
const LISTING = ["log", "branch"];
/** Ops in which a server has a say. */
const REMOTE = ["push", "fetch", "clone", "pull"];
/** Spec 227: the most characters of a commit message a question shows. */
const MESSAGE_SHOWN = 200;
/** One line for each branch of the remote; a repository can have tens of thousands. */
const MAX_FETCH_HEAD = 64 << 20;
/** git's words when the server wants credentials it didn't get, or refused the ones it got. */
export const AUTH_FAILED = new RegExp("could not read (Username|Password)|Authentication failed|returned error: 40[13]|Permission to [^ \\t\\n\\v\\f\\r]+ denied"
  + "|Invalid username or (password|token)|Repository not found|terminal prompts disabled", "i");
/**
 * On macOS git composes accented letters in its arguments, so a name it listed as an index has it, decomposed, would mean another entry. These
 * names are git's own and go back as they are.
 */
const NAMES_AS_LISTED = ["-c", "core.precomposeunicode=false"];

/** What writes in the repository, over no network; the others are checked in #plan. */
const WRITES = ["add", "commit", "restore", "switch"];
const HEADS = "refs/heads/", TAGS = "refs/tags/";
const no = (why: string): never => { throw new OperationException(why); };
/** Refuses to do anything but what was asked. */
function sameAsAsked(asked: Question, now: Question): void {
  if (asked.text === now.text && asked.terms === now.terms) return;
  no(`nothing was done: what it would do changed since the question. The user said yes to: ${asked.text}. Now it would be: ${now.text}${
    asked.text === now.text ? ", with other contents" : ""}. Run it again to ask anew`);
}
/** git's words for an object that a partial clone left out. */
const LACKS = /could not fetch [0-9a-f]{40,64} from promisor remote|lazy fetching disabled/;
/** The names of commits, branches and remotes that a request gives, both sides of a range by themselves too. */
const named = (req: Fields): string[] => ["rev", "branch", "ref", "remote", "base", "head"].map(k => req[k]).filter(v => typeof v === "string" && v !== "")
  .flatMap(v => [v as string, ...(v as string).includes("..") ? (v as string).split(/\.{2,3}/).filter(s => s !== "") : []]);
/** A remote's URL, and its host's, for which git asks a password. */
const urls = (url: string): string[] => [url, url.replace(/^(https:\/\/[^/]*).*$/, "$1")];
const NOTHING_HIDDEN: HidesPath = () => false;
const DONE = refusedWith(0, "", { timedOut: false, durationMs: 0 });
/** What is left of a call's time for checking its output: a second at least, so that a call that used it all can say why. */
const left = (timeoutMs: number, t0: number): number => Math.max(1000, Math.floor(timeoutMs - (performance.now() - t0)));
const onNewLine = (text: string, lines: string): string => text + (lines === "" || text === "" || text.endsWith("\n") ? "" : "\n") + lines;
const suffixed = (r: ProcessResult, lines: string, exitCode = r.exitCode): ProcessResult =>
  ({ ...r, exitCode, output: onNewLine(r.output, lines), full: onNewLine(r.full, lines) });
const firstWere = (n: number, done: string): string => `The first ${n === 1 ? "file was" : count(n, "file") + " were"} ${done}.\n`;
/** What git sets in a new repository by what its file system does, where the clone's place does otherwise than where it was made. */
function ofDisk(disks: CloneFolder.CloneFolder["disks"]): (readonly [string, string | null])[] {
  if (disks === null) return [];
  const { here, there } = disks;
  const other = (k: keyof Takes, key: string, value: string | null): [string, string | null][] => here[k] === there[k] ? [] : [[key, value]];
  return [...other("modes", "core.filemode", String(there.modes)), ...other("links", "core.symlinks", there.links ? null : "false"),
    ...other("oneCase", "core.ignorecase", there.oneCase ? "true" : null), ...other("oneSpelling", "core.precomposeunicode", String(there.oneSpelling))];
}
const isHttps = (url: string): boolean => /^https:\/\//i.test(url);
/** A URL fit to show: any user:password@ before the host is dropped. */
export function withoutUserInfo(url: string): string {
  const scheme = url.indexOf("://"), start = scheme < 0 ? 0 : scheme + 3, slash = url.indexOf("/", start),
    at = url.lastIndexOf("@", slash < 0 ? url.length : slash);
  return at >= start ? url.slice(0, start) + url.slice(at + 1) : url;
}
export const basic = (token: string): string => Buffer.from(`x-access-token:${token}`).toString("base64");

/** Result as the JSON string api.git returns; with `hint`, how the user fixes the failure (spec 134). */
export const toJson = (r: ProcessResult, hint: string | null = null): string =>
  write({ exitCode: r.exitCode, output: r.output, truncated: r.truncated, timedOut: r.timedOut, durationMs: r.durationMs, hint: hint ?? undefined });

export class GitOperations {
  readonly #runner: ProcessRunner;
  readonly #git: Executable;
  readonly #workspace: Workspace;
  readonly #o: GitOptions;
  readonly #max: number;
  /** What the installed git says it reads, once it answered. The answer is kept and not the asking, which the call that asked may cancel for all others. */
  #reads: ReadonlySet<string> | null = null;
  /** Spec 134: the parsed git.credentials keys, each with its token. */
  readonly #tokens: readonly (readonly [Key, string])[];
  /** Each key's secret name, for messages; never a token. */
  readonly #secretNames: ReadonlyMap<string, string>;

  constructor(runner: ProcessRunner, git: Executable, workspace: Workspace, o: GitOptions) {
    if (git.name !== "git") throw new RangeError("not git: " + git.toString());
    this.#runner = runner;
    this.#git = git;
    this.#workspace = workspace;
    this.#o = o;
    this.#max = o.maxMs ?? 600_000;
    this.#tokens = Object.entries(o.tokens ?? {}).map(([k, v]) => [parseKey(k), v]);
    this.#secretNames = new Map(Object.entries(o.secretNames ?? {}).map(([k, v]) => [keyText(parseKey(k)), v]));
  }

  /** @param most the most time that a lookup may take */
  #runs(op: string, most = Infinity, at: Pick<Workspace, "root"> = this.#workspace, given?: Grants): GitRuns {
    return new GitRuns(this.#runner, this.#git, at, op, Math.min(this.#o.timeoutMs, this.#max, most), given);
  }
  /** How what a call left is read. */
  #reading(g: GitRuns): Repository {
    return {
      head: () => g.headNow(), lock: () => g.lock(), clone: folder => g.cloneIn(folder), commit: hash => g.made(hash), branch: name => g.branch(name),
    };
  }
  /** The time a request may take, in ms: its timeoutMs, within the limit, or the default. */
  timeout(req: Fields): number { return callTimeout(req, this.#o.timeoutMs, this.#max); }
  /** The argv after the hardening prefix, validated. */
  args(req: Fields): string[] { return Request.args(req, this.#workspace); }
  #args(req: Fields): Promise<string[]> { return inSlices(Request.building(req, this.#workspace), Cancel.current()); }
  /** The workspace-relative folder a clone request will create, checked (AC-01). */
  cloneTarget(req: Fields): string { return Request.cloneDir(req, Request.cloneUrl(req), this.#workspace); }
  #switcher(g: GitRuns, hidden: HidesPath | null): GitSwitch { return new GitSwitch(g, this.#workspace, hidden, this.#o.samePlace ?? samePlace); }
  /** Spec 216: a filter whose git runs share the time `t`, with these filter-driver overrides. */
  #filter(g: GitRuns, op: string, hidden: HidesPath, t: number, filters?: readonly string[], given: readonly string[] = []): GitOutputFilter {
    return new GitOutputFilter(g.apart(op, t, filters ?? [], filters !== undefined), hidden, this.#workspace.root, this.#runner.outputChars, given);
  }
  async #workFiles(g: GitRuns, op: string, hidden: HidesPath | null, t: number): Promise<GitWorkFiles> {
    return new GitWorkFiles(g.apart(op, t, await g.filtersOff(t), true), hidden ?? NOTHING_HIDDEN, this.#workspace.root, () => g.nested(null));
  }
  /** Every public call that asks git something goes through here, so that no refusal names a file or folder `hidden` hides. */
  async #telling<T>(req: Fields, hidden: HidesPath | null, call: () => Promise<T>): Promise<T> {
    try { return await call(); }
    catch (e) {
      if (e instanceof SaysWhere)
        throw e.shown(at => hidden !== null && hidesAddress(at, this.#workspace.root, hidden) ? SOMEWHERE_HIDDEN : withoutUserInfo(at));
      if (!(e instanceof GitSaid)) throw e;
      const g = this.#runs(Request.op(req)), said = new GitWords(g.apart("check", g.checkTime, []), hidden ?? NOTHING_HIDDEN, this.#workspace.root, named(req));
      throw await e.shown((words, cutStart, cutEnd) => said.message(words, cutStart, cutEnd));
    }
  }
  #refuseOffline(op: string): void { if (this.#o.offline) no(`offline mode: git ${op} needs the network`); }

  // ---- Running ----

  /**
   * Runs a request. Spec 216 (D-250): status, diff and show leave out every path `hidden` hides, and what the others print about such files is left
   * out too; null leaves the output as git wrote it. Spec 227: `undo` saves the files a restore changes. `agreed` is
   * the question the user said yes to, null when none was asked. Spec 234: `left` gets what the call left, once, however it ends: before `Interrupted` is
   * thrown for one that the user stopped, by when git has ended. Spec 271: `mayPlace` is asked once more, right before a clone comes into the workspace, and
   * throws when it may not.
   */
  async run(
    req: Fields, hidden: HidesPath | null = null, undo: Undo | null = null, agreed: Question | null = null, left: (l: Left) => void = () => {},
    mayPlace: () => void = () => {},
  ): Promise<ProcessResult> {
    const closing = new GitClosing(Request.op(req), this.timeout(req), this.#reading(this.#runs(Request.op(req))),
      p => hidden !== null && namesHidden(p, this.#workspace.root, hidden));
    let own: Ended | null = null;
    try {
      const r = await this.#ran(req, hidden, undo, agreed, closing, x => { own = x; }, mayPlace);
      left(closing.ended(own));
      return r;
    } catch (e) {
      // Whatever fails once the call is stopped, it is a stopped one.
      if (!(e instanceof Interrupted) && !Cancel.cancelled()) {
        left(closing.ended(null));
        throw e;
      }
      // Its lookups are the only git that still runs then, but for one that can't be ended, and they change nothing.
      left(await Cancel.aside(() => closing.stopped(this.#reading(this.#runs(Request.op(req), AFTER_A_STOP)), endAfter(e) === null)));
      throw e instanceof Interrupted ? e : new Interrupted("interrupted while running git", { cause: e });
    }
  }
  /** @param git gets git's own result, with nothing replaced */
  async #ran(
    req: Fields, hidden: HidesPath | null, undo: Undo | null, agreed: Question | null, closing: GitClosing, git: (r: Ended) => void, mayPlace: () => void,
  ): Promise<ProcessResult> {
    const t0 = performance.now(), op = Request.op(req), g = this.#runs(op), given = named(req);
    let r: ProcessResult;
    try { r = await this.#telling(req, hidden, () => this.#run(req, hidden, undo, agreed, closing, given, g, mayPlace)); }
    catch (e) { if (e instanceof OperationException && LACKS.test(e.message)) throw new OperationException(e.message + await this.#howToFill(op)); throw e; }
    const own = r;
    git(own);
    if (r.exitCode !== 0 && LACKS.test(r.full)) r = suffixed(r, (await this.#howToFill(op)).trimStart() + "\n");
    // Spec 216: what commit, switch and pull print about the files they changed, and why a listing failed. And what a server says, who may name any file.
    if (hidden !== null && !P.isBlank(r.full) && (NAMING.includes(op) || REMOTE.includes(op) || r.exitCode !== 0 && LISTING.includes(op)))
      r = await this.#filter(g, op, hidden, left(closing.ms, t0), undefined, given)
        .withoutHiddenNames(r, op === "switch" && !Request.bool(req, "create") && typeof req["branch"] === "string" ? req["branch"] : null, closing.folder);
    // Last, as a call without time left has none to check these lines, which name no file.
    return suffixed(r, await closing.lines(own));
  }
  /**
   * What the user does in a partial clone, where git would fetch what it lacks in the middle of any operation, by a program or from a host that the repository
   * names.
   */
  async #howToFill(op: string): Promise<string> {
    const all = await this.#runs(op).values(this.#max), remote = all.findLast(s => s.section === "remote" && s.name === "promisor")?.sub ?? "origin";
    const name = Request.REMOTE.test(remote) ? remote : "origin";
    return ` This is a partial clone, which lacks files that JHarness doesn't let git fetch on its way. The user (not the agent) gets them all, once, with:`
      + ` git config --unset remote.${name}.partialclonefilter; git fetch --refetch ${name}`;
  }
  /**
   * After the user's yes everything is asked anew, once: what comes of it is compared with the question, and that same list is what git gets.
   *
   * @param given gets what else git may repeat of the call: the remote's URL
   */
  async #run(
    req: Fields, hidden: HidesPath | null, undo: Undo | null, agreed: Question | null, closing: GitClosing, given: string[], g: GitRuns, mayPlace: () => void,
  ): Promise<ProcessResult> {
    const op = Request.op(req);
    if (op === "pr") no("git pr opens a pull request through GitHub, not git");
    if (Request.pullRead(req)) no(`git ${op} reads pull requests through the host's API, not git`);
    const args = await this.#args(req), t = this.timeout(req);
    const plan = Request.network(req) ? await this.#plan(req, args, t, hidden) : null;
    if (plan) given.push(...op === "clone" ? [args.at(-1)!] : op === "push" ? [plan.args.at(-1)!.split(":")[0]!.replace(/^refs\/[a-z]+\//, "")] : [], ...urls(plan.url));
    const agrees: Agrees = async (acts, ff = null) => { if (agreed) sameAsAsked(agreed, await this.#whole(g, req, args, acts, ff)); };
    if (agreed && plan) sameAsAsked(agreed, plan);
    if (op === "pull") return this.#pull(plan!, hidden, t, closing);
    if (op === "clone") return this.#clone(plan!, req, t, closing, mayPlace);
    if (plan) return this.#network(plan, t, () => closing.begins(), req, hidden);
    if (WRITES.includes(op)) {
      const none = await g.checkFolder(hidden);
      if (none) return this.#withoutRepository(g, req, none, hidden, t);
    } else await agrees(NO_FILES);
    const staged = Request.bool(req, "staged"), rev = typeof req["rev"] === "string" ? req["rev"] : null;
    switch (op) {
      case "add": return this.#stage(g, Request.pathsOf(args), hidden, t, closing, agrees);
      case "restore":
        if (!staged) await this.#refuseConfigRestore(g, Request.pathsOf(args), hidden);
        return this.#restore(g, Request.pathsOf(args), staged, hidden, undo, t, closing, agrees);
      case "commit": return this.#commit(g, args, req["message"] as string, hidden, t, closing, agreed && agrees);
      case "branch": return this.#branches(g, args, t);
      case "switch": {
        const to = this.#switcher(g, hidden), branch = args.at(-1)!, update = Request.bool(req, "update"), ff = update ? await to.fastForward(branch) : null;
        await agrees(NO_FILES, ff);
        if (Request.bool(req, "create")) return to.create(branch, t, closing);
        return update ? to.update(branch, ff, t, closing) : to.plain(branch, t, closing);
      }
      case "status": case "diff": case "show": {
        if (hidden === null) break;
        // Every git run of it has the repository's filter drivers off, all within the call's time.
        const f = this.#filter(g, op, hidden, t, await g.filtersOff(t), named(req));
        return op === "status" ? f.status(args) : op === "diff" ? f.diff(args, rev) : f.show(args, rev!);
      }
    }
    // A rev is a commit's, never a path: git would take a file's own name for one, and so tell which hidden files there are and what became of them.
    if (op === "log" && rev !== null) {
      onlyCommits(rev);
      return g.local(args.includes("--") ? args : [...args, "--"], t);
    }
    return g.local(args, t);
  }

  /** How a write ends where git found no repository: with git's answer. */
  async #withoutRepository(g: GitRuns, req: Fields, none: ProcessResult, hidden: HidesPath | null, t: number): Promise<ProcessResult> {
    const op = Request.op(req);
    // Its own checks come first, and the settings may say more, such as where a .git file leads.
    if (op === "switch" && !Request.bool(req, "create")) return answered(none);
    await g.filtersOff(t);
    if (op === "commit" || op === "switch") return none;
    const said = hidden === null ? none : await this.#filter(g, op, hidden, t).withoutHiddenNames(none);
    return suffixed(said, `Nothing was ${op === "add" ? "staged" : "restored"}.\n`);
  }

  /** A detached HEAD gets a first line "* (HEAD detached at <short sha>)" from two typed queries; git itself may name a ref there. */
  async #branches(g: GitRuns, args: readonly string[], t: number): Promise<ProcessResult> {
    const r = await g.run([...HARDENING, ...args], t, WORK);
    if (r.exitCode !== 0 || inTime(await g.query(t, "symbolic-ref", "-q", "HEAD"), LOOKING_AT_HEAD).exitCode !== 1) return r;
    const h = inTime(await g.query(t, "rev-parse", "--short", "HEAD"), LOOKING_AT_HEAD), sha = P.strip(h.full);
    return h.exitCode !== 0 || !/^[0-9a-f]{4,64}$/.test(sha) ? r : prefixed(r, `* (HEAD detached at ${sha})\n`);
  }

  // ---- add, restore, commit ----

  /**
   * Spec 227: stages the files an add covers, except hidden ones, each by its own name with update-index, which takes files only: a folder that
   * appears at a checked name is an error, never walked. git add --dry-run runs first for git's own answers about paths it doesn't know or ignores.
   */
  async #stage(g: GitRuns, paths: readonly string[], hidden: HidesPath | null, t: number, closing: GitClosing, agrees: Agrees): Promise<ProcessResult> {
    closing.locksIndex();
    const add = await (await this.#workFiles(g, "add", hidden, t)).toAdd(paths);
    if (add.refused) return add.refused;
    const s = add.files, gone = new Set(s.gone);
    await agrees(await this.#files(true, s, null));
    // What leaves the index goes first, by name alone: its folder may be a file or a link by now.
    return this.#changed(g, s, [
      [["update-index", "--force-remove", "--"], s.gone],
      [["update-index", "--add", "--remove", "--replace", "--"], s.files.filter(f => !gone.has(f))],
    ], refusedWith(add.exitCode, add.warnings, { timedOut: false, durationMs: 0 }), "staged", "stage", t, closing, hidden, await g.gitOnly());
  }

  /**
   * Spec 114: restoring a folder that holds .jharness/ (the workspace, say) would undo the user's changes to project configuration; then the agent
   * names the files to restore, or the user restores.
   */
  async #refuseConfigRestore(g: GitRuns, paths: readonly string[], hidden: HidesPath | null): Promise<void> {
    if (!paths.some(p => p === "" || p === "." || Spelling.inAnyProjectFolder(p))) return;
    const changed = await changedProjectFile(g, [], hidden);
    if (changed !== null)
      no(`restoring ${paths.join(" ")} would change .jharness/ (${changed}), JHarness project configuration, which the agent can't change; name the files to restore, or ask the user`);
  }
  async #toRestore(w: GitWorkFiles, paths: readonly string[], undo: Undo | null): Promise<Selection> {
    const limits: RestoreLimits = undo ?? { maxFiles: Infinity, maxBytes: Infinity, changedSince: () => false };
    // It may read the file.
    const changedSince = (f: string): boolean | Promise<boolean> => { Cancel.check("git restore"); return limits.changedSince(f); };
    const s = await w.toRestore(paths, { maxFiles: limits.maxFiles, maxBytes: limits.maxBytes, changedSince }), turn = pacer();
    for (const f of s.files) {
      await turn();
      // Hidden files aren't among them.
      if (Spelling.inAnyProjectFolder(f)) no(configMessage("restoring " + paths.join(" "), f, "restore it"));
    }
    return s;
  }
  /** Spec 227: restores or unstages the files the request covers, except hidden ones, each by its own name. Before files on disk change, `undo` saves them. */
  async #restore(
    g: GitRuns, paths: readonly string[], staged: boolean, hidden: HidesPath | null, undo: Undo | null, t: number, closing: GitClosing, agrees: Agrees,
  ): Promise<ProcessResult> {
    const w = await this.#workFiles(g, "restore", hidden, t);
    // A file whose deletion is staged is known too.
    const known = staged && inTime(await g.query(t, "rev-parse", "--verify", "--quiet", "HEAD"), LOOKING_AT_HEAD).exitCode === 0 ? ["--with-tree=HEAD"] : [];
    const refused = await w.check(["ls-files", "--error-unmatch", ...known, "--", ...paths], "Nothing was restored.\n");
    if (refused) return refused;
    if (staged) {
      // git reset of paths is restore --staged without its check that each path is still there, which fails where a file and a folder of one name take
      // each other's place. It moves no branch and touches no file on disk.
      const u = await w.toUnstage(paths);
      await agrees(await this.#files(true, u, null));
      return this.#changed(g, u, [[["reset", "-q", "--"], u.files]], DONE, "unstaged", "unstage", t, closing, hidden, await g.gitOnly());
    }
    const s = await this.#toRestore(w, paths, undo);
    await agrees(await this.#files(false, s, undo));
    const links = new Set(s.links), kept = s.files.filter(f => !links.has(f));
    const saved = undo !== null && kept.length > 0;
    const settle = async (end: Promise<void> | null): Promise<void> => {
      if (saved) closing.restored(await undo.settle?.(end) ?? -1, kept.length, s.links.length + s.tooBig.length);
    };
    if (saved) await undo.save(kept);
    let r: ProcessResult;
    try { r = await this.#changed(g, s, [[["restore", "--"], s.files]], DONE, "restored", "restore", t, closing, hidden); }
    catch (e) {
      // Why the restore ended counts, above all that the user stopped it.
      await settle(closing.begun ? endAfter(e) : null).catch((x: unknown) => { (e as Error).cause ??= x; });
      throw e;
    }
    await settle(null);
    return s.tooBig.length === 0 ? r : suffixed(r,
      `/undo can't bring back ${names(s.tooBig)}: over ${Math.floor(undo!.maxBytes / 2 ** 20)} MB, so it wasn't saved.\n`);
  }

  /** With the end of `full` as the output, in whole lines, and no more of it than a run of git gives. */
  #cut(r: ProcessResult): ProcessResult {
    const from = r.full.length - this.#runner.outputChars, line = r.full.indexOf("\n", from - 1) + 1;
    return from <= 0 ? r : { ...r, output: r.full.slice(line === 0 || line === r.full.length ? from : line), truncated: true };
  }
  /** Runs git commands with the files each gets, after `first`, whose exit code stands when they succeed, then says what was left out. */
  async #changed(
    g: GitRuns, s: Selection, steps: readonly (readonly [command: readonly string[], files: readonly string[]])[], first: ProcessResult, done: string,
      user: string, t: number, closing: GitClosing, hidden: HidesPath | null, given: Grants = LOCAL,
  ): Promise<ProcessResult> {
    // All commands that change files on disk share one time, however many the files need.
    const step = g.stepTime(t), t0 = performance.now();
    let all = this.#cut(first), before = 0, deadline = 0;
    const ran = (args: readonly string[]): Promise<ProcessResult> => {
      if (done !== "restored") return g.local(args, t, given, t, closing);
      if (before === 0) {
        deadline = performance.now() + step;
        return g.changeFiles(args, t, closing);
      }
      // Files are changed already, so the lookup has this time too.
      const left = Math.floor(deadline - performance.now());
      if (left <= 0) throw OutOfTime.while(step, "changing files");
      return g.local(args, left, LOCAL, left, closing);
    };
    for (const [command, files] of steps) for (const group of groups(files)) {
      closing.changesFiles(done);
      let r: ProcessResult;
      try { r = await ran([...NAMES_AS_LISTED, ...command, ...group]); }
      catch (e) {
        if (before === 0 || !(e instanceof OperationException)) throw e;
        // The groups before this one are done. In JHarness's own words, as when the settings changed since, nothing has to be left out.
        if (e.constructor === OperationException) return suffixed(all, `${e.message}.\n${firstWere(before, done)}`, 1);
        if (e instanceof GitSaid) throw e.followedBy(`. ${firstWere(before, done)}${all.output}`.trimEnd());
        if (!(e instanceof OutOfTime)) throw e;
        r = refusedWith(-1, "", { timedOut: true, durationMs: 0 });
      }
      // Its files were shown; why it failed can name another.
      if (hidden !== null && r.exitCode !== 0 && !P.isBlank(r.full)) r = await this.#filter(g, done === "staged" ? "add" : "restore", hidden, left(step, t0)).withoutHiddenNames(r);
      all = this.#cut(prefixed(r, all.full));
      if (r.exitCode !== 0) return before === 0 || r.timedOut || killed(r) ? all : suffixed(all, firstWere(before, done));
      before += group.length;
      closing.did(group.length);
    }
    if (first.exitCode !== 0)
      all = suffixed({ ...all, exitCode: first.exitCode, unlisted: [] }, before === 0 ? `Nothing was ${done}.\n`
        : `The other ${count(before, "file")}${before === 1 ? " was " : " were "}${done}.\n`);
    return suffixed(all, leftOut(s, done, user));
  }

  /** Spec 227: a commit takes what is staged, the user's own hidden files too, and then says how many of those it holds. */
  async #commit(
    g: GitRuns, args: readonly string[], message: string, hidden: HidesPath | null, t: number, closing: GitClosing, agrees: Agrees | null,
  ): Promise<ProcessResult> {
    // Only what HEAD was before tells whether a commit that ran out of time was made.
    closing.commitsOn(await this.#headBefore(g), message);
    const t0 = performance.now(), all = agrees && await this.#staged(g, hidden), index = await g.index();
    // The index last, as git takes it as it is when it starts.
    await agrees?.({ text: stagedText(all), terms: index.digest });
    const nested = (await g.here(index.links)).length > 0;
    // Without anything staged git prints a status, for which it looks into other repositories; it isn't asked then. A merge may be committed as it is.
    const none = nested && await g.objectOf("MERGE_HEAD") === null && (all ?? await this.#filter(g, "commit", NOTHING_HIDDEN, t).count(STAGED))?.all === 0;
    const r = none ? refusedWith(1, "", { timedOut: false, durationMs: 0 }) : await g.local(args, t, await g.gitOnly(), t, closing, true);
    if (hidden === null && !none) return r;
    const made = r.exitCode === 0 || (r.timedOut || killed(r)) && await closing.committed();
    if (!made && r.exitCode !== 1) return r;
    if (!made) {
      const f = this.#filter(g, "commit", hidden ?? NOTHING_HIDDEN, t, await g.filtersOff(t)), staged = await f.count(STAGED);
      // Where git wasn't started it gives no reason. It was for want of anything staged, which isn't so any more.
      if (staged === null || staged.all > 0)
        return none ? suffixed(r, `What is staged ${staged === null ? "couldn't be listed" : "changed while JHarness looked at it"}, so nothing was committed; run it again.\n`) : r;
      // git then prints a status for people to read; the agent gets the one that is read entry by entry.
      const said = "Nothing is staged, so nothing was committed.\n", s = await f.status(STATUS);
      return { ...s, exitCode: r.exitCode, output: said + s.output, full: said + s.full, timedOut: false, durationMs: r.durationMs };
    }
    let n: Awaited<ReturnType<GitOutputFilter["count"]>>;
    try { n = await this.#filter(g, "commit", hidden!, left(t, t0)).count(COMMITTED); }
    catch (e) {
      if (!(e instanceof OperationException)) throw e;
      n = null; // out of time, but the commit is made
    }
    if (n === null) return suffixed(r, `This commit's files couldn't all be listed, so it may hold files ${HIDDEN}. Tell the user before anything is pushed.\n`);
    return n.hidden === 0 ? r : suffixed(r, `${count(n.hidden, "file")} in this commit ${n.hidden === 1 ? "is" : "are"} ${HIDDEN} (the deny list, or a credential file):`
      + " already staged, not by api.git, which can't. Tell the user before anything is pushed.\n");
  }

  /** HEAD before a commit; null when git fails for its own reasons, which the commit then gives. */
  async #headBefore(g: GitRuns): Promise<Head | null> {
    const r = inTime(await g.asked("rev-parse", "--verify", "--quiet", "HEAD^{commit}"), LOOKING_AT_HEAD);
    return r.exitCode === 0 ? { ref: null, commit: P.strip(r.full) } : saidNo(r) ? { ref: null, commit: null } : null;
  }

  // ---- Network ----

  /**
   * Spec 114: pull is a fetch, a check that the fetched commit leaves .jharness/ as it is, then a fast-forward merge; a pull that would change project
   * configuration is the user's.
   */
  async #pull(plan: Plan, hidden: HidesPath | null, t: number, closing: GitClosing): Promise<ProcessResult> {
    const f = await this.#network(plan, t, () => closing.fetches());
    if (f.exitCode !== 0) return f;
    const g = plan.runs, none = await g.checkFolder(hidden);
    if (none) answered(none);
    const to = await this.#fetchedToMerge(g);
    const switcher = this.#switcher(g, hidden);
    await switcher.refuseConfigChange(to, "pulling from " + plan.remote!, "pull");
    const empty = await g.commitOf("HEAD") === null ? await g.headRef() : null;
    closing.movesTo(to, empty !== null);
    // On a branch without a commit git's merge writes over ignored files whatever it is told; switch doesn't. And -c refuses when the branch got a
    // commit meanwhile.
    if (empty?.startsWith("refs/heads/")) return switcher.first(empty.slice("refs/heads/".length), to, t, closing);
    // The commit that was checked, not FETCH_HEAD, which can name several.
    return g.changeFiles([...FAST_FORWARD, to], t, closing);
  }
  /**
   * The one commit the last fetch marked to merge, as git's merge reads it. A fetch without a ref brings every branch and marks those the current
   * branch names as its upstream: none, or more than one, is refused.
   */
  async #fetchedToMerge(g: GitRuns): Promise<string> {
    const at = P.strip(answered(await g.asked("rev-parse", "--git-path", "FETCH_HEAD")).full);
    let merge: Set<string>;
    try { merge = await toMerge(P.resolve(this.#workspace.root, at)); }
    catch { merge = new Set(); }
    return (merge.size === 1 ? await g.commitOf([...merge][0]!) : null)
      ?? no("git can't tell which one branch to pull into this one (it has no upstream, or several), so nothing was changed; name the branch to pull in \"ref\"");
  }

  /**
   * The remote's URL as git will use it (after insteadOf), whatever it is. One that only an old .git/remotes or .git/branches file names is refused, as what
   * that says shows in no listing.
   */
  async #urlOf(remote: string, push: boolean, t: number, op: string): Promise<string> {
    const g = this.#runs(op);
    const r = inTime(await g.query(t, "remote", "get-url", ...push ? ["--push", "--all"] : [], remote), `looking up the remote "${remote}"`);
    if (r.exitCode !== 0) throw new GitSaid(`no remote named "${remote}" (`, r.exitCode, r.output, r.truncated, ")");
    if (ofRemote(await g.settings(t), remote,
      "url").length === 0) no(`remote "${remote}" has no URL in git's configuration; the user sets it with git remote add ${remote} URL`);
    const urls = P.strip(r.full).split("\n");
    // git pushes to each of them, and one question names one.
    if (urls.length === 1) return urls[0]!;
    throw new SaysWhere(`remote "${remote}" has ${urls.length} URLs to push to (`, urls, "); git push sends to one."
      + ` The user leaves one remote.${remote}.pushurl (or url) in .git/config, and adds a remote for each other`);
  }
  /** The remote's URL, which must be HTTPS (AC-03). */
  async remoteUrl(remote: string, push: boolean, t: number, op = push ? "push" : "fetch"): Promise<string> {
    const url = await this.#urlOf(remote, push, t, op);
    if (!isHttps(url)) throw new SaysWhere(`remote "${remote}" is `, [url], "; git network operations use https:// remotes only");
    // Spec 134: a user name or password in the URL is a credential JHarness neither knows nor redacts; tokens come from git.credentials.
    const at = url.indexOf("@"), slash = url.indexOf("/", 8);
    if (at >= 0 && (slash < 0 || at < slash))
      no(`remote "${remote}"'s URL has a user name or password in it; JHarness sends only tokens mapped in git.credentials. The user removes it with git remote set-url ${remote} ${withoutUserInfo(url)}`);
    return url;
  }

  /**
   * GIT_CONFIG_* entries for a network operation (AC-05, AC-06): the proxy with its credentials, Basic proxy auth, and at most one extraHeader: the most
   * specific key's token, scoped to the remote's URL (spec 134), so that git sends it only to this URL and below it. What NETWORK sets for every URL is set for
   * this one too, as http.URL.KEY wins over http.KEY and the longest URL over the others; and what a remote's own settings would choose. The repository's are
   * refused before (gitconfig.ts); these hold if it changes then.
   */
  networkConfig(route: ProxyRoute, url: string, { remote = null, ownVerify = false }: { remote?: string | null; ownVerify?: boolean } = {}): (readonly [string, string])[] {
    const auth = this.#authorization(url), via = [["proxy", `http://${route.user}:${route.password}@127.0.0.1:${route.port}`], ["proxyAuthMethod", "basic"]] as const;
    const under = (section: string, entries: readonly (readonly [string, string])[]): (readonly [string, string])[] =>
      entries.map(([k, v]) => [`${section}.${k}`, v]);
    return [
      ...under("http", via), ...auth === null ? [] : [[`http.${url}.extraHeader`, "Authorization: " + auth] as const], ...this.#o.extraConfig ?? [],
      ...under("http." + url, [...via, ["followRedirects", "false"], ["cookieFile", ""], ["saveCookies", "false"], ...ownVerify ? []
        : [["sslVerify", "true"] as const]]),
      ...remote === null ? [] : under("remote." + remote, [...via, ["mirror", "false"]]),
    ];
  }
  /**
   * Spec 173: the header's value that the URL's git host takes (Basic x-access-token, Bitbucket Cloud's x-token-auth, Data Center's Bearer), or null without a
   * token.
   */
  #authorization(url: string): string | null {
    const token = this.tokenFor(url);
    return token === null ? null : this.#o.forges.get(this.gitTarget(url).host)?.gitAuthorization(token) ?? "Basic " + basic(token);
  }
  /** Spec 134: the token of the most specific key that covers the URL, or null. */
  tokenFor(url: string): string | null { return best(this.#tokens, this.gitTarget(url))?.[1] ?? null; }
  /**
   * Spec 134: the git.credentials target of an https URL. Spec 173: on a host with an adapter, the repository that adapter finds in the URL, so
   * Bitbucket Data Center's https://HOST/scm/PROJECT/REPO.git is HOST/PROJECT/REPO for git as for its pull requests; anything the adapter doesn't take
   * falls back to the URL's own path.
   */
  gitTarget(url: string): Target {
    let u: Uri.Uri;
    // One that can't be parsed is refused rather than guessed at.
    try { u = Uri.read(url); }
    catch (e) { if (e instanceof Uri.UriError) return no(`the remote's URL isn't a valid URL (${e.message})`); throw e; }
    const t = targetOf(url), f = this.#o.forges.get(t.host);
    // Spec 134: a path that isn't plain names matches host keys only. The adapter reads only a plain one, and on Data Center one whose only other part
    // is a leading ~USER owner.
    if (f === undefined || t.owner === null && !(f.kind === "bitbucket-datacenter" && u.path.startsWith("/scm/~")
      && targetOf(url.replace("/scm/~", "/scm/")).owner !== null)) return t;
    try { return target(find(this.#o.forges, parseRemote(url)).repo); }
    catch (e) { if (e instanceof RangeError) return t; throw e; }
  }

  /** Checks a network operation against the repository's own configuration, and settles what it does: the URL, and the refs a push sends. */
  async #plan(req: Fields, args: readonly string[], t: number, hidden: HidesPath | null): Promise<Plan> {
    const op = Request.op(req);
    this.#refuseOffline(op);
    if (op === "clone") {
      const url = args.at(-2)!, text = `git clone ${url} into ${args.at(-1)}`;
      return { op, runs: this.#runs(op), remote: null, url, args, text, terms: text, ownVerify: true, alias: "", settings: [], track: null };
    }
    const g = this.#runs(op), remote = Request.remote(req), all = await g.settings(t);
    const bad = refused(all, await this.#known(op)), ownVerify = all.some(s => !s.own && s.section === "http" && s.name === "sslverify");
    if (bad.length > 0) no(`the repository's own config sets ${bad.join(", ")}, which git network operations don't allow; remove it from .git/config`);
    const url = await this.remoteUrl(remote, op === "push", t, op);
    const values = await g.values(t);
    checkRemote(values, remote);
    const none = await g.checkFolder(hidden);
    if (none) answered(none);
    await g.refuseLinkedBranches(remote);
    /**
     * git reads the configuration again, which may be another by then. So it gets a remote that only this run knows, by a name nobody can have written settings
     * for: with the URL that was checked, which insteadOf can't change as the longest prefix wins, and the fetch lines that were checked.
     */
    const alias = "jharness-" + randomBytes(16).toString("hex"), at = alias + "://url", head = await g.headRef().catch(e => {
      if (e instanceof OperationException && !(e instanceof OutOfTime)) return null;
      throw e;
    });
    const current = head?.startsWith(HEADS) ? head.slice(HEADS.length) : null,
      upstream = values.findLast(s => s.section === "branch" && s.sub === current && s.name === "remote")?.value;
    const given = typeof req["ref"] === "string" ? req["ref"] : null, planned = {
      op, runs: g, remote, url, ownVerify, alias, track: null, settings: [
        [`remote.${alias}.url`, at], [`url.${url}.insteadOf`, at], [`url.${url}.pushInsteadOf`, at], ...copied(values, remote, alias),
        // Newer gits would make a refs/remotes/ALIAS/HEAD.
        [`remote.${alias}.followRemoteHEAD`, "never"],
        // For the branch that a pull without a ref merges.
        ...current !== null && upstream === remote ? [[`branch.${current}.remote`, alias] as const] : [],
      ] as const,
    };
    if (op !== "push") {
      const text = `git ${op} ${remote}${given === null ? "" : " " + given} → ${url}`, prune = Request.bool(req, "prune") ? ["--prune"] : [];
      const args = ["fetch", "--no-recurse-submodules", "--no-prune-tags", ...prune, alias, ...given === null ? [] : [given]];
      return { ...planned, text, terms: `${text} ${g.where}`, args };
    }
    const ref = await this.#pushed(g, given),
      text = `git push ${remote} ${ref.startsWith(TAGS) ? "tag " + ref.slice(TAGS.length) : ref.slice(HEADS.length)} → ${url}`;
    return {
      ...planned, text, terms: `${text} ${ref} ${await g.objectOf(ref)} ${g.where}`, track: Request.bool(req, "setUpstream") && ref.startsWith(HEADS)
        ? ref.slice(HEADS.length) : null,
      // A whole refspec made here: neither remote.NAME.push nor push.default chooses, and only a '+' in it would force.
      args: ["push", "--no-verify", "--no-follow-tags", "--recurse-submodules=no", alias, `${ref}:${ref}`],
    };
  }
  /** What push --set-upstream does, which would write the name that only that run knew. */
  async #tracked(g: GitRuns, branch: string, remote: string, t: number): Promise<string> {
    const may = await g.gitOnly(), r = await g.local(["branch", `--set-upstream-to=${remote}/${branch}`, branch], t, may);
    if (r.exitCode === 0) return r.full;
    // The remote's fetch lines don't bring this branch, so there is nothing here to track yet.
    for (const [k, v] of [["remote", remote], ["merge", HEADS + branch]] as const) {
      const set = await g.local(["config", "--local", "--replace-all", `branch.${branch}.${k}`, v], t, may);
      if (set.timedOut) no("git ran out of time");
      if (set.exitCode !== 0) throw new GitSaid("", set.exitCode, set.output, set.truncated);
    }
    return `branch '${branch}' set up to track '${remote}/${branch}'.\n`;
  }
  /** The branch or tag a push sends, by its full name: the one named, a branch before a tag, or the current branch. */
  async #pushed(g: GitRuns, given: string | null): Promise<string> {
    if (given === null || given === "HEAD") {
      const head = await g.headRef();
      return head?.startsWith(HEADS) ? head : no("no current branch to push; name the branch or tag in \"ref\"");
    }
    const names = [HEADS, TAGS].some(p => given.startsWith(p)) ? [given]
      : [HEADS + given, TAGS + given, ...[HEADS, TAGS].some(p => ("refs/" + given).startsWith(p)) ? ["refs/" + given] : []];
    for (const ref of names) if (await g.objectOf(ref) !== null) return ref;
    return no(`there is no branch or tag ${given} here to push`);
  }
  /** Without an answer the list in gitconfig.ts stands alone, for this call. */
  async #known(op: string): Promise<ReadonlySet<string>> {
    if (this.#reads !== null) return this.#reads;
    const r = await this.#runs(op).asked("help", "-c");
    return r.exitCode === 0 && !r.timedOut ? this.#reads = known(r.full) : known("");
  }

  /**
   * Spec 271: git makes the clone in a folder of its own, and JHarness puts what came of it in its place, however git ended. One without a commit that didn't
   * end well stays away from the workspace: git wasn't done with it.
   */
  async #clone(plan: Plan, req: Fields, t: number, closing: GitClosing, mayPlace: () => void): Promise<ProcessResult> {
    const as = plan.args.at(-1)!, { root } = this.#workspace, place = P.resolve(root, as);
    const own = await CloneFolder.make(this.#runner.sandbox.policy, place), made = P.resolve(own.path, as);
    closing.clones(place, as);
    const runs = (most?: number): GitRuns => this.#runs("clone", most, { root: own.path }, { ...LOCAL, noWorkspace: true, own: own.all });
    /** Whether it could, when there was something to put there. */
    const put = async (done: boolean, g: GitRuns, ms: number): Promise<boolean> => {
      if (!F.isRealDirectory(made)) return true;
      const got = done ? null : await g.cloneIn(made);
      if (got === "unfinished" || got === "no commit") return true;
      try {
        // What may be written and where that leads was asked when the call began, which may be long ago.
        mayPlace();
        if (this.cloneTarget(req) !== as) no(as + " leads elsewhere by now");
        for (const [k, v] of ofDisk(own.disks)) await g.sets(made, k, v);
        await CloneFolder.put(made, root, as, ms);
      } catch (e) {
        if (!(e instanceof OperationException || e instanceof PathError)) throw e;
        closing.notPlaced(e.message);
        return false;
      }
      closing.placed(got);
      return true;
    };
    let still = null as Promise<void> | null, named = (words: string): string => words;
    try {
      let r: ProcessResult;
      const { settingsFiles = [".config/git/config", ".gitconfig"].map(f => P.resolve(userHome(), f)) } = this.#o;
      const g = runs(), settings = await turned(g.apart("clone", g.checkTime, []), settingsFiles, own.path, root, place, own.settings);
      if (settings !== null) named = settings.named;
      const file = settings?.file ?? (this.#o.settingsFiles?.length === 1 ? this.#o.settingsFiles[0] : undefined);
      const args = [...own.disks?.there.links === false ? ["-c", "core.symlinks=false"] : [], ...plan.args];
      try { r = await this.#network({ ...plan, runs: g, args, ...file !== undefined && { env: { GIT_CONFIG_GLOBAL: file } } }, t, () => closing.begins()); }
      catch (e) {
        still = endAfter(e);
        // For who stopped it, what there is counts, as after any other end.
        if (still === null) await Cancel.aside(() => put(false, runs(AFTER_A_STOP), AFTER_A_STOP));
        throw e;
      }
      const there = (x: string): string => named(x).replaceAll(own.path, root);
      const collided = own.disks?.here.oneCase === true && !own.disks.there.oneCase && r.full.includes("the following paths have collided");
      if (collided) closing.notPlaced("it has names that differ by case alone, and ~/.jharness is on a disk where they are one");
      const could = !collided && await put(r.exitCode === 0, g, g.stepTime(t));
      // What git said of a clone that is gone helps nobody, and its files aren't there any more to tell which words name a hidden one.
      if (!could) return { ...r, output: "", full: "", truncated: false, fullTruncated: false, exitCode: r.exitCode || 1 };
      return { ...r, output: there(r.output), full: there(r.full) };
    } finally {
      // What can't be removed now goes when a later session starts.
      if (still === null) await own.close(); else void still.then(() => own.close()).catch(() => {});
    }
  }

  /** @param begins called right after git has gone to the remote */
  async #network(plan: Plan, t: number, begins: () => void, req: Fields = {}, hidden: HidesPath | null = null): Promise<ProcessResult> {
    const { op, url, remote, alias } = plan;
    this.#runner.sandbox.mustRun("git");
    const route = this.#runner.sandbox.route() ?? no(`git ${op} needs the egress proxy, and this session has none`), g = plan.runs;
    const filters = op === "clone" ? [] : await g.filtersOff(t),
      config = [...this.networkConfig(route, url, { remote: remote && alias, ownVerify: plan.ownVerify }), ...plan.settings], auth = this.#authorization(url);
    const env = {
      ...op === "clone" ? ENV : g.env, ...plan.env, GIT_ASKPASS: "", GIT_ALLOW_PROTOCOL: "https", ...remote === null || op === "push" ? {}
        : { GIT_REFLOG_ACTION: plan.args.filter(a => a !== "--no-prune-tags").join(" ").replace(alias, remote) },
      GIT_CONFIG_COUNT: String(config.length),
      ...Object.fromEntries(config.flatMap(([k, v], i) => [["GIT_CONFIG_KEY_" + i, k], ["GIT_CONFIG_VALUE_" + i, v]])),
    };
    const secrets = [...this.#tokens.flatMap(([, tok]) => [tok, basic(tok)]), ...auth === null ? [] : [auth.slice(auth.indexOf(" ") + 1)]];
    // Seatbelt now and then refuses the first connect to the proxy port with EPERM (about 3% of runs on macOS 14). Nothing reached the proxy then, so
    // the run is safe to repeat.
    const refused = `Failed to connect to 127.0.0.1 port ${route.port} `;
    // A clone writes in its folder alone, the others in git's own.
    const may = { ...remote === null ? g.given : await g.gitOnly(), network: true };
    const r = await this.#runner.retryingProxyRefusals(this.#git.name, t, r => r.full.includes(refused) || proxyRefused(r.full, route.port),
      left => g.reaches([...HARDENING, ...NETWORK, ...filters, ...plan.args], left, { env, grants: may, secrets, onStart: begins }));
    if (remote === null) return r;
    const named = (x: string): string => x.replaceAll(alias + "://url", url).replaceAll(alias, remote),
      done = { ...r, output: named(r.output), full: named(r.full) };
    return plan.track !== null && r.exitCode === 0 ? suffixed(done, await this.#telling(req, hidden, () => this.#tracked(g, plan.track!, remote, t)).catch(e => {
        // Whatever becomes of this, the push is done.
        if (e instanceof OperationException) return `The push is done, but its upstream couldn't be set: ${e.message}\n`;
        throw e;
      })) : done;
  }

  // ---- Questions ----

  /**
   * One line for the approval prompt (AC-07): the remote's URL for fetch, pull and push, such as `git push origin main → https://github.com/a/b.git`,
   * which also checks it is HTTPS. Spec 227: add, restore and commit also say what they act on: the paths or the message, how many files, the names of
   * the files a restore changes, and how many files `hidden` hides.
   */
  async summary(req: Fields, hidden: HidesPath | null = null, undo: Undo | null = null): Promise<string> { return (await this.question(req, hidden, undo)).text; }
  /** The same with what it stands for; give it back to `run`. */
  question(req: Fields, hidden: HidesPath | null = null, undo: Undo | null = null): Promise<Question> {
    return this.#telling(req, hidden, () => this.#asks(req, hidden, undo));
  }
  async #asks(req: Fields, hidden: HidesPath | null, undo: Undo | null): Promise<Question> {
    const a = await this.#args(req);
    if (Request.network(req)) { const { text, terms } = await this.#plan(req, a, this.timeout(req), hidden); return { text, terms }; }
    const op = Request.op(req), g = this.#runs(op);
    const none = WRITES.includes(op) ? await g.checkFolder(hidden) : null;
    if (none) {
      if (op === "switch" && Request.bool(req, "update")) answered(none);
      if (op === "add" || op === "restore") await g.filtersOff(g.checkTime);
      return this.#whole(g, req, a, NO_FILES, null);
    }
    const ff = op === "switch" && Request.bool(req, "update") ? await this.#switcher(g, hidden).fastForward(a.at(-1)!) : null;
    return this.#whole(g, req, a, await this.#acts(g, req, a, hidden, undo), ff);
  }
  /** @param g its look at git's folder says which repository the question is about */
  async #whole(g: GitRuns, req: Fields, a: readonly string[], acts: Question, ff: FastForward | null): Promise<Question> {
    const text = await this.#question(req, a, ff, acts.text);
    return { text, terms: `${text} ${acts.terms}${ff === null ? "" : ` ${ff.from} ${ff.to}`} ${g.where}` };
  }
  async #question(req: Fields, a: readonly string[], ff: FastForward | null, acts: string): Promise<string> {
    const op = Request.op(req);
    switch (op) {
      case "add": case "restore":
        return `git ${op}${Request.bool(req, "staged") ? " --staged" : ""} ${shownArguments(Request.pathsOf(a))}${acts}`;
      case "commit": return `git commit "${clean(P.strip(req["message"] as string), MESSAGE_SHOWN)}"${acts}`;
      case "switch": {
        const b = a.at(-1)!;
        return `git switch ${Request.bool(req, "create") ? "-c " : ""}${b}${ff === null ? "" : ff.moves ? ` (fast-forward to ${ff.upstream}: ${ff.counted})` : ` (already at ${ff.upstream})`}`;
      }
      case "pr": return pullRequestText(await this.#pullRequest(req));
      case "prList": case "prView": return pullTargetText(await this.#pullTarget(req));
      default: return "git " + op;
    }
  }
  /** Spec 227: what an add, restore or commit acts on, in brackets; empty when git can't list it (the run then says why). */
  async #acts(g: GitRuns, req: Fields, a: readonly string[], hidden: HidesPath | null, undo: Undo | null): Promise<Question> {
    const op = Request.op(req), paths = Request.pathsOf(a), staged = Request.bool(req, "staged");
    if (!["add", "restore", "commit"].includes(op)) return NO_FILES;
    try {
      if (op === "commit") {
        const text = stagedText(await this.#staged(g, hidden));
        return { text, terms: (await g.index()).digest };
      }
      // What the user is asked doesn't get shorter with the call's own timeoutMs.
      const w = await this.#workFiles(g, op, hidden, g.checkTime);
      if (op === "add") {
        const add = await w.toAdd(paths);
        return add.refused ? NO_FILES : await this.#files(true, add.files, null);
      }
      return await this.#files(staged, staged ? await w.toUnstage(paths) : await this.#toRestore(w, paths, undo), undo);
    } catch (e) { if (e instanceof Unlisted) return NO_FILES; throw e; }
  }
  /** The files the next commit changes, in as much time as a check gets. */
  #staged(g: GitRuns, hidden: HidesPath | null): ReturnType<GitOutputFilter["count"]> {
    return this.#filter(g, "commit", hidden ?? NOTHING_HIDDEN, g.checkTime).count(STAGED);
  }
  /** @param index whether only the index changes, and no file on disk */
  async #files(index: boolean, s: Selection, undo: Undo | null): Promise<Question> {
    const n = s.files.length, h = s.hidden.size, c = s.changed.length;
    // Every name, as the text has some; and of what is thrown away, which state of it.
    const terms = await inSlices(digest(s.files, index ? null : this.#workspace.root));
    const text = " (" + (index ? count(n, "file") : n === 0 ? "no changes to discard" : `discards the changes in ${count(n, "file")}: ${names(s.files)}`)
      + (h === 0 ? "" : `; ${h}${h === 1 ? " hidden file is left out" : " hidden files are left out"}`)
      + (c === 0 ? "" : `; ${count(c, "file")} also changed by someone else in this turn ${c === 1 ? "is left as it is" : "are left as they are"}`)
      + (s.tooBig.length === 0 ? "" : `; /undo can't bring back ${names(s.tooBig)}: over ${Math.floor(undo!.maxBytes / 2 ** 20)} MB`) + ")";
    return { text, terms };
  }

  // ---- Pull requests ----

  /**
   * Spec 172: the adapter and repository of a remote's push URL. An https remote is checked as for push; an ssh or scp-like one is read too, as no git runs
   * over it here: only the host and path are used.
   */
  async #repository(remote: string, t: number, op: string): Promise<{ forge: Forge; repo: ForgeRepo }> {
    const url = await this.#urlOf(remote, true, t, op), raw = isHttps(url) ? await this.remoteUrl(remote, true, t, op) : url;
    try { return find(this.#o.forges, parseRemote(raw)); }
    catch (e) { throw e instanceof RangeError ? new SaysWhere(`remote "${remote}" is `, [raw], "; " + e.message) : e; }
  }
  /** Spec 200: checks a prList or prView request and finds its repository. No token is needed: without one the read goes without it. */
  pullTarget(req: Fields, hidden: HidesPath | null = null): Promise<PullTarget> { return this.#telling(req, hidden, () => this.#pullTarget(req)); }
  async #pullTarget(req: Fields): Promise<PullTarget> {
    if (!Request.pullRead(req)) throw new RangeError("not a pull request read");
    const op = Request.op(req) as PullTarget["op"];
    this.args(req);
    this.#refuseOffline(op);
    const list = op === "prList";
    const at = await this.#repository(Request.remote(req), this.timeout(req), op);
    return { op, ...at, max: list ? Request.listMax(req) : 0, number: list ? 0 : Request.number(req) };
  }
  /** Spec 114: checks a pr request and finds its repository and head branch, by default the current one. */
  pullRequest(req: Fields, hidden: HidesPath | null = null): Promise<PullRequest> { return this.#telling(req, hidden, () => this.#pullRequest(req)); }
  async #pullRequest(req: Fields): Promise<PullRequest> {
    if (Request.op(req) !== "pr") throw new RangeError("not a pr request");
    this.args(req);
    this.#refuseOffline("pr");
    const t = this.timeout(req), { forge, repo } = await this.#repository(Request.remote(req), t, "pr"), draft = Request.bool(req, "draft");
    if (draft && forge.noDrafts !== null) no(forge.noDrafts);
    // Spec 172: always the git host's key, whatever host the adapter's API is on.
    if (this.token(repo) === null) no(setup(`opening a ${forge.noun} on ${fullName(repo)} needs a ${forge.product} token`, target(repo), forge.tokenNeeds));
    let head = Request.branch(req, "head");
    if (head === null) {
      const r = inTime(await this.#runs("pr").query(t, "rev-parse", "--abbrev-ref", "HEAD"), "looking up the current branch");
      head = P.strip(r.full);
      if (r.exitCode !== 0 || head === "HEAD" || !Request.REF.test(head)) no("no current branch to open a pull request from; pass \"head\" or switch to a branch");
    }
    const base = Request.neededBranch(req, "base");
    if (head === base) no(`"head" and "base" are both ${base}; push the work to another branch first`);
    return { title: Request.title(req), body: Request.body(req), base, head, draft, forge, repo };
  }

  // ---- Tokens ----

  /**
   * Spec 134, 172, 200: the token for a repository by its git host's keys (HOST/OWNER/REPO, then HOST/OWNER, then HOST), for its adapter's API only; null
   * without one.
   */
  token(repo: ForgeRepo): string | null { return best(this.#tokens, target(repo))?.[1] ?? null; }
  /** Which secret and key gave a repository's token, for messages; never the token. */
  tokenSource(repo: ForgeRepo): string {
    const e = best(this.#tokens, target(repo));
    return e === null ? "no token" : this.#source(e[0]);
  }
  #source(k: Key): string { return `the token in ${this.#secretNames.get(keyText(k)) ?? "the secret"} (git.credentials key "${keyText(k)}")`; }

  /**
   * Spec 134: for a failed fetch, pull, push or clone whose output says the server wanted credentials or refused them, what the user does about it;
   * null for anything else. Names keys and secret names only, never a token.
   */
  async credentialHint(req: Fields, r: ProcessResult): Promise<CredentialHint | null> {
    const op = Request.op(req);
    if (!Request.network(req) || r.exitCode === 0 || r.timedOut || !AUTH_FAILED.test(r.full)) return null;
    let t: Target;
    try {
      const url = op === "clone" ? Uri.text(Request.cloneUrl(req)) : await this.remoteUrl(Request.remote(req), op === "push", this.timeout(req), op);
      t = this.gitTarget(url);
    }
    catch { return null; }
    const permissions = op === "push" ? "Contents: read and write" : "Contents: read", to = `git ${op} to ${keyText(t)}`;
    // Spec 173: a host with another product's adapter says what that product's token needs.
    const forge = this.#o.forges.get(t.host), other = forge?.kind === "github" ? undefined : forge, chosen = best(this.#tokens, t);
    if (chosen === null) {
      const secret = suggestedSecret(t.host);
      return {
        op, target: keyText(t), key: null, secret: null, refused: false,
        message: setup(`${to} needs a ${other ? other.product + " " : ""}token`, t, other?.tokenNeeds
          ?? `A fine-grained GitHub token needs ${permissions} (and Pull requests: read and write to open pull requests) on the repository.`),
        notice: `${to} needs a token: add "git": {"credentials": {"${keysFor(t)[0]}": "${secret}"}} to ~/.jharness/settings.json, put ${secret} in ~/.jharness/secrets (0600) or the environment, and restart JHarness`,
      };
    }
    const key = keyText(chosen[0]), secret = this.#secretNames.get(key) ?? null, where = secret ?? "the secret";
    return {
      op, target: keyText(t), key, secret, refused: true,
      message: `${to} was refused with ${this.#source(chosen[0])}: it may have expired or been revoked, or not cover this repository. ${
        other?.tokenNeeds ?? `A fine-grained GitHub token needs ${permissions} on the repository.`} The user (not the agent) puts a new token in ${where} in ~/.jharness/secrets (mode 0600) or the environment,`
        + ` or maps a key for ${keyText(t)} in ~/.jharness/settings.json, then restarts JHarness, which reads settings and secrets only at start.`,
      notice: `${to} was refused with the token in ${where} (key "${key}"): check it hasn't expired and has ${other?.permissions ?? permissions}; after changing it, restart JHarness`,
    };
  }
}

const stagedText = (n: Awaited<ReturnType<GitOutputFilter["count"]>>): string =>
  n === null || n.all === 0 ? "" : ` (${count(n.all, "file")}${n.hidden === 0 ? "" : `, ${n.hidden} of them ${HIDDEN}`})`;

/** One text for a list of files, with each one's size, time and number on the disk below `root` when that counts. */
function* digest(files: readonly string[], root: string | null): Generator<void, string> {
  const h = new Bun.CryptoHasher("sha256");
  for (const f of files) {
    yield;
    h.update(f + "\0");
    if (root === null) continue;
    const s = lstatSync(P.resolve(root, f), { bigint: true, throwIfNoEntry: false });
    h.update(s === undefined ? "gone\0" : `${s.mode} ${s.size} ${s.mtimeNs} ${s.ino}\0`);
  }
  return h.digest("hex");
}

/** The commits that a FETCH_HEAD marks to merge: "HASH<TAB>not-for-merge<TAB>branch 'x' of URL" in each line, the middle part empty for one to merge. */
async function toMerge(file: string): Promise<Set<string>> {
  const found = new Set<string>(), s = lstatSync(file), turn = pacer();
  if (!s.isFile() || s.size > MAX_FETCH_HEAD) return found;
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK), block = Buffer.allocUnsafe(1 << 16);
  try {
    let open = "";
    for (let n = readSync(fd, block); n > 0; n = readSync(fd, block)) {
      const lines = (open + block.toString("latin1", 0, n)).split(/[\r\n]/);
      // The start of a line says it all; a line has no other limit.
      open = lines.pop()!.slice(0, 200);
      for (const l of lines) mark(l);
      await turn();
    }
    mark(open);
  } finally { closeSync(fd); }
  return found;
  function mark(line: string): void {
    const hash = /^([0-9a-f]{40,64})\t\t/.exec(line)?.[1];
    if (hash !== undefined) found.add(hash);
  }
}
