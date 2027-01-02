// What api.git shows of files that the file policy hides: nothing, whatever git answers, and everything else as git gave it. With git itself but without the
// sandbox (test/support/baregit.ts), and over answers that no git gives on demand.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Fields } from "../../src/events/json.ts";
import { COMMITTED, colon, GitOutputFilter, MAX_EXCLUDED, quote, STAGED } from "../../src/process/gitoutputfilter.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import type { ProcessResult, Separate } from "../../src/process/runner.ts";
import { bareGit } from "../support/baregit.ts";
import { commitFile, holds, repository, sh } from "../support/git.ts";
import { cleanUp, file, temp } from "../support/help.ts";

afterEach(cleanUp);
/** Hidden: .env and *.key anywhere, as the deny list would have them. */
const hidden = (p: string): boolean => /(^|\/)(\.env|[^/]*\.key)$/.test(p);
/** The message of a call that is refused. */
async function refused(call: () => Promise<unknown>): Promise<string> {
  const r = await call().then(x => ({ x }), (e: unknown) => e);
  if (!(r instanceof OperationException)) throw r instanceof Error ? r : new Error("not refused: " + JSON.stringify(r));
  return r.message;
}

describe("with git", () => {
  let ws: string;
  beforeEach(() => { ws = repository(temp() + "/ws"); });
  const here = (...args: string[]): string => sh(ws, ...args), run = (req: Fields): Promise<ProcessResult> => bareGit(ws).git.run(req, hidden);
  const put = (...all: [path: string, text: string][]): void => { for (const [p, t] of all) file(`${ws}/${p}`, t); };
  const commit = (message: string): void => { here("add", "-A"); here("commit", "-q", "-m", message); };

  test("a range shows each commit, also one that changed only hidden files, and none of those", async () => {
    put(["a.txt", "A1\n"], [".env", "SECRET1\n"]);
    commit("one");
    put(["a.txt", "A2\n"], ["sub/b.key", "SECRET2\n"]);
    commit("two");
    put([".env", "SECRET3\n"]);
    commit("only hidden");
    for (const req of [{ op: "show", rev: "HEAD~2..HEAD" }, { op: "show", rev: "HEAD~2..HEAD", stat: true }]) {
      const { output } = await run(req);
      for (const has of ["    two\n", "    only hidden\n", "a.txt"]) expect(output).toContain(has);
      expect(output).not.toMatch(/SECRET|\.env|b\.key/);
    }
    put(["a.txt", "A3\n"], [".env", "SECRET4\n"]);
    for (const req of [{}, { stat: true }, { rev: "HEAD" }, { rev: "HEAD~2" }, { paths: ["."] }, { paths: [".", ".env"] }]) {
      const { output } = await run({ op: "diff", ...req });
      expect(output, JSON.stringify(req)).toContain("a.txt");
      expect(output, JSON.stringify(req)).not.toMatch(/SECRET|\.env|b\.key/);
    }
    expect((await run({ op: "diff", paths: [".env"] })).output).toBe("");
  });

  // Each of these means something else to git when it isn't taken as it stands.
  test("a path of the call is a file's name and nothing else", async () => {
    const names = [":a.txt", "[a].txt", "*.txt", ":(top)b", ":!a.txt"];
    put(["a.txt", "1\n"], ["--", "1\n"], ["--submodule=short", "1\n"], [".env", "SECRET1\n"], ...names.map((n): [string, string] => [n, "1\n"]));
    commit("one");
    put(["a.txt", "2\n"], ["--", "2\n"], ["--submodule=short", "2\n"], [".env", "SECRET2\n"], ...names.map((n): [string, string] => [n, "2\n"]));
    const shown = (diff: string): string[] => diff.split("\n").filter(l => l.startsWith("+++ b/")).map(l => l.slice(6).replace(/\t$/, ""));
    for (const n of names) {
      expect((await run({ op: "status", paths: [n] })).output.split("\n").slice(1), n).toEqual([` M ${n}`, ""]);
      for (const paths of [[n], [n, ".env"]]) for (const more of [{}, { rev: "HEAD" }]) expect(shown((await run({ op: "diff", paths, ...more })).output), paths.join()).toEqual([n]);
    }
    // To git alone ":b.key" is another way to write b.key, which isn't there.
    put([":b.key", "SECRET1\n"]);
    here("--literal-pathspecs", "add", ":b.key");
    put([":b.key", "SECRET2\n"]);
    for (const more of [{}, { rev: "HEAD" }, { staged: true }]) expect((await run({ op: "diff", paths: [":b.key"], ...more })).output).toBe("");
    expect((await run({ op: "status", paths: [":b.key"] })).output).not.toContain("key");
  });

  test("a name is written in status as git writes it", async () => {
    // A disk may take a capital for the small letter.
    const odd = Array.from({ length: 127 }, (_, i) => String.fromCharCode(i + 1)).filter(c => c !== "/" && c !== "." && !/[A-Z]/.test(c));
    put(...odd.map((c): [string, string] => [c, ""]), ...odd.map((c): [string, string] => [`a${c}b`, ""]), ["é\u{1f600}", ""]);
    const own = (await run({ op: "status" })).output.split("\n").slice(1);
    // Without -z git puts the names with a space in quotes too, as this does.
    expect(own).toEqual(here("-c", "core.quotePath=true", "status", "--porcelain=v1").split("\n").concat(""));
    expect(own).toContain("?? x");
    expect([quote("a!b"), quote("a\x7fb")]).toEqual(["a!b", '"a\\177b"']);
  });

  test("what isn't a commit is shown by its path, which can be checked, and not by another name", async () => {
    put(["a.txt", "A\n"], [".env", "SECRET\n"]);
    commit("one");
    const blob = here("rev-parse", "HEAD:.env"), tree = here("rev-parse", "HEAD^{tree}");
    for (const [tag, of] of [["blobtag", blob], ["treetag", tree]] as const) here("tag", "-a", "-m", "x", tag, of);
    here("tag", "plain", blob);
    const by = (rev: string, what: string): string => `"rev" ${rev} names a ${what} by its hash, which can't be checked against the file policy; show it as REV:PATH, such as HEAD:src/App.java (HEAD: for the top folder)`;
    const tagged = (rev: string, what: string): string => `"rev" ${rev} is a tag of a ${what}, not of a commit; show a file or folder as REV:PATH, such as HEAD:src/App.java`;
    for (const [rev, why] of [[blob, by(blob, "file")], [tree, by(tree, "folder")], ["plain", by("plain", "file")], ["blobtag", tagged("blobtag", "blob")], ["treetag", tagged("treetag", "tree")],
      ["none", '"rev" must name a commit, a tag, a range of commits or REV:PATH; git found no commit none'],
      ["none..HEAD", '"rev" must name commits, such as main or main..HEAD; git found no commit none'],
      ["HEAD:.env", '"rev" names .env, which the file policy hides (the deny list, JHarness\'s own folder or a credential file)'],
      ["HEAD:none", '"rev" HEAD:none names no file or folder git has'], ["HEAD:..", '"rev" names .., which is outside the repository'], ["HEAD:../x", '"rev" names ../x, which is outside the repository'],
      ["HEAD:a/../../x", '"rev" names a/../../x, which is outside the repository']] as const) expect(await refused(() => run({ op: "show", rev })), rev).toBe(why);
    expect(await refused(() => run({ op: "diff", rev: "HEAD:.env..HEAD:a.txt" }))).toContain('"rev" must name commits, such as main or main..HEAD; to see a file at a commit');
    expect((await run({ op: "show", rev: "HEAD:a.txt" })).output).toBe("A\n");
    expect((await run({ op: "show", rev: "HEAD:" })).output).toBe("tree HEAD:\n\na.txt\n");
  });

  test("a branch may be called with a brace, and its files are still asked for by their path", async () => {
    put(["a.txt", "A\n"], [".env", "SECRET\n"]);
    commit("one");
    here("branch", "a}b");
    expect((await run({ op: "show", rev: "a}b:a.txt" })).output).toBe("A\n");
    expect(await refused(() => run({ op: "show", rev: "a}b:.env" }))).toContain('"rev" names .env, which the file policy hides');
    expect(["a}b:c", "a{b:c", "a{b}:c", ":c"].map(colon)).toEqual([3, -1, 4, 0]);
  });

  test("an answer that there is no repository comes as git gives it", async () => {
    const none = temp(), b = bareGit(none);
    for (const req of [{ op: "status" }, { op: "diff" }]) {
      const r = await b.git.run(req, hidden);
      expect(r).toMatchObject({ exitCode: 128, truncated: false, fullTruncated: false, timedOut: false });
      expect(r.output).toStartWith("fatal: not a git repository");
    }
    expect(b.ran.some(r => r.work), "no command runs unchecked").toBeFalse();
  });

  test("a run that fails or ends in the middle shows nothing of what it had printed", async () => {
    put(["a.txt", "1\n"]);
    commit("one");
    put(["a.txt", "2\n"]);
    for (const [said, why] of [[{ exitCode: 128, output: "fatal: the disk is full\n" }, " failed (exit 128): fatal: the disk is full"], [{ timedOut: true, output: "+SECRET" }, " ran out of time"]] as const)
      for (const [req, command] of [[{ op: "diff" }, "git diff"], [{ op: "show", rev: "HEAD" }, "git show"], [{ op: "show", rev: "HEAD:a.txt" }, "git show"], [{ op: "show", rev: "HEAD:" }, "git show"]] as const)
        expect(await refused(() => bareGit(ws, { instead: r => r.work ? said : undefined }).git.run(req, hidden)), JSON.stringify(req)).toBe(command + why);
  });

  test("a commit says how many of its files are hidden, and when it couldn't be told", async () => {
    commitFile(ws, "first.txt");
    const listing = COMMITTED.join(" "), made = async (said?: { exitCode?: number; output?: string; cut?: boolean; timedOut?: boolean }): Promise<string> => {
      put(["a.txt", String(Math.random())], [".env", String(Math.random())], ["b.key", String(Math.random())]);
      here("add", "-A", "-f");
      return (await bareGit(ws, { instead: r => said && holds(r.args, listing) ? said : undefined }).git.run({ op: "commit", message: "m" }, hidden)).output;
    };
    expect(await made()).toContain("\n2 files in this commit are hidden from the agent");
    for (const said of [{ exitCode: 128 }, { output: "a.txt\0", cut: true }, { output: "a.txt\0", timedOut: true }, { output: "a.txt\0.en" }])
      expect(await made(said), JSON.stringify(said)).toContain("This commit's files couldn't all be listed, so it may hold files hidden from the agent.");
  });
});

