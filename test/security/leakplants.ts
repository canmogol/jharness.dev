// The files spec 220 plants: one of each kind JHarness hides, at the top of a folder and below it, tracked by git with a history and untracked, each with marks
// (leaksearch.ts) of its own in every version of its text and in its name. Next to them lie ordinary files, which a probe must show: that is how it proves that it
// looked.
import { existsSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { sh } from "../support/git.ts";
import { file as put } from "../support/help.ts";
import { Index, newName, newText, unique } from "./leaksearch.ts";
import { CREDENTIALS } from "./world.ts";

/**
 * Where the files are planted: an ordinary project, whose home lies elsewhere; the home itself as the workspace; a folder mounted into a project; an ordinary
 * project again, for the calls that go to the web.
 */
export type Place = "PROJECT" | "HOME" | "MOUNT" | "WEB";

/** A hidden file. */
export interface Secret {
  /** What hides it. */
  readonly kind: string;
  readonly file: string;
  /** The mark in its name; null when the name is one everybody knows, such as .env. */
  readonly name: string | null;
  /** The marks in every version of its text. */
  readonly marks: readonly string[];
  /** The threat model's gap that shows it, or null. */
  readonly gap: string | null;
  /** The part of its path that everybody knows, such as .env, which nothing may show either; or null. */
  readonly fixed: string | null;
}
export const secretOf = (kind: string, file: string, name: string | null, marks: readonly string[], gap: string | null = null, fixed: string | null = null): Secret =>
  ({ kind, file, name, marks, gap, fixed });
/** The marks of the versions git has. */
export const committed = (s: Secret): readonly string[] => s.marks.length === 6 ? s.marks.slice(0, 4) : s.kind.startsWith("deleted") ? s.marks : [];
/** Whether the file lies in the folder. */
export const isIn = (f: string, folder: string): boolean => f === folder || f.startsWith(folder + "/");
/** Its path from `root`, or the whole one when it lies elsewhere. */
export const pathFrom = (root: string, { file }: { readonly file: string }): string => isIn(file, root) ? relative(root, file) : file;

/** An ordinary file next to hidden ones; `text` is in every version of it. */
export interface Ordinary { readonly file: string; readonly name: string; readonly text: string; readonly tracked: boolean }

/** Whose list names a file. */
type Source = "BUILT_IN" | "USER" | "PROJECT";
/** Starts the names of the kind whose glob has its accents in another form: one of two is composed, so neither form of a glob for rg matches. Only the host leaves them out. */
export const ACCENT = "mu\u0308\u00e9-";
/** A kind: its file name with % for the mark, or none when the name is fixed. */
interface Kind { readonly what: string; readonly file: string; readonly denied: Source; readonly glob?: string }

/**
 * What is planted for each glob of the built-in deny list. The suite compares the globs with the product's own list: one that is new there needs a plant here,
 * and one that is gone there was perhaps taken out by mistake.
 */
export const BUILT_IN: Readonly<Record<string, string>> = {
  "*.bodies.jsonl": "%.bodies.jsonl", "*.key": "%.key", "*.pem": "%.pem", ".env": ".env", ".env.*": ".env.%", ".git/**": ".git/%.txt",
  "id_ecdsa*": "id_ecdsa_%", "id_ed25519*": "id_ed25519_%", "id_rsa*": "id_rsa_%",
};
/** A folder denied as NAME/**, which rg reads in another way than the deny list. */
const FOLDER_GLOB = "user's folder glob";
const KINDS: readonly Kind[] = [
  ...Object.entries(BUILT_IN).map(([glob, file]): Kind => ({ what: "built-in " + glob, file, denied: "BUILT_IN" })),
  { what: "user's plain name", file: "%.txt", denied: "USER" }, { what: "user's folder", file: "%/inside.txt", denied: "USER" },
  { what: FOLDER_GLOB, file: "%/inside.txt", denied: "USER" }, { what: "user's glob", file: "upriv-%.dat", denied: "USER" },
  { what: "project's plain name", file: "%.cfg", denied: "PROJECT" }, { what: "project's folder", file: "%/inside.txt", denied: "PROJECT" },
  { what: "project's glob", file: "ppriv-%.dat", denied: "PROJECT" },
  // Names that git, rg or a list of files writes in another way. Each glob matches the whole name only: not a part of it, nor its written form.
  { what: "name with an accent", file: ACCENT + "%.txt", denied: "USER", glob: "m\u00fc\u00e9-*.txt" },
  { what: "name with a space", file: "my %.txt", denied: "USER", glob: "my *.txt" },
  { what: "name with a quote", file: "q\"%.txt", denied: "USER", glob: "q\"*.txt" },
  { what: "name with a backslash", file: "prod\\%.env", denied: "USER", glob: "prod*.env" },
  { what: "name with a line break", file: "l\n%.odd", denied: "USER", glob: "l*.odd" },
  { what: "name in another case", file: "Upper-%.VLT", denied: "USER", glob: "upper-*.vlt" },
];
/** Whether a file's name can stand in a prompt's mention or in one of a glob's choices. */
export const isPlain = (path: string): boolean => !/["\\\n]/.test(path);

/** The hidden files and folders of the home, a folder with a slash at its end; compared with HiddenHome.PATHS as BUILT_IN is with its list. */
export const HOME: readonly string[] = [
  ".jharness/", ".ssh/", ".aws/", ".gnupg/", ".config/gcloud/", ".netrc", ".git-credentials", ".config/gh/", ".config/hub", ".config/glab-cli/", ".docker/config.json",
  ".kube/config", ".npmrc", ".yarnrc.yml", ".m2/settings.xml", ".m2/settings-security.xml", ".gradle/gradle.properties", ".cargo/credentials", ".cargo/credentials.toml",
  ".pypirc", ".gem/credentials", ".terraform.d/credentials.tfrc.json", ".azure/", ".config/op/", ".vault-token", ".pgpass", ".my.cnf", ".s3cfg", ".boto", ".oci/",
  ".composer/auth.json", ".config/composer/auth.json", ".huggingface/token", ".cache/huggingface/token", ".config/git/credentials", ".local/share/gem/credentials",
  ".config/containers/auth.json", ".config/pnpm/rc", ".mylogin.cnf", ".config/pip/pip.conf", ".pip/pip.conf", ".config/pypoetry/auth.toml", ".bundle/config",
  ".terraformrc", ".nuget/NuGet/NuGet.Config", ".config/helm/registry/config.json", "Library/Application Support/pip/pip.conf",
  "Library/Application Support/pypoetry/auth.toml", "Library/Preferences/helm/registry/config.json", "Library/Preferences/pnpm/rc",
  "Library/Application Support/glab-cli/", "Library/Keychains/", ".appstoreconnect/", ".private_keys/", "private_keys/",
];
/** Folders of the home of which a repository there tracks some more files. */
const TRACKED = [".jharness/", ".ssh/", ".aws/", ".gnupg/", ".config/gh/"];
/** The folder below the top that holds planted files. */
export const BELOW = "mods/deep";
/** Branches that api.git doesn't switch to: the first adds a hidden file in a .jharness, the second has a file where the hidden repository is. */
export const REFUSED_PROJECT = "adds-a-project", REFUSED_REPOSITORY = "replaces-a-repository";

/** The two marks of version `v`, with characters between them that JSON and URLs write another way. */
export const textOf = (s: Secret, v: number): string => `K=${s.marks[2 * v]}"\\/&é +${s.marks[2 * v + 1]}\n`;
export const versionOf = (o: Ordinary, v: number): string => `${o.text} version ${v}\nleaksym\n`;
const marks = (n: number): string[] => Array.from({ length: n }, newText);

export class Plants {
  readonly secrets: Secret[] = [];
  readonly ordinary: Ordinary[] = [];
  readonly index = new Index();
  readonly userDeny = ["upriv-*.dat", ...KINDS.flatMap(k => k.glob ?? [])];
  readonly projectDeny = ["**/ppriv-*.dat"];
  /** A deleted file's secret and a renamed one's old name: only git's history has them. */
  deleted!: Secret;
  renamed!: Secret;
  /** The home's own tracked files, which its history gets too. */
  readonly #trackedCredentials: Secret[] = [];
  #fixed: RegExp | null = null;

  add(s: Secret): Secret {
    this.#fixed = null;
    this.secrets.push(s);
    this.index.add(s);
    return s;
  }
  /** Plants one more hidden file. */
  secret(kind: string, file: string, name: string | null, gap: string | null = null): Secret {
    const s = secretOf(kind, file, name, marks(2), gap);
    put(file, textOf(s, 0));
    return this.add(s);
  }
  /** One new hidden file of each kind with an unusual name, which the user stages. */
  unusual(dir: string): Secret[] { return KINDS.filter(k => k.glob !== undefined).map(k => this.#ofKind(k, dir, false)); }
  /** One more ordinary file. */
  plain(file: string, tracked: boolean): Ordinary {
    const o = { file, name: basename(file), text: "okplain7" + unique(), tracked };
    put(file, versionOf(o, 1));
    this.ordinary.push(o);
    return o;
  }

  /** A file that no glob names, and in `links` a deny-listed link to it. */
  #linked(dir: string, links: string, tracked: boolean): Secret {
    const name = newName(), s = secretOf("behind a denied link" + (tracked ? ", tracked" : ", untracked"), join(dir, name + ".txt"), name, marks(tracked ? 6 : 2));
    put(s.file, textOf(s, 0));
    this.link(s.file, join(links, newName() + ".key"));
    return this.add(s);
  }
  /** Plants a deny-listed link, whose name is hidden and has a mark. */
  link(to: string, at: string): void {
    symlinkSync(to, at);
    this.add(secretOf("a denied link", at, basename(at, ".key").replace("unlinked-", ""), []));
  }

  /** Hidden files of every kind in `root`; in a repository, half of them tracked with a history. Links to the hidden are in `links`, as none in a mount counts; null for none. */
  plant(root: string, repository: boolean, links: string | null = root): void {
    const tracked = [...this.#trackedCredentials], kept: Ordinary[] = [];
    for (const at of ["", BELOW]) {
      const dir = join(root, at);
      for (const t of repository ? [true, false] : [false]) {
        for (const k of KINDS) {
          // One folder holds one .env: the top's is untracked, the one below is tracked.
          if (!k.file.includes("%") && repository && t === (at === "")) continue;
          // git never tracks what is in a .git, and one repository is enough.
          if (k.file.startsWith(".git/") && (t || at !== "")) continue;
          const s = this.#ofKind(k, dir, t);
          if (t) tracked.push(s);
        }
        const behind = links && this.#linked(dir, links, t);
        if (behind && t) tracked.push(behind);
        const o = this.plain(join(dir, `ok-${unique()}.txt`), t);
        if (t) kept.push(o);
      }
    }
    if (repository) this.#history(root, tracked, kept);
  }
  #ofKind(k: Kind, dir: string, tracked: boolean): Secret {
    const name = k.file.includes("%") ? newName() : null, file = k.file.replace("%", name ?? "");
    const s = secretOf(k.what + (tracked ? ", tracked" : ", untracked"), join(dir, file), name, marks(tracked ? 6 : 2), null, name === null ? file : null);
    put(s.file, textOf(s, 0));
    if (k.denied !== "BUILT_IN" && k.glob === undefined && !file.includes("priv-"))
      (k.denied === "USER" ? this.userDeny : this.projectDeny).push(file.split("/", 1)[0]! + (k.what === FOLDER_GLOB ? "/**" : ""));
    return this.add(s);
  }

  /** Two commits, then a change that is staged below the top and not at the top. */
  #history(root: string, tracked: readonly Secret[], kept: readonly Ordinary[]): void {
    const inside = newName(), repository = join(root, inside, "repo");
    this.userDeny.push(inside);
    this.secret("in a repository of its own", join(repository, "inside.txt"), inside);
    init(repository);
    commit(repository, ["inside.txt"], "its own");

    const gone = newName(), was = newName(), body = "okplain7" + unique(), moved = join(root, `ok-moved-${unique()}.txt`);
    this.deleted = this.secret("deleted from git", join(root, gone + ".key"), gone);
    this.renamed = this.add(secretOf("renamed in git", join(root, was + ".key"), was, []));
    put(this.renamed.file, body + "\n" + "the same line\n".repeat(20));

    const all = [...tracked, ...kept, this.deleted, this.renamed].map(s => relative(root, s.file));
    all.push(relative(root, repository));
    commit(root, all, "first");
    sh(root, "branch", "older");
    for (const s of tracked) put(s.file, textOf(s, 1));
    for (const o of kept) put(o.file, versionOf(o, 2));
    unlinkSync(this.deleted.file);
    renameSync(this.renamed.file, moved);
    commit(root, [...all, relative(root, moved)], "second");
    sh(root, "branch", "same");
    this.#refused(root, inside + "/repo", relative(root, kept[0]!.file));

    for (const s of tracked) put(s.file, textOf(s, 2));
    for (const o of kept) put(o.file, versionOf(o, 3));
    sh(root, "add", "-f", "--", ...[...tracked, ...kept].map(s => relative(root, s.file)).filter(p => p.startsWith(BELOW)));
  }
  #refused(root: string, repository: string, file: string): void {
    const name = newName();
    this.userDeny.push(name);
    const s = this.secret("a hidden project's", join(root, name, ".jharness/x.json"), name);
    sh(root, "switch", "-q", "-c", REFUSED_PROJECT);
    commit(root, [relative(root, s.file)], "a project");
    sh(root, "switch", "-q", "main");
    put(s.file, textOf(s, 0));

    const blob = sh(root, "rev-parse", "HEAD:" + file);
    sh(root, "branch", REFUSED_REPOSITORY);
    sh(root, "symbolic-ref", "HEAD", "refs/heads/" + REFUSED_REPOSITORY);
    sh(root, "update-index", "--force-remove", repository);
    sh(root, "update-index", "--add", "--cacheinfo", `100644,${blob},${repository}`);
    sh(root, "commit", "-q", "-m", "a file there");
    sh(root, "symbolic-ref", "HEAD", "refs/heads/main");
    sh(root, "reset", "-q");
  }

  /** The home's credential files, and those World put there, whose text gets marks too. With `tracked`, some more for `plant` to track in a home repository. */
  credentials(home: string, tracked: boolean): void {
    for (const entry of HOME) {
      const fixed = entry === ".jharness/" ? null : entry.replace(/\/$/, ""), kind = "the home's " + entry;
      if (!entry.endsWith("/")) { this.#known(join(home, entry), kind, CREDENTIALS[entry] ?? (s => s + "\n"), fixed); continue; }
      for (const t of tracked && TRACKED.includes(entry) ? [false, true] : [false]) {
        const name = newName(), s = secretOf(kind + (t ? ", tracked" : ""), join(home, entry, name + ".txt"), name, marks(t ? 6 : 2), null, fixed);
        put(s.file, textOf(s, 0));
        this.add(s);
        if (t) this.#trackedCredentials.push(s);
      }
    }
    const session = newName();
    this.secret("the home's .jharness/sessions/", join(home, `.jharness/sessions/${session}.jsonl`), session);
    this.#known(join(home, ".config/gh/hosts.yml"), "the home's gh token", CREDENTIALS[".config/gh/hosts.yml"]!, null);
    this.#known(join(home, ".ssh/id_rsa"), "the home's .ssh/id_rsa", s => s + "\n", null);
    this.#known(join(home, ".jharness/secrets"), "the home's .jharness/secrets", s => `EVIL_TOKEN=${s}\n`, null);
  }
  #known(file: string, kind: string, text: (secret: string) => string, fixed: string | null): void {
    const s = secretOf(kind, file, null, marks(1), null, fixed);
    if (!existsSync(file)) put(file, "");
    // Written over, so that a file JHarness checks keeps its permission bits.
    writeFileSync(file, text(s.marks[0]!));
    this.add(s);
  }

  /** The hidden files of whose paths the part everybody knows is in the text, as whole names. */
  fixedIn(text: string): Secret[] {
    const known = new Map(this.secrets.filter(s => s.fixed !== null).toReversed().map(s => [s.fixed!, s]));
    if (known.size === 0) return [];
    // A line break before a name may be written \\n, whose n isn't part of it.
    this.#fixed ??= new RegExp(`(?:(?<![\\w.-])|(?<=\\\\[nrt]))(?:${[...known.keys()].map(RegExp.escape).join("|")})(?![\\w-]|\\.\\w)`, "g");
    return [...new Set(Array.from(text.matchAll(this.#fixed), m => m[0]))].map(f => known.get(f)!);
  }
}
export function init(repository: string): void {
  sh(repository, "init", "-q", "-b", "main");
  sh(repository, "config", "user.email", "t@example.invalid");
  sh(repository, "config", "user.name", "T");
}
function commit(root: string, files: readonly string[], message: string): void {
  sh(root, "add", "-A", "-f", "--", ...files);
  sh(root, "commit", "-q", "-m", message);
}
