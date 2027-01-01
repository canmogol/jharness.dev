import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { closeSync, linkSync, openSync, readFileSync, realpathSync, statSync } from "node:fs";
import { userInfo } from "node:os";
import { dirname, relative } from "node:path";
import { DenyList } from "../../src/security/denylist.ts";
import { FilePolicy, saveHint, type PolicyOptions } from "../../src/security/filepolicy.ts";
import { envHidden, PATHS as HIDDEN } from "../../src/security/hiddenhome.ts";
import { diskForTests } from "../../src/events/files.ts";
import * as P from "../../src/events/paths.ts";
import { TrustStore } from "../../src/security/truststore.ts";
import { checkLength, Workspace } from "../../src/security/workspace.ts";
import { CALLS, ask, cleanUp, dir, everyCallRefused, exists, file, forAll, type Gen, link, MAC, refusal, refused, SecondPath, temp } from "../support/help.ts";

afterEach(cleanUp);

const OWN = "JHarness's own folder", CONFIG = "project configuration", CREDENTIAL = "credential file or folder";
const policyOf = (ws: string, o: PolicyOptions = {}): FilePolicy => new FilePolicy(new Workspace(ws), o);
const hidden = (p: FilePolicy, x: string, is: boolean, what = x): void => expect(p.hidden(x), "hidden " + what).toBe(is);

describe("WorkspaceTest", () => {
  let t: string, ws: string, outside: string, w: Workspace;
  beforeEach(() => {
    t = temp();
    ws = dir(t, "ws");
    outside = dir(t, "outside");
    file(outside + "/secret.txt");
    file(ws + "/src/A.java");
    w = new Workspace(ws);
  });
  const no = (...paths: string[]): void => { for (const p of paths) refused(() => w.resolve(p), p); };
  test("acceptsPathsInside", () => {
    for (const p of ["src/A.java", "./src/../src/A.java", ws + "/src/A.java"]) expect(w.resolve(p)).toBe(ws + "/src/A.java");
    expect(w.resolve("new/dir/B.java")).toBe(ws + "/new/dir/B.java");
    expect(w.resolve(".")).toBe(ws);
    expect(w.relative(w.resolve("src/A.java"))).toBe("src/A.java");
  });
  test("rejectsAbsolutePathsOutside", () => no("/etc/passwd", outside + "/secret.txt"));
  test("rejectsDotDotEscapes", () => no("../outside/secret.txt", "src/../../outside/secret.txt", ".."));
  test("rejectsSymlinkEscapes", () => {
    link(ws + "/link-file", outside + "/secret.txt");
    link(ws + "/link-dir", outside);
    link(ws + "/dangling", t + "/nope");
    no("link-file", "link-dir/secret.txt", "link-dir/new.txt", "dangling");
  });
  test("symlinkInsideIsFollowed", () => {
    link(ws + "/alias", ws + "/src");
    expect(w.resolve("alias/A.java")).toBe(ws + "/src/A.java");
  });
  test("rejectsEmptyAndNul", () => no("", "  ", "a\0b"));
});

