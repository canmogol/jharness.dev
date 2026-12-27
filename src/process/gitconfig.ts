// What a repository's own configuration may decide. Whoever made the repository wrote all of it, included files too, so before git runs JHarness reads every
// setting git has there and judges the repository's own: filter drivers are turned off by name, and for network operations the settings that start a program,
// choose a host, carry credentials or loosen a check are refused by one rule (`refused`), instead of a list of the bad ones.
import * as P from "../events/paths.ts";
import type { Separate } from "./runner.ts";
import { GitSaid, inTime, OperationException, SETTINGS } from "./operationexception.ts";
import { utf8 } from "./otherspellings.ts";

const no = (why: string): never => { throw new OperationException(why); };

/** One setting: [SECTION "SUB"] NAME. git gives the section and the name in lower case. */
export interface Setting {
  /** As git writes it: section.sub.name, or section.name. Bytes that aren't UTF-8 show as U+FFFD. */
  readonly key: string;
  readonly section: string;
  /** Null without one; a repository can also have an empty one. */
  readonly sub: string | null;
  readonly name: string;
  /** Empty where only names were asked for. */
  readonly value: string;
  /** Whether the repository sets it, itself or in a file it includes, and not the user. */
  readonly own: boolean;
  /** Whether the key is valid UTF-8. */
  readonly plain: boolean;
}

/**
 * Every setting's name with its scope, those of included files too; NUL-separated, so that no name can pass for another. Without the values: what git prints
 * goes to the log, and the user's own settings can hold secrets.
 */
export const LIST: readonly string[] = ["config", "--show-scope", "--null", "--name-only", "--list"];
/** What a network operation needs the values of; none of these is a URL. git exits with 1 when there are none. */
export const VALUES: readonly string[] = ["config", "--show-scope", "--null", "--get-regexp",
  "^remote\\..*\\.(fetch|tagopt|prune|promisor|partialclonefilter|serveroption|skipdefaultupdate|skipfetchall)$|^branch\\..*\\.remote$"];
const REPO_SCOPES = ["local", "worktree"];

/** The settings from the output of LIST. One that isn't whole is refused, as what was cut off could be anything. */
export function settings(r: Separate): Setting[] {
  inTime(r, SETTINGS);
  if (r.exitCode !== 0) throw new GitSaid(`git config failed (exit ${r.exitCode}): `, r.exitCode, r.stderr);
  const parts: Buffer[] = [];
  for (let at = 0, end; at < r.stdout.length; at = end + 1) {
    end = r.stdout.indexOf(0, at);
    if (end < 0) { parts.push(r.stdout.subarray(at)); break; }
    parts.push(r.stdout.subarray(at, end));
  }
  if (r.stdoutCut || parts.length % 2 !== 0 || r.stdout.length > 0 && r.stdout.at(-1) !== 0)
    no("the repository's git configuration is over 1 MB, too much to check that nothing in it starts a program; shorten .git/config and what it includes");
  const all: Setting[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const entry = parts[i + 1]!, line = entry.indexOf(10), raw = line < 0 ? entry : entry.subarray(0, line);
    const key = raw.toString(), first = key.indexOf("."), last = key.lastIndexOf(".");
    all.push({
      key, section: key.slice(0, first), sub: last > first ? key.slice(first + 1, last) : null, name: key.slice(last + 1),
      value: line < 0 ? "" : entry.subarray(line + 1).toString(), own: REPO_SCOPES.includes(parts[i]!.toString()), plain: utf8(raw) !== null,
    });
  }
  return all;
}

const remedy = (what: string): string => `; remove ${what} from .git/config (or the file it includes)`;
/** A key as a message shows it. */
const shown = (s: Setting): string => s.key.length > 200 ? s.key.slice(0, 200) + "…" : s.key;

/** The most filter drivers that are turned off; each takes room on every command line. */
const MAX_DRIVERS = 200;
/**
 * What turns off each filter driver the repository sets itself (D-052, AC-01), with an empty clean, smudge and process. A driver whose name can't be written in
 * an option, so that it might stay on, is refused, and so is a hook in the configuration, which core.hooksPath doesn't turn off.
 */
