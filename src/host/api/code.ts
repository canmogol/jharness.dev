// api.code (spec 180, D-229): rename, organize imports, list code actions and apply one, through the language servers of spec 166.
// The server's WorkspaceEdit is a plan. Every path in it must be one that api.editFile could write; then the whole edit is asked as one write, and applied
// through checkpoints and file.changed, or not at all. An action's command is asked as a build, and each edit that the server sends while it runs is checked
// and asked again.
import { utf8, utf8Length, type Fields } from "../../events/json.ts";
import * as P from "../../events/paths.ts";
import { Breath } from "../../events/slices.ts";
import { Failed, type CommandResult, type Edit, type Uses } from "../../lsp/codeedits.ts";
import { HIDDEN, isCreated, read, Refused, type FileChange, type Plan } from "../../lsp/workspaceedits.ts";
import { MAX, type Matches } from "../../process/search.ts";
import type { Json } from "../../process/serverjson.ts";
import type { Target } from "../../security/filepolicy.ts";
import { PathError } from "../../security/workspace.ts";
import { MAX_BYTES, wrote, type Wrote } from "../checkpoints.ts";
import * as Diffs from "../diffs.ts";
import { locked } from "../filelocks.ts";
import * as Plain from "../plainfiles.ts";
import { drop, leave, type Kept } from "../kepttexts.ts";
import { inOrder } from "../planorder.ts";
import { ApiError, json, optText, quietly, type Answer, type Call } from "./call.ts";
import { holds, MAX_WRITE_BYTES } from "./files.ts";

const FIELDS = new Map([
  ["rename", ["column", "line", "newName", "op", "path", "symbol"]], ["organizeImports", ["op", "path"]],
  ["actions", ["column", "endColumn", "endLine", "line", "only", "op", "path"]], ["apply", ["id", "op"]],
]);
/** A file of a checked plan, with its workspace path as events and results name it. */
interface Checked extends FileChange { readonly rel: string; readonly movedFromRel: string | null }

export async function code(c: Call, request: string | null): Promise<Answer> {
  const { code } = c.s;
  if (!code) throw new ApiError("api.code isn't available here; the main agent and subagents have it");
  const a = await c.args(request), op = optText(a, "op"), fields = FIELDS.get(op ?? "");
  if (op === null || !fields) throw new ApiError('api.code needs op: "rename", "organizeImports", "actions" or "apply"');
  for (const f of Object.keys(a)) if (!fields.includes(f)) throw new ApiError(`api.code ${op} does not take "${f}" (takes: ${fields.join(", ")})`);
  let edit: Edit;
  try {
    if (op === "actions") {
      const t = target(c, a, false), line = position(a, "line"), column = position(a, "column"), endLine = position(a, "endLine"),
        endColumn = position(a, "endColumn"),
        only = optText(a, "only");
      if (line === null) throw new ApiError("api.code needs line (from 1)");
      return await c.run("read", `list code actions for ${t.display}:${line}`, { path: t.display }, async () =>
        json(await code.actions(t.path, line, column, endLine, endColumn, only)));
    } else if (op === "rename") {
      const t = target(c, a, true), newName = optText(a, "newName"), symbol = optText(a, "symbol"), line = position(a, "line"), column = position(a, "column");
      if (symbol !== null && (line !== null || column !== null)) throw new ApiError("rename takes symbol or line and column, not both");
      edit = await code.rename(t.path, { line, column, symbol }, newName, word => uses(c, word));
    } else if (op === "organizeImports") edit = await code.organizeImports(target(c, a, true).path);
    else {
      const id = optText(a, "id");
      if (id === null) throw new ApiError('apply needs the id of an action api.code({op: "actions", …}) listed');
      edit = await code.action(id);
    }
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
    refused(c, op, e.server, "edit", e.message);
    throw new ApiError("refused the language server's edit: " + e.message);
  }
  return apply(c, edit);
}

/** The file that a request names: one that the agent could write (rename, organize imports) or read (actions), never in a mount. */
function target(c: Call, a: Fields, writes: boolean): Target {
  const path = optText(a, "path");
  if (path === null) throw new ApiError("api.code needs a path");
  const t = c.s.files[writes ? "write" : "read"](path);
  if (t.mounted) throw new ApiError(path + " is in a mounted folder; language servers work on workspace files");
  return c.touch(t);
}
const MAX_INT = 2 ** 31 - 1;
function position(a: Fields, name: string): number | null {
  const n = a[name] ?? null;
  if (n !== null && (!Number.isInteger(n) || (n as number) < 1 || (n as number) > MAX_INT)) throw new ApiError(`"${name}" must be a whole number from 1`);
  return n as number | null;
}