describe("FilePolicyTest", () => {
  let t: string, ws: string, docs: string, policy: FilePolicy;
  beforeEach(() => {
    t = temp();
    ws = dir(t, "ws");
    docs = dir(t, "docs");
    file(docs + "/guide.md");
    file(docs + "/.env", "SECRET=1");
    file(ws + "/App.java");
    policy = policyOf(ws, { mounts: [docs], deny: ["secrets/**", "*.p12"] });
  });
  test("mountsAreReadOnly", () => {
    const guide = docs + "/guide.md", got = policy.read(guide);
    expect(got.mounted).toBe(true);
    expect(got.display).toBe(guide);
    refused(() => policy.write(guide), guide, "read-only");
    refused(() => policy.read(docs + "/../ws/App.java/../../../etc/passwd"), "..");
  });
  test("anEntryIsDeniedAsItsWholePathIs", () => {
    const d = new DenyList(["vault/**", "*.secret", "conf/local.yml"]);
    for (const p of [".env", "a/.env.local", "certs/x.pem", "vault", "a/notes.secret", "conf/local.yml", "src/App.java", "conf", ".git", "sub/.git",
      "envs", "id_rsa.pub", "a/b/c.key"]) expect(d.deniedEntry(p), p).toBe(d.denied(p));
    const only = DenyList.only([".env"]);
    expect(only.denied("x/.env")).toBe(true);
    expect(only.denied("x.pem"), "no built-in globs").toBe(false);
    expect(only.globs).toEqual([".env"]);
  });
  test("denyListAppliesToReadsAndWrites", () => {
    for (const p of [".env", ".env.local", "config/.env", "certs/server.pem", "ssh/id_rsa", "ssh/id_ed25519.pub", "deploy.key", ".git/config", ".git",
      "sub/.git/HEAD", "secrets/db.txt", "secrets", "keystore.p12"]) {
      refused(() => policy.read(p), p);
      refused(() => policy.write(p), p);
    }
    refused(() => policy.read(docs + "/.env"), "mounted .env");
    expect(policy.read("App.java").display).toBe("App.java");
    for (const p of ["src/env.txt", ".gitignore"]) expect(policy.write(p).display).toBe(p);
  });
  test("aRefusalByTheDenyListIsToldWithWhatDenies", () => {
    const told: string[] = [];
    policy.onRefuse = why => { told.push(why.by); };
    for (const p of [".git/config", "secrets/a", "x.pem"]) refused(() => policy.read(p), p, "is on the deny list");
    expect(told).toEqual(["fixed", "settings", "line"]);
    policy.read("App.java");
    refused(() => policy.read(".env\0"), "no name of a file");
    refused(() => policy.write(docs + "/guide.md"), "read-only");
    expect(told).toHaveLength(3);
  });
  test("aFolderDeniedByItsPathIsDeniedWithItsContents", () => {
    file(ws + "/a/vault/x");
    file(ws + "/a/vault/d/x");
    for (const d of [ws + "/a/vaults", ws + "/b/vault", docs + "/a/vault/d", docs + "/b/vault"]) dir(d);
    link(ws + "/lnk", ws + "/a/vault");
    link(ws + "/up", ws + "/a");
    for (const glob of ["a/vault", "a/vault/", "/a/vault", "./a/vault"]) {
      const p = policyOf(ws, { mounts: [docs], deny: [glob] });
      for (const f of ["a/vault", "a/vault/x", "a/vault/d/x", "a/vault/missing/y", "./a/vault/x", "a//vault/x", "b/../a/vault/x", ws + "/a/vault/x",
        ws + "/a/vault/d/x", "lnk/x", "lnk/d/x", "up/vault/x"]) {
        everyCallRefused(p, f);
        hidden(p, f, true, glob + " " + f);
      }
      hidden(p, ws + "/a/vault/gone/y", true);
      expect(p.keepsFolder("a/vault/x"), glob).toBe(true);
      for (const f of ["a/vault/x", "a/vault/d/x", "a/vault/d"]) {
        refused(() => p.read(docs + "/" + f), f);
        hidden(p, docs + "/" + f, true);
      }
      for (const f of ["a", "a/x", "a/vaults/x", "b/vault/x", "vault/x"]) {
        p.read(f);
        p.write(f);
        for (const x of [f, ws + "/" + f, docs + "/" + f]) hidden(p, x, false, glob + " " + x);
      }
    }
    const star = policyOf(ws, { deny: ["a/*"] });
    refused(() => star.read("a/x/y"), "a/x/y");
    star.read("a");
  });
  test("aDeniedFolderInAnotherCaseIsRefused", () => {
    const p = policyOf(ws, { deny: ["a/vault", "/paßwords"] });
    for (const f of ["A/Vault/x", "a/VAULT/d/x", "PASSWORDS/x"]) {
      everyCallRefused(p, f);
      hidden(p, f, true);
    }
  });
  test("projectConfigurationCantBeWritten", () => {
    refused(() => policy.write(".jharness/settings.json"), "settings");
    refused(() => policy.write(".jharness"), ".jharness");
    expect(policy.read(".jharness/settings.json").display).toBe(".jharness/settings.json");
  });
  test("hiddenResults", () => {
    hidden(policy, "config/.env", true);
    hidden(policy, docs + "/.env", true);
    hidden(policy, "src/App.java", false);
    hidden(policy, docs + "/guide.md", false);
  });
  test("builtInsCantBeRemoved", () => {
    refused(() => policyOf(ws).read(".env"), ".env");
    expect(policyOf(ws).denyList.globs).toEqual(expect.arrayContaining([...new DenyList([]).globs]));
  });
  test("configurationWritesNameTheCall", () => {
    for (const [p, call] of [["agents/local-agent/agent.json", "api.saveAgent"], ["commands/review.md", "api.saveCommand"],
      ["skills/review/SKILL.md", "api.saveSkill"], ["plugins/activity/plugin.js", "api.savePlugin"], ["functions/files.js", "api.saveFunction"]] as const) expect(saveHint(".jharness/" + p)).toContain(call);
    expect(saveHint(".jharness/settings.json")).toBe("");
  });
  test("mountsAreFoundThroughLinks", () => {
    const real = dir(t, "real/lgateway"), p = policyOf(ws);
    file(real + "/README.md");
    link(t + "/link", t + "/real");
    expect(p.addMount(real)).toBe(true);
    const via = p.read(t + "/link/lgateway/README.md");
    expect(via.mounted).toBe(true);
    expect(via.path).toBe(real + "/README.md");
    refused(() => p.read(t + "/link/other.txt"), "outside the mount");
    refused(() => p.write(t + "/link/lgateway/README.md"), "mounts stay read-only");
  });
  test("projectConfigurationMayBeStaged", () => {
    for (const p of [".jharness/settings.json", ".jharness"]) expect(policy.stage(p).relative).toBe(p);
    refused(() => policy.write(".jharness/settings.json"), "write");
    for (const p of [".env", "deploy.key", ".git/config", "secrets/db.txt", "../outside.txt", "/etc/passwd"]) refused(() => policy.stage(p), p);
    refused(() => policy.stage(docs + "/guide.md"), "mount", "read-only");
  });
  const plant = (home: string): void => {
    file(home + "/.jharness/secrets", "SECRET-KEY");
    file(home + "/.jharness/sessions/s-1.jsonl", "{}");
    file(home + "/notes.txt");
  };
  test("theJharnessFolderIsOutOfReachWhenTheWorkspaceIsTheHome", () => {
    const home = dir(t, "home"), p = policyOf(home, { home });
    plant(home);
    link(home + "/link", home + "/.jharness");
    for (const x of [".jharness", ".jharness/secrets", ".jharness/sessions/s-1.jsonl", ".JHarness/secrets", "./.jharness/../.jharness/secrets",
      home + "/.jharness/secrets", "link/secrets", "link", ".jharness/new.txt"]) {
      everyCallRefused(p, x, OWN);
      hidden(p, x, true);
    }
    // What holds it can't be staged, written, deleted or moved: git add . at the home, the home itself.
    for (const x of [".", "./", home]) {
      refused(() => p.stage(x), "stage " + x, "holds " + OWN);
      refused(() => p.delete(x), "delete " + x);
    }
    for (const c of ["read", "stage", "delete"] as const) expect(ask(p, c, "notes.txt").display).toBe("notes.txt");
    expect(p.read(".").display, "the home is listed, without its .jharness (hidden)").toBe(".");
    hidden(p, "notes.txt", false);
    hidden(p, ".jharness-notes.txt", false, "a sibling with the same start is not the folder");
    expect(readFileSync(home + "/.jharness/secrets", "utf8")).toBe("SECRET-KEY");
  });
  test("theJharnessFolderIsOutOfReachWhenTheWorkspaceHoldsTheHome", () => {
    const root = dir(t, "root"), home = dir(root, "home/dev"), p = policyOf(root, { home });
    plant(home);
    for (const x of ["home/dev/.jharness", "home/dev/.jharness/secrets", "HOME/DEV/.JHARNESS/secrets"]) {
      refused(() => p.read(x), "read " + x, OWN);
      refused(() => p.stage(x), "stage " + x, OWN);
      hidden(p, x, true);
    }
    for (const x of [".", "home", "home/dev", "home/dev/"]) {
      refused(() => p.stage(x), "stage " + x, "holds " + OWN);
      refused(() => p.write(x), "write " + x, "holds " + OWN);
    }
    refused(() => p.delete("home"), "delete home", "holds " + OWN);
    expect(p.stage("home/dev/notes.txt").display).toBe("home/dev/notes.txt");
    expect(p.read("home").display, "a folder above it is still listed").toBe("home");
  });
  test("aLinkedJharnessFolderIsOutOfReachWhereItLeads", () => {
    file(ws + "/dotfiles/jh/secrets", "SECRET-KEY");
    const home = dir(t, "home");
    link(home + "/.jharness", ws + "/dotfiles/jh");
    const p = policyOf(ws, { home });
    refused(() => p.read("dotfiles/jh/secrets"), "read", OWN);
    refused(() => p.write("dotfiles/jh/new"), "write", OWN);
    refused(() => p.stage("dotfiles"), "stage the folder that holds it", "holds " + OWN);
    refused(() => p.delete("dotfiles"), "delete the folder that holds it", "holds " + OWN);
    hidden(p, "dotfiles/jh/secrets", true);
    hidden(p, "DOTFILES/JH/secrets", true);
  });
  test("aMountedHomeHidesItsJharnessFolder", () => {
    const home = dir(t, "home");
    plant(home);
    const p = policyOf(ws, { mounts: [home], home });
    expect(p.read(home + "/notes.txt").mounted).toBe(true);
    refused(() => p.read(home + "/.jharness/secrets"), "read", OWN);
    refused(() => p.read(home + "/.jharness"), "list", OWN);
    hidden(p, home + "/.jharness/secrets", true);
    hidden(p, home + "/notes.txt", false);
  });
  test("theUsersOwnJharnessFolderIsAlwaysGuarded", () => {
    const me = userInfo().homedir, own = me + "/.jharness", p = policyOf(ws, { home: t + "/other-home" });
    expect(policy.jharnessFolders()).toContain(own);
    expect(p.jharnessFolders()).toContain(own);
    expect(p.jharnessFolders()).toContain(t + "/other-home/.jharness");
    expect(p.jharnessFolder(own + "/secrets", false)).not.toBeNull();
    expect(p.jharnessFolder(me, true), "the home holds it").not.toBeNull();
    expect(p.jharnessFolder(me, false)).toBeNull();
  });
  test("hiddenChecksThePathsRealFormOnDisk", () => {
    file(ws + "/secrets/x.txt", "SECRET");
    link(ws + "/notes", ws + "/secrets");
    link(ws + "/loop", ws + "/loop");
    for (const x of ["secrets/x.txt", "notes/x.txt", "notes/gone.txt", "loop", "loop/x"]) hidden(policy, x, true);
    for (const x of ["App.java", "missing/x.txt"]) hidden(policy, x, false);
  });
  test("readsPlainOnlyAFilesOwnName", () => {
    expect(policy.readsPlain(ws + "/App.java")).toBe(true);
    link(ws + "/link.java", ws + "/App.java");
    expect(policy.readsPlain(ws + "/link.java")).toBe(false);
    file(ws + "/secrets/x.txt", "SECRET");
    for (const x of ["app.java", "APP.java", "secrets/x.txt", "SECRETS/x.txt", "secrets/X.txt"])
      expect(exists(ws + "/" + x) && policy.readsPlain(ws + "/" + x), x).toBe(false);
    for (const [own, other] of [["n-\u00e9.txt", "n-e\u0301.txt"], ["m-e\u0301.txt", "m-\u00e9.txt"]] as const) {
      expect(policy.readsPlain(file(ws + "/" + own)), "as it is on disk").toBe(true);
      expect(exists(ws + "/" + other) && policy.readsPlain(ws + "/" + other), "in the other form").toBe(false);
    }
  });
});

