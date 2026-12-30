import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { atOnce } from "../../src/events/slices.ts";
import { BUILD_FOLDERS, DenyList } from "../../src/security/denylist.ts";
import { deepest, underAny } from "../../src/process/hostpaths.ts";
import { hidden, type Hidden } from "../../src/process/hiding.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { grants, sessionPolicy, type Policy } from "../../src/process/policy.ts";
import { workspaceHides } from "../../src/process/workspacehides.ts";
import { cleanUp, dir, file, Gen, temp } from "../support/help.ts";

afterEach(cleanUp);

setDefaultTimeout(60_000);
let tmp: string;
beforeEach(() => { tmp = temp(); });

const NAMES = ["a", "b", "vault", "certs", "target", "node_modules", "shared", "x.key", ".env", "plain", "r.dat", ".config"];
interface Tree { readonly ws: string; readonly paths: string[]; readonly files: string[] }

/** A random workspace, which is also the home: some files, links between them, and credentials. */
function tree(seed: number): Tree {
  const g = new Gen(seed), ws = dir(tmp, "t" + seed), paths = [".npmrc", ".ssh/config", ".config/gh/hosts.yml", ".jharness/keys"];
  for (const c of paths) file(join(ws, c));
  for (let i = 0; i < 14; i++) {
    const f = join(ws, ...Array.from({ length: 1 + g.below(3) }, () => g.of(NAMES))), to = join(ws, g.of(paths));
    try {
      mkdirSync(dirname(f), { recursive: true });
      if (g.below(3) === 0) {
        const target = g.below(3) === 0 && dirname(to) !== ws ? dirname(to) : to;
        if ((f + "/").startsWith(target + "/")) continue; // would hide the folder it is in, unless that is denied
        symlinkSync(relative(dirname(f), target), f);
      } else writeFileSync(f, "x");
      paths.push(relative(ws, f));
    } catch { /* a name taken by a file or folder already */ }
  }
  return { ws, paths, files: (readdirSync(ws, { recursive: true }) as string[]).map(f => join(ws, f)).filter(f => lstatSync(f).isFile()) };
}
function globs(g: Gen, t: Tree, most: number): string[] {
  return Array.from({ length: g.below(most + 1) }, () => {
    const p = g.of(t.paths), part = g.below(2) === 0 || !p.includes("/") ? p : dirname(p), kind = g.below(4);
    const body = kind === 0 ? g.of(["*", "**", "a/*", "*.key", "{a,b}/x.key", "*/vault"]) : kind === 1 ? part : part.split("/").at(-1)!;
    return g.of(["", "", "/", "./", "**/", "/**/"]) + body + g.of(["", "", "/", "/**", "/*"]);
  });
}
const policy = (ws: string, deny: string[]): Policy => sessionPolicy(ws, tmp + "/child-tmp", ws, deny);
const hiddenFrom = (p: Policy, reads: string[] = []): Hidden => hidden(p, grants({ reads: { home: [], workspace: reads, deniedFiles: false } }), false);
/** What a child can't see now: the hidden or given back path closest above a file decides. */
const hiddenNow = (h: Hidden, f: string): boolean => {
  const at = deepest(f, h.paths);
  return at > 0 && at >= Math.max(deepest(f, h.back), deepest(f, h.readOnly));
};

/** Whether a path is a real build folder of the workspace or lies in one, where a link hides nothing since spec 254. */
const built = (ws: string, x: string): boolean => {
  for (let up = x; up !== ws; up = dirname(up)) if (BUILD_FOLDERS.some(b => up.endsWith("/" + b)) && lstatSync(up).isDirectory()) return true;
  return false;
};
/**
 * The walk as it was before D-255, reduced to what these trees need: every glob as written, a denied folder skipped. A link counts as since spec 254: a reads
 * glob gives back what it leads to.
 */