/** Folders of installed packages: a rename opens nothing in them. */
const PACKAGES = ["node_modules", "bower_components", "site-packages", "dist-packages"];
/** Folders that often hold a build's output, and sometimes sources: searched after the others. */
const OUTPUTS = ["target", "build", "dist", "out"];
/**
 * Spec 225: the workspace files that hold a name that a rename changes, by api.grep's search. Outside a git repository, or without rg, that search
 * doesn't leave out ignored folders, whose many files come before `src`: so the project's likely sources are searched first, on their own.
 */
async function uses(c: Call, word: string): Promise<Uses> {
  const pattern = `(?:^|[^\\w$])${word.replaceAll("$", "\\$$")}(?:$|[^\\w$])`, { search } = c.s, others = new Set<string>(), breath = new Breath();
  const matched = (r: Matches): Set<string> => new Set(r.matches.map(m => P.resolve(c.root, m.path)));
  const project = matched(await search.grepOutside(pattern, [...PACKAGES, ...OUTPUTS], MAX)), all = await search.grep(pattern, c.root, { max: MAX });
  for (const p of matched(all)) {
    await breath.take();
    (P.names(P.relativize(c.root, p)).some(n => PACKAGES.includes(n)) ? others : project).add(p);
  }
  return { project: [...project], others: [...others], complete: !all.truncated, unsearched: (all.unsearched ?? []).map(p => P.resolve(c.root, p)) };
}

const refused = (c: Call, op: string, server: string | null, via: "edit" | "applyEdit", why: string): void =>
  c.publish("code.refused", { op, server: server ?? "", via, reason: why });

/** The policy's word on a file of a plan, asked as editFile and moveFile ask for theirs; a path through a link isn't the plan's file. */
function allowed(c: Call, f: FileChange): Target | null {
  const t = f.after === null ? c.s.files.delete(f.path) : c.s.files.write(f.path);
  return t.path === f.path ? t : null;
}
/** Every file of a plan checked: in the workspace, not through a link, not denied, not under .jharness/, not in a mount, small enough for /undo. */
async function checkPlan(c: Call, plan: Plan): Promise<Checked[]> {
  const rels = new Map<string, string>(), breath = new Breath();
  for (const f of plan.changes) {
    await breath.take();
    // The server chose the file, not the agent.
    if ([f.path, f.movedFrom].some(p => p !== null && c.s.files.hiddenAt(p))) throw new PathError(`the edit changes ${HIDDEN}; api.code doesn't apply that`);
    const t = allowed(c, f);
    if (!t) throw new PathError(f.path + " goes through a link; api.code edits only plain workspace paths");
    if (f.before !== null && utf8Length(f.before) > MAX_BYTES)
      throw new ApiError(`${t.display} is larger than ${MAX_BYTES} bytes, so that undo couldn't bring it back`);
    if (f.after !== null && utf8Length(f.after) > MAX_WRITE_BYTES)
      throw new ApiError(`the edit makes ${t.display} larger than ${MAX_WRITE_BYTES} bytes`);
    rels.set(f.path, t.display);
  }
  return plan.changes.map(f => ({ ...f, rel: rels.get(f.path)!, movedFromRel: f.movedFrom && (rels.get(f.movedFrom) ?? f.movedFrom) }));
}

const sum = (all: readonly Checked[]): number => all.reduce((n, f) => n + f.edits, 0);
const written = (all: readonly Checked[]): Checked[] => all.filter(f => f.after !== null);
function short(all: readonly Checked[]): string {
  const shown = written(all), edits = sum(all);
  const names = shown.slice(0, 3).map(f => f.rel).join(", ") + (shown.length > 3 ? ", …" : "");
  return `${shown.length}${shown.length === 1 ? " file" : " files"}, ${edits}${edits === 1 ? " edit" : " edits"} (${names})`;
}
/**
 * The question's detail. One file's `path`, so that saved rules and accept-edits count as for editFile; else every path in `paths`. Each rename in `moves`, so
 * that the action reviewer's rule checks and hooks see a rename's old name as a delete, as for moveFile. And the diff.
 */
async function detail(c: Call, all: readonly Checked[]): Promise<Fields> {
  const diff: string[] = [], moved = all.filter(f => f.movedFrom !== null);
  for (const f of written(all)) {
    if (f.movedFrom !== null) diff.push(`renamed ${f.movedFromRel} to ${f.rel}\n`);
    const before = f.movedFrom === null ? f.before : all.find(o => o.path === f.movedFrom)?.before ?? null;
    diff.push(await Diffs.unified(f.rel, before, f.after, c.signal));
  }
  return {
    ...all.length === 1 ? { path: all[0]!.rel } : { paths: all.map(f => f.rel) },
    ...moved.length > 0 && { moves: moved.map(f => ({ from: f.movedFromRel, to: f.rel })) },
    diff: diff.join(""),
  };
}

