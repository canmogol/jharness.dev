// A disk that ignores letter case and normalization, as macOS's does, on one that doesn't: what JHarness looks up in a folder tree finds the entry of any
// spelling. What the test itself or a process does there still minds the case; `spelled` helps the test. It lies as macOS does too: once a file was renamed over
// one of another spelling, the folder lists the old name, and realpath gives the one that was asked for.
import { lstatSync, readdirSync, readlinkSync, realpathSync } from "node:fs";
import { diskForTests } from "../../src/events/files.ts";
import { Folder } from "../../src/events/safefs.ts";
import { MAC } from "./help.ts";
import { same } from "../../src/security/spelling.ts";

function entry(folder: string, name: string): string {
  let names: string[];
  try { names = readdirSync(folder); }
  catch { return `${folder}/${name}`; }
  return `${folder}/${names.includes(name) ? name : names.find(n => same(n, name)) ?? name}`;
}
/** The path of the entry that such a disk finds for a path in `root`. */
export function spelled(root: string, path: string): string {
  return MAC || !path.startsWith(root + "/") ? path : path.slice(root.length + 1).split("/").reduce(entry, root);
}
/** What realpath says of a file, by its number: the name asked for, as long as the folder lists it as `at`. */
const cached = new Map<number, { readonly at: string; readonly name: string }>();
function real(root: string, path: string): string {
  const at = realpathSync.native(spelled(root, path)), c = cached.get(lstatSync(at).ino);
  return c?.at === at ? at.slice(0, at.lastIndexOf("/") + 1) + c.name : at;
}
const rename = Folder.prototype.rename;
/** From here on `root` ignores letter case; undone by `anyCase(null)`. On macOS the disk does so itself. */
export function anyCase(root: string | null): void {
  cached.clear();
  Folder.prototype.rename = rename;
  if (root === null || MAC) return diskForTests(null);
  let found: string[] = [];
  diskForTests(path => {
    const open = /^(\/proc\/self\/fd\/\d+)\/([^/]+)$/.exec(path);
    if (open === null) return spelled(root, path);
    const folder = readlinkSync(open[1]!), at = folder === root || folder.startsWith(root + "/") ? entry(open[1]!, open[2]!) : path;
    found.push(folder + at.slice(at.lastIndexOf("/")));
    return at;
  }, path => real(root, path));
  Folder.prototype.rename = function (from, to) {
    found = [];
    rename.call(this, from, to);
    const [was, over] = found as [string, string];
    if (was !== over && !over.endsWith("/" + to)) cached.set(lstatSync(over).ino, { at: over, name: to });
  };
}
