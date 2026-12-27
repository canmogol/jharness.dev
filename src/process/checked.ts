// The folder and the program that a run was checked with, known again by which file each is, not by its name: any process in the workspace may put a link
// or another folder in a name's place at any moment.
import * as P from "../events/paths.ts";
import { Folder } from "../events/safefs.ts";
import { OperationException } from "./operationexception.ts";

export interface Checked {
  readonly root: string;
  readonly dir: string;
  /** The program when it is a file of the workspace; one from outside it is pinned by executables.ts, where no run may write. */
  readonly program: string | null;
  /** Device and number of each, as the bridge is told them. */
  readonly folderKey: string;
  readonly programKey: string | null;
}

/** Device and number of a folder or file of the workspace, opened part by part from its root without following a link. */
function keyOf(root: string, path: string): string {
  const names = path === root ? [] : P.names(P.relativize(root, path)), last = names.pop();
  let at = Folder.open(root);
  try {
    for (const n of names) {
      const next = at.folder(n);
      at.close();
      at = next;
    }
    const a = at.attributes(last);
    if (a.isLink) throw new Error("it is a link now");
    return a.key;
  } finally { at.close(); }
}
/** Null when there is nothing that a process in the workspace could swap: the root itself with a program from outside. */
export function checked(root: string, dir: string, program: string): Checked | null {
  const inside = P.startsWith(program, root) ? program : null;
  return dir === root && inside === null ? null : { root, dir, program: inside, folderKey: keyOf(root, dir), programKey: inside === null ? null : keyOf(root, inside) };
}
/** Throws when either isn't the same any more. To be asked right before the start, with no wait in between. */
export function stillChecked(c: Checked): void {
  const same = (path: string, key: string): boolean => { try { return keyOf(c.root, path) === key; } catch { return false; } };
  for (const [what, path, key] of [["folder", c.dir, c.folderKey], ["program", c.program, c.programKey]] as const)
    if (path !== null && !same(path, key!)) throw new OperationException(`its ${what} ${P.relativize(c.root, path)} changed after it was checked; nothing was run`);
}