/** Asks for the edit's plan and applies it, then runs its command; one result for both. */
async function apply(c: Call, e: Edit): Promise<Answer> {
  let all: Checked[];
  try { all = await checkPlan(c, e.plan); }
  catch (x) {
    const why = c.said(x);
    refused(c, e.op, e.server, "edit", why);
    throw new ApiError("refused the language server's edit: " + why);
  }
  const { op, server, title } = e, note = e.note !== null && { note: e.note };
  let result: Fields = { op, server, title, files: [], edits: 0 };
  if (all.length === 0 && e.commandName === null) return c.run("read", title + ": nothing to change", {}, () => {
    if (e.unchanged.length > 0) applied(c, e, []);
    return json({ ...result, message: "nothing to change", ...note });
  });
  if (all.length > 0) {
    result = {
      op, server, title,
      files: written(all).map(f => ({ path: f.rel, edits: f.edits, ...isCreated(f) && { created: true },
        ...f.movedFrom !== null && { movedFrom: f.movedFromRel } })),
      edits: sum(all), ...note,
    };
    const r = await c.run("write", `${title} by ${server}: ${short(all)}`, await detail(c, all), async () => {
      await locked(all.map(f => f.path), c.signal, () => writePlan(c, e, all));
      return json(result);
    });
    if ("error" in r || e.commandName === null) return r;
  }
  const r = await c.run("build", `run ${server}'s command ${e.commandName} (${e.commandTitle})`,
    { op: `lsp ${server} ${e.commandName}`, server, command: e.commandName }, async () =>
    json({ ...result, command: await runCommand(c, e) }));
  return "error" in r && all.length > 0
    ? { error: `${r.error} (the action's edit of ${all.length} file${all.length === 1 ? "" : "s"} was applied before its command)` } : r;
}

/** Runs the edit's command; each edit that the server sends meanwhile is planned, checked, asked and applied like any other. */
async function runCommand(c: Call, e: Edit): Promise<Fields> {
  const from = performance.now(), done = { edits: 0 }, about = { server: e.server, command: e.commandName, title: e.commandTitle };
  const ended = (applyEdits: number, outcome: string, more: Fields = {}): void =>
    c.publish("code.command", { ...about, applyEdits, outcome, ...more, durationMs: Math.trunc(performance.now() - from) });
  let r: CommandResult;
  try { r = await c.s.code!.runCommand(e, w => serverEdit(c, e, w, done)); }
  catch (x) {
    if (!(x instanceof Failed)) throw x;
    // The edits that it sent and the user allowed were written; say so, here and in the event.
    ended(done.edits, "failed", { error: x.message });
    throw new ApiError(x.message + (done.edits === 0 ? "; none of its edits were applied"
      : `; ${done.edits}${done.edits === 1 ? " edit" : " edits"} it sent before were applied (/undo brings them back)`));
  }
  ended(r.applyEdits, "ok");
  return { name: e.commandName, title: e.commandTitle, edits: done.edits };
}
/** A workspace/applyEdit during a command: the same checks and a question of its own; the answer for the server. */
async function serverEdit(c: Call, e: Edit, edit: Json, done: { edits: number }): Promise<Fields> {
  let all: Checked[];
  try { all = await checkPlan(c, await c.s.code!.plan(e, edit)); }
  catch (x) {
    const why = c.said(x);
    refused(c, "applyEdit", e.server, "applyEdit", why);
    return { applied: false, failureReason: why };
  }
  if (all.length === 0) return { applied: true };
  const r = await c.run("write", `apply ${e.server}'s edit from its command ${e.commandName}: ${short(all)}`, await detail(c, all), async () => {
    await locked(all.map(f => f.path), c.signal, () => writePlan(c, e, all));
    return "applied";
  });
  if ("error" in r) return { applied: false, failureReason: r.error };
  done.edits++;
  return { applied: true };
}

/** Why a file of a checked plan may not be written now, or null: the checks of `checkPlan` again, and its text must be what the plan was made from. */
async function recheck(c: Call, f: Checked): Promise<string | null> {
  try { if (!allowed(c, f)) return f.rel + " goes through a link now; nothing was written"; }
  catch (e) { return `${f.rel} can't be written now (${c.said(e)}); nothing was written`; }
  let now: string | null | undefined;
  try { now = await read(c.root, f.path, Infinity); }
  catch (e) { if (!(e instanceof Refused)) throw e; }
  return now === f.before ? null : f.rel + " changed while the edit waited; nothing was written; ask the server again";
}

