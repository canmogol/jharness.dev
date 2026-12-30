import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { renameSync, rmSync } from "node:fs";
import type { Event } from "../../src/events/bus.ts";
import type { Fields } from "../../src/events/json.ts";
import { atOnce } from "../../src/events/slices.ts";
import { colon, GitOutputFilter, MAX_EXCLUDED, quote } from "../../src/process/gitoutputfilter.ts";
import { mentions, namesHiddenFile, sides, tokens } from "../../src/process/gitwords.ts";
import type { GitOperations } from "../../src/process/gitoperations.ts";
import { Cancel } from "../../src/process/cancel.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { ProxyRoute } from "../../src/process/policy.ts";
import type { ProcessResult, Separate } from "../../src/process/runner.ts";
import { argvs, boxOf, gitIn, policyFor, repository, sh, tryGit } from "../support/git.ts";
import { cleanUp, dir, file, link, temp } from "../support/help.ts";
import { failure, MAC } from "../support/sandbox.ts";

afterEach(cleanUp);
setDefaultTimeout(120_000);

const HASH = "a".repeat(40);
const separate = (stdout: string | Buffer, more: Partial<Separate> = {}): Separate =>
  ({ exitCode: 0, stdout: Buffer.from(stdout as string), stdoutCut: false, stderr: "", timedOut: false, durationMs: 1, ...more });
const cut = (out: string): Separate => separate(out, { stdoutCut: true });
const failed = (text: string, more: Partial<ProcessResult> = {}): ProcessResult =>
  ({ exitCode: 1, output: text, truncated: false, full: text, fullTruncated: false, timedOut: false, durationMs: 1, unlisted: [], ...more });

