// Asks this port and JHarness's own Java classes the same random questions about git: the arguments a request becomes or why it is refused, what the
// output filter makes of git's real and damaged answers, what whole operations say and leave on copies of random repositories in the real sandbox, and
// the small rules for messages. compare/process/run.sh runs both sides and compares them.
import { cpSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { text as targetText } from "../../src/config/gitcredentials.ts";
import type { Fields } from "../../src/events/json.ts";
import { atOnce } from "../../src/events/slices.ts";
import { unmapped } from "../../src/process/forge.ts";
import { colon, GitOutputFilter, quote } from "../../src/process/gitoutputfilter.ts";
import { filesNamed, mentions, sides, type Git } from "../../src/process/gitwords.ts";
import { AUTH_FAILED, kind, withoutUserInfo } from "../../src/process/gitoperations.ts";
import { clean, GitWorkFiles, names } from "../../src/process/gitworkfiles.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import type { ProcessResult, Separate } from "../../src/process/runner.ts";
import { sessionPolicy } from "../../src/process/policy.ts";
import { ChildSandbox } from "../../src/process/childsandbox.ts";
import { FilePolicy } from "../../src/security/filepolicy.ts";
import { PathError, Workspace } from "../../src/security/workspace.ts";
import { Gen } from "../../test/support/gen.ts";
import { gitIn, tryGit } from "../../test/support/git.ts";
import { build, change, SECRET, VISIBLE } from "../../test/support/randomrepo.ts";

const [given = "", seed = "1", size = "1"] = process.argv.slice(2), g = new Gen(Number(seed)), k = Number(size);
mkdirSync(given, { recursive: true });
const out = realpathSync(given), work = join(out, "tree");
rmSync(work, { recursive: true, force: true });
const times = <T>(n: number, f: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => f(i));
const chance = (one: number): boolean => g.below(one) === 0;
const text = (of: readonly string[], most: number): string => times(g.below(most + 1), () => g.of(of)).join("");
const dir = (p: string): string => { mkdirSync(p, { recursive: true }); return p; };

const questions: Fields[] = [], what: string[] = [], answers: unknown[] = [], counts = new Map<string, [asked: number, refused: number]>();
function ask(q: Fields, a: unknown): void {
  const says = JSON.stringify({ ...q, calls: undefined, ws: undefined, home: undefined, tmp: undefined }).slice(0, 700), n = counts.get(q["kind"] as string)
    ?? [0, 0];
  counts.set(q["kind"] as string, [n[0] + 1, n[1] + (JSON.stringify(a).includes("\"refused: ") ? 1 : 0)]);
  what.push(says.replaceAll("\n", "\\n"));
  questions.push(q);
  answers.push(a);
}
const why = (e: unknown): string => e instanceof OperationException || e instanceof PathError ? "refused: " + e.message : "error: " + (e as Error).message;
const tried = (f: () => unknown): unknown => { try { return f(); } catch (e) { return why(e); } };
const awaited = async (f: () => Promise<unknown>): Promise<unknown> => { try { return await f(); } catch (e) { return why(e); } };
const result = (r: ProcessResult): unknown => [r.exitCode, r.output, r.truncated, r.full, r.fullTruncated, r.timedOut];
const hidden = (p: string): boolean => { const n = p.slice(p.lastIndexOf("/") + 1); return n === ".env" || n.endsWith(".key") || p.startsWith("vault/")
  || p === "vault" || p.includes("\ufffd"); };

// ---- Requests ----

const home = dir(work + "/home"), ws = dir(work + "/ws"), tmp = dir(work + "/tmp");
for (const p of ["taken", "a/b", "-x"]) dir(`${ws}/${p}`);
const checks = await gitIn(ws, { sandbox: await ChildSandbox.detect(sessionPolicy(ws, tmp, home)) });
const PIECES = ["main", "a", "b", "..", ".", "/", "-", "--", "+", ":", "@", "{", "}", "^", "~", "1", ".git", ".lock", "é", " ", "\n", "\0", "_",
  "x".repeat(201), "%61", "https://", "http://", "github.com", "u:p@", "example.com", ":443", ":99999", "?q", "#f", "[::1]", "//", "%zz", "\\"];
const URLS = ["https://github.com/a/b.git", "https://example.com/a/./b/../c.git", "https://example.com/a/x%2Fy.git/", "https://e.com:8443/x.y",
  "HTTPS://E.com/a//b///", "https://e.com/%61", "https://e.com/a/../../b", "ssh://git@h/a/b", "git@h:a/b", "https://e.com"];
const value = (): unknown => g.of<() => unknown>([() => text(PIECES, 5), () => text(PIECES, 5), () => text(PIECES, 2), () => g.of(PIECES), () => g.of(URLS),
  () => true, () => false, () => null, () => g.below(60) - 5, () => 1001, () => 2.5, () => "7", () => [], () => ({}),
  () => ["a"], () => times(g.below(4), () =>
    g.of(["a/b", ".", "../x", "/etc/passwd", "taken", "new/file", "a//b/", "", " ", "x\0y", "a/../taken", "-x", 5, null]))])();
const FITS: Record<string, () => unknown> = {
  paths: () => times(1 + g.below(3), () => g.of(["a/b", ".", "taken", "new/file", "-x", "../x"])),
    rev: () => g.of(["HEAD", "main..HEAD", "HEAD~2", "a@{1}", "v1.0:src/x", "-p"]), url: () => chance(4) ? text(PIECES, 6) : g.of(URLS),
    dir: () => g.of(["new", "taken", ".", "a/n", "-y", "../n"]),
  message: () => g.of(["fix", "--amend x", " ", "a\nb"]), branch: () => g.of(["main", "feature/x", "a..b", "x.lock", "x."]), base: () => g.of(["main", "-x"]),
    head: () => "work", title: () => g.of(["T", " ", "t".repeat(257)]), max: () => g.of([1, 20, 50, 51, 1000, 1001, 0]),
  number: () => g.of([1, 0, 7]), ref: () => g.of(["main", "v1.0", "+x", "a:b", "x/"]), remote: () => g.of(["origin", "-x", "a b"]), timeoutMs: () =>
    g.of([1, 1000, 600_000, 600_001, 0, 1.5, "5"]),
};
const OPS = ["status", "diff", "log", "show", "branch", "add", "commit", "restore", "fetch", "pull", "push", "clone", "switch", "pr", "prList", "prView"];
for (let i = 0; i < 12_000 * k; i++) {
  const op = chance(40) ? value() : g.of(OPS), req: Fields = { op };
  const own = { status: ["paths"], diff: ["staged", "stat", "rev", "paths"], log: ["max", "oneline", "rev", "paths"], show: ["rev", "stat"], branch: [],
    add: ["paths"], commit: ["message"], restore: ["staged", "paths"], fetch: ["remote", "ref", "prune"], pull: ["remote", "ref"],
    push: ["remote", "ref", "setUpstream"], clone: ["url", "dir"], switch: ["branch", "create", "update"],
      pr: ["title", "body", "base", "head", "draft", "remote"], prList: ["remote", "max"], prView: ["remote", "number"] }[op as string] ?? [];
  for (const f of [...own, "timeoutMs", "args", "force"]) if (own.includes(f) ? !chance(3) : chance(25)) req[f] = chance(5) ? value() : FITS[f]?.()
    ?? !chance(3);
  const url = chance(3) ? text(PIECES, 6) : g.of(URLS), q = { kind: "args", ws, home, tmp, req, url };
  // The lone difference that is meant: an adapter for a host isn't here yet, so a target is the URL's own.
  ask(q, [tried(() => checks.args(req)), tried(() => kind(req).toUpperCase().replaceAll("-", "_")), tried(() => checks.timeout(req)),
    tried(() => withoutUserInfo(url)), tried(() => targetText(checks.gitTarget(url)))]);
}

// ---- The output filter ----

interface Call { literal: boolean; args: readonly string[]; exit: number; out: string; cut: boolean; err: string; late: boolean }
/** Real git, whose answers are at times damaged, and written down. */
function recorded(at: string, calls: Call[], damage: number): Git {
  return {
    deadline: Infinity,
    run: async (literal, args): Promise<Separate> => {
      const r = tryGit(at, ["-c", "color.ui=false", ...literal ? ["--literal-pathspecs"] : [], ...args]);
      let b = Buffer.from(r.out), exit = r.code, cut = false, late = false, err = r.text.slice(r.out.toString().length);
      if (damage > 0 && chance(damage)) for (let n = 1 + g.below(3); n > 0; n--) {
        const i = g.below(b.length + 1);
        switch (g.below(9)) {
          case 0: b = b.subarray(0, i); cut = chance(2); break;
          case 1: b = Buffer.concat([b.subarray(0, i), Buffer.from([g.of([0, 0xff, 0x0a, 0x20, 0x22, 0xc3])]), b.subarray(i)]); break;
          case 2: b = Buffer.concat([b.subarray(0, i), Buffer.from(g.of([".env\0", "vault/x\0", "a.key", "/", "R  ", "\0"])), b.subarray(i)]); break;
          case 3: exit = g.of([1, 128, 0]); err = g.of(["fatal: x", "error: '.env' is odd", "warning: a.txt", "fatal: bad vault/x: no", ""]); break;
          case 4: late = true; break;
          case 5: cut = true; break;
          case 6: b = Buffer.alloc(0); break;
          case 7: b = Buffer.from(b.toString("latin1").split("\0").reverse().join("\0"), "latin1"); break;
          default: err = text(["error: ", "'.env'", "a.txt", "\n", ".env", ": ", "vault/x", " "], 5);
        }
      }
      calls.push({ literal, args, exit, out: b.toString("base64"), cut, err, late });
      return { exitCode: exit, stdout: b, stdoutCut: cut, stderr: err, timedOut: late, durationMs: 1 };
    },
  };
}
const NAMES = [...VISIBLE, ...SECRET, "vault/x", "vault/\u00e9 y", "d/vault"];
for (let n = 0; n < 60 * k; n++) {
  const at = work + "/repos/f" + n, inside = chance(4) ? "ws/" : "", names = NAMES.map(x => chance(3) ? x : inside + x);
  build(at, g, names, inside);
  if (chance(2)) { tryGit(at, ["add", "-A", "-f"]); tryGit(at, ["commit", "-q", "-m", "second .env"]); for (let i = 0; i < 6; i++) change(at, g.of(names), g); }
  dir(at + "/" + inside);
  if (chance(2)) tryGit(at, ["tag", "-a", "-m", "t", "v1"]);
  const root = inside === "" ? at : at + "/ws";
  for (let i = 0; i < 60; i++) {
    const calls: Call[] = [], op = g.of(["status", "diff", "diff", "show", "show", "count", "messages"]), chars = g.of([30_000, 200, 20]);
    const rev = op === "show" || op === "diff" && chance(2)
      ? g.of(["HEAD", "main", "v1", "HEAD~1", "HEAD~1..HEAD", "HEAD..", "side...main", "HEAD:", "HEAD:d", "HEAD:.env", "HEAD:./", "HEAD:a.txt", "HEAD:../x",
      "HEAD^!", "HEAD^{tree}", ":a", ":0:.env", "nope", ":/x", "HEAD:vault", "HEAD:d/../.env"]) : null;
    const paths = op !== "show" && chance(3) ? ["--", ...times(1 + g.below(2), () => g.of([".", "d", "a.txt", "e/f"]))] : [];
    const args = op === "count" ? g.of([["diff", "--cached", "--name-only", "-z", "--no-renames"], ["ls-files", "-z"]])
      : [op, ...op === "status" ? ["--porcelain=v1", "--branch"] : ["--no-color", ...chance(3) ? ["--stat=4096,4096"] : []], ...rev === null ? [] : [rev],
      ...paths];
    const messages = times(g.below(8), () =>
      g.of([...LINES(), g.of(LINES()) + g.of(LINES()), text(["a", " ", "|", ".env", "'", "\"", "\\", " => ", "{", "}", ": ", "\u0085", "\r", "7", "+"], 14)])
      + (chance(12) ? "" : "\n")).join("");
    const q = { kind: "filter", op, root, args, rev, chars, text: messages, from: chance(3) ? Math.max(0, messages.length - 30) : 0, cut: chance(6) };
    const f = new GitOutputFilter(recorded(root, calls, g.of([0, 2, 6])), hidden, root, chars);
    ask({ ...q, calls }, await awaited(async () => {
      if (op === "status") return result(await f.status(args));
      if (op === "diff") return result(await f.diff(args, rev));
      if (op === "show") return result(await f.show(args, rev!));
      if (op === "count") { const c = await f.count(args); return c === null ? "none" : [c.all, c.hidden]; }
      const output = messages.slice(q.from);
      return result(await f.withoutHiddenNames({ exitCode: 1, output, truncated: output !== messages, full: messages, fullTruncated: q.cut, timedOut: false,
        durationMs: 1, unlisted: [] }));
    }));
  }
}
/** Lines that git prints about files, and some that only look so. */
function LINES(): string[] {
  const p = (): string => g.of([".env", "d/.env", "a.txt", "sp ace", "x.key", "\"\\303\\251.key\"", "vault/x", ".../x.key", "a | b", "it's.key", "d",
    ".git/config", ".git/../x.key", "x.key/.git/config", ".git/modules/vault/x", ".git/modules/d/modules/x.key/config", "/w/vault/../.env", "/w/.git/index.lock", ".."]);
  return [` create mode 100644 ${p()}`, ` delete mode 100755 ${p()}`, ` mode change 100644 => 100755 ${p()}`, ` rename ${p()} => ${p()} (97%)`,
    ` rename d/{${p()} => ${p()}}/x (100%)`, ` copy ${p()} => ${p()} (5%)`, ` ${p()} |  12 ++--`, ` ${p()} | Bin 0 -> 3 bytes`, ` ${p()}   | 0`,
    `M\t${p()}`, `[main 12ab34c] ${p()}`, `\tmodified:   ${p()}`, `\t${p()}`, `error: '${p()}' would be`, `error: open("${p()}"): no`, `warning: ${p()}: gone`,
      ` * branch main -> ${p()}`, `fatal: pathspec ${p()} did`, `Switched to branch '${p()}'`, ` 2 files changed`, `HEAD is now at 1 ${p()}`];
}

// ---- Whole operations ----

for (let n = 0; n < 45 * k; n++) {
  const at = work + "/repos/w" + n, inside = chance(5) ? "ws/" : "", names = [...NAMES, ".jharness/settings.json", "d/.jharness/x", "vault/.jharness/y"].map(x => inside + x);
  build(at, g, names, inside);
  for (const [key, v] of [["user.name", "T"], ["user.email", "t@example.invalid"], ["core.abbrev", "12"], ...chance(3)
    ? [[g.of(["filter.x.clean", "status.renames", "diff.noprefix", "status.showUntrackedFiles"]), g.of(["cat", "false", "all"])]] : []]) tryGit(at,
    ["config", key!, v!]);
  // Branches to go to, some with an upstream ahead.
  for (const b of ["other", "far"]) {
    tryGit(at, ["stash", "-u", "-q"]);
    tryGit(at, ["switch", "-q", "-c", b]);
    for (let i = 0; i < 4; i++) change(at, g.of(names), g);
    tryGit(at, ["add", "-A", "-f"]);
    tryGit(at, ["commit", "-q", "-m", "on " + b]);
    if (b === "far" || chance(2)) {
      tryGit(at, ["config", "remote.origin.url", "https://example.invalid/x.git"]);
      tryGit(at, ["config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"]);
      const local = b === "other" ? "main" : "far";
      tryGit(at, ["update-ref", "refs/remotes/origin/" + local, "HEAD"]);
      if (b === "other") for (const [key, v] of [["remote", "origin"], ["merge", "refs/heads/main"]]) tryGit(at, ["config", "branch.main." + key, v!]);
    }
    tryGit(at, ["switch", "-q", "-f", "main"]);
    if (b === "far") tryGit(at, ["branch", "-q", "-D", "far"]);
    tryGit(at, ["stash", "pop", "-q"]);
  }
  dir(at + "/" + inside);
  for (let i = 0; i < 6; i++) {
    const paths = [g.of([".", ".", "d", "a.txt", ".env", "nope", ".jharness", "e/f", "util"])];
    const req = g.of<Fields>([{ op: "add", paths }, { op: "add", paths }, { op: "restore", paths }, { op: "restore", paths },
      { op: "restore", staged: true, paths }, { op: "commit", message: "a \"message\"\nof two" }, { op: "status" }, { op: "status", paths }, { op: "diff" },
      { op: "diff", staged: true, stat: chance(2) }, { op: "diff", rev: "HEAD", paths },
        { op: "show", rev: g.of(["HEAD", "other", "HEAD:", "HEAD:.env", "HEAD:d"]) }, { op: "log", max: 3, oneline: chance(2) }, { op: "branch" },
        { op: "switch", branch: g.of(["other", "far", "main", "nope"]) },
      { op: "switch", branch: "other" }, { op: "switch", branch: g.of(["main", "other"]), update: true }, { op: "switch", branch: "new", create: true }]);
    const deny = chance(3) ? [g.of(["vault/**", "*.txt", "d/", "a"])] : [],
      [ours, theirs] = ["one", "two"].map(s =>
      { const c = `${work}/${s}/r${n}-${i}/repo`; cpSync(at, c, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true }); return c; }) as [string,
      string];
    const answer = await awaited(async () => {
      const at = ours + (inside && "/ws"), hides = new FilePolicy(new Workspace(at), { deny, home }),
        git = await gitIn(at, { sandbox: await ChildSandbox.detect(sessionPolicy(ours, tmp, home)) }), hide = (p: string): boolean => hides.hidden(p);
      const says = await awaited(() => git.summary(req, hide)), ran = await awaited(async () => result(await git.run(req, hide)));
      return [says, ran, ...[["ls-files", "-s", "-z"], ["status", "--porcelain", "--ignored"], ["for-each-ref", "--format=%(refname) %(tree) %(upstream)"],
        ["log", "--format=%T %s", "-3"]].map(a => tryGit(ours, a).text)];
    });
    ask({ kind: "real", root: theirs, ws: theirs + (inside && "/ws"), home, tmp, deny, req }, answer);
    rmSync(ours, { recursive: true });
  }
}

