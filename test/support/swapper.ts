// A second process that swaps files and folders in a workspace for something else, by renames, as fast as it can.
import { linkSync, lstatSync, mkdirSync, readdirSync, renameSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** What it swaps, given the folder it keeps its things in and the workspace. Each call is one round. */
const ROUNDS: Record<string, (i: number, stage: string, ws: string) => void> = {
  /** `f` between stage/plain and stage/fifo, `d` between a folder and the FIFO. */
  fifos(i, stage, ws) {
    const t = join(stage, "t" + i), u = join(stage, "u" + i), old = join(stage, "old" + i);
    linkSync(join(stage, i % 2 === 0 ? "plain" : "fifo"), t);
    renameSync(t, join(ws, "f"));
    if (i % 2 === 0) mkdirSync(u);
    else linkSync(join(stage, "fifo"), u);
    renameSync(join(ws, "d"), old);
    renameSync(u, join(ws, "d"));
    if (i % 2 === 0) rmSync(old);
    else rmdirSync(old);
  },
  /** The folder `d` between itself and a link to stage/outside. */
  folder(_, stage, ws) {
    const held = join(stage, "held"), out = join(stage, "l");
    rmSync(out, { force: true });
    // Put back what a round that was cut off left; or drop it, when the tested program has made the folder anew: nothing would be
    // swapped any more.
    if (lstatSync(held, { throwIfNoEntry: false }) !== undefined) {
      if (lstatSync(join(ws, "d"), { throwIfNoEntry: false }) === undefined) renameSync(held, join(ws, "d"));
      else rmSync(held, { recursive: true });
    }
    symlinkSync(join(stage, "outside"), out);
    renameSync(join(ws, "d"), held);
    renameSync(out, join(ws, "d"));
    renameSync(join(ws, "d"), out);
    renameSync(held, join(ws, "d"));
    rmSync(out);
  },
  /** The file `d/f` between a plain file and a link to stage/outside/f. */
  file(i, stage, ws) {
    const t = join(stage, "t");
    rmSync(t, { force: true });
    if (i % 2 === 0) symlinkSync(join(stage, "outside/f"), t);
    else writeFileSync(t, "plain");
    renameSync(t, join(ws, "d/f"));
  },
  /** The same, with a second name of stage/outside/f instead of a link. */
  names(i, stage, ws) {
    const t = join(stage, "t");
    rmSync(t, { force: true });
    if (i % 2 === 0) linkSync(join(stage, "outside/f"), t);
    else writeFileSync(t, "plain");
    renameSync(t, join(ws, "d/f"));
  },
  /** The folder and the file, in turns. */
  both(i, stage, ws) { ROUNDS[i % 4 < 2 ? "file" : "folder"]!(i, stage, ws); },
  /** Every temporary file in `d` for a link to stage/outside/f. */
  temporaries(_, stage, ws) {
    for (const n of readdirSync(join(ws, "d"))) if (n.startsWith(".jh-")) {
      const t = join(stage, "t");
      rmSync(t, { force: true });
      symlinkSync(join(stage, "outside/f"), t);
      renameSync(t, join(ws, "d", n));
    }
  },
};

/** Starts one; it has made its first round when this is done, and is gone when it is disposed of. */
export async function swapper(what: string, stage: string, ws: string): Promise<AsyncDisposable> {
  const child = Bun.spawn([process.execPath, import.meta.path, what, stage, ws], { env: {}, stdout: "pipe", stderr: "inherit" }), reader = child.stdout.getReader();
  const { value } = await reader.read();
  if (value === undefined) throw new Error("the swapper ended");
  return { async [Symbol.asyncDispose]() { child.kill("SIGKILL"); await child.exited; } };
}

if (import.meta.main) {
  const [what = "", stage = "", ws = ""] = process.argv.slice(2);
  for (let i = 0; ; i++) {
    // Raced with the tested program, which writes and deletes there too; the next round swaps again.
    try { ROUNDS[what]!(i, stage, ws); } catch { /* go on */ }
    if (i === 0) process.stdout.write("going\n");
    // The test may end without ending this one.
    if (i % 1000 === 0 && process.ppid === 1) break;
  }
}