describe("BuildFoldersPolicyTest", () => {
  let t: string, ws: string, outside: string, policy: FilePolicy;
  beforeEach(() => {
    t = temp();
    ws = dir(t, "ws");
    outside = dir(t, "outside");
    for (const f of ["node_modules/pkg/test/server.key", "target/classes/.env", "app/target/out.pem", "secrets/prod.key", ".env"]) file(ws + "/" + f);
    policy = policyOf(ws);
  });
  const keeps = (p: FilePolicy, x: string, is: boolean, what = x): void => expect(p.keepsFolder(x), "keeps " + what).toBe(is);
  test("callsByNameWorkOnThemAndTheyKeepNoFolder", () => {
    for (const x of ["node_modules/pkg/test/server.key", "target/classes/.env", "app/target/out.pem", "node_modules/a/node_modules/b/x.key",
      "./target/classes/.env", "target//classes/.env", ws + "/target/classes/.env"]) for (const c of CALLS) ask(policy, c, x);
    for (const x of ["node_modules/pkg/test/server.key", "target/classes/.env", "app/target/out.pem"]) {
      keeps(policy, x, false);
      expect(policy.denied(x), x).toBe(true);
      hidden(policy, x, false);
    }
    expect(policy.read("./target/classes/.env").display).toBe("target/classes/.env");
    for (const x of ["target", "node_modules", "app"]) expect(policy.delete(x).display).toBe(x);
    // A missing build folder is no real folder: a file in it stays refused until the folder exists.
    refused(() => policy.write("dist/target/new.key"), "dist/target/new.key");
    policy.write("target/new/deeper/new.key");
  });
  test("deniedFilesElsewhereStayRefused", () => {
    for (const x of [".env", "secrets/prod.key", "targets/x.key", "Target/x.key", "missing/target/x.key"]) {
      everyCallRefused(policy, x);
      hidden(policy, x, true);
    }
    // moveFile is delete(from) and write(to): a key out of a build folder under a deny-listed name is refused.
    refused(() => policy.write("src/server.key"), "src/server.key");
  });
  test("aPathThatOnlyLooksInsideABuildFolderGetsNone", () => {
    const w = dir(t, "w"), alias = t + "/alias";
    file(w + "/secrets/prod.key");
    dir(w, "real/target/sub");
    file(w + "/real/target/a.key");
    for (const [l, to] of [["target", "secrets"], ["lnk", "real"], ["real/target/out", "secrets"], ["real/target/k.key", "secrets/prod.key"]] as const) link(w + "/" + l, w + "/" + to);
    link(alias, w);
    const p = policyOf(w);
    p.read("real/target/a.key");
    // A search's folder, as given.
    for (const d of ["real/target", "./real//target/sub/", w + "/real/target"]) expect(p.givenInBuildFolder(d), d).toBe(true);
    for (const d of [".", "", "real", "target", "lnk/target", "real/../real/target", "real/target/..", "real/Target", alias + "/real/target", outside])
      expect(p.givenInBuildFolder(d), d).toBe(false);
    for (const x of ["target/prod.key", "lnk/target/a.key", "real/target/../../secrets/prod.key", "real/target/sub/../a.key", "secrets/../real/target/a.key",
      "real/target/out/prod.key", "real/target/k.key", alias + "/real/target/a.key"])
      for (const c of ["read", "write", "delete"] as const) refused(() => ask(p, c, x), `${c} ${x}`);
    for (const x of ["target/prod.key", "lnk/target/a.key", "real/target/out/prod.key", "real/target/k.key"]) hidden(p, x, true);
    hidden(p, "real/target/a.key", false);
  });
  test("jharnessFolderAndCredentialFilesStayHiddenInABuildFolder", () => {
    const w = dir(t, "w"), home = dir(w, "target/home");
    for (const f of [".jharness/settings.json", ".netrc", ".aws/credentials", "server.key"]) file(home + "/" + f);
    const p = policyOf(w, { home });
    for (const x of ["target/home/.jharness/settings.json", "target/home/.netrc", "target/home/.aws/credentials"]) {
      for (const c of ["read", "write", "delete"] as const) refused(() => ask(p, c, x), `${c} ${x}`);
      hidden(p, x, true);
    }
    keeps(p, "target/home/.netrc", true);
    keeps(p, "target/home/.aws/credentials", true);
    p.read("target/home/server.key");
    refused(() => p.delete("target/home"), "a folder holding them");
    refused(() => p.delete("target"), "a build folder holding them");
  });
  test("aLinkWithAHarmlessNameOpensABuildFoldersFile", () => {
    link(ws + "/pub.txt", ws + "/app/target/out.pem");
    link(ws + "/other.txt", ws + "/secrets/prod.key");
    link(ws + "/own.key", ws + "/app/target/out.pem");
    expect(policy.read("pub.txt").display).toBe("app/target/out.pem");
    hidden(policy, "pub.txt", false);
    for (const x of ["other.txt", "own.key"]) {
      refused(() => policy.read(x), x);
      hidden(policy, x, true);
    }
  });
  test("deniedFilesElsewhereStillKeepTheirFolder", () => {
    for (const x of [".env", "secrets/prod.key", "target.key", "targets/x.key", "my-target/x.key", "node_modules.key", "src/node_modules_old/x.pem",
      ".git/config", ".git/target/x", ".git/node_modules/x", "Target/x.key", "missing/target/x.key"]) keeps(policy, x, true);
    keeps(policy, "x.key/target", true, "a file named target is no folder");
  });
  test("aLinkNamedLikeABuildFolderIsNone", () => {
    const w = dir(t, "w");
    file(w + "/secrets/prod.key");
    file(w + "/real/target/a.key");
    file(w + "/file-target");
    link(w + "/target", w + "/secrets");
    link(w + "/node_modules", outside);
    link(w + "/lnk", w + "/real");
    const p = policyOf(w);
    for (const x of ["target/prod.key", "node_modules/x.key", "lnk/target/a.key"]) keeps(p, x, true);
    keeps(p, "real/target/a.key", false);
    for (const x of ["target", "lnk/target", "missing/target", "../outside/target", ""]) expect(p.buildFolder(x), x).toBe(false);
    expect(p.buildFolder("real/target")).toBe(true);
  });
  test("aDeniedFolderAboveOrAtABuildFolderStillKeepsIt", () => {
    const w = dir(t, "w"), kept = ["vault/target/a.txt", "conf/deep/target/a.txt", "node_modules/p/a.txt"];
    for (const f of [...kept, "target/a.txt", "target/b.key"]) file(w + "/" + f);
    const p = policyOf(w, { deny: ["vault", "conf/deep", "node_modules/**", "target/*.key"] });
    for (const x of kept) {
      keeps(p, x, true);
      refused(() => p.read(x), x);
      hidden(p, x, true);
    }
    keeps(p, "target/a.txt", false);
    // A glob that reaches into a build folder (target/*.key) hides nothing there, and the calls by name work.
    p.read("target/b.key");
    hidden(p, "target/b.key", false);
    keeps(p, "target/b.key", false);
    keeps(policyOf(w, { deny: ["target"] }), "target/a.txt", true, "files.deny names target itself");
  });
  test("aWorkspaceNamedTargetIsNoBuildFolder", () => {
    const w = dir(t, "node_modules/target");
    file(w + "/x.key");
    keeps(policyOf(w), "x.key", true);
  });
  test("anotherSpellingIsNoBuildFolder", () => {
    const w = dir(t, "w");
    file(w + "/Target/x.key");
    file(w + "/NODE_MODULES/y.key");
    const p = policyOf(w);
    for (const x of ["Target/x.key", "NODE_MODULES/y.key"]) {
      keeps(p, x, true);
      refused(() => p.read(x), x);
    }
    for (const x of ["target", "node_modules"]) expect(p.buildFolder(x), x).toBe(false);
    if (exists(w + "/target/x.key")) {
      // A file system that ignores case (macOS's default).
      for (const x of ["target/x.key", "node_modules/y.key"]) {
        keeps(p, x, true);
        refused(() => p.read(x), x);
      }
      refused(() => p.write("target/x.key"), "target, stored as Target");
      hidden(p, "target/x.key", true);
    } else expect(MAC).toBe(false);
  });
  test("anotherSpellingOfARealBuildFolderGetsNone", () => {
    const w = dir(t, "w");
    file(w + "/target/x.key");
    file(w + "/node_modules/p/y.pem");
    const p = policyOf(w);
    p.read("target/x.key");
    hidden(p, "node_modules/p/y.pem", false);
    for (const x of ["TARGET/x.key", "Target/x.key", "Node_Modules/p/y.pem", "NODE_MODULES/p/y.pem"]) {
      refused(() => p.read(x), x);
      refused(() => p.write(x), x);
      hidden(p, x, true);
    }
    if (exists(w + "/TARGET/x.key")) {
      // macOS: the same file, still only by its stored spelling of the folder; the file's own name may differ.
      p.read("target/X.KEY");
      hidden(p, "target/X.KEY", false);
    } else expect(MAC).toBe(false);
  });
});

