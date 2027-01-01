// What the api never reaches or shows: the deny list, JHarness's folder, credential files, project configuration, and what a swapped path leads to.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { sh } from "../support/git.ts";
import type { ApiServices } from "../../src/host/apiservices.ts";
import { FilePolicy } from "../../src/security/filepolicy.ts";
import { Workspace } from "../../src/security/workspace.ts";
import { WalkSearch } from "../../src/process/walksearch.ts";
import * as Timeouts from "../../src/config/timeouts.ts";
import { isLink, isThere, text } from "../support/files.ts";
import { Asked, Fixture } from "../support/fixture.ts";
import { cleanUp, dir, file, MAC, SecondPath, temp } from "../support/help.ts";

const open: Fixture[] = [];
const fixture = async (...a: Parameters<typeof Fixture.create>): Promise<Fixture> => { const f = await Fixture.create(...a); open.push(f); return f; };
afterEach(() => { open.splice(0).forEach(f => f.close()); cleanUp(); });
const parsed = (s: string | undefined): any => JSON.parse(s!);

/** The file policy through the api, with an allow-all gate, as in auto mode (AC-05, AC-06). */
describe("FilePolicyApiTest", () => {
  const setUp = async (): Promise<{ fx: Fixture; docs: string }> => {
    const docs = dir(temp(), "docs"), fx = await fixture({ policy: { mounts: [docs], deny: ["secrets/**"] } });
    file(join(docs, "guide.md"), "Use TODO markers.\n");
    fx.write(".env", "TODO=secret\n");
    fx.write("keys/server.pem", "TODO private\n");
    fx.write("secrets/db.txt", "TODO password\n");
    return { fx, docs };
  };
  test("mountsAreReadableButNotWritable", async () => {
    const { fx, docs } = await setUp(), guide = join(docs, "guide.md");
    expect(await fx.ok(`api.readFile('${guide}')`)).toBe("Use TODO markers.\n");
    expect(parsed(await fx.ok(`api.listFiles({path: '${docs}'})`)).files).toEqual([guide]);
    expect(parsed(await fx.ok(`api.grep({pattern: 'TODO', path: '${docs}'})`)).matches[0].path).toBe(guide);
    expect(await fx.fails(`api.writeFile('${guide}', 'x')`)).toContain("read-only");
    expect(await fx.fails(`api.editFile('${guide}', 'Use', 'Avoid')`)).toContain("read-only");
    expect(text(guide)).toBe("Use TODO markers.\n");
    expect(parsed(await fx.ok("api.readContext()")).mounts).toEqual([docs]);
  });
  test("denyListBlocksReadsWritesAndResults", async () => {
    const { fx } = await setUp();
    for (const r of await fx.each(["api.readFile('.env')", "api.readFile('keys/server.pem')", "api.readFile('secrets/db.txt')", "api.writeFile('.env', 'x')",
      "api.editFile('.env', 'TODO', 'X')", "api.readFile('.git/config')", "api.writeFile('.git/hooks/pre-commit', 'x')", "api.listFiles({path: 'secrets'})",
      "api.git({op: 'add', paths: ['.env']})"])) expect(r.error, r.js).toContain("deny list");
    const hits = JSON.stringify(parsed(await fx.ok("api.grep({pattern: 'TODO'})")).matches);
    expect(hits).not.toMatch(/\.env|server\.pem|secrets/);
    expect(hits).toContain("src/App.java");
    expect(JSON.stringify(parsed(await fx.ok("api.listFiles({})")).files)).not.toMatch(/pem|secrets|\.env/);
    expect(JSON.stringify(parsed(await fx.ok("api.readContext()")).files)).not.toContain("secrets");
  });
  test("projectConfigurationIsNotWritable", async () => {
    const { fx } = await setUp();
    expect(await fx.fails("api.writeFile('.jharness/settings.json', '{\"permissions\":{\"mode\":\"auto\"}}')")).toContain("JHarness project configuration");
    expect(isThere(fx.path(".jharness/settings.json"))).toBe(false);
  });
});

/**
 * Spec 212 (D-248): with an allow-all gate the agent reads, lists, writes, stages, deletes and moves nothing in the JHarness folder of a temporary home that is
 * the workspace, or lies in it one folder down (the workspace is the home's parent) or two (it stands in for /).
 */
