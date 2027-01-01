// The command line: which options there are and what is said about a wrong one, as the original's picocli says it. A program or a script that starts JHarness
// reads the exit code and these words.
import HELP from "../../assets/help.txt" with { type: "text" };
import LOG from "../../assets/help-log.txt" with { type: "text" };
import MODELS from "../../assets/help-models.txt" with { type: "text" };
import TOOLS from "../../assets/help-tools.txt" with { type: "text" };
import UPDATE from "../../assets/help-update.txt" with { type: "text" };
import USAGE from "../../assets/help-usage.txt" with { type: "text" };
import VIEW from "../../assets/help-view.txt" with { type: "text" };
import { strip } from "../events/paths.ts";
import { escape } from "./terminalsafe.ts";

export interface Options {
  readonly cwd?: string;
  readonly model?: string;
  readonly agent?: string;
  readonly offline: boolean;
  readonly logModelBodies: boolean;
  readonly noPlugins: boolean;
  /** -p. */
  readonly prompt?: string;
  /** The session to go on with or to copy: `last` when none is named. */
  readonly resume?: string;
  readonly fork?: string;
  readonly output?: string;
  readonly mode?: string;
  readonly maxCost?: number;
  readonly maxTime?: string;
  readonly debug: boolean;
  /** For tests: a file of recorded replies, and a folder instead of the home. */
  readonly replay?: string;
  readonly home?: string;
}
/** What a subcommand was given; each reads its own names of it. */
export type Given = Readonly<Record<string, string | number | true | readonly string[] | undefined>>;
/** Which command: "" is jharness itself. */
export type Name = "" | "log" | "models" | "tools" | "update" | "usage" | "view";
/** What the command line asks for: a run, a command's help or the version, a subcommand with its own arguments, or what is wrong with it. */
export type Command = { readonly run: Options } | { readonly show: "help" | "version"; readonly of: Name }
  | { readonly sub: Exclude<Name, "">; readonly given: Given; readonly options: Options }
  | { readonly error: string; /** Shown after it: suggestions, or null for the usage. */ readonly suggestions: string | null; readonly of: Name };

interface Option {
  readonly key: string; readonly names: readonly string[]; readonly param?: string; readonly optional?: string; readonly hidden?: boolean;
  readonly number?: "a double" | "an int"; /** May be given again; each value counts. */ readonly list?: boolean;
}
const HELP_AND_VERSION: readonly Option[] = [{ key: "help", names: ["-h", "--help"] }, { key: "version", names: ["-V", "--version"] }];
const CWD: Option = { key: "cwd", names: ["--cwd"], param: "DIR" }, HOME: Option = { key: "home", names: ["--home"], param: "DIR", hidden: true };
const flag = (key: string): Option => ({ key, names: ["--" + key] }), int = (key: string, param: string): Option => ({ ...flag(key), param, number: "an int" });
/** Each command: its options in the order that suggestions name them, the arguments it takes besides them, and its help. */
const COMMANDS: Readonly<Record<Name, { readonly options: readonly Option[]; readonly takes: readonly string[]; readonly help: string }>> = {
  "": { takes: [], help: HELP, options: [...HELP_AND_VERSION, CWD, { ...flag("model"), param: "NAME" }, { ...flag("agent"), param: "NAME" }, flag("offline"),
    { key: "logModelBodies", names: ["--log-model-bodies"] }, { key: "noPlugins", names: ["--no-plugins"] },
      { key: "prompt", names: ["-p", "--print"], param: "PROMPT" },
    { ...flag("resume"), param: "ID", optional: "last" }, { ...flag("fork"), param: "ID", optional: "last" }, { ...flag("output"), param: "FORMAT" },
      { ...flag("mode"), param: "MODE" },
    { key: "maxCost", names: ["--max-cost"], param: "USD", number: "a double" }, { key: "maxTime", names: ["--max-time"], param: "TIME" }, flag("debug"), { ...flag("replay"), param: "FILE", hidden: true }, HOME] },
  log: { takes: ["session"], help: LOG, options: [...HELP_AND_VERSION, CWD, HOME, flag("all"), int("limit", "N"),
    { ...flag("type"), param: "PREFIX", list: true },
    { ...flag("agent"), param: "NAME", list: true }, { ...flag("source"), param: "SOURCE" }, flag("full"), flag("json"), flag("bodies")] },
  models: { takes: ["action", "name"], help: MODELS, options: [...HELP_AND_VERSION, flag("yes"), HOME, { ...flag("url"), param: "URL", hidden: true }] },
  tools: { takes: ["action", "name"], help: TOOLS, options: [...HELP_AND_VERSION, CWD, HOME] },
  // --version names a release here, so this one has no -V.
  update: { takes: [], help: UPDATE, options: [HELP_AND_VERSION[0]!, HOME, flag("check"), { key: "release", names: ["--version"], param: "VERSION" }, flag("rollback"),
    flag("keys")] },
  usage: { takes: ["session"], help: USAGE, options: [...HELP_AND_VERSION, CWD, HOME, flag("all"), int("days", "N"), flag("json")] },
  view: { takes: ["session"], help: VIEW, options: [...HELP_AND_VERSION, CWD, int("port", "PORT"), { key: "quiet", names: ["-q", "--quiet"] }, HOME] },
};
const SUBCOMMANDS = Object.keys(COMMANDS).filter(c => c !== "") as Exclude<Name, "">[];
/** The name that a message gives an option: its longest. */
const shown = (o: Option): string => o.names.at(-1)!;

