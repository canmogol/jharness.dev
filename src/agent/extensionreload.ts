// Changing extensions while a session runs (spec 175, D-211): what differs between the disk and what runs, and /extensions reload. Plugins reload at once and
// hooks load only at the start; model profiles, MCP servers, tools and instruction files are read again when no main turn and no agent's block runs, as a
// block may be using them.
import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";
import { ConfigError } from "../config/check.ts";
import type { McpSettings } from "../config/mcpsettings.ts";
import * as ProjectFolder from "../config/projectfolder.ts";
import { userMcp } from "../config/settings.ts";
import { inSlices } from "../events/slices.ts";
import { systemText } from "../llm/modelprovider.ts";
import * as Tools from "../process/tooldefinitions.ts";
import type { ToolDefinitions, Writes } from "../process/tooldefinitions.ts";
import { TrustStore } from "../security/truststore.ts";
import { pending, type ExtensionChange } from "./extensionchange.ts";
import { entries, open, shown, text, type Scope } from "./extensionfiles.ts";
import { MAX_FILE_BYTES } from "./hookcode.ts";
import { capital, sorted } from "./javatext.ts";
import type { ModelsReloaded } from "./modelchange.ts";
import * as Plugins from "./pluginlibrary.ts";
import { instructionsEvent, type PromptParts, type Session } from "./session.ts";
import { mcpEndpoints, mcpSecrets, tellShortSecrets } from "./sessionnetwork.ts";
import { readMemory } from "./systemprompt.ts";

const change = (kind: string, name: string, scope: string, what: ExtensionChange["what"], detail = ""): ExtensionChange => ({ kind, name, scope, what,
  detail });
const USER_FILE = "~/.jharness/JHARNESS.md";

// ---- What differs

/** The kinds that `extensionChanges` looks at, in the order /extensions shows them; the others pick changes up by themselves. */
export const RELOADED_KINDS = ["plugins", "hooks", "mcp", "tools", "instructions"] as const;
export async function extensionChanges(s: Session, kind: string): Promise<ExtensionChange[]> {
  try {
    switch (kind) {
      case "plugins": return await pluginNotes(s);
      case "hooks": return await hookChanges(s);
      case "mcp": return mcpChanges(s, userMcp(s.home));
      case "tools": return (await toolChanges(s)).changes;
      case "instructions": return instructionChanges(s, await instructionsNow(s));
      default: return [];
    }
  } catch (e) {
    if (e instanceof ConfigError) return [change("mcp", "servers", "", "broken", e.message)];
    throw e;
  }
}
export const pluginChanges = async (s: Session): Promise<ExtensionChange[]> => await s.plugins?.pending() ?? [];
/** Without the broken folders that the list of errors names already with the same words. */
async function pluginNotes(s: Session): Promise<ExtensionChange[]> {
  return (await pluginChanges(s)).filter(c => c.what !== "broken" || s.plugins!.errors.get(Plugins.path({ scope: c.scope as Scope,
    name: c.name })) !== c.detail);
}
/** Hooks load only at the start (spec 034): a file added, changed or removed since is named, with the restart it needs. */
async function hookChanges(s: Session): Promise<ExtensionChange[]> {
  const disk = new Map<string, string>(), loaded = new Map(s.hooks.hooks.map(h => [h.shown, h.code])), scopes: Scope[] = ["user"];
  if (s.trusted && ProjectFolder.loads(s.home, s.workspace, "hooks")) scopes.push("project");
  for (const scope of scopes) await inSlices(hookFiles(scope, scope === "user" ? s.home : s.workspace, disk));
  const names = [...new Set([...sorted(disk).keys(), ...sorted(loaded).keys()])];
  // One that was broken at the start and still is there is told as an error already.
  return names.filter(n => !disk.has(n) || (loaded.has(n) ? loaded.get(n) !== disk.get(n) : !s.hooks.errors.has(n)))
    .map(n => change("hooks", n.slice(n.lastIndexOf("/") + 1, -3), n.startsWith("~") ? "user" : "project", "start-only"));
}
function* hookFiles(scope: Scope, base: string, into: Map<string, string>): Generator<void, void> {
  try {
    using dir = open(scope, base, "hooks");
    for (const fn of yield* entries(scope, base, "hooks", dir)) {
      yield;
      // Only what would load is opened: a link could lead to a pipe or a device.
      let code = "";
      try { code = text(dir!, fn, MAX_FILE_BYTES, { irregular: "", large: "" }); }
      catch { /* there, and different */ }
      into.set(shown(scope, "hooks") + fn, code);
    }
  } catch { /* no hooks to compare */ }
}
function mcpChanges({ mcpSettings: before }: Session, next: McpSettings): ExtensionChange[] {
  return [
    ...[...next.values()].filter(cfg => !isDeepStrictEqual(before.get(cfg.name), cfg)).map(cfg => change("mcp", cfg.name, "", before.has(cfg.name) ?
      "changed" : "added")),
    ...[...before.keys()].filter(n => !next.has(n)).map(n => change("mcp", n, "", "removed")),
  ];
}
/** The tool errors that `next` has and `now` had not. */
const newErrors = (now: ToolDefinitions, next: ToolDefinitions): ExtensionChange[] =>
  [...next.errors].filter(([n, e]) => now.errors.get(n) !== e).map(([n, e]) => change("tools", n, "", "broken", e));
