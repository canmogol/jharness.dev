// A session's temp folder (jharness-…: the children's temp folder, the proxy socket, Maven's settings). It goes when the session closes, after its processes
// stopped. One of them may have left another that still writes there, so it is removed without following a link. A killed session's stays: nothing tells it for
// sure from a running one's, and what a build wrote there isn't to be trusted.
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tempFolder } from "../events/files.ts";
import { Folder } from "../events/safefs.ts";
import { inSlices } from "../events/slices.ts";

export interface SessionTemp {
  readonly dir: string;
  /** Removes the folder; best effort. */
  close(): Promise<void>;
}
/** Its name is known to the macOS sandbox, which keeps processes out of every session's folder (process/seatbelt.ts). */
export function create(): SessionTemp {
  const dir = mkdtempSync(join(tempFolder(), "jharness-"));
  return { dir, close: async () => { await inSlices(Folder.deletingTree(dir)); } };
}
