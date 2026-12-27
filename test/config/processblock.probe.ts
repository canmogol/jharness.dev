// Started by processblock.test.ts as its own process: hides its block when told to, says what it still sees, then waits.
import * as ProcessBlock from "../../src/config/processblock.ts";
import * as Environment from "../../src/events/environment.ts";

if (process.argv.includes("hide")) { ProcessBlock.hide(); ProcessBlock.hide(); }
const key = Environment.get("JH_TEST_KEY"), child = Bun.spawnSync(["/usr/bin/env"], { env: { ...Environment.all() } }).stdout.toString();
console.log(`sees ${key} ${process.argv.at(-1)}\nchild ${child.includes("JH_TEST_KEY=" + key)}`);
for await (const _ of Bun.stdin.stream()) { /* until it closes */ }
