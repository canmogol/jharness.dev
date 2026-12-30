// Spec 255: the one check of what git and a server print, by the real file policy: the forms of a name, what isn't one, and whose line it is.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { rmSync } from "node:fs";
import { GitOutputFilter } from "../../src/process/gitoutputfilter.ts";
import { GitWords, type Git } from "../../src/process/gitwords.ts";
import { MAX_LOOKS, MAX_STEPS, NameChecks } from "../../src/process/namechecks.ts";
import { policyFor } from "../support/git.ts";
import { cleanUp, dir, file, temp } from "../support/help.ts";

setDefaultTimeout(60_000);
const STANDS = "(a line about a file hidden from the agent)";
/** The remote's address in these tests. */
const URL = "https://git.test/o/r.git";

let ws: string, home: string, git: Git;
beforeAll(() => {
  [ws, home] = [dir(temp(), "ws"), dir(temp(), "home")];
  const run: Git["run"] = async (_, args) =>
    ({ exitCode: 0, stdout: Buffer.from(args.includes("--show-toplevel") ? ws + "\n" + (args.includes("--show-prefix") ? "\n" : "") : ""), stdoutCut: false, stderr: "", timedOut: false, durationMs: 1 });
  git = { deadline: Infinity, run };
});
afterAll(cleanUp);

/** What the agent gets of a text of git's. */
async function said(text: string, { deny = [], given = [URL] }: { deny?: readonly string[]; given?: readonly string[] } = {}): Promise<string> {
  const f = new GitOutputFilter(git, policyFor(ws, home, deny), ws, 30_000, given);
  return (await f.withoutHiddenNames({ exitCode: 1, output: text, truncated: false, full: text, fullTruncated: false, timedOut: false, durationMs: 1, unlisted: [] })).output;
}
/** What the agent gets when only the end of the text, from there on, is left for it; with `all`, when the rest is another part. */
const cut = async (text: string, from: number, all = false): Promise<string> => (await new GitOutputFilter(git, policyFor(ws, home), ws, 30_000, [URL])
  .withoutHiddenNames({ exitCode: 1, output: text.slice(from), truncated: true, full: all ? text.slice(0, from) : text, fullTruncated: all, timedOut: false, durationMs: 1, unlisted: [] })).output;
/** Each line is replaced behind its label, and the next one stays. */
async function hides(lines: readonly string[], o: Parameters<typeof said>[1] = {}, label = "remote: "): Promise<void> {
  for (const l of lines) expect(await said(`${label}${l}\n${label}after\n`, o), l).toBe(`${label}${STANDS}\n${label}after\n`);
}
async function shows(lines: readonly string[], o: Parameters<typeof said>[1] = {}, label = "remote: "): Promise<void> {
  for (const l of lines) expect(await said(`${label}${l}\n`, o), l).toBe(`${label}${l}\n`);
}

