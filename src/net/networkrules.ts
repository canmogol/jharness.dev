// What may be connected to (D-012, D-025): the rules files, and the decision for one connection.
//
// A file has one rule per line, # comments, and the keywords default, allow and deny. A missing file is empty; a bad line stops
// the start (AC-01).
import * as Paths from "../events/paths.ts";
import { fail } from "../config/check.ts";
import * as ProjectFolder from "../config/projectfolder.ts";
import { isNotFound } from "../events/files.ts";
import { readText, reason } from "../events/readtext.ts";
import * as A from "./address.ts";

export type Action = "allow" | "deny" | "ask";
/** What a rule names: an exact host, a *.suffix, or an address range. */
export type Target = { readonly host: string } | { readonly suffix: string } | { readonly range: A.Range; readonly text: string };
export interface Rule {
  readonly action: Action;
  readonly target: Target;
  /** 0 for any. */
  readonly port: number;
  /** Where the rule came from, such as ~/.jharness/network.rules:3. */
  readonly source: string;
}
export const targetText = (t: Target): string => "host" in t ? t.host : "suffix" in t ? "*." + t.suffix : t.text;

/**
 * The rules of a list by what they name, as a project can bring a file of a million lines and every address of every connection is
 * looked for: each key leads to the first rule with it.
 */
interface Index {
  readonly first: ReadonlyMap<string, number>;
  /** The lengths of the ranges, by the kind of address. */
  readonly bits: ReadonlyMap<string, ReadonlySet<number>>;
}
const keyOf = (action: Action, port: number, kind: string, name: string): string => `${action} ${port} ${kind} ${name}`;
const masked = (b: Uint8Array, bits: number): string => b.map((x, i) => x & 0xff00 >> Math.min(8, Math.max(0, bits - 8 * i))).toHex();
const indexes = new WeakMap<readonly Rule[], Index>();
function indexOf(rules: readonly Rule[]): Index {
  const known = indexes.get(rules);
  if (known) return known;
  const first = new Map<string, number>(), bits = new Map<string, Set<number>>();
  for (const [i, { action, target: t, port }] of rules.entries()) {
    const kind = "range" in t ? `${t.range.base.length}/${t.range.bits}` : "host" in t ? "host" : "suffix";
    const key = keyOf(action, port, kind, "range" in t ? masked(t.range.base, t.range.bits) : "host" in t ? t.host : t.suffix);
    if (!first.has(key)) first.set(key, i);
    if ("range" in t) { const of = `${action} ${t.range.base.length}`, all = bits.get(of) ?? new Set(); bits.set(of, all.add(t.range.bits)); }
  }
  const index = { first, bits };
  indexes.set(rules, index);
  return index;
}
/**
 * The first rule of the list with this action that names the connection; with `explicit`, by exact host or address, not by a wildcard. Without an address no
 * rule for one is looked at.
 */
export function firstMatch(rules: readonly Rule[], action: Action, host: string, port: number, ip: A.Address | null, explicit = false): Rule | undefined {
  if (rules.length === 0) return undefined;
  const { first, bits } = indexOf(rules);
  let h = host.toLowerCase(), found = Infinity;
  // evil.com. is evil.com to every resolver, so a deny rule covers it; an allow rule still names only what it says.
  if (action === "deny" && h.endsWith(".")) h = h.slice(0, -1);
  const look = (kind: string, name: string): void => {
    for (const p of [0, port]) found = Math.min(found, first.get(keyOf(action, p, kind, name)) ?? Infinity);
  };
  look("host", h);
  if (!explicit) for (let dot = h.indexOf("."); dot >= 0; dot = h.indexOf(".", dot + 1)) look("suffix", h.slice(dot + 1));
  if (ip !== null) for (const n of bits.get(`${action} ${ip.bytes.length}`) ?? []) look(`${ip.bytes.length}/${n}`, masked(ip.bytes, n));
  return rules[found];
}
/** The line as written in a rules file. */
export function line({ action, target, port }: Rule): string {
  const t = targetText(target);
  return `${action} ${port === 0 ? t : ("range" in target && t.includes(":") ? `[${t}]` : t) + ":" + port}`;
}

export interface RulesFile { readonly path: string; readonly defaultAction: Action | null; readonly rules: readonly Rule[] }
export const empty = (path: string): RulesFile => ({ path, defaultAction: null, rules: [] });

