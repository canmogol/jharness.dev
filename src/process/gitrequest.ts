// Typed git requests (D-008, D-039, D-055), such as {"op":"diff","staged":true,"paths":["src"]}: what each operation takes, and the
// arguments it becomes. Free-form arguments are never accepted.
import * as Uri from "../config/uri.ts";
import * as F from "../events/files.ts";
import { isObject, type Fields } from "../events/json.ts";
import * as P from "../events/paths.ts";
import { atOnce } from "../events/slices.ts";
import type { Kind } from "../security/operation.ts";
import type { Workspace } from "../security/workspace.ts";
import { TIMEOUT_FIELD } from "./calltimeout.ts";
import { OperationException } from "./operationexception.ts";
import { MAX_ARGS } from "./runner.ts";

const set = (...names: string[]): readonly string[] => names.flatMap(n => ["-c", n]);
/**
 * Settings that change what git prints, each set to git's own default: colors and columns that would stick to a name, text nobody asked
 * for (a verbose commit prints a diff), prefixes, orders and shapes. What the agent gets, and what GitOutputFilter reads, then doesn't
 * depend on the user's or the repository's configuration. A setting that chooses what is listed, such as status.showUntrackedFiles,
 * stays the user's.
 */
const PRINTED = set(
  "color.ui=false", "color.status=false", "color.diff=false", "color.branch=false", "color.advice=false", "color.push=false", "color.remote=false",
  "color.transport=false", "column.ui=never", "column.status=never", "commit.verbose=0", "status.displayCommentPrefix=false", "status.submoduleSummary=false",
  "status.showStash=false", "status.short=false", "status.branch=false", "status.relativePaths=true", "status.renames=true", "status.aheadBehind=true",
  "core.quotePath=true", "core.abbrev=auto", "diff.noprefix=false", "diff.mnemonicPrefix=false", "diff.srcPrefix=a/", "diff.dstPrefix=b/",
  "diff.relative=false", "diff.orderFile=/dev/null", "diff.renames=true", "diff.context=3", "diff.interHunkContext=0", "diff.colorMoved=no",
  "diff.statGraphWidth=0", "diff.statNameWidth=0", "diff.algorithm=default", "diff.indentHeuristic=true", "diff.suppressBlankEmpty=false",
  "diff.submodule=short", "log.date=default", "log.decorate=false", "log.abbrevCommit=false", "log.showRoot=true", "log.follow=false",
  "log.diffMerges=separate", "i18n.logOutputEncoding=UTF-8", "fetch.output=full");
/** Every event for which git 2.56 may start a hook, from its githooks page. */
export const HOOK_EVENTS = (
  "applypatch-msg commit-msg fsmonitor-watchman p4-changelist p4-post-changelist p4-pre-submit p4-prepare-changelist post-applypatch post-checkout "
  + "post-commit post-index-change post-merge post-receive post-rewrite post-update pre-applypatch pre-auto-gc pre-commit pre-merge-commit pre-push "
  + "pre-rebase pre-receive prepare-commit-msg proc-receive push-to-checkout reference-transaction sendemail-validate update").split(" ");
/**
 * Spec 216: the prefix on every call without --literal-pathspecs, for one that leaves hidden paths out with :(exclude) pathspecs; every
 * path of the request then gets :(literal).
 */
