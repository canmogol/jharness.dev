// Spec 267 (D-320): what /extensions reload did with the model profiles, as its event has it, and the lines about it. Names and addresses only, never a key.
import { isDeepStrictEqual } from "node:util";
import type { ModelProfile } from "../config/modelprofiles.ts";
import { parse, text } from "../config/uri.ts";
import { REDACTED, redact } from "../events/redact.ts";

/** A profile that is new, gone or changed. */
export interface ProfileChange {
  readonly name: string;
  readonly what: "new" | "gone" | "changed";
  /** What is different in a changed one. */
  readonly differs?: readonly string[];
  /** Its new address, when that is different. */
  readonly address?: string;
}
export interface ModelsReloaded {
  readonly profiles: readonly ProfileChange[];
  /** The profile that the main agent runs on. */
  readonly inUse?: string;
  /** That one went with this reload, and the session goes on with it. */
  readonly kept?: true;
  /** The settings' default, when it is another one than before. */
  readonly default?: string;
  /** Other sections of the settings that changed since the start. */
  readonly others?: readonly string[];
  /** What is to be said of the context window of the profile in use. */
  readonly notice?: string;
  /** Why nothing changed. */
  readonly error?: string;
}

/** The words for a profile's settings whose own name isn't plain; an empty one is said by another. */
const WORDS: Readonly<Partial<Record<keyof ModelProfile, string>>> = { baseUrl: "address", model: "model id", apiKeyEnv: "key name", contextWindow: "context window",
  contextWindowSet: "", name: "" };
/** The settings that two entries of one name don't share. */
export const differences = (a: ModelProfile, b: ModelProfile): string[] => (Object.keys(b) as (keyof ModelProfile)[])
  .filter(k => !isDeepStrictEqual(a[k], b[k])).map(k => WORDS[k] ?? k).filter(w => w !== "");

/** An address without its user, query and fragment, which may hold a key. */
export function plainAddress(url: string): string {
  const u = parse(url);
  return u === null ? "" : text({ ...u, authority: u.authority?.replace(/^.*@/s, "") ?? null, query: null, fragment: null });
}
/** A message about a settings file as the log may have it: what it quotes may be a key in the wrong place, or an address with a password. */
export const withoutSecrets = (message: string, secrets: readonly string[]): string => redact(message, secrets)
  .replace(/(Unrecognized token )'[^']*'/g, `$1${REDACTED}`).replace(/([a-z][a-z0-9+.-]*:\/\/)[^/?#\s]*@/gi, "$1")
  .replace(/([a-z][a-z0-9+.-]*:\/\/[^\s?#]*)[?#]\S*?(?=:?(?:\s|$))/gi, "$1");

const list = (words: readonly string[]): string => words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
const said = ({ name, what, differs = [], address }: ProfileChange): string => what !== "changed" ? `${name} is ${what}`
  : `${name} has another ${list(differs.map(d => d === "address" && address !== undefined ? `address (${address})` : d))}`;
/** What the user reads after a reload: nothing when nothing changed. `bad` is a mistake in a file. */
export function modelLines({ profiles, inUse = "", kept, default: first, others = [], notice, error }: ModelsReloaded): { readonly text: string; readonly bad?: true }[] {
  if (error !== undefined) return [{ text: `models: nothing changed: ${error}`, bad: true }];
  const parts = profiles.map(p => kept && p.what === "gone" && p.name === inUse ? `${said(p)} (this session goes on with it until /model NAME)` : said(p));
  if (first !== undefined) parts.push(`the default is ${first} now${inUse === "" || inUse === first ? "" : ` (this session stays with ${inUse}; /model ${first} switches)`}`);
  return [
    ...parts.length === 0 ? [] : [{ text: "models: " + parts.join(", ") }],
    ...notice === undefined ? [] : [{ text: notice }],
    ...others.length === 0 ? [] : [{ text: `other settings changed since the start (${others.join(", ")}); they count once you start jharness again` }],
  ];
}