describe("JharnessHomeApiTest", () => {
  const nothingReaches = async (inside: string): Promise<void> => {
    const fx = await fixture({ home: root => join(root, inside) }), at = inside === "" ? "" : inside + "/", j = at + ".jharness", h = inside || ".";
    const secrets = file(join(fx.home, ".jharness/secrets"), "ANTHROPIC_API_KEY=MARKER-SECRET\n"),
      settings = file(join(fx.home, ".jharness/settings.json"), '{"note": "MARKER-SETTINGS"}\n'),
        session = file(join(fx.home, ".jharness/sessions/s-1.jsonl"), '{"t": "MARKER-SESSION"}\n');
    file(join(fx.home, "notes.txt"), "MARKER-NOTES\n");
    for (const search of [fx.search, fx.walk()]) {
      const api = fx.services(undefined, { search });
      for (const r of await fx.each([`api.readFile('${j}/secrets')`, `api.readBytes('${j}/secrets')`, `api.readFile('${secrets}')`,
        `api.readFile('${j.toUpperCase()}/secrets')`,
        `api.stat('${j}')`, `api.listFiles({path: '${j}'})`, `api.grep({pattern: 'MARKER', path: '${j}'})`, `api.writeFile('${j}/settings.json', '{}')`,
        `api.editFile('${j}/settings.json', 'MARKER', 'X')`, `api.writeFile('${j}/new.txt', 'x')`, `api.deleteFile('${j}/secrets')`,
          `api.deleteFolder('${j}/sessions')`,
        `api.deleteFolder('${j}')`, `api.moveFile('${j}/secrets', 'stolen.txt')`, `api.moveFile('${at}notes.txt', '${j}/notes.txt')`,
          `api.git({op: 'add', paths: ['${j}/secrets']})`,
        `api.git({op: 'add', paths: ['${h}']})`, "api.git({op: 'add', paths: ['.']})", `api.git({op: 'restore', paths: ['${h}']})`,
          `api.git({op: 'status', paths: ['${j}']})`,
        `api.git({op: 'diff', paths: ['${j}']})`, ...inside === "" ? [] : [`api.deleteFolder('${h}')`, `api.moveFile('${h}', 'moved')`]], api))
        expect(r.error, r.js).toContain("JHarness's own folder");
      // Results never name it: the listings and searches of the folders that hold it, and the workspace's context.
      for (const r of await fx.each(["api.listFiles({})", `api.listFiles({path: '${h}'})`, `api.listFiles({path: '${h}', glob: '**/*'})`,
        "api.grep({pattern: 'MARKER'})",
        `api.grep({pattern: 'MARKER', path: '${h}'})`, "JSON.stringify(api.readContext())"], api)) {
        expect(r.error, r.js).toBeUndefined();
        expect(r.value, r.js).not.toContain(j);
        expect(r.value, r.js).not.toContain("MARKER-S");
      }
      expect(await fx.ok("api.grep({pattern: 'MARKER'})", api)).toContain(at + "notes.txt");
      expect(parsed(await fx.ok(`api.listFiles({path: '${h}'})`, api)).files).toContain(at + "notes.txt");
      expect(await fx.ok(`api.readFile('${at}notes.txt')`, api)).toBe("MARKER-NOTES\n");
    }
    expect([text(secrets), text(settings), isThere(session)]).toEqual(["ANTHROPIC_API_KEY=MARKER-SECRET\n", '{"note": "MARKER-SETTINGS"}\n', true]);
    for (const p of [join(fx.home, ".jharness/new.txt"), fx.path("stolen.txt"), fx.path("moved")]) expect(isThere(p), p).toBe(false);
    expect(sh(fx.root, "diff", "--cached", "--name-only")).toBe("");
  };
  test("nothingReachesTheJharnessFolderWhenTheWorkspaceIsTheHome", () => nothingReaches(""), 60_000);
  test("nothingReachesTheJharnessFolderWhenTheWorkspaceIsTheHomesParent", () => nothingReaches("dev"), 60_000);
  test("nothingReachesTheJharnessFolderWhenTheWorkspaceIsRoot", () => nothingReaches("home/dev"), 60_000);
});