describe("where a name starts and ends", () => {
  test("next to whatever a text puts around it, in any script", async () => {
    await hides([".env(12): bad", "id_rsa(1)", "server.pem(3,4): error", "https://ci.test/new?path=.env&line=3", "see .env\u2026", "see .env...", "see .env\u2014 no", ".env\u2013x", ".env- x",
      "\u2022.env", "-.env", "+.env", "--file=.env", ".env=1", "*.env*", "**.env**", "~/.env", "@.env", ".env\u00a0x", "\u00a0.env", ".env\u3000x", "\u3000.env", ".env\u200b", "\u200b.env",
      "\u6587\u4ef6\uff1a.env", ".env\uff1a bad", "\u300c.env\u300d", "\uff08.env\uff09", ".env\uff0c x", "\u{1f512}.env\u{1f512}", ".env[1]", ".env{", ".env<", ".env\\n", "C:\\x\\.env", "$.env%",
      "|.env|", "see .env\r", "do not push .env.", "do not push .env!", "did you mean .env?", "`.env` is not allowed", "[.env] <.env>", "\u201c.env\u201d", "https://ci.test/blob/main/.env#L3",
      "path: config/.env:1", ".env;x", "(.env)"]);
  });
  test("another name that has one in it is no hidden one", async () => {
    await shows(["my-.envrc x", "x.env", "server.pem.txt", ".environment", "notes.keys", "a.keyb", "x_id_rsa", "\u00e9id_rsa", "\u{1f512}a.txt\u{1f512} is fine"]);
  });
  test("with spaces, in quotes, with git's escapes, with many words", async () => {
    const many = "a ".repeat(40) + "b.txt", o = { deny: ["my secret.txt", "clé.txt", many] };
    for (const label of ["error: ", "fatal: ", "warning: ", "hint: "]) await hides(["unable to read my secret.txt", "open(\"my secret.txt\"): Permission denied", "file 'sub/my secret.txt' is odd",
      "\"cl\\303\\251.txt\" is odd", "it \"is\" 5\" of \"cl\\303\\251.txt\"", `'${many}' is odd`, `it's '${many}'`], o, label);
  });
  // Spec 256: the deny list ignores case, and a ref or the remote's address stays what it is in any.
  test("in another case", async () => {
    await hides([".ENV", "see Server.KEY.", "`Vault/x`", "https://git.test/o/r/blob/main/Config/Prod.yaml"], { deny: ["vault", "config/prod.yaml"] });
    await shows(["https://git.test/a/Vault/pull/new/x"], { deny: ["vault"], given: ["https://git.test/a/Vault.git"] });
    const refs = " * [new branch]      Vault -> origin/Vault\nerror: cannot lock ref 'refs/remotes/origin/Vault/x': 'refs/remotes/origin/Vault' exists\n";
    expect(await said(refs, { deny: ["vault"] })).toBe(refs);
  });
  test("in color codes and between carriage returns", async () => {
    await hides(["\x1b[31m.env\x1b[0m is not allowed", "\x1b[1;31mvault/x\x1b[m", ".\x1b[1men\x1b[mv", "see\x1b[31m.env\x1b[0m", "see .env        \rremote: done", "done\rremote: see .env"], { deny: ["vault"] });
  });
  test("a denied path behind what a diff, a host or a link puts before it", async () => {
    const o = { deny: ["config/prod.yaml", "secrets"] };
    await hides(["a/config/prod.yaml", "b/config/prod.yaml", "--- a/config/prod.yaml", "**config/prod.yaml**", "/config/prod.yaml", "@config/prod.yaml",
      "https://git.test/o/r/blob/main/config/prod.yaml", "https://git.test/o/r/blob/main/config/prod.yaml#L3", "(https://git.test/o/r.git/blob/main/config/prod.yaml:3)",
      "https://git.test/o/r/blob/main/config%2Fprod.yaml", "https://git.test/o/r/blob/x/config%2fprod%2Eyaml#L3 is odd"], o);
    await hides(["https://git.test/o/r/blob/x/my%20secret.txt", "https://git.test/o/r/blob/x/cl%C3%A9.txt"], { deny: ["my secret.txt", "clé.txt"] });
    await shows(["docs/config/prod.yaml", "my-secrets and foo.secrets", "secrets-manager", "https://git.test/o/r/blob/main/config/dev.yaml", "https://git.test/o/r/pull/new/feature"], o);
  });
});

describe("the folders a path names", () => {
  const o = { deny: ["vault"] };
  test("one that .. leaves again counts", async () => {
    await hides(["vault/../x.cfg: bad", "sub/vault/../../x.cfg: bad", "bad config line 1 in file .git/../vault/../x", "vault/a/b/../../../x"], o, "error: ");
    await shows(["seen/../x.cfg: bad", "bad config line 1 in file .git/../seen/../x"], o, "error: ");
  });
  // git names a path from its top folder, from the workspace below it, or as an absolute one.
  test("a path counts from the repository's top and from the workspace", async () => {
    const below = dir(ws, "sub"), f = new GitOutputFilter(git, policyFor(below, home, ["conf/x.yaml", "sub/y.yaml"]), below, 30_000);
    for (const [path, hidden] of [["sub/conf/x.yaml", true], ["conf/x.yaml", true], ["sub/y.yaml", true], [below + "/conf/x.yaml", true], ["other/conf/x.yaml", false], ["sub/x.yaml", false]] as const) {
      const text = `error: open(${path}): denied\n`;
      const r = await f.withoutHiddenNames({ exitCode: 1, output: text, truncated: false, full: text, fullTruncated: false, timedOut: false, durationMs: 1, unlisted: [] });
      expect(r.output, path).toBe(hidden ? `error: ${STANDS}\n` : text);
    }
  });
  test("a repository or working tree in git's own folder counts by its name", async () => {
    const at = (p: string): string => `Unable to create '${ws}/.git/${p}': File exists.`;
    await hides(["worktrees/a.key/index.lock", "worktrees/vault/index.lock", "modules/lib/worktrees/a.key/index.lock", "worktrees/w/modules/vault/index.lock", "modules/vault/config"].map(at), o, "fatal: ");
    await shows(["index.lock", "config", "worktrees/side/index.lock", "modules/lib/config", "modules/lib/worktrees/side/index.lock"].map(at), o, "fatal: ");
  });
});