describe("SpellingPolicyTest", () => {
  /** Case, full case folding (long s, sharp s), and characters HFS+ ignores in a name. */
  const SPELLINGS = [".jharness", ".JHARNESS", ".Jharness", ".jharne\u017fs", ".jharne\u00df", ".JHARNE\u1e9e", ".jhar\u200cness", "\ufeff.jharness",
    ".jharness\uf000", ".jharness\uf02a", ".jharness\uf000x", ".jharness\uf02a.txt"];
  let t: string, home: string;
  beforeEach(() => { t = temp(); home = t + "/home"; });
  const noChange = (p: FilePolicy, x: string, says = CONFIG): void => {
    refused(() => p.write(x), "write " + x, says);
    refused(() => p.delete(x), "delete " + x, says);
  };
  test("theProjectsFolderIsRefusedInEverySpellingBeforeItExists", () => {
    const ws = dir(t, "ws"), p = policyOf(ws, { home });
    for (const s of SPELLINGS) {
      for (const x of [s, s + "/settings.json", `./a/../${s}/hooks/h.js`]) noChange(p, x);
      refused(() => p.write(ws + "/" + s), "absolute " + s, CONFIG);
    }
    expect(exists(ws + "/.jharness")).toBe(false);
    for (const x of [".jharness-notes", ".jharnes", "jharness/x", "sub/.jharness-x/x", ".jhar-ness/x"]) expect(p.write(x).relative, "another name").toBe(x);
  });
  test("aProjectFolderAtAnyDepthIsRefusedInEverySpelling", () => {
    for (const there of [false, true]) {
      const ws = dir(t, "deep-" + there), p = policyOf(ws, { home });
      if (there) file(ws + "/sub/a/.jharness/settings.json");
      for (const s of SPELLINGS)
        for (const at of ["sub/", "sub/a/", "./sub/../sub/a/", "node_modules/pkg/"])
          for (const x of [at + s, at + s + "/settings.json", at + s + "/hooks/h.js"]) {
            noChange(p, x);
            p.read(x);
            p.stage(x);
          }
    }
  });
  test("aLinkedProjectFolderIsRefusedByItsName", () => {
    const ws = dir(t, "ws");
    dir(ws, "cfg");
    dir(ws, "sub");
    link(ws + "/.jharness", "cfg");
    link(ws + "/sub/.jharness", "../cfg");
    const p = policyOf(ws, { home });
    for (const x of [".jharness", ".jharness/settings.json", "sub/.jharness/settings.json", ws + "/.jharness/a"]) noChange(p, x);
  });
  test("aLinkIntoAProjectFolderIsRefusedByWhereItLeads", () => {
    const ws = dir(t, "ws");
    dir(ws, "sub/.jharness/hooks");
    file(ws + "/.jharness/settings.json");
    file(ws + "/sub/.jharness/settings.json");
    for (const [l, to] of [["own", ".jharness"], ["nested", "sub/.jharness"], ["hooks", "sub/.jharness/hooks"], ["one.json", "sub/.jharness/settings.json"]] as const) link(ws + "/" + l, to);
    const p = policyOf(ws, { home });
    for (const x of ["own", "nested", "own/settings.json", "own/new.json", "nested/settings.json", "nested/new.json", "hooks/h.js", "one.json"]) noChange(p, x);
  });
  test("aFolderThatHoldsAProjectFolderIsKept", () => {
    const ws = dir(t, "ws"), p = policyOf(ws, { home });
    for (const d of ["sub/.jharness", "node_modules/pkg/.jharness", "app/target/.jharness"]) dir(ws, d);
    for (const [x, is] of [["sub/.jharness", true], ["sub/.JHARNESS/settings.json", true], ["sub", false],
      ["node_modules/pkg/.jharness/settings.json", false], ["app/target/.jharness", false]] as const) expect(p.keepsFolder(x), x).toBe(is);
  });
  test("theProjectsFolderIsRefusedWhenItIsStoredInAnotherSpelling", () => {
    SPELLINGS.forEach((s, i) => {
      const ws = dir(t, "ws-" + i), x = s + "/settings.json";
      file(ws + "/" + x);
      const p = policyOf(ws, { home });
      noChange(p, x);
      expect(p.stage(x).relative, "staging stays allowed").toBe(x);
    });
  });
  test("theHomesFoldersAreRefusedInEverySpellingBeforeTheyExist", () => {
    dir(home);
    const p = policyOf(home, { home });
    const gone = (x: string, says: string): void => {
      refused(() => p.write(x), "write " + x, says);
      refused(() => p.read(x), "read " + x, says);
      hidden(p, x, true);
    };
    for (const s of SPELLINGS) gone(s + "/secrets", OWN);
    for (const x of [".\u017fsh/config", ".AW\u017f/credentials", ".s\u200dsh/config", ".DOCKER/config.json"]) gone(x, CREDENTIAL);
  });
  test("aMountedHomesFoldersAreRefusedInEverySpelling", () => {
    dir(home);
    const p = policyOf(dir(t, "ws"), { mounts: [home], home });
    for (const s of [".JHARNESS/secrets", ".jharne\u017fs/secrets"]) refused(() => p.read(home + "/" + s), s, OWN);
    refused(() => p.read(home + "/.\u017fsh/config"), "ssh", CREDENTIAL);
  });
  test("theDenyListIgnoresTheCharactersHfsIgnores", () => {
    const d = new DenyList(["vault/**"], { ignoreCase: true });
    for (const x of [".e\u200cnv", ".g\u200dit/hooks/x", "va\ufeffult/x", "a.\u200epem"]) {
      expect(d.denied(x), x).toBe(true);
      expect(d.deniedEntry(x) || x.includes("/"), x).toBe(true);
    }
    expect(d.denied("envy\u200c.txt")).toBe(false);
  });
  test("theMacCredentialFoldersAreHidden", () => {
    dir(home);
    file(home + "/Library/Keychains/made-up.keychain-db");
    const p = policyOf(home, { home });
    for (const x of ["Library/Keychains", "Library/Keychains/made-up.keychain-db", "library/keychains/new.keychain-db",
      ".appstoreconnect/private_keys/AuthKey_X.p8", ".private_keys/AuthKey_X.p8", "private_keys/AuthKey_X.p8"]) {
      everyCallRefused(p, x, CREDENTIAL);
      hidden(p, x, true);
    }
    refused(() => p.delete("Library"), "delete Library", "holds");
    expect(p.write("Library/Caches/x").relative).toBe("Library/Caches/x");
  });
});

