// Random repositories of a few files that share names in every awkward way: links, modes, files that became folders and the other way
// round, odd names, conflicts, sparse checkouts, branches without a commit.
import { chmodSync, rmSync, symlinkSync } from "node:fs";
import { isRealDirectory, isThere } from "../../src/events/files.ts";
import type { Gen } from "./gen.ts";
import { tryGit } from "./git.ts";
import { dir, file } from "./help.ts";

export const VISIBLE = ["a", "a.txt", "A.txt", "d", "d/f", "d/g", "d/h/i", "e", "e/f", "e/g", "util", "util/a.txt", "z", "sp ace", "\u00e9.txt", "e\u0301.txt",
  "\u044e/x", "q\"uote", "it's", "tab\there", "line\nadd 'z'"];
export const SECRET = [".env", "d/.env", "util/.env", "k.key", "e/k.key", "\u00e9.key"];

const git = (at: string, ...args: string[]): void => { tryGit(at, args); };
/** What is there, not where a link leads; a file on the way to it is nothing there. */
export const remove = (p: string): void => { if (isThere(p)) rmSync(p, { recursive: true }); };

export function change(root: string, name: string, g: Gen): void {
  const kind = g.below(10), p = `${root}/${name}`;
  if (kind < 2) return remove(p);
  // What stands on its way or in its place goes.
  let at = root;
  for (const part of name.split("/").slice(0, -1)) {
    at += "/" + part;
    if (!isRealDirectory(at)) remove(at);
    dir(at);
  }
  remove(p);
  if (kind === 2) {
    const to = g.of(["e", "a.txt", "nowhere", "."]);
    // A link to itself leads nowhere the file policy can check, so it counts as hidden.
    return symlinkSync(p.endsWith("/" + to) ? "nowhere" : to, p);
  }
  file(p, g.below(4) + "\n");
  if (kind === 3) chmodSync(p, 0o755);
}
/** @param inside the workspace's folder in the repository, such as "ws/", or "" */
export function build(root: string, g: Gen, names: readonly string[], inside: string): void {
  dir(root);
  git(root, "init", "-q", "-b", "main");
  const some = (): void => change(root, g.of(names), g), all = (m: string): void =>
    { git(root, "add", "-A", "-f"); git(root, "commit", "-q", "--allow-empty", "-m", m); };
  if (g.below(8) !== 0) {
    for (let i = 0; i < 10; i++) some();
    all("base");
    if (g.below(6) === 0) {
      const both = (m: string): void => { change(root, "a", g); change(root, "z", g); all(m); };
      git(root, "switch", "-q", "-c", "side");
      both("side");
      git(root, "switch", "-q", "main");
      both("main");
      git(root, "merge", "-q", "side");
    }
    if (g.below(8) === 0) git(root, "sparse-checkout", "set", "--cone", inside + g.of(["d", "e", "util"]));
  }
  if (g.below(5) === 0) { remove(root + "/.gitignore"); file(root + "/.gitignore", g.of(["z\n", "d/\n", "*.txt\n"])); }
  for (let i = g.below(10); i >= 0; i--) {
    const n = g.of(names);
    switch (g.below(8)) {
      case 0: git(root, "add", "-A", "-f", "--", n); break;
      case 1: git(root, "add", "-N", "--", n); break;
      case 2: git(root, "rm", "-r", "-q", "--cached", "--", n); break;
      case 3: git(root, "add", "-A"); break;
      default: change(root, n, g);
    }
  }
}
