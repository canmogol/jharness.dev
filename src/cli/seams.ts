// What other parts add to the terminal UI: dictation (Ctrl+G) and the browser view (/view). Each is given to the Tui when it is made; without it the UI does
// without, and says so where a command would need it.
import type { Session } from "../agent/session.ts";
import type { KeyMap } from "./keys.ts";
import type { Tui } from "./tui.ts";

/**
 * Specs 111 and 147. It writes what was said into the prompt with `Tui.insertText`, notices with `Screen.notice`, and calls `Screen.redraw` when its rows
 * change.
 */
export interface Dictation {
  /** Its key: starts or stops recording. */
  toggle(): void;
  /** Esc: ends a recording, and says whether there was one. */
  cancel(): boolean;
  readonly active: boolean;
  /** Its rows above the status line, safe and colored; none when nothing goes on. */
  rows(frame: number, unicode: boolean, columns: number, rows: number): string[];
}
/** The key that ui.dictationKey names, or the usual one with a warning. */
export interface DictationKey { readonly name: string; readonly sequence: string; readonly warning: string | null }

/** The browser view that /view starts (specs 048, 097 and 100). */
export interface Viewer {
  readonly port: number;
  readonly url: string;
  /** Null when the page can only watch. */
  readonly controlUrl: string | null;
  /** With web.remote: the path it is served at, and its links. */
  readonly remote: { readonly path: string; readonly url: string; readonly controlUrl: string } | null;
  /** A new link that pairs one browser, once, and the code that a phone scans, for a terminal with or without colors. */
  pair(color: boolean): { readonly url: string; readonly code: string };
  close(): void | Promise<void>;
}
export interface Extras {
  readonly dictationKey?: (setting: string, keys: KeyMap) => DictationKey;
  readonly dictation?: (tui: Tui, session: Session) => Dictation | null;
  /** Starts the viewer; `control` is false on a dumb terminal, where the page only watches. An error with the code EADDRINUSE says that web.port is taken. */
  readonly viewer?: (tui: Tui, session: Session, control: boolean) => Promise<Viewer>;
}