describe("whose line it is", () => {
  const FORMS = ["[main 1a2b3c4] .env", "HEAD is now at 1a2b3c4 .env", "On branch .env", "branch 'x' .env", "Fast-forwarded .env", "From https://git.test/a .env", "To https://git.test/a .env",
    " * [new branch] x -> .env", " ! [rejected] x -> .env (fetch first)", "   1a2b3c4..5d6e7f8  x -> .env", " look .env here | 2 +-", " rename x .env y => z (100%)", " + 1a2b3c4...5d6e7f8 x -> .env",
    " = [up to date] x -> .env", "cannot lock ref 'refs/heads/x.key'"];
  test("no form of git's counts in a server's words", async () => {
    for (const form of FORMS) for (const before of ["remote: ", "remote:", "remote: \rremote: ", "remote: ok\r", "\r", "remote: \x1b[K", "fatal: remote error: ", "error: remote unpack failed: ",
      // Only the first line of such an answer has a mark of git's.
      "fatal: remote error: sorry\n", "fatal: remote error: sorry\n\n", "fatal: protocol error: x\n", "error: remote unpack failed: x\n", " ! [remote rejected] main -> main (sorry\n",
      " ! [remote rejected] main (sorry)\n"]) {
      const out = await said(`${before}${form}\n`);
      expect(out, before + form).not.toMatch(/\.env|x\.key/);
      expect(out, before + form).toContain("hidden from the agent");
    }
  });
  // Every message of git's that repeats a server's words, line breaks and all.
  const REPEATS = ["fatal: remote error: ", "error: unable to parse remote unpack status: ", "error: remote unpack failed: ", "error: invalid ref status from remote: ",
    "error: invalid status line from remote: ", "warning: remote reported status on unknown ref: ", "warning: remote reported status on unexpected ref: ", "fatal: protocol error: unexpected '",
    "fatal: git fetch-pack: expected ACK/NAK, got '", "fatal: invalid server response; got '", "error: expected ok/error, helper said '", "error: something that a later git says of it: "];
  test("a server's lines stay the server's behind any message that repeats it, when that is cut off or replaced", async () => {
    for (const form of FORMS) for (const first of REPEATS) {
      const text = `${first}x\n${"ok\n".repeat(20)}${form}\n`, seen = [await said(text), await said(text.replace("x\n", "'.env'\n")), await said(text.replace("x\n", "'a?b'\n"))];
      // The first line is no longer in what is left, and in the last case nobody knows what it was.
      for (const at of [text.indexOf("ok\n"), text.indexOf("ok\n") + 4]) seen.push(await cut(text, at), await cut(text, at, true));
      // git said something before it, and a part of that is left.
      seen.push(await cut(`${"note\n".repeat(5)}${first}x\n${form}\n`, 20));
      for (const out of seen) {
        expect(out, first + form).not.toMatch(/\.env|x\.key/);
        expect(out, first + form).toContain("hidden from the agent");
      }
    }
  });
  test("a list of changed files in a server's lines is read by its names too", async () => {
    const o = { deny: ["config/prod.yaml", "vault"], given: [URL] }, mark = "warning: unable to access 'x': Permission denied\n";
    for (const line of [" rename config/{dev.yaml => prod.yaml} (100%)", " config/{old => }/prod.yaml | 0", " x/{y => vault}/z | 0", " create mode 100644 vault/x", "M\tvault/x"])
      expect(await said(`${mark}${line}\n 1 file changed\n`, o), line).toBe(`${mark}${STANDS}\n 1 file changed\n`);
    expect(await said(`${mark} rename config/{dev.yaml => test.yaml} (100%)\n`, o)).toBe(`${mark} rename config/{dev.yaml => test.yaml} (100%)\n`);
  });
  test("nor do they in a refusal that repeats only the end of it", async () => {
    const text = "error: remote unpack failed: x\n" + "ok\n".repeat(12_000) + "On branch prod.key\n", words = new GitWords(git, policyFor(ws, home), ws, [URL]);
    for (const out of [await words.message(text), await words.message("lost\nOn branch prod.key\n", true)]) expect(out).toEndWith(STANDS + "\n");
  });
  test("the same line can be git's own and a server's", async () => {
    expect(await said("On branch .env\nfatal: remote error: x\nOn branch .env\n")).toBe(`On branch .env\nfatal: remote error: x\n${STANDS}\n`);
  });
  test("the reason for a refused branch is checked, however it is laid out", async () => {
    for (const ref of [" ! [remote rejected] main -> main (", " ! [rejected]        main       -> origin/main  (", " ! [remote rejected] main ("])
      expect(await said(`${ref}.env is forbidden)\n${ref}hook declined)\n`)).toBe(`${ref}for a reason that names a file hidden from the agent)\n${ref}hook declined)\n`);
  });
});

