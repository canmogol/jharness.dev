// Programs that say of themselves what a bubblewrap of some distribution says: the lines of `bwrap --help` that matter here, and `bwrap --version`.
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { file, temp } from "./help.ts";

const LINE: Record<string, string> = {
  "--clearenv": "    --clearenv                   Unset all environment variables", "--ro-bind-fd": "    --ro-bind-fd FD DEST         Bind open directory or path fd read-only on DEST",
};
/** @param does what it does with other arguments than those two */
export function bubblewrap(version: string, options: readonly string[], does = "exit 0"): string {
  // More than a probe keeps when it isn't told, and options that only look like the ones in question.
  const help = ["usage: bwrap [OPTIONS...] [--] COMMAND [ARGS...]", ...Array.from({ length: 90 }, (_, i) => `    --option-${i} SRC DEST          Bind mount the host path SRC on DEST`),
    "    --unsetenv VAR               Unset an environment variable, as --clearenv does for all", "    --ro-bind SRC DEST           Not --ro-bind-fd", ...options.map(o => LINE[o]!)];
  const f = file(join(temp(), "bwrap"), `#!/bin/sh\ncase "$1" in\n--help) cat <<'EOF'\n${help.join("\n")}\nEOF\n;;\n--version) echo "bubblewrap ${version}" ;;\n*) ${does} ;;\nesac\n`);
  chmodSync(f, 0o755);
  return f;
}
export const NEW = ["--clearenv", "--ro-bind-fd"];
