// The folders that Tab offers after /mount (spec 089). With nothing typed: those next to the workspace, then ~/ and /. After ~/… or /…, the folders there whose
// names go on with what follows the last "/"; each ends with "/", so that Tab goes on into it. Hidden ones show only when a dot was typed, and the workspace
// and ~/.jharness, which can't be mounted, never.
import { opendirSync } from "node:fs";
import { join } from "node:path";
import * as F from "../events/files.ts";
import * as P from "../events/paths.ts";
import * as RealPath from "../events/realpath.ts";
import { inSlices } from "../events/slices.ts";

const MAX = 500;
export async function folders(word: string, workspace: string, home: string): Promise<string[]> {
  const not = [real(workspace), real(join(home, ".jharness"))];
  if (word === "") {
    const parent = P.parent(P.normalize(P.absolute(workspace)));
    return [...parent === null ? [] : (await list(parent, "", not)).map(n => P.resolve(parent, n) + "/"), "~/", "/"];
  }
  if (word === "~") return ["~/"];
  if (!word.startsWith("~/") && !word.startsWith("/")) return [];
  const typed = word.slice(0, word.lastIndexOf("/") + 1), dir = typed.startsWith("~/") ? P.resolve(home, typed.slice(2)) : typed;
  return (await list(dir, word.slice(typed.length), not)).map(n => `${typed}${n}/`);
}
/** The names of the folders in `dir` that go on with `start`, sorted without regard to case. A large folder is read in slices. */
async function list(dir: string, start: string, not: readonly (string | null)[]): Promise<string[]> {
  if (RealPath.reserved(P.absolute(dir)) || !F.isDirectory(dir)) return [];
  const names = await inSlices((function* () {
    const all: string[] = [];
    try {
      using d = opendirSync(dir);
      for (let e = d.readSync(); e !== null; e = d.readSync()) {
        yield;
        const n = e.name;
        if (n.startsWith(start) && (start.startsWith(".") || !n.startsWith(".")) && !n.includes("\ufffd") &&
          (e.isDirectory() || e.isSymbolicLink())) all.push(n);
      }
    } catch { return []; }
    return all;
  })());
  const key = (n: string): string => n.toUpperCase().toLowerCase(), out: string[] = [];
  for (const n of names.sort((a, b) => key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0)) {
    if (out.length === MAX) break;
    const p = P.resolve(dir, n);
    // A link may lead to a path that can't be mounted.
    if (F.isDirectory(p)) { const r = real(p); if (r !== null && !not.includes(r)) out.push(n); }
  }
  return out;
}
function real(p: string): string | null {
  try { return RealPath.orAbsolute(p); } catch { return null; }
}