// ---- Over answers written here

const separate = (stdout: string | Buffer, more: Partial<Separate> = {}): Separate =>
  ({ exitCode: 0, stdout: Buffer.from(stdout as string), stdoutCut: false, stderr: "", timedOut: false, durationMs: 1, ...more });
const HASHES: Readonly<Record<string, string>> = { A: "a".repeat(40), B: "b".repeat(40), HEAD: "c".repeat(40) };
interface Asked { readonly literal: boolean; readonly args: readonly string[] }
/** The repository at /ws with the commits A, B and HEAD, and the filter over it; `answer` has the first word. */
function over(answer: (a: Asked) => Separate | undefined, { chars = 1000, hides = hidden } = {}): { f: GitOutputFilter; ran: Asked[] } {
  const ran: Asked[] = [];
  const f = new GitOutputFilter({ deadline: Infinity, run: async (literal, args) => {
    const a = { literal, args }, own = answer(a);
    ran.push(a);
    if (own) return own;
    if (args.includes("--show-toplevel")) return separate("/ws\n\n");
    const hash = HASHES[args.at(-1)!.replace(/\^\{commit\}$/, "")];
    if (args[0] === "rev-parse") return hash === undefined ? separate("", { exitCode: 1 }) : separate(hash + "\n");
    return separate(args[0] === "cat-file" ? "commit\n" : "");
  } }, hides, "/ws", chars);
  return { f, ran };
}
const isListing = (a: Asked): boolean => a.args.includes("--name-only"), prints = (a: Asked): boolean => ["diff", "show"].includes(a.args[0]!) && !isListing(a);
const excludes = (a: Asked): boolean => a.args.some(x => x.startsWith(":(top,literal,exclude)"));
/** Each call that prints what changed. */
const CALLS: readonly (readonly [string, (f: GitOutputFilter) => Promise<ProcessResult>])[] = [["git diff", f => f.diff(["diff"], null)], ["git diff", f => f.diff(["diff", "A..B"], "A..B")],
  ["git show", f => f.show(["show", "A"], "A")], ["git show", f => f.show(["show", "A..B"], "A..B")]];

