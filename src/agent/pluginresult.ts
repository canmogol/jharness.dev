// What one plugin run returned (spec 128, D-167): {state, display, emit, actions}, checked against the caps as a whole, so a result that breaks one changes
// nothing. Text for the display is made one line without control or format characters; the terminal escapes it again and the browser sets it with textContent.
import { pluginEvent } from "../events/bus.ts";
import { type Exact, Num, parsing, utf8, write, writing } from "../events/json.ts";
import { isBlank } from "../events/paths.ts";
import { chunkEnd, inSlices } from "../events/slices.ts";

const MAX_STATE_BYTES = 64 * 1024, MAX_LINE = 200, MAX_BADGE = 20, MAX_ROWS = 20, MAX_ROW = 300, MAX_EMIT = 10, MAX_ACTIONS = 5, MAX_LABEL = 40,
  MAX_SEND = 4000;
const TONES = ["normal", "dim", "accent", "ok", "warn", "error"] as const;
const ACTION_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

export interface Row { readonly text: string; readonly tone: typeof TONES[number] }
export interface Display { readonly line: string; readonly badge: string; readonly rows: readonly Row[] }
export interface Action { readonly id: string; readonly label: string; readonly kind: "send" | "run";
  /** The message the user may send. */ readonly send?: string }
export interface PluginResult {
  /** The new state as JSON text; null clears it, undefined keeps it. */
  readonly state?: string | null;
  /** The new display; null clears it, undefined keeps it. */
  readonly display?: Display | null;
  /** The events to publish, as JSON, each checked for this plugin's plugin.NAME.* type. */
  readonly emit: readonly string[];
  /** The new actions, or null to keep the last ones. */
  readonly actions: readonly Action[] | null;
}

type Obj = Map<string, Exact>;
const no = (what: string): never => { throw new Error(what); };
/** Refuses names that aren't `known`; `what` is the kind of field. */
function only(o: Obj, what: string, ...known: string[]): void {
  for (const k of o.keys()) if (!known.includes(k)) no(`unknown ${what} field "${k}" (known: ${known.join(", ")})`);
}
const list = (v: Exact | undefined, max: number, otherwise: string): Exact[] => (v ?? null) === null ? [] : Array.isArray(v) && v.length <= max ? v
  : no(otherwise);

/** Parses a run's value: null (nothing returned) or an object. An Error says what is wrong. */
export async function parse(plugin: string, json: string): Promise<PluginResult> {
  let root: Exact;
  try { root = await inSlices(parsing(json)); }
  catch { return no("the result is not JSON"); }
  if (root === null) return { emit: [], actions: null };
  if (!(root instanceof Map)) return no(`the result must be an object such as {display: {line: '...'}}, not ` +
    `${Array.isArray(root) ? "array" : root instanceof Num ? "number" : typeof root}`);
  only(root, "result", "state", "display", "emit", "actions");
  let state: string | null | undefined;
  if (root.has("state")) {
    state = root.get("state") === null ? null : (await inSlices(writing(root.get("state")))).join("");
    if (state !== null && (state.length > MAX_STATE_BYTES || utf8(state).length > MAX_STATE_BYTES)) no("state is larger than 64 KB as JSON");
  }
  const d = root.get("display"), emit: string[] = [], shown = d === undefined || d === null ? d : displayOf(d);
  for (const e of list(root.get("emit"), MAX_EMIT, `emit must be a list of at most ${MAX_EMIT} events`)) {
    const raw = (await inSlices(writing(e))).join("");
    pluginEvent(plugin, raw);
    emit.push(raw);
  }
  return { ...state !== undefined && { state }, ...shown !== undefined && { display: shown }, emit,
    actions: (root.get("actions") ?? null) === null ? null : actionsOf(root.get("actions")) };
}
function displayOf(d: Exact): Display {
  if (!(d instanceof Map)) return no("display must be an object: {line, badge, rows}");
  only(d, "display", "line", "badge", "rows");
  return {
    line: text(d.get("line"), MAX_LINE, "display.line"), badge: text(d.get("badge"), MAX_BADGE, "display.badge"),
    rows: list(d.get("rows"), MAX_ROWS, `display.rows must be a list of at most ${MAX_ROWS} rows`).map(row => {
      if (typeof row === "string") return { text: text(row, MAX_ROW, "a row"), tone: "normal" };
      if (!(row instanceof Map)) return no("a row is a string or {text, tone}");
      only(row, "row", "text", "tone");
      const t = text(row.get("text"), MAX_ROW, "a row's text"), tone = row.get("tone") ?? "normal";
      return { text: t, tone: TONES.find(x => x === tone) ?? no("a row's tone is one of " + TONES.join(", ")) };
    }),
  };
}
function actionsOf(v: Exact | undefined): Action[] {
  const ids = new Set<string>();
  return list(v, MAX_ACTIONS, `actions must be a list of at most ${MAX_ACTIONS} actions`).map(a => {
    if (!(a instanceof Map)) return no("an action is {id, label} plus send for a message the user may send");
    only(a, "action", "id", "label", "send");
    const id = a.get("id"), send = a.get("send") ?? null;
    if (typeof id !== "string" || !ACTION_ID.test(id) || ids.has(id)) return no("each action needs its own id of lower-case letters, digits and '-'");
    ids.add(id);
    const label = text(a.get("label"), MAX_LABEL, "an action's label");
    if (label === "") no("each action needs a label");
    if (send === null) return { id, label, kind: "run" };
    if (typeof send !== "string" || isBlank(send) || send.length > MAX_SEND) return no(`an action's send is a message of 1 to ${MAX_SEND} characters`);
    return { id, label, kind: "send", send };
  });
}
/** One line without control or format characters, at most `max` characters; missing is empty. */
function text(v: Exact | undefined, max: number, what: string): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "object" && !(v instanceof Num)) return no(what + " must be text");
  const all = typeof v === "string" ? v : write(v);
  let s = "";
  // In pieces, so that what is far too long is refused at its start.
  for (let from = 0; from < all.length && trimmed(s).length <= max; from = chunkEnd(all, from)) s = squeezed(s + all.slice(from, chunkEnd(all, from)));
  s = trimmed(s);
  return s.length > max ? no(`${what} is longer than ${max} characters`) : s;
}
/** White space runs become one space; control and format characters (bidi controls too) go. */
export const clean = (s: string): string => trimmed(squeezed(s));
const squeezed = (s: string): string => s.replace(/[\t-\r\x1c-\x1f\p{Z}]+/gu, " ").replace(/\p{C}+/gu, "").replace(/ {2,}/g, " ");
const trimmed = (s: string): string => s.replace(/^ | $/g, "");
