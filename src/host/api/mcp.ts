// api.mcp (spec 037, D-023, D-076): {server, tool, input, timeoutMs} calls a tool after approval; {list: true}, also with a server, lists the tools without
// asking.
import { isObject, type Fields } from "../../events/json.ts";
import { asBool } from "../../net/jsonfields.ts";
import { ApiError, json, optText, type Answer, type Call } from "./call.ts";

const FIELDS = ["input", "list", "server", "timeoutMs", "tool"], MAX_TIMEOUT = 600_000, SHOWN = 80;

export async function mcp(c: Call, request: string | null): Promise<Answer> {
  const { mcp } = c.s;
  if (!mcp?.any) throw new ApiError('no MCP servers are set up (add them to "mcp" in ~/.jharness/settings.json)');
  const a = await c.args(request);
  for (const f of Object.keys(a)) if (!FIELDS.includes(f)) throw new ApiError(`api.mcp does not take "${f}" (takes: ${FIELDS.join(", ")})`);
  const server = optText(a, "server"), tool = optText(a, "tool"), list = asBool(a["list"]);
  if (list || tool === null) {
    if (!list) throw new ApiError('api.mcp needs a "tool", or {list: true} to see the tools');
    mcp.list(server);
    return c.run("read", "list MCP tools" + (server === null ? "" : " of " + server), {}, () => json(mcp.list(server)));
  }
  const input = a["input"] ?? null;
  if (server === null) throw new ApiError('api.mcp needs a "server"');
  if (input !== null && !isObject(input)) throw new ApiError('"input" must be an object of the tool\'s arguments');
  const asked = mcp.check(server, tool);
  const timeout = timeoutOf(a), text = input === null ? "{}" : await json(input);
  const summary = `mcp ${server}/${tool}${text === "{}" ? "" : " " + (text.length > SHOWN ? text.slice(0, SHOWN) + "…" : text)}`;
  return c.run("mcp", summary, { server, tool, op: `${server}/${tool}`, input: input ?? {} }, async () =>
    json(await c.outside(() => {
      // Settings read again may have given the name to another server, for which the user didn't say yes.
      if (mcp.servers.get(server) !== asked) throw new ApiError(`the MCP server ${server} changed while its question waited; nothing was called. Call it again to ask anew`);
      return mcp.call(server, tool, input, timeout);
    })));
}
function timeoutOf(a: Fields): number | null {
  const t = a["timeoutMs"];
  if (t === undefined) return null;
  if (!Number.isInteger(t) || (t as number) < 1 || (t as number) > MAX_TIMEOUT)
    throw new ApiError(`"timeoutMs" must be a whole number from 1 to ${MAX_TIMEOUT}`);
  return t as number;
}