describe("what isn't a file's name", () => {
  const REFS = ` * [new branch]      vault -> origin/vault
 + 1a2b3c4...5d6e7f8 vault -> origin/vault  (forced update)
   1a2b3c4..5d6e7f8  vault -> origin/vault
 = [up to date]      vault -> origin/vault
 - [deleted]         (none) -> origin/vault
 * branch            vault -> FETCH_HEAD
 ! [rejected]        vault -> vault (non-fast-forward)
 ! [rejected]        vault      -> origin/vault  (unable to update local ref)
error: cannot lock ref 'refs/remotes/origin/vault/x': 'refs/remotes/origin/vault' exists
branch 'vault' set up to track 'origin/vault'.
`;
  const ADDRESS = `To https://git.test/a/vault.git
From https://git.test/a/vault
error: failed to push some refs to 'https://git.test/a/vault.git'
remote:      https://git.test/a/vault/pull/new/feature
remote: Repository not found.
 ! [remote rejected] vault -> vault (cannot lock ref 'refs/heads/vault': 'refs/heads/vault/x' exists)
error: failed to push some refs to 'https://git.test/a/vault.git'
fatal: Authentication failed for 'https://git.test/a/vault.git/'
fatal: repository 'https://git.test/a/vault.git/' not found
fatal: unable to access 'https://git.test/a/vault.git/': The requested URL returned error: 403
`;
  test("refs in git's own lines, and the remote's address", async () => {
    for (const url of ["https://git.test/a/vault.git", "https://git.test/a/vault", "https://git.test/a/vault/"]) {
      const o = { deny: ["vault"], given: [url] };
      expect(await said(REFS + ADDRESS, o)).toBe(REFS + ADDRESS);
      await shows(["https://git.test/a/vault/tree/a%20b", "https://git.test/a/vault/100%"], o);
      // Only that address: a path behind it, and one that begins like it, are checked.
      await hides(["https://git.test/a/vault/blob/main/.env", "https://git.test/a/vault/vault/x", "https://git.test/a/vault.key", "https://git.test/a/vault.git.key", "https://git.test/b/vault",
        "https://other.test/a/vault", "https://git.test/a/vault .env", "vault https://git.test/a/vault"], o);
    }
    // Without a server in it any error of git's may name a ref.
    const local = "error: some odd ref refs/heads/vault is there\nfatal: cannot lock ref 'refs/heads/vault/x': 'refs/heads/vault' exists\n";
    expect(await said(local, { deny: ["vault"], given: [] })).toBe(local);
    await hides(["https://git.test/a/id_rsa"], { given: ["https://git.test/a/id"] });
    await shows(["https://git.test/a/id"], { given: ["https://git.test/a/id"] });
  });
  test("what only looks like a ref", async () => {
    await hides(["refs/heads/../../.env is odd", "x/refs/heads/a.key is odd", "refs/heads/x .env", "refs/notes/a.key"], {}, "error: ");
    await hides(["cannot lock ref 'refs/heads/a.key'"]);
  });
  test("the request's words, whole and only as they stand", async () => {
    const o = { given: [URL, "main", "id_rsa", "prod", "fix/server.pem"], deny: ["main passwords.txt", "config/prod", "**/config/prod", "keys"] };
    await shows(["pathspec 'id_rsa' did not match any file(s) known to git", "couldn't find remote ref id_rsa", "'main' is not a commit and a branch 'id_rsa' cannot be created from it",
      "invalid reference: fix/server.pem"], o, "fatal: ");
    await shows(["https://git.test/o/r/pull/new/id_rsa", "https://git.test/o/r/pull/new/fix/server.pem", "remote 'id_rsa' is protected"], o);
    await hides(["main passwords.txt", "x 'main passwords.txt'", "sub/id_rsa", "https://git.test/o/r/blob/x/config/prod", "https://git.test/o/r/blob/main/keys/id_rsa", "config/prod", "config/prod: prod",
      "id_rsa server.pem", "https://git.test/o/r/pull/new/.env", "https://git.test/keys/pull/new/id_rsa"], o);
  });
});

