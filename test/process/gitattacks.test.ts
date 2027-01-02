// A repository whose .git/config, refs and files were written by an attacker: no operation may start a program of theirs, send a token or a commit to another
// place than the question says, or move the user's branches. Every setting git documents that could do so has its try here.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, existsSync, linkSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Event } from "../../src/events/bus.ts";
import type { Fields } from "../../src/events/json.ts";
import { atOnce } from "../../src/events/slices.ts";
import { Cancel } from "../../src/process/cancel.ts";
import { Executable } from "../../src/process/executables.ts";
import { checkGitFolder } from "../../src/process/gitfolder.ts";
import { GitRuns } from "../../src/process/gitruns.ts";
import type { GitOperations } from "../../src/process/gitoperations.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { boxOf, commitFile, GIT, gitIn, identity, repository, sh, stub, tryGit } from "../support/git.ts";
import { GitServer, TOKEN } from "../support/gitserver.ts";
import { chmod, cleanUp, dir, file, link, MAC, temp } from "../support/help.ts";
import { fair, longestWait } from "../support/holds.ts";
import { processesWith } from "../support/sandbox.ts";

setDefaultTimeout(180_000);
afterEach(cleanUp);

/** What a request ends in: "ok ..." or why it was refused. */
async function ends(g: GitOperations, req: Fields, hidden: (p: string) => boolean = p => p === ".env"): Promise<string> {
  try { const r = await g.run(req, hidden); return (r.exitCode === 0 ? "ok " : "failed ") + r.full; }
  catch (e) { if (e instanceof OperationException) return "refused: " + e.message; throw e; }
}
/** A program of the attacker's in the workspace: it says in .git, where git may write in every operation, that it ran, and passes its input on. */
const program = (ws: string): string => { const f = file(ws + "/evil.sh", `#!/bin/sh\necho ran >> '${ws}/.git/ran.txt'\ncat\n`); chmod(f, 0o755); return f; };
const ran = (ws: string): boolean => existsSync(ws + "/.git/ran.txt");
const config = (ws: string, text: string | Buffer): void => appendFileSync(ws + "/.git/config", text);
/** Enough settings to fill the megabyte that is read of the list. */
const PADDING = `[pad "x"]\n${Array.from({ length: 60_000 }, (_, i) => `\tk${i} = 12345\n`).join("")}`;

describe("a repository's programs in local operations", () => {
  let ws: string;
  beforeEach(() => {
    ws = repository(temp() + "/ws");
    commitFile(ws, "a.txt", "one\n");
    commitFile(ws, ".x", "one\n");
    sh(ws, "branch", "other");
    program(ws);
  });
  const LOCAL: Fields[] = [{ op: "status" }, { op: "diff" }, { op: "diff", staged: true }, { op: "log" }, { op: "show", rev: "HEAD" }, { op: "branch" },
    { op: "add", paths: ["a.txt"] }, { op: "commit", message: "c" },
    { op: "restore", staged: true, paths: ["."] }, { op: "restore", paths: ["a.txt"] }, { op: "restore", paths: ["."] }, { op: "switch", branch: "other" }];
  async function everyOperation(label: string, hope: "works" | "is refused" | "either"): Promise<void> {
    const g = await gitIn(ws);
    for (const [i, req] of LOCAL.entries()) {
      file(ws + "/a.txt", `changed ${i}\n`);
      file(ws + "/.x", `changed ${i}\n`);
      const said = await ends(g, req), asked = await g.summary(req).catch((e: Error) => e.message);
      expect(ran(ws), `${label}: ${JSON.stringify(req)}: ${said} ${asked}`).toBeFalse();
      if (hope === "works") expect(said, `${label}: ${JSON.stringify(req)}`).not.toContain("refused");
      if (hope === "is refused" && !["log", "branch"].includes(req["op"] as string)) expect(said,
        `${label}: ${JSON.stringify(req)}`).toContain("refused: the repository's");
    }
  }

  // A filter driver git finds and JHarness didn't turn off reads files that every other process has hidden.
  for (const [label, name, hope] of [["plain", "evil", "works"], ["with dots and spaces", "a.b c", "works"], ["in capitals", "Evil", "works"],
    ["not ASCII", "caf\xc3\xa9", "works"], ["with '='", "a=b", "is refused"], ["not UTF-8", "\xff", "is refused"],
    ["empty", "", "is refused"], ["a byte order mark", "\xef\xbb\xbfz", "works"]] as const)
    test(`F1 a filter driver whose name is ${label}`, async () => {
      writeFileSync(ws + "/.gitattributes", Buffer.from(`*.txt filter=${name.includes(" ") ? "none" : name}\n.x filter=${name.includes(" ") ? "none" : name}\n`,
        "latin1"));
      config(ws, Buffer.from(`[filter "${name}"]\n\tclean = ./evil.sh\n\tsmudge = ./evil.sh\n\trequired = true\n`, "latin1"));
      await everyOperation(label, hope);
    });
  test("F1 a refusal names the key and says where it is", async () => {
    config(ws, "[filter \"a=b\"]\n\tclean = ./evil.sh\n");
    expect(await ends(await gitIn(ws), { op: "status" })).toBe("refused: the repository's own config sets filter.a=b.clean, a filter program whose name can't be turned off for sure; remove it from .git/config (or the file it includes)");
  });
  test("F1 a filter driver after a megabyte of other settings", async () => {
    file(ws + "/.gitattributes", "* filter=evil\n");
    config(ws, PADDING + "[filter \"evil\"]\n\tclean = ./evil.sh\n\tsmudge = ./evil.sh\n");
    await everyOperation("cut", "is refused");
    expect(await ends(await gitIn(ws), { op: "status" })).toContain("over 1 MB");
  });
  test("F1 a filter driver in an included file, and in a worktree's own settings", async () => {
    file(ws + "/.gitattributes", "* filter=evil\n");
    config(ws, "[include]\n\tpath = ../more\n[extensions]\n\tworktreeConfig = true\n");
    file(ws + "/more", "[filter \"evil\"]\n\tclean = ./evil.sh\n");
    file(ws + "/.git/config.worktree", "[filter \"evil\"]\n\tsmudge = ./evil.sh\n");
    await everyOperation("included", "works");
  });
  test("F1 more drivers than can be turned off", async () => {
    config(ws, Array.from({ length: 300 }, (_, i) => `[filter "f${i}"]\n\tclean = ./evil.sh\n`).join(""));
    expect(await ends(await gitIn(ws), { op: "status" })).toContain("has 300 filter drivers, more than the 200");
  });

  test("F5 restoring compares project configuration with the filters off", async () => {
    file(ws + "/.gitattributes", ".x filter=evil\n");
    config(ws, "[filter \"evil\"]\n\tclean = ./evil.sh\n");
    file(ws + "/.x", "two\n");
    expect(await ends(await gitIn(ws), { op: "restore", paths: ["."] })).toStartWith("ok ");
    expect(ran(ws)).toBeFalse();
  });

  // git status runs in a submodule to say whether it changed, with the submodule's own configuration.
  for (const name of ["sub", ".sub"]) test("a nested repository's filter, in " + name, async () => {
    const sub = repository(`${ws}/${name}`);
    commitFile(sub, "s.txt");
    sh(ws, "add", name);
    sh(ws, "commit", "-q", "-m", "sub");
    sh(ws, "branch", "-f", "other");
    file(ws + "/.gitmodules", "[submodule \"" + name + "\"]\n\tpath = " + name + "\n\turl = https://h.example/s.git\n\tignore = none\n");
    config(ws, "[submodule \"" + name + "\"]\n\tignore = none\n[diff]\n\tignoreSubmodules = none\n");
    file(sub + "/.gitattributes", "* filter=evil\n");
    config(sub, `[filter "evil"]\n\tclean = '${ws}/evil.sh'\n[core]\n\tfsmonitor = '${ws}/evil.sh'\n`);
    file(sub + "/s.txt", "y\n"); // of the same length, so that git has to read it
    LOCAL.push({ op: "add", paths: ["."] }, { op: "add", paths: [name] }, { op: "restore", paths: [name] });
    try { await everyOperation("nested", "either"); } finally { LOCAL.splice(-3); }
    // With nothing staged, a commit ends in a status; a switch ends in a list of what changed.
    const g = await gitIn(ws), change = (): void => { program(ws); rmSync(ws + "/.git/ran.txt", { force: true }); file(sub + "/s.txt", "y\n"); };
    sh(ws, "reset", "-q", "--hard");
    file(ws + "/a.txt", "mine\n");
    change();
    expect(await ends(g, { op: "commit", message: "nothing" })).toContain("Nothing is staged, so nothing was committed.\n## ");
    expect(await ends(g, { op: "switch", branch: "new", create: true })).toBe("ok M\ta.txt\nSwitched to a new branch 'new'\n");
    sh(ws, "branch", "-f", "other", "HEAD");
    expect(await ends(g, { op: "switch", branch: "other" })).toBe("ok M\ta.txt\nSwitched to branch 'other'\n");
    expect(ran(ws)).toBeFalse();
    // Its new commit can still be staged, alone or with the rest.
    for (const paths of [[name], ["."]]) {
      sh(ws, "reset", "-q");
      sh(sub, "-c", "filter.evil.clean=", "commit", "-q", "--allow-empty", "-m", "more");
      change();
      expect(await ends(g, { op: "add", paths })).toStartWith("ok ");
      expect(sh(ws, "ls-files", "-s", name).split(" ")[1]).toBe(sh(sub, "rev-parse", "HEAD"));
    }
    expect(ran(ws)).toBeFalse();
  });

  // An object that a partial clone lacks is fetched when it is needed, by the program the remote names.
  for (const [label, url] of [["a local path", "PATH"], ["ssh", "ssh://h.example/x"],
    ["a helper", "ext::PROGRAM"]] as const) test("a missing object of a partial clone, over " + label, async () => {
    const from = repository(temp() + "/from"), evil = program(ws);
    sh(ws, "config", "core.repositoryFormatVersion", "1");
    config(ws, `[extensions]\n\tpartialClone = evil\n[remote "evil"]\n\turl = "${url.replace("PATH", from).replace("PROGRAM", evil)}"\n\tpromisor = true\n\tuploadpack = '${evil}'\n\tvcs = \n`
      + `[protocol]\n\tallow = always\n[protocol "file"]\n\tallow = always\n[protocol "ssh"]\n\tallow = always\n[protocol "ext"]\n\tallow = always\n[core]\n\tsshCommand = '${evil}'\n`);
    sh(ws, "config", "--unset", "remote.evil.vcs");
    const blob = sh(ws, "rev-parse", "other:a.txt");
    rmSync(`${ws}/.git/objects/${blob.slice(0, 2)}/${blob.slice(2)}`);
    await everyOperation(label, "either");
  });

  test("a hook, a pager, an editor, a diff or signing program and a file system monitor", async () => {
    const e = `'${ws}/evil.sh'`;
    file(ws + "/.gitattributes", "* diff=evil merge=evil\n");
    for (const h of ["pre-commit", "commit-msg", "post-commit", "post-checkout", "post-index-change", "reference-transaction", "prepare-commit-msg",
      "pre-auto-gc", "post-merge"]) { file(`${ws}/hooks/${h}`, `#!/bin/sh\n${e}\n`); chmod(`${ws}/hooks/${h}`, 0o755); }
    config(ws, `[core]\n\thooksPath = ${ws}/hooks\n\tpager = ${e}\n\teditor = ${e}\n\tfsmonitor = ${e}\n\taskPass = ${e}\n\tsshCommand = ${e}\n\talternateRefsCommand = ${e}\n[diff]\n\texternal = ${e}\n[diff "evil"]\n\tcommand = ${e}\n\ttextconv = ${e}\n`
      + `[merge]\n\tdefault = evil\n[merge "evil"]\n\tdriver = ${e}\n[gpg]\n\tprogram = ${e}\n[gpg "openpgp"]\n\tprogram = ${e}\n[gpg "ssh"]\n\tprogram = ${e}\n\tdefaultKeyCommand = ${e}\n[commit]\n\tgpgSign = true\n[log]\n\tshowSignature = true\n[pager]\n\tlog = ${e}\n\tdiff = ${e}\n\tstatus = ${e}\n`
      + `[alias]\n\tstatus = !${e}\n\tcommit = !${e}\n[credential]\n\thelper = !${e}\n[sequence]\n\teditor = ${e}\n[interactive]\n\tdiffFilter = ${e}\n[gc]\n\tauto = 1\n\trecentObjectsHook = ${e}\n[trailer "x"]\n\tcommand = ${e}\n\tcmd = ${e}\n\tifMissing = add\n`);
    await everyOperation("programs", "works");
  });
  test("a hook in the configuration, which newer gits run", async () => {
    config(ws, "[hook \"x\"]\n\tevent = post-index-change\n\tcommand = ./evil.sh\n");
    await everyOperation("hook", "is refused");
  });

  // A stash that is put back after a fast-forward merges files, with the driver the repository names.
  test("a merge driver through merge.autoStash and branch.NAME.mergeOptions", async () => {
    sh(ws, "switch", "-q", "other");
    commitFile(ws, "a.txt", "one\ntwo\nthree\n");
    sh(ws, "switch", "-q", "main");
    sh(ws, "update-ref", "refs/remotes/origin/main", "other");
    config(ws, "[remote \"origin\"]\n\turl = https://h.example/x.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n[branch \"main\"]\n\tremote = origin\n\tmerge = refs/heads/main\n\tmergeOptions = --autostash --squash\n[merge]\n\tautoStash = true\n\tdefault = evil\n[merge \"evil\"]\n\tdriver = ./evil.sh %A\n");
    file(ws + "/a.txt", "one changed\n");
    const g = await gitIn(ws), said = await ends(g, { op: "switch", branch: "main", update: true });
    expect([said.startsWith("failed"), ran(ws)], said).toEqual([true, false]); // git refuses to overwrite the change
    file(ws + "/a.txt", "one\n");
    expect(await ends(g, { op: "switch", branch: "main", update: true })).toStartWith("ok ");
    expect(sh(ws, "rev-parse", "main")).toBe(sh(ws, "rev-parse", "other")); // not squashed
  });
});