/** Whether the file has this text now, null for none. */
function has(c: Call, f: Checked, text: string | null): boolean {
  try { holds(c, f.path, f.rel, text === null ? null : utf8(text)); return true; }
  catch { return false; }
}
/**
 * Writes a checked plan, all or none. Right before writing, every file is checked again and must still hold the text that the plan was made from. Each is
 * then written or removed through checkpoints by plainfiles.ts, which follows no link and changes a file whole or not at all. A renamed file is under its new
 * name before the old one goes, so its text is always somewhere (planorder.ts). A failure puts back every file that the plan changed, a failure of its
 * checkpoint's record the file itself too, and records what is left, so that /undo stays consistent. A file that it didn't change is never touched again. Then
 * the events, and the server gets the new text.
 */
async function writePlan(c: Call, e: Edit, all: readonly Checked[]): Promise<void> {
  for (const f of all) {
    const why = await recheck(c, f);
    if (why === null) continue;
    refused(c, e.op, e.server, "edit", why);
    throw new ApiError(why);
  }
  c.live();
  const { checkpoints } = c.s, touched: Checked[] = [], breath = new Breath(), { order, spare } = inOrder(all), kept = new Map<string, Kept>();
  if (spare.size > 0 && !checkpoints) throw new ApiError("the edit swaps files' names, which needs the checkpoints of /undo; nothing was written");
  // Spec 227: a renamed file keeps its permission bits, and one that is put back after a failure gets its own again.
  const permissions = new Map<string, number>();
  try {
    for (const f of all) {
      await breath.take();
      const was = f.before === null ? null : Plain.keep(c.root, f.path);
      if (was) permissions.set(f.path, was.permissions);
    }
    for (const f of order) {
      const saved = await checkpoints?.beforeChange(c.turn, f.path, f.rel) ?? false;
      let left: Wrote;
      // A write or delete happens whole or leaves the file as it was, also when someone else created it meanwhile. So only the files that it changed are put
      // back, never one that this edit didn't write.
      try {
        if (spare.has(f.path)) kept.set(f.path, await checkpoints!.keepText(c.turn, f.rel, utf8(f.before!)));
        // Again, as other agents went on while this call waited.
        if (f.before !== null) holds(c, f.path, f.rel, utf8(f.before));
        const text = f.after === null ? null : utf8(f.after);
        if (text === null) Plain.remove(c.root, f.path, false);
        else Plain.write(c.root, f.path, text, f.before === null, { permissions: f.movedFrom === null ? null : permissions.get(f.movedFrom) ?? null });
        left = wrote(f.path, text);
      } catch (x) {
        // But where the old text is gone, as it couldn't be put back, the copy is the only one there is.
        const gone = x instanceof Plain.NotPlain && x.wrote, k = kept.get(f.path);
        if (saved && !gone) await quietly(checkpoints!.forget(c.turn, f.path));
        if (k && !gone) {
          drop(k);
          kept.delete(f.path);
        }
        throw x;
      }
      touched.push(f);
      await checkpoints?.afterChange(c.turn, f.path, left);
    }
  } catch (x) {
    const stays = await putBack(c, touched, all, permissions, kept), swapped = x instanceof Plain.NotPlain, why = (x as Error).message;
    if (swapped) refused(c, e.op, e.server, "edit", why);
    throw new ApiError(`IOException: couldn't write the edit (${swapped ? "refused: " : ""}${why}); ${stays}`);
  }
  // Each of these texts is under its new name by now.
  for (const k of kept.values()) drop(k);
  await checkpoints?.moved(c.turn, moves(all));
  for (const f of written(all)) {
    // It moved only when its old name is gone: the server may have made that anew, or moved the file back.
    const old = all.find(o => o.path === f.movedFrom && o.after === null);
    c.publish("file.changed", { path: f.rel, diff: await Diffs.unified(f.rel, f.movedFrom !== null ? null : f.before, f.after),
      ...old && { movedFrom: old.rel, ...old.before !== f.after && { edited: true } } });
  }
  for (const f of all) if (f.after === null) {
    const to = all.find(o => o.movedFrom === f.path)?.rel;
    c.publish("file.changed", { path: f.rel, diff: "", deleted: true, ...to !== undefined && { movedTo: to } });
  }
  // Before the server gets its answer: it makes the next edit of its command from the text it has.
  await c.s.code!.applied(e, { changes: all, edits: 0 });
  applied(c, e, all);
}
/** The files that an edit renamed, old name and new; two may come from one. */
const moves = (all: readonly Checked[]): [from: string, to: string][] => all.flatMap(f => f.movedFrom === null ? [] : [[f.movedFrom, f.path]]);
/**
 * Puts every touched file back as it was before the plan, then records it in the checkpoint. One that doesn't hold what this edit wrote any more has another
 * agent's or the user's work in it, and stays. So does a renamed file as long as its old name hasn't its text again, for then no other file has it. Gives what
 * became of them all, for the error.
 */
