// The mcp section (spec 037, D-023, D-076): the MCP servers the agent may call through api.mcp. Only the user's own settings
// may set it; a project's is always ignored.
import { isBlank } from "../events/paths.ts";
import { duration, fail, sorted } from "./check.ts";
import { SECRET } from "./gitsettings.ts";
import { isObject, isText, type Node, type Obj } from "./jsonread.ts";
import { MINUTE, SECOND } from "./units.ts";

interface Common {
  readonly name: string;
  /** In milliseconds. */
  readonly timeout: number;
}
export interface StdioServer extends Common {
  /** A program on PATH, and its arguments. */
  readonly command: string;
  readonly args: readonly string[];
  readonly env: ReadonlyMap<string, string>;
  /** Variable to secret name. */
  readonly secretEnv: ReadonlyMap<string, string>;
  /** Folders below the home it may write, as ~/… */
  readonly writable: readonly string[];
  readonly url: null;
}
export interface HttpServer extends Common { readonly command: null; readonly url: string; readonly tokenSecret: string | null }
export type McpServer = StdioServer | HttpServer;
/** The servers by name. */
export type McpSettings = ReadonlyMap<string, McpServer>;

const NAME = /^[a-z][a-z0-9-]{0,31}$/, VARIABLE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/, KEYS = ["command", "args", "env", "secretEnv", "writable", "url", "tokenSecret", "timeout"];
export const DEFAULT_TIMEOUT = MINUTE, MAX_TIMEOUT = 10 * MINUTE;

export function parse(n: Node | undefined, source: string): McpSettings {
  const out = new Map<string, McpServer>();
  if (n === undefined) return out;
  if (!isObject(n)) fail(source + ': "mcp" must be an object with "servers"');
  for (const [key, servers] of n) {
    if (key !== "servers") fail(`${source}: mcp.${key} is not a known setting (known: servers)`);
    if (!isObject(servers)) fail(source + ": mcp.servers must be an object of server name to server");
    for (const [name, v] of servers) out.set(name, server(name, v, `${source}: mcp.servers.${name}`));
  }
  return out;
}

function server(name: string, n: Node, where: string): McpServer {
  if (!NAME.test(name)) fail(where + ": server names use lower-case letters, digits and '-', such as github");
  if (!isObject(n)) fail(where + ' must be an object with "command" or "url"');
  for (const k of n.keys()) if (!KEYS.includes(k)) fail(`${where}.${k} is not a known setting (known: ${sorted(KEYS)})`);
  const command = text(n, "command", where), url = text(n, "url", where);
  if ((command === null) === (url === null)) fail(where + ' needs exactly one of "command" (a stdio server) or "url" (an HTTP server)');
  if (command !== null && (command.includes("/") || isBlank(command))) fail(where + ".command must be a program name looked up on PATH, such as npx, not a path");
  if (url !== null && !/^https?:\/\/[^ \t-\r/]+(\/[^ \t-\r]*)?$/.test(url)) fail(where + ".url must be an http or https URL");
  if (url !== null && ["args", "env", "secretEnv", "writable"].some(k => n.has(k))) fail(where + ': args, env, secretEnv and writable are for stdio servers ("command")');
  if (command !== null && n.has("tokenSecret")) fail(where + '.tokenSecret is for HTTP servers ("url"); use secretEnv for a stdio server');
  const args = strings(n.get("args"), where + ".args"), env = names(n.get("env"), where + ".env", false), secretEnv = names(n.get("secretEnv"), where + ".secretEnv", true);
  const writable = homeFolders(strings(n.get("writable"), where + ".writable"), where), tokenSecret = text(n, "tokenSecret", where);
  if (tokenSecret !== null && !SECRET.test(tokenSecret)) fail(where + ".tokenSecret must be the name of a secret, such as DOCS_TOKEN");
  const timeout = !n.has("timeout") ? DEFAULT_TIMEOUT
    : duration(n.get("timeout"), SECOND, MAX_TIMEOUT) ?? fail(where + ".timeout: expected a duration from 1s to 10m, such as 60s");
  return command !== null ? { name, command, args, env, secretEnv, writable, url: null, timeout } : { name, command, url: url!, tokenSecret, timeout };
}
export function homeFolders(writable: string[], where: string): string[] {
  if (writable.some(w => !w.startsWith("~/") || w.includes("..") || w.length < 3)) fail(where + ".writable entries are folders below your home, written as ~/…");
  return writable;
}
function text(n: Obj, key: string, where: string): string | null {
  const v = n.get(key);
  return v === undefined ? null : isText(v) ? v : fail(`${where}.${key} must be a string`);
}
function strings(n: Node | undefined, where: string): string[] {
  if (n === undefined) return [];
  return Array.isArray(n) && n.every(x => isText(x) && !x.includes("\0")) ? n as string[] : fail(where + " must be a list of strings");
}
function names(n: Node | undefined, where: string, secrets: boolean): Map<string, string> {
  const out = new Map<string, string>();
  if (n === undefined) return out;
  if (!isObject(n)) fail(`${where} must map variable names to ${secrets ? "secret names" : "strings"}`);
  for (const [k, v] of n) {
    if (!VARIABLE.test(k) || !isText(v) || secrets && !SECRET.test(v)) fail(`${where}.${k}: expected ${secrets ? "a secret name" : "a string value"}`);
    out.set(k, v);
  }
  return out;
}
