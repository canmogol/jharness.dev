// Edits a rules file for /network allow|deny|remove (spec 011 AC-09), keeping other lines and comments.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { link } from "../config/projectfolder.ts";
import { isNotFound } from "../events/files.ts";
import { aloneNow } from "../events/privatefile.ts";
import { readText, reason } from "../events/readtext.ts";
import { line, rule, targetText, words, type Action, type Rule } from "./networkrules.ts";

/**
 * Throws when a project's rules file or its folder is a link: a project could bring one that leads to another file, so a
 * project's rules are never written through it. The rest of the path, and links in the user's own folder, are the user's choice.
 */
export function refuseLink(file: string): void {
  const l = link(file);
  if (l !== null) throw new Error(l + " is a link; JHarness doesn't write through it");
}
/** Appends `allow X` or `deny X`, after checking X; returns the line written. */
export function add(file: string, action: Action, target: string): string {
  const written = line(rule(action, target, file));
  mkdirSync(dirname(file), { recursive: true });
  aloneNow(dirname(file), () => {
    const text = read(file);
    writeFileSync(file, `${text}${text !== "" && !text.endsWith("\n") ? "\n" : ""}${written}\n`);
  });
  return written;
}
/** Removes every allow or deny line that names X, with the same port; says how many. */
export function remove(file: string, target: string): number {
  const wanted = rule("allow", target, file);
  // Without a folder there is no file, and nothing to remove.
  return existsSync(dirname(file)) ? aloneNow(dirname(file), () => without(file, wanted)) : 0;
}
function without(file: string, wanted: Rule): number {
  const lines = read(file).split("\n"), kept = lines.filter(l => {
    const [word = "", x = "", ...more] = words(l);
    if (more.length > 0 || !/^(allow|deny)$/i.test(word) || x === "") return true;
    let r: Rule;
    // Lines that can't be read stay; loading reports them.
    try { r = rule("allow", x, file); } catch { return true; }
    return targetText(r.target) !== targetText(wanted.target) || r.port !== wanted.port;
  });
  if (kept.length < lines.length) writeFileSync(file, kept.join("\n"));
  return lines.length - kept.length;
}
function read(file: string): string {
  try { return readText(file); }
  catch (e) { if (isNotFound(e)) return ""; throw new Error(reason(e, file)); }
}
