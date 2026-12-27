// What /extensions shows (spec 081): the rows of each kind, and one extension whole.
import { ConfigError } from "../config/check.ts";
import { forges as allForges } from "../net/forges.ts";
import { asText, at } from "../process/serverjson.ts";
import type { Exact } from "../events/json.ts";
import { read as readUri } from "../config/uri.ts";
import { FILES as AGENT_FILES, find, loads, notListed, read, readAll } from "./agentdefinition.ts";
import { allErrors } from "./denieddefinitions.ts";
import { look, open, shown, text, type Kind, type Scope } from "./extensionfiles.ts";
import { call, path as functionPath } from "./functionlibrary.ts";
import { capital } from "./javatext.ts";
import { path as pluginPath } from "./pluginlibrary.ts";
import type { Session } from "./session.ts";
import { FILES as SKILL_FILES, path as skillPath } from "./skilllibrary.ts";

/** A row is name, description and where; for agents name, description, model and where. `errors` says what didn't load. */
export interface Extensions { readonly rows: readonly (readonly string[])[]; readonly errors: readonly string[] }
/** One file, shown whole, and the language of its code block. */
export interface ExtensionFile { readonly name: string; readonly lang: string; readonly text: string }
export interface ExtensionDetail {
  /** The signature for a function. */
  readonly title: string;
  readonly description: string;
  readonly path: string;
  readonly files: readonly ExtensionFile[];
  /** An MCP server's tools: name and description. */
  readonly tools: readonly (readonly [string, string])[];
}
export const KINDS = ["agents", "commands", "functions", "skills", "plugins", "hooks", "mcp", "git"] as const;
const lines = (errors: Iterable<readonly [string, string]>): string[] => [...errors].map(([f, e]) => `${f}: ${e}`);
const toolNames = (tools: readonly Exact[]): string => tools.map(t => asText(at(t, "name"))).join(", ");
const LANG: Readonly<Record<string, string>> = { json: "json", js: "js", md: "markdown" };

export async function extensions(s: Session, kind: string): Promise<Extensions> {
  const { home, workspace, trusted, profile } = s;
  switch (kind) {
    case "agents": {
      const current = s.agent?.name ?? null, inherited = profile === null ? "the session's" : `the session's (${profile})`, errors: string[] = [];
      const rows = [["default", "the built-in agent", profile ?? "the session's", current === null ? "built in, running now" : "built in"]];
      const all = await find(home, workspace, trusted, s.definitionDeny), definitions = await readAll(all.filter(loads));
      for (const f of all) {
        const d = loads(f) ? definitions.shift()! : null;
        if (f.ignored) errors.push(`${f.name} (project): ignored, the project isn't trusted`);
        else if (d === null) errors.push(`${f.name} (${f.source}): ${f.denied}`);
        else if (d instanceof ConfigError) errors.push(`${f.name} (${f.source}): ${d.message}`);
        // Spec 088: the model each one runs on.
        else rows.push([d.name, d.description, d.model ?? inherited, f.source + (d.name === current ? ", running now" : "")]);
      }
      return { rows, errors: [...errors, ...lines(await notListed(home, workspace, trusted))] };
    }
    case "commands": {
      const { commands, errors, denied } = await s.commands();
      return { rows: [...commands.values()].map(c => ["/c-" + c.name, c.description || `(${c.kind})`, c.source]),
        errors: lines(allErrors({ errors, denied })) };
    }
    case "functions": {
      const all = await s.functions.read();
      return { rows: [...all.found.values()].map(f => [call(f), f.description, functionPath(f)]), errors: lines(allErrors(all)) };
    }
    case "skills": {
      const all = await s.skills.read();
      return { rows: [...all.found.values()].map(k => ["/s-" + k.name, k.description, skillPath(k)]), errors: lines(allErrors(all)) };
    }
    case "plugins": return { rows: s.plugins?.list().map(p => [p.name, p.description, p.scope]) ?? [],
      errors: [...lines(s.plugins?.errors ?? []), ...s.pluginsOff === null ? [] : [capital(s.pluginsOff) + "."]] };
    case "hooks": return { rows: s.hooks.hooks.map(h => [h.name, h.functions.join(", "), h.source]), errors: lines(s.hooks.errors) };
    case "mcp": {
      const all = [...s.mcp.servers.values()];
      return { rows: all.filter(x => x.error === null).map(x => [x.name, toolNames(x.tools), x.kind]),
        errors: all.filter(x => x.error !== null).map(x => `${x.name}: unavailable: ${x.error}`) };
    }
    case "git": {
      // Spec 134: the keys and the secrets' names, never a token. Spec 172: and where the host's pull requests go, when it has an adapter.
      const forges = allForges(s.settings.git.hosts);
      return { errors: [], rows: [...s.settings.git.credentials].sort(([a], [b]) => a < b ? -1 : 1).map(([key, secret]) => {
        const host = key.split("/", 1)[0]!, f = forges.get(host), api = f && readUri(f.api({ host, path: ["o", "r"] }));
        return [key, secret, `git: https://${key}/…${api ? `; ${f.noun}s: ${api.authority}${api.path}` : ""}`];
      }) };
    }
    default: throw new Error("no extension kind " + kind);
  }
}

