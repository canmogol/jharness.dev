// What the subcommands share: where they look, and how they end. Exit codes: 0 done, 1 a failure of what was asked, 2 a wrong argument.
import * as P from "../events/paths.ts";
import { userHome } from "../process/hostpaths.ts";
import type { SessionViewer } from "../web/viewer.ts";
import type { Given, Options } from "./options.ts";
import type { Output } from "./output.ts";
import * as Safe from "./terminalsafe.ts";
import type { Seams } from "./updatecommand.ts";

export interface Subcommand {
  readonly given: Given;
  /** jharness's own options before the subcommand; its --cwd and --home count where the subcommand has none. */
  readonly options: Options;
  readonly out: Output;
  readonly err: Output;
  readonly color: boolean;
  readonly home: string;
  readonly workspace: string;
  /** For tests, which show times in UTC and set the clock. */
  readonly utc: boolean;
  readonly now: () => number;
  /** Called once a view listens. */
  readonly viewing?: (v: SessionViewer) => void;
  /** Asks at the terminal and gives the line typed; null when there is none to ask at. */
  readonly ask: ((question: string) => Promise<string>) | null;
  /** From the first call on, a signal that would end the program (Ctrl-C, a closed window, kill) aborts this instead, so that nothing is left behind. */
  readonly ended: () => AbortSignal;
  /** For tests: another place for releases than ours, with other keys, and another program to update. */
  readonly update?: Partial<Seams>;
}
export type Run = (c: Subcommand) => Promise<number>;

export const places = ({ cwd, home }: Given, o: Options): { home: string; workspace: string } => ({
  home: P.absolute(String(home ?? o.home ?? userHome())), workspace: P.absolute(String(cwd ?? o.cwd ?? "")),
});
/** Writes lines with the controls that could reach the terminal made visible. */
export const say = (to: Output, ...lines: readonly string[]): void => { for (const l of lines) to.write(Safe.text(l) + "\n"); };
/** Texts written while more is read: waits for a slow reader now and then, so that a long log never piles up in memory. */
export class Paced {
  #n = 0;
  constructor(private readonly to: Output) {}
  /** Whether nobody reads any more (`| head`), so that the rest needn't be made. */
  get gone(): boolean { return this.to.gone === true; }
  /** Writes text that is safe to print already. */
  async raw(text: string): Promise<void> {
    this.to.write(text + "\n");
    if ((this.#n += text.length) < 256 * 1024) return;
    this.#n = 0;
    await this.to.flushed();
  }
}

/** Asks at the program's own terminal, a line at a time as the terminal reads it. */
export const atTerminal = (out: Output): Subcommand["ask"] => !process.stdin.isTTY || !process.stdout.isTTY ? null : async question => {
  out.write(question);
  let line = "";
  process.stdin.setEncoding("utf8");
  for await (const part of process.stdin) if ((line += part as string).includes("\n")) break;
  // Nothing more is read, so that it doesn't hold the program.
  process.stdin.destroy();
  return line;
};
