import { join } from "node:path";
import { run, type Program } from "../../src/cli/program.ts";
import { Kept } from "../../src/cli/output.ts";
import { parse, write, type Fields } from "../../src/events/json.ts";
import { read } from "../../src/events/sessionlog.ts";
import { userHomeForTests } from "../../src/process/hostpaths.ts";
import { TEST_ENGINE } from "../agent/opened.ts";
import { dir, file, temp } from "../support/help.ts";
import { readdirSync } from "node:fs";

/** A home and a workspace with a.txt, and the program run in them as from the command line. */
export class Cli {
  readonly tmp = temp();
  readonly home = dir(this.tmp, "home");
  readonly ws = dir(this.tmp, "ws");
  out = "";
  err = "";
  constructor() { file(join(this.ws, "a.txt"), "hello file"); }
  /** A recording of these replies. */
  replay(...replies: readonly (string | Fields)[]): string {
    return file(join(this.tmp, `r-${++this.#files}.jsonl`), replies.map(r => write(typeof r === "string" ? { reply: r } : r) + "\n").join(""));
  }
  #files = 0;
  settings(v: unknown): void { file(join(this.home, ".jharness/settings.json"), typeof v === "string" ? v : write(v)); }
  /** Runs it with these arguments alone; `out` and `err` hold what it wrote. */
  async bare(args: readonly string[], p: Partial<Program> = {}): Promise<number> {
    const out = new Kept(), err = new Kept(), { session, ...more } = p;
    // The home comes from the user database, whatever $HOME says: a run that names none gets this one, never the user's own.
    const named = args.some(a => a === "--home" || a.startsWith("--home="));
    if (!named) userHomeForTests(this.home);
    let code: number;
    try { code = await run(args, { out, err, color: false, ...more, session: { engine: TEST_ENGINE, ...session } }); }
    finally { if (!named) userHomeForTests(null); }
    [this.out, this.err] = [out.text, err.text];
    return code;
  }
  /** The same in this home and workspace. */
  run(...args: string[]): Promise<number> { return this.bare(["--home", this.home, "--cwd", this.ws, ...args]); }
  /** The last line of the output, which is the result object. */
  get result(): Fields & { usage: Fields; denied: Fields[]; filesChanged: string[] } { return parse(this.out.trim().split("\n").at(-1)!) as never; }
  /** The events in every session's log. */
  logged(type?: string): Fields[] {
    const at = join(this.home, ".jharness/sessions");
    return (readdirSync(at, { recursive: true }) as string[]).filter(f => f.endsWith(".jsonl") && !f.endsWith(".bodies.jsonl")).sort()
      .flatMap(f => read(join(at, f)) as Fields[]).filter(e => type === undefined || e["type"] === type);
  }
}