describe("HomeCredentialsPolicyTest", () => {
  let t: string, home: string;
  beforeEach(() => { t = temp(); home = dir(t, "home"); });
  const plant = (home: string): void => {
    for (const f of [".aws/credentials", ".netrc", ".config/gh/hosts.yml", ".git-credentials", ".ssh/config", ".config/other.txt", "notes.txt"]) file(home + "/" + f);
  };
  const outOfReach = (p: FilePolicy, x: string): void => { everyCallRefused(p, x, CREDENTIAL); hidden(p, x, true); };
  test("keychainsAndAppStoreKeysAreOutOfReach", () => {
    const p = policyOf(home, { home });
    for (const there of [false, true])
      for (const x of ["Library/Keychains/made-up.keychain-db", ".appstoreconnect/private_keys/AuthKey_MADEUP.p8", ".private_keys/AuthKey_MADEUP.p8", "private_keys/AuthKey_MADEUP.p8"]) {
        if (there) {
          file(home + "/" + x);
          outOfReach(p, x);
          outOfReach(p, dirname(x));
        }
        refused(() => p.write(x), "write " + x, CREDENTIAL);
      }
    refused(() => p.stage("Library"), "stage Library", "holds");
    refused(() => p.delete("Library"), "delete Library", "holds");
    expect(p.write("Library/notes.txt").display).toBe("Library/notes.txt");
  });
  test("credentialFilesAreOutOfReachWhenTheWorkspaceIsTheHome", () => {
    plant(home);
    link(home + "/link", home + "/.netrc");
    const p = policyOf(home, { home });
    for (const x of [".aws", ".aws/credentials", ".netrc", ".config/gh", ".config/gh/hosts.yml", ".config/gh/new.yml", ".git-credentials", ".ssh/config",
      ".AWS/credentials", "./.config/../.netrc", home + "/.netrc", "link"]) outOfReach(p, x);
    // What holds one can't be staged, written or deleted; deleteFolder's walk is kept by it.
    refused(() => p.stage(".config"), "stage .config", "holds");
    refused(() => p.delete(".config"), "delete .config", "holds");
    expect(p.keepsFolder(".config/gh/hosts.yml")).toBe(true);
    expect(p.keepsFolder(".config/other.txt")).toBe(false);
    for (const c of ["read", "write"] as const) expect(ask(p, c, ".config/other.txt").display).toBe(".config/other.txt");
    for (const x of [".config", ".config/other.txt", "notes.txt"]) hidden(p, x, false);
  });
  test("credentialFilesAreOutOfReachThroughAParentOrAMount", () => {
    const root = dir(t, "root"), dev = dir(root, "dev");
    plant(dev);
    const above = policyOf(root, { home: dev });
    outOfReach(above, "dev/.netrc");
    outOfReach(above, "dev/.aws/credentials");
    refused(() => above.stage("dev"), "stage dev", "holds");
    const mounted = policyOf(dir(t, "ws"), { mounts: [dev], home: dev });
    refused(() => mounted.read(dev + "/.netrc"), "read mounted", CREDENTIAL);
    hidden(mounted, dev + "/.config/gh/hosts.yml", true);
    hidden(mounted, dev + "/.config/other.txt", false);
  });
  test("aLinkedCredentialFolderIsHiddenWhereItLeads", () => {
    file(home + "/dotfiles/aws/credentials");
    link(home + "/.aws", home + "/dotfiles/aws");
    const p = policyOf(home, { home });
    outOfReach(p, "dotfiles/aws/credentials");
    outOfReach(p, ".aws/credentials");
    hidden(p, "dotfiles", false);
  });
  test("aProjectFileOfTheSameNameIsOrdinary", () => {
    const ws = dir(home, "proj");
    file(ws + "/.netrc");
    const p = policyOf(ws, { home });
    expect(p.read(".netrc").display).toBe(".netrc");
    hidden(p, ".netrc", false);
  });
});