function before(ws: string, denied: readonly string[], reads: readonly string[]): { hide: string[]; back: string[] } {
  const deny = DenyList.only(denied), read = DenyList.only(reads), hide: string[] = [], back: string[] = [];
  const add = (x: string): void => {
    const real = realpathSync(x);
    if (real !== x && built(ws, real)) return;
    (read.denied(relative(ws, real)) ? back : hide).push(real);
  };
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const x = join(d, e.name);
      if (deny.deniedEntry(relative(ws, x))) { if (existsSync(x)) add(x); }
      else if (e.isDirectory() && !BUILD_FOLDERS.includes(e.name)) walk(x);
    }
  };
  walk(ws);
  return { hide, back };
}
const SEEDS = Array.from({ length: 40 }, (_, i) => i);

// What a child sees of a workspace over random trees with links, build folders and home credentials, and random files.deny and reads
// lists: reading the deny list more widely, or adding a glob to it, shows no file that was hidden (D-255).
describe("WorkspaceHidesTest", () => {
  /** Denied only by the wider reading of a glob. */
  const onlyNowDenied = (p: Policy, ws: string, f: string): boolean => {
    const written = DenyList.only(p.deny.now.globs);
    for (let x = f; x !== ws; x = dirname(x)) if (p.deny.now.deniedEntry(relative(ws, x)) && !written.deniedEntry(relative(ws, x))) return true;
    return false;
  };

  // What a tool's globs gave back before still comes back, but for the home's credentials and folders denied only now.
  test("nothingReadBackBeforeIsMissingNow", () => {
    let checked = 0;
    for (const seed of SEEDS) {
      const t = tree(seed), g = new Gen(3000 + seed);
      for (let n = 0; n < 15; n++) {
        const p = policy(t.ws, globs(g, t, 3)), reads = [...globs(g, t, 2), ...p.deny.now.globs].filter(() => g.below(3) !== 0);
        const was = before(t.ws, p.deny.now.globs, reads), h = hiddenFrom(p, reads);
        for (const f of t.files) {
          if (!underAny(f, was.back) || underAny(f, p.hidden) || onlyNowDenied(p, t.ws, f)) continue;
          checked++;
          expect(hiddenNow(h, f), `tree ${seed}, deny ${p.deny.now.globs}, reads ${reads}: ${f}`).toBeFalse();
        }
      }
    }
    expect(checked).toBeGreaterThan(100);
  });

  // It may hold files the walk never saw: nothing runs, in a denied folder too.
  test("aFolderWhoseListingFailsRefusesTheRun", () => {
    const ws = dir(tmp, "ws");
    for (const name of ["open", "denied", "back"]) {
      dir(ws, name + "/in");
      const failing = (at: string): string[] => {
        const names = readdirSync(at);
        if (names.includes("in")) throw new Error("Input/output error");
        return names.filter(n => n === name);
      };
      const run = (): unknown => atOnce(workspaceHides(policy(ws, ["denied", "back"]), ["back"], [], [], failing));
      expect(run, name).toThrow(OperationException);
      expect(run, name).toThrow(/Input\/output error.*nothing runs/);
    }
  });

  test("nothingHiddenBeforeIsVisibleNow", () => {
    let checked = 0;
    for (const seed of SEEDS) {
      const t = tree(seed), g = new Gen(1000 + seed);
      for (let n = 0; n < 15; n++) {
        const p = policy(t.ws, globs(g, t, 3)), reads = globs(g, t, 2), was = before(t.ws, p.deny.now.globs, reads), h = hiddenFrom(p, reads);
        for (const f of t.files) {
          if (!underAny(f, p.hidden) && !(underAny(f, was.hide) && !underAny(f, was.back))) continue;
          checked++;
          expect(hiddenNow(h, f), `tree ${seed}, deny ${p.deny.now.globs}, reads ${reads}: ${f}`).toBeTrue();
        }
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  test("addingADenyGlobNeverShowsAFile", () => {
    for (const seed of SEEDS) {
      const t = tree(seed), g = new Gen(2000 + seed);
      for (let n = 0; n < 15; n++) {
        const deny = globs(g, t, 3), more = globs(g, t, 2), without = hiddenFrom(policy(t.ws, deny)), withMore = hiddenFrom(policy(t.ws, [...deny, ...more]));
        for (const f of t.files) expect(!hiddenNow(without, f) || hiddenNow(withMore, f), `tree ${seed}, deny ${deny} then ${more}: ${f}`).toBeTrue();
      }
    }
  });
});