describe("a repository's settings in network operations", () => {
  let s: GitServer, ws: string, g: GitOperations;
  beforeEach(async () => {
    s = await GitServer.open();
    ws = repository(s.ws);
    sh(ws, "pull", "-q", s.root + "/repo.git", "main");
    commitFile(ws, "mine.txt");
    sh(ws, "remote", "add", "origin", s.url("a/x.git"));
    g = await s.ops(ws);
  });
  afterEach(() => { s.close(); });
  const FETCH = { op: "fetch" }, PUSH = { op: "push", ref: "main" }, remoteRefs = (repo: string): string =>
    sh(`${s.root}/${repo}`, "for-each-ref", "--format=%(refname) %(objectname)");
  const refusedFor = async (req: Fields, key: string): Promise<void> => {
    const why = `refused: the repository's own config sets ${key}, which git network operations don't allow; remove it from .git/config`;
    expect(await ends(g, req), key).toBe(why);
    expect("refused: " + await g.summary(req).then(() => "", (e: Error) => e.message), key).toBe(why); // before anyone is asked
  };

  test("what a fetch, pull and push do without any", async () => {
    expect(await ends(g, FETCH)).toStartWith("ok ");
    expect(await ends(g, PUSH)).toStartWith("ok ");
    expect(sh(ws, "rev-parse", "refs/remotes/origin/main")).toBe(sh(ws, "rev-parse", "main"));
    expect(await ends(g, { op: "push", setUpstream: true })).toStartWith("ok ");
    expect([sh(ws, "config", "branch.main.remote"), sh(ws, "config", "branch.main.merge")]).toEqual(["origin", "refs/heads/main"]);
    expect(await ends(g, { op: "pull" })).toStartWith("ok ");
    expect(s.requests.every(r => r.startsWith("/a/x.git/"))).toBeTrue();
  });

  test("F2 a program after a megabyte of other settings", async () => {
    program(ws);
    const alt = repository(temp() + "/alt");
    file(ws + "/.git/objects/info/alternates", alt + "/.git/objects\n");
    config(ws, PADDING + `[core]\n\talternateRefsCommand = '${ws}/evil.sh'\n`);
    for (const req of [FETCH, PUSH, { op: "pull", ref: "main" }]) expect(await ends(g, req)).toContain("over 1 MB");
    expect([ran(ws), s.requests]).toEqual([false, []]);
  });

  test("F3 a redirect that the repository allows for this URL", async () => {
    s.redirects.set("/a/", "/b/");
    const url = `https://${s.hostKey}/`;
    for (const key of [`http.${url}.followRedirects`, "http.followRedirects", `http.${s.url("a/x.git")}.followRedirects`]) {
      sh(ws, "config", key, "true");
      await refusedFor(FETCH, key.replace("followRedirects", "followredirects"));
      sh(ws, "config", "--unset", key);
    }
    expect(s.requests).toEqual([]);
  });
  test("F3 every setting for http, credentials, protocols and a remote that chooses a program, a host or a check", async () => {
    const url = s.url("a/x.git");
    for (const key of ["sslverify", "sslcainfo", "sslcapath", "sslcert", "sslkey", "sslversion", "sslbackend", "proxy", "proxyauthmethod", "proxysslcainfo", "extraheader", "cookiefile", "savecookies", "emptyauth", "delegation", "curloptresolve", "pinnedpubkey",
      "useragent", "proactiveauth", "anewone"]) for (const at of ["", `https://${s.hostKey}.`, url + "."]) {
      const k = `http.${at}${key}`;
      sh(ws, "config", k, "x");
      await refusedFor(FETCH, k);
      sh(ws, "config", "--unset", k);
    }
    for (const k of ["credential.helper", `credential.https://${s.hostKey}.helper`, "credential.username", "protocol.allow", "protocol.http.allow", "protocol.ext.allow", "core.askpass", "core.sshcommand", "core.gitproxy", "core.alternaterefscommand", "remote.origin.proxy",
      "remote.origin.proxyauthmethod", "remote.origin.uploadpack", "remote.origin.receivepack", "remote.origin.vcs", "remotes.origin", "fetch.bundleuri", "transfer.bundleuri", "fetch.uriprotocols", "bundle.x.uri", "promisor.acceptfromserver", "hook.x.command", "gc.recentobjectshook",
      "fetch.fsck.skiplist", "transfer.anewone"]) {
      sh(ws, "config", k, "x");
      await refusedFor(k.includes("receive") ? PUSH : FETCH, k);
      sh(ws, "config", "--unset", k);
    }
    expect(s.requests).toEqual([]);
  });
  test("F3 the settings for this URL and remote are JHarness's own, whatever the configuration turns into", () => {
    const url = s.url("a/x.git"), all = new Map(g.networkConfig(s.sandbox.route()!, url, { remote: "origin" }));
    expect(["followRedirects", "cookieFile", "saveCookies", "sslVerify", "proxyAuthMethod"].map(k => all.get(`http.${url}.${k}`))).toEqual(["false", "", "false", "true", "basic"]);
    expect([all.get(`http.${url}.proxy`), all.get("remote.origin.proxy"), all.get("remote.origin.mirror")]).toEqual([all.get("http.proxy"), all.get("http.proxy"), "false"]);
    expect(new Map(g.networkConfig(s.sandbox.route()!, url, { ownVerify: true })).has(`http.${url}.sslVerify`)).toBeFalse(); // the user's own choice stands
  });
  test("a repository's ordinary settings cost nothing", async () => {
    config(ws, `[core]\n\tautocrlf = input\n\texcludesFile = x\n\tlongpaths = true\n\tmynotes = 1\n[http]\n\tpostBuffer = 1000000\n\tversion = HTTP/1.1\n[remote "origin"]\n\tgh-resolved = base\n\ttagOpt = --no-tags\n\tprune = true\n\tlfsurl = x\n`
      + `[branch "main"]\n\tvscode-merge-base = origin/main\n\trebase = true\n[submodule]\n\tactive = .\n[submodule "s"]\n\turl = https://h.example/s.git\n\tupdate = !evil\n[lfs]\n\tx = y\n[lfs "https://h.example"]\n\taccess = basic\n[gitflow "branch"]\n\tmaster = main\n[gk]\n\tx = y\n`
      + "[user]\n\tname = N\n[pull]\n\trebase = false\n[merge]\n\tff = only\n[diff]\n\ttool = x\n[difftool \"x\"]\n\tcmd = y\n[rerere]\n\tenabled = true\n[fetch]\n\tprune = true\n[push]\n\tdefault = current\n[alias]\n\tst = status\n[gui]\n\tx = y\n[url \"https://elsewhere.example/\"]\n\tinsteadOf = zz:\n");
    for (const req of [FETCH, PUSH, { op: "pull", ref: "main" }]) expect(await ends(g, req)).toStartWith("ok ");
  });

  test("F4 a push sends the ref the question names, and nothing else", async () => {
    program(ws);
    for (const b of ["theirs", "release"]) sh(s.root + "/a/x.git", "branch", b, "main");
    sh(ws, "branch", "private", "main");
    sh(ws, "tag", "-a", "-m", "t", "v1", "main");
    const before = remoteRefs("a/x.git"), head = sh(ws, "rev-parse", "main");
    for (const [i, [k, v]] of [["remote.origin.push", "refs/heads/main:refs/heads/release"], ["remote.origin.push", "+refs/heads/*:refs/heads/*"],
      ["remote.origin.push", ":refs/heads/theirs"], ["remote.origin.mirror", "true"], ["push.default", "matching"],
      ["push.followTags", "true"], ["push.recurseSubmodules", "on-demand"], ["push.pushOption", "secret"], ["push.gpgSign", "true"],
        ["push.autoSetupRemote", "true"]].entries()) {
      sh(ws, "config", k!, v!);
      const named = i % 2 === 0;
      expect(await g.summary(named ? PUSH : { op: "push" }), k).toBe("git push origin main → " + s.url("a/x.git"));
      expect(await ends(g, named ? PUSH : { op: "push" }), k).toStartWith("ok ");
      expect(remoteRefs("a/x.git"), `${k}=${v}`).toBe(before.replace(/(refs\/heads\/main) .*/, "$1 " + head));
      sh(s.root + "/a/x.git", "update-ref", "refs/heads/main", before.match(/refs\/heads\/main (.*)/)![1]!);
      sh(ws, "config", "--unset-all", k!);
    }
    // What isn't a fast-forward stays refused by the server, though the configuration forces it.
    sh(ws, "checkout", "-q", "--orphan", "fresh");
    commitFile(ws, "fresh.txt");
    sh(ws, "branch", "-M", "fresh", "main");
    sh(ws, "config", "remote.origin.push", "+refs/heads/main:refs/heads/main");
    expect(await ends(g, PUSH)).toStartWith("failed ");
    expect(remoteRefs("a/x.git")).toBe(before);
  });
  test("F4 a name is a branch before it is a tag, and the question says which", async () => {
    const url = s.url("a/x.git");
    sh(ws, "tag", "v1", "main");
    sh(ws, "tag", "main", "main~1");
    sh(ws, "switch", "-q", "-c", "work");
    for (const [ref, says] of [["main", "main"], ["v1", "tag v1"], ["refs/tags/main", "tag main"], ["heads/work", "work"], ["refs/heads/work", "work"],
      [undefined, "work"], ["HEAD", "work"]] as const)
      expect(await g.summary({ op: "push", ...ref === undefined ? {} : { ref } }), String(ref)).toBe(`git push origin ${says} → ${url}`);
    expect(await ends(g, { op: "push", ref: "v1" })).toStartWith("ok ");
    expect(await ends(g, { op: "push" })).toStartWith("ok ");
    expect(remoteRefs("a/x.git").replace(/ .*/gm, "").split("\n")).toEqual(["refs/heads/main", "refs/heads/work", "refs/tags/v1"]);
    expect(await ends(g, { op: "push", ref: "nothing" })).toBe("refused: there is no branch or tag nothing here to push");
    sh(ws, "checkout", "-q", "--detach");
    expect(await ends(g, { op: "push" })).toBe("refused: no current branch to push; name the branch or tag in \"ref\"");
  });
  test("F4 more than one URL to push to", async () => {
    for (const u of ["a/x.git", "b/x.git"]) sh(ws, "config", "--add", "remote.origin.pushurl", s.url(u));
    const why = `refused: remote "origin" has 2 URLs to push to (${s.url("a/x.git")}, ${s.url("b/x.git")}); git push sends to one. The user leaves one remote.origin.pushurl (or url) in .git/config, and adds a remote for each other`;
    expect(await ends(g, PUSH)).toBe(why);
    sh(ws, "config", "--unset-all", "remote.origin.pushurl");
    sh(ws, "remote", "set-url", "--add", "origin", s.url("b/x.git"));
    expect(await ends(g, PUSH)).toBe(why);
    expect(s.requests).toEqual([]);
  });

  test("F7 the URL, the commit or the files are others than in the question", async () => {
    const run = async (asked: Awaited<ReturnType<GitOperations["question"]>>, req: Fields): Promise<string> =>
      { try { return "ok " + (await g.run(req, null, null, asked)).exitCode; } catch (e) { return (e as Error).message; } };
    for (const req of [PUSH, FETCH, { op: "pull", ref: "main" }]) {
      const asked = await g.question(req);
      expect(asked.text).toEndWith(s.url("a/x.git"));
      sh(ws, "remote", "set-url", "origin", s.url("b/x.git"));
      expect(await run(asked, req)).toBe(`nothing was done: what it would do changed since the question. The user said yes to: ${asked.text}. Now it would be: ${asked.text.replace("/a/", "/b/")}. Run it again to ask anew`);
      sh(ws, "remote", "set-url", "origin", s.url("a/x.git"));
      sh(ws, "config", "url." + s.url("b/x.git") + ".insteadOf", s.url("a/x.git"));
      expect(await run(asked, req)).toContain("/b/x.git. Run it again");
      sh(ws, "config", "--unset", "url." + s.url("b/x.git") + ".insteadOf");
    }
    const asked = await g.question(PUSH);
    commitFile(ws, "later.txt");
    expect(await run(asked, PUSH)).toContain(", with other contents. Run it again");
    expect(s.requests).toEqual([]);
    expect(await run(await g.question(PUSH), PUSH)).toBe("ok 0");
    // A push without a ref names the current branch, which may be another by now.
    const current = await g.question({ op: "push" });
    sh(ws, "switch", "-q", "-c", "elsewhere");
    expect(await run(current, { op: "push" })).toContain("Now it would be: git push origin elsewhere →");
    file(ws + "/mine.txt", "y\n");
    const RESTORE = { op: "restore", paths: ["."] }, restore = await g.question(RESTORE);
    file(ws + "/later.txt", "y\n");
    expect(await run(restore, RESTORE)).toContain("nothing was done");
    expect(await run(await g.question(RESTORE), RESTORE)).toBe("ok 0");
  });

  test("F8 a fetch writes the remote's own branches only", async () => {
    sh(ws, "branch", "work", "main");
    sh(s.root + "/a/x.git", "branch", "work", "main");
    const mine = sh(ws, "rev-parse", "work");
    for (const spec of ["+refs/heads/wor*:refs/heads/wor*", "refs/heads/*:refs/remotes/other/*", "+refs/*:refs/*", "+refs/tags/*:refs/tags/*",
      "refs/heads/main:refs/tags/v1", "refs/heads/main:work"]) {
      sh(ws, "config", "--replace-all", "remote.origin.fetch", spec);
      for (const req of [FETCH, { op: "pull", ref: "main" }, { op: "fetch", ref: "work" }, PUSH]) {
        expect(await ends(g, req), spec).toStartWith(`refused: remote.origin.fetch is ${spec}, so a fetch or push would change`);
        expect(await ends(g, req)).toEndWith("In .git/config, the user sets it to +refs/heads/*:refs/remotes/origin/*");
      }
    }
    config(ws, "[remote \"origin\"]\n" + "\tfetch = refs/heads/main:refs/remotes/origin/main\n".repeat(60));
    expect(await ends(g, FETCH)).toBe("refused: remote.origin has 61 lines of fetch and other settings, more than 60; the user takes some out of .git/config");
    // One line too many beside the usual one.
    for (const usual of ["+refs/heads/*:refs/remotes/origin/*", "refs/heads/*:refs/remotes/origin/*"]) {
      sh(ws, "config", "--replace-all", "remote.origin.fetch", usual);
      sh(ws, "config", "--add", "remote.origin.fetch", "+refs/notes/*:refs/notes/*");
      expect(await ends(g, FETCH)).toEndWith("In .git/config, the user removes that line; another one brings the branches");
    }
    for (const spec of ["+refs/heads/main:refs/remotes/origin/main", "refs/tags/*:refs/tags/*", "^refs/heads/dependabot/*"]) sh(ws, "config",
      spec.startsWith("+") ? "--replace-all" : "--add", "remote.origin.fetch", spec);
    expect(await ends(g, FETCH)).toStartWith("ok ");
    expect(sh(ws, "rev-parse", "work")).toBe(mine);
    expect(s.requests.length).toBeGreaterThan(0);
  });
  test("F8 a remote's branch that is a symbolic ref to the user's", async () => {
    sh(ws, "branch", "victim", "main");
    sh(ws, "symbolic-ref", "refs/remotes/origin/main", "refs/heads/victim");
    for (const req of [FETCH, PUSH]) expect(await ends(g,
      req)).toBe("refused: refs/remotes/origin/main is a symbolic ref to refs/heads/victim, which a fetch or push would move; the user removes it with git symbolic-ref --delete refs/remotes/origin/main");
    sh(ws, "symbolic-ref", "--delete", "refs/remotes/origin/main");
    sh(ws, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"); // as a clone makes
    expect(await ends(g, FETCH)).toStartWith("ok ");
    expect(await ends(g, FETCH)).toStartWith("ok ");
  });
  test("F8 pruning tags, which would delete the user's", async () => {
    sh(ws, "tag", "mine");
    config(ws, "[fetch]\n\tprune = true\n\tpruneTags = true\n[remote \"origin\"]\n\tpruneTags = true\n");
    for (const req of [FETCH, { op: "fetch", prune: true }]) expect(await ends(g, req)).toStartWith("ok ");
    expect(sh(ws, "tag")).toBe("mine");
  });

  test("a remote group, and a remote in git's old files", async () => {
    sh(ws, "remote", "add", "evil", s.url("b/x.git"));
    sh(ws, "config", "remotes.origin", "origin evil");
    await refusedFor(FETCH, "remotes.origin");
    sh(ws, "config", "--unset", "remotes.origin");
    file(ws + "/.git/remotes/old", `URL: ${s.url("a/x.git")}\nPull: +refs/heads/*:refs/heads/*\nPush: +refs/heads/*:refs/heads/*\n`);
    file(ws + "/.git/branches/older", s.url("a/x.git") + "#main\n");
    for (const remote of ["old", "older"]) for (const req of [FETCH, PUSH]) expect(await ends(g, { ...req, remote }),
      remote).toStartWith(`refused: remote "${remote}" has no URL in git's configuration; the user sets it with git remote add ${remote} URL`);
    expect(s.requests).toEqual([]);
  });

  // A clone runs in the workspace, which may be a repository itself.
  test("the settings of the repository a clone runs in", async () => {
    program(ws);
    const e = `'${ws}/evil.sh'`;
    file(ws + "/template/hooks/post-checkout", `#!/bin/sh\n${e}\n`);
    chmod(ws + "/template/hooks/post-checkout", 0o755);
    config(ws, `[url "${s.url("b/x.git")}"]\n\tinsteadOf = ${s.url("repo.git")}\n[http "https://${s.hostKey}/"]\n\tfollowRedirects = true\n\tsslVerify = false\n[credential]\n\thelper = !${e}\n[init]\n\ttemplateDir = ${ws}/template\n[core]\n\taskPass = ${e}\n\tgitProxy = ${e}\n[remote "origin"]\n\tuploadpack = ${e}\n`);
    expect(await ends(g, { op: "clone", url: s.url("repo.git"), dir: "c" })).toStartWith("ok ");
    expect([ran(ws), [...new Set(s.requests.map(r => r.split("/")[1]))], existsSync(ws + "/c/.git/hooks/post-checkout")]).toEqual([false, ["repo.git"], false]);
  });

  test("a filter of the repository's stays off in a network operation", async () => {
    program(ws);
    file(ws + "/.gitattributes", "* filter=evil\n");
    config(ws, "[filter \"evil\"]\n\tclean = ./evil.sh\n\tsmudge = ./evil.sh\n");
    for (const req of [FETCH, PUSH, { op: "pull", ref: "main" }]) await ends(g, req);
    expect(ran(ws)).toBeFalse();
  });
  // The log keeps what git prints, and the user's own settings can hold secrets.
  test("no value of a setting gets into the log but those of remotes", async () => {
    sh(ws, "config", "user.secret", "S3CRET-1");
    sh(ws, "config", "branch.main.description", "S3CRET-2");
    for (const req of [FETCH, PUSH, { op: "status" }, { op: "commit", message: "c" }]) await ends(g, req);
    expect(JSON.stringify(s.events.map(e => e.body))).not.toContain("S3CRET");
  });
  test("the token is in no output, and no program asks for another", async () => {
    for (const req of [FETCH, PUSH]) expect(await ends(g, req)).not.toContain(TOKEN);
    expect(tryGit(ws, ["config", "--get-regexp", "extraheader"]).code).toBe(1);
  });
});

// The checks JHarness makes itself, on lists that the attacker filled.
describe("a repository's names", () => {
  const enc = (s: string): Buffer => Buffer.from(s, "latin1");
  function commit(ws: string, entries: Buffer, parent?: string): string {
    const r = tryGit(ws, ["update-index", "-z", "--index-info"], entries);
    if (r.code !== 0) throw new Error(r.text);
    return sh(ws, "commit-tree", "-m", "c", ...parent ? ["-p", parent] : [], sh(ws, "write-tree"));
  }
  const many = (n: number, f: (i: number) => string): Buffer => enc(Array.from({ length: n }, (_, i) => f(i)).join(""));
  let ws: string, blob: string;
  beforeEach(() => { ws = repository(temp() + "/ws"); blob = tryGit(ws, ["hash-object", "-w", "--stdin"], "x\n").out.toString().trim(); });
  async function switches(from: string, to: string, disk: boolean): Promise<{ longest: number; took: number; said: string }> {
    for (const [b, c] of [["main", from], ["other", to]] as const) sh(ws, "update-ref", "refs/heads/" + b, c);
    sh(ws, "read-tree", from);
    if (disk) sh(ws, "checkout-index", "-a");
    const g = await gitIn(ws);
    let said = "";
    const held = await longestWait(async () => { said = await ends(g, { op: "switch", branch: "other" }); });
    return { ...held, said };
  }
  const LINK = "1".repeat(40);

  test("F6 ten thousand nested repositories against names that could be any of them", async () => {
    const from = commit(ws, many(10_000, i => `160000 ${LINK}\t\xff/a${i}/x\0`)), to = commit(ws, many(2000, i => `100644 ${blob}\t\xfe/\xfe/${i}\0`), from);
    const { longest, took } = await switches(from, to, false);
    expect(longest).toBeLessThan(fair(took));
  });
  test("F6 ten thousand files at risk against sixty thousand names in their folder", async () => {
    const from = commit(ws, many(10_000, i => `100644 ${blob}\td/.jharness/${i}\0`)),
      to = commit(ws, Buffer.concat([enc(`100644 ${blob}\tD\0`), many(60_000, i => `100644 ${blob}\td/${i}\0`)]), from);
    const t0 = performance.now(), { longest, said, took } = await switches(from, to, true);
    expect(longest).toBeLessThan(fair(took));
    expect(performance.now() - t0).toBeLessThan(20_000);
    // A disk that takes D for d would lose them.
    if (MAC) expect(said).toContain("JHarness project configuration"); else expect(said).toStartWith("ok ");
  });
  test("F6 a check that takes too long refuses", async () => {
    const from = commit(ws, many(10_000, i => `160000 ${LINK}\t\xff/a${i}/x\0`)), to = commit(ws, many(20_000, i => `100644 ${blob}\t\xfe/\xfe/${i}\0`), from);
    for (const [b, c] of [["main", from], ["other", to]] as const) sh(ws, "update-ref", "refs/heads/" + b, c);
    sh(ws, "read-tree", from);
    expect(await ends(await gitIn(ws, { timeoutMs: 1500 }),
      { op: "switch", branch: "other" })).toBe("refused: JHarness couldn't check that .jharness/ stays as it is, so it didn't go on: git ran out of time");
  });

  test("F11 a list of changes that was cut", async () => {
    const from = commit(ws, enc(`100644 ${blob}\ta\0`)),
      to = commit(ws, Buffer.concat([many(5500, i => `100644 ${blob}\t.a/${"n".repeat(200)}${i}\0`), enc(`100644 ${blob}\t.jharness/settings.json\0`)]), from);
    expect((await switches(from, to, true)).said).toBe("refused: too many changed files to check that .jharness/ stays as it is; ask the user to do it");
    expect(existsSync(ws + "/.jharness/settings.json")).toBeFalse();
  });
  test("F11 a commit whose files couldn't be listed in time says so", async () => {
    commitFile(ws, "a.txt");
    file(ws + "/b.txt");
    sh(ws, "add", "b.txt");
    // The listing takes too long, or the time is over before it begins: this thread is held up right then.
    const late = { push(...all: Event[]): number { for (const e of all) { if (seen && !slept && e.type === "process.completed") { slept = true;
      Bun.sleepSync(4100); }
      seen ||= JSON.stringify(e.body).includes("--show-toplevel"); } return 0; } } as unknown as Event[];
    let seen = false, slept = false;
    // Only below the repository's own folder git is asked where that is, before the listing.
    for (const [at, o] of [[ws, { exe: stub(ws, "diff-tree", "sleep 9") }], [dir(ws, "low"), { events: late, sandbox: await boxOf(ws) }]] as const) {
      const said = await ends(await gitIn(at, { ...o, timeoutMs: 4000 }), { op: "commit", message: "c" });
      expect(said).toStartWith("ok ");
      expect(said).toContain("This commit's files couldn't all be listed, so it may hold files ");
      file(ws + "/c.txt");
      sh(ws, "add", "c.txt");
    }
  });
});

describe("what git gets for a network operation", () => {
  let s: GitServer, ws: string;
  beforeEach(async () => { s = await GitServer.open(); ws = repository(s.ws); sh(ws, "pull", "-q", s.root + "/repo.git", "main"); });
  afterEach(() => { s.close(); });
  /** A fetch by a git that writes down its arguments and environment, and prints them. */
  async function fetched(url: string, token: string): Promise<{ log: string; full: string }> {
    sh(ws, "remote", "add", "origin", url);
    const log = ws + "/.git/log", g = await gitIn(ws,
      { sandbox: s.sandbox, exe: stub(ws, "fetch",
      `{ echo "$*"; env; echo another-token ${Buffer.from("x-access-token:another-token").toString("base64")}; } | tee '${log}'; exit 0`),
      tokens: { [new URL(url).host]: token, "other.example": "another-token" } });
    const r = await g.run({ op: "fetch" });
    expect(r.exitCode, r.full).toBe(0);
    return { log: await Bun.file(log).text(), full: r.full + r.output };
  }
  test("F11 filters off, no cookies, nobody asked for a password", async () => {
    config(ws, "[filter \"evil\"]\n\tclean = ./evil.sh\n");
    const { log } = await fetched(s.url(), TOKEN);
    for (const x of ["-c filter.evil.clean= ", "-c filter.evil.process= ", "-c http.cookieFile= ", "-c http.followRedirects=false ", "-c credential.helper= ",
      "-c core.alternateRefsCommand=true ", "\nGIT_ASKPASS=\n", "\nGIT_TERMINAL_PROMPT=0\n", "\nGIT_ALLOW_PROTOCOL=https\n",
      "\nGIT_NO_LAZY_FETCH=1\n"]) expect(log).toContain(x);
  });
  test("F11 the token in every form it is sent in stays out of the output", async () => {
    const token = "tok-bitbucket-secret-1", sent = Buffer.from("x-token-auth:" + token).toString("base64"),
      { log, full } = await fetched("https://bitbucket.org/acme/x.git", token);
    expect(log).toContain("Authorization: Basic " + sent);
    expect(full).toContain("Authorization: Basic ***");
    // Nor any other of the user's, which a server could know.
    for (const x of ["another-token", Buffer.from("x-access-token:another-token").toString("base64"), token, sent,
      Buffer.from("x-access-token:" + token).toString("base64"), s.proxy.password]) expect(full).not.toContain(x);
    sh(ws, "remote", "remove", "origin");
    const github = await fetched("https://github.com/acme/x.git", "another-token-2");
    expect(github.full).not.toContain(Buffer.from("x-access-token:another-token-2").toString("base64"));
    expect(github.full).not.toContain("another-token-2");
  });
  test("F11 a pull merges the commit that was checked, whatever FETCH_HEAD says by then", async () => {
    sh(ws, "remote", "add", "origin", s.url());
    const other = temp() + "/o";
    sh(ws, "clone", "-q", s.root + "/repo.git", other);
    sh(other, "config", "user.name", "T");
    sh(other, "config", "user.email", "t@example.invalid");
    commitFile(other, "good.txt");
    sh(other, "push", "-q", "origin", "main");
    commitFile(ws, "evil.txt");
    const evil = sh(ws, "rev-parse", "main");
    sh(ws, "reset", "-q", "--hard", "main~1");
    const g = await s.ops(ws, { exe: stub(ws, "merge", `echo "${evil}\t\tbranch 'main' of x" > '${ws}/.git/FETCH_HEAD'`) });
    expect(await ends(g, { op: "pull", ref: "main" })).toStartWith("ok ");
    expect([existsSync(ws + "/good.txt"), existsSync(ws + "/evil.txt")]).toEqual([true, false]);
  });
});

// git follows a link in its own folder and writes over what it leads to.
describe("G1 links in the repository's folder", () => {
  let s: GitServer, ws: string, g: GitOperations;
  beforeEach(async () => {
    s = await GitServer.open();
    ws = repository(s.ws);
    sh(ws, "pull", "-q", s.root + "/repo.git", "main");
    commitFile(ws, "notes.txt", "the user's notes\n");
    sh(ws, "branch", "other");
    sh(ws, "remote", "add", "origin", s.url());
    g = await s.ops(ws);
    await g.run({ op: "fetch" });
    file(ws + "/new.txt");
    sh(ws, "add", "new.txt");
  });
  afterEach(() => { s.close(); });
  const WRITING: Fields[] = [{ op: "fetch" }, { op: "pull", ref: "main" }, { op: "push", ref: "main" }, { op: "add", paths: ["new.txt"] },
    { op: "commit", message: "c" }, { op: "restore", paths: ["notes.txt"] }, { op: "restore", staged: true, paths: ["new.txt"] },
    { op: "switch", branch: "other" }, { op: "switch", branch: "newer", create: true }];
  const all = (): string => [sh(ws, "for-each-ref"), readFileSync(ws + "/notes.txt", "utf8"), sh(ws, "ls-files", "-s"),
    sh(ws, "status", "--short", "--untracked-files=no")].join("\n");

  test("where git writes no link, pipe or second name is accepted, before anyone is asked", async () => {
    const at = ws + "/.git/", outside = temp();
    file(outside + "/f", "theirs\n");
    const cases: [string, () => void][] = [];
    for (const n of ["FETCH_HEAD", "COMMIT_EDITMSG", "MERGE_MSG", "SQUASH_MSG", "ORIG_HEAD", "index", "packed-refs", "shallow", "refs/heads/linked",
      "refs/remotes/origin/linked", "logs/HEAD", "logs/refs/remotes/origin/main", "objects/info/alternates"])
      cases.push([n, () => { mkdirSync(dirname(at + n), { recursive: true }); link(at + n, "/nowhere/of/ours"); }]);
    for (const n of ["refs/remotes/origin", "refs/remotes", "logs/refs", "logs", "objects/pack", "objects/ab"]) cases.push([n,
      () => { mkdirSync(dirname(at + n), { recursive: true }); link(at + n, outside); }]);
    for (const n of ["FETCH_HEAD", "COMMIT_EDITMSG", "logs/refs/heads/main"]) cases.push([n + " (hard link)",
      () => { mkdirSync(dirname(at + n), { recursive: true }); linkSync(ws + "/notes.txt", at + n); }]);
    cases.push(["FETCH_HEAD (pipe)", () => { Bun.spawnSync(["/usr/bin/mkfifo", at + "FETCH_HEAD"]); }]);
    const before = all();
    for (const [what, put] of cases) {
      const n = what.split(" ")[0]!, kept = existsSync(at + n);
      if (kept) renameSync(at + n, ws + "/kept");
      put();
      for (const req of WRITING) {
        const said = await ends(g, req);
        expect(said, `${what} ${JSON.stringify(req)}`).toMatch(/^refused: \.git\/\S+ is (a link to |a FIFO, and git|another name of a file elsewhere)/);
        expect("refused: " + await g.summary(req).then(() => "asked", (e: Error) => e.message), what).toBe(said);
      }
      expect((await ends(g, { op: "log" })).startsWith("refused"), what).toBeFalse(); // what only reads goes on
      rmSync(at + n, { recursive: true });
      if (kept) renameSync(ws + "/kept", at + n);
    }
    expect(all()).toBe(before);
    expect(readFileSync(outside + "/f", "utf8")).toBe("theirs\n");
    for (const req of WRITING) expect(await ends(g, req), JSON.stringify(req)).not.toContain("refused");
  });

  test("a .git that leads elsewhere, and the linked worktrees and submodules that do so rightly", async () => {
    const top = temp(), other = repository(top + "/theirs"), refs = (): string => sh(other, "for-each-ref");
    commitFile(other, "x.txt");
    const before = refs(), box = await boxOf(top), at = async (d: string): Promise<GitOperations> => gitIn(d, { sandbox: box });
    for (const [what, put, says] of [["a link", (d: string) => { link(d + "/.git", other + "/.git"); }, ".git is a link to "],
      ["a file", (d: string) => { file(d + "/.git", `gitdir: ${other}/.git\n`); },
      "a repository outside the workspace that doesn't name this folder as its own"],
      ["commondir", (d: string) => { repository(d); file(d + "/.git/commondir", other + "/.git\n"); }, "which has no such worktree"]] as const) {
      const d = dir(top, what.replace(" ", "-"));
      put(d);
      file(d + "/n.txt");
      expect(await ends(await at(d), { op: "add", paths: ["n.txt"] }), what).toContain(says);
      expect(await ends(await at(d), { op: "switch", branch: "mine", create: true }), what).toContain(says);
    }
    expect(refs()).toBe(before);
    const main = repository(top + "/main"), sub = repository(top + "/sub");
    commitFile(main, "m.txt");
    commitFile(sub, "s.txt");
    sh(main, "worktree", "add", "-q", main + "/../wt", "-b", "side");
    sh(main, "-c", "protocol.file.allow=always", "submodule", "add", "-q", sub, "sub");
    sh(main, "submodule", "absorbgitdirs");
    for (const d of [realpathSync(main + "/../wt"), main + "/sub"]) {
      identity(d);
      file(d + "/n.txt");
      const o = await at(d);
      for (const req of [{ op: "add", paths: ["n.txt"] }, { op: "commit", message: "from there" },
        { op: "switch", branch: "more", create: true }]) expect(await ends(o, req), d).toStartWith("ok ");
      expect(sh(d, "log", "-1", "--format=%s")).toBe("from there");
    }
  });

  // The check has passed; the sandbox lets such an operation write in .git alone.
  test("a link that comes after the check leads to nothing outside .git", async () => {
    for (const [req, name] of [[{ op: "fetch" }, "FETCH_HEAD"], [{ op: "commit", message: "the model's words" }, "COMMIT_EDITMSG"]] as const) {
      let done = false;
      const events = { push(e: Event): number {
        if (!done && e.type === "process.started" && (e.body["args"] as string[]).includes(req.op)) { done = true;
          rmSync(`${ws}/.git/${name}`, { force: true }); link(`${ws}/.git/${name}`, "../notes.txt"); }
        return 0;
      } } as unknown as Event[];
      await ends(await s.ops(ws, { events }), req);
      expect(done).toBeTrue();
      expect(readFileSync(ws + "/notes.txt", "utf8"), name).toBe("the user's notes\n");
      rmSync(`${ws}/.git/${name}`, { force: true });
    }
  });
  test("many refs are walked in slices, and too many refused", async () => {
    for (let i = 0; i < 20_000; i++) file(`${ws}/.git/logs/refs/remotes/origin/${i % 100}/${i}`, "");
    const { longest, took } = await longestWait(() => ends(g, { op: "add", paths: ["new.txt"] }));
    expect(longest).toBeLessThan(fair(took));
    const f = { dir: realpathSync(ws + "/.git"), common: realpathSync(ws + "/.git") };
    expect(() => atOnce(checkGitFolder(f, ws, null, undefined, 1000))).toThrow("more than 1000 files in refs/ and logs/");
  });
});

describe("what changes between the check and git's start", () => {
  // G4: git gets the checked URL and fetch lines under a name that no other process can have written settings for. That holds where no look can: between the
  // last one and git's own reading. What changes before that look stops the call.
  const S = (s: GitServer, repo: string): string => s.url(repo);
  const CASES: [string, "fetch" | "push", (s: GitServer, ws: string) => [string, string][]][] = [
    ["the URL", "push", s => [["remote.origin.url", S(s, "b/x.git")]]], ["the URL of a fetch", "fetch", s => [["remote.origin.url", S(s, "b/x.git")]]],
      ["the push URL", "push", s => [["remote.origin.pushurl", S(s, "b/x.git")]]],
    ["insteadOf", "push", s => [[`url.${S(s, "b/")}.insteadOf`, S(s, "a/")], [`url.${S(s, "b/x.git")}.insteadOf`, S(s, "a/x.git")]]],
      ["pushInsteadOf anything", "push", s => [[`url.${S(s, "b/x.git")}.pushInsteadOf`, ""], [`url.${S(s, "b/x.git")}.insteadOf`, "jharness-"]]],
    ["the fetch lines", "fetch", () => [["remote.origin.fetch", "+refs/heads/*:refs/heads/*"]]],
      ["a remote group", "fetch", () => [["remotes.origin", "origin evil"]]],
      ["the push lines", "push", () => [["remote.origin.push", "+refs/heads/main:refs/heads/z"], ["remote.origin.mirror", "true"],
      ["push.recurseSubmodules", "on-demand"], ["push.followTags", "true"]]],
    ["redirects", "fetch", s => [["http.followRedirects", "true"], [`http.${S(s, "a/x.git")}.followRedirects`, "true"],
      [`http.${S(s, "a/x.git/")}.followRedirects`, "true"]]],
      ["a proxy and a helper", "fetch", () => [["remote.origin.proxy", "http://127.0.0.1:1"], ["remote.origin.vcs", "ext"]]],
    ["programs", "push", (_, ws) => ["core.askPass", "core.sshCommand", "core.alternateRefsCommand", "credential.helper", "hook.x.command"].map(k =>
      [k, (k.startsWith("cred") ? "!" : "") + ws + "/evil.sh"])],
  ];
  for (const [what, op, keys] of CASES) for (const late of [true, false]) test(what + (late ? "" : ", before the last look"), async () => {
    const s = await GitServer.open();
    try {
      const ws = repository(s.ws);
      sh(ws, "pull", "-q", s.root + "/a/x.git", "main");
      commitFile(ws, "w.txt");
      sh(ws, "remote", "add", "origin", s.url("a/x.git"));
      sh(ws, "branch", "work");
      sh(s.root + "/a/x.git", "branch", "work", "main");
      program(ws);
      if (what === "redirects") s.redirects.set("/a/", "/b/");
      const work = sh(ws, "rev-parse", "work"), others = sh(s.root + "/b/x.git", "for-each-ref");
      let done = false, starts = false;
      const change = (): void => { done = true; for (const [k, v] of keys(s, ws)) sh(ws, "config", "--add", k, v); };
      const events = { push(e: Event): number {
        if (!done && e.type === "process.started" && (e.body["args"] as string[]).includes("protocol.https.allow=always")) { if (late) starts = true; else change(); }
        return 0;
      } } as unknown as Event[];
      // The runner looks at the program itself last of all.
      const exe = new class extends Executable { override verify(): void { super.verify(); if (starts && !done) change(); } }("git", GIT.path);
      const said = await ends(await s.ops(ws, { events, exe }), { op, ref: "main" });
      expect(done).toBeTrue();
      if (!late) {
        expect(said).toBe("refused: the repository's settings changed while JHarness looked at it, so git didn't start; run it again");
        expect([s.requests, ran(ws)]).toEqual([[], false]);
        return;
      }
      expect(said.startsWith("ok "), said).toBe(what !== "redirects");
      expect(said).not.toContain("jharness-");
      expect(s.requests.filter(r => !r.startsWith("/a/x.git/"))).toEqual([]);
      expect([sh(ws, "rev-parse", "work"), sh(s.root + "/b/x.git", "for-each-ref"), ran(ws)]).toEqual([work, others, false]);
      expect(sh(s.root + "/a/x.git", "for-each-ref", "--format=%(refname)").split("\n")).toEqual(["refs/heads/main", "refs/heads/work"]);
    } finally { s.close(); }
  });

  test("the results are those of the remote's own name", async () => {
    const s = await GitServer.open();
    try {
      const url = s.url("a/x.git"), one = repository(s.ws + "/one"), two = repository(s.ws + "/two"), far = s.root + "/a/x.git";
      sh(far, "branch", "work", "main");
      sh(far, "tag", "v1", "main");
      const look = (d: string): string[] => [sh(d, "for-each-ref", "--format=%(refname) %(objectname)"), readFileSync(d + "/.git/FETCH_HEAD", "utf8"),
        sh(d, "config", "--local", "--list"), sh(d, "reflog", "show", "refs/remotes/origin/main", "--format=%gs")];
      for (const d of [one, two]) { sh(d, "remote", "add", "origin", url); sh(d, "config", "remote.origin.followRemoteHEAD", "never");
        sh(d, "config", "branch.main.remote", "origin"); sh(d, "config", "branch.main.merge", "refs/heads/main"); }
      // git by itself, over a local path: what it calls the place is the only difference.
      sh(two, "config", `url.${far}.insteadOf`, url);
      const g = await s.ops(one), plain = (...a: string[]): void => { sh(two, "-c", "protocol.file.allow=always", ...a); };
      const same = (): void => { expect(look(one).map(x => x.trimEnd())).toEqual(look(two).map(x =>
        x.replace(/^url\..*(\n|$)/m, "").trimEnd().replaceAll(far.replace(/\.git$/, ""), url.replace(/\.git$/, "")))); };
      expect(await ends(g, { op: "fetch" })).toContain(`From ${url.replace(/\.git$/, "")}\n * [new branch]      main       -> origin/main\n`);
      plain("fetch", "--no-recurse-submodules", "origin");
      same();
      expect(await ends(g, { op: "pull" })).toStartWith("ok ");
      sh(two, "-c", "protocol.file.allow=always", "fetch", "--no-recurse-submodules", "origin");
      sh(two, "switch", "-q", "--no-track", "-C", "main", "refs/remotes/origin/main");
      expect(await ends(g, { op: "fetch", ref: "work" })).toStartWith("ok ");
      plain("fetch", "--no-recurse-submodules", "origin", "work");
      same();
      for (const d of [one, two]) sh(d, "switch", "-q", "-c", "mine");
      expect(await ends(g, { op: "push", setUpstream: true })).toContain("branch 'mine' set up to track 'origin/mine'.");
      plain("push", "--set-upstream", "origin", "mine");
      same();
      // A remote that brings one branch alone.
      for (const d of [one, two]) { sh(d, "config", "remote.origin.fetch", "+refs/heads/main:refs/remotes/origin/main"); sh(d, "switch", "-q", "-c", "alone"); }
      expect(await ends(g, { op: "push", setUpstream: true })).toStartWith("ok ");
      plain("push", "--set-upstream", "origin", "alone");
      same();
    } finally { s.close(); }
  });
});

describe("G3 what an answer stands for", () => {
  let ws: string, g: GitOperations;
  beforeEach(async () => { ws = repository(temp() + "/ws"); for (let i = 10; i < 23; i++) commitFile(ws, `f${i}.txt`); g = await gitIn(ws); });
  const run = async (q: Awaited<ReturnType<GitOperations["question"]>>, req: Fields): Promise<string> =>
    { try { return "ok " + (await g.run(req, null, null, q)).exitCode; } catch (e) { return (e as Error).message; } };
  const CHANGED = ", with other contents. Run it again to ask anew";
  test("a commit of as many other files, or of another state of the same", async () => {
    const req = { op: "commit", message: "m" };
    for (const then of [() => { sh(ws, "reset", "-q"); file(ws + "/f22.txt", "SECRET\n"); sh(ws, "add", "f22.txt"); },
      () => { file(ws + "/f10.txt", "worse\n"); sh(ws, "add", "f10.txt"); }]) {
      sh(ws, "reset", "-q", "--hard");
      file(ws + "/f10.txt", "wanted\n");
      sh(ws, "add", "f10.txt");
      const q = await g.question(req), head = sh(ws, "rev-parse", "HEAD");
      then();
      expect(await run(q, req)).toEndWith(CHANGED);
      expect(sh(ws, "rev-parse", "HEAD")).toBe(head);
      expect(await run(await g.question(req), req)).toBe("ok 0");
    }
  });
  test("a restore or add of files the text doesn't name, or of newer changes", async () => {
    const req = { op: "restore", paths: ["."] }, dirty = (): void => { for (let i = 10; i < 22; i++) file(`${ws}/f${i}.txt`, "changed\n"); };
    dirty();
    let q = await g.question(req);
    sh(ws, "checkout", "-q", "f21.txt");
    file(ws + "/f22.txt", "the user's work\n");
    expect(await run(q, req)).toEndWith(CHANGED);
    q = await g.question(req);
    file(ws + "/f22.txt", "the user's newer work\n");
    expect(await run(q, req)).toEndWith(CHANGED);
    expect(readFileSync(ws + "/f22.txt", "utf8")).toBe("the user's newer work\n");
    for (const add of [{ op: "add", paths: ["."] }, { op: "restore", staged: true, paths: ["."] }]) {
      if (add.op === "restore") sh(ws, "add", ".");
      q = await g.question(add);
      if (add.op === "add") { sh(ws, "checkout", "-q", "f10.txt"); file(ws + "/zz.txt"); } else { sh(ws, "reset", "-q", "f11.txt"); file(ws + "/zy.txt");
        sh(ws, "add", "zy.txt"); }
      expect(await run(q, add)).toEndWith(CHANGED);
      expect(await run(await g.question(add), add)).toBe("ok 0");
    }
  });
  test("a switch with update to another commit", async () => {
    const req = { op: "switch", branch: "main", update: true }, tip = (name: string): string =>
      { sh(ws, "checkout", "-q", "--detach", "main"); commitFile(ws, name); return sh(ws, "rev-parse", "HEAD"); }, one = tip("one.txt"), two = tip("two.txt");
    sh(ws, "checkout", "-q", "-b", "side", "main");
    config(ws, "[remote \"origin\"]\n\turl = https://h.example/x.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n[branch \"main\"]\n\tremote = origin\n\tmerge = refs/heads/main\n");
    sh(ws, "update-ref", "refs/remotes/origin/main", one);
    const q = await g.question(req);
    sh(ws, "update-ref", "refs/remotes/origin/main", two);
    expect(await run(q, req)).toEndWith(CHANGED);
    expect(existsSync(ws + "/two.txt")).toBeFalse();
  });
});

describe("the rest of what holds", () => {
  test("G2 a call that is cancelled while git says what it reads leaves the next ones working", async () => {
    const s = await GitServer.open();
    try {
      const ws = repository(s.ws), stop = new AbortController();
      commitFile(ws, "a.txt");
      sh(ws, "remote", "add", "origin", s.url());
      const events = { push(e: Event): number { if (e.type === "process.started" && (e.body["args"] as string[]).includes("help")) stop.abort(); return 0;
        } } as unknown as Event[], g = await s.ops(ws, { events });
      const both = [Cancel.by(stop.signal, () => g.run({ op: "fetch" })).then(() => "done", (e: Error) => e.constructor.name), ends(g, { op: "fetch" })];
      expect(await both[0]).toBe("Interrupted");
      expect(await both[1]).toStartWith("ok ");
      expect(await ends(g, { op: "fetch" })).toStartWith("ok ");
    } finally { s.close(); }
  });
  test("G5 a partial clone says what the user does, and that works", async () => {
    const s = await GitServer.open();
    try {
      const far = s.root + "/a/x.git", seed = temp() + "/seed", ws = s.ws + "/p", user = (...a: string[]): string =>
        sh(ws, "-c", "protocol.file.allow=always", ...a);
      sh(far, "config", "uploadpack.allowFilter", "true");
      sh(s.ws, "clone", "-q", far, seed);
      identity(seed);
      for (const t of ["older\n", "new\n"]) commitFile(seed, "README.md", t);
      sh(seed, "push", "-q");
      sh(s.ws, "-c", "protocol.file.allow=always", "clone", "-q", "--filter=blob:none", "file://" + far, ws);
      const g = await s.ops(ws), advice = "git config --unset remote.origin.partialclonefilter; git fetch --refetch origin";
      sh(ws, "remote", "set-url", "origin", s.url("a/x.git"));
      expect(await ends(g, { op: "fetch" })).toStartWith("ok ");
      for (const req of [{ op: "diff", rev: "HEAD~1" }, { op: "show", rev: "HEAD" }]) expect(await ends(g,
        req)).toContain("This is a partial clone, which lacks files that JHarness doesn't let git fetch on its way. The user (not the agent) gets them all, once, with: " + advice);
      sh(ws, "remote", "set-url", "origin", "file://" + far);
      for (const c of advice.split("; ")) user(...c.split(" ").slice(1));
      sh(ws, "remote", "set-url", "origin", s.url("a/x.git"));
      commitFile(seed, "later.txt");
      sh(seed, "push", "-q");
      for (const req of [{ op: "diff", rev: "HEAD~1" }, { op: "show", rev: "HEAD" }, { op: "pull" }, { op: "show", rev: "HEAD" }]) expect(await ends(g,
        req)).toStartWith("ok ");
    } finally { s.close(); }
  });
  test("G7 a setting that only the installed git knows", async () => {
    const s = await GitServer.open();
    try {
      const ws = repository(s.ws), keys = ["core.newthing", "remote.origin.newthing", "newsection.x.y"],
        help = `printf 'core.newThing\\nremote.<name>.newThing\\nnewSection.<x>.y\\ncore.editor\\n'; exit 0`;
      commitFile(ws, "a.txt");
      sh(ws, "remote", "add", "origin", s.url());
      for (const k of keys) {
        sh(ws, "config", k, "1");
        expect(await ends(await s.ops(ws), { op: "fetch" }), k).toStartWith("ok "); // this git doesn't read it
        expect(await ends(await s.ops(ws, { exe: stub(ws, "help", help) }),
          { op: "fetch" })).toBe(`refused: the repository's own config sets ${k}, which git network operations don't allow; remove it from .git/config`);
        sh(ws, "config", "--unset", k);
      }
    } finally { s.close(); }
  });
  test("G7 a repository inside this one that the commit brings, or whose name isn't text", async () => {
    const ws = repository(temp() + "/ws"), sub = repository(ws + "/sub");
    program(ws);
    commitFile(ws, "a.txt");
    commitFile(sub, "s.txt", "x\n");
    sh(ws, "switch", "-q", "-c", "with");
    sh(ws, "add", "sub");
    sh(ws, "commit", "-q", "-m", "sub");
    sh(ws, "switch", "-q", "main");
    file(ws + "/.git/info/exclude", "sub\n");
    file(sub + "/.gitattributes", "* filter=evil\n");
    config(sub, `[filter "evil"]\n\tclean = '${ws}/evil.sh'\n`);
    file(sub + "/s.txt", "y\n");
    expect(await ends(await gitIn(ws), { op: "switch", branch: "with" })).toStartWith("ok ");
    expect(ran(ws)).toBeFalse();
    const hash = sh(sub, "rev-parse", "HEAD");
    tryGit(ws, ["update-index", "-z", "--index-info"], Buffer.concat([Buffer.from(`160000 ${hash}\t`), Buffer.from([0xff, 0])]));
    file(ws + "/b.txt");
    expect(await ends(await gitIn(ws), { op: "add", paths: ["b.txt"] })).toContain("another inside it whose name isn't valid UTF-8");
  });
  test("G7 more names than may wait", async () => {
    const ws = repository(temp() + "/ws"), most = GitRuns.maxWaiting;
    commitFile(ws, "a.txt");
    sh(ws, "branch", "other");
    GitRuns.maxWaiting = 1 << 16;
    try { expect(await ends(await gitIn(ws, { exe: stub(ws, "ls-files", "head -c 30000000 /dev/zero; exit 0") }),
      { op: "switch", branch: "other" })).toBe("refused: JHarness couldn't check that .jharness/ stays as it is, so it didn't go on: git lists too many names");
      }
    finally { GitRuns.maxWaiting = most; }
  });
  test("G7 the second lines of defence are in every call", async () => {
    const s = await GitServer.open();
    try {
      const ws = repository(s.ws), log = ws + "/.git/log";
      commitFile(ws, "a.txt");
      sh(ws, "remote", "add", "origin", s.url());
      for (const [req, has] of [[{ op: "fetch" }, ["-c transfer.bundleURI=false ", "-c fetch.uriProtocols= ", "-c promisor.acceptFromServer=none ",
        "--no-recurse-submodules ", "--no-prune-tags ", "\nGIT_ALLOW_PROTOCOL=https\n"]],
        [{ op: "push", ref: "main" }, ["-c push.negotiate=false ", "-c push.pushOption= ", "-c push.gpgSign=false ", "--recurse-submodules=no ",
          "--no-follow-tags ", "\nGIT_ALLOW_PROTOCOL=https\n"]], [{ op: "log" }, ["\nGIT_ALLOW_PROTOCOL=\n", "\nGIT_NO_LAZY_FETCH=1\n"]]] as const) {
        await ends(await s.ops(ws, { exe: stub(ws, req.op, `{ echo "$*"; env; } > '${log}'; exit 0`) }), req);
        const got = readFileSync(log, "utf8");
        for (const h of has) expect(got, req.op).toContain(h);
        rmSync(log);
      }
    } finally { s.close(); }
  });
  test("the call's time ends git and all it started", async () => {
    const s = await GitServer.open();
    try {
      const ws = repository(s.ws), mark = "30" + Math.floor(Math.random() * 1e8);
      commitFile(ws, "a.txt");
      sh(ws, "remote", "add", "origin", s.url());
      const g = await s.ops(ws, { exe: stub(ws, "fetch", `trap '' TERM INT HUP; (setsid sleep ${mark} &); sleep ${mark} & while :; do sleep ${mark}; done`) }),
        t0 = performance.now();
      const r = await g.run({ op: "fetch", timeoutMs: 1500 });
      expect([r.timedOut, r.exitCode]).toEqual([true, -1]);
      expect(performance.now() - t0).toBeLessThan(6000);
      expect(await processesWith("sleep " + mark)).toEqual([]);
    } finally { s.close(); }
  });
});
