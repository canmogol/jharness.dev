// The network of a session: the egress proxy and its rules (D-025, spec 011), the endpoints that are allowed by themselves, and the secrets that go out.
import { join } from "node:path";
import { ConfigError, fail } from "../config/check.ts";
import type { McpSettings } from "../config/mcpsettings.ts";
import type { ModelProfile } from "../config/modelprofiles.ts";
import * as ProjectFolder from "../config/projectfolder.ts";
import { isLocal as isLocalReviewer, type ReviewerSettings } from "../config/reviewersettings.ts";
import type { Secrets } from "../config/secrets.ts";
import type { Settings } from "../config/settings.ts";
import { read as readUri } from "../config/uri.ts";
import type { EventBus, Origin } from "../events/bus.ts";
import { isBlank, strip } from "../events/paths.ts";
import { MIN_SECRET } from "../events/redact.ts";
import { EgressProxy } from "../net/egressproxy.ts";
import { forges as allForges, type Forges } from "../net/forges.ts";
import { useProxy } from "../net/httpclient.ts";
import { empty, isLocal, load, loadProject, rule, targetText, type Rule } from "../net/networkrules.ts";
import type { Prompter } from "../security/permissions.ts";
import type { Places } from "./extensionfiles.ts";

export const generalRules = (home: string): string => join(home, ".jharness", "network.rules");
export const projectRules = (workspace: string): string => join(workspace, ".jharness", "network.rules");

/** An allow line for the server that a setting names; a ConfigError when no line can name it. */
export function endpoint(url: string, setting: string, what: string): Rule[] {
  const { host, port, scheme } = readUri(url);
  if (host === null) return [];
  const name = !host.startsWith("[") && host.includes(":") ? `[${host}]` : host;
  try { return [rule("allow", `${name}:${port > 0 ? port : scheme?.toLowerCase() === "https" ? 443 : 80}`, what)]; }
  catch (e) { throw e instanceof RangeError ? new ConfigError(`${setting}: no network rule can name this address (${e.message})`) : e; }
}
/** Every profile's endpoint is allowed by itself, so that model traffic works without a rule (D-025). */
export const modelEndpoint = (p: ModelProfile): Rule[] => endpoint(p.baseUrl, `models.${p.name}.baseUrl`, "model profile " + p.name);
/** The user's HTTP MCP servers too (D-076). */
export const mcpEndpoints = (mcp: McpSettings): Rule[] => [...mcp.values()].flatMap(s => s.url === null ? [] : endpoint(s.url, `mcp.servers.${s.name}.url`, "MCP server " + s.name));
/** And the reviewer (D-031). */
export const reviewerEndpoint = (r: ReviewerSettings): Rule[] => !r.enabled || isLocalReviewer(r) ? [] : endpoint(r.url!, "reviewer.url", "action reviewer");

/**
 * @param models the lines for the model profiles, asked at each decision, so they have to be there already: a reload brings others, and one that is gone stays
 *   only while an agent uses it (spec 267). The same list as before means that nothing changed
 * @param reviewer asked at each load of the rules, as /reviewer on may start one later
 */
export async function startProxy({ home, workspace, trusted }: Places, settings: Settings, prompter: Prompter | null, bus: EventBus,
  origin: () => Origin, models: () => readonly Rule[], reviewer: () => ReviewerSettings): Promise<EgressProxy> {
  const { offline } = settings, general = generalRules(home), project = projectRules(workspace);
  // Offline, only endpoints on this machine or a private network are allowed by themselves (D-055).
  const servers = mcpEndpoints(settings.mcp), automatic = (): (() => readonly Rule[]) => {
    const fixed = [...servers, ...reviewerEndpoint(reviewer())];
    let of: readonly Rule[] | null = null, all: readonly Rule[] = [];
    return () => {
      const now = models();
      if (now !== of) all = [...of = now, ...fixed].filter(r => !offline || isLocal(targetText(r.target)));
      return all;
    };
  };
  // In the home folder the project's rules are the general ones: counted once.
  const own = ProjectFolder.isUsers(home, workspace, "network.rules");
  const proxy = await EgressProxy.start({
    // Asked at each load, a reload included: behind a link only deny lines and a stricter default count.
    rules: () => {
      const now = automatic();
      return { general: load(general), project: own ? empty(project) : loadProject(project), get automatic() { return now(); }, offline, stricterDefault: trusted,
        trusted: trusted && (own || ProjectFolder.link(project) === null) };
    },
    prompter, bus, origin, projectRules: project,
  });
  proxy.rulesCountEverywhere(() => ProjectFolder.savesToUsers(home, workspace, "network.rules"));
  useProxy(proxy.address, proxy.credentials, caller => proxy.credentialsFor(caller));
  return proxy;
}

// ---- Secrets. One that a setting names and that isn't set stops the start, before anything runs.

/** The tokens for git.credentials (spec 017, AC-06), by key. */
export function gitTokens(settings: Settings, secrets: Secrets): Record<string, string> {
  const tokens = Object.create(null) as Record<string, string>;
  for (const [key, name] of settings.git.credentials) {
    const v = secrets.get(name);
    if (v === null || isBlank(v)) fail(`git.credentials.${key}: secret ${name} is not set: put ${name}=<the token> in ~/.jharness/secrets (mode 0600) or in ` +
      "the environment, or remove the key from ~/.jharness/settings.json");
    tokens[key] = strip(v);
    // Spec 200: it goes into an HTTP header. Said here, as an error of the client's could carry it.
    if (!/^[\x21-\x7e]*$/.test(tokens[key])) fail(`git.credentials.${key}: secret ${name} has a character a token can't have: tokens are printable ASCII with ` +
      "no spaces or control characters. Put the token alone in ~/.jharness/secrets (mode 0600) or the environment");
  }
  return tokens;
}
/**
 * The reviewer's bearer token (spec 038), or null for a server without one.
 * @param otherwise what the user may do about a missing one, after setting it
 */
export function reviewerKey({ reviewer: r }: Pick<Settings, "reviewer">, secrets: Secrets, otherwise = "or turn the reviewer off"): string | null {
  if (!r.enabled || r.apiKeyEnv === null) return null;
  const v = secrets.get(r.apiKeyEnv);
  return v === null || isBlank(v) ? fail(`reviewer.apiKeyEnv: secret ${r.apiKeyEnv} is not set (set it in the environment or in ~/.jharness/secrets, ` +
    `${otherwise})`) : strip(v);
}
/** Spec 172: the git hosts whose pull requests JHarness knows; a built-in host named as another kind stops the start. */
export function forges({ git }: Settings): Forges {
  try { return allForges(git.hosts); }
  catch (e) { throw e instanceof RangeError ? new ConfigError(e.message + " in ~/.jharness/settings.json") : e; }
}
export const mcpSecrets = (mcp: McpSettings): string[] =>
  [...mcp.values()].flatMap(s => s.command === null ? s.tokenSecret ?? [] : [...s.secretEnv.values()]);
/** Spec 193: tells which of the secrets that children get are too short to redact from their output: by name, never shown. */
export function tellShortSecrets(bus: EventBus, origin: () => Origin, names: readonly string[], secrets: Secrets): void {
  const short = [...new Set(names)].sort().filter(n => { const v = strip(secrets.get(n) ?? ""); return v !== "" && v.length < MIN_SECRET; });
  if (short.length > 0) bus.publish(origin(), "secrets.short", { minLength: MIN_SECRET, names: short });
}