describe("over an answer that git rarely gives", () => {
  test("a listing that can't be relied on shows nothing", async () => {
    const MANY = " touches too many files to check them against the file policy in time; name fewer \"paths\" or a smaller range";
    for (const [what, call] of CALLS) for (const [said, why] of [[separate("a.txt\0", { stdoutCut: true }), MANY], [separate("a.txt\0", { exitCode: -1, timedOut: true }), MANY],
      [separate("a.txt\0b.ke"), " printed a listing that can't be read, so nothing is shown"], [separate("", { exitCode: 128, stderr: "fatal: no\n" }), " failed (exit 128): fatal: no"],
      [separate(Buffer.from("\xff.key\0", "latin1")), " touches a file the file policy hides whose name isn't UTF-8, which can't be left out, so nothing is shown; name the \"paths\" to show"]] as const) {
      const { f, ran } = over(a => isListing(a) ? said : undefined);
      expect(await refused(() => call(f))).toBe(what + why);
      expect(ran.some(prints)).toBeFalse();
    }
  });

  test("nor does a check of what is left out that fails, or still names a hidden file", async () => {
    const UNCHECKED = "'s output couldn't be checked against the file policy, so nothing is shown; run it again, or name fewer \"paths\"";
    const STILL = " would show a file the file policy hides (it changed while git ran, or its name can't be left out), so nothing is shown; name the \"paths\" to show";
    for (const [what, call] of CALLS) for (const [said, why] of [[separate("", { exitCode: 1 }), UNCHECKED], [separate("a.txt\0", { stdoutCut: true }), UNCHECKED], [separate("a.txt\0", { timedOut: true }), UNCHECKED],
      [separate("a.txt\0b.ke"), " printed a listing that can't be read, so nothing is shown"], [separate("a.txt\0b.key\0"), STILL]] as const) {
      // Where paths are taken literally, a file to leave out is a file's name, and nothing is found by it.
      const { f, ran } = over(a => !isListing(a) ? undefined : !excludes(a) ? separate("b.key\0a.txt\0") : a.literal ? separate("") : said);
      expect(await refused(() => call(f)), JSON.stringify(said.stdout.toString())).toBe(what + why);
      expect(ran.some(prints)).toBeFalse();
    }
    // A range is checked with the commits that are shown for having only hidden changes too.
    const { f } = over(a => !isListing(a) ? undefined : separate(!excludes(a) || a.args.includes("--sparse") && a.args.includes("--full-history") ? "b.key\0" : ""));
    expect(await refused(() => f.show(["show", "A..B"], "A..B"))).toBe("git show" + STILL);
  });

  test("as many hidden files as one call can leave out are left out, and no more", async () => {
    const few = (n: number): string => Array.from({ length: n }, (_, i) => `${i}.key\0`).join(""), long = (n: number): string => [...Array.from({ length: 63 }, (_, i) => String(i).padEnd(4092, "x") + ".key\0"), "y".repeat(n - 4) + ".key\0"].join("");
    for (const [names, n] of [[few(MAX_EXCLUDED), 0], [few(MAX_EXCLUDED + 1), MAX_EXCLUDED + 1], [long(4096), 0], [long(4097), 64]] as const) {
      const { f, ran } = over(a => isListing(a) ? separate(excludes(a) ? "" : names) : prints(a) ? separate("patch\n") : undefined);
      if (n === 0) expect((await f.diff(["diff", "A..B"], "A..B")).output).toBe("patch\n");
      else expect(await refused(() => f.diff(["diff", "A..B"], "A..B"))).toBe(`git touches ${n} files the file policy hides, more than can be left out of one call; name fewer "paths"`);
      expect(ran.some(prints)).toBe(n === 0);
    }
  });

  test("what git says where it finds no repository is checked as the workspace's, and not at all where it can't say", async () => {
    const all = [...CALLS, ["", (f: GitOutputFilter) => f.status(["status"])], ["", (f: GitOutputFilter) => f.show(["show", "A:a.txt"], "A:a.txt")]] as const, words = "fatal: 'x' is odd\nfatal: b.key is odd\n";
    const UNSAID = "(2 lines not shown: too much text to check for names of hidden files)\n", CHECKED = "fatal: 'x' is odd\nfatal: (a line about a file hidden from the agent)\n";
    for (const [said, want] of [[{ exitCode: 128 }, { exitCode: 128, output: CHECKED, timedOut: false }], [{ exitCode: 1 }, { exitCode: 1, output: UNSAID, timedOut: false }],
      [{ exitCode: -1, timedOut: true }, { exitCode: -1, output: UNSAID, timedOut: true }], [{ exitCode: 128, timedOut: true }, { exitCode: 128, output: UNSAID, timedOut: true }],
      [{ stdoutCut: true }, { exitCode: 128, timedOut: false }]] as const) for (const [, call] of all) {
      const { f, ran } = over(a => a.args.includes("--show-toplevel") ? separate("/ws\n\n", { stderr: words, ...said }) : undefined);
      expect(await call(f), JSON.stringify(said)).toMatchObject({ ...want, truncated: false, fullTruncated: false });
      expect(ran.filter(a => isListing(a) || prints(a) || a.args[0] === "status"), "no command runs unchecked").toEqual([]);
    }
    const { f } = over(a => a.args.includes("--show-toplevel") ? separate("\n") : undefined);
    expect(await f.status(["status"])).toMatchObject({ exitCode: 128, output: "git rev-parse gave no repository folder\n", timedOut: false });
    const none = over(a => a.args.includes("--show-toplevel") ? separate("", { exitCode: 128 }) : separate("a.txt\0"));
    expect(await none.f.count(STAGED)).toBeNull();
  });

  test("a commit is what git finds under the name of each side", async () => {
    const { A, B, HEAD } = HASHES as Record<"A" | "B" | "HEAD", string>;
    for (const [rev, all] of [["A", A], ["A..B", `${A}..${B}`], ["A...B", `${A}...${B}`], ["A..", `${A}..${HEAD}`], ["..B", `${HEAD}..${B}`], ["A^!", A + "^!"], ["B^-2", B + "^-2"]] as const) expect(await over(() => undefined).f.commits(rev), rev).toBe(all);
    // An answer that failed, or that is no hash, names none.
    for (const said of [separate(A + "\n", { exitCode: 1 }), separate("main\n"), separate("")]) expect(await refused(() => over(a => a.args[0] === "rev-parse" ? said : undefined).f.commits("A")))
      .toBe('"rev" must name commits, such as main or main..HEAD; git found no commit A');
    expect(await refused(() => over(a => a.args[0] === "rev-parse" && !a.args.includes("--show-toplevel") ? separate("", { exitCode: -1, timedOut: true }) : undefined).f.commits("A"))).toContain('looking up "rev"');
    expect(await refused(() => over(() => undefined).f.commits(":.env"))).toContain('to see a file at a commit use api.git({op: "show"');
    await expect(over(() => undefined).f.diff(["diff", "A"], "B")).rejects.toThrow("rev not in the arguments");
  });

  test("a path behind a commit is asked about before git reads it", async () => {
    const type = (t: Separate): (a: Asked) => Separate | undefined => a => a.args[0] === "cat-file" ? t : a.args[0] === "rev-parse" && !a.args.includes("--show-toplevel") ? separate(HASHES["A"]! + "\n") : prints(a) ? separate("text\n") : undefined;
    const show = (rev: string, t: Separate): Promise<ProcessResult> => over(type(t)).f.show(["show", rev], rev);
    // Of the index too.
    for (const rev of ["A:a.txt", ":a.txt", ":0:a.txt"]) expect((await show(rev, separate("blob\n"))).output, rev).toBe("text\n");
    for (const rev of ["A:.env", ":.env", ":2:.env", "A:./x/../.env"]) expect(await refused(() => show(rev, separate("blob\n"))), rev).toBe('"rev" names .env, which the file policy hides (the deny list, JHarness\'s own folder or a credential file)');
    expect(await refused(() => show(":/text", separate("blob\n")))).toStartWith("\"rev\" can't search commit messages (:/text) here");
    expect(await refused(() => show("A:a\0b", separate("blob\n")))).toBe('"rev" has a path git can\'t read: a\0b');
    expect(await refused(() => show("A:lib", separate("commit\n")))).toBe('"rev" A:lib is a commit; show a commit, a file or a folder');
    // A type that git didn't find, or that is none.
    for (const t of [separate("blob\n", { exitCode: 128 }), separate("a blob\n")]) expect(await refused(() => show("A:a.txt", t))).toBe('"rev" A:a.txt names no file or folder git has');
  });

  test("a folder's entry that can't be read shows nothing of the folder", async () => {
    const line = "100644 blob " + "a".repeat(40), folder = (out: string): Promise<ProcessResult> => over(a => a.args[0] === "ls-tree" ? separate(out) : a.args[0] === "cat-file" ? separate("tree\n")
      : a.args[0] === "rev-parse" && !a.args.includes("--show-toplevel") ? separate(HASHES["A"]! + "\n") : undefined).f.show(["show", "A:sub"], "A:sub");
    expect((await folder(`${line}\ta.txt\0${line}\tb.key\0${line.replace("blob", "tree")}\tc\0`)).output).toBe("tree A:sub\n\na.txt\nc/\n");
    expect(await refused(() => folder(`${line}\ta.txt\0${line} b.key\0`))).toBe("git ls-tree printed an entry that can't be read, so nothing is shown");
  });
});