export function filterOverrides(all: readonly Setting[]): string[] {
  const drivers = new Set<string>();
  for (const s of all) {
    if (!s.own) continue;
    if (s.section === "hook") no(`the repository's own config sets ${shown(s)}, which starts a program${remedy("it")}`);
    if (s.section !== "filter" || s.sub === null) continue;
    // git reads an option's key up to the first '=', and an empty or broken name isn't sure to arrive as it is.
    if (!s.plain || s.sub === "" || /[=\p{Cc}\ufffd]/u.test(s.sub))
      no(`the repository's own config sets ${shown(s)}, a filter program whose name can't be turned off for sure${remedy("it")}`);
    drivers.add(s.sub);
  }
  if (drivers.size > MAX_DRIVERS) no(`the repository's own config has ${drivers.size} filter drivers, more than the ${MAX_DRIVERS} that can be turned off${remedy("those you don't use")}`);
  return [...drivers].sort().flatMap(d => ["clean=", "smudge=", "process=", "required=false"].flatMap(k => ["-c", `filter.${d}.${k}`]));
}

// ---- Network operations ----

/** Whole sections that a fetch or push doesn't read, or reads for how things look, how they are stored, or the text of what the user's own commands do. */
const HARMLESS = new Set(("add advice alias am apply attr author bitmappseudomerge blame branch browser checkout clean clone color column commit commitgraph committer completion diff difftool extensions"
  + " fastimport feature filter format fsck fsmonitor gitcvs gitweb gpg grep gui guitool help i18n imap include includeif index init instaweb interactive log lsrefs mailinfo mailmap man merge mergetool notes"
  + " pack pager pretty pull rebase receive reftable repack replay rerere revert safe sendemail sequence showbranch sparse splitindex ssh stash status submodule tag tar trailer"
  + " uploadarchive uploadpack uploadpackfilter url user versionsort web worktree").split(" "));
/**
 * The harmless ones of the other sections. `url` is above because the question shows, and the run uses, the URL after insteadOf; recursion into submodules,
 * pruned tags, mirroring and what a push sends are set by JHarness's own options, whatever is written here.
 */
const HARMLESS_NAMES: Readonly<Record<string, string>> = {
  core: "abbrev alternaterefsprefixes attributesfile autocrlf bare bigfilethreshold checkroundtripencoding checkstat commentchar commentstring commitgraph compression createobject"
    + " deltabasecachelimit editor eol excludesfile filemode filesreflocktimeout fsmonitor fsmonitorhookversion fscache fsync fsyncmethod fsyncobjectfiles hidedotfiles hookspath ignorecase"
    + " ignorestat logallrefupdates longpaths loosecompression maxtreedepth multipackindex notesref packedgitlimit packedgitwindowsize packedrefstimeout pager precomposeunicode"
    + " prefersymlinkrefs preloadindex protecthfs protectntfs quotepath repositoryformatversion safecrlf sharedrepository sparsecheckout sparsecheckoutcone splitindex symlinks trustctime"
    + " untrackedcache usereplacerefs warnambiguousrefs whitespace worktree",
  fetch: "all fsckobjects negotiationalgorithm output parallel prune prunetags recursesubmodules showforcedupdates unpacklimit writecommitgraph",
  gc: "aggressivedepth aggressivewindow auto autodetach autopacklimit bigpackthreshold cruftpacks logexpiry maxcruftsize packrefs pruneexpire reflogexpire reflogexpireunreachable"
    + " rerereresolved rerereunresolved worktreepruneexpire writecommitgraph",
  http: "keepalivecount keepaliveidle keepaliveinterval lowspeedlimit lowspeedtime maxrequests minsessions noepsv postbuffer version",
  maintenance: "auto autodetach batchsize enabled schedule splitfactor strategy",
  protocol: "version",
  push: "autosetupremote default followtags gpgsign negotiate pushoption recursesubmodules usebitmaps useforceifincludes",
  remote: "fetch followremotehead mirror partialclonefilter promisor prune prunetags push pushdefault pushurl serveroption skipdefaultupdate skipfetchall tagopt url",
  transfer: "advertiseobjectinfo advertisesid credentialsinurl fsckobjects hiderefs unpacklimit",
};
const NAMES = new Map(Object.entries(HARMLESS_NAMES).map(([s, names]) => [s, new Set(names.split(" "))]));
/** Sections where any other name is refused, known to this git or not. */
const STRICT = new Set(["bundle", "credential", "credentialcache", "credentialstore", "fetch", "hook", "http", "gc", "maintenance", "promisor", "protocol",
  "push", "remotes", "trace2",
  "transfer"]);