export function load(path: string): RulesFile {
  let text: string;
  try { text = readText(path); }
  catch (e) { return isNotFound(e) ? empty(path) : fail(`cannot read ${path}: ${reason(e, path)}`); }
  return parse(text, path);
}
/** More than any project needs, about 6,000 lines: every start and reload reads them in one go. */
export const MAX_PROJECT_CHARS = 128 * 1024;
/** The same for a project's file, which may lead anywhere. */
export function loadProject(path: string): RulesFile {
  const text = ProjectFolder.read(path);
  if (text !== null && text.length > MAX_PROJECT_CHARS) fail(path + ": is larger than 128 KB");
  return text === null ? empty(path) : parse(text, path);
}

/** The words of a line without its comment. */
export const words = (line: string): string[] => { const s = Paths.strip(line.split("#", 1)[0]!); return s === "" ? [] : s.split(/[ \t\n\v\f\r]+/); };

export function parse(text: string, path: string): RulesFile {
  let defaultAction: Action | null = null;
  const rules: Rule[] = [];
  for (const [i, l] of text.split("\n").entries()) {
    const where = `${path}:${i + 1}`, w = words(l), [word = "", x = ""] = w;
    if (w.length === 0) continue;
    if (w.length !== 2) fail(`${where}: expected "default ask|allow|deny", "allow X" or "deny X", got "${Paths.strip(l.split("#", 1)[0]!)}"`);
    const keyword = word.toLowerCase();
    if (keyword === "default") {
      const a = x.toLowerCase();
      if (a !== "allow" && a !== "deny" && a !== "ask") fail(`${where}: default must be ask, allow or deny, got "${x}"`);
      if (defaultAction !== null) fail(where + ": a second default line");
      defaultAction = a;
    } else if (keyword === "allow" || keyword === "deny") {
      try { rules.push(rule(keyword, x, where)); }
      catch (e) { if (e instanceof RangeError) fail(`${where}: ${e.message}`); throw e; }
    } else fail(`${where}: unknown keyword "${word}" (known: default, allow, deny)`);
  }
  // Now, not at the first connection.
  indexOf(rules);
  return { path, defaultAction, rules };
}

/** Reads host, *.suffix, an address or a range, each with an optional :port; a RangeError says what is wrong. */
export function rule(action: Action, text: string, source: string): Rule {
  const no = (why: string): never => { throw new RangeError(why); };
  const portOf = (p: string): number => /^[0-9]{1,5}$/.test(p) && Number(p) >= 1 && Number(p) <= 65535 ? Number(p) : no("bad port in " + text);
  const range = (t: string): Target => {
    try { return { range: A.range(t), text: t }; }
    catch (e) { return no(`bad address or range "${t}": ${(e as Error).message}`); }
  };
  const host = (h: string): string => h.split(".").every(l => /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(l)) ? h : no(`bad host "${text}"`);
  const t = text.toLowerCase(), scheme = /^[a-z][a-z0-9+.-]*:\/\//.exec(t)?.[0];
  if (scheme !== undefined) no(`give the host alone, without ${scheme} and a path: ${text}`);
  if (t.startsWith("[")) {
    const close = t.indexOf("]"), rest = t.slice(close + 1);
    if (close < 0) no("missing ] in " + text);
    if (rest !== "" && !rest.startsWith(":")) no("expected :port after ] in " + text);
    const port = rest === "" ? 0 : portOf(rest.slice(1));
    return { action, target: range(t.slice(1, close)), port, source };
  }
  const [name = "", p, more] = t.split(":", 3);
  if (more !== undefined) return { action, target: range(t), port: 0, source };
  const port = p === undefined ? 0 : portOf(p);
  if (/^[0-9.]+(\/[0-9]+)?$/.test(name)) return { action, target: range(name), port, source };
  return { action, target: name.startsWith("*.") ? { suffix: host(name.slice(2)) } : { host: host(name) }, port, source };
}

/** Loopback, private, link-local (and cloud metadata), unique-local, CGNAT and unspecified ranges. */
export const BUILT_IN_DENY = [
  "127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16", "100.64.0.0/10", "0.0.0.0/8", "::1/128", "::/128", "fc00::/7", "fe80::/10",
];
const BUILT_IN = BUILT_IN_DENY.map(A.range);
export const isInternal = (ip: A.Address): boolean => BUILT_IN.some(r => A.contains(r, ip));

