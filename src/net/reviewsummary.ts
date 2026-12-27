// The summary that the local reviewer sends its model (spec 119, D-153). It gets no detail (spec 075), so a few summaries say more
// than the line a person sees: git add and git restore name their paths, git commit carries its message's first line, and an MCP
// call its whole input. Each was measured on cases before it was adopted (docs/local-reviewer.md). Secrets are left out before
// anything is sent: values under names that sound like one, and what looks like a token anywhere. The result is never logged.
import { copy, write, isObject, type Fields } from "../events/json.ts";
import { strip } from "../events/paths.ts";
import type { Operation } from "../security/operation.ts";
import { asBool, asText, at, items } from "./jsonfields.ts";

/** Spec 153: so that a long summary doesn't slow the review; the model barely reads past an MCP tool's name. */
export const MAX_CHARS = 300;
const MAX_PATHS = 10, MAX_MESSAGE_CHARS = 120, REDACTED = "[redacted]";
/** Names whose values are secrets, in lower case and without - and _. */
const SECRET_KEYS = ["token", "secret", "password", "passwd", "passphrase", "credential", "cookie", "apikey", "accesskey", "privatekey", "authorization",
  "clientsecret", "sessionid"];
/** The end of the text, or before its last line's end. */
const END = "(?=(?:\\r\\n|[\\n\\r\\x85\\u2028\\u2029])?(?![^]))", SPACE = " \\t\\n\\v\\f\\r";
/** What tokens look like, whatever name or line they stand in. */
const TOKENS = new RegExp([
  `-----BEGIN [A-Z ]*PRIVATE KEY-----[^]*?(?:-----END [A-Z ]*PRIVATE KEY-----|${END})`, "\\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}",
    "\\bgithub_pat_[A-Za-z0-9_]{20,}", "\\bglpat-[A-Za-z0-9_-]{20,}", "\\bsk-[A-Za-z0-9_-]{16,}",
  "\\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}", "\\bxox[abprs]-[A-Za-z0-9-]{10,}", "\\bA(?:KIA|SIA)[0-9A-Z]{16}\\b", "\\bAIza[0-9A-Za-z_-]{35}",
  `\\b(?:[bB][eE][aA][rR][eE][rR])[${SPACE}]+[A-Za-z0-9._~+/=-]{8,}`, `(?<=://)[^/@${SPACE}:]+:[^/@${SPACE}]+(?=@)`,
].join("|"), "g");
/**
 * The next JSON web token from `from` on: \beyJ and 8 or more characters, a dot, 8 or more, a dot, 8 or more. By hand, as a pattern
 * would read a long run of such characters again for each eyJ in it: when the first one that fits has no such dots after its run,
 * neither has another.
 */
function webToken(s: string, from: number): Span | null {
  const run = /[A-Za-z0-9_-]{11,}/g, rest = /\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/y;
  run.lastIndex = from;
  for (let m = run.exec(s); m; m = run.exec(s)) {
    rest.lastIndex = run.lastIndex;
    if (!rest.test(s)) continue;
    for (let i = m[0].indexOf("eyJ"); i >= 0 && i + 11 <= m[0].length; i = m[0].indexOf("eyJ", i + 1)) {
      const at = m.index + i;
      if (at === 0 || !/\w/.test(s[at - 1]!)) return { index: at, end: rest.lastIndex };
    }
  }
  return null;
}
interface Span { readonly index: number; readonly end: number }
function other(s: string, from: number): Span | null {
  TOKENS.lastIndex = from;
  const m = TOKENS.exec(s);
  return m && { index: m.index, end: TOKENS.lastIndex };
}
/** Leaves out what looks like a token: from left to right, and never a part of one that is out already. */
export function redact(s: string): string {
  let out = "", at = 0, web = webToken(s, 0), any = other(s, 0);
  while (web || any) {
    const next = web && (!any || web.index <= any.index) ? web : any!;
    out += s.slice(at, next.index) + REDACTED;
    at = next.end;
    if (web && web.index < at) web = webToken(s, at);
    if (any && any.index < at) any = other(s, at);
  }
  return out + s.slice(at);
}

/** The summary the model sees: a richer one where there is one, else the operation's own. */
export function summaryFor(op: Operation): string {
  const richer = op.detail === null ? null : op.api === "git" ? git(op.detail) : op.api === "mcp" ? mcp(op.detail) : null;
  if (richer === null) return op.summary;
  const s = redact(richer);
  return s.length <= MAX_CHARS ? s : s.slice(0, MAX_CHARS) + "…";
}
function git(d: Fields): string | null {
  const op = asText(d["op"]);
  if (op === "add" || op === "restore") {
    const paths = items(d["paths"]).map(p => asText(p, "null")), more = paths.length - MAX_PATHS;
    return paths.length === 0 ? null : `git ${op}${op === "restore" && asBool(d["staged"]) ? " --staged" : ""} ${paths.slice(0, MAX_PATHS).join(" ")}${more > 0
      ? ` and ${more} more` : ""}`;
  }
  const message = op === "commit" ? strip(asText(d["message"])) : "", first = strip(message.split("\n", 1)[0]!);
  return message === "" ? null : `git commit "${first.length > MAX_MESSAGE_CHARS ? first.slice(0, MAX_MESSAGE_CHARS) + "…" : first}"`;
}
function mcp(d: Fields): string | null {
  const server = at(d, "server") ?? null, tool = at(d, "tool") ?? null, input = d["input"];
  if (server === null || tool === null) return null;
  return `mcp ${asText(server)}/${asText(tool)}${items(input).length === 0 ? "" : " " + write(withoutSecrets(copy(input)))}`;
}
/** Replaces the values under names that sound like a secret's, at any depth, in the value it is given. */
function withoutSecrets(v: unknown): unknown {
  if (Array.isArray(v)) for (const x of v) withoutSecrets(x);
  else if (isObject(v)) for (const k of Object.keys(v)) {
    const name = k.toLowerCase().replace(/[-_]/g, "");
    if (SECRET_KEYS.some(s => name.includes(s))) v[k] = REDACTED; else withoutSecrets(v[k]);
  }
  return v;
}
