import type { Fields } from "../events/json.ts";

/** A request the session refuses, with its HTTP status; the message is shown in the page as it is. */
export class Refused extends Error {
  constructor(readonly status: number, message: string) { super(message); }
  /** A bad value; IllegalArgumentException in the original. */
  static bad(this: void, message: string): Refused { return new Refused(400, message); }
  /** A request that the session can't take now; IllegalStateException in the original. */
  static notNow(this: void, message: string): Refused { return new Refused(409, message); }
}

type Said = string | Promise<string>;
/**
 * What the browser may do with a running session (spec 097, D-130), given only with the control link. The terminal implements it;
 * `jharness view` of a log has none, so its page stays read-only. Each method returns a short line for the page, or throws
 * Refused; any other error is a bug, of which the page learns nothing.
 */
export interface Control {
  /**
   * The state the page shows, as JSON: {"busy", "mode", "modes", "queued", "status", "questions": [{"id", "api", "summary", "kind",
   * "diff", "review", "text", "code", "choices"}]}; `status` is the line the header shows (spec 115).
   */
  state(): Said;
  /** A message for the main agent: it starts a turn, or waits for the running one to end. */
  send(text: string): Said;
  /** Stops the main agent's running turn, as Esc does. */
  stop(): Said;
  /** Answers a waiting question: y once, a always, n no. */
  answer(id: number, choice: string): Said;
  /** Switches the permission mode; auto is the terminal's only. */
  mode(mode: string): Said;
  /** Spec 098 (D-131): one of the panel actions, such as agent.stop or todo, with its fields in `args`. */
  act?(action: string, args: Fields): Said;
  /** Spec 100: a browser tried a pairing code from `host`; `voided` when wrong tries used it up. The terminal says so. */
  paired?(host: string, ok: boolean, voided: boolean): void;
  /**
   * Spec 145 (D-180): browser dictation. `op` is start (returns {"ok", "id"}), stop (the last pass; returns the whole text) or
   * cancel (with a reason such as no-permission). Returns JSON: {"ok", "id", "final", "draft", "done", "seconds"}.
   */
  dictation?(op: string, id: string | null, reason: string | null): Said;
  /**
   * Spec 145: the next 16 kHz mono 16-bit chunk of recording `id`, numbered from 0. Returns the live text as `dictation` does.
   * Refused for an unknown or ended recording (404), a chunk out of order (409), too much audio (413) or audio that arrives faster
   * than it can be spoken (429).
   */
  dictationChunk?(id: string, seq: number, pcm: Uint8Array): Said;
}
