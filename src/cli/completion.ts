// What Tab offers (specs 024, 041, 072, 089, 095): the commands, then what each takes next, from the session as it is.
import { DIFFS, EVENT_LEVELS, THEMES } from "../config/uisettings.ts";
import { extensionNames, KINDS as EXTENSIONS } from "../agent/extensionlist.ts";
import { instructionRules } from "../agent/hookdraft.ts";
import type { Session } from "../agent/session.ts";
import type { SubagentInfo } from "../agent/sessionparts.ts";
import * as Themes from "../config/themes.ts";
import { asText, at } from "../net/jsonfields.ts";
import { line as ruleLine } from "../net/networkrules.ts";
import { ALIASES, COMMANDS } from "./helptext.ts";
import { folders } from "./mountchoices.ts";
import type { Candidate, Words } from "./words.ts";

/** Commands that take a path, in which Tab writes a backslash before a space. */
export const SHELL_LIKE = ["/mount", "/unmount"];
export const unescaped = (arg: string): string => arg.replace(/\\([^])/g, "$1");
export const MODES = ["ask", "accept-edits", "plan", "auto"], TODO_ACTIONS = ["add", "done", "remove"];
/** What only the terminal knows. */
export interface Here {
  readonly session: Session | null;
  /** Whether a question of the main agent's is held. */
  readonly mainHeld: boolean;
  /** The kept code blocks' numbers, newest first. */
  readonly blocks: readonly number[];
}

export async function complete({ word, words, index }: Words, here: Here): Promise<Candidate[]> {
  const { session: s } = here, plain = (all: readonly string[], complete = true): Candidate[] => all.map((value,
    place) => ({ value, complete, ...complete && { place } }));
  if (word.startsWith("@")) return s === null ? [] : (await s.completeMention(word)).map(value => ({ value,
    complete: !value.endsWith("/"), typed: /\s/.test(value) && !value.includes('"') && !value.endsWith("/") ? `@"${value.slice(1)}"` : value }));
  if (index > 0) {
    const cmd = ALIASES.get(words[0]!) ?? words[0]!;
    // Folders are left open, so that Tab goes on into the one chosen.
    if (cmd === "/mount" && index === 1 && s !== null) return plain(await folders(word, s.workspace, s.home), false);
    return plain(await argChoices(cmd, words.slice(1, index), here));
  }
  if (!word.startsWith("/")) return [];
  const all = (kind: string, names: Iterable<readonly [string, string]>): Candidate[] => [...names].map(([n, description]) => ({ value: kind + n, description,
    complete: true }));
  const out = all("", COMMANDS);
  if (s === null) return out;
  out.push(...all("/c-", [...(await s.commands()).commands.values()].map(c => [c.name, c.description] as const)), ...all("/a-", await s.customAgents()),
    ...all("/s-", [...(await s.skills.read()).found.values()].map(k => [k.name, k.description] as const)));
  return out;
}

