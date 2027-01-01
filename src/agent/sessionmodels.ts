// The model profiles of a session and their keys (D-032), which /extensions reload reads again (spec 267, D-320).
//
// A profile and the secrets that were read with it stay together in one entry, and each provider keeps the entry it was made from: so a new key never goes to
// an old address, nor an old key to a new one.
import { isDeepStrictEqual } from "node:util";
import { fail } from "../config/check.ts";
import { isObject, type Node, type Obj } from "../config/jsonread.ts";
import type { ModelProfile, ModelProfiles } from "../config/modelprofiles.ts";
import { fileFor, type Secrets } from "../config/secrets.ts";
import { keyNames, projectFile, userFile, type Layered } from "../config/settings.ts";
import { parse as parseUri } from "../config/uri.ts";
import { withoutSlashes } from "../events/paths.ts";
import { line, type Rule } from "../net/networkrules.ts";
import { differences, plainAddress, withoutSecrets, type ModelsReloaded, type ProfileChange } from "./modelchange.ts";
import { mcpEndpoints, modelEndpoint } from "./sessionnetwork.ts";

/** How a session's settings were read at its start, and the same again: with that trust and those flags, but without a profile that the command line chose. */
export interface SettingsSource { readonly first: Layered; readonly again: () => Layered }
/** @param chosen the profile of the command line or of a custom agent: with it a start takes a default that no profile has, and then so does a reload */
export function sourceOf(read: (model?: string) => Layered, chosen?: string): SettingsSource {
  const first = read(chosen), set = first.files.get("model"), stale = typeof set === "string" && !first.settings.models.all.has(set);
  return { first, again: () => {
    try { return read(); }
    catch (e) {
      if (!stale) throw e;
      // What is wrong with the file itself is what the user has to hear.
      try { return read(chosen); } catch { throw e; }
    }
  } };
}
export interface Entry {
  readonly profile: ModelProfile;
  readonly secrets: Secrets;
  readonly instructions: readonly string[];
}
/** What was read again and may be used. */
interface Read { readonly profiles: ModelProfiles; readonly secrets: Secrets; readonly layered: Layered; readonly rules: Rules }
/** The line of the network rules that opens each profile's address: made when the profiles are read, as an address may be none that a line can name. */
type Rules = ReadonlyMap<ModelProfile, readonly Rule[]>;
const rulesFor = (profiles: ModelProfiles): Rules => new Map([...profiles.all.values()].map(p => [p, modelEndpoint(p)]));
interface Options {
  readonly home: string;
  readonly workspace: string;
  readonly profiles: ModelProfiles;
  readonly secrets: Secrets;
  /** Reads the secrets again. */
  readonly readSecrets: () => Secrets;
  /** Hears each value that may be a key before anything uses it, also when nothing is used after all. */
  readonly learn: (values: readonly string[]) => void;
  /** Null for a session whose settings came from no file, which reads none again. */
  readonly source: SettingsSource | null;
}

/**
 * Where a request with this profile goes, and the name of the key that goes with it. The server as the network rules name it, whatever its spelling; the path
 * counts too, as some servers pass requests on to whoever it names, and a fragment, as it swallows the end of the path.
 */
function target(p: ModelProfile): string {
  const u = parseUri(p.baseUrl);
  return JSON.stringify([u?.scheme?.toLowerCase(), ...modelEndpoint(p).map(line), withoutSlashes(u?.path ?? ""), u?.query, u?.fragment, p.apiKeyEnv]);
}
const keyOf = (profile: ModelProfile, secrets: Secrets): string | null => profile.apiKeyEnv === null ? null : secrets.get(profile.apiKeyEnv);