/** The names that /extensions KIND NAME takes, for Tab. */
export async function extensionNames(s: Session, kind: string): Promise<string[]> {
  const names = async (): Promise<Iterable<string>> => {
    switch (kind) {
      case "agents": return (await find(s.home, s.workspace, s.trusted, s.definitionDeny)).filter(loads).map(f => f.name);
      case "commands": return (await s.commands()).commands.keys();
      case "functions": return (await s.functions.read()).found.keys();
      case "skills": return (await s.skills.read()).found.keys();
      case "hooks": return s.hooks.hooks.map(h => h.name);
      case "plugins": return s.plugins?.list().map(p => p.name) ?? [];
      case "mcp": return s.mcp.servers.keys();
      default: return [];
    }
  };
  return [...await names()].sort();
}

/** One extension, or null when there is none with that name. */
export async function extension(s: Session, kind: string, name: string): Promise<ExtensionDetail | null> {
  const short = (prefix: string): string => name.replace(new RegExp(`^/?${prefix}-`), ""), base = (scope: Scope): string => scope === "user" ?
    s.home : s.workspace;
  const detail = (title: string, description: string, path: string, files: readonly ExtensionFile[], tools: ExtensionDetail["tools"] = []): ExtensionDetail =>
    ({ title, description, path, files, tools });
  switch (kind) {
    case "functions": {
      const f = (await s.functions.read()).found.get(name.replace(/^fn\./, "").replace(/(?<=.)\(.*$/s, ""));
      return f ? detail(call(f), f.description, functionPath(f), [{ name: f.name + ".js", lang: "js", text: f.code }]) : null;
    }
    case "commands": {
      const c = (await s.commands()).commands.get(short("c"));
      return c ? detail("/c-" + c.name, c.description || `(${c.kind})`, shown(c.source, "commands") + c.file,
        filesIn(base(c.source), c.source, "commands", null, [c.file], c.kind)) : null;
    }
    case "agents": {
      const f = (await find(s.home, s.workspace, s.trusted, s.definitionDeny)).find(f => f.name === name && loads(f));
      if (f === undefined) return null;
      let description: string;
      try { ({ description } = read(f)); }
      catch (e) { if (!(e instanceof ConfigError)) throw e; description = "invalid: " + e.message; }
      return detail(f.name, description, `${shown(f.source, "agents")}${f.name}/`, filesIn(base(f.source), f.source, "agents", f.name, AGENT_FILES));
    }
    case "skills": {
      const k = (await s.skills.read()).found.get(short("s"));
      return k ? detail("/s-" + k.name, k.description, skillPath(k), filesIn(base(k.scope), k.scope, "skills", k.name, SKILL_FILES)) : null;
    }
    case "hooks": {
      const h = s.hooks.hooks.find(h => h.name === name);
      return h ? detail(h.name, "runs on " + h.functions.join(", "), h.shown, [{ name: h.name + ".js", lang: "js", text: h.code }]) : null;
    }
    case "plugins": {
      const p = s.plugins?.list().find(p => p.name === name);
      if (p === undefined) return null;
      const scope = p.scope === "user" ? "user" : "project";
      return detail(name, p.description, pluginPath({ scope, name }), filesIn(base(scope), scope, "plugins", name, ["plugin.json", "plugin.js"]));
    }
    case "mcp": {
      const x = s.mcp.servers.get(name);
      return x ? detail(x.name, x.error === null ? x.kind + " server" : "unavailable: " + x.error, "mcp in ~/.jharness/settings.json", [],
        x.tools.map(t => [asText(at(t, "name")), asText(at(t, "description"))])) : null;
    }
    default: return null;
  }
}
/** The files among `names` that are there, in a kind's folder or in the entry `of` it; opened as they are when they load, so never through a project's link. */
function filesIn(base: string, scope: Scope, kind: Kind, of: string | null, names: readonly string[], lang?: string): ExtensionFile[] {
  try {
    using dir = open(scope, base, kind, true), own = of === null ? null : dir?.folder(of) ?? null, from = of === null ? dir : own;
    if (from === null) return [];
    return names.flatMap(name => {
      if (!look(from, name)?.isFile) return [];
      let shownText: string;
      try { shownText = text(from, name, 1 << 20, { irregular: "not a regular file", large: "too large to show" }); }
      catch (e) { shownText = `(can't be read: ${(e as Error).message})`; }
      return [{ name, lang: lang ?? LANG[name.slice(name.lastIndexOf(".") + 1)] ?? "", text: shownText }];
    });
  } catch { return []; }
}
