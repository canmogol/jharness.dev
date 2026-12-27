// Mistakes put into this side on purpose, to show that the comparison finds them.
import * as fs from "node:fs";
import { join } from "node:path";
import { copyPrograms } from "./program.ts";

const root = join(import.meta.dir, "../..");
const PLANTS: Record<string, [file: string, from: string, to: string]> = {
  word: ["cli/editbuffer.ts", "*?_-.[]~=", "*?_-./[]~="],
  width: ["cli/width.ts", "within(cp, two) ? 2 : 1", "within(cp, two) ? 1 : 1"],
  margin: ["cli/display.ts", "(r.width < columns ? CLEAR_LINE : \"\")", "CLEAR_LINE"],
  undo: ["cli/editbuffer.ts", "UNDO_CHARS = 1000", "UNDO_CHARS = 10"],
  // For the whole program.
  words: ["cli/commands.ts", "say(`Unknown command", "say(`No command"],
  color: ["cli/commandstyle.ts", 's.heading(label) + " "', 's.step(label) + " "'],
  empty: ["cli/display.ts", "    let out = SAVE + \"\\x1b[r\" + RESTORE;", "    let out = SAVE + \"\\x1b[r\\x1b[2J\" + RESTORE;"],
  above: ["cli/tui.ts", "this.#out.ruleBeforeNext(this.#rule());\n      if (!t", ";\n      if (!t"],
};
export async function planted(out: string): Promise<{ plant: string; program(): Promise<string>; load(module: string): Promise<Record<string, unknown>> }> {
  const plant = process.env["PLANT"] ?? "";
  let base = join(root, "src/cli");
  // That one is in a case, not in the program (see compare.ts).
  if (plant !== "" && plant !== "address") {
    const [file, from, to] = PLANTS[plant]!, at = join(fs.realpathSync(out), "planted");
    fs.rmSync(at, { recursive: true, force: true });
    for (const d of ["src", "assets", "examples", "package.json"]) fs.cpSync(join(root, d), join(at, d), { recursive: true });
    const f = join(at, "src", file), text = fs.readFileSync(f, "utf8");
    if (text.split(from).length !== 2) throw new Error(`plant ${plant}: "${from}" is in ${file} ${text.split(from).length - 1} times`);
    fs.writeFileSync(f, text.replace(from, () => to));
    base = join(at, "src/cli");
  }
  /** The built program, with the plant if there is one. */
  const program = async (): Promise<string> => {
    const built = join(root, "bin/here");
    if (plant === "") return join(built, "jharness");
    const at = join(fs.realpathSync(out), "planted"), bin = join(at, "bin");
    fs.mkdirSync(bin, { recursive: true });
    copyPrograms(built, bin);
    const p = Bun.spawnSync([process.execPath, "build", "--compile", "--no-compile-autoload-dotenv", "--no-compile-autoload-bunfig", "--outfile",
      join(bin, "jharness"), join(at, "src/cli/main.ts")]);
    if (p.exitCode !== 0) throw new Error(p.stderr.toString());
    return join(bin, "jharness");
  };
  return { plant, program, load: async m => await import(join(base, m + ".ts")) as Record<string, unknown> };
}
