// The defined tools and the session's background processes (specs 028, 092, 093). A tool's request is checked first, then approved, then run in the OS sandbox.
import type { Fields } from "../../events/json.ts";
import * as P from "../../events/paths.ts";
import type { BuildOperations } from "../../process/buildoperations.ts";
import { asText } from "../../net/jsonfields.ts";
import { ApiError, optText, type Answer, type Call } from "./call.ts";

const MAX_WAIT_FOR = 200;
/** A request object, or the text that stands for its field `name`. */
const orText = async (c: Call, name: string, request: string | null): Promise<Fields> =>
  request !== null && !request.startsWith("{") ? { [name]: request } : c.args(request);

export async function tool(c: Call, name: string | null, request: string | null): Promise<Answer> {
  const { builds } = c.s, tool = name ?? "";
  if (!builds) throw new ApiError("tools are not available in this session");
  if (P.isBlank(tool)) throw new ApiError('api.tool needs a tool name first, such as api.tool("maven", {op: "test"}); api.tools() lists them');
  // Spec 092: background and waitFor are the call's, not the tool's fields.
  const { background = false, waitFor, ...a } = await orText(c, "op", request);
  if (typeof background !== "boolean") throw new ApiError('"background" must be true or false');
  if (waitFor !== undefined) {
    if (!background) throw new ApiError('"waitFor" goes with background: true');
    if (typeof waitFor !== "string" || waitFor === "" || waitFor.length > MAX_WAIT_FOR)
      throw new ApiError(`"waitFor" must be text of 1 to ${MAX_WAIT_FOR} characters that the output will contain`);
  }
  const asked = await builds.question(tool, a, background);
  // Spec 165: a tool run in a folder (spec 150) works in it.
  c.touchFolder(asText(asked.detail["folder"]));
  // The question comes along: what starts is what it showed, or nothing does.
  return c.run("build", asked.summary, asked.detail, () => c.outside(async () => background
    ? builds.startBackground(tool, a, c.origin.agent, waitFor ?? null, asked) : builds.toJson(asked.def, await builds.run(tool, a, asked))));
}

/** The defined tools, their operations and fields, and whether each can run here. */
export const tools = (c: Call): Promise<Answer> => c.run("read", "list tools", {}, () => c.s.builds?.list() ?? "[]");
export const processes = (c: Call): Promise<Answer> => c.run("read", "list background processes", {}, () => c.s.builds?.processesJson() ?? "[]");

function processesOf(c: Call): BuildOperations {
  if (!c.s.builds) throw new ApiError("background processes are not available in this session");
  return c.s.builds;
}
/** A background process's output, the latest or from an offset. */
export async function processOutput(c: Call, request: string | null): Promise<Answer> {
  const builds = processesOf(c), a = await orText(c, "id", request);
  for (const f of Object.keys(a)) if (f !== "id" && f !== "from") throw new ApiError(`unknown field "${f}"; expected id, from`);
  const id = optText(a, "id"), from = a["from"] ?? null;
  if (id === null || P.isBlank(id)) throw new ApiError('processOutput needs a process id, such as api.processOutput({id: "p1"})');
  if (from !== null && (!Number.isInteger(from) || (from as number) < 0))
    throw new ApiError('"from" must be a whole number of characters, such as the last result\'s next');
  return c.run("read", "read the output of " + id, { id }, () => builds.processOutput(id, from as number | null));
}
/** Stops a background process and what it started. */
export async function stopProcess(c: Call, id: string | null): Promise<Answer> {
  const builds = processesOf(c);
  if (id === null || P.isBlank(id)) throw new ApiError("stopProcess needs a process id, such as p1");
  return c.run("session", "stop " + id, { id }, () => builds.stopProcess(id));
}
