// The user's setup that the agent may add to: slash commands (spec 069), mounts (spec 082), custom agents (spec 080), saved functions (spec 079), skills
// (spec 122) and plugins (spec 268). Each change is checked, then always asked, showing the whole of it, and then made: planning.ts says how.
import type { Fields } from "../../events/json.ts";
import type { Kind } from "../../security/operation.ts";
import { asText } from "../../net/jsonfields.ts";
import type { Planning } from "../planning.ts";
import { planningOf } from "./agents.ts";
import { ApiError, optText, type Answer, type Call, type Later } from "./call.ts";
import * as P from "../../events/paths.ts";

/** A list that is only read. */
const list = (what: string, read: (p: Planning) => Later<string>) => async (c: Call): Promise<Answer> => {
  const p = planningOf(c);
  return c.run("read", "list " + what, {}, () => read(p));
};
export const commands = list("slash commands", p => p.commands());
export const customAgents = list("custom agents", p => p.customAgents());
export const functions = list("functions", p => p.functions());
export const skills = list("skills", p => p.skills());

interface Change {
  /** The question's summary and its detail. */
  check: (p: Planning) => Later<Fields>;
  /** Makes the change after the yes, held to that detail. */
  apply: (p: Planning, asked: Fields) => Later<string>;
  /** Whether the gate isn't asked first for the refusals that need no question; it is where `check` may load submitted code. */
  unchecked?: boolean;
  /** How it is decided; as a change to the user's setup, which always asks, when left out. */
  kind?: (asked: Fields) => Kind;
}
async function change(c: Call, { check, apply, unchecked = false, kind = () => "config" }: Change): Promise<Answer> {
  const p = planningOf(c), refused = unchecked ? null : c.precheck();
  if (refused) return refused;
  const { summary, ...asked } = await check(p), k = kind(asked);
  delete asked["user"];
  return c.run(k, asText(summary), asked, () => apply(p, asked));
}
// A JS command or a function is loaded once to check it, which may take a moment: outside this run's clock. Its calls while it loads go through this caller's
// gate.
const command = (remove: boolean) => (c: Call, request: string | null): Promise<Answer> => change(c, {
  check: p => c.outside(() => p.commandChange(request, remove, c.s.gate)), apply: (p, asked) => p.applyCommandChange(request, remove, c.s.gate, asked),
});
export const saveCommand = command(false), deleteCommand = command(true);

const savedFunction = (remove: boolean) => (c: Call, request: string | null): Promise<Answer> => change(c, {
  check: p => c.outside(() => p.functionChange(request, remove, c.s.gate)), apply: (p, asked) => p.applyFunctionChange(request, remove, c.s.gate, asked),
  // A project's function is decided like a write; a user's always asks.
  kind: asked => asked["user"] === false ? "write" : "config",
});
export const saveFunction = savedFunction(false), deleteFunction = savedFunction(true);

const agent = (remove: boolean) => (c: Call, request: string | null): Promise<Answer> => change(c, {
  check: p => p.agentChange(request, remove, c.origin.agent), apply: (p, asked) => p.applyAgentChange(request, remove, c.origin.agent, asked),
});
export const saveAgent = agent(false), deleteAgent = agent(true);

export const saveSkill = (c: Call, request: string | null): Promise<Answer> =>
  change(c, { check: p => p.skillChange(request), apply: (p, asked) => p.applySkillChange(request, asked) });
/** The check runs the plugin's code, and after the yes the plugin's first run is waited for: both outside this run's clock. */
export const savePlugin = (c: Call, request: string | null): Promise<Answer> => change(c, {
  check: p => c.outside(() => p.pluginChange(request, c.origin.agent)), apply: (p, asked) => c.outside(() => p.applyPluginChange(request, c.origin.agent, asked)),
});
/** Asks the user to make a folder readable, always. */
export const requestMount = (c: Call, request: string | null): Promise<Answer> =>
  change(c, { check: p => p.mountRequest(request), apply: (p, asked) => p.applyMount(request, asked), unchecked: true });

/** A skill's instructions and files, or one of its files. */
export async function skill(c: Call, name: string | null, options: string | null): Promise<Answer> {
  const p = planningOf(c), n = P.strip(name ?? "");
  if (n === "") throw new ApiError('skill needs a skill\'s name, such as api.skill("release-notes")');
  const o = await c.args(options);
  for (const f of Object.keys(o)) if (f !== "file") throw new ApiError(`unknown field "${f}"; expected file`);
  const file = optText(o, "file");
  return c.run("read", file === null ? "read the skill " + n : `read ${file} of the skill ${n}`, { name: n, file }, () => p.skill(c.origin.agent, n, file));
}