/** The folders that the servers, and the background processes that still run, may write. */
const writes = (s: Session): Writes[] => [...s.serverWrites, ...s.builds.runningWrites()];
/**
 * The tools as they would load now. The project's count only when they did at the start, and only while each is the one the user confirmed (D-066); a new or
 * changed one keeps every tool as it is (`next` is null).
 */
async function toolChanges(s: Session): Promise<{ next: ToolDefinitions | null; changes: ExtensionChange[] }> {
  let confirmed: ReadonlyMap<string, string> | null = null;
  if (s.projectTools !== null) {
    const now = await Tools.projectHashes(s.home, s.workspace), later = TrustStore.load(s.home).confirmedTools(s.workspace);
    const wrong = [...now].filter(([n, hash]) => s.projectTools!.get(n) !== hash && later.get(n) !== hash);
    if (wrong.length > 0) return { next: null, changes: wrong.map(([n]) => change("tools", n, "project", "unconfirmed")) };
    confirmed = now;
  }
  const next = await Tools.load(s.home, s.workspace, confirmed, writes(s)), now = s.tools;
  return { next, changes: [
    ...[...next.tools.values()].flatMap(d => {
      const old = now.tools.get(d.name);
      return old === undefined ? change("tools", d.name, d.source, "added") : old.hash !== d.hash || old.source !== d.source ?
        change("tools", d.name, d.source, "changed") : [];
    }),
    ...newErrors(now, next),
    ...[...now.tools.values()].filter(d => !next.tools.has(d.name) && !next.errors.has(d.name)).map(d => change("tools", d.name, d.source, "removed")),
  ] };
}
type Texts = Pick<PromptParts, "instructions" | "userMd">;
/** The instruction files and the user's JHARNESS.md, read as a start reads them. */
const instructionsNow = async (s: Session): Promise<Texts> =>
  ({ instructions: await s.readInstructions(s.profile), userMd: readMemory(join(s.home, ".jharness", "JHARNESS.md")) });
function instructionChanges(s: Session, next: Texts): ExtensionChange[] {
  const texts = (t: Texts): Map<string, string> => new Map(t.instructions.files.map(f => [f.name, f.text])), was = texts(s.promptParts), now = texts(next);
  const [before, after] = [s.promptParts.userMd, next.userMd];
  return [
    ...[...now].filter(([n, t]) => was.get(n) !== t).map(([n]) => change("instructions", n, "project", was.has(n) ? "changed" : "added")),
    ...[...was.keys()].filter(n => !now.has(n)).map(n => change("instructions", n, "project", "removed")),
    ...before === after ? [] : [change("instructions", USER_FILE, "user", before === null ? "added" : after === null ? "removed" : "changed")],
  ];
}

// ---- Reloading

/** What a reload did at once, and the agents that the rest waits for: main until its turn ends, others until their block does. The rest ends with an
 *  extensions.reloaded event. */