class Wrong extends Error { constructor(message: string, readonly of: Name, readonly suggestions: string | null = null) { super(message); } }
/** As Double.valueOf reads it, but for numbers in hexadecimal. */
function double(s: string): number | null {
  const m = /^([+-]?)(?:(NaN|Infinity)|((?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)[fFdD]?)$/.exec(strip(s));
  return m === null ? null : Number(m[1]! + (m[2] ?? m[3]!));
}
const integer = (s: string): number | null => /^[+-]?\d+$/.test(s) && Number(s) === (Number(s) | 0) ? Number(s) | 0 : null;

export function parse(args: readonly string[]): Command {
  try {
    const p = parsing([...args], "", args.length, false), on = (v: unknown): boolean => v === true;
    for (let c: Parsed | null = p; c !== null; c = c.sub) for (const show of ["help", "version"] as const) if (c.got.has(show)) return { show, of: c.of };
    const { offline, logModelBodies, noPlugins, debug, ...others } = Object.fromEntries(p.got);
    const options = { ...others, offline: on(offline), logModelBodies: on(logModelBodies), noPlugins: on(noPlugins), debug: on(debug) } as Options;
    return p.sub === null ? { run: options } : { sub: p.sub.of as Exclude<Name, "">, given: Object.fromEntries(p.sub.got), options };
  } catch (e) {
    if (e instanceof Wrong) return { error: e.message, suggestions: e.suggestions, of: e.of };
    throw e;
  }
}
type Value = string | number | true | readonly string[];
interface Parsed { readonly of: Name; readonly got: ReadonlyMap<string, Value>; readonly sub: Parsed | null }
/**
 * Reads one command's arguments, and with them those of the subcommand among them, whose mistakes count first.
 * @param total how many arguments the whole command line has, for the places that messages name
 * @param asked whether help or the version was asked for before the subcommand: then what nothing takes is no mistake
 */
function parsing(args: string[], of: Name, total: number, asked: boolean): Parsed {
  const { options, takes } = COMMANDS[of], byName = new Map(options.flatMap(o => o.names.map(n => [n, o] as const)));
  const letters = options.flatMap(o => o.names).filter(n => n.length === 2).map(n => n[1]).join(""), together = new RegExp(`^-[${letters}]`);
  const got = new Map<string, Value>(), unmatched: { at: number; arg: string; within?: string }[] = [], start = total - args.length;
  /** Arguments that --resume=-V has added. */
  let added = 0, taken = 0;
  const wrong = (message: string): Wrong => new Wrong(message, of);
  const put = (o: Option, v: Value): void => {
    if (o.list) { got.set(o.key, [...got.get(o.key) as readonly string[] | undefined ?? [], v as string]); return; }
    if (got.has(o.key)) throw wrong(`option '${shown(o)}'${o.param ? ` (${o.param})` : ""} should be specified only once`);
    got.set(o.key, v);
  };
  const value = (o: Option, v: string): string | number => {
    if (!o.number) return v;
    const n = o.number === "an int" ? integer(v) : double(v);
    if (n === null) throw wrong(`Invalid value for option '${shown(o)}': '${v}' is not ${o.number}`);
    return n;
  };
  const plain = (arg: string, i: number): void => { if (taken < takes.length) got.set(takes[taken++]!, arg);
    else unmatched.push({ at: start + i - added, arg }); };
  /** Whether an argument is an option of ours, so not another one's value. */
  const isOption = (a: string): boolean => byName.has(a) || byName.has(a.slice(0, Math.max(0, a.indexOf("=")))) || together.test(a);
  const done = (sub: Parsed | null): Parsed => {
    if (unmatched.length > 0 && !asked && !got.has("help") && !got.has("version")) throw unknown(unmatched, of);
    return { of, got, sub };
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") { for (let j = i + 1; j < args.length; j++) plain(args[j]!, j); break; }
    /** One option, with the text attached to it if any; takes the next argument as its value when it needs one. */
    const take = (o: Option, attached: string | null): void => {
      if (o.param === undefined) {
        // Nothing after the "=" is a yes.
        if (attached === "") attached = null;
        if (attached !== null && isOption(attached)) throw wrong(`Expected parameter for option '${shown(o)}' but found '${attached}'`);
        if (attached !== null && !/^(true|false)$/i.test(attached)) throw wrong(`Invalid value for option '${shown(o)}': '${attached}' is not a boolean`);
        return put(o, attached === null || attached.toLowerCase() === "true" ? true : "false");
      }
      if (attached !== null) {
        // Its value is left out then, and the option it looks like comes next: --resume=-V.
        if (isOption(attached) && o.optional !== undefined) { args.splice(i + 1, 0, attached); added++; return put(o, o.optional); }
        if (isOption(attached)) throw wrong(`Expected parameter for option '${shown(o)}' but found '${attached}'`);
        return put(o, value(o, attached));
      }
      const next = args[i + 1];
      if (o.optional !== undefined) return put(o, next === undefined || next === "--" || isOption(next) ? o.optional : args[++i]!);
      if (next === undefined) throw wrong(`Missing required parameter for option '${shown(o)}' (${o.param})`);
      if (next === "--" || isOption(next)) throw wrong(`Expected parameter for option '${shown(o)}' but found '${next}'`);
      put(o, value(o, args[++i]!));
    };
    const eq = arg.indexOf("="), whole = byName.get(arg), named = eq > 0 ? byName.get(arg.slice(0, eq)) : undefined;
    if (whole) take(whole, null);
    else if (named) take(named, arg.slice(eq + 1));
    else if (together.test(arg)) {
      // Short options together, such as -Vp PROMPT; what follows -p is its prompt.
      for (let j = 1; j < arg.length; j++) {
        const o = byName.get("-" + arg[j]);
        if (o === undefined) { unmatched.push({ at: start + i - added, arg: "-" + arg.slice(j), within: arg }); break; }
        if (o.param === undefined && arg[j + 1] !== "=") { put(o, true); continue; }
        const own = arg.slice(j + 1);
        take(o, own === "" ? null : own.replace(/^=/, ""));
        break;
      }
    } else if (of === "" && (SUBCOMMANDS as string[]).includes(arg))
      return done(parsing(args.slice(i + 1), arg as Name, total + added, asked || got.has("help") || got.has("version")));
    else if (looksLikeOption(arg)) unmatched.push({ at: start + i - added, arg });
    else plain(arg, i);
  }
  return done(null);
}
/** A dash alone or before a number starts a word. */
const looksLikeOption = (arg: string): boolean => /^-(?!(?:\d+(?:\.\d*)?(?:[eE][+-]?\d+)?|0[xX][\da-fA-F]+)?$)/.test(arg);
/** Arguments that nothing takes: an option that isn't one of ours, with those that start like it, or a word, with the subcommands most like it. */
function unknown(all: readonly { readonly at: number; readonly arg: string; readonly within?: string }[], of: Name): Wrong {
  const first = all[0]!, list = all.map(u => `'${u.arg}'${u.within === undefined ? "" : ` (while processing option: '${u.within}')`}`).join(", "),
    s = all.length === 1 ? "" : "s";
  if (first.within !== undefined || looksLikeOption(first.arg)) {
    // What stands before the first letter doesn't count.
    const start = (first.arg.replace(/^[^\p{L}\p{Nl}\p{Sc}\p{Pc}\p{M}\p{Nd}\p{Cf}\0-\x08\x0e-\x1b\x7f-\x9f]+/u, "") || first.arg).slice(0, 2);
    const like = COMMANDS[of].options.filter(o => !o.hidden).flatMap(o => o.names).filter(n => n.replace(/^--?/, "").startsWith(start));
    return new Wrong(`Unknown option${s}: ${list}`, of, like.length === 0 ? null : "Possible solutions: " + like.join(", "));
  }
  const like = of === "" ? similar(first.arg).slice(0, 3).map(c => "jharness " + c) : [];
  return new Wrong(`Unmatched argument${s} ${s === "" ? "at" : "from"} index ${first.at}: ${list}`, of,
    like.length === 0 ? null : `Did you mean: ${like.length === 1 ? like[0] : `${like.slice(0, -1).join(", ")} or ${like.at(-1)}`}?`);
}
/** The subcommands that share pairs of letters with a word, the most alike first; of two as alike the later one. */
function similar(word: string): string[] {
  const pairs = (w: string): Map<string, number> => {
    const m = new Map<string, number>();
    for (let i = 0; i + 2 <= w.length; i++) m.set(w.slice(i, i + 2), (m.get(w.slice(i, i + 2)) ?? 0) + 1);
    return m;
  };
  const dot = (a: Map<string, number>, b: Map<string, number>): number => [...a].reduce((n, [k, v]) => n + v * (b.get(k) ?? 0), 0);
  const w = pairs(word.toLowerCase()), scores = new Map<number, string>();
  for (const c of SUBCOMMANDS) { const x = pairs(c), score = dot(w, x) / Math.sqrt(dot(w, w) * dot(x, x)); if (score > 0) scores.set(score, c); }
  return [...scores].sort(([a], [b]) => b - a).map(([, c]) => c);
}

const YELLOW = "\x1b[33m", END = "\x1b[39m\x1b[0m";
/** A command's help; with colors its option names and arguments in yellow, values in italics, and commands and actions in bold. */
export function help(color: boolean, of: Name = ""): string {
  const text = COMMANDS[of].help;
  if (!color) return text;
  const names = (s: string): string => s.replace(/(?<![\w-])-{1,2}[a-zA-Z][a-zA-Z-]*/g, n => YELLOW + n + END).replace(/=([A-Z]+)/g,
    "=\x1b[3m$1\x1b[23m\x1b[0m");
  const args = (s: string): string => s.replace(/(?<=\[)[A-Z]+(?=\])/g, n => YELLOW + n + END), bold = (s: string): string => `\x1b[1m${s}\x1b[21m\x1b[0m`;
  let part = "usage";
  return text.split("\n").map(l => {
    if (l === "") { part = part === "usage" ? "" : part; return l; }
    if (/^(Actions|Arguments|Commands|Options):$/.test(l)) { part = l; return l; }
    switch (part) {
      case "usage": return (of === "" ? names(l) : args(names(l))).replace(/^Usage: (jharness(?: [a-z]+)?)/, (_, c: string) => "Usage: " + bold(c));
      case "Options:": return /^ {2,6}-/.test(l) ? names(l.slice(0, 27)) + l.slice(27) : l;
      case "Arguments:": return args(l);
      case "Commands:": return l.replace(/^ {2}(\w+)/, (_, c: string) => "  " + bold(c));
      case "Actions:": return l.replace(/^ {2}(\w+)(?: (\S+))?/, (_, c: string, a?: string) => `  ${bold(c)}${a === undefined ? "" : ` ${YELLOW}${a}${END}`}`);
      default: return l;
    }
  }).join("\n");
}
/** What a wrong command line is answered with, on stderr. */
export const complaint = ({ error, suggestions, of }: { error: string; suggestions: string | null; of: Name }, color: boolean): string => {
  const said = escape(error);
  return `${color ? `\x1b[31m\x1b[1m${said}\x1b[21m\x1b[39m\x1b[0m` : said}\n${suggestions === null ? help(color, of) : suggestions + "\n"}`;
};