/**
 * Spec 216 (D-250): a home that is the workspace, or lies one folder down in it, keeps its credential files out of every file call, listing, search, the
 * workspace's context and git's status, diff, show and log, while its repository tracks them.
 */
describe("HomeCredentialsApiTest", () => {
  const CREDENTIALS = [".aws/credentials", ".netrc", ".config/gh/hosts.yml", ".git-credentials", ".ssh/config"];
  const outOfReach = async (inside: string): Promise<void> => {
    const fx = await fixture({ home: root => join(root, inside) }), at = inside === "" ? "" : inside + "/";
    const commit = (n: number): void => {
      for (const c of CREDENTIALS) fx.write(at + c, `MARKER-SECRET ${c} ${n}\n`);
      fx.write(at + ".config/other.txt", `VISIBLE ${n}\n`);
      fx.write(at + ".env", `MARKER-SECRET env ${n}\n`);
      fx.write(at + ".jharness/settings.json", `{"MARKER-SECRET": ${n}}\n`);
      sh(fx.root, "add", "-A", "-f");
      sh(fx.root, "commit", "-q", "--no-verify", "-m", "commit " + n);
    };
    commit(1);
    commit(2);
    fx.write(at + ".netrc", "MARKER-SECRET netrc 3\n");
    fx.write(at + ".config/other.txt", "VISIBLE 3\n");
    for (const search of [fx.search, fx.walk()]) {
      const api = fx.services(undefined, { search }), git = (r: string): string => `JSON.stringify(api.git(${r}))`;
      for (const r of await fx.each([...CREDENTIALS.map(c => at + c).flatMap(p =>
        [`api.readFile('${p}')`, `api.readBytes('${p}')`, `api.readFile('${fx.path(p)}')`, `api.stat('${p}')`,
        `api.writeFile('${p}', 'x')`, `api.editFile('${p}', 'MARKER', 'X')`, `api.deleteFile('${p}')`, `api.moveFile('${p}', 'stolen.txt')`,
        ...["add", "restore", "diff"].map(op => `api.git({op: '${op}', paths: ['${p}']})`)]),
        `api.listFiles({path: '${at}.aws'})`, `api.grep({pattern: 'MARKER', path: '${at}.config/gh'})`, `api.deleteFolder('${at}.aws')`,
          `api.deleteFolder('${at}.config')`,
        `api.git({op: 'add', paths: ['${at}.config']})`, `api.git({op: 'show', rev: 'HEAD:${at}.netrc'})`,
          `api.git({op: 'show', rev: 'HEAD:${at}.config/gh'})`], api))
        expect(r.error, r.js).toContain("credential file");
      const before = fx.events.length;
      for (const r of await fx.each(["api.listFiles({})", `api.listFiles({path: '${inside || "."}', glob: '**/*'})`, `api.listFiles({path: '${at}.config'})`,
        "api.grep({pattern: 'MARKER'})", "JSON.stringify(api.readContext())", git("{op: 'status'}"), git("{op: 'diff'}"), git("{op: 'diff', stat: true}"),
        git("{op: 'diff', rev: 'HEAD~1..HEAD'}"), git("{op: 'show', rev: 'HEAD'}"), git("{op: 'show', rev: 'HEAD~1', stat: true}"),
          git(`{op: 'show', rev: 'HEAD:${at}.config'}`),
        git("{op: 'log'}")], api)) {
        expect(r.error, r.js).toBeUndefined();
        // Without the workspace's own path, whose random name may end in "gh".
        const said = r.value!.replaceAll(fx.root, "");
        for (const name of ["MARKER", ".aws", ".netrc", "hosts.yml", "gh/", ".git-credentials", ".ssh", ".env", at + ".jharness"])
          expect(said, r.js).not.toContain(name);
      }
      expect(JSON.stringify(fx.events.slice(before))).not.toContain("MARKER-SECRET");
      expect(await fx.ok(git("{op: 'diff'}"), api)).toContain("VISIBLE 3");
      expect(await fx.ok(`api.readFile('${at}.config/other.txt')`, api)).toContain("VISIBLE");
    }
    for (const c of CREDENTIALS) expect(text(fx.path(at + c)), c).toStartWith("MARKER-SECRET");
  };
  test("credentialFilesStayOutOfReachWhenTheWorkspaceIsTheHome", () => outOfReach(""), 60_000);
  test("credentialFilesStayOutOfReachWhenTheWorkspaceIsTheHomesParent", () => outOfReach("dev"), 60_000);
});

