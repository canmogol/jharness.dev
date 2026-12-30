// Spec 255: the one check of what git and a server print, by the real file policy: the forms of a name, what isn't one, and whose line it is.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { GitOutputFilter } from "../../src/process/gitoutputfilter.ts";
import type { Git } from "../../src/process/gitwords.ts";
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
  test("in color codes and between carriage returns", async () => {
    await hides(["\x1b[31m.env\x1b[0m is not allowed", "\x1b[1;31mvault/x\x1b[m", ".\x1b[1men\x1b[mv", "see\x1b[31m.env\x1b[0m", "see .env        \rremote: done", "done\rremote: see .env"], { deny: ["vault"] });
  });
  test("a denied path behind what a diff, a host or a link puts before it", async () => {
    const o = { deny: ["config/prod.yaml", "secrets"] };
    await hides(["a/config/prod.yaml", "b/config/prod.yaml", "--- a/config/prod.yaml", "**config/prod.yaml**", "/config/prod.yaml", "@config/prod.yaml",
      "https://git.test/o/r/blob/main/config/prod.yaml", "https://git.test/o/r/blob/main/config/prod.yaml#L3", "(https://git.test/o/r.git/blob/main/config/prod.yaml:3)"], o);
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
error: some odd ref refs/heads/vault is there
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
      // Only that address: a path behind it, and one that begins like it, are checked.
      await hides(["https://git.test/a/vault/blob/main/.env", "https://git.test/a/vault/vault/x", "https://git.test/a/vault.key", "https://git.test/a/vault.git.key", "https://git.test/b/vault",
        "https://other.test/a/vault", "https://git.test/a/vault .env", "vault https://git.test/a/vault"], o);
    }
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
remote: Create a pull request for 'x' on GitHub by visiting:
remote:      https://git.test/o/r/pull/new/x
`;
    for (const f of ["a.txt", "src/my file.txt"]) file(ws + "/" + f);
    expect(await said(text)).toBe(text);
  });
});
