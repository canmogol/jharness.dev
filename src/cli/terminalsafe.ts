// Makes text safe to print (specs 021 and 022): replies, files and tool output may hold escape sequences that would rewrite the user's terminal.

/** C0 and C1 controls, DEL, and the Unicode bidi controls, which can reorder what the reader sees. */
const UNSAFE = /[\0-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, LIVE = /[\0-\x08\x0b-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const hex = (c: string, digits: number): string => c.charCodeAt(0).toString(16).padStart(digits, "0");
const NAMES: Readonly<Record<string, string>> = { "\n": "\\n", "\r": "\\r", "\t": "\\t", "\x1b": "\\e" };
const visible = (c: string): string => NAMES[c] ?? (c <= "\x9f" ? "\\x" + hex(c, 2) : "\\u" + hex(c, 4));

/** One line of text: line ends and tabs as \n and \t, ESC as \e, other controls as \xNN, bidi controls as \uNNNN. */
export const escape = (s: string): string => s.replace(UNSAFE, visible);
/** A line of JSON. A raw control can only be inside a string of it, so it stays JSON with the same value. */
export const escapeJson = (line: string): string => line.replace(UNSAFE, c => "\\u" + hex(c, 4));
/** Live output: line ends and tabs stay, and a carriage return goes, so that a reply can't overwrite a line that is shown already. */
export const text = (s: string): string => s.replace(LIVE, c => c === "\r" ? "" : visible(c));