/** The choices for a command's next argument, in order, after those in `before`. */
export async function argChoices(cmd: string, before: readonly string[], here: Partial<Here>): Promise<string[]> {
  const { session: s = null, mainHeld = false, blocks = [] } = here, n = before.length, first = before[0] ?? "",
    agents = (): string[] => s === null ? [] : subagentChoices(s.subagents?.list() ?? []);
  const once = (...all: readonly string[]): string[] => n === 0 ? [...all] : [];
  switch (cmd) {
    case "/events": return once(...EVENT_LEVELS);
    case "/diffs": return once(...DIFFS);
    case "/theme": return n > 0 ? [] : s === null ? [...THEMES] : Themes.list(s.home).themes.map(t => t.name);
    case "/model": return s === null ? [] : once(...s.models.all.keys());
    case "/agents": return once(...new Set([...agents(), ...AGENT_GROUPS.filter(g => s?.subagents?.list().some(a => groupOf(a) === g))]));
    case "/follow": return once("main", ...agents(), "all");
    case "/switch": return once("main", ...agents());
    case "/stop": return once(...agents(), "all");
    case "/answer": return n > 0 || s === null ? [] : [...mainHeld ? ["main"] : [], ...offered(s.subagents?.list() ?? [], s.held())];
    case "/close": {
      const all = s?.subagents?.list() ?? [], names = subagentChoices(all);
      return once(...names.filter((_, i) => openLabel(all[i]!) === "idle"), "idle");
    }
    case "/copy": return once("code", ...blocks.map(String));
    case "/mode": return once(...MODES);
    case "/checks": case "/lsp": case "/reviewer": return once("off", "on");
    case "/processes": return n === 0 ? ["stop"] : n === 1 && first === "stop" && s !== null ? [...s.processes.filter(p => p.process.alive).map(p => p.id),
      "all"] : [];
    case "/plugins": {
      const all = s?.plugins?.list() ?? [], names = all.map(p => p.name);
      if (s === null || n > 1) return [];
      if (n === 0) return [...names, "off", "on", "reload"];
      return first === "off" || first === "on" ? names : (all.find(p => p.name === first)?.actions ?? []).map(a => asText(at(a, "id")));
    }
    case "/todos": return n === 0 ? ["main", ...agents(), ...TODO_ACTIONS] : n === 1 && !TODO_ACTIONS.includes(first) ? TODO_ACTIONS : [];
    case "/unmount": return n > 0 || s === null ? [] : (await s.mounts.list()).map(m => m.path);
    case "/extensions": return n === 0 ? [...EXTENSIONS_IN_ORDER, "reload"] : n === 1 && s !== null && (EXTENSIONS as readonly string[]).includes(first) ?
      extensionNames(s, first) : [];
    case "/hook-from-rule": {
      if (s === null || n > 1) return [];
      const numbers = (await instructionRules(s)).map((_, i) => String(i + 1));
      return n === 0 ? [...numbers, "--project"] : first === "--project" ? numbers : /^[0-9]+$/.test(first) ? ["--project"] : [];
    }
    case "/rewind": return n === 0 ? s?.loop.turns.map(String) ?? [] : n === 1 ? ["--force"] : [];
    case "/network":
      if (n === 0) return ["allow", "deny", "remove", "reload"];
      if (first === "remove" && n === 1) return ruleTargets(s);
      return ["allow", "deny", "remove"].includes(first) && n === 2 && !before.includes("--project") ? ["--project"] : [];
    default: return s === null || n > 0 || !cmd.startsWith("/c-") ? [] : [...(await s.commands()).commands.get(cmd.slice(3))?.args ?? []];
  }
}
export const EXTENSIONS_IN_ORDER = ["agents", "commands", "functions", "skills", "hooks", "plugins", "mcp", "git"];
/** What both rules files name, for /network remove. */
function ruleTargets(s: Session | null): string[] {
  if (s === null) return [];
  const { general, project } = s.proxy.rules;
  return [...new Set([general, project].flatMap(f => f.rules.map(r => ruleLine(r).split(" ")[1]!)))];
}

// ---- Subagents by name

/** Spec 094: a subagent goes by its custom agent's name when no other ran as it, else by sub-N; every sub-N is taken when it is typed. */
export function subagentChoices(all: readonly SubagentInfo[]): string[] {
  return all.map(a => ownName(a.customAgent) && all.filter(b => b.customAgent === a.customAgent).length === 1 ? a.customAgent : a.name);
}
/** The names Tab offers for some of them. */
export function offered(all: readonly SubagentInfo[], names: readonly string[]): string[] {
  const choices = subagentChoices(all);
  return names.map(n => choices[all.findIndex(a => a.name === n)] ?? n);
}
/** Spec 263: the groups that /agents lists alone, as the filter in the browser's menu; what isn't active or done failed, also one that was stopped. */
export const AGENT_GROUPS = ["active", "done", "failed"] as const;
export const groupOf = (a: SubagentInfo): typeof AGENT_GROUPS[number] => a.status === "running" || a.status === "waiting" ? "active" : a.status === "done" ? "done" : "failed";
export const ownName = (agent: string): boolean => !["default", "main", "all"].includes(agent) && !/^sub-[0-9]+$/.test(agent);
/**
 * Spec 072: the subagent that a name means: a custom agent's is the one that runs as it, else the last that did. With several running it says which they are,
 * and gives null.
 */
export function subagentFor(all: readonly SubagentInfo[], name: string, say: (line: string) => void): string | null {
  if (name === "" || !ownName(name)) return name;
  const as = all.filter(a => a.customAgent === name), now = as.filter(a => a.status === "running" || a.status === "waiting");
  if (now.length > 1) { say(`${name} is running as ${now.map(a => a.name).join(" and ")}; name one of them.`); return null; }
  return now[0]?.name ?? as.at(-1)?.name ?? name;
}
/** Spec 148: idle for a finished one that is still open, closed once it isn't, nothing while it runs. */
export const openLabel = (a: SubagentInfo): string => a.status === "running" || a.status === "waiting" ? "" : a.open ? "idle" : "closed";