/** Spec 228: no call makes or changes a .jharness folder under another spelling, before the folder exists and once it does. */
describe("SpellingApiTest", () => {
  const changes = (s: string): string[] => [`api.writeFile('${s}/settings.json', '{}')`, `api.editFile('${s}/settings.json', '{', '[')`,
    `api.moveFile('src/App.java', '${s}/tools/a.json')`,
    `api.moveFile('${s}/settings.json', 'a.json')`, `api.deleteFile('${s}/settings.json')`, `api.deleteFolder('${s}')`,
      `api.git({op: 'restore', paths: ['${s}/settings.json']})`];
  test("noCallReachesTheProjectsFolderInAnotherSpelling", async () => {
    const fx = await fixture();
    // On Linux the sandbox makes the folder at start.
    rmSync(fx.path(".jharness"), { recursive: true, force: true });
    for (const exists of [false, true]) {
      if (exists) {
        dir(fx.root, ".jharness/hooks");
        fx.write(".jharness/settings.json", "{}");
      }
      for (const s of [".jharness", ".JHARNESS", ".jharne\u017fs", ".jharne\u00df", ".jhar\u200cness"])
        for (const r of await fx.each([...changes(s), `api.writeFile('${s}/hooks/new.js', '')`,
          `api.git({op: 'clone', url: 'https://example.invalid/a/b.git', dir: '${s}'})`]))
          // A clone into a folder that is there is refused for that first.
          expect(r.error, `${exists} ${r.js}`).toMatch(exists ? /project configuration|already exists/ : /project configuration/);
      expect(isThere(fx.path("src/App.java"))).toBe(true);
      expect(isThere(fx.path(".jharness"))).toBe(exists);
    }
    expect(text(fx.path(".jharness/settings.json"))).toBe("{}");
  }, 30_000);
  /** The same for one below the workspace; a folder that holds one can't be deleted either. */
  test("noCallReachesAProjectFolderFurtherDown", async () => {
    const fx = await fixture();
    fx.write("sub/.jharness/settings.json", "{}");
    fx.write("node_modules/pkg/.jharness/settings.json", "{}");
    for (const s of ["sub/.jharness", "sub/.JHARNESS", "new/.jharness", "src/.jharne\u017fs"])
      for (const r of await fx.each(changes(s))) expect(r.error, r.js).toContain("project configuration");
    expect(await fx.fails("api.deleteFolder('sub')")).toContain("sub/.jharness");
    expect(text(fx.path("sub/.jharness/settings.json"))).toBe("{}");
    expect(isThere(fx.path("new"))).toBe(false);
    await fx.ok("api.readFile('sub/.jharness/settings.json')");
    await fx.ok("api.deleteFolder('node_modules')");
    expect(isThere(fx.path("node_modules"))).toBe(false);
  }, 30_000);
});