export const HARDENING_MAGIC: readonly string[] = [
  ...PRINTED,
  // No hooks, no fsmonitor, no transports, no pager, no signing or signature checks (they run gpg.program).
  ...set("core.hooksPath=/dev/null", "core.fsmonitor=false", "protocol.allow=never", "protocol.ext.allow=never", "core.pager=cat", "credential.helper=",
    "commit.gpgSign=false", "tag.gpgSign=false", "log.showSignature=false",
    // Spec 193: a fast-forward merge (pull, switch with update) that verifies signatures runs gpg.program; so would a signed push that the
    // server asks for.
    "merge.verifySignatures=false", "push.gpgSign=false",
    // A repository can still ask for a signature check (branch.<name>.mergeOptions, a format with %G, branch.sort=signature); an empty
    // program name makes git run nothing for it.
    "gpg.program=", "gpg.ssh.program=", "gpg.x509.program=",
    // No submodule recursion, no background maintenance.
    "submodule.recurse=false", "gc.auto=0", "maintenance.auto=false",
    // core.hooksPath is for the files in a hooks folder. Gits from 2.54 on also take hooks from the settings, and from 2.55 on have a switch for each event,
    // but none for all: an event that a later git brings stays on. And it is the switch of an event only while no hook has the event's name. So this is for
    // the user's own hooks, which the agent's git doesn't run either. A repository that names one is refused (gitconfig.ts), and looked at again right
    // before git starts.
    ...HOOK_EVENTS.map(e => `hook.${e}.enabled=false`)),
  "--no-pager",
];
/** The prefix on every other call, with literal pathspecs (spec 015). */
export const HARDENING: readonly string[] = [...HARDENING_MAGIC, "--literal-pathspecs"];
/**
 * Added for network operations (AC-03): HTTPS is the only transport, redirects are off (a token must not follow one to another host), and
 * no cookie file is read.
 */
export const NETWORK: readonly string[] = set("protocol.https.allow=always", "protocol.http.allow=never", "protocol.file.allow=never",
  "protocol.git.allow=never",
  "protocol.ssh.allow=never", "protocol.ext.allow=never", "http.followRedirects=false", "http.cookieFile=",
  // A program that lists the refs of an alternate object store: one that lists none. It would run beside the token.
  "core.alternateRefsCommand=true",
  // A server may not name other hosts to fetch from, and a push sends no options and asks for nothing first.
  "transfer.bundleURI=false", "fetch.uriProtocols=", "promisor.acceptFromServer=none", "push.pushOption=", "push.negotiate=false");

export const STATUS = ["status", "--porcelain=v1", "--branch", "--ignore-submodules=all"];
/**
 * Spec 216: a stat as wide as any name, so git never shortens one to .../tail, which no deny glob would match (without a terminal git fits a stat into 80
 * columns).
 */
const STAT = "--stat=4096,4096";
/**
 * Spec 227: git overwrites an ignored file without a word when the commit it moves to tracks one of that name; with this it refuses, as it
 * does for any other file that isn't committed.
 */
export const KEEP_IGNORED = "--no-overwrite-ignore";
/**
 * The local branches by name, one a line: "* " before the current one, "+ " before one checked out in another worktree, two spaces before
 * the rest, as git branch --list marks them. for-each-ref reads no branch.sort or format from config, on any git, and the format has no
 * signature atom.
 */
const BRANCH_LIST = [
  "for-each-ref", "--format=%(if)%(HEAD)%(then)* %(else)%(if)%(worktreepath)%(then)+ %(else)  %(end)%(end)%(refname:lstrip=2)", "--sort=refname", "refs/heads/",
];

const FIELDS: ReadonlyMap<string, readonly string[]> = new Map(Object.entries({
  status: ["paths"], diff: ["staged", "stat", "rev", "paths"], log: ["max", "oneline", "rev", "paths"], show: ["rev", "stat"], branch: [], add: ["paths"],
  commit: ["message"], restore: ["staged", "paths"], fetch: ["remote", "ref", "prune"], pull: ["remote", "ref"], push: ["remote", "ref", "setUpstream"],
  clone: ["url", "dir"], switch: ["branch", "create", "update"], pr: ["title", "body", "base", "head", "draft", "remote"], prList: ["remote", "max"],
  prView: ["remote", "number"],
}));
const WRITES = ["add", "commit", "restore", "pull", "push", "clone", "switch", "pr"];
const NETWORK_OPS = ["fetch", "pull", "push", "clone"];
export const TITLE_MAX = 256, BODY_MAX = 65_536;
/** Spec 200: prList's default and largest max. */
const LIST_DEFAULT = 20, MAX_LIST = 50;

