// A session's deny list (D-318): made at the start of the user's files of protected files, the settings' files.deny and what is fixed, and made again by
// /extensions reload. All that asks it holds this object, so that a new list counts for file calls, searches, git, definitions and processes at once.
import { ConfigError, fail } from "../config/check.ts";
import type { FileSettings } from "../config/filesettings.ts";
import type { HostType } from "../events/eventtypes.ts";
import type { Fields } from "../events/json.ts";
import { DenyList, type Current, type Why } from "../security/denylist.ts";
import type { LinkedFiles } from "../security/linkedfiles.ts";
import * as Protected from "../security/protectedfiles.ts";
import type { DefinitionDeny } from "./denieddefinitions.ts";
import type { LinkWalk } from "./linkwalk.ts";

/** What a reload changes or tells besides the list itself. */
interface Session {
  readonly publish: (type: HostType, body: Fields) => void;
  readonly definitions: DefinitionDeny;
  readonly linked: LinkedFiles;
  readonly links: LinkWalk;
  /** For the main agent, with the user's next message. */
  readonly tellAgent: (note: string) => void;
}
const CHANGED = "[The user changed the list of protected files: some that were refused before may be open to you now, and others closed.]";
const same = (a: readonly Protected.Line[], b: readonly Protected.Line[]): boolean => {
  const texts = (all: readonly Protected.Line[]): string => JSON.stringify(all.map(l => [l.opens, l.glob]));
  return texts(a) === texts(b);
};

export class Protection implements Current {
  #files: Protected.Protected;
  #now: DenyList;
  #session: Session | null = null;
  /** Throws a ConfigError when a file is broken. */
  constructor(private readonly home: string, private readonly workspace: string, private readonly settings: Pick<FileSettings, "deny" | "projectDeny">,
    private readonly onSpent: () => void) {
    this.#files = Protected.load(home, workspace);
    this.#now = this.#made();
  }
  get now(): DenyList { return this.#now; }
  get lines(): readonly Protected.Line[] { return Protected.linesOf(this.#files); }
  #made(): DenyList { return new DenyList(this.settings.deny, { lines: this.lines, bounded: this.settings.projectDeny, onSpent: this.onSpent }); }

  /** Once the session's parts are there: writes the shipped file where there is none, tells what the user has to know, and lets reloads begin. */
  starts(s: Session): void {
    const { deny, projectDeny } = this.settings;
    this.#session = s;
    s.publish("files.protected", { by: "start", ...Protected.counts(this.#files) });
    this.#tell([...Protected.prepare(this.home, this.#files, deny.filter(g => !projectDeny.includes(g))), ...Protected.idleNews(this.home, this.#files, this.#now)]);
  }
  #tell(notices: readonly string[]): void { for (const notice of notices) this.#session?.publish("session.log_notice", { notice }); }

  /** Reads both files again. A broken one changes nothing. */
  reload(by: string): void {
    const s = this.#session ?? fail("the session is still opening"), before = this.lines;
    let next: Protected.Protected;
    try { next = Protected.load(this.home, this.workspace); }
    catch (e) {
      if (!(e instanceof ConfigError)) throw e;
      s.publish("files.protected", { by, ...Protected.counts(this.#files), error: e.message });
      this.#tell([`The list of protected files stays as it was: ${e.message}`]);
      return;
    }
    this.#files = next;
    const changed = !same(before, this.lines);
    // Also when only a comment came in: a refusal names the line where it stands now.
    this.#now = this.#made();
    s.definitions.use(this.lines);
    if (changed) {
      this.#heard = new Set();
      // What a link hid opens with the link. A search finds what the new list hides before the next call.
      s.linked.keep(link => this.#now.denied(link));
      s.links.changed();
      s.tellAgent(CHANGED);
    }
    s.publish("files.protected", { by, ...Protected.counts(next) });
    this.#tell([`${Protected.summary(next)}${changed ? "" : " Nothing changed."}`, ...Protected.idle(next, this.#now)]);
  }

  /** The lines that the user heard of since the list was made. */
  #heard = new Set<string>();
  /** Tells the user, once for each line, which line of which file the agent met. The path isn't told, as the call has it, and the log keeps this. */
  readonly refused = (why: Why): void => {
    // Nothing can be changed about it.
    if (why.by === "fixed") return;
    const folder = why.by === "line" && why.folder, key = why.by === "line" ? `${why.line.file} ${why.line.glob} ${folder}` : why.by;
    if (this.#heard.has(key)) return;
    this.#heard.add(key);
    const by = `A file was refused because of ${why.by === "line" ? `line ${why.line.at} of ${why.line.file}` : Protected.denies(why.by)}`;
    // Not at once: a call is being decided. The examples name nothing that may be hidden itself: the log and the canary would take it for the file's name.
    setImmediate(() => this.#tell([why.by === "line" ? by + this.#wayTo(why.line, folder, why.each) : by + "."]));
  };
  /** A path from the top belongs to one project, so its line goes into that project's own file; below the line that protects when that stands there too. */
  #wayTo({ file }: Protected.Line, folder: boolean, each: boolean): string {
    const { shown } = this.#files.project, into = file === shown ? ", add below that line" : ` in this project, add to ${shown}`,
      way = '"!/" and its path from the top of the project or of the mounted folder, such as', then = "Then type /extensions reload.";
    if (!folder) return `. To open it${into}: ${way} !/conf/dev.pem. ${then}`;
    if (each) return `, which protects each file in its folder by itself. To open one${into} a line for each protected folder down to it and one for the file: ${way} !/app/secrets then !/app/secrets/a. ${then}`;
    return `, which protects the whole folder that it is in. To open that folder${into}: ${way} !/app/secrets. What other lines protect in it stays protected. For a part of it alone add three: !/app/secrets then`
      + ` /app/secrets/* then !/app/secrets/a. ${then}`;
  }
}