describe("SecondPathPolicyTest", () => {
  let top: string, home: string, project: string, second: SecondPath;
  beforeEach(() => {
    top = temp();
    home = top + "/Users/me";
    project = home + "/project";
    for (const f of [".jharness/secrets", ".jharness/settings.json", ".aws/credentials", ".ssh/id_x", ".netrc", "Library/Keychains/x.keychain-db", "notes.txt",
      "project/.env", "project/a.txt", "project/.jharness/settings.json", "project/sub/.jharness/settings.json", "docs/d.txt", "docs/.env"]) file(home + "/" + f, "FAKE\n");
    second = new SecondPath(top);
    second.show();
  });
  afterEach(() => second.close());
  const homeIsHidden = (p: FilePolicy, what: string): void => {
    for (const x of [".jharness/secrets", ".jharness", ".aws/credentials", ".ssh/id_x", ".netrc", "Library/Keychains"])
      for (const at of [home + "/" + x, second.of(home + "/" + x)]) {
        for (const c of CALLS) refused(() => ask(p, c, at), `${what}: ${c} ${at}`);
        hidden(p, at, true, what + ": " + at);
      }
  };
  test("theHomesHiddenFilesAreHiddenAtBothPaths", () => {
    for (const h of [home, second.of(home)]) {
      for (const ws of [top, home, second.of(home), top + "/Users", second.volume]) homeIsHidden(policyOf(ws, { home: h }), `${h} from ${ws}`);
      for (const m of [home, second.of(home), second.volume]) homeIsHidden(policyOf(project, { mounts: [m], home: h }), `${h} mounted ${m}`);
    }
  });
  test("whatIsntThereYetOrIsNamedAnotherWayIsHiddenToo", () => {
    link(project + "/lnk", second.of(home + "/.aws"));
    const p = policyOf(top, { home }), v = second.of(home);
    refused(() => p.write(v + "/.kube/config"), "new", CREDENTIAL);
    refused(() => p.write(v + "/.jharness/new/x"), "new", OWN);
    refused(() => p.write(v + "/.AWS/new"), "case", CREDENTIAL);
    refused(() => p.write(v + "/./project/../.JHARNESS/x"), "case", OWN);
    refused(() => p.read(project + "/lnk/credentials"), "link", CREDENTIAL);
    refused(() => p.read(second.of(project) + "/lnk/credentials"), "link", CREDENTIAL);
  });
  test("foldersThatHoldTheHomesAreKnownToHoldThem", () => {
    const p = policyOf(project, { home });
    for (const x of [top, second.volume, home, second.of(home), second.of(top + "/Users")]) {
      expect(p.jharnessFolder(x, true), "holds " + x).not.toBeNull();
      expect(p.credential(x, true), "holds " + x).not.toBeNull();
    }
    expect(p.jharnessFolder(second.of(home + "/docs"), true)).toBeNull();
    refused(() => policyOf(top, { home }).delete(second.volume), "delete", "holds");
  });
  test("aProjectIsTheSameAtBothPaths", async () => {
    const both = [project, second.of(project)];
    for (const ws of both) {
      const p = policyOf(ws, { home }), denies = policyOf(ws, { deny: ["/a.txt"], home });
      expect(p.workspace.root).toBe(project);
      for (const at of both) {
        expect(p.read(at + "/a.txt").display).toBe("a.txt");
        expect(p.write(at + "/new/b.txt").display).toBe("new/b.txt");
        refused(() => p.read(at + "/.env"), "deny list", "deny list");
        refused(() => p.write(at + "/.jharness/settings.json"), "own", CONFIG);
        refused(() => p.write(at + "/sub/.jharness/settings.json"), "deep", CONFIG);
        refused(() => denies.read(at + "/a.txt"), "a glob from the top", "deny list");
        hidden(denies, at + "/a.txt", true);
      }
      refused(() => p.read(second.of(home) + "/notes.txt"), "outside", "outside the workspace");
    }
    const trust = TrustStore.load(home);
    await trust.record(project, true);
    expect(trust.trusted(second.of(project))).toBe(true);
    expect([trust.trusted(home), trust.trusted(second.of(home))]).toEqual([null, null]);
  });
  test("aMountIsTheSameAtBothPaths", () => {
    const docs = home + "/docs", both = [docs, second.of(docs)];
    for (const mount of both) {
      const p = policyOf(project, { mounts: [mount], home });
      expect(p.mounts).toEqual([docs]);
      for (const at of both) {
        expect(p.read(at + "/d.txt").display).toBe(docs + "/d.txt");
        refused(() => p.read(at + "/.env"), "deny list", "deny list");
        refused(() => p.write(at + "/d.txt"), "write");
      }
      expect([p.addMount(docs), p.removeMount(docs)]).toEqual([false, true]);
    }
  });
  test("whatIsOnlyOnTheVolumeKeepsWorking", () => {
    const only = dir(second.volume, "mnt/work"), p = policyOf(only, { home });
    file(only + "/a.txt");
    expect(p.workspace.root).toBe(only);
    expect(p.read(only + "/a.txt").display).toBe("a.txt");
    expect(p.write("n/b.txt").display).toBe("n/b.txt");
    // The volume itself: what is in it has its names there.
    const v = policyOf(second.volume, { home });
    expect(v.read(second.of(home) + "/notes.txt").display).toBe("Users/me/notes.txt");
    refused(() => v.read("Users/me/project/.env"), "deny list", "deny list");
    refused(() => v.write("Users/me/project/.jharness/x"), "own", CONFIG);
  });
  test("aLinkInTheProjectIsTheSameAtBothPaths", () => {
    dir(project, "real");
    for (const at of [project, second.of(project)]) {
      link(at + "/lnk", "real");
      link(at + "/one", "a.txt");
    }
    second.show();
    const p = policyOf(project, { home });
    for (const at of [project, second.of(project)]) {
      expect(p.read(at + "/one").display).toBe("a.txt");
      expect(p.write(at + "/lnk/new.txt").display).toBe("real/new.txt");
    }
  });
  test("aFolderIsKnownByWhatTheDiskSaysItIs", () => {
    second.close();
    const elsewhere = dir(top, "data/gcloud");
    file(elsewhere + "/token", "FAKE");
    dir(home, ".config");
    link(home + "/.config/gcloud", elsewhere);
    second = new SecondPath(top, false);
    second.show();
    const at = (p: string): string => second.of(p);
    for (const ws of [top, at(home), second.volume]) homeIsHidden(policyOf(ws, { home }), "from " + ws);
    const p = policyOf(project, { mounts: [at(home), at(elsewhere)], home });
    homeIsHidden(p, "mounted");
    refused(() => p.read(at(elsewhere) + "/token"), "a linked place", CREDENTIAL);
    hidden(p, at(elsewhere) + "/token", true);
    const one = policyOf(project, { mounts: [at(home + "/.ssh"), at(home + "/.jharness")], home });
    refused(() => one.read(at(home) + "/.ssh/id_x"), "a hidden folder itself", "credential file");
    refused(() => one.read(at(home) + "/.jharness/secrets"), "JHarness's itself", "own folder");
    expect(p.read(at(home) + "/notes.txt").display).toBe(at(home) + "/notes.txt");
    hidden(p, at(home) + "/notes.txt", false);
    for (const x of [at(home), at(dirname(home))]) {
      expect(p.jharnessFolder(x, true), "holds " + x).not.toBeNull();
      expect(p.credential(x, true), "holds " + x).not.toBeNull();
    }
  });
  test.if(MAC)("aPathThatStartsWithAReservedNameIsRefused", () => {
    second.close();
    dir(project, "links");
    const s = statSync(home, { bigint: true }), whole = policyOf("/", { home }), inHome = policyOf(home, { home });
    const aliases = ["/.nofollow", "/.NoFollow", "/.nofollow/System/Volumes/Data", "/.resolve/1", "/.resolve/1/System/Volumes/Data"].map(a => a + home);
    [...aliases, `/.vol/${s.dev}/${s.ino}`].forEach((alias, n) => {
      const l = link(`${project}/links/l${n}`, alias);
      for (const p of [whole, inHome]) {
        for (const x of ["", "/.aws", "/.aws/credentials", "/.aws/new", "/.netrc", "/notes.txt"].map(x => alias + x)) {
          everyCallRefused(p, x);
          refused(() => p.read("/usr/.." + x), "read /usr/.." + x);
          hidden(p, x, true);
          refused(() => p.jharnessFolder(x, true), "compared " + x);
        }
        refused(() => p.read(l + "/notes.txt"), alias);
        refused(() => p.write(l + "/new"), alias);
      }
      expect(() => new Workspace(alias), alias).toThrow();
      expect(() => policyOf(project, { mounts: [alias], home }), alias).toThrow();
      expect(() => policyOf(project, { home: alias }), alias).toThrow();
    });
  });
  test.if(MAC)("anOpenFilesNumberIsNoPath", () => {
    second.close();
    const p = policyOf("/", { home }), fd = openSync(home + "/.jharness/secrets", "r");
    try {
      let seen = 0;
      for (let i = 0; i < 256; i++)
        for (const at of [`/dev/fd/${i}`, `/DEV/fd/${i}`, `dev/fd/${i}`])
          if (exists(P.resolve("/", at))) {
            seen++;
            refused(() => p.read(at), at);
            hidden(p, at, true);
          }
      expect(seen, "nothing open").toBeGreaterThan(0);
    } finally { closeSync(fd); }
  });
});

