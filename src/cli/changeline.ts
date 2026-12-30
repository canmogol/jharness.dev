// The one line that `/diffs short` prints for a changed file in place of its diff (spec 260), from its file.changed event.
import type { Fields } from "../events/json.ts";
import { asBool, asText } from "../net/jsonfields.ts";
import { escape } from "./terminalsafe.ts";
import { cutTo, dropColumns, width, type Grouping } from "./width.ts";

/** The lines added and removed: ` (+12 −3)`. A diff's third line is its first hunk's; what comes after it is the file's own text, whatever it looks like. */
function counts(diff: readonly string[], whole: boolean): string {
  const [, , hunk, ...rest] = diff;
  if (hunk === undefined) return "";
  // A new or removed file is one hunk, whose head has the full count, also when the diff was cut.
  const [, removed = "1", added = "1"] = whole ? /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(hunk) ?? [] : [];
  if (whole) return ` (+${added} −${removed})`;
  const signs = (sign: string): number => rest.filter(l => l.startsWith(sign)).length, [, more] = /^\[(\d+) more diff lines\]$/.exec(rest.at(-1) ?? "") ?? [];
  return ` (+${signs("+")} −${signs("-")}${more === undefined ? "" : `, ${more} more diff lines`})`;
}
/**
 * `▸ edited src/app.ts (+12 −3)`, made safe to print and narrower than a window of so many columns (0 when that isn't known): a name that is too long loses
 * its start. null when there is nothing to say: the file has the text that it had, or it moved, which its new name's event says.
 */
export function changeLine(b: Fields, who: string, columns: number, g: Grouping): string | null {
  const diff = asText(b["diff"]).replace(/\n$/, "").split("\n"), from = asText(b["movedFrom"]), path = asText(b["path"]), gone = asBool(b["deleted"]);
  if (asText(b["movedTo"]) !== "" || !gone && from === "" && diff[0] === "") return null;
  const made = diff[0] === "--- /dev/null", what = from !== "" ? "moved" : gone ? "deleted" : made ? "created" : "edited",
    name = escape(from === "" ? path : `${from} to ${path}`), head = `▸ ${escape(who)}${what} `,
    tail = from === "" ? counts(diff, gone || made) : asBool(b["edited"]) ? ", with edits" : "";
  if (columns <= 1) return head + name + tail;
  const room = columns - 1 - width(head + tail, g), over = width(name, g) - room;
  // One column for the …, and one as a character two columns wide may stay whole at the cut.
  return cutTo(head + (over <= 0 ? name : "…" + dropColumns(name, over + 2, g)) + tail, columns - 1, g);
}