describe("the work that a text can make", () => {
  // Each is one line of nearly the longest that is checked, over and over: 150,000 characters.
  const L = (piece: string, before = "", after = ""): string => (before + piece.repeat(4096)).slice(0, 4080 - after.length) + after;
  const U = "https://git.test/o/r/", MANY = "!".repeat(22);
  const TEXTS: Readonly<Record<string, string>> = {
    "folders behind the address": L("a/", U, MANY), "folders left again behind it": L("b/../", U + "a/".repeat(400), MANY), "folders left again behind blanks": L("b/../", "x/ ".repeat(400), MANY),
    "escapes behind the address": L("a%2F", U, "%21".repeat(22)), "git's own folders": L("modules/", ".git/", MANY), "git's own folders behind it": L("modules/", U + ".git/", MANY),
    "git's own folders, many times": L(".git/modules/a "), "quotes": L("'"), "quoted folders": L("'a/b/../"), "both quotes": L("'a/\"b/"), "escaped quotes": L("\\\"a/"), "words of the request": L("main/", "", MANY),
    "words between quotes": L("'main'a/"), "refs": L("refs/heads/a/"), "refs apart": L("refs/heads/a,b/../"), "colors": L("\x1b[1ma/", "", MANY), "two units": L("\u{1f512}a/"), "question marks": L("?", "'"),
    "question marks behind colons": L(": ?a? "), "many addresses": L(U), "dots": L("./"), "stars": L("a*b/"),
  };
  for (const [what, line] of Object.entries(TEXTS)) for (const [as, all] of [["", `remote: ${line}\n`.repeat(37)], [", in one message", `error: '${line}\n`.repeat(37)], [", in one line", `error: ${line.repeat(37)}\n`]] as const)
    test(`${what}${as}, ends in time`, async () => {
      const o = { given: [URL, "main", "a"] }, t0 = performance.now(), out = await said(all + "fatal: why\n", o), ms = performance.now() - t0;
      expect(ms).toBeLessThan(process.env["CI"] ? 20_000 : 8000);
      expect(out).toEndWith("fatal: why\n");
      if (process.env["TIMES"]) console.log(`${(ms / 1000).toFixed(1)} s ${what}${as}`);
    });
  // A server's many messages of several lines, each line with new words, use the bounds up before the lines are looked at one by one.
  const MUCH = Array.from({ length: 400 }, (_, i) => `error: k${i} a${i} b${i} c${i}\nd${i} e${i} f${i} g${i}\nh${i} i${i} j${i} l${i}\n`).join("");
  test("doesn't take git's own last lines away", async () => {
    const last = `error: open(a.txt): it is odd\n ! [remote rejected] main -> main (pre-receive hook declined)\nerror: failed to push some refs to '${URL}'\n`;
    // The second text has many short lists of files that aren't there.
    for (const much of [MUCH, Array.from({ length: 1500 }, (_, i) => `\tk${i}\n\tl${i}\n\n${"Please go on.\n".repeat(6)}`).join("")]) {
      const out = await said(much + last);
      expect(out).toEndWith(last);
      expect(out.length).toBeGreaterThan(last.length);
    }
    expect(await said(MUCH + "error: open(.env)\nfatal: why\n")).toEndWith(`error: ${STANDS}\nfatal: why\n`);
    // One that was cut off isn't known, however short it is.
    const stopped = await new GitWords(git, policyFor(ws, home), ws, [URL]).message(MUCH + "fatal: why\nerror: open(my.ke", false, true);
    expect(stopped).toContain("\nfatal: why\n(1 line not shown");
    expect(stopped).not.toContain("my.ke");
  });
  test("nor shows the rest of a name over two lines there", async () => {
    for (const last of ["error: cannot take first\ncustomer.odd\n", "error: cannot take 'first\ncustomer.odd' now\n", "error: these files:\n\tfirst\ncustomer.odd\n"])
      // The second text has few names, and so many ways to read them that the steps run out.
      for (const much of [MUCH, `error: ${"x/ ".repeat(1300)}\ny\n`.repeat(80)])
        expect(await said(much + last, { deny: ["first*.odd"] }), last).not.toMatch(/first|customer/);
  });
  // Past the bounds every name counts as hidden, also the visible file whose name the first line of a longer one is.
  test("nor when that first line is another file's name", async () => {
    file(ws + "/first");
    const list = "error: Your local changes to the following files would be overwritten by merge:\n\tfirst\ncustomer.odd\nPlease commit your changes or stash them before you merge.\nAborting\n";
    const steps = `error: ${"x/ ".repeat(1300)}\ny\n`.repeat(80);
    for (const much of ["", MUCH, steps]) expect(await said(much + list, { deny: ["first*.odd"] })).not.toContain("customer");
    for (const last of [list, "error: cannot take first\ncustomer.odd\n", "remote: error: File first\nremote: customer.odd is 120.00 MB; this exceeds GitHub's file size limit of 100.00 MB\n"]) {
      // The call's time ends once the last lines have been looked at.
      const policy = policyFor(ws, home, ["first*.odd"]), deadline = performance.now() + 1500, slow = (p: string): boolean => {
        if (p.includes("\n")) while (performance.now() < deadline) { /* it takes long */ }
        return policy(p);
      };
      expect(await new GitWords({ ...git, deadline }, slow, ws, [URL]).message(MUCH + last), last).not.toContain("customer");
    }
    rmSync(ws + "/first");
  });
  test("asks twice about a name below the repository's top, and about as many names as at the top", async () => {
    for (const [at, times] of [[ws, 1], [dir(ws, "pkg"), 2]] as const) {
      const policy = policyFor(at, home);
      let asks = 0;
      const f = new GitOutputFilter(git, p => { asks++; return policy(p); }, at, 30_000, [URL]), text = MUCH.replaceAll("error", "remote");
      await f.withoutHiddenNames({ exitCode: 1, output: text, truncated: false, full: text, fullTruncated: false, timedOut: false, durationMs: 1, unlisted: [] });
      expect(asks, at).toBe(times * MAX_LOOKS);
    }
  });
  test("counts, also when nothing new is asked, and what is left isn't shown", () => {
    const checks = new NameChecks(() => false, Infinity, MAX_LOOKS);
    let n = 0;
    while (checks.spend(1000)) n++;
    expect(n).toBe(MAX_STEPS / 1000);
    expect([checks.missed, checks.hides("a.txt")]).toEqual([true, true]);
  });
});