export const REMOTE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
/** Branch or tag names: no refspecs, no '+', no ':'. */
export const REF = /^[A-Za-z0-9_][A-Za-z0-9_./-]{0,199}$/;
/** Revisions: names, hashes and the usual suffixes; never starting with '-'. */
const REV = /^[A-Za-z0-9_][A-Za-z0-9_./~^@{}:-]{0,199}$/;
const no = (why: string): never => { throw new OperationException(why); };
const sorted = (names: Iterable<string>): string[] => [...names].sort();

export const operations = (): string[] => [...FIELDS.keys()];
export function op(req: Fields): string {
  const o = req["op"];
  return typeof o === "string" && FIELDS.has(o) ? o : no("git op must be one of " + sorted(FIELDS.keys()).join(", "));
}
/** The permission kind of a request, checked before it runs. */
export const kind = (req: Fields): Kind => WRITES.includes(op(req)) ? "git-write" : "git-read";
/** Spec 017: whether the op reaches a remote. */
export const network = (req: Fields): boolean => NETWORK_OPS.includes(op(req));
/** Spec 200: whether the op reads pull requests through the host's API, not git. */
export const pullRead = (req: Fields): boolean => ["prList", "prView"].includes(op(req));

export function bool(req: Fields, field: string): boolean {
  const v = req[field];
  return v === undefined ? false : typeof v === "boolean" ? v : no(`"${field}" must be true or false`);
}
/** The remote name, origin by default (AC-01). */
export function remote(req: Fields): string {
  const r = req["remote"];
  return r === undefined ? "origin" : typeof r === "string" && REMOTE.test(r) ? r : no("\"remote\" must be a remote name such as origin");
}
function ref(req: Fields): string[] {
  const v = req["ref"];
  if (v === undefined) return [];
  if (typeof v !== "string" || !REF.test(v) || v.includes("..") || v.endsWith("/") || v.endsWith(".lock") || v.includes("//"))
    return no("\"ref\" must be a branch or tag name such as main (no refspecs, '+' or ':')");
  return [v];
}
/** Spec 114: a branch name such as docs-move or feature/x; never an option or a refspec. */
export function branch(req: Fields, field: string): string | null {
  const v = req[field];
  if (v === undefined) return null;
  if (typeof v !== "string" || !REF.test(v) || v.includes("..") || /[/.]$|\.lock$/.test(v) || v.includes("//") || v.includes("@{"))
    return no(`"${field}" must be a branch name such as main or feature/x`);
  return v;
}
export const neededBranch = (req: Fields, field: string): string => branch(req, field) ?? no(`git ${op(req)} needs "${field}", a branch name such as main`);
export function title(req: Fields): string { return text(req, "title", TITLE_MAX, true) ?? no(`git ${op(req)} needs a non-empty "title"`); }
export function body(req: Fields): string | null { return text(req, "body", BODY_MAX, false); }
function text(req: Fields, field: string, max: number, filled: boolean): string | null {
  const t = req[field];
  if (t === undefined) return null;
  return typeof t !== "string" || filled && P.isBlank(t) || t.length > max || t.includes("\0") ? no(`"${field}" must be text of at most ${max} characters`) : t;
}
const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && Math.abs(v) < 2 ** 31;
/** Spec 200: prList's max, a whole number from 1 to 50 (default 20). */
export function listMax(req: Fields): number {
  const m = req["max"];
  return m === undefined ? LIST_DEFAULT : isInt(m) && m >= 1 && m <= MAX_LIST ? m : no(`git prList max must be a whole number from 1 to ${MAX_LIST}`);
}
/** Spec 200: prView's number, a whole number from 1. */
export function number(req: Fields): number {
  const n = req["number"];
  if (n === undefined) return no("git prView needs \"number\", the pull request's number such as 12");
  return isInt(n) && n >= 1 ? n : no("git prView number must be a whole number from 1");
}
/** log's max as Jackson reads any value as a number: a text's number, and what comes after the point cut off. */
function logMax(v: unknown): number {
  const n = v === undefined ? 20 : typeof v === "boolean" ? Number(v) : typeof v === "string" && /^[+-]?[0-9]+(\.[0-9]*)?$/.test(P.strip(v)) ? Number(v)
    : typeof v === "number" ? v : -1;
  const max = Math.trunc(n);
  return max < 1 || max > 1000 ? no("git log max must be 1 to 1000") : max;
}

