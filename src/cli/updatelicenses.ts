// The license and the notices of the version that an update put in place (spec 218), where install.sh put those of the version before.
import { dirname, join } from "node:path";
import { isDirectory, isThere } from "../events/files.ts";
import { code, Folder } from "../events/safefs.ts";

/** The folder beside the install folder. */
const docFolder = (bin: string): string => join(dirname(bin), "share", "doc", "jharness");
export const hasLicenses = (bin: string): boolean => isDirectory(docFolder(bin));
/** Whether a file of an archive goes there. */
export const isLicense = (path: string): boolean => path === "LICENSE" || path === "THIRD-PARTY-NOTICES.md" || path.startsWith("third-party-licenses/");

/** Writes them, by their paths in the archive; no link below the folder is followed. Gives the folder. */
export function writeLicenses(bin: string, files: ReadonlyMap<string, Uint8Array>): string {
  const top = docFolder(bin);
  for (const [path, body] of files) {
    const names = path.split("/"), name = names.pop()!, open = [Folder.open(top)];
    try {
      for (const n of names) {
        const here = open.at(-1)!;
        try { here.createFolder(n); } catch (e) { if (code(e) !== "EEXIST") throw e; }
        open.push(here.folder(n));
      }
      const here = open.at(-1)!, part = `.${name}.new`;
      if (isThere(join(top, ...names, part))) here.deleteFile(part);
      using f = here.createNew(part);
      f.write(body);
      here.rename(part, name);
    } finally { for (const f of open) f.close(); }
  }
  return top;
}