/** Sections that need no start: the models themselves and `mcp`, which are read again. */
const RELOADED = ["model", "models", "instructions", "mcp"];
/** Keys that a command writes and uses at once: /theme and /mount. */
const WRITTEN: Readonly<Record<string, string>> = { ui: "theme", files: "mounts" };
/** The other sections that differ between two reads of the files. */
function otherSections(a: Obj, b: Obj): string[] {
  const of = (o: Obj, name: string): Node | undefined => {
    const v = o.get(name), skip = WRITTEN[name];
    if (skip === undefined || !isObject(v)) return v;
    const rest = new Map([...v].filter(([k]) => k !== skip));
    return rest.size === 0 ? undefined : rest;
  };
  return [...new Set([...a.keys(), ...b.keys()])].filter(n => !RELOADED.includes(n) && !isDeepStrictEqual(of(a, n), of(b, n)));
}

export class SessionModels {
  readonly #o: Options;
  #profiles: ModelProfiles;
  #secrets: Secrets;
  #default: Node | undefined;
  #rules: Rules;
  /** What `allowed` gave last, and for which profiles that are only in use. */
  #allowed: { readonly beside: readonly ModelProfile[]; readonly rules: readonly Rule[] } | null = null;
  /** Every key that a reload read, used or not. */
  readonly #heard = new Set<string>();
  /** The names of the profiles now, and of those that the last reload read. */
  #names: ReadonlySet<string> = new Set();
  /** What the main agent runs on, which stays when its profile is gone; null in a session that was given a provider. */
  main: Entry | null = null;
  /** The profiles of the providers that an agent uses now. */
  inUse: () => readonly ModelProfile[] = () => [];
  constructor(o: Options) {
    this.#o = o;
    this.#profiles = o.profiles;
    this.#secrets = o.secrets;
    this.#default = o.source?.first.files.get("model");
    this.#rules = rulesFor(o.profiles);
  }
  get profiles(): ModelProfiles { return this.#profiles; }
  /** The main agent's entry when it goes by this name and the settings don't have it any more. */
  #gone(name: string | null): Entry | null {
    const { main } = this;
    return main !== null && name === main.profile.name && !this.#profiles.all.has(name) ? main : null;
  }
  /** The profile with this name, or the default for null, with its key. One that is gone is known only while the main agent runs on it. */
  entry(name: string | null): Entry { return this.#gone(name) ?? this.#entry(this.#profiles.resolve(name), this.#profiles, this.#secrets); }
  #entry(profile: ModelProfile, profiles: ModelProfiles, secrets: Secrets): Entry { return { profile, secrets, instructions: profiles.instructions(profile.name) }; }
  /** Spec 144: the instruction files for a profile. */
  instructions(name: string | null): readonly string[] { return this.#gone(name)?.instructions ?? this.#profiles.instructions(name); }
  /** Whether the settings have another address, model or key by now for this entry's profile. */
  outdated(e: Entry): boolean {
    const now = this.#profiles.all.get(e.profile.name);
    return now !== undefined && this.#differs(e, this.#entry(now, this.#profiles, this.#secrets)).some(d => ["provider", "address", "model id", "key name", "key"].includes(d));
  }
  /** The lines for the addresses that are open by themselves: the settings', and what is still in use though they name it no more. The same list until one changes. */
  allowed(): readonly Rule[] {
    const open = new Set([...this.#profiles.all.values()].map(p => p.baseUrl)), beside = this.inUse().filter(p => !open.has(p.baseUrl) && open.add(p.baseUrl)), was = this.#allowed;
    if (was !== null && was.beside.length === beside.length && beside.every((p, i) => p === was.beside[i])) return was.rules;
    const rules = [...[...this.#rules.values()].flat(), ...beside.flatMap(modelEndpoint)];
    this.#allowed = { beside, rules };
    return rules;
  }

  /**
   * Reads the settings and the secrets again; null when the session has no files. A mistake is a ConfigError whose message has no secret.
   *
   * A file of the project may have come with a branch since the user trusted it. So no profile of its own may lead to an address, or send a key to one, that
   * this session didn't start with and the user's own settings don't name: that waits for a new start, where the project's settings count as ever. What only the
   * start knew counts as long as its key is the start's: a user who moves on with a new key under the old name doesn't want it at the old address.
   */
  read(): Read | null {
    const { source, readSecrets, learn, profiles: first, secrets: firstSecrets, home, workspace } = this.#o;
    if (source === null) return null;
    const hear = (names: readonly (string | null)[], secrets: Secrets): void => {
      const values = names.flatMap(n => (n === null ? null : secrets.get(n)) ?? []);
      for (const v of values) this.#heard.add(v);
      learn(values);
    };
    this.#names = new Set(this.#profiles.all.keys());
    try {
      const names = [...this.#profiles.all.values()].map(p => p.apiKeyEnv);
      hear(names, this.#secrets);
      const secrets = readSecrets();
      // Before the settings are read: what the user's name is known then, also when a mistake in them ends it here.
      hear([...names, ...keyNames(home)], secrets);
      const layered = source.again(), { models: profiles, mcp } = layered.settings;
      hear([...profiles.all.values()].map(p => p.apiKeyEnv), secrets);
      this.#names = new Set([...this.#names, ...profiles.all.keys()]);
      const rules = rulesFor(profiles);
      mcpEndpoints(mcp);
      const same = [...first.all.values()].filter(p => keyOf(p, firstSecrets) === keyOf(p, secrets)),
        known = new Set([...same, ...layered.users.all.values()].map(target));
      for (const p of profiles.all.values()) if (!known.has(target(p))) fail(`${projectFile(workspace)}: models.${p.name} has an address or a key that is new ` +
        "since the start, and a project's settings bring those in only at a start. Start jharness again to use them");
      return { profiles, secrets, layered, rules };
    } catch (e) {
      if (e instanceof Error) e.message = this.cleaned(e.message);
      throw e;
    }
  }
  /** A message about a settings file without what may be secret in it. */
  cleaned(message: string): string {
    const { home, workspace } = this.#o;
    return withoutSecrets(message, [...this.#heard], [userFile(home), projectFile(workspace), fileFor(home)], this.#names);
  }
  /** Puts what was read in use. Gives what changed, and the main agent's new entry when it is to get one. */
  take({ profiles, secrets, layered, rules }: Read): { readonly said: ModelsReloaded; readonly next: Entry | null } {
    const { main } = this, was = this.#profiles, old = this.#secrets, name = main?.profile.name;
    const changes = [...profiles.all.values()].flatMap((p): ProfileChange[] => {
      const before = was.all.get(p.name);
      if (before === undefined) return [{ name: p.name, what: "new" }];
      const differs = this.#differs(this.#entry(before, was, old), this.#entry(p, profiles, secrets));
      return differs.length === 0 ? [] : [{ name: p.name, what: "changed", differs, ...differs.includes("address") && { address: plainAddress(p.baseUrl) } }];
    });
    for (const n of was.all.keys()) if (!profiles.all.has(n)) changes.push({ name: n, what: "gone" });
    const first = layered.files.get("model"), others = otherSections(this.#o.source!.first.files, layered.files),
      now = name === undefined ? undefined : profiles.all.get(name), next = now === undefined ? null : this.#entry(now, profiles, secrets);
    const environment = [...new Set([...profiles.all.values()].map(p => p.apiKeyEnv ?? ""))].filter(n => secrets.overruled(n) !== null && secrets.overruled(n) !== old.overruled(n));
    const said: ModelsReloaded = { profiles: changes, ...name !== undefined && { inUse: name },
      ...changes.some(c => c.what === "gone" && c.name === name) && { kept: true }, ...typeof first === "string" && first !== this.#default && { default: first },
      ...others.length > 0 && { others }, ...environment.length > 0 && { environment } };
    this.#profiles = profiles;
    this.#secrets = secrets;
    this.#default = first;
    this.#rules = rules;
    this.#allowed = null;
    return { said, next: main !== null && next !== null && this.#differs(main, next).length > 0 ? next : null };
  }
  #differs(a: Entry, b: Entry): string[] {
    const differs = differences(a.profile, b.profile);
    // Another name leads to another key anyway.
    if (!differs.includes("key name") && keyOf(a.profile, a.secrets) !== keyOf(b.profile, b.secrets)) differs.push("key");
    if (!isDeepStrictEqual(a.instructions, b.instructions)) differs.push("instructions");
    return differs;
  }
}