// Against git output written here, for what real git rarely prints: output cut short, a hidden file that changes between the listing and
// the output, an exclusion git doesn't match, git's own messages on its error stream.
describe("GitOutputFilterTest", () => {
  /** Hidden: .env and *.key anywhere, as the deny list would have them, and .jharness/. */
  const hidden = (p: string): boolean => /(^|\/)(\.env|[^/]*\.key)$/.test(p) || p.startsWith(".jharness/");
  type Answer = (args: readonly string[]) => Separate;
  let calls: (readonly string[])[];
  beforeEach(() => { calls = []; });
  const over = (answer: Answer, hides = hidden, outputChars = 1000): GitOutputFilter =>
    new GitOutputFilter({ deadline: Infinity, run: async (_, args) => { calls.push(args); return answer(args); } }, hides, "/ws", outputChars);
  /** The repository at /ws, and every rev one commit. */
  const repo = (answer: Answer): Answer => args =>
    args.includes("--show-toplevel") ? separate("/ws\n\n") : args[0] === "rev-parse" ? separate(HASH + "\n") : args[0] === "cat-file" ? separate("commit\n")
      : answer(args);
  /** And listings that leave out what they exclude. */
  const filter = (answer: Answer): GitOutputFilter => over(repo(args => {
    const r = answer(args);
    if (!args.includes("--name-only")) return r;
    const kept = r.stdout.toString("latin1").split("\0").filter((t, i, all) => i === all.length - 1
      || !args.includes(":(top,literal,exclude)" + Buffer.from(t, "latin1")));
    return { ...r, stdout: Buffer.from(kept.join("\0"), "latin1") };
  }));
  const listing = (names: string, out = "out", err = ""): Answer => a => a.includes("--name-only") ? separate(names) : separate(out, { stderr: err });
  const DIFF = ["diff", "--no-color", "--no-ext-diff"], RANGE = "HEAD~1..HEAD";
  const refused = async (call: () => unknown): Promise<string> => {
    const e = await failure(call);
    expect(e).toBeInstanceOf(OperationException);
    return e.message;
  };

  test("hiddenPathsAreLeftOutAndTheOutputIsGitsOwn", async () => {
    const r = await filter(listing(".env\0a.txt\0", "patch\n", "warning: x")).diff([...DIFF, RANGE], RANGE);
    expect(r.output).toBe("patch\n");
    expect(calls.at(-1)).toContain(":(top,literal,exclude).env");
    expect(calls.at(-1)).not.toContain(":(top,literal,exclude)a.txt");
  });

  test("aListingCutShortIsRefused", async () => {
    const f = filter(() => cut("a.txt\0b.txt\0c.t"));
    await refused(() => f.diff(DIFF, null));
    await refused(() => f.show(["show", RANGE], RANGE));
    expect(calls).not.toContainEqual(DIFF);
  });

  test("tooManyHiddenPathsAreRefused", async () => {
    const names = Array.from({ length: MAX_EXCLUDED + 1 }, (_, i) => `k${i}.key\0`).join("");
    expect(await refused(() => filter(() => separate(names)).diff([...DIFF, RANGE], RANGE))).toStartWith("git touches 1001 files");
  });

  test("aHiddenFileChangedWhileTheDiffRanFailsIt", async () => {
    let listings = 0;
    const f = filter(a => separate(!a.includes("--name-only") ? "+SECRET of b.key" : listings++ === 0 ? "a.txt\0" : "b.key\0a.txt\0"));
    expect(await refused(() => f.diff(DIFF, null))).toContain("changed while git ran");
    // Two fixed commits with nothing hidden can't change: no second listing.
    calls = [];
    await filter(listing("a.txt\0")).diff([...DIFF, RANGE], RANGE);
    expect(calls.filter(c => c.includes("--name-only"))).toHaveLength(1);
    for (const [rev, times] of [["HEAD", 2], ["HEAD..", 2], ["..HEAD", 2], ["A...B", 1], ["A..B", 1]] as const) {
      calls = [];
      await filter(listing("a.txt\0")).diff([...DIFF, rev], rev);
      expect(calls.filter(c => c.includes("--name-only")).length, rev).toBe(times);
    }
  });

  // A hidden name with a line break and ": " in it (git stores any bytes) refuses the call, and so does one that isn't UTF-8.
  test("everyWholeTokenIsChecked", async () => {
    for (const name of [Buffer.from("vault/\u00ff: \nx\0a.txt\0", "latin1"), Buffer.from("vault/x: \ny\0a.txt\0")]) {
      // git doesn't match the exclusion: the check listing still names it.
      const f = over(repo(a => a.includes("--name-only") ? separate(name) : separate("+SECRET")), p => p.startsWith("vault/"));
      await refused(() => f.diff([...DIFF, RANGE], RANGE));
      expect(calls.some(c => c[0] === "diff" && !c.includes("--name-only"))).toBeFalse();
    }
  });

  test("patchAndFileTextIsNeverEdited", async () => {
    const patch = "+require('dotenv').config({ path: '.env' })\n+env_file: \".env\"\n.env: .env.example\n    fix: load '.env' first\n";
    const r = await filter(listing("app.js\0", patch, ".netrc: Operation not permitted\n")).diff([...DIFF, RANGE], RANGE);
    expect([r.output, r.full]).toEqual([patch, patch]);
  });

  test("aFailedRunIsRefused", async () => {
    const f = (err: string): GitOutputFilter => filter(() => separate("", { exitCode: 128, stderr: err }));
    for (const [label, err] of [["fatal: ", "bad object .env"], ["error: ", "'a b.key' is odd"], ["", ".env: Operation not permitted"], ["fatal: ", "x (.env)"]] as const)
      expect(await refused(() => f(label + err).diff([...DIFF, RANGE], RANGE)), err).toBe(`git diff failed (exit 128): ${label}(a line about a file hidden from the agent)`);
    // The other lines say why.
    expect(await refused(() => f("warning: '.env' is odd\nfatal: the disk is full\n").status(["status"])))
      .toBe("git status failed (exit 128): warning: (a line about a file hidden from the agent)\nfatal: the disk is full");
    const long = await refused(() => f("error: '.env'\n".repeat(20_000) + "fatal: the disk is full\n").status(["status"]));
    expect(long.length).toBeLessThan(30_100);
    expect(long).toStartWith("git status failed (exit 128): ");
    expect(long).toEndWith("(a line about a file hidden from the agent)\nfatal: the disk is full");
    // Cut first, and then checked: only what is left counts, and the line that lost its start isn't shown.
    const cut = await refused(() => f("warning: no\n".repeat(9000) + `error: ${"y ".repeat(300)}open(z)\n` + "x\n".repeat(14_900)).status(["status"]));
    expect(cut).toStartWith("git status failed (exit 128): (1 line not shown: too much text to check for names of hidden files)\nx\n");
    expect(await refused(() => f("fatal: something").status(["status", "--porcelain=v1"]))).toBe("git status failed (exit 128): fatal: something");
  });

  test("statusRendersGitsLinesWithoutHiddenEntries", async () => {
    const z = ["## main...origin/main [ahead 1]", "?? new.txt", "?? .env", " M sub/a.key", "R  renamed.txt", ".env", "R  id.key", "notes.txt", "C  copy.key",
      "orig.txt", "RM both.txt", "was.txt", "?? sp ace.txt", "?? sub/", ""];
    const r = await filter(() => separate(z.join("\0"), { stderr: "warning: could not open directory '.aws/'" })).status(["status", "--porcelain=v1",
      "--branch"]);
    expect(r.output).toBe("## main...origin/main [ahead 1]\n?? new.txt\nA  renamed.txt\nD  notes.txt\nRM was.txt -> both.txt\n?? \"sp ace.txt\"\n?? sub/\n");
    expect(calls.at(-1)).toContain("-z");
    await refused(() => filter(() => separate("## main\0garbage\0")).status(["status"]));
  });

  test("aStatusCutShortDropsItsLastPartialEntry", async () => {
    const r = await filter(() => cut("## main\0?? a.txt\0?? .en")).status(["status"]);
    expect([r.full, r.truncated, r.fullTruncated]).toEqual(["## main\n?? a.txt\n", true, true]);
    expect((await filter(() => cut("## main\0R  new.txt\0")).status(["status"])).full).toBe("## main\n");
  });

  test("quotesAsGitDoes", async () => {
    expect(["a.txt", "sp ace", "t\tb\n\"q\"\\", "ü", "\u0001"].map(quote)).toEqual(["a.txt", "\"sp ace\"", "\"t\\tb\\n\\\"q\\\"\\\\\"", "\"\\303\\274\"",
      "\"\\001\""]);
    expect(quote(Buffer.from([0x64, 0xff]))).toBe("\"d\\377\"");
    expect((await filter(() => separate(Buffer.from("?? d\u00ff.txt\0", "latin1"))).status(["status"])).output).toBe("?? \"d\\377.txt\"\n");
  });

  test("findsThePathColonOutsideReflogBraces", async () => {
    expect(["HEAD:a", "HEAD@{0}:a", "main@{10:00}", ":0:a"].map(colon)).toEqual([4, 8, -1, 0]);
    await refused(() => filter(() => separate("")).commits("HEAD:.env..HEAD"));
    for (const [rev, all] of [["A^!", HASH + "^!"], ["A^@", HASH + "^@"], ["A^-2", HASH + "^-2"], ["A^-", HASH + "^-"], ["A^2", HASH],
      ["A..", `${HASH}..${HASH}`], ["A...B^!", `${HASH}...${HASH}`]] as const)
      expect(await filter(() => separate("")).commits(rev), rev).toBe(all);
  });

  // A rev is resolved once; every run of the call names the hashes, never the moving name.
  test("revsAreResolvedOnceForEveryRun", async () => {
    await filter(listing(".env\0a.txt\0")).diff([...DIFF, "main..HEAD"], "main..HEAD");
    await filter(listing(".env\0a.txt\0")).show(["show", "--format=medium", "main"], "main");
    const runs = calls.filter(c => c[0] === "diff" || c[0] === "show");
    for (const c of runs) {
      expect(c.filter(a => ["main", "main..HEAD", "main^{commit}"].includes(a))).toEqual([]);
      expect(c.some(a => a.startsWith(HASH))).toBeTrue();
    }
    // The show listing takes every parent of a merge, whatever log.diffMerges says.
    expect(runs.some(c => c[0] === "show" && c.includes("--diff-merges=separate"))).toBeTrue();
  });

  test("anExclusionGitDoesntMatchRefusesTheOutput", async () => {
    const f = over(repo(listing("cafe\u0301/.env\0a.txt\0", "+SECRET")));
    await refused(() => f.show(["show", "--format=medium", "HEAD"], "HEAD"));
    await refused(() => f.diff([...DIFF, RANGE], RANGE));
    expect(calls.some(c => !c.includes("--name-only") && (c[0] === "diff" || c[0] === "show"))).toBeFalse();
  });

  test("commitSwitchAndPullLinesNamingHiddenFilesAreFound", async () => {
    const f = filter(() => separate(""));
    for (const line of [" create mode 100644 src/.env", " delete mode 100644 a.key", " mode change 100644 => 100755 bin/run.key",
      " rename src/{notes.txt => .env} (100%)", " rename .env => notes.txt (100%)",
      " copy a.txt => b.key (90%)", "M\t.env", "D\t\"sp ace.key\"", " src/.env | 2 +-", " src/{a.txt => .env} | 0", " .../deep/folder/notes.txt | 2 +-",
        " .../x.txt | Bin 0 -> 3 bytes", " a | b.key  |  12 ++"])
      expect(namesHiddenFile(line, hidden), line).toBeTrue();
    for (const line of ["[main 1234abc] fix: load '.env' first", " create mode 100644 src/App.java", " rename a.txt => b.txt (100%)", "M\tsrc/App.java",
      " 2 files changed, 3 insertions(+)", "warning: \".env\" is odd"])
      expect(namesHiddenFile(line, hidden), line).toBeFalse();
    expect((await f.withoutHiddenNames(failed("[main 1] m\n create mode 100644 .env\n create mode 100644 a.txt\n"))).output).toBe("[main 1] m\n create mode 100644 a.txt\n");
    expect(sides("a/{ => b}/c")).toEqual(["a/c", "a/b/c"]);
  });

  test("onlyCheckedLinesOfALongMessageAreShown", async () => {
    let looks = 0;
    const f = over(() => separate("/ws\n\n"), p => { looks++; return hidden(p); });
    const r = await f.withoutHiddenNames(failed("remote: see .env\n" + Array.from({ length: 20_000 }, (_, i) => `remote: line w${i} of many\n`).join("")
      + "remote: at last .env\nremote: the end\n"));
    expect(looks).toBeLessThanOrEqual(11_000);
    expect(r.full).not.toContain(".env");
    expect(r.output).toEndWith(" of many\nremote: (a line about a file hidden from the agent)\nremote: the end\n");
    expect(r.output.split("\n")[0]).toContain("lines not shown");
    const long = await f.withoutHiddenNames(failed(`remote: ${"x ".repeat(20_000)}.env\nremote: after\n`));
    expect(long.output).toContain("1 line not shown");
    expect(long.output).toEndWith("remote: after\n");
    expect(long.output).not.toContain(".env");
  });

  test("the last line stays whole, however little is kept", async () => {
    const f = over(() => separate("/ws\n\n"), hidden, 20), all = "one\nfatal: .env\n";
    const r = await f.withoutHiddenNames({ ...failed(all), output: all.slice(-10), truncated: true });
    // It started inside the line.
    expect(r.output).toBe("(1 line not shown: too much text to check for names of hidden files)\n");
  });

  // Esc: no more looks at the disk.
  test("anInterruptEndsTheCheck", async () => {
    let looks = 0;
    const stop = new AbortController(), f = over(() => separate("/ws\n\n"), p => { if (++looks === 10) stop.abort(); return hidden(p); });
    const r = await Cancel.by(stop.signal, () =>
      f.withoutHiddenNames(failed("remote: .env\n" + "remote: a b c d\n".repeat(5) + "remote: " + "e f g ".repeat(50))));
    expect(looks).toBe(10);
    expect(r.output).not.toContain(".env");
  });

  // When git can't say where the workspace is in time, a name can't be told, so only lines that hold none are shown.
  test("withoutTheRepositoryNothingUncheckedIsShown", async () => {
    const text = "[main 1a2b3c4] m\n create mode 100644 .env\nremote: .env\n";
    for (const answer of [() => { throw new OperationException("git pull ran out of time"); }, () => separate("", { exitCode: 137, timedOut: true })]) {
      const r = await over(answer).withoutHiddenNames(failed(text));
      expect(r.output + r.full).not.toContain(".env");
      expect(r.output).toStartWith("[main 1a2b3c4] m\n");
    }
    const outside = over(() => separate("", { exitCode: 128, stderr: "fatal: not a git repository" }));
    expect((await outside.withoutHiddenNames(failed("fatal: not a git repository\nerror: '.env'\n"))).output).toBe("fatal: not a git repository\nerror: (a line about a file hidden from the agent)\n");
  });

  test("anExitCodeOfZeroWithoutARepositoryIsNone", async () => {
    expect(await over(() => separate("\n")).status(["status"])).toMatchObject({ exitCode: 128, output: "git rev-parse gave no repository folder\n" });
    expect(await over(() => separate("", { exitCode: 128 })).diff(DIFF, null)).toMatchObject({ exitCode: 128, output: "git found no repository\n" });
  });

  // The model gets the end of a long output, which can start inside a name.
  test("aLineCutInTheMiddleIsNotShown", async () => {
    const f = filter(() => separate("")), full = "error: 'src/.env' is odd\nerror: b\n";
    const r = await f.withoutHiddenNames(failed(full, { output: full.slice(full.indexOf("nv")), truncated: true }));
    expect(r.output).not.toContain("nv'");
    expect(r.output).toEndWith("error: b\n");
    expect((await f.withoutHiddenNames(failed(full, { output: "error: b\n", truncated: true }))).output).toBe("error: b\n");
  });

  test("hostileLinesTakeLinearTime", async () => {
    const f = filter(() => separate("")), n = 4000;
    const t0 = performance.now();
    for (const line of [" a" + " ".repeat(n), " " + "a | ".repeat(n / 4), " a |" + " 1".repeat(n / 2), "\"" + "\\\"".repeat(n / 2), "[" + "a ".repeat(n * 50),
      "[" + "abcd] ".repeat(n), "' ".repeat(n / 2)]) {
      namesHiddenFile(line, hidden);
      atOnce(mentions(line.slice(0, 4096), () => false));
      await f.withoutHiddenNames(failed(line));
    }
    expect(performance.now() - t0).toBeLessThan(1500);
    expect(() => tokens(Buffer.from("a\0b"), false, "git x")).toThrow("git x printed a listing that can't be read, so nothing is shown");
  });
});

