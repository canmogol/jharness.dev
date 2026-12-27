// A hook made from a rule (spec 167, D-203), for the user to save or not: the model's reply is read, the hook is tested with every one of its api calls
// refused, and a yes to a question that shows its whole source writes it, never over another file. Hooks load only at the start.
import * as ProjectFolder from "../config/projectfolder.ts";
import { utf8 } from "../events/json.ts";
import * as P from "../events/paths.ts";
import { code } from "../events/safefs.ts";
import type { ApiServices } from "../host/apiservices.ts";
import type { Operation } from "../security/operation.ts";
import { deny } from "../security/permissions.ts";
import { folder, forChange, look, open, shown, type Scope } from "./extensionfiles.ts";
import { parse, ready, rules, test, type CaseResult, type Draft, type Rule } from "./hookfromrule.ts";
import type { Session } from "./session.ts";

/** The rules that /hook-from-rule lists: of the instruction files in the prompt now, then of the user's own. */
export const instructionRules = ({ instructions, promptParts: { userMd } }: Session): Promise<Rule[]> =>
  rules([...instructions.files, ...userMd === null || P.isBlank(userMd) ? [] : [{ name: "~/.jharness/JHARNESS.md", text: userMd }]]);
/** Why a hook can't go to the project's hooks here, or null. */
export const projectHookProblem = (s: Session): string | null => s.trusted ? null
  : "this project isn't trusted, so its hooks never load; leave out --project to save it to your own hooks";
const declined = (s: Session, rule: string, by: string, reason: string): void => s.publish("hook.declined", { rule, by, reason });

/** Reads the model's reply, tests the hook it drafted and says where it would be saved. Writes nothing. */
export async function draftHook(s: Session, rule: string, file: string | null, reply: string | null, forProject: boolean): Promise<Draft> {
  // In the home folder a hook for the project is one for every project, and is named so.
  const scope: Scope = forProject && !ProjectFolder.savesToUsers(s.home, s.workspace, "hooks") ? "project" : "user", r = await parse(reply);
  const proposed = { rule, file, scope }, none = { rule, scope, name: null, source: null, path: null, shown: null, results: [] };
  if (!("source" in r)) {
    const cannot = "cannot" in r ? r.cannot : null, reason = cannot ?? (r as { problem: string }).problem;
    s.publish("hook.proposed", { ...proposed, hookable: cannot === null, reason });
    declined(s, rule, cannot === null ? "reply" : "model", reason);
    return { ...none, cannot, problem: cannot === null ? "the model's reply: " + reason : null };
  }
  const base = scope === "user" ? s.home : s.workspace, { source, cases } = r;
  let { name } = r;
  // A hook of that name may be there already; the new one never replaces it.
  { using dir = opened(scope, base);
    for (let i = 2; dir && look(dir, name + ".js") !== null && i < 100; i++) name = `${r.name}-${i}`; }
  const at = shown(scope, "hooks") + name + ".js";
  s.publish("hook.proposed", { ...proposed, hookable: true, name, path: at, cases: cases.length, chars: source.length });
  const { files, bus, search, git = null } = s.services, agent = "hook-" + name;
  const refused: ApiServices = { files, bus, search, git, origin: () => ({ agent, turn: s.turns.current }), gate: {
    precheck: () => deny("a hook being tested can't call the api"), decide: async () => deny("a hook being tested can't call the api") } };
  let results: CaseResult[] = [], problem: string | null = null;
  try { results = await test(source, cases, js => s.runOnce(agent, js, refused)); }
  catch (e) { problem = "the hook doesn't load: " + ((e as Error).message || (e as Error).name); }
  const good = results.filter(c => c.passed).length, bad = cases.length - good, error = problem;
  if (problem === null && bad > 0) problem = `${bad} of ${cases.length} cases failed`;
  s.publish("hook.tested", { name, passed: good, failed: bad, cases: results.map(({ c: { expect, api, detail }, outcome, passed, reason }) =>
    ({ expect, api, outcome, passed, detail, ...reason !== null && { reason } })), ...error !== null && { error } });
  if (problem !== null) declined(s, rule, "tests", problem);
  return { rule, name, source, scope, path: P.resolve(folder(base, "hooks"), name + ".js"), shown: at, results, cannot: null, problem };
}
function opened(scope: Scope, base: string): ReturnType<typeof open> {
  try { return open(scope, base, "hooks", true); }
  catch { return null; } // the save says what is wrong with the folder
}
/** The question before it is saved, asked as a change of the configuration: the whole file, yes or no. */
export const hookQuestion = ({ name, shown, scope, source }: Draft): Operation =>
  ({ api: "saveHook", kind: "config", summary: `save hook ${name} to ${shown}`, detail: { name, scope, file: shown, text: source } });

/** Saves a tested hook after the user's yes. Says what to tell the user. */
export function saveHook(s: Session, d: Draft, yes: boolean): string {
  if (!ready(d)) return "Nothing to save.";
  if (!yes) {
    declined(s, d.rule, "user", "the user said no");
    return "Not saved; nothing was written.";
  }
  const trouble = d.scope === "project" ? projectHookProblem(s) : null;
  if (trouble !== null) {
    declined(s, d.rule, "trust", trouble);
    return `Not saved: ${trouble}.`;
  }
  try { writeHook(d.scope === "user" ? s.home : s.workspace, d.name!, d.source!, d.scope === "user"); }
  catch (e) {
    const why = `${d.shown}: ${code(e) === "EEXIST" ? "a file is there already" : (e as Error).message}`;
    declined(s, d.rule, "error", why);
    return `Not saved: ${why}.`;
  }
  s.publish("hook.saved", { name: d.name, scope: d.scope, path: d.shown, rule: d.rule });
  return `Saved ${d.shown}. Hooks load only at start, so restart jharness to use it.`;
}
/**
 * Writes a new hook file into base/.jharness/hooks: folders are made when they are missing and are never links, the user's isn't one that others can write (the
 * loader refuses such files), and the file is made new: 0600 for the user's, 0644 for a project's, like its other files.
 */
export function writeHook(base: string, name: string, source: string, user: boolean): void {
  const at = folder(base, "hooks");
  if (ProjectFolder.link(at) !== null) throw new Error(`${P.fileName(ProjectFolder.link(at)!)} is a link; JHarness writes hooks only into a real folder`);
  using dir = forChange(base, [".jharness", "hooks"], true)!;
  if (user && (dir.attributes().mode & 0o002) !== 0) throw new Error(`others can write ${at}; run chmod o-w on it`);
  // With its mode from the start, so that a user's hook is never readable by others.
  const fn = name + ".js", mode = user ? 0o600 : 0o644;
  using f = dir.createNew(fn, mode);
  try {
    f.write(utf8(source));
    dir.setPermissions(fn, mode, f.attributes().key);
  } catch (e) {
    dir.deleteFile(fn);
    throw e;
  }
}