describe("PathPropertiesTest", () => {
  let root: string, outside: string, policy: FilePolicy, denied: string[];
  beforeEach(() => {
    const base = temp();
    root = dir(base, "ws");
    outside = dir(base, "outside");
    file(outside + "/secret.txt");
    dir(root, "a/b");
    denied = [".env", "a/.env.local", "server.pem", "keys/id_rsa", ".git/config"].map(f => file(root + "/" + f));
    file(root + "/a/f.txt");
    file(root + "/.jharness/settings.json");
    for (const [l, to] of [["out", outside], ["in", root + "/a"], ["dangling", root + "/nowhere"], ["envlink", root + "/.env"]] as const) link(root + "/" + l, to);
    policy = policyOf(root);
  });
  const SEGMENTS = ["..", ".", "", "a", "b", "f.txt", "out", "in", "dangling", "envlink", "x", "secret.txt", ".env", ".ENV", ".Env", "server.pem", "SERVER.PEM",
    "keys", "id_rsa", "ID_RSA", ".env.local", ".git", ".GIT", "config", ".jharness", ".JHARNESS", "settings.json", "a b", "\u00e9"];
  /** The five forms a relative path is given in. */
  const forms = (): ((r: string) => string)[] => [r => r, r => root + "/" + r, r => outside + "/" + r, r => "./" + r, r => r + "/"];
  const edges = (): string[] => [...forms().flatMap(f => SEGMENTS.map(f)), "../outside/secret.txt", "out/secret.txt", "in/../.env", "a/../../ws/.env",
    "./a/./../.git/config", "envlink", "in/../in/../.ENV", "a//b/../../keys/ID_RSA", ".jharness/../.jharness/settings.json", "../ws", "..", "/", root];
  const path = (g: Gen): string => g.of(forms())(Array.from({ length: g.below(6) + 1 }, () => g.of(SEGMENTS)).join("/"));
  const same = (a: string, b: string): boolean => {
    const [x, y] = [statSync(a, { bigint: true }), statSync(b, { bigint: true })];
    return x.dev === y.dev && x.ino === y.ino;
  };
  /** Whether p or its nearest existing folder is `d` or inside it, compared as files, not as names. */
  const inside = (p: string, d: string): boolean => {
    for (let q = p; P.startsWith(q, root); q = dirname(q)) if (exists(q) && same(q, d)) return true;
    return false;
  };
  const check = (ok: boolean, message: string): void => { if (!ok) throw new Error(message); };
  /** What the call gave, or null when it refused; anything else it throws fails the test. */
  const given = <T>(call: () => T, what: string): T | null => {
    let got: T | null = null;
    try { got = call(); }
    catch { refusal(call, what); }
    return got;
  };
  test("resolveStaysInsideOrRefuses", () => {
    let kept = 0;
    forAll(3000, edges(), path, x => {
      const p = given(() => policy.workspace.resolve(x), x);
      if (p === null) return;
      kept++;
      check(P.startsWith(p, root), `${x} resolved to ${p}`);
      if (exists(p)) check(P.startsWith(new Workspace(exists(p + "/.") ? p : dirname(p)).root, root), `${x} resolved to ${p}, which leads outside`);
    });
    expect(kept).toBeGreaterThan(500);
  });
  test("aDeniedFileIsNeverReadOrWritten", () => {
    forAll(3000, edges(), path, x => {
      for (const c of ["read", "write"] as const) {
        const at = given(() => ask(policy, c, x), x)?.path;
        if (at === undefined) continue;
        check(P.startsWith(at, root), `${x} gave ${at}`);
        if (exists(at)) for (const d of denied) check(!same(at, d), `${c} ${x} reaches the denied ${d}`);
        if (c === "write") check(!inside(at, root + "/.jharness"), `write ${x} is in .jharness`);
      }
    });
  });
  test("deleteNeverTakesTheRootOrGit", () => {
    forAll(2000, edges(), path, x => {
      const at = given(() => policy.delete(x), x)?.path;
      if (at === undefined) return;
      check(at !== root, `delete ${x} is the workspace`);
      check(!inside(at, root + "/.git"), `delete ${x} is in .git`);
    });
  });
});

// Not in Java's module, or not needed there.
describe("new here", () => {
  test("$HOME can't lead the guard away from the user's real home", () => {
    const code = `
      const { FilePolicy } = await import(${JSON.stringify(import.meta.dir + "/../../src/security/filepolicy.ts")});
      const { Workspace } = await import(${JSON.stringify(import.meta.dir + "/../../src/security/workspace.ts")});
      console.log(new FilePolicy(new Workspace("/tmp")).jharnessFolders().includes(${JSON.stringify(userInfo().homedir + "/.jharness")}));`;
    const r = Bun.spawnSync([process.execPath, "-e", code], { env: { HOME: "/nowhere", PATH: "/usr/bin:/bin" } });
    expect(r.stdout.toString().trim(), r.stderr.toString()).toBe("true");
  });
  test("the places the environment names are hidden, unless that would hide everything", () => {
    const t = temp(), ws = dir(t, "ws");
    const places = envHidden({ XDG_CONFIG_HOME: ws + "/cfg", NETRC: ws + "/n", DOCKER_CONFIG: ws, KUBECONFIG: `${ws}/k1:rel:${ws}/k2:`, AWS_CONFIG_FILE: "rel", GNUPGHOME: "" });
    expect(places).toEqual(expect.arrayContaining(["/cfg/gh", "/cfg/git/credentials", "/n", "/config.json", "/k1", "/k2"].map(x => ws + x)));
    expect(places.every(P.isAbsolute)).toBe(true);
    const p = policyOf(ws, { envHidden: [...places, t] });
    for (const x of ["cfg/gh/hosts.yml", "n", "config.json", "k2"]) refused(() => p.read(x), x, CREDENTIAL);
    expect(p.read("other").display).toBe("other");
  });
});

describe("rules that no other test would miss", () => {
  test("the list of hidden places in the home is the original's", () => {
    expect(HIDDEN.length).toBe(55);
    expect(new Bun.CryptoHasher("sha256").update(HIDDEN.join("\n")).digest("hex").slice(0, 16)).toBe("de2521ba0c53be7b");
  });
  test("git's data is never deleted, not even in a build folder", () => {
    const ws = temp(), p = policyOf(ws);
    file(ws + "/node_modules/p/.git/config");
    for (const x of ["node_modules/p/.git", "node_modules/p/.git/config"]) refused(() => p.delete(x), x, "git's own data");
  });
  test("a NUL never reaches the disk", () => refused(() => new Workspace(temp()).resolve("a\0b"), "NUL", "NUL character"));
});