function rev(req: Fields): string[] {
  const r = req["rev"];
  if (r === undefined) return [];
  return typeof r === "string" && REV.test(r) ? [r] : no("\"rev\" must be a branch, tag, hash or range such as main..HEAD, not an option");
}
/** Refuses more paths than a process takes arguments, before anything is asked about each. */
export function checkCount(paths: unknown): void {
  const n = Array.isArray(paths) ? paths.length : isObject(paths) ? Object.keys(paths).length : 0;
  if (n > MAX_ARGS) no(`too many arguments: ${n} (at most ${MAX_ARGS})`);
}
function* paths(req: Fields, workspace: Workspace, required: boolean): Generator<void, string[]> {
  const p = req["paths"];
  if (p === undefined) return required ? no("\"paths\" is required") : [];
  if (!Array.isArray(p) || p.length === 0 && required) return no("\"paths\" must be a list of workspace paths");
  checkCount(p);
  const rel: string[] = [];
  for (const x of p as unknown[]) {
    yield;
    rel.push(typeof x === "string" ? workspace.relative(workspace.resolve(x)) : no("\"paths\" must be strings"));
  }
  return rel.length === 0 ? [] : ["--", ...rel];
}
/** The paths of an argument list that `args` built. */
export const pathsOf = (args: readonly string[]): string[] => args.slice(args.indexOf("--") + 1);

/** An absolute https:// URL with a host and no user info (AC-01), normalized. */
export function cloneUrl(req: Fields): Uri.Uri {
  const s = req["url"];
  if (typeof s !== "string" || s.length > 2048) return no("git clone needs a \"url\" (an https:// URL, at most 2,048 characters)");
  let u: Uri.Uri;
  try { u = Uri.read(s); }
  catch (e) { if (e instanceof Uri.UriError) return no("\"url\" is not a valid URL: " + e.message); throw e; }
  if (u.scheme?.toLowerCase() !== "https" || u.host === null
    || u.path === "") no("\"url\" must be an https:// URL with a host and a path (ssh and http remotes aren't allowed)");
  if (u.userInfo !== null) no("\"url\" must not contain a user name or password; map a token in git.credentials instead");
  if (u.query !== null || u.fragment !== null) no("\"url\" must not have a query or fragment");
  const n = Uri.normalize(u);
  // As java.net.URI writes one it changed: without an empty port.
  return n.path === u.path ? u : { ...n, authority: u.host + (u.port === -1 ? "" : ":" + u.port) };
}
/** The new folder for a clone, relative to the workspace: dir, or the URL's last segment without .git (AC-01). */
export function cloneDir(req: Fields, u: Uri.Uri, workspace: Workspace): string {
  let dir = req["dir"];
  if (dir === undefined) {
    const path = u.path.replace(/(?:%[0-9a-fA-F]{2})+/g, x => Buffer.from(x.replaceAll("%", ""), "hex").toString());
    dir = P.withoutSlashes(path).split("/").at(-1)!.replace(/\.git$/, "");
    if (!/^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/.test(dir as string)) no(`cannot name a folder after ${Uri.text(u)}; pass "dir"`);
  }
  if (typeof dir !== "string") return no("\"dir\" must be a workspace path");
  const target = workspace.resolve(dir);
  if (target === workspace.root) no("\"dir\" must be a new folder inside the workspace, not the workspace itself");
  if (F.isThere(target)) no(`"${dir}" already exists; clone into a new folder`);
  const rel = workspace.relative(target);
  return rel.startsWith("-") ? no("\"dir\" must not start with '-'") : rel;
}