// ---- Messages ----

/** What a refusal repeats of git's words: their end, whole lines, none that names a hidden file. */
for (let i = 0; i < 1500 * k; i++) {
  const said = times(g.below(8), () => g.of([...LINES(), "d/.jharness/x\0vault/y\0", "\r", "warning: a line about nothing", "x.key ".repeat(700)]) + (chance(8) ? "" : "\n")).join("").repeat(g.of([1, 1, 1, 400])),
    cutStart = chance(4), prefix = g.of(["", "d/", null]), root = work + "/none";
  const git: Git = { deadline: Infinity, run: async () => ({ exitCode: prefix === null ? 128 : 0, stdout: Buffer.from(prefix === null ? "" : prefix + "\n"), stdoutCut: false, stderr: "", timedOut: false, durationMs: 1 }) };
  ask({ kind: "message", said, cutStart, prefix, root }, await awaited(() => new GitWorkFiles(git, hidden, root).message(said, cutStart)));
}

for (let i = 0; i < 8000 * k; i++) {
  const s = text([...LINES(), "\"\\056env\"", "\"v\\141ult/x\"", "\"\\303\\251.k\\145y\"", "\"\\056envs\"", "\"\\", "\n", "\n", "\r", "\u0085", "\"", "\\",
    "\\\"", "\u202e", "\ud83d", "\u{e0001}", "=>", "{", "}", ":", "@{", " ", "x".repeat(60),
    "local\tfilter.a.b.clean", "worktree\tcore.gitproxy ", "global\tfilter.x.y", "filter.", "local\t", "Permission to a/b denied", "returned error: 403",
    "opening a pull request on a/b needs a GitHub token, and none is mapped for github.com/a/b. ",
      "opening a merge request on x needs a Bitbucket Cloud token, and none is mapped for h:1/x. y"], 6),
      bytes = Buffer.from(times(g.below(9), () => g.of([0x61, 0x20, 7, 13, 0x22, 0x5c, 0xc3, 0xa9, 0xff, 0x7f, 0x2f])));
  const q = { kind: "words", text: s, bytes: bytes.toString("base64"), max: g.of([5, 100, 200]) },
    u = unmapped(s);
  ask(q, [quote(bytes), sides(s), filesNamed(s), colon(s), atOnce(mentions(s, hidden)), clean(s, q.max), names([s, "x"]), u === null ? "null"
    : `Unmapped[noun=${u.noun}, product=${u.product}, target=${u.target}]`, AUTH_FAILED.test(s)]);
}

const lines = (all: readonly unknown[]): string => all.map(a => JSON.stringify(a)).join("\n") + "\n";
writeFileSync(join(out, "questions.json"), JSON.stringify(questions));
writeFileSync(join(out, "bun"), lines(answers));
writeFileSync(join(out, "what"), what.join("\n") + "\n");
console.log([...counts].map(([what, [asked, refused]]) => `${asked} ${what} (${refused} refused)`).join(", "));
process.exit(0);