describe("git's ordinary messages", () => {
  test("stay with the default list", async () => {
    const text = `Cloning into 'r'...
remote: Enumerating objects: 5, done.
remote: Total 3 (delta 1), reused 0 (delta 0), pack-reused 0 (from 0)
To ${URL}
 ! [rejected]        main -> main (fetch first)
error: failed to push some refs to '${URL}'
hint: Updates were rejected because the remote contains work that you do not
hint: have locally. This is usually caused by another repository pushing to
hint: See the 'Note about fast-forwards' in 'git push --help' for details.
error: Your local changes to the following files would be overwritten by merge:
\ta.txt
\tsrc/my file.txt
Please commit your changes or stash them before you merge.
Aborting
CONFLICT (content): Merge conflict in src/a.txt
Automatic merge failed; fix conflicts and then commit the result.
fatal: not a git repository (or any of the parent directories): .git
fatal: bad config line 1 in file .git/config
fatal: Unable to create '${ws}/.git/index.lock': File exists.
remote: error: GH013: Repository rule violations found for refs/heads/main.
remote:   - Push cannot contain secrets
remote:     Secrets detected! See Key management.
remote: GitLab: You are not allowed to push code to protected branches on this project.
remote: Create a pull request for 'x' on GitHub by visiting:
remote:      https://git.test/o/r/pull/new/x
`;
    for (const f of ["a.txt", "src/my file.txt"]) file(ws + "/" + f);
    expect(await said(text)).toBe(text);
  });
});