/** In core and remote other tools keep notes of their own, so here the ones that count are named; a git that knows more of them adds its own. */
const NAMED: Readonly<Record<string, ReadonlySet<string>>> = {
  core: new Set(["alternaterefscommand", "askpass", "gitproxy", "sshcommand"]),
  remote: new Set(["proxy", "proxyauthmethod", "receivepack", "uploadpack", "vcs"]),
};

/** The sections and names a git says it reads (`git help -c`): "section.name", and "section.*" for each section. */
export function known(help: string): ReadonlySet<string> {
  const found = new Set<string>();
  for (const line of help.split("\n")) {
    const key = P.strip(line).toLowerCase(), first = key.indexOf(".");
    if (first <= 0) continue;
    found.add(key.slice(0, first) + ".*").add(key.slice(0, first) + key.slice(key.lastIndexOf(".")));
  }
  return found;
}
/**
 * The repository's own settings that a network operation refuses. Allowed is what is known to be harmless, and what git doesn't read at all: other tools keep
 * their own sections there. So a setting that a newer git brings (`git` is what the installed one says it reads) is refused until it was looked at.
 */
export function refused(all: readonly Setting[], git: ReadonlySet<string>): string[] {
  const bad = (s: Setting): boolean => {
    const { section, name } = s;
    if (!s.own || HARMLESS.has(section) || NAMES.get(section)?.has(name)) return false;
    const named = NAMED[section];
    return named ? named.has(name) || git.has(`${section}.${name}`) : STRICT.has(section) || git.has(section + ".*");
  };
  return [...new Set(all.filter(bad).map(shown))];
}

/** The most lines a remote may have of the settings below; they go to git one by one, which takes a hundred in all from its environment. */
const MAX_LINES = 60;
/** What a fetch or push may take of a remote's own settings: with these it does what it does by the remote's name. */
const TAKEN = ["fetch", "tagopt", "prune", "promisor", "partialclonefilter", "serveroption", "skipdefaultupdate", "skipfetchall"];
/** The settings of a remote for another name, as git reads them from GIT_CONFIG_*. */
export const copied = (all: readonly Setting[], remote: string, name: string): (readonly [string, string])[] =>
  all.filter(s => s.section === "remote" && s.sub === remote && TAKEN.includes(s.name)).map(s =>
    // A name without a value means true.
    [`remote.${name}.${s.name}`, s.value === "" && s.name !== "fetch" && s.name !== "partialclonefilter" ? "true" : s.value]);

/** All values of a remote's setting, whoever set it. */
export const ofRemote = (all: readonly Setting[], remote: string, name: string): string[] =>
  all.filter(s => s.section === "remote" && s.sub === remote && s.name === name).map(s => s.value);
/**
 * Refuses a remote whose fetch settings write anything but its own branches under refs/remotes/REMOTE/ and new tags: git would move or overwrite the user's
 * branches with a mere fetch, and after a push too.
 */
export function checkRemote(all: readonly Setting[], remote: string): void {
  const own = `refs/remotes/${remote}/`, usual = `+refs/heads/*:${own}*`, specs = ofRemote(all, remote, "fetch");
  const lines = copied(all, remote, "").length;
  if (lines > MAX_LINES) no(`remote.${remote} has ${lines} lines of fetch and other settings, more than ${MAX_LINES}; the user takes some out of .git/config`);
  // The advice is what leaves the others working.
  const remedy = specs.some(s => s === usual || s === usual.slice(1)) ? "the user removes that line; another one brings the branches"
    : `the user sets it to ${usual}`;
  for (const spec of specs) {
    const force = spec.startsWith("+"), [from = "", to = ""] = spec.replace(/^[+^]/, "").split(":");
    if (to === "" || to.startsWith(own) || !force && to.startsWith("refs/tags/") && to === from) continue;
    no(`remote.${remote}.fetch is ${spec.length > 200 ? spec.slice(0, 200) + "…" : spec}, so a fetch or push would change ${to.length > 200 ? to.slice(0, 200) + "…" : to} here;`
      + ` git operations write only ${own}. In .git/config, ${remedy}`);
  }
}
