// What a typed git request may hold, and the git arguments it becomes. git itself doesn't run here.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as Uri from "../../src/config/uri.ts";
import { args, body, checkCount, cloneDir, cloneUrl, listMax, number, op, remote, title } from "../../src/process/gitrequest.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { Workspace } from "../../src/security/workspace.ts";
import { cleanUp, dir, file, temp } from "../support/help.ts";

afterEach(cleanUp);
let ws: string, w: Workspace;
beforeEach(() => { ws = dir(temp(), "ws"); w = new Workspace(ws); });
/** What a request is refused with. */
function refused(f: () => unknown): string {
  try { return "not refused: " + JSON.stringify(f()); }
  catch (e) { if (e instanceof OperationException) return e.message; throw e; }
}
const LONG = "x".repeat(2048);

describe("a git request", () => {
  test("names an operation that there is", () => {
    for (const o of ["gc", 5, undefined]) expect(refused(() => op({ op: o })))
      .toBe("git op must be one of add, branch, clone, commit, diff, fetch, log, pr, prList, prView, pull, push, restore, show, status, switch");
  });

  test("names a remote, and never an option or another kind of value", () => {
    for (const r of ["origin", "my-fork.2", "x".repeat(100)]) expect(remote({ remote: r })).toBe(r);
    expect(remote({})).toBe("origin");
    for (const r of [5, true, null, ["origin"], "", "-x", "--upload-pack=touch x", "a b", "../x", "https://x.test/a", "x".repeat(101)])
      expect(refused(() => remote({ remote: r })), JSON.stringify(r)).toBe('"remote" must be a remote name such as origin');
    expect(refused(() => args({ op: "fetch", remote: "--upload-pack=touch x" }, w))).toContain('"remote" must be');
  });

  test("has a title with something in it, a body that may be blank, and neither longer than a pull request takes", () => {
    for (const t of ["x", "x".repeat(256)]) expect(title({ op: "pr", title: t })).toBe(t);
    for (const b of ["", " \n", "x".repeat(65_536)]) expect(body({ body: b })).toBe(b);
    expect(body({})).toBeNull();
    for (const t of ["", " \n", "x".repeat(257), "a\0b", 5]) expect(refused(() => title({ op: "pr", title: t })), JSON.stringify(t)).toBe('"title" must be text of at most 256 characters');
    for (const b of ["x".repeat(65_537), "a\0b", 5]) expect(refused(() => body({ body: b }))).toBe('"body" must be text of at most 65536 characters');
    expect(refused(() => title({ op: "pr" }))).toBe('git pr needs a non-empty "title"');
  });

  test("counts in whole numbers, each in its range", () => {
    expect([listMax({}), listMax({ max: 1 }), listMax({ max: 50 }), number({ number: 1 }), number({ number: 2 ** 31 - 1 })]).toEqual([20, 1, 50, 1, 2 ** 31 - 1]);
    for (const max of [0, 51, 1.5, "5", null]) expect(refused(() => listMax({ max })), String(max)).toBe("git prList max must be a whole number from 1 to 50");
    for (const n of [0, -1, 1.5, 2 ** 31, "12", null]) expect(refused(() => number({ number: n })), String(n)).toBe("git prView number must be a whole number from 1");
    expect(refused(() => number({}))).toBe('git prView needs "number", the pull request\'s number such as 12');
    const log = (max: unknown): string[] => args({ op: "log", max }, w).slice(4, 6);
    // log reads what is written as a number too.
    for (const [max, n] of [[undefined, "20"], [1, "1"], [1000, "1000"], [1000.9, "1000"], [true, "1"], [" +7 ", "7"], ["2.9", "2"]] as const) expect(log(max), String(max)).toEqual(["-n", n]);
    for (const max of [0, 1001, -1, false, "x", "", null, [5], {}]) expect(refused(() => log(max)), JSON.stringify(max)).toBe("git log max must be 1 to 1000");
  });

  test("has no more paths than a process takes, and some where the operation would otherwise be for all files", () => {
    const many = (n: number): string[] => Array<string>(n).fill("a");
    expect(args({ op: "add", paths: many(4096) }, w)).toHaveLength(4098);
    for (const paths of [many(4097), Object.fromEntries(many(4097).map((_, i) => [i, "a"]))]) expect(refused(() => checkCount(paths))).toBe("too many arguments: 4097 (at most 4096)");
    expect(refused(() => args({ op: "status", paths: many(4097) }, w))).toBe("too many arguments: 4097 (at most 4096)");
    for (const o of ["add", "restore"]) {
      expect(refused(() => args({ op: o }, w)), o).toBe('"paths" is required');
      expect(refused(() => args({ op: o, paths: [] }, w)), o).toBe('"paths" must be a list of workspace paths');
    }
    expect(args({ op: "status", paths: [] }, w)).not.toContain("--");
  });

  test("updates a branch or creates one, not both", () => {
    expect(refused(() => args({ op: "switch", branch: "b", create: true, update: true }, w))).toBe('"update" fast-forwards an existing branch to its upstream; it can\'t be used with "create"');
    for (const more of [{ create: true }, { update: true }, { create: false, update: true }, { create: true, update: false }]) expect(args({ op: "switch", branch: "b", ...more }, w).at(-1)).toBe("b");
  });
});

