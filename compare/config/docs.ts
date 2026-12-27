// Random settings and theme files: valid ones with keys and values changed, or their text.
import type { Gen } from "../../test/support/gen.ts";

/** JSON text that keeps how a number is written and allows a key twice. */
export type Raw = string | [string, Raw][] | Raw[];
const isEntries = (r: Raw): r is [string, Raw][] => Array.isArray(r) && (r as { obj?: boolean }).obj === true;
const object = (entries: [string, Raw][]): Raw => Object.assign(entries, { obj: true });

export function toRaw(v: unknown): Raw {
  if (Array.isArray(v)) return v.map(toRaw);
  if (typeof v === "object" && v !== null) return object(Object.entries(v).map(([k, x]) => [k, toRaw(x)]));
  return JSON.stringify(v);
}
export const toText = (r: Raw, space = ""): string => typeof r === "string" ? r
  : isEntries(r) ? `{${r.map(([k, v]) => `${JSON.stringify(k)}:${space}${toText(v, space)}`).join("," + space)}}` : `[${(r as Raw[]).map(x => toText(x, space)).join("," + space)}]`;

const NUMBERS = ["0", "1", "-1", "2", "3", "4", "5", "6", "10", "11", "16", "17", "100", "101", "200", "201", "499", "500", "501", "512", "600", "601", "1000", "1001", "1023", "1024", "2048",
  "3650", "3651", "4096", "8192", "8765", "30000", "30001", "32768", "65535", "65536", "100000", "150000", "150001", "200000", "1000000", "10000000", "52428800", "0.5", "0.95", "0.96", "0.15",
  "0.02", "0.6", "1.5", "5.0", "1000.5", "1e3", "1E4", "1e400", "-1e400", "-0", "-0.0", "1e-7", "0.00012", "12345678.9", "2147483647", "2147483648", "4294967297", "4294967396", "9223372036854775807",
  "9223372036854775808", "18446744073709551617", "-18446744073709551615", "123456789012345678901234567890", "3.75", "10000", "10000.01"];
const STRINGS = ["", " ", "\u00a0", "\ufeff", "a", "b c", "x\ny", "x\u0085", "\u0000", "ask", "plan", "auto", "deny", "wait", "allow", "accept-edits", "none", "steps", "all", "show", "hide", "on", "off", " auto ",
  "1h", "5m", "10m", "11m", "30s", "60s", "500ms", "100ms", "99ms", "0s", "007s", " 2m ", "2 m", "2M", "24h", "25h", "999999999999h", "1000000000000s", "10s", "9s", "61m", "31m",
  "1B", "0KB", "64KB", "64kb", "63KB", "4MB", "64MB", "65MB", "256MB", "512MB", "1GB", "32GB", "33GB", "8589934591GB", "8589934592GB", " 128mb\t", "12\u212ab", "100", "0100", "1.5GB",
  "anthropic", "openai-compatible", "claude-opus-5-6", "claude-fable-5-2", "claude-haiku-5-5", "local", "jev-latest", "ANTHROPIC_API_KEY", "not a name", "9KEY", "K".repeat(128), "K".repeat(129),
  "http://localhost:11434/v1", "http://localhost:11434/v1///", "https://api.x.example/v1/systemone", "HTTP://x/", "http://my_host/v1", "http://[::1]:80/", "http://1.2.3.4", "http://1.2.3", "http://h:99999999999/",
  "http://h/a b", "http://h/%zz", "http://h?q", "https://h/#f", "ftp://h/", "http://", "http:x", "//h/x", "http://u:p@h/", "http://é.example/", "http://h/é", "http://-h/", "http://h-/", "http://h.:8/",
  "~/.npm", "~/", "~/a/../b", "~", "/", "/tmp", "/usr/share/", "/etc/passwd", "/nope/x", "rel/x", "//usr//share", "~/.jharness", "~/.jharness/x", "~/.sdkman/", "/home", "~/./x", "/data\\x", "/a/" + "b".repeat(300),
  "*.java", "web/**", "src/{a", "src/{a,b}", "[", "[a", "[!a]", "[a-c]x", "[c-a]", "[a/]", "a\\", "{a,{b}}", "a[-]b", "[-a]", "/abs/**", "../x", "**/*.ts", "a\tb/[", "é{", "😀{x", "[]", "[^]", "[&&]", "[[]", "[a-",
  "maven", "npm", "test", "Maven", "run", "github.com", "GitHub.com/Acme", "github.com/a/b.git", "dc.corp/~jane/x", "https://x", "a.b.c", "localhost", "x.localhost", "mac.tail1.ts.net", "MAC.ts.net", "h:80", "gitlab", "bitbucket",
  "gopls", "/bin/sh", "sh -c", "Ctrl+G", "k".repeat(65), "default", "dracula", "my-theme", "Bad", "/my-site", "/my/", "/a/b", "AGENTS.md", "\ud800", "a\u2028b", "\"q\"\\", "<&>", "é", "\u001f\u007f", "x".repeat(80)];