export interface NetworkRules {
  readonly general: RulesFile;
  readonly project: RulesFile;
  readonly trusted: boolean;
  /** Allows that JHarness adds itself, such as the model's endpoint. */
  readonly automatic?: readonly Rule[];
  /** Offline mode (D-033, D-055): what no rule allows is denied, and the files' default lines don't apply. */
  readonly offline?: boolean;
  /** Whether the default of a project whose allow lines don't count applies when it is the stricter one (D-263). */
  readonly stricterDefault?: boolean;
}
export interface Decision { readonly action: Action; readonly reason: string }

/**
 * Whether a host is on this machine or a private network: localhost and what is below it, also with a dot at the end, or an address in the built-in ranges.
 * In offline mode only such model endpoints are allowed automatically.
 */
export function isLocal(host: string): boolean {
  const h = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host, name = h.toLowerCase().replace(/\.$/, "");
  if (name === "localhost" || name.endsWith(".localhost")) return true;
  const ip = /^([0-9.]+|[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]*)$/.test(h) ? A.parse(h) : null;
  return ip !== null && isInternal(ip);
}

/** Whether `a` lets less through than `b`: deny before ask before allow. */
const stricter = (a: Action, b: Action): boolean => a !== b && (a === "deny" || b === "allow");
/** Whether a file's lines with this action count: all but those of a project that isn't trusted, of which only deny lines do. */
export const linesCount = (r: NetworkRules, file: RulesFile, action: Action): boolean => file !== r.project || r.trusted || action === "deny";
/** The file whose default line decides where no rule matches; null when offline, where none does. */
export function defaultFrom(r: NetworkRules): RulesFile | null {
  const own = r.project.defaultAction, users = r.general.defaultAction;
  return r.offline ? null : own !== null && (r.trusted || r.stricterDefault && stricter(own, users ?? "ask")) ? r.project : r.general;
}

/**
 * Decides one connection (AC-02). The built-in denies hold unless an allow names the host or address exactly. The project's file
 * comes first, with every line when trusted and only its deny lines when not; then the general file with the automatic allows.
 * Within a file deny beats allow. Where nothing matches, the default decides (the project's when trusted), else ask.
 *
 * @param ip null to decide by the name alone, before it is looked up
 */
export function decide(r: NetworkRules, host: string, port: number, ip: A.Address | null): Decision {
  const project = (action: Action, explicit = false): Rule | undefined => linesCount(r, r.project, action)
    ? firstMatch(r.project.rules, action, host, port, ip, explicit) : undefined;
  const general = (action: Action, explicit = false): Rule | undefined => firstMatch(r.automatic ?? [], action, host, port, ip, explicit)
    ?? firstMatch(r.general.rules, action, host, port, ip, explicit);
  const by = (x: Rule): Decision => ({ action: x.action, reason: `${line(x)} (${x.source})` });

  const projectDeny = project("deny");
  if (projectDeny) return by(projectDeny);
  const generalDeny = general("deny");
  if (ip !== null && isInternal(ip) && !project("allow", true) && (generalDeny || !general("allow", true)))
    return { action: "deny", reason: `built-in deny of internal addresses (${A.text(ip)})` };
  const decided = project("allow") ?? generalDeny ?? general("allow");
  if (decided) return by(decided);
  const file = defaultFrom(r);
  if (file === null) return { action: "deny", reason: "offline mode: no allow rule matches " + host };
  return file.defaultAction === null ? { action: "ask", reason: "no rule matched" }
    : { action: file.defaultAction, reason: `default ${file.defaultAction} (${file.path})` };
}

/**
 * What can be said of a name before a name server is asked for it, as that alone tells the name to whoever runs the server of its domain: "deny" or "ask" when
 * that is so wherever the name leads, else "look up". A file may allow an address, such as a company's network, and then only the lookup says whether the name
 * leads there: in the general file that counts before the default alone, and in the project's before a deny line of the general file too (D-025).
 */
export function decideByName(r: NetworkRules, host: string, port: number): Decision | "look up" {
  const d = decide(r, host, port, null), allowsAddress = (file: RulesFile): boolean => linesCount(r, file, "allow")
    && file.rules.some(x => x.action === "allow" && "range" in x.target && (x.port === 0 || x.port === port));
  if (d.action === "allow") return "look up";
  const denies = (file: RulesFile): boolean => firstMatch(file.rules, "deny", host, port, null, false) !== undefined;
  if (denies(r.project)) return d;
  return allowsAddress(r.project) || allowsAddress(r.general) && !denies(r.general) ? "look up" : d;
}