describe("a clone", () => {
  const url = (u: unknown): string => Uri.text(cloneUrl({ url: u }));

  test("is from an https:// address with a host and a path, and that is what git gets", () => {
    for (const u of ["https://git.test/a/b.git", "HTTPS://git.test/a", "https://git.test:8443/a", "https://git.test/" + "x".repeat(2048 - 17)]) expect(url(u)).toBe(u);
    for (const [u, to] of [["https://git.test/a/../b.git", "https://git.test/b.git"], ["https://git.test:8443/a/./b", "https://git.test:8443/a/b"]] as const) expect(url(u), u).toBe(to);
    expect(args({ op: "clone", url: "https://git.test/a/../b.git" }, w)).toEqual(["clone", "--no-recurse-submodules", "--", "https://git.test/b.git", "b"]);
  });

  test("is refused from any other, and told why", () => {
    const NEEDS = 'git clone needs a "url" (an https:// URL, at most 2,048 characters)', HTTPS = '"url" must be an https:// URL with a host and a path (ssh and http remotes aren\'t allowed)';
    for (const [why, ...all] of [[NEEDS, undefined, null, 5, ["https://git.test/a"], "https://git.test/" + LONG],
      [HTTPS, "http://git.test/a", "ssh://git.test/a", "file:///etc", "ext::sh", "/a/b", "https:///a", "https://my_host/a", "https://git.test", "https:a"],
      ['"url" must not contain a user name or password; map a token in git.credentials instead', "https://me@git.test/a", "https://me:secret@git.test/a"],
      ['"url" must not have a query or fragment', "https://git.test/a?b", "https://git.test/a#b", "https://git.test/a?b#c"],
      ['"url" is not a valid URL: Illegal character in path', "https://git.test/a b"], ['"url" is not a valid URL: Malformed escape pair', "https://git.test/%x"]] as const)
      for (const u of all) expect(refused(() => url(u)), JSON.stringify(u)?.slice(0, 60)).toBe(why);
  });

  test("goes into a new folder in the workspace, called as the address ends", () => {
    const into = (u: string, d?: unknown): string => cloneDir(d === undefined ? {} : { dir: d }, Uri.read(u), w);
    for (const [u, name] of [["https://git.test/a/b.git", "b"], ["https://git.test/a/b/", "b"], ["https://git.test/a/b%2Dc", "b-c"]] as const) expect(into(u), u).toBe(name);
    for (const u of ["https://git.test/a/.git", "https://git.test/a/-x", "https://git.test/", "https://git.test/a%20b", "https://git.test/%2e%2e", "https://git.test/" + "x".repeat(101)])
      expect(refused(() => into(u)), u).toBe(`cannot name a folder after ${u}; pass "dir"`);
    dir(ws, "there");
    file(ws + "/file");
    const U = "https://git.test/there";
    expect(into(U, "sub/new")).toBe("sub/new");
    for (const d of [5, null, ["x"]]) expect(refused(() => into(U, d))).toBe('"dir" must be a workspace path');
    for (const d of [".", "there/.."]) expect(refused(() => into(U, d))).toBe('"dir" must be a new folder inside the workspace, not the workspace itself');
    for (const [d, name] of [[undefined, "there"], ["there", "there"], ["file", "file"]] as const) expect(refused(() => into(U, d)), name).toBe(`"${name}" already exists; clone into a new folder`);
    expect(refused(() => into(U, "-x"))).toBe('"dir" must not start with \'-\'');
  });
});