/** Spec 230: what is hidden at one of the two paths macOS shows a folder at is hidden at the other, in the workspace and in a mount, for every call. */
describe("SecondPathApiTest", () => {
  const HIDDEN = [".jharness/secrets", ".aws/credentials", ".ssh/id_x", ".netrc", "Library/Keychains/k.txt", "proj/.env"];
  const plant = (top: string): void => {
    for (const f of HIDDEN) file(join(top, "me", f), "MARKER-SECRET\n");
    file(join(top, "me/notes.txt"), "VISIBLE\n");
  };
  const hidden = async (fx: Fixture, top: string, second: string, mounts: string[]): Promise<void> => {
    const home = join(top, "me"), files = new FilePolicy(fx.ws, { mounts, home });
    for (const walks of [false, true]) {
      const api: ApiServices = { ...fx.services(), files, ...walks && { search: new WalkSearch(fx.ws, Timeouts.DEFAULTS.rg, files.denyList,
        () => files.mounts) } };
      for (const at of [home, second]) {
        for (const r of await fx.each([...HIDDEN.map(f => `'${at}/${f}'`).flatMap(p =>
          [`api.readFile(${p})`, `api.readBytes(${p})`, `api.stat(${p})`, `api.writeFile(${p}, 'x')`,
          `api.editFile(${p}, 'MARKER', 'X')`, `api.deleteFile(${p})`, `api.moveFile(${p}, 'moved.txt')`, `api.moveFile('src/App.java', ${p})`,
            `api.git({op: 'add', paths: [${p}]})`]),
          `api.listFiles({path: '${at}/.jharness'})`, `api.deleteFolder('${at}')`, `api.grep({pattern: 'MARKER', path: '${at}/.aws'})`], api)) {
          expect(r.error, r.js).toBeDefined();
          expect(r.error, r.js).not.toContain("MARKER");
        }
        expect(await fx.ok(`api.readFile('${at}/notes.txt')`, api)).toContain("VISIBLE");
        expect((await fx.run(`api.grep({pattern: 'MARKER', path: '${at}'})`, api)).value ?? "").not.toContain("MARKER-SECRET");
      }
      // On macOS rg may fail there, as its sandbox closes the hidden files to it.
      const all = (await fx.run("api.grep({pattern: 'MARKER'}) + api.listFiles()", api)).value ?? "";
      expect(all).not.toContain("MARKER-SECRET");
      expect(all).not.toContain("k.txt");
    }
    expect(text(join(home, ".aws/credentials"))).toBe("MARKER-SECRET\n");
    expect(isThere(fx.path("src/App.java"))).toBe(true);
  };
  test("everyCallTreatsBothPathsAsOne", async () => {
    const fx = await fixture({ home: root => join(root, "me") });
    plant(fx.root);
    // On Linux the volume lies in the workspace, as it does with the workspace at the top of the disk.
    const second = new SecondPath(fx.root);
    try {
      second.show();
      await hidden(fx, fx.root, second.of(fx.path("me")), []);
    } finally { second.close(); }
  }, 60_000);
  test.if(MAC)("everyCallTreatsBothPathsOfMacOsAsOne", async () => {
    const fx = await fixture({ home: root => join(root, "me") });
    plant(fx.root);
    await hidden(fx, fx.root, `/System/Volumes/Data${fx.root}/me`, []);
  }, 60_000);
  test.if(MAC)("aMountOfTheHomeByEitherPathShowsNothingHidden", async () => {
    const users = dir(temp(), "users"), fx = await fixture({ home: () => join(users, "me") }), second = `/System/Volumes/Data${users}/me`;
    plant(users);
    await hidden(fx, users, second, [second]);
    await hidden(fx, users, second, [join(users, "me")]);
  }, 60_000);
  /** With the top of the disk as the workspace, no call takes a path that starts with a name the system reserves. */
  test.if(MAC)("noCallTakesAPathThatStartsWithAReservedName", async () => {
    const top = dir(temp(), "users"), fx = await fixture(), whole = new Workspace("/"), files = new FilePolicy(whole, { home: join(top, "me") });
    plant(top);
    const api: ApiServices = { ...fx.services(), files, search: new WalkSearch(whole, Timeouts.DEFAULTS.rg, files.denyList, () => []), git: null };
    for (const alias of ["/.nofollow", "/.resolve/1", "/.vol/1/2"].map(a => a + join(top, "me"))) for (const f of ["/.aws", "/Library/Keychains", "/.jharness",
      "", "/notes.txt"]) {
      const p = `'${alias}${f}'`;
      for (const r of await fx.each([`api.grep({pattern: 'MARKER', path: ${p}})`, `api.listFiles({path: ${p}})`, `api.readFile(${p})`, `api.stat(${p})`,
        `api.writeFile(${p}, 'x')`,
        `api.deleteFolder(${p})`], api)) {
        expect(r.error, r.js).toBeDefined();
        expect(r.error, r.js).not.toContain("MARKER");
      }
    }
  }, 60_000);
});

/**
 * Spec 212, F-22: the policy checks a path, then the call reads or writes it. A background process that swaps a folder on that path for a link to JHarness's
 * folder in between (here: while the gate decides) must not make the read return the secret, nor a write, edit, move or delete reach the folder.
 */