async function putBack(c: Call, touched: readonly Checked[], all: readonly Checked[], permissions: ReadonlyMap<string, number>,
  kept: ReadonlyMap<string, Kept>): Promise<string> {
  const { checkpoints } = c.s, done = new Set(touched), at = new Map(all.map(f => [f.path, f])), left: Checked[] = [], others: Checked[] = [], only: Checked[] = [];
  /** The file that this one was renamed from, when that isn't its own name and the plan has it. */
  const from = (f: Checked): Checked | undefined => f.movedFrom === f.path ? undefined : at.get(f.movedFrom ?? "");
  for (const f of touched.toReversed()) {
    const old = from(f), text = f.before === null ? null : utf8(f.before);
    let now: Wrote;
    try { holds(c, f.path, f.rel, f.after === null ? null : utf8(f.after)); }
    catch {
      others.push(f);
      continue;
    }
    if (old && !has(c, old, old.before) && !kept.has(old.path)) {
      only.push(f);
      continue;
    }
    try {
      const there = Plain.exists(f.path);
      if (text !== null) Plain.write(c.root, f.path, text, !there, { permissions: permissions.get(f.path) ?? null });
      else if (there) Plain.remove(c.root, f.path, false);
      now = wrote(f.path, text);
    } catch {
      left.push(f);
      continue;
    }
    // The file is back; only the checkpoint's record of it may be old, and /undo then asks before it restores the file.
    await quietly(checkpoints?.afterChange(c.turn, f.path, now));
  }
  const stays = [...left, ...others, ...only], found: string[] = [];
  for (const [path, k] of kept) {
    const f = at.get(path)!;
    if (has(c, f, f.before) || all.some(g => from(g) === f && has(c, g, g.after))) drop(k);
    else found.push(`the text that ${f.rel} had is in ${leave(k)}`);
  }
  // Each on its own: where one can't be saved, on a full disk, say, the others still count, and so does the error that names what stays.
  for (const f of stays) {
    const old = from(f);
    if (!old) continue;
    const moved = [[old.path, f.path]] as const, both = has(c, old, old.before);
    // Both have the text then. The old name's record says so, also when the plan didn't come to it; without a record, the new one counts as someone else's.
    if (both && (done.has(old) || await quietly(checkpoints?.beforeChange(c.turn, old.path, old.rel)))) await quietly(checkpoints?.copied(c.turn, moved));
    else if (!both && done.has(old)) await quietly(checkpoints?.moved(c.turn, moved));
    else await quietly(checkpoints?.stranded(c.turn, old, f.path, utf8(old.before!)));
  }
  const names = (l: readonly Checked[]): string => l.map(f => f.rel).join(", "), there = (f: Checked): boolean => Plain.exists(f.path);
  const changed = others.filter(f => f.after !== null && there(f)), gone = others.filter(f => f.after !== null && !there(f)), again = others.filter(f => f.after === null);
  return [
    ...left.length > 0 ? [`these couldn't be put back: ${names(left)}; /undo has their checkpoints`] : [],
    ...left.length === 0 && (stays.length === 0 || stays.length < touched.length) ? [`the ${stays.length === 0 ? "" : "other "}files it touched were put back`] : [],
    ...changed.length > 0 ? [`someone else changed these after the edit wrote them, so they were left with both changes: ${names(changed)}`] : [],
    ...gone.length > 0 ? [`someone else moved or removed these after the edit wrote them: ${names(gone)}`] : [],
    ...again.length > 0 ? [`someone else put something at these names after the edit removed them, and it stays: ${names(again)}`] : [],
    ...only.filter(there).map(f => `${f.rel} stays with the text that ${f.movedFromRel} had before the edit, as ${f.movedFromRel} hasn't got it back`), ...found,
  ].join("; ");
}
function applied(c: Call, e: Edit, all: readonly Checked[]): void {
  const files = written(all);
  c.publish("code.applied", {
    op: e.op, server: e.server, title: e.title, files: files.length, edits: sum(all), paths: files.slice(0, 20).map(f => f.rel),
    ...e.commandName !== null && { command: e.commandName }, ...e.unchanged.length > 0 && { unchanged: e.unchanged.length },
  });
}
