// Spec 267 (D-320): what /extensions reload did with the model profiles, as its event has it, and the lines about it. Names and addresses only, never a key.
import { isDeepStrictEqual } from "node:util";
import type { ModelProfile } from "../config/modelprofiles.ts";
import { redact } from "../events/redact.ts";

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
  /** Keys that changed in the secrets file while the environment has another value, which wins. */
  readonly environment?: readonly string[];
  /** What is to be said of the context window of the profile in use. */
  readonly notice?: string;
  /** Why nothing changed. */
  readonly error?: string;
}

/** The words for a profile's settings whose own name isn't plain. */
const WORDS: Readonly<Partial<Record<keyof ModelProfile, string>>> = { baseUrl: "address", model: "model id", apiKeyEnv: "key name", contextWindow: "context window",
  contextWindowSet: "context window" };
/** The settings that two entries of one name don't share. */
export const differences = (a: ModelProfile, b: ModelProfile): string[] => [...new Set((Object.keys(b) as (keyof ModelProfile)[])
  .filter(k => !isDeepStrictEqual(a[k], b[k])).map(k => WORDS[k] ?? k))];

/** The most characters of a value from a settings file that a message shows, and of an address. */
const PLAIN = 24, ADDRESS = 200;
/** The first characters of what may be a key: enough to find it in the file. */
const start = (v: string): string => [...v.slice(0, 8)].slice(0, 4).join("") + "…";
/** Whether a word is no name that people give: too long, with a mark that providers put before their keys, or with letters and digits mixed, but for a number with its unit. */
const keyLike = (w: string): boolean => w === "cacheWrite1h" ? false : w.length > 40 || /^(?:sk|pk|rk|gh[a-z]|github_pat|glpat|xox[a-z]|hf|gsk)[-_]/i.test(w)
  || w.split(/[-_+~]/).some(p => p.length >= PLAIN || p.length >= 8 && /[0-9]/.test(p) && /[a-z]/i.test(p) && !/^[0-9]+[a-z]+$/i.test(p));
const words = (s: string): string => s.replace(/[A-Za-z0-9_+~-]{8,}/g, w => keyLike(w) ? start(w) : w);
/** An address without its user, query and fragment, which may hold a key, and without what looks like one in its path. In a message the host is looked at too. */
export function plainAddress(url: string): string {
  const [, scheme = "", server = "", path = ""] = url.length > ADDRESS ? [] : /^([a-z][a-z0-9+.-]*:\/\/)([^/?#]*)([^?#]*)/i.exec(url) ?? [];
  return scheme === "" || /[\s@]/.test(path) ? start(url) : scheme + server.slice(server.lastIndexOf("@") + 1) + words(path);
}
/** A value of a settings file as a message may show it: what `known` gives for it, a plain short word, or its start. */
function value(v: string, known: (v: string) => string | null): string {
  if (/^"[^"]*"$/.test(v)) return `"${value(v.slice(1, -1), known)}"`;
  return known(v) ?? (/^[a-z][a-z0-9+.-]{0,11}:\/\//i.test(v) ? plainAddress(v) : v.length > PLAIN || /\s/.test(v) || words(v) !== v ? start(v) : v);
}
/**
 * A message about a settings file as the log may have it: what it quotes may be a key in the wrong place, or an address with a password. A file of a project may
 * have megabytes in one value, so each step takes time in proportion to the text, and a long value is cut before anything looks into it.
 *
 * @param files the paths that stay as they are
 * @param names those of profiles that were read, which stay too where the message names the setting, and as a value
 */
export function withoutSecrets(message: string, secrets: readonly string[], files: readonly string[] = [], names: ReadonlySet<string> = new Set()): string {
  const kept = [...files].sort((a, b) => b.length - a.length);
  const keep = (text: string): string => `\0${kept.push(text) - 1}\0`, known = (v: string): string | null => names.has(v) ? keep(v) : null;
  let s = kept.reduce((t, f, i) => t.replaceAll(f, () => `\0${i}\0`), message);
  // Before anything is cut, as a piece of a key is no longer found.
  s = redact(s, secrets);
  const at = /(?:^|: )models\./.exec(s), path = at === null ? 0 : at.index + at[0].length;
  const name = at === null ? "" : [...names].filter(n => s.startsWith(n, path) && /^(?:[.:=\s]|$)/.test(s.slice(path + n.length, path + n.length + 1)))
    .reduce((a, b) => b.length > a.length ? b : a, "");
  if (name !== "") s = s.slice(0, path) + keep(name) + s.slice(path + name.length);
  // SETTING=VALUE: expected …
  const from = s.indexOf("=") + 1, to = s.lastIndexOf(": expected");
  if (from > 0 && from <= to) s = s.slice(0, from) + value(s.slice(from, to), known) + s.slice(to);
  s = s.replace(/"([^"]*)"/g, (_, v: string) => `"${value(v, known)}"`).replace(/(Unrecognized token )'([^']*)'/g, (_, t: string, v: string) => `${t}'${value(v, known)}'`);
  s = s.split(/(\s+)/).map(w => w.length > ADDRESS ? start(w) : words(w.replace(/[a-z][a-z0-9+.-]{0,11}:\/\/\S*/i, a => plainAddress(a)))).join("");
  return redact(s, secrets).replace(/\0(\d+)\0/g, (all, i: string) => kept[Number(i)] ?? all);
}

const list = (words: readonly string[]): string => words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
const said = ({ name, what, differs = [], address }: ProfileChange): string => what !== "changed" ? `${name} is ${what}`
  : `${name} has another ${list(differs.map(d => d === "address" && address !== undefined ? `address (${address})` : d))}`;
/** What the user reads after a reload: nothing when nothing changed. `bad` is a mistake in a file. */
export function modelLines({ profiles, inUse = "", kept, default: first, others = [], environment = [], notice, error }: ModelsReloaded): { readonly text: string; readonly bad?: true }[] {
  if (error !== undefined) return [{ text: `models: nothing changed: ${error}`, bad: true }];
  const parts = profiles.map(p => kept && p.what === "gone" && p.name === inUse ? `${said(p)} (this session goes on with it until /model NAME)` : said(p));
  if (first !== undefined) parts.push(`the default is ${first} now${inUse === "" || inUse === first ? "" : ` (this session stays with ${inUse}; /model ${first} switches)`}`);
  return [
    ...parts.length === 0 ? [] : [{ text: "models: " + parts.join(", ") }],
    ...notice === undefined ? [] : [{ text: notice }],
    ...environment.map(n => ({ text: `${n} changed in the secrets file, but the environment's ${n} counts` })),
    ...others.length === 0 ? [] : [{ text: `other settings changed since the start (${others.join(", ")}); they count once you start jharness again` }],
  ];
}