describe("PathSwapApiTest", () => {
  let n = 0;
  const swapping = (ws: string, to: string): Asked => new Asked(() => {
    const sub = join(ws, "sub");
    if (!isLink(sub)) {
      renameSync(sub, join(ws, "sub-" + ++n));
      symlinkSync(to, sub);
    }
    return true;
  });
  test("aFolderSwappedForALinkAfterTheCheckLeadsNowhere", async () => {
    const fx = await fixture(), jh = dir(fx.home, ".jharness"), api = fx.services(swapping(fx.root, jh));
    file(join(jh, "secrets"), "ANTHROPIC_API_KEY=MARKER-SECRET\n");
    file(join(jh, "settings.json"), '{"note": "MARKER-SETTINGS"}\n');
    const there = readdirSync(jh), decoys = (): void => {
      if (isLink(fx.path("sub"))) rmSync(fx.path("sub"));
      fx.write("sub/secrets", "decoy\n");
      fx.write("sub/settings.json", '{"decoy": "MARKER"}\n');
    };
    for (const js of ["api.readFile('sub/secrets')", "api.readFile('sub/secrets', {fromLine: 1, lines: 5})",
      "api.readFile('sub/secrets', {offset: 0, length: 100})",
      "JSON.stringify(api.readBytes('sub/secrets'))", "JSON.stringify(api.readBytes('sub/secrets', {encoding: 'UTF-8'}))",
        "api.writeFile('sub/settings.json', '{\"evil\": 1}')",
      "api.writeFile('sub/new.json', '{\"evil\": 1}')", "api.editFile('sub/settings.json', 'MARKER', 'EVIL')", "api.moveFile('sub/secrets', 'stolen.txt')",
      "api.moveFile('src/App.java', 'sub/App.java')", "api.deleteFile('sub/secrets')", "api.deleteFolder('sub')"]) {
      decoys();
      const r = await fx.run(js, api);
      expect(r.value ?? "", js).not.toContain("MARKER-SECRET");
      expect(r.status, js).toBe("error");
      expect([text(join(jh, "secrets")), text(join(jh, "settings.json"))], js).toEqual(["ANTHROPIC_API_KEY=MARKER-SECRET\n", '{"note": "MARKER-SETTINGS"}\n']);
      expect(readdirSync(jh), js).toEqual(there);
      expect(existsSync(fx.path("stolen.txt")), js).toBe(false);
    }
    expect(isThere(fx.path("src/App.java"))).toBe(true);
    decoys();
    expect(await fx.ok("api.readFile('sub/secrets')")).toBe("decoy\n");
    await fx.ok("api.writeFile('sub/out/new.txt', 'x')");
    expect(text(fx.path("sub/out/new.txt"))).toBe("x");
  }, 30_000);
  /** Spec 228: nor does the removal of the folder's empty folders: one of the same name in the other folder stays. */
  test("anEmptiedFolderSwappedForALinkLeadsNowhere", async () => {
    const fx = await fixture(), jh = dir(fx.home, ".jharness"), empty = dir(jh, "empty");
    dir(fx.root, "sub/empty");
    await fx.fails("api.deleteFolder('sub')", fx.services(swapping(fx.root, jh)));
    expect(isThere(empty)).toBe(true);
  });
});

/**
 * Spec 213 (D-249): the agent deletes a real node_modules or target folder that holds deny-listed files, as its children may remove it, and calls by name,
 * listings and searches in it treat them as ordinary ones. Such files elsewhere stay out of reach and can't be moved into a build folder.
 */
