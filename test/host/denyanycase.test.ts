// Spec 256 (D-317): a name that differs from a deny glob only in case is hidden on Linux too, in every call, both searches, git's output and for processes.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import * as Folders from "../../src/agent/folderinstructions.ts";
import * as Instructions from "../../src/agent/instructionfiles.ts";
import * as Mentions from "../../src/agent/mentions.ts";
import * as Timeouts from "../../src/config/timeouts.ts";
import { search as makeSearch } from "../../src/process/search.ts";
import { WalkSearch } from "../../src/process/walksearch.ts";
import { text } from "../support/files.ts";
import { Fixture } from "../support/fixture.ts";
import { sh } from "../support/git.ts";
import { LinkedFiles } from "../../src/security/linkedfiles.ts";
import { FilePolicy } from "../../src/security/filepolicy.ts";
import { Workspace } from "../../src/security/workspace.ts";
import { cleanUp, dir, file, link, temp } from "../support/help.ts";
import { output, policyOf, sandbox } from "../support/sandbox.ts";

setDefaultTimeout(60_000);
const SECRET = "MARKER-SECRET", DENY = ["secrets", "/conf/*.yml", "*.p12", "docs/agents.md"];
/** By the built-in list, the user's globs and the project's (*.p12). */
const HIDDEN = [".Env", "app/Server.KEY", "app/Secrets/in/a.txt", "Conf/Db.YML", "app/My.P12"], NAMES = /server\.key|secrets|db\.yml|my\.p12|\.env/i;
/** A path glob counts from the top, the build folder's name as it is written. */
const SHOWN = ["app/conf/db.yml", "app/keyring.txt", "target/Built.KEY"];
let fx: Fixture, mount: string;
const plant = (n: number): void => {
  for (const f of HIDDEN) fx.write(f, `${SECRET} ${n}\n`);
  for (const f of SHOWN) fx.write(f, `VISIBLE MARKER ${n}\n`);
};
const commit = (n: number): void => {
  plant(n);
  sh(fx.root, "add", "-A", "-f");
  sh(fx.root, "commit", "-q", "--no-verify", "-m", "commit " + n);
};
beforeEach(async () => {
  mount = dir(temp(), "mount");
  for (const f of HIDDEN) file(join(mount, f), SECRET + "\n");
  file(mount + "/sub/open.txt", "VISIBLE MARKER\n");
  fx = await Fixture.create({ policy: { deny: DENY, projectDeny: ["*.p12"], mounts: [mount] } });
  mount = fx.files.mounts[0]!;
});
afterEach(() => { fx.close(); cleanUp(); });

test("every call that names one is refused, in the workspace and in a mount, and nothing changes", async () => {
  commit(1);
  for (const r of await fx.each([...HIDDEN.flatMap(p => [`api.readFile('${p}')`, `api.stat('${p}')`, `api.writeFile('${p}', 'x')`, `api.editFile('${p}', 'MARKER', 'X')`,
    `api.deleteFile('${p}')`, `api.moveFile('${p}', 'stolen.txt')`, `api.git({op: 'add', paths: ['${p}']})`, `api.readFile('${mount}/${p}')`]),
  "api.writeFile('SECRETS/new.txt', 'x')", "api.writeFile('.ENV.local', 'x')", "api.listFiles({path: 'app/Secrets'})"])) expect(r.error, `${r.js} gave ${r.value}`).toContain("is on the deny list");
  expect(await fx.fails("api.deleteFolder('app')")).toContain("something hidden from the agent");
  for (const f of HIDDEN) expect(text(fx.path(f)), f).toBe(SECRET + " 1\n");
  for (const f of SHOWN) expect(await fx.ok(`api.readFile('${f}')`), f).toContain("VISIBLE");
});

test("listings and both searches leave them out", async () => {
  plant(1);
  const { ws, files } = fx, mounts = (): string[] => files.mounts, hides = { places: () => files.hiddenPlaces(), hidden: (p: string) => files.hidden(p) };
  for (const search of [makeSearch(ws, fx.runner, Timeouts.DEFAULTS, files.denyList, mounts, hides), new WalkSearch(ws, Timeouts.DEFAULTS.rg, files.denyList, mounts, hides)]) {
    const s = fx.services(undefined, { search });
    for (const at of ["", `, path: '${mount}'`]) for (const r of await fx.each([`JSON.stringify(api.grep({pattern: 'MARKER'${at}}))`, `JSON.stringify(api.listFiles({glob: '**/*'${at}}))`,
      `JSON.stringify(api.listFiles({glob: '*.{KEY,P12,YML,txt,yml}'${at}}))`], s)) {
      expect(r.value, search.engine + r.js).toContain(at === "" ? "app/keyring.txt" : "sub/open.txt");
      expect((r.value ?? r.error!).replaceAll("app/conf/db.yml", "").replaceAll("target/Built.KEY", ""), search.engine + r.js).not.toMatch(NAMES);
      expect(r.value, search.engine + r.js).not.toContain(SECRET);
    }
  }
});

test("git shows no tracked one, and add of a folder leaves them out and counts them", async () => {
  commit(1);
  commit(2);
  plant(3);
  for (const r of await fx.each(["{op: 'status'}", "{op: 'diff'}", "{op: 'diff', stat: true}", "{op: 'show', rev: 'HEAD'}", "{op: 'show', rev: 'HEAD', stat: true}", "{op: 'diff', rev: 'HEAD~1..HEAD'}"]
    .map(q => `JSON.stringify(api.git(${q}))`))) {
    expect(r.value, r.js).toContain("app/keyring.txt");
    expect(r.value, r.js).not.toContain(SECRET);
    expect(r.value!.replaceAll("app/conf/db.yml", ""), r.js).not.toMatch(NAMES);
  }
  expect(await fx.fails("api.git({op: 'show', rev: 'HEAD:.Env'})")).toContain("which the file policy hides");
  expect(await fx.ok("JSON.stringify(api.git({op: 'add', paths: ['app']}))")).toContain("3 files hidden");
  expect(sh(fx.root, "diff", "--cached", "--name-only").trim().split("\n")).toEqual(["app/conf/db.yml", "app/keyring.txt"]);
});