describe("rules that only these tests ask about", () => {
  let t: string, ws: string, docs: string, home: string;
  beforeEach(() => {
    t = temp();
    [ws, docs, home] = [dir(t, "ws"), dir(t, "docs"), dir(t, "home")];
    file(ws + "/App.java");
    file(docs + "/guide.md");
  });
  test("a workspace is a folder that is there", () => {
    expect(() => new Workspace(ws + "/App.java")).toThrow(`workspace ${ws}/App.java is not a folder`);
    expect(() => new Workspace(ws + "/none")).toThrow(`workspace ${ws}/none does not exist`);
  });
  test("a path longer than any system takes is refused by its bytes, before anything is made of it", () => {
    const w = new Workspace(ws);
    for (const x of ["a".repeat(4096), "\u00e9".repeat(2048)]) checkLength(x);
    for (const x of ["a".repeat(4097), "\u00e9".repeat(2048) + "a"]) {
      refused(() => w.resolve(x), "long", "the path has 4097 bytes; the longest path there is has 4096");
      everyCallRefused(policyOf(ws), x, "4097 bytes");
    }
  });
  test("a refusal says what is wrong with the path", () => {
    const w = new Workspace(ws);
    link(t + "/alias", ws);
    link(ws + "/out", docs);
    link(ws + "/dangling", t + "/nope");
    for (const [x, says] of [["../docs/guide.md", "../docs/guide.md is outside the workspace"],
      ["out/guide.md", "out/guide.md leads outside the workspace through a symlink"],
      ["dangling", "dangling goes through a broken symlink"],
      // A link from outside that leads in is no path of the workspace either.
      [t + "/alias/App.java", t + "/alias/App.java is outside the workspace"]] as const) expect(refusal(() => w.resolve(x), x), x).toBe(says);
    const p = policyOf(ws, { home });
    expect(refusal(() => p.delete("."), "delete .")).toBe(". is the workspace itself, which the agent can't delete");
  });
  test("only a read of an absolute path outside says how to get its folder mounted", () => {
    link(ws + "/out", docs);
    const p = policyOf(ws, { home }), hint = "api.requestMount(", says = (x: string): string => refusal(() => p.read(x), x);
    expect(says(docs + "/guide.md")).toStartWith(docs + "/guide.md is outside the workspace and every mount; if the task needs that folder, " + hint);
    for (const x of ["../docs/guide.md", ws + "/out/guide.md", ws + "/a\0"]) expect(says(x), x).not.toContain(hint);
    expect(refusal(() => p.write(docs + "/guide.md"), "write")).not.toContain(hint);
  });
  test("a relative path is the workspace's, also when the program runs in a mounted folder that has such a file", () => {
    const here = realpathSync(process.cwd()), x = relative(here, realpathSync(import.meta.path)), p = policyOf(ws, { mounts: [here], home });
    expect(p.read(here + "/" + x).mounted).toBe(true);
    expect(p.read(x)).toEqual({ path: ws + "/" + x, display: x, relative: x, mounted: false });
    expect(p.write(x)).toEqual({ path: ws + "/" + x, display: x, relative: x, mounted: false });
  });
  test("a folder that holds what is hidden is itself listed and shown", () => {
    file(home + "/.jharness/secrets");
    file(home + "/.config/gh/hosts.yml");
    const mounted = policyOf(ws, { mounts: [home], home }), above = policyOf(t, { home });
    for (const x of [home, home + "/.config"]) {
      expect(mounted.read(x).path).toBe(x);
      hidden(mounted, x, false);
    }
    for (const x of ["home", "home/.config"]) {
      expect(above.read(x).display).toBe(x);
      hidden(above, x, false);
    }
    expect(above.keepsFolder("home/.config"), "what is in it is asked by itself").toBe(false);
    expect(above.keepsFolder("home/.config/gh"), "the hidden folder").toBe(true);
  });
  test("a second name for a credential file is an ordinary file", () => {
    linkSync(file(home + "/.netrc"), ws + "/netrc.txt");
    const p = policyOf(ws, { home });
    expect(p.read("netrc.txt").display).toBe("netrc.txt");
    hidden(p, "netrc.txt", false);
  });
  test("a credential folder whose real path the disk won't say is hidden by its name", () => {
    file(home + "/.aws/credentials");
    diskForTests(p => p, p => { if (p.startsWith(home + "/.aws")) throw new Error("no answer"); return realpathSync.native(p); });
    try {
      const p = policyOf(home, { home });
      hidden(p, ".aws/credentials", true);
      hidden(p, "notes.txt", false);
      refused(() => p.read(".aws/credentials"), "read");
    } finally { diskForTests(null); }
  });
  test("the places that are hidden in a workspace are those below it", () => {
    const names = (at: string): string[] => policyOf(at, { home, envHidden: [t + "/keys", ws + "/keys"] }).hiddenPlaces().sort();
    expect(names(home)).toEqual(HIDDEN.map(x => P.resolve(home, x)).sort());
    expect(names(ws)).toEqual([ws + "/keys"]);
    expect(names(docs)).toEqual([]);
    // A workspace that is such a place: its files are refused one by one.
    const ssh = dir(home, ".ssh");
    expect(names(ssh)).toEqual([]);
    refused(() => policyOf(ssh, { home }).read("config"), "config", CREDENTIAL);
  });
  test("an absolute path is hidden as the workspace's, a mount's or anybody's", () => {
    file(ws + "/target/classes/.env");
    const p = policyOf(ws, { mounts: [docs], deny: ["/guide.md"], home });
    for (const [x, is] of [[ws + "/target/classes/.env", false], [ws + "/.env", true], [ws + "/guide.md", true], [ws + "/src/guide.md", false],
      [ws, false], [docs + "/guide.md", true], [docs + "/sub/guide.md", false], [docs + "/.env", true], [t + "/other/.env", true],
      [t + "/other/guide.md", false], ["/", false]] as const)
      expect(p.hiddenAt(x), x).toBe(is);
    // An absolute one gets no exemption for a build folder, nor one with an empty name in it.
    for (const x of [ws + "/target/classes/.env", "target//classes/.env", t + "/other/.env"]) hidden(p, x, true);
    hidden(p, "/", false);
  });
  test("only what is in the workspace is followed on the disk, and only its real form there counts", () => {
    link(t + "/loop", t + "/loop");
    link(ws + "/loop", ws + "/loop");
    dir(t, "secrets/d");
    link(ws + "/lnk", t + "/secrets");
    link(ws + "/self", ws);
    const p = policyOf(ws, { deny: ["secrets/**"], home });
    hidden(p, "loop", true);
    for (const x of [t + "/loop", t + "/plain.txt", ws, ".", "self", "lnk/d", "lnk"]) hidden(p, x, false);
    for (const x of ["lnk/d", "lnk"]) refused(() => p.read(x), x, "leads outside");
  });
  test("a name that no disk holds keeps the build folder it would be in", () => {
    dir(ws, "target");
    const p = policyOf(ws, { home });
    for (const x of ["target/a\ud800", "target/a\0"]) expect(p.keepsFolder(x), JSON.stringify(x)).toBe(true);
    expect(p.keepsFolder("target/a.key")).toBe(false);
  });
  test("a file named as a build folder opens nothing", () => {
    file(ws + "/app/target");
    const p = policyOf(ws, { home });
    refused(() => p.write("app/target/x.key"), "write", "deny list");
    expect(p.givenInBuildFolder("app/target")).toBe(false);
  });
  // A path that starts as the root does, or is as long, isn't in it for that.
  test("a path given by another way than the root's name is in no build folder", () => {
    for (const x of ["target/s.txt", "2/target/s.txt"]) file(ws + "/" + x);
    dir(t, "wz/target");
    dir(t, "ws2/target");
    const p = policyOf(ws, { deny: ["/target/s.txt"], home });
    expect(p.read(ws + "/target/s.txt").display).toBe("target/s.txt");
    for (const x of ["target", "2/target"]) expect(p.givenInBuildFolder(ws + "/" + x), x).toBe(true);
    for (const x of ["wz/target", "ws2/target", "ws2/../ws/target", "zz/../ws/target"]) expect(p.givenInBuildFolder(t + "/" + x), x).toBe(false);
    refused(() => p.read(t + "/zz/../ws/target/s.txt"), "..", "deny list");
  });
  // A search asks for each of its results.
  test("the disk is asked about the folders above a result once for each folder, and about the homes once a second", () => {
    const x = Array.from({ length: 30 }, (_, i) => "d" + i).join("/"), p = policyOf(ws, { home });
    for (const last of ["a", "b"]) dir(ws, x, last);
    let looks = 0;
    const count = (path: string): number => { looks = 0; hidden(p, path, false); return looks; }, clock = spyOn(performance, "now").mockReturnValue(5000);
    diskForTests(at => { looks++; return at; });
    try {
      const homes = count(x + "/a/1"), folder = count(x + "/b/1"), again = count(x + "/b/2");
      expect(homes - folder, "each hidden place").toBeGreaterThan(HIDDEN.length);
      expect(folder - again, "each folder on the way").toBeGreaterThanOrEqual(30);
      clock.mockReturnValue(5999);
      expect(count(x + "/b/3")).toBe(again);
      clock.mockReturnValue(6001);
      expect(count(x + "/b/4"), "a second later").toBe(homes);
    } finally {
      diskForTests(null);
      clock.mockRestore();
    }
  });
  describe("where the disk shows a folder at two paths", () => {
    let top: string, second: SecondPath;
    const start = (known: boolean): void => { top = temp(); second = new SecondPath(top, known); };
    afterEach(() => second.close());
    test("a hidden folder that lies nowhere near a home is known by what the disk says it is", () => {
      start(false);
      file(top + "/keys/token");
      second.show();
      const at = second.of(top + "/keys"), p = policyOf(ws, { mounts: [at], home, envHidden: [top + "/keys"] });
      refused(() => p.read(at + "/token"), "read", CREDENTIAL);
      hidden(p, at + "/token", true);
    });
    test("a path that starts with a name macOS keeps for itself says so, and is compared with nothing", () => {
      start(true);
      const p = policyOf(ws, { home }), says = "starts with a name macOS keeps for itself";
      for (const x of ["/.nofollow" + ws + "/App.java", "/.VOL/1/2"]) {
        expect(refusal(() => new Workspace(ws).resolve(x), x)).toBe(`${x} ${says}; use the plain path`);
        refused(() => p.jharnessFolder(x, false), x, says);
        refused(() => p.credential(x, true), x, says);
        hidden(p, x, true);
      }
      expect(() => policyOf(ws, { home: "/.nofollow" + home })).toThrow(`the home folder /.nofollow${home} ${says}; use the plain path`);
    });
  });
});