describe("what a call gives back", () => {
  test("is the end of a long output, and says so only then", async () => {
    for (const [n, out] of [[10, "x".repeat(10)], [11, "x".repeat(10)]] as const) {
      const r = await over(a => prints(a) ? separate("y".repeat(n - 10) + "x".repeat(10)) : undefined, { chars: 10 }).f.diff(["diff"], null);
      expect([r.output, r.truncated, r.full.length, r.fullTruncated]).toEqual([out, n > 10, n, false]);
    }
  });

  /** What a git said, of which the agent gets `output`. */
  const said = (full: string, output: string, more: Partial<ProcessResult> = {}): ProcessResult => ({ exitCode: 1, output, full, truncated: full !== output, fullTruncated: false, timedOut: false, durationMs: 1, unlisted: [], ...more });
  const shown = (r: ProcessResult, chars = 1000): Promise<ProcessResult> => over(() => undefined, { chars }).f.withoutHiddenNames(r);
  const STANDS = "error: (a line about a file hidden from the agent)\n", UNSEEN = "(1 line not shown: too much text to check for names of hidden files)\n";

  test("has no hidden name in the part that is kept either, when the end has none", async () => {
    const r = await shown(said("error: 'src/b.key' is odd\nerror: b\n", "error: b\n"));
    expect([r.output, r.full, r.truncated]).toEqual(["error: b\n", STANDS + "error: b\n", true]);
    const whole = await shown(said("error: b.key\n", "error: b.key\n"));
    expect([whole.output, whole.full, whole.truncated], "a line stands for another, and none is missing").toEqual([STANDS, STANDS, false]);
    const clean = said("error: b\n", "error: b\n");
    expect(await shown(clean)).toBe(clean);
    // The output may be more than git's own text, or less: each is checked.
    const own = await shown(said("error: b\n", "error: b.key\nerror: c\n", { truncated: false }));
    expect([own.output, own.full]).toEqual([STANDS + "error: c\n", "error: b\n"]);
  });

  test("doesn't start or end inside a line that may have been about a hidden file", async () => {
    // More came than is kept whole, so nothing tells where the end began, also when the same words or a line break happen to stand in the part that is kept.
    for (const full of ["error: a\nkey' is odd\n", "error: a\nxxxxxxxxxxx\n", "error: a\n"]) expect((await shown(said(full, "key' is odd\n", { fullTruncated: true }))).output, full).toBe(UNSEEN);
    const r = await shown(said("error: a\nerror: 'src/b.ke", "error: z\n", { fullTruncated: true }));
    expect(r.full).toBe("error: a\n" + UNSEEN);
    const late = await shown(said("error: a\nerror: 'src/b.ke", "error: a\nerror: 'src/b.ke", { exitCode: -1, timedOut: true }));
    expect([late.output, late.full]).toEqual(["error: a\n" + UNSEEN, "error: a\n" + UNSEEN]);
  });

  test("keeps as many whole lines as it had room for, when what stands for one is longer", async () => {
    // What is shown has 38 characters more than there were. The second line begins right behind them, then one later, then one before.
    for (const [first, kept] of [[37, "bbbb\n"], [38, "bbbb\n"], [36, ""]] as const) {
      const all = "a".repeat(first) + "\nbbbb\nfatal: b.key\n", r = await shown(said(all, all), 10);
      expect([r.output, r.truncated], String(first)).toEqual([kept + STANDS.replace("error", "fatal"), true]);
    }
  });
});
