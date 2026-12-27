// `jharness tools [list | show NAME | check | reset [NAME] | update [NAME]]` (specs 028, 045, 149): the tool definitions.
import { readFileSync } from "node:fs";
import { ConfigError } from "../config/check.ts";
import * as Settings from "../config/settings.ts";
import * as F from "../events/files.ts";
import * as P from "../events/paths.ts";
import { resolve } from "../process/executables.ts";
import * as Tools from "../process/tooldefinitions.ts";
import { TrustStore } from "../security/truststore.ts";
import { say, type Run, type Subcommand } from "./subcommand.ts";
import { textTable } from "./table.ts";
import { escape, text as safe } from "./terminalsafe.ts";

export const tools: Run = async c => {
  const { given: { action = "list", name }, home, workspace, out, err } = c, no = (why: string): number => { say(err, "jharness tools: " + why); return 2; };
  const usage = (): number => no("usage: jharness tools [list | show NAME | check | reset [NAME] | update [NAME]]");
  const which = name as string | undefined, notShipped = (n: string): number =>
    no(`${escape(n)} is not a shipped tool (shipped: ${Tools.DEFAULTS.join(", ")})`);
  if (Tools.seed(home).length > 0) say(out, `Wrote the shipped tools to ${escape(Tools.userFolder(home))}.`);
  switch (action) {
    case "list": return which !== undefined ? usage() : list(c);
    case "show": return which === undefined ? usage() : show(c, which, no);
    case "check": return which !== undefined ? usage() : check(c);
    case "reset":
      if (which !== undefined && !Tools.DEFAULTS.includes(which)) return notShipped(which);
      for (const n of which === undefined ? Tools.DEFAULTS : [which]) say(out, `Wrote ${escape(Tools.reset(home, n))}.`);
      return 0;
    case "update": {
      if (which !== undefined && !Tools.DEFAULTS.includes(which)) return notShipped(which);
      let failed = false;
      for (const n of which === undefined ? Tools.DEFAULTS : [which]) {
        const { file, added, replaced, error } = Tools.update(home, n), f = escape(file), ops = added.join(", ");
        if (error !== null) { failed = true; no(`${f} was not changed: ${escape(error)}`); }
        else say(out, replaced ? `Wrote the shipped ${f}${ops && ` (new: ${ops})`}; it had no changes of yours.`
          : ops === "" ? `${f} already has every shipped operation.` : `Added ${ops} to ${f}; your other changes are kept.`);
      }
      return failed ? 1 : 0;
    }
    default: return usage();
  }

  /** The folders that the user's MCP and language servers may write, as a session counts them; none when the settings are wrong, as no session would start. */
  function serverWrites(): Tools.Writes[] {
    try { const s = Settings.load(home); return Tools.serverWrites(s.mcp, s.languageServers); }
    catch (e) { if (e instanceof ConfigError) return []; throw e; }
  }
  async function load(project: boolean): Promise<Tools.ToolDefinitions> {
    return Tools.load(home, workspace, project ? await Tools.projectHashes(home, workspace) : null, serverWrites());
  }
  function trusted(): boolean { return F.isDirectory(workspace) && (TrustStore.load(home).trusted(workspace) ?? false); }

  async function list({ out }: Subcommand): Promise<number> {
    const mayUse = trusted(), t = await load(mayUse), differs: string[] = [];
    if (t.tools.size + t.errors.size === 0) say(out,
      `No tools. Add NAME.json files to ${escape(Tools.userFolder(home))}, or run jharness tools reset to write the shipped ones.`);
    else {
      const rows = [...t.tools.values()].map(d => {
        if (d.source === "user" && Tools.differsFromDefault(home, d.name)) differs.push(d.name);
        return [d.name, d.source, d.executable, resolve(d.executable, workspace) ? "ok" : "not found on PATH", [...d.operations.keys()].join(", ")];
      });
      say(out, ...textTable(["NAME", "SOURCE", "EXECUTABLE", "STATUS", "OPERATIONS"], ...rows, ...[...t.errors.keys()].map(n => [n, "", "", "broken", ""])));
    }
    if (differs.length > 0) say(out, `Differs from the shipped default: ${escape(differs.join(", "))} (jharness tools reset NAME writes it again).`);
    for (const [n, e] of t.errors) say(out, escape(`${n} is broken: ${e}`));
    if (!mayUse && (await Tools.describeProject(home, workspace)).length > 0) say(out,
      "This project defines tools in .jharness/tools/; they count once you trust the project.");
    return 0;
  }
  async function show({ out }: Subcommand, name: string, no: (why: string) => number): Promise<number> {
    const t = await load(trusted()), d = t.tools.get(name), error = t.errors.get(name);
    if (d === undefined) {
      if (!Tools.DEFAULTS.includes(name)) return no(`no tool ${escape(name)}${error === undefined ? "" : ": " + escape(error)}`);
      say(out, `# ${name} is not in use; the shipped default:`);
      print(Tools.defaultText(name));
      return 0;
    }
    const file = P.resolve(d.source === "project" ? Tools.projectFolder(workspace) : Tools.userFolder(home), name + ".json");
    say(out, "# " + escape(file));
    try { print(readFileSync(file, "utf8")); }
    catch (e) { return no(`cannot read ${escape(file)}: ${F.reason(e)}`); }
    return 0;
  }
  function print(text: string): void { out.write(safe(text)); }
  async function check({ out }: Subcommand): Promise<number> {
    const problems = [...(await load(false)).errors.values(), ...(await Tools.describeProject(home, workspace)).flatMap(p => p.error ?? [])];
    say(out, ...problems.map(escape), problems.length === 0 ? "All tool files are valid." : `${problems.length} tool file(s) have problems.`);
    return problems.length === 0 ? 0 : 1;
  }
};
