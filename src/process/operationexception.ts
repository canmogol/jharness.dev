import * as P from "../events/paths.ts";

/** A typed operation was rejected before anything ran: unknown op, bad field or unsafe argument. */
export class OperationException extends Error {}

/**
 * Whether a signal ended git, which then had no say: exit code 128 + N, N up to 64. git itself uses 129, for wrong arguments, and 255, for an ordinary error.
 */
export const killed = (r: { readonly exitCode: number }): boolean => r.exitCode > 129 && r.exitCode <= 128 + 64;
/** Whether what git said may end anywhere, in the middle of a name too, as it was stopped while it spoke. */
export const cutOff = (r: { readonly exitCode: number; readonly timedOut: boolean }, said: string): boolean => (r.timedOut || killed(r)) && said !== "" && !said.endsWith("\n");

const ended = (exitCode: number): string => "git ended with exit code " + exitCode;
/**
 * A refusal that repeats git's words, which may name any file. They aren't in its message until GitOperations has taken those out that name a hidden one (spec
 * 233), so a refusal that doesn't pass there is without them.
 */
export class GitSaid extends OperationException {
  /** @param cutStart whether the words start inside a line */
  constructor(private readonly before: string, private readonly exitCode: number, private readonly words: string, private readonly cutStart = false,
    private readonly after = "") { super(before + ended(exitCode) + after); }

  /** The same with more of our own words at its end. */
  followedBy(more: string): GitSaid { return new GitSaid(this.before, this.exitCode, this.words, this.cutStart, this.after + more); }
  /** @param message what of git's words may be shown */
  async shown(message: (words: string, cutStart: boolean, cutEnd: boolean) => Promise<string>): Promise<OperationException> {
    return new OperationException(this.before + (P.strip(await message(this.words, this.cutStart, cutOff({ exitCode: this.exitCode, timedOut: this.exitCode < 0 }, this.words))) || ended(this.exitCode)) + this.after);
  }
}
/** A refusal that says where a remote is, which can be a folder of the user's: that isn't in its message until GitOperations has asked whether it is hidden. */
export class SaysWhere extends OperationException {
  constructor(private readonly before: string, private readonly places: readonly string[], private readonly after: string) {
    super(before + places.map(() => "another place").join(", ") + after);
  }
  /** @param say how a place may be told */
  shown(say: (place: string) => string): OperationException { return new OperationException(this.before + this.places.map(say).join(", ") + this.after); }
}
/** A git that JHarness asked something, and that ran out of time before it answered: never read as an answer, whatever it is. */
export class OutOfTime extends OperationException {
  static while(ms: number, doing: string): OutOfTime { return new OutOfTime(`git ran out of time (${ms} ms) while ${doing}, so JHarness didn't go on`); }
}
/** What a git that was asked something was doing. */
export const SETTINGS = "looking up the repository's settings", LOOKING_AT_HEAD = "looking up HEAD";
/** An answer that came; one that didn't come stops the call. */
export function inTime<R extends { readonly timedOut: boolean; readonly durationMs: number }>(r: R, doing: string): R {
  if (r.timedOut) throw OutOfTime.while(r.durationMs, doing);
  return r;
}