test("mentions and instruction files leave them out", async () => {
  plant(1);
  fx.write("Docs/AGENTS.md", SECRET + "\n");
  fx.write("app/AGENTS.md", "VISIBLE\n");
  const said = (await Mentions.attach("look at @.Env @app/Server.KEY @app/keyring.txt", fx.files, 10_000)).text;
  expect(said).not.toContain(SECRET);
  expect(said).toContain("VISIBLE MARKER 1");
  expect((await Mentions.complete("@app/", fx.files)).join(" ")).not.toMatch(/key\b|secrets|p12/i);
  const read = await Instructions.read(fx.files, ["Docs/AGENTS.md", "app/AGENTS.md"]);
  expect(JSON.stringify(read)).toContain("VISIBLE");
  expect(JSON.stringify(read)).not.toContain(SECRET);
  const f = new Folders.FolderInstructions(fx.files, true);
  f.register("main", () => ["AGENTS.md"]);
  for (const at of ["Docs", "app"]) f.touched("main", at);
  const taken = JSON.stringify(await f.take("main"));
  expect(taken).toContain("VISIBLE");
  expect(taken).not.toContain(SECRET);
});

test("processes don't see them", async () => {
  plant(1);
  const box = await sandbox(policyOf({ ws: fx.root, childTmp: join(fx.tmp, "child-tmp"), home: fx.home }, DENY));
  const said = await output(box, `cat ${[...HIDDEN, ...SHOWN].join(" ")} 2>/dev/null; echo end`);
  expect(said).not.toContain(SECRET);
  expect(said.match(/VISIBLE/g)).toHaveLength(SHOWN.length);
});

/** Whether a call and a process read `path` in a workspace with these files and links. */
async function reads(deny: readonly string[], path: string, files: readonly string[], links: Readonly<Record<string, string>> = {}): Promise<{ call: boolean; process: boolean }> {
  const tmp = temp(), ws = dir(tmp, "ws"), home = dir(tmp, "home"), linked = new LinkedFiles();
  dir(home, ".jharness");
  for (const f of files) file(join(ws, f), `TEXT ${f}\n`);
  for (const [at, to] of Object.entries(links)) { dir(ws, at.slice(0, at.lastIndexOf("/"))); link(join(ws, at), to); }
  const box = await sandbox(policyOf({ ws, childTmp: dir(tmp, "child-tmp"), home }, deny, { linked })), said = await output(box, `cat '${path}' 2>/dev/null; true`);
  const policy = new FilePolicy(new Workspace(ws), { deny, home, linked });
  let call = true;
  try { policy.read(path); }
  catch { call = false; }
  expect(policy.hidden(path), `${deny} ${path}`).toBe(!call);
  return { call, process: said.includes("TEXT") };
}
const NOBODY = { call: false, process: false }, BOTH = { call: true, process: true };

// Without case a class that leaves letters out leaves out both cases of them, so it would hide less than the glob says.
test("a class that leaves letters out hides what it hides with case kept too", async () => {
  // The process's own script, script-1.sh, has to stay open.
  for (const [glob, hidden, shown] of [["[!a-z]*", "PROD-TOKENS.txt", "prod.txt"], ["conf/[!d]*.json", "conf/Deploy.json", "conf/deploy.json"], ["*.[!ms]*", "notes.MD", null], ["[!A-Zs]*", "notes.txt", "NOTES.md"]] as const) {
    expect(await reads([glob], hidden, [hidden]), glob).toEqual(NOBODY);
    if (shown !== null) expect(await reads([glob], shown, [shown]), glob).toEqual(BOTH);
  }
});
test("a denied link in a folder that only another case of the glob names still hides its target", async () => {
  for (const [deny, at] of [[["vault"], "Vault/vault"], [["secrets"], "Secrets/secrets"], [["*.key"], "Old.KEY/prod.key"], [[], "Id_rsa_old/id_rsa"], [["vault"], "Vault/deep/vault"]] as const)
    expect(await reads(deny, "config/prod.txt", ["config/prod.txt"], { [at]: at.includes("deep") ? "../../config/prod.txt" : "../config/prod.txt" }), at).toEqual(NOBODY);
  // One that leads to a folder above that one hides it all, as before; not one in a folder that the glob names as it is written.
  expect(await reads(["vault"], "a/open.txt", ["a/open.txt"], { "a/Vault/vault": ".." })).toEqual(NOBODY);
  expect(await reads(["vault"], "a/open.txt", ["a/open.txt"], { "a/Vault/prod.key": ".." })).toEqual(NOBODY);
  // Nor one that no glob names as it is written.
  expect(await reads([], "a/open.txt", ["a/open.txt"], { "a/.ENV/Prod.PEM": ".." })).toEqual(BOTH);
  expect(await reads(["vault", "*.key"], "a/open.txt", ["a/open.txt"], { "a/vault/x.key": ".." })).toEqual(BOTH);
  // A link that is denied only because its folder is hides nothing (D-255), in any case.
  for (const at of ["Vault/x", "vault/x", "VAULT/deep/vault2"]) expect(await reads(["vault/**"], "config/prod.txt", ["config/prod.txt"], { [at]: (at.includes("deep") ? "../" : "") + "../config/prod.txt" }), at).toEqual(BOTH);
});