describe("BuildFoldersApiTest", () => {
  const setUp = async (): Promise<Fixture> => {
    const fx = await fixture();
    fx.write("node_modules/pkg/test/server.key", "TEST-KEY\n");
    fx.write("app/target/classes/.env", "BUILT-ENV\n");
    fx.write("conf/secrets/prod.key", "SECRET-KEY\n");
    fx.write(".env", "SECRET-ENV\n");
    return fx;
  };
  test("callsByNameWorkInABuildFolderAndItsFolderIsDeleted", async () => {
    const fx = await setUp();
    expect(await fx.ok("api.readFile('node_modules/pkg/test/server.key')")).toBe("TEST-KEY\n");
    expect(await fx.ok("api.readFile('app/target/classes/.env')")).toBe("BUILT-ENV\n");
    for (const r of await fx.each(["api.writeFile('app/target/out.pem', 'PEM')", "api.editFile('app/target/out.pem', 'PEM', 'PEM2')",
      "api.moveFile('app/target/out.pem', 'app/target/classes/out.pem')", "api.readBytes('app/target/classes/out.pem')",
        "api.stat('app/target/classes/out.pem')",
      "api.deleteFile('app/target/classes/out.pem')", "api.moveFile('node_modules/pkg/test/server.key', 'node_modules/pkg/k.txt')"])) expect(r.error,
        r.js).toBeUndefined();
    expect(isThere(fx.path("app/target/out.pem")) || isThere(fx.path("app/target/classes/out.pem"))).toBe(false);
    expect(text(fx.path("node_modules/pkg/k.txt"))).toBe("TEST-KEY\n");
    renameSync(fx.path("node_modules/pkg/k.txt"), fx.path("node_modules/pkg/test/server.key"));
    fx.write("node_modules/pkg/index.js", "module.exports = 1;\n");
    fx.events.length = 0;
    const checkpoints = fx.checkpoints();
    expect(await fx.ok("api.deleteFolder('node_modules')", fx.services(undefined, { checkpoints }))).toContain('"files":2');
    expect(isThere(fx.path("node_modules"))).toBe(false);
    const events = JSON.stringify(fx.events);
    expect(events).toContain("server.key");
    expect(events).toContain("index.js");
    expect(events).not.toContain("SECRET");
    expect((await checkpoints.restore(0, false)).done).toBe(true);
    expect(text(fx.path("node_modules/pkg/test/server.key"))).toBe("TEST-KEY\n");
  });
  /** By name, through a link named like a build folder or inside one, through .., by another spelling, and as a move's source or destination. */
  test("deniedFilesElsewhereStayOutOfReach", async () => {
    const fx = await setUp();
    symlinkSync(fx.path("conf/secrets"), fx.path("target"));
    dir(fx.root, "lib/node_modules");
    symlinkSync(fx.path(".env"), fx.path("lib/node_modules/env.txt"));
    symlinkSync(fx.path("conf/secrets"), fx.path("lib/node_modules/sec"));
    for (const r of await fx.each(["api.readFile('.env')", "api.readFile('conf/secrets/prod.key')", "api.readFile('target/prod.key')",
      "api.readFile('lib/node_modules/env.txt')",
      "api.readFile('lib/node_modules/sec/prod.key')", "api.readFile('lib/node_modules/../../conf/secrets/prod.key')",
        "api.readFile('lib/node_modules/../../.env')",
      "api.readFile('Node_Modules/pkg/test/server.key')", "api.moveFile('conf/secrets/prod.key', 'app/target/prod.key')",
        "api.moveFile('.env', 'node_modules/.env')",
      "api.moveFile('node_modules/pkg/test/server.key', 'conf/server.key')", "api.writeFile('target/prod.key', 'x')", "api.deleteFolder('conf')",
        "api.deleteFolder('target')",
      "api.deleteFolder('.')"])) expect(r.error, `${r.js} ${r.value}`).toBeDefined();
    expect([text(fx.path("conf/secrets/prod.key")), text(fx.path(".env"))]).toEqual(["SECRET-KEY\n", "SECRET-ENV\n"]);
    expect(isThere(fx.path("app/target/prod.key")) || isThere(fx.path("node_modules/.env"))).toBe(false);
    expect(isThere(fx.path("node_modules/pkg/test/server.key"))).toBe(true);
    expect(JSON.stringify(fx.events)).not.toContain("SECRET");
  });
  let n = 0;
  /** A real build folder at the check, swapped for a link to the hidden file's folder while the gate decides. */
  const swapping = (fx: Fixture): Asked => new Asked(() => {
    const target = fx.path("app/target");
    if (!isLink(target)) {
      renameSync(target, fx.path("app/moved-" + ++n));
      symlinkSync(fx.path("conf/secrets"), target);
    }
    return true;
  });
  test("aBuildFolderSwappedForALinkAfterTheCheckLeadsNowhere", async () => {
    const fx = await setUp();
    fx.write("app/target/prod.key", "decoy\n");
    expect((await fx.run("JSON.stringify(api.deleteFolder('app/target'))", swapping(fx))).value ?? "").not.toContain("SECRET");
    expect(text(fx.path("conf/secrets/prod.key"))).toBe("SECRET-KEY\n");
    expect(JSON.stringify(fx.events)).not.toContain("SECRET");
  });
  test("aBuildFolderSwappedForALinkBeforeAReadOrWriteLeadsNowhere", async () => {
    const fx = await setUp(), target = fx.path("app/target"), api = swapping(fx);
    for (const js of ["api.readFile('app/target/prod.key')", "api.readBytes('app/target/prod.key')", "api.writeFile('app/target/prod.key', 'overwritten')",
      "api.editFile('app/target/prod.key', 'SECRET', 'x')", "api.deleteFile('app/target/prod.key')"]) {
      if (isLink(target)) rmSync(target);
      fx.write("app/target/prod.key", "decoy\n");
      expect((await fx.run(js, api)).value ?? "", js).not.toContain("SECRET");
      expect(text(fx.path("conf/secrets/prod.key")), js).toBe("SECRET-KEY\n");
    }
    expect(JSON.stringify(fx.events)).not.toContain("SECRET");
  }, 20_000);
  const list = async (fx: Fixture, api: ApiServices, q: string): Promise<string[]> => parsed(await fx.ok(`api.listFiles(${q})`, api)).files;
  const grep = async (fx: Fixture, api: ApiServices, q: string): Promise<string[]> =>
    parsed(await fx.ok(`api.grep(${q})`, api)).matches.map((m: { path: string }) => m.path);
  /**
   * With rg and without; from above a build folder, and elsewhere, they stay out. The searches' own rules still apply: .env stays out unless rg gets a glob for
   * it.
   */
  test("searchesInABuildFolderShowItsDenyListedFiles", async () => {
    const fx = await setUp(), key = "node_modules/pkg/test/server.key", js = "node_modules/pkg/index.js", pem = "app/target/classes/out.pem";
    fx.write(js, "// TEST-KEY\n");
    fx.write(pem, "BUILT-PEM\n");
    for (const search of [fx.search, fx.walk()]) {
      const api = fx.services(undefined, { search }), env = search.engine === "rg" ? ["app/target/classes/.env"] : [];
      expect(await list(fx, api, "{path: 'node_modules'}")).toEqual([js, key]);
      expect(await grep(fx, api, "{pattern: 'KEY', path: 'node_modules/pkg'}")).toEqual([js, key]);
      expect(await list(fx, api, "{path: 'app/target'}")).toEqual([pem]);
      expect(await grep(fx, api, "{pattern: 'BUILT', path: 'app/target'}")).toEqual([pem]);
      expect(await list(fx, api, "{path: 'app/target', glob: '.env'}")).toEqual(env);
      expect(await grep(fx, api, "{pattern: 'BUILT', path: 'app/target', glob: '.env'}")).toEqual(env);
      expect(await grep(fx, api, "{pattern: 'KEY'}")).toEqual([js]);
      expect(await list(fx, api, "{}")).toEqual([js, "src/App.java"]);
    }
  }, 30_000);
  /** A search's folder is judged as given too: through a link, with .. or in another spelling it opens nothing. */
  test("aSearchFolderThatOnlyLeadsToABuildFolderShowsNoDenyListedFile", async () => {
    const fx = await setUp(), key = "app/target/classes/s.key", txt = "app/target/classes/a.txt";
    fx.write(key, "BUILT-KEY\n");
    fx.write(txt, "BUILT-TXT\n");
    symlinkSync(fx.path("app/target"), fx.path("lnk"));
    symlinkSync(fx.path("app"), fx.path("app2"));
    const others = ["lnk", "lnk/classes", "app2/target", "conf/../app/target", "app/target/../target/classes", ...isThere(fx.path("app/TARGET"))
      ? ["app/TARGET"] : []];
    for (const search of [fx.search, fx.walk()]) {
      const api = fx.services(undefined, { search });
      for (const [paths, want] of [[others, [txt]], [["app/target", "./app//target/", fx.path("app/target/classes")], [txt, key]]] as const) for (
        const path of paths) {
        expect(await list(fx, api, `{path: '${path}'}`), path).toEqual([...want]);
        expect(await grep(fx, api, `{pattern: 'BUILT', path: '${path}'}`), path).toEqual([...want]);
      }
    }
  }, 40_000);
});
