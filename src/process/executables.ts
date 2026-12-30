// Resolves the tools JHarness may run to absolute paths (D-008, D-027). PATH entries that are relative or inside the workspace
// are skipped, so a repository can't plant its own git; so are files and folders anyone may write to.
import { statSync } from "node:fs";
import * as Environment from "../events/environment.ts";
import * as F from "../events/files.ts";
import * as P from "../events/paths.ts";
import * as RealPath from "../events/realpath.ts";
import { isExecutable } from "./hostpaths.ts";
import { OperationException } from "./operationexception.ts";
import { EXECUTABLE, REFUSED } from "./tooldefinition.ts";

/** The program this is. */
const JHARNESS = "jharness";

/** What the disk says a file is now, to know it again. */
function pin(p: string): string | null {
  try {
    const s = statSync(p, { bigint: true });
    return [s.dev, s.ino, s.size, s.mtimeNs].join(":");
  } catch { return null; }
}

/**
 * A tool resolved to an absolute path at startup. Production code gets one only from `resolve`, or as a wrapper inside a trusted
 * project (build tools). Each is pinned to the file it resolved to (spec 015): ProcessRunner calls `verify` before every start,
 * so a binary replaced during the session never runs.
 */
export class Executable {
  readonly #pin: string | null;
  readonly #link: string | null;
  /**
   * @param searchDir the PATH folder it was found in (before symlinks); npm needs node from there
   * @param link the PATH entry to start instead of `path`, for a multi-call binary that reads its own name, such as rustup's
   *   cargo (spec 118); it must keep pointing at `path`
   */
  constructor(readonly name: string, readonly path: string, readonly searchDir: string = P.parent(path) ?? "/", link: string | null = null) {
    this.#link = link;
    this.#pin = pin(path);
  }
  /** What the process starts as: the link for a multi-call binary, otherwise the resolved file. */
  get launchPath(): string { return this.#link ?? this.path; }

  /** Throws if the file is no longer the one that was resolved (replaced, rewritten or removed). */
  verify(): void {
    if (pin(this.path) !== this.#pin || this.#link !== null && !this.#pointsAtPath(this.#link))
      throw new OperationException(`${this.name} changed since it was resolved (${this.path}); restart JHarness`);
  }
  #pointsAtPath(link: string): boolean {
    try { return RealPath.of(link) === this.path; }
    catch { return false; }
  }
  toString(): string { return `${this.name}=${this.path}`; }
}

/** RealPath's form, or null for a path whose real place has no name to compare with the workspace's. */
function place(p: string): string | null {
  try { return RealPath.orAbsolute(p); }
  catch (e) { if (e instanceof RealPath.Reserved || e instanceof P.InvalidPath) return null; throw e; }
}
/** A file or folder anyone may write to (mode o+w) could be swapped under us (spec 015, AC-05). */
function othersCanWrite(p: string): boolean {
  try { return (statSync(p).mode & 0o002) !== 0; }
  catch { return true; }
}
const isPlainFile = (p: string): boolean => { try { return statSync(p, { throwIfNoEntry: false })?.isFile() ?? false; } catch { return false; } };

/** @param pathEnv this process's PATH unless given */
export function resolve(name: string, workspace: string | null, pathEnv = Environment.get("PATH")): Executable | null {
  if (!EXECUTABLE.test(name) || REFUSED.has(name))
    throw new RangeError(name + " is not a program JHarness runs (shells and command runners never are; constitution Article IV)");
  const ws = workspace === null ? null : RealPath.orAbsolute(workspace), inside = (p: string): boolean => ws !== null && P.startsWith(p, ws);
  for (const dir of pathEnv?.split(":") ?? []) {
    // Asked first, as most folders don't have it, and what follows takes much longer.
    if (!P.isAbsolute(dir) || !isPlainFile(`${dir}/${name}`)) continue;
    const real = place(dir);
    if (real === null || inside(real)) continue;
    const d = P.of(dir), candidate = P.resolve(d, name), file = place(candidate);
    if (file === null || !isPlainFile(candidate) || !isExecutable(candidate)) continue;
    if (inside(file) || othersCanWrite(file) || othersCanWrite(P.parent(file)!)) continue;
    // A multi-call binary (rustup's cargo is a link to rustup) acts on the name it was started as, so it starts through its PATH
    // link, which must then sit in a folder only its owner can write.
    const multi = !P.fileName(file)!.includes(name) && F.isLink(candidate);
    if (multi && othersCanWrite(d)) continue;
    return new Executable(name, file, d, multi ? candidate : null);
  }
  return null;
}

/**
 * The local reviewer's model runs in the running jharness itself, started in a mode of its own (D-311): its real file, after its links. Never one from PATH,
 * from a setting or from inside the workspace, and none that others can change. A text says why it can't be started.
 *
 * @param binary the running jharness, or null when this process isn't one
 */
export function reviewerProgram(workspace: string, binary: string | null = P.fileName(process.execPath) === JHARNESS ? process.execPath : null,
): Executable | string {
  if (binary === null) return "JHarness runs from its source, and only the built program can run the model (./build.sh makes it)";
  const file = place(binary);
  if (file === null || !isPlainFile(file) || !isExecutable(file))
    return `${binary} isn't there any more; JHarness was updated or removed while it ran, so start it again`;
  if (P.startsWith(file, RealPath.orAbsolute(workspace))) return `${file} is in the project folder, from which JHarness starts no program of its own`;
  if (othersCanWrite(file) || othersCanWrite(P.parent(file)!)) return `others can change ${file} or its folder (chmod o-w takes that from them)`;
  return new Executable(JHARNESS, file);
}