/** The argv after the hardening prefix, validated. */
export const args = (req: Fields, workspace: Workspace): string[] => atOnce(building(req, workspace));
/** The same with pauses: each path is looked at on the disk. */
export function* building(req: Fields, workspace: Workspace): Generator<void, string[]> {
  const o = op(req), takes = FIELDS.get(o)!, has = (field: string, option: string): string[] => bool(req, field) ? [option] : [];
  for (const [f, v] of Object.entries(req))
    if (v !== undefined && f !== "op" && f !== TIMEOUT_FIELD
      && !takes.includes(f)) no(`git ${o} does not take "${f}" (takes: ${[...sorted(takes), TIMEOUT_FIELD].join(", ")})`);
  switch (o) {
    case "status": return [...STATUS, ...yield* paths(req, workspace, false)];
    // Spec 216: --submodule=short, so a user's diff.submodule=diff can't print a submodule's own files.
    case "diff": return ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--ignore-submodules=all", "--submodule=short", ...has("staged", "--staged"),
      ...has("stat", STAT), ...rev(req), ...yield* paths(req, workspace, false)];
    case "log": return ["log", "--no-color", "--no-ext-diff", "--no-textconv", "-n", String(logMax(req["max"])),
      // A built-in format, so the repository's format.pretty can't ask for signatures.
      ...bool(req, "oneline") ? ["--format=oneline", "--abbrev-commit"] : ["--format=medium"], ...rev(req), ...yield* paths(req, workspace, false)];
    case "show": {
      // A merge's combined diff, whatever log.diffMerges says.
      const a = ["show", "--no-color", "--no-ext-diff", "--no-textconv", "--ignore-submodules=all", "--submodule=short", "--diff-merges=dense-combined",
        "--format=medium",
        ...has("stat", STAT)];
      return req["rev"] === undefined ? no("\"rev\" is required") : [...a, ...rev(req)];
    }
    case "branch": return [...BRANCH_LIST];
    case "add": return ["add", ...yield* paths(req, workspace, true)];
    case "commit": {
      const m = req["message"];
      if (typeof m !== "string" || P.isBlank(m)) return no("git commit needs a non-empty \"message\"");
      // One argv element: the message can never be read as an option.
      return m.includes("\0") ? no("commit message contains a NUL character") : ["commit", "--no-verify", "--message=" + m];
    }
    case "restore": return ["restore", ...has("staged", "--staged"), ...yield* paths(req, workspace, true)];
    case "fetch": return ["fetch", "--no-recurse-submodules", ...has("prune", "--prune"), remote(req), ...ref(req)];
    case "pull": return ["pull", "--ff-only", "--no-verify-signatures", "--no-rebase", "--no-recurse-submodules", "--no-edit", remote(req), ...ref(req)];
    case "push": return ["push", "--no-verify", ...has("setUpstream", "--set-upstream"), remote(req), ...ref(req)];
    case "clone": {
      const u = cloneUrl(req);
      return ["clone", "--no-recurse-submodules", "--", Uri.text(u), cloneDir(req, u, workspace)];
    }
    case "switch": {
      // Spec 114: git switch has no "--" before a branch name; `branch` refuses a leading '-'.
      const create = has("create", "-c");
      if (bool(req, "update") && create.length > 0) no("\"update\" fast-forwards an existing branch to its upstream; it can't be used with \"create\"");
      return ["switch", KEEP_IGNORED, ...create, neededBranch(req, "branch")];
    }
    // Spec 114: these run through the git host's API, not git; only their fields are checked here.
    case "pr": title(req); body(req); neededBranch(req, "base"); branch(req, "head"); bool(req, "draft"); break;
    case "prList": listMax(req); break;
    case "prView": number(req); break;
  }
  remote(req);
  return [];
}