const KEYS = ["model", "models", "sandbox", "timeouts", "agent", "permissions", "files", "ui", "http", "git", "offline", "mcp", "reviewer", "processes", "web", "plugins", "instructions", "folderInstructions", "languageServers",
  "checks", "main", "subagent", "plugin", "mode", "enabled", "command", "url", "args", "env", "timeout", "servers", "hosts", "credentials", "logBodies", "apiKey", "API_TOKEN", "apiKeyEnv", "maxTokens", "paths", "label", "tool", "op",
  "background", "waitFor", "folder", "price", "tiers", "above", "cacheWrite1h", "readable", "deny", "mounts", "go", "python", "java", "Go", "rust", "sandbox.MaxThreads", "sandboxPolicy", "hostAccess", "toString", "__proto__", "constructor", "1", "0",
  "", "é", "a b", "x-y", "text", "keyword", "name", "kind", "base", "colors", "title", "source", "tokenSecret", "secretEnv", "writable", "theme", "network", "languageId"];

export function scalar(g: Gen): Raw {
  switch (g.below(9)) {
    case 0: case 1: case 2: return g.of(NUMBERS);
    case 3: return g.of(["true", "false", "null"]);
    case 4: return g.of([[], object([]), ["1"], object([["a", "1"]]), [[]], ['"x"', '"x"'], ["null"]] as Raw[]);
    default: return JSON.stringify(g.of(STRINGS));
  }
}
const string = (g: Gen): string => JSON.stringify(g.of(STRINGS));
/** Changes one place in a document, deeper ones too. */
export function mutate(g: Gen, r: Raw): Raw {
  if (typeof r === "string") return g.below(4) === 0 ? scalar(g) : r.startsWith('"') ? string(g) : /^[-0-9]/.test(r) ? g.of(NUMBERS) : g.of(["true", "false", "null", '"true"', "1"]);
  if (isEntries(r)) {
    const out = [...r];
    const at = g.below(out.length), e = out[at], key = (): string => g.below(4) === 0 ? g.of(STRINGS) : g.of(KEYS);
    if (!e) return object([[key(), scalar(g)]]);
    switch (g.below(14)) {
      case 0: out.splice(at, 1); break;
      case 1: out.splice(at, 0, [key(), scalar(g)]); break;
      case 2: out[at] = [key(), e[1]]; break;
      case 3: out.push([e[0], scalar(g)]); break;
      case 4: out[at] = [g.of([e[0].toUpperCase(), e[0] + "s", e[0].slice(1), " " + e[0]]), e[1]]; break;
      case 5: out[at] = [e[0], scalar(g)]; break;
      case 6: { const o = out[g.below(out.length)]!; out[at] = [o[0], e[1]]; break; }
      default: out[at] = [e[0], mutate(g, e[1])];
    }
    return object(out);
  }
  const out = [...r as Raw[]], at = g.below(out.length);
  switch (out.length === 0 ? 1 : g.below(8)) {
    case 0: out.splice(at, 1); break;
    case 1: out.splice(at, 0, scalar(g)); break;
    case 2: out.push(out[at]!); break;
    case 3: while (out.length < g.of([5, 9, 11, 17, 21, 33, 65])) out.push(typeof out[at] === "string" && g.below(2) === 0 ? JSON.stringify("f" + out.length) : out[at]!); break;
    default: out[at] = mutate(g, out[at]!);
  }
  return out;
}
/** Breaks JSON text itself. */
export function garble(g: Gen, text: string): string {
  const at = g.below(text.length + 1), bit = g.of(["", "", "{", "}", "[", "]", ",", ":", "\"", "'", "\\", "/", "//x\n", "#", "-", "+", ".", "0", "00", "1e", "1.", ".5", "-x", "+1", "NaN", "-Inf", "-INF", "Infinity", "+I", "tru", "nullx", "é", "x", "$a", "€",
    "\n", "\r\n", "\r", "\t", "\u0000", "\u001e", "\u0085", "\u00a0", "\ufeff", "\\u12", "\\u12zz", "\\x", "\\ud800", "\\udc00", "\\ud83d\\ude00", "\ud800", "😀", "\\😀", " ", "abc", "12 34", "_", "x".repeat(300)]);
  return g.below(5) === 0 ? text.slice(0, at) : text.slice(0, at) + bit + text.slice(at + g.below(3));
}
