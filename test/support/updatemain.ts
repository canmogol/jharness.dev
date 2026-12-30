// JHarness as it is, but that `jharness update` takes releases from the server and by the keys that the environment names (spec 218). scripts/update-check.sh
// builds this as a `jharness`; no release has it, as releases are built from src/cli/main.ts alone.
import { readFileSync } from "node:fs";
import { output } from "../../src/cli/output.ts";
import { run } from "../../src/cli/program.ts";
import { keysOf } from "../../src/net/release.ts";

const base = process.env["UPDATE_CHECK_BASE"]!, out = output(process.stdout), err = output(process.stderr);
const code = await run(process.argv.slice(2), { out, err, color: false, signals: true,
  subcommand: { update: { source: { base, servers: [base] }, keys: keysOf(readFileSync(process.env["UPDATE_CHECK_KEYS"]!, "utf8")) } } });
await Promise.all([out.flushed(), err.flushed()]);
process.exit(code);
