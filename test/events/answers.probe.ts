// Started by privatefile.test.ts several times at once, each as a session of its own that changes the user's files. It reads them first, as a session that opens
// does, says so, and changes them when all have.
import { mkdirSync } from "node:fs";
import { History } from "../../src/cli/history.ts";
import { setUserValue } from "../../src/config/settings.ts";
import { add, remove } from "../../src/net/ruleseditor.ts";
import { ProjectRules } from "../../src/security/projectrules.ts";
import { TrustStore } from "../../src/security/truststore.ts";

const [, , home = "", ws = "", me = ""] = process.argv, n = 15;
for (let i = 0; i < n; i++) mkdirSync(`${ws}/${me}-${i}`);
const trust = TrustStore.load(home), rules = ProjectRules.load(home, ws);
console.log("open");
for await (const _ of Bun.stdin.stream()) break;
/** A command that finds the folder taken for longer than it may hold the prompt writes nothing and says so. The user types it again; here all do so at once. */
function typed(command: () => void): void {
  for (let tries = 1; ; tries++) {
    try { command(); return; }
    catch (e) { if (tries === 50 || !String(e).includes("nothing was written")) throw e; }
  }
}
// The prompt's history, whose folders are made where they are missing.
for (let i = 0; i < 60; i++) new History(`${home}/.jharness/projects/p${i}/a/b/history`).add(`line ${me}`);
for (let i = 0; i < n; i++) {
  await trust.record(`${ws}/${me}-${i}`, true);
  await rules.add({ kind: "write", key: `${me}-${i}` });
  typed(() => { add(home + "/.jharness/network.rules", "allow", `h${i}.s${me}.org`); });
  if (i % 3 === 0) typed(() => { remove(home + "/.jharness/network.rules", `h${i}.s${me}.org`); });
}
// Each key is written once, so that one that is lost stays lost.
for (let i = 0; i < 60; i++) typed(() => { setUserValue(home, "languageServers", `s${me}-${i}`, { command: "server", files: ["*.x"] }); });