export interface Reload { readonly now: readonly ExtensionChange[]; readonly waitsFor: readonly string[] }
/** /extensions reload. */
export async function reloadExtensions(s: Session, by: string): Promise<Reload> {
  const now = [...await s.plugins?.reload(by) ?? [], ...await hookChanges(s)];
  const waitsFor = s.reloadWhenIdle(async () => {
    let models: { readonly models?: ModelsReloaded } = {};
    try {
      // First, as what starts or is read below depends on it.
      s.protection.reload(by);
      const said = await s.reloadModels();
      if (said !== null) models = { models: said };
      await reloadRest(s, by, models);
    } catch (e) { s.publish("extensions.reloaded", { by, prompt: false, error: (e as Error).message, changes: [], ...models }); }
  });
  return { now, waitsFor };
}
/** Puts checked tools in use, in one step with the check against what the children that run now may write. */
function useTools(s: Session, next: ToolDefinitions, done: ExtensionChange[]): void {
  const used = s.builds.useTools(next, held => Tools.recheck(next, s.home, s.workspace, [...s.serverWrites, ...held]));
  s.tools = used;
  if (used !== next) done.push(...newErrors(next, used));
}
async function reloadRest(s: Session, by: string, models: { readonly models?: ModelsReloaded }): Promise<void> {
  const changes: ExtensionChange[] = [];
  try {
    const next = userMcp(s.home), before = s.mcpSettings;
    // Says which one has an address that no network rule can name.
    mcpEndpoints(next);
    if (mcpChanges(s, next).length > 0) {
      // Before the new servers start, the loaded tools are checked against what they may write: one that reads there is dropped, even when a project's tool
      // file waits to be confirmed and so the tools aren't read again.
      s.serverWrites = [...Tools.serverWrites(next, null), ...Tools.serverWrites(null, s.settings.languageServers)];
      const checked = Tools.recheck(s.tools, s.home, s.workspace, writes(s));
      if (checked !== s.tools) {
        changes.push(...newErrors(s.tools, checked));
        useTools(s, checked, changes);
      }
      const did = await s.mcp.reload(before, next);
      for (const [name, { change: what, error }] of did) changes.push(change("mcp", name, "", error === null ? what : "broken", error ?? ""));
      // Spec 193: as at the start.
      tellShortSecrets(s.bus, s.turns.origin, mcpSecrets(new Map([...next].filter(([n]) => did.has(n)))), s.secrets);
      s.mcpSettings = next;
    }
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    const why = s.cleaned(e.message);
    // The same file has the models, whose line says it then.
    if (why !== models.models?.error) changes.push(change("mcp", "servers", "", "broken", why));
  }
  const tools = await toolChanges(s);
  changes.push(...tools.changes);
  if (tools.next !== null && tools.changes.length > 0) useTools(s, tools.next, changes);
  const prompt = await s.changingPrompt(async () => {
    const next = await instructionsNow(s), changed = instructionChanges(s, next), before = s.instructions.listed;
    changes.push(...changed);
    // The functions and skills may have changed too, which the next prompt then lists.
    const parts = { ...s.promptParts, ...next, tools: await s.toolsText() }, system = await s.systemPrompt(parts), rebuilt = systemText(system) !== s.loop.systemText;
    s.promptParts = parts;
    s.loop.system = system;
    if (changed.length > 0) s.publish("instructions.changed", { ...instructionsEvent(parts.instructions), profile: s.profile ?? "", before });
    return rebuilt;
  });
  s.publish("extensions.reloaded", { by, prompt, changes: changes.map(c => ({ ...c })), ...models });
}

// ---- Plugins

/** /plugins reload; throws when plugins are off for the session, and says why. */
export async function reloadPlugins(s: Session, by: string): Promise<ExtensionChange[]> {
  if (s.plugins === null) throw new Error(capital(s.pluginsOff ?? "plugins are off for this session") + "; nothing loads.");
  return s.plugins.reload(by);
}
/** Why a plugin that doesn't run isn't loaded and what loads it; null when no folder has the name. */
export async function pluginNotLoaded(s: Session, name: string): Promise<string | null> {
  if (!/^[^/\\\0]+$/.test(name) || name === "." || name === "..") return null;
  const has = (scope: Scope, base: string): boolean => {
    try { using dir = open(scope, base, "plugins", true); return dir?.attributes(name).isFolder ?? false; }
    catch { return false; }
  };
  const user = has("user", s.home), project = ProjectFolder.loads(s.home, s.workspace, "plugins") && has("project", s.workspace);
  if (!user && !project) return null;
  const plugin = `Plugin ${name} (${Plugins.path({ scope: user ? "user" : "project", name })}) isn't loaded: `;
  if (s.plugins === null) return `${plugin}${s.pluginsOff ?? "plugins are off for this session"}.`;
  if (s.settings.plugins.disabled.includes(name)) return plugin + 'it is in "plugins": {"disabled": [...]} in your settings.';
  const c = (await pluginChanges(s)).find(c => c.name === name && c.what !== "changed");
  return c ? pending(c) : !user && !s.trusted ? pending(change("plugins", name, "project", "untrusted")) : null;
}