// Spec 216 (D-250): through the file policy as the api passes it, git's output names and shows nothing the file calls hide: deny-listed
// files (not those in a build folder, D-251), JHarness's own folder and the home's credential files, renames and old commits included.
describe("HiddenGitOutputTest", () => {
  let tmp: string, ws: string, events: Event[], git: GitOperations, hides: (p: string) => boolean;
  /** A repository at `repo`, the workspace in it or the same, children hiding `home`'s files. */
  async function open(repo: string, workspace: string, home: string, deny: string[], password?: string): Promise<void> {
    ws = workspace;
    events = [];
    repository(repo);
    let sandbox = await boxOf(workspace, home);
    if (password !== undefined) sandbox = sandbox.withProxy(new ProxyRoute(3128, dir(tmp, "net") + "/proxy.sock", "u", password), []);
    git = await gitIn(ws, { sandbox, events });
    hides = policyFor(ws, home, deny);
  }
  const opened = (): Promise<void> => open(tmp + "/repo", dir(tmp, "repo"), dir(tmp, "home"), ["vault/**"]);
  beforeEach(() => { tmp = temp(); });
  const write = (path: string, text: string): string => file(`${ws}/${path}`, text);
  const commitAll = (message: string): void => { sh(ws, "add", "-A"); sh(ws, "commit", "-q", "-m", message); };
  const run = (req: Fields): Promise<ProcessResult> => git.run(req, hides);
  const clean = (r: ProcessResult, ...names: string[]): void => { for (const h of names) for (const t of [r.output, r.full]) expect(t).not.toContain(h); };
  const noSecretInEvents = (): void => { for (const e of events) expect(JSON.stringify(e.body), e.type).not.toContain("SECRET"); };
  /** Refused, or shown without a secret; its events hold none either way. */
  async function never(req: Fields, ...names: string[]): Promise<void> {
    events.length = 0;
    try { clean(await run(req), "SECRET", ...names); }
    catch (e) {
      expect(e).toBeInstanceOf(OperationException);
      expect((e as Error).message).not.toContain("SECRET");
    }
    noSecretInEvents();
  }
  async function refuse(req: Fields): Promise<string> {
    events.length = 0;
    const e = await failure(() => run(req));
    expect(e, JSON.stringify(req)).toBeInstanceOf(OperationException);
    noSecretInEvents();
    return e.message;
  }

  /** Visible and hidden files, changed in a second commit and once more on disk. */
  function history(): void {
    for (const [p, t] of [["a.txt", "A1\n"], [".env", "SECRET-ENV-1\n"], ["sub/server.key", "SECRET-KEY-1\n"], ["sub/b.txt", "B1\n"],
      ["vault/notes.txt", "SECRET-VAULT-1\n"]] as const) write(p, t);
    commitAll("one");
    const again = (n: number): void => { for (const [p, t] of [["a.txt", "A"], [".env", "SECRET-ENV-"], ["sub/server.key", "SECRET-KEY-"],
      ["vault/notes.txt", "SECRET-VAULT-"]] as const) write(p, `${t}${n}\n`); };
    again(2);
    commitAll("two");
    write(".env", "SECRET-ENV-3\n");
    commitAll("only hidden");
    again(4);
    write("a.txt", "A3\n");
  }
  const HIDDEN = [".env", "server.key", "vault", "SECRET"];

  test("showLeavesOutTheHiddenFilesACommitTouched", async () => {
    await opened();
    history();
    const shows = async (rev: string, stat: boolean, ...has: string[]): Promise<string> => {
      const r = await run({ op: "show", rev, stat });
      expect(r.exitCode).toBe(0);
      for (const h of has) expect(r.output).toContain(h);
      clean(r, ...HIDDEN);
      return r.output;
    };
    await shows("HEAD~1", false, "two", "+A2");
    await shows("HEAD~1", true, "a.txt", "1 file changed");
    await shows("HEAD~2", true, "a.txt", "sub/b.txt");
    expect(await shows("HEAD", false, "only hidden")).not.toContain("diff --git"); // it keeps its header and shows no change
    await shows("HEAD~2..HEAD", false, "only hidden", "two");
    // The same commits, unfiltered, do name them: the test would catch a filter that did nothing.
    expect((await git.run({ op: "show", rev: "HEAD~1" })).output).toContain("SECRET-ENV-2");
    events.length = 0;
    await run({ op: "show", rev: "HEAD~1" });
    noSecretInEvents();
  });

  test("diffLeavesOutChangedHiddenFiles", async () => {
    await opened();
    history();
    for (const req of [{}, { stat: true }, { rev: "HEAD" }, { rev: "HEAD~2..HEAD" }, { rev: "HEAD~2...HEAD", stat: true }, { rev: "HEAD~2", paths: ["."] },
      { rev: "HEAD~2", paths: ["sub", "vault"] }]) {
      events.length = 0;
      const r = await run({ op: "diff", ...req });
      expect(r.exitCode).toBe(0);
      clean(r, ...HIDDEN);
      noSecretInEvents();
      if (req.paths?.length !== 2) expect(r.output, JSON.stringify(req)).toContain("a.txt");
    }
    sh(ws, "add", "-A");
    const staged = await run({ op: "diff", staged: true });
    expect(staged.output).toContain("+A3");
    clean(staged, ...HIDDEN);
    // Nothing visible changed: an empty diff, not a hidden one.
    write("a.txt", "A2\n");
    sh(ws, "add", "a.txt");
    sh(ws, "commit", "-q", "-m", "back");
    write(".env", "SECRET-ENV-5\n");
    expect(await run({ op: "diff" })).toMatchObject({ exitCode: 0, output: "" });
  });

  test("renamesInvolvingAHiddenFileShowOnlyTheVisibleSide", async () => {
    await opened();
    write(".env", "SECRET-ENV-R\n");
    write("notes.txt", "NOTES\nline2\nline3\n");
    write("keep.txt", "KEEP\n");
    commitAll("one");
    sh(ws, "mv", ".env", "renamed.txt");
    sh(ws, "mv", "notes.txt", "id_rsa");
    const st = await run({ op: "status" });
    expect(st.output).toContain("A  renamed.txt");
    expect(st.output).toContain("D  notes.txt");
    clean(st, ".env", "id_rsa", "->");
    const both = async (req: Fields, ...not: string[]): Promise<void> => {
      const d = await run(req);
      for (const n of ["renamed.txt", "notes.txt"]) expect(d.output, JSON.stringify(req)).toContain(n);
      clean(d, ".env", "id_rsa", "rename from", ...not);
    };
    for (const stat of [false, true]) await both({ op: "diff", staged: true, stat });
    sh(ws, "commit", "-q", "-m", "renames");
    for (const req of [{ op: "show", rev: "HEAD" }, { op: "show", rev: "HEAD", stat: true }, { op: "diff", rev: "HEAD~1..HEAD" },
      { op: "diff", rev: "HEAD~1", stat: true }]) await both(req, "=>");
    // A rename between two visible names is still a rename.
    sh(ws, "mv", "keep.txt", "kept.txt");
    expect((await run({ op: "status" })).output).toContain("R  keep.txt -> kept.txt");
  });

  test("statusLeavesOutHiddenEntriesAndKeepsGitsLines", async () => {
    await opened();
    history();
    for (const p of ["new.key", "vault/more.txt", "sp ace.txt", "ünï.txt", "tab\there.txt", "q\"uote.txt"]) write(p, "SECRET?\n");
    rmSync(ws + "/sub/server.key");
    const st = await run({ op: "status" }), plain = (await git.run({ op: "status" })).output;
    expect(st.output).toBe(plain.split(/(?<=\n)/).filter(l => !/\.env|\.key|vault/.test(l)).join(""));
    clean(st, ...HIDDEN, "new.key");
    expect(st.output).toContain("?? \"sp ace.txt\"");
    expect(st.output).toStartWith("## main\n");
    clean(await run({ op: "status", paths: ["sub"] }), ...HIDDEN);
  });

  // As the file calls read them; those beside them, in a folder the deny list names above a target, and behind a link named target stay out.
  test("denyListedFilesInBuildFoldersShow", async () => {
    await opened();
    const all = (n: number): void => { for (const [p, t] of [["target/classes/server.key", "BUILT-KEY-"], ["target/classes/App.class", "CLASS"],
      ["node_modules/pkg/test/k.pem", "BUILT-PEM-"], ["vault/target/v.key", "SECRET-VAULT-"], ["conf/server.key", "SECRET-CONF-"]]) write(p!, `${t}${n}\n`); };
    all(1);
    commitAll("build");
    all(2);
    write("node_modules/pkg/test/new.pem", "BUILT-PEM-NEW\n");
    for (const req of [{ op: "status" }, { op: "diff" }, { op: "diff", stat: true }, { op: "show", rev: "HEAD" }, { op: "show", rev: "HEAD:target/classes" }]) {
      const r = await run(req);
      clean(r, "SECRET", "v.key", "conf/server.key");
      expect(r.output).toContain("server.key");
    }
    const diff = (await run({ op: "diff" })).output;
    expect(diff).toContain("BUILT-KEY-2");
    expect(diff).toContain("BUILT-PEM-2");
    expect((await run({ op: "status" })).output).toContain("node_modules/pkg/test/");
    expect((await run({ op: "show", rev: "HEAD" })).output).toContain("BUILT-KEY-1");
    expect((await run({ op: "show", rev: "HEAD:target/classes/server.key" })).output).toBe("BUILT-KEY-1\n");
    for (const p of ["conf/server.key", "vault/target/v.key"]) await refuse({ op: "show", rev: "HEAD:" + p });
    // The same folder swapped for a link: no build folder, so its files stay out again.
    renameSync(ws + "/target", ws + "/target-real");
    link(ws + "/target", ws + "/target-real");
    clean(await run({ op: "show", rev: "HEAD" }), "target/classes/server.key", "BUILT-KEY");
    await refuse({ op: "show", rev: "HEAD:target/classes/server.key" });
  });

  test("revsThatReachHiddenFilesAreRefusedOrFiltered", async () => {
    await opened();
    history();
    const blob = sh(ws, "rev-parse", "HEAD:.env"), tree = sh(ws, "rev-parse", "HEAD:sub");
    for (const rev of ["HEAD~1:.env..HEAD:.env", "HEAD:.env", blob]) await refuse({ op: "diff", rev });
    // A rev that begins with a colon is refused as a rev already.
    for (const rev of ["HEAD:.env", "HEAD:./.env", "HEAD:sub/../.env", ":.env", ":0:.env", "HEAD@{0}:.env", "HEAD:sub/server.key", "HEAD:vault",
      "HEAD:vault/notes.txt", "HEAD:../x", blob, tree, "HEAD^{tree}", ":/two", "HEAD^!", "no-such-rev"])
      await refuse({ op: "show", rev });
    const top = await run({ op: "show", rev: "HEAD:" });
    expect(top.output).toBe("tree HEAD:\n\na.txt\nsub/\n");
    expect((await run({ op: "show", rev: "HEAD~1:sub" })).output).toBe("tree HEAD~1:sub\n\nb.txt\n");
    expect((await run({ op: "show", rev: "HEAD:a.txt" })).output).toBe("A2\n");
    sh(ws, "tag", "-a", "-m", "tagged", "v1", "HEAD~1");
    const tag = await run({ op: "show", rev: "v1" });
    for (const has of ["tagged", "+A2"]) expect(tag.output).toContain(has);
    clean(tag, ...HIDDEN);
    // The original hands it to git, whose answer tells whether there is such a path.
    await refuse({ op: "log", rev: "HEAD:.env" });
    const walk = await run({ op: "log", max: 10 });
    expect(walk.output).toContain("only hidden");
    clean(walk, ".env", "server.key", "SECRET");
  });

  // The workspace is a home whose repository tracks files in .jharness (D-248).
  test("pathsInTheJharnessFolderStayOut", async () => {
    const home = dir(tmp, "home");
    await open(home, home, home, []);
    write(".jharness/settings.json", "{\"k\": \"SECRET-SETTINGS-1\"}\n");
    write(".jharness/agents/a.md", "SECRET-AGENT\n");
    write("notes.txt", "N1\n");
    commitAll("dotfiles");
    write(".jharness/settings.json", "{\"k\": \"SECRET-SETTINGS-2\"}\n");
    write("notes.txt", "N2\n");
    commitAll("two");
    write(".jharness/secrets", "SECRET-NEW\n");
    write("notes.txt", "N3\n");
    for (const req of [{ op: "status" }, { op: "diff" }, { op: "diff", rev: "HEAD~1", stat: true }, { op: "show", rev: "HEAD" },
      { op: "show", rev: "HEAD~1", stat: true }, { op: "show", rev: "HEAD:" }, { op: "log" }]) {
      const r = await run(req);
      clean(r, ".jharness", "SECRET");
      if (req.op !== "log") expect(r.output).toContain("notes.txt");
    }
    for (const p of [".jharness/settings.json", ".JHARNESS/settings.json", ".jharness"]) await refuse({ op: "show", rev: "HEAD:" + p });
  });

  // The child sees credential files as empty stand-ins, so an unfiltered diff would print their old text as removed lines.
  test("homeCredentialFilesStayOutOfGitOutput", async () => {
    const home = dir(tmp, "home");
    await open(home, home, home, []);
    const all = (n: number): void => { for (const [p, t] of [[".aws/credentials", "SECRET-AWS-"], [".netrc", "SECRET-NETRC-"],
      [".config/gh/hosts.yml", "SECRET-GH-"], [".config/other.txt", "O"], [".git-credentials", "SECRET-GITCRED-"]]) write(p!, `${t}${n}\n`); };
    all(1);
    commitAll("dotfiles");
    all(2);
    commitAll("two");
    write(".netrc", "SECRET-NETRC-3\n");
    write(".config/other.txt", "O3\n");
    for (const [req, has] of [[{ op: "status" }, "other.txt"], [{ op: "diff" }, "other.txt"], [{ op: "diff", stat: true }, "other.txt"],
      [{ op: "diff", rev: "HEAD~1..HEAD" }, "other.txt"], [{ op: "show", rev: "HEAD" }, "other.txt"],
      [{ op: "show", rev: "HEAD~1", stat: true }, "other.txt"], [{ op: "show", rev: "HEAD:" }, ".config/"],
        [{ op: "show", rev: "HEAD:.config" }, "other.txt"]] as const) {
      events.length = 0;
      const r = await run(req);
      clean(r, ".aws", ".netrc", "gh/", "hosts.yml", ".git-credentials", "SECRET");
      expect(r.output, JSON.stringify(req)).toContain(has);
      noSecretInEvents();
    }
    for (const p of [".aws/credentials", ".netrc", ".config/gh/hosts.yml", ".config/gh", ".git-credentials"]) await refuse({ op: "show", rev: "HEAD:" + p });
  });

  test("aRepositoryAboveTheWorkspaceHidesItsFilesToo", async () => {
    const repo = dir(tmp, "repo"), sub = dir(repo, "sub");
    await open(repo, sub, dir(tmp, "home"), []);
    const all = (n: number): void => { file(repo + "/.env", `SECRET-TOP-${n}\n`); file(sub + "/.env", `SECRET-SUB-${n}\n`); file(sub + "/a.txt", `A${n}\n`); };
    all(1);
    sh(repo, "add", "-A");
    sh(repo, "commit", "-q", "-m", "one");
    all(2);
    // On Linux the child's root may not hold the repository above the workspace: git then finds none.
    for (const req of [{ op: "status" }, { op: "diff" }, { op: "show", rev: "HEAD" }]) await never(req, ".env");
    for (const rev of ["HEAD:./.env", "HEAD:sub/.env", "HEAD:.env"]) {
      let said: string;
      try {
        const r = await run({ op: "show", rev });
        expect(r.exitCode, rev).not.toBe(0);
        said = r.output;
      } catch (e) { expect(said = (e as Error).message).toContain("hides"); }
      expect(said).not.toContain("SECRET");
    }
  });

  // diff.submodule=diff would print a submodule's own diff, hidden files included.
  test("aSubmodulesInnerDiffShowsNothing", async () => {
    await opened();
    const sub = repository(ws + "/sub"), inner = (n: number): void => { file(sub + "/.env", `SECRET-SUB-${n}\n`); file(sub + "/in.txt", `IN${n}\n`); };
    inner(1);
    sh(sub, "add", "-A");
    sh(sub, "commit", "-q", "-m", "inner one");
    write("a.txt", "A1\n");
    sh(ws, "add", "a.txt", "sub");
    sh(ws, "commit", "-q", "-m", "outer one");
    inner(2);
    sh(sub, "commit", "-q", "-am", "inner two");
    sh(ws, "add", "sub");
    sh(ws, "commit", "-q", "-m", "outer two");
    file(sub + "/.env", "SECRET-SUB-3\n");
    sh(ws, "config", "diff.submodule", "diff");
    for (const req of [{ op: "show", rev: "HEAD" }, { op: "show", rev: "HEAD", stat: true }, { op: "diff", rev: "HEAD~1..HEAD" }, { op: "diff", rev: "HEAD~1" },
      { op: "diff" }]) clean(await run(req), ".env", "SECRET", "IN2");
  });

  /** Two commits on a branch, each with a file at a name of any bytes and a.txt, written with git fast-import. */
  function oddCommits(branch: string, path: Buffer): void {
    const name = `"${[...path].map(c => c < 0x20 || c >= 0x7f || c === 0x22 || c === 0x5c ? "\\" + c.toString(8).padStart(3, "0") : String.fromCharCode(c)).join("")}"`;
    const blob = (at: string, text: string): string => `M 100644 inline ${at}\ndata ${Buffer.byteLength(text)}\n${text}\n`;
    const r = tryGit(ws, ["fast-import", "--quiet", "--force"], [1, 2].map(n =>
      `commit refs/heads/${branch}\ncommitter T <t@example.invalid> ${1_700_000_000 + n} +0000\ndata 4\nodd${n}\n${n === 1 ? "deleteall\n" : ""}${blob(name, `SECRET-ODD-${n}\n`)}${blob("a.txt", `A${n}\n`)}`).join(""));
    expect(r.text).toBe("");
  }

  // A stored name that isn't UTF-8, or is decomposed (which macOS's git composes): an exclusion git doesn't match must not let its text through.
  test("aHiddenFileUnderANameThatDoesntRoundTripShowsNothing", async () => {
    await opened();
    for (const folder of [Buffer.from([0x64, 0xff]), Buffer.from("cafe\u0301"), Buffer.from("caf\u00e9")]) {
      oddCommits("odd", Buffer.concat([folder, Buffer.from("/.env")]));
      for (const req of [{ op: "show", rev: "odd" }, { op: "show", rev: "odd~1", stat: true }, { op: "show", rev: "odd~1..odd" },
        { op: "diff", rev: "odd~1..odd" }, { op: "diff", rev: "odd" }, { op: "show", rev: "odd:" }]) await never(req);
    }
  });

  test("everyRunOfACallReadsTheSameCommits", async () => {
    await opened();
    history();
    const head = sh(ws, "rev-parse", "HEAD");
    events.length = 0;
    await run({ op: "show", rev: "main" });
    await run({ op: "diff", rev: "main~2..main" });
    const printing = argvs(events).filter(a => a.includes("show") || a.includes("diff"));
    for (const a of printing) {
      expect(a.filter(x => ["main", "main~2..main", "main^{commit}"].includes(x))).toEqual([]);
      expect(a.some(x => x.includes(head))).toBeTrue();
    }
    expect(printing.length).toBeGreaterThanOrEqual(4); // listing, output and check runs
  });

  test("commitAndSwitchNameNoHiddenFile", async () => {
    await opened();
    write("a.txt", "A1\n");
    write(".env", "SECRET-1\n");
    commitAll("one");
    sh(ws, "branch", "other");
    for (const p of ["src/.env", "src/App.java", "src/old.txt"]) write(p, p + "\n");
    sh(ws, "add", "src");
    const c = await run({ op: "commit", message: "add src" });
    expect(c.exitCode).toBe(0);
    expect(c.output).toContain("src/App.java");
    expect(c.output.replace(/^1 file in this commit is hidden.*$/m, "")).not.toContain(".env");
    sh(ws, "mv", "src/old.txt", "src/id_rsa");
    clean(await run({ op: "commit", message: "move" }), "id_rsa");
    write(".env", "SECRET-2\n");
    write("a.txt", "A2\n");
    const sw = await run({ op: "switch", branch: "other" });
    expect(sw.exitCode).toBe(0);
    expect(sw.output).toContain("a.txt");
    clean(sw, ".env", "SECRET");
  });

  test("aHiddenNameWithALineBreakIsCheckedWhole", async () => {
    await opened();
    oddCommits("odd", Buffer.concat([Buffer.from("vault/"), Buffer.from([0xff]), Buffer.from(": \nx")]));
    oddCommits("plain", Buffer.from("vault/y: \nz"));
    for (const req of [{ op: "show", rev: "odd" }, { op: "diff", rev: "odd~1..odd" }, { op: "show", rev: "plain" }, { op: "diff", rev: "plain~1..plain" },
      { op: "diff", rev: "plain~1..plain", stat: true }]) await never(req);
  });

  // Patch, file and commit text is git's own, whatever it says.
  test("patchFileAndCommitTextIsNeverEdited", async () => {
    await opened();
    const app = "require('dotenv').config({ path: '.env' })\nconsole.log(1)\n", compose = "services:\n  web:\n    env_file: \".env\"\n";
    write("app.js", app);
    write("compose.yml", compose);
    write("Makefile", ".env: .env.example\n\tcp .env.example .env\n");
    sh(ws, "add", "-A");
    sh(ws, "commit", "-q", "-m", "fix: load '.env' first", "-m", ".env: read at start");
    const show = (await run({ op: "show", rev: "HEAD" })).output;
    for (const line of ["+require('dotenv').config({ path: '.env' })", "+    env_file: \".env\"", "+.env: .env.example", "    fix: load '.env' first",
      "    .env: read at start"]) expect(show).toContain(line + "\n");
    expect((await run({ op: "show", rev: "HEAD:compose.yml" })).output).toBe(compose);
    expect((await run({ op: "show", rev: "HEAD:app.js" })).output).toBe(app);
    write("app.js", app + "// path: '.env'\n");
    expect((await run({ op: "diff" })).output).toContain("+// path: '.env'\n");
  });

  test("aMergeIsFilteredWhateverLogDiffMergesSays", async () => {
    await opened();
    write("a.txt", "A1\n");
    write(".env", "SECRET-M-1\n");
    commitAll("one");
    sh(ws, "switch", "-q", "-c", "side");
    write(".env", "SECRET-M-2\n");
    commitAll("side");
    sh(ws, "switch", "-q", "main");
    write("a.txt", "A2\n");
    commitAll("main two");
    sh(ws, "merge", "-q", "--no-edit", "--no-ff", "side");
    for (const mode of ["remerge", "first-parent", "separate", "combined"]) {
      sh(ws, "config", "log.diffMerges", mode);
      for (const req of [{ rev: "HEAD" }, { rev: "HEAD", stat: true }, { rev: "HEAD~1..HEAD", stat: true }]) {
        events.length = 0;
        clean(await run({ op: "show", ...req }), ".env", "SECRET");
        noSecretInEvents();
      }
    }
  });

  test("statusWritesANameThatIsntUtf8AsGitDoes", async () => {
    await opened();
    write("a.txt", "A\n");
    const blob = sh(ws, "hash-object", "-w", "a.txt");
    expect(tryGit(ws, ["update-index", "--index-info"],
      Buffer.concat([Buffer.from(`100644 ${blob}\td`), Buffer.from([0xff]), Buffer.from(".txt\n")])).code).toBe(0);
    expect((await run({ op: "status" })).output).toContain("AD \"d\\377.txt\"\n");
  });

  test("aStatNeverShortensANamePastADenyGlob", async () => {
    await opened();
    const deep = `vault/${"d".repeat(120)}/notes.txt`, shown = `docs/${"e".repeat(120)}/notes.txt`;
    for (const n of ["one", "two"]) {
      write(deep, `SECRET-DEEP-${n}\n`);
      write(shown, n + "\n");
      commitAll(n);
    }
    for (const req of [{ op: "diff", rev: "HEAD~1..HEAD", stat: true }, { op: "show", rev: "HEAD", stat: true }]) {
      const r = await run(req);
      expect(r.output).toContain(` ${shown} `);
      clean(r, "vault", ".../", "d".repeat(40));
    }
  });

  // Globs written composed hide names that git stores and prints decomposed, and the other way round.
  test("denyGlobsMatchNamesWhateverTheirUnicodeNormalization", async () => {
    for (const [globs, names] of [["NFC", "NFD"], ["NFD", "NFC"]] as const) {
      const repo = dir(tmp, "repo-" + globs);
      await open(repo, repo, dir(tmp, "home-" + globs), ["données/**", "*.clé"].map(s => s.normalize(globs)));
      sh(ws, "config", "core.precomposeunicode", "false");
      const folder = "données".normalize(names), key = "sub/a.clé".normalize(names);
      const all = (n: number): void => { write("a.txt", `A${n}\n`); write(folder + "/notes.txt", `SECRET-NFD-${n}\n`); write(key, `SECRET-KEY-${n}\n`); };
      all(1);
      commitAll("one");
      all(2);
      commitAll("two");
      all(3);
      write(folder + "/new.txt", "SECRET-NFD-NEW\n");
      expect([hides(folder + "/notes.txt"), hides(key)]).toEqual([true, true]);
      for (const req of [{ op: "status" }, { op: "diff" }, { op: "diff", stat: true }, { op: "diff", rev: "HEAD~1..HEAD" },
        { op: "diff", rev: "HEAD~1..HEAD", stat: true }, { op: "show", rev: "HEAD" }, { op: "show", rev: "HEAD", stat: true }, { op: "log" }]) {
        events.length = 0;
        const r = await run(req);
        expect(r.exitCode).toBe(0);
        clean(r, "SECRET", "notes.txt", "new.txt", "a.cl");
        if (req.op !== "log") expect(r.output).toContain("a.txt");
        noSecretInEvents();
      }
      // The request's rev takes ASCII names only, so this one never reaches git.
      await refuse({ op: "show", rev: `HEAD:${folder}/notes.txt` });
    }
  });

  // T-34, D-025: output that is read apart from the error stream hides the proxy password as every other run does.
  test("filteredOutputHidesTheProxyPassword", async () => {
    const password = "PROXY-PASSWORD-0123456789-ABCDEF";
    await open(tmp + "/repo", dir(tmp, "repo"), dir(tmp, "home"), ["vault/**"], password);
    const all = (a: string, n: number): void => { write("a.txt", a + "\n"); write("vault/notes.txt", `SECRET-VAULT-${n}\n`); };
    all("A1", 1);
    commitAll("one");
    all("A2 " + password, 2);
    commitAll("two " + password);
    write("a.txt", `A3 ${password} again\n`);
    for (const req of [{ op: "diff" }, { op: "diff", rev: "HEAD~1..HEAD" }, { op: "show", rev: "HEAD" }, { op: "show", rev: "HEAD:a.txt" }, { op: "log" }]) {
      events.length = 0;
      const r = await run(req);
      expect(r.exitCode).toBe(0);
      clean(r, password, "vault", "SECRET");
      expect(r.output).toContain("***");
      expect(JSON.stringify(events.map(e => e.body))).not.toContain(password);
      noSecretInEvents();
    }
    expect((await run({ op: "diff" })).output).toContain("+A3 *** again");
  });

  // macOS's file system ignores case, so an index entry .ENV is the file .env there; on Linux it is a file of its own.
  test.if(MAC)("anotherSpellingOfAHiddenFileStaysOutOnMacOs", async () => {
    await open(tmp + "/repo", dir(tmp, "repo"), dir(tmp, "home"), ["vault/**", "passwords/**", "config/**"]);
    write("a.txt", "A1\n");
    commitAll("one");
    write("a.txt", "A2\n");
    const entry = (from: string, text: string, ...as: string[]): void => {
      write(from, text);
      const blob = sh(ws, "hash-object", "-w", from);
      for (const a of as) sh(ws, "update-index", "--add", "--cacheinfo", `100644,${blob},${a}`);
    };
    entry(".env", "SECRET-DOTENV\n", ".ENV");
    entry("vault/notes.txt", "SECRET-VAULT\n", "VAULT/notes.txt");
    // APFS folds case fully, so paßwords is passwords; conﬁg is config, with no file on disk.
    entry("passwords/x.txt", "SECRET-PASSWORDS\n", "pa\u00dfwords/x.txt", "con\ufb01g/a.txt");
    for (const p of [".ENV", "VAULT/notes.txt", "pa\u00dfwords/x.txt", "con\ufb01g/a.txt"]) expect(hides(p), p).toBeTrue();
    const names = [".ENV", ".env", "VAULT", "vault", "SECRET", "words", "con"],
      before = [{ op: "status" }, { op: "diff" }, { op: "diff", staged: true }, { op: "diff", staged: true, stat: true }];
    const check = async (reqs: Fields[], not: string[]): Promise<void> =>
      { for (const req of reqs) { events.length = 0; clean(await run(req), ...not); noSecretInEvents(); } };
    await check(before, names);
    sh(ws, "commit", "-q", "-m", "two");
    await check([{ op: "show", rev: "HEAD" }, { op: "show", rev: "HEAD", stat: true }, { op: "diff", rev: "HEAD~1..HEAD" }, { op: "status" }], names);
    await refuse({ op: "show", rev: "HEAD:.ENV" });
    // A repository at the home: JHarness's folder and a credential file, as index entries in another case.
    const home = dir(tmp, "home2");
    await open(home, home, home, []);
    write("notes.txt", "N1\n");
    commitAll("one");
    entry(".jharness/settings.json", "{\"k\": \"SECRET-SETTINGS\"}\n", ".JHARNESS/settings.json");
    entry(".netrc", "SECRET-NETRC\n", ".NETRC");
    await check(before, [".JHARNESS", ".jharness", ".NETRC", ".netrc", "SECRET"]);
  });
});
