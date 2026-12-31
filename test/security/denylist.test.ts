import { afterEach, describe, expect, test } from "bun:test";
import { heapStats } from "bun:jsc";
import { BUILD_FOLDERS, DenyList, READS_IGNORE_CASE, isBuildFolder } from "../../src/security/denylist.ts";
import { FilePolicy } from "../../src/security/filepolicy.ts";
import { canonical, glob, GlobError, valid } from "../../src/events/glob.ts";
import * as P from "../../src/events/paths.ts";
import * as Spelling from "../../src/security/spelling.ts";
import { atOnce, inSlices } from "../../src/events/slices.ts";
import { Workspace } from "../../src/security/workspace.ts";
import { longestWait, spent } from "../support/holds.ts";
import { all, chmod, cleanUp, dir, file, Gen, link, MAC, none, refused, temp } from "../support/help.ts";

afterEach(cleanUp);

const nfc = (s: string): string => s.normalize("NFC"), nfd = (s: string): string => s.normalize("NFD");
const list = (...globs: string[]): DenyList => new DenyList(globs);
const withCase = (globs: string[], ignoreCase: boolean): DenyList => new DenyList(globs, { ignoreCase });
const denied = (d: DenyList, p: string, what = p): void => expect(d.denied(p), what).toBe(true);
const open = (d: DenyList, p: string, what = p): void => expect(d.denied(p), what).toBe(false);
/** Denied by its path, in the workspace and by a walk's check. */
const deniedEveryWay = (d: DenyList, p: string): void => {
  denied(d, p);
  expect(d.deniedEntry(p), "entry " + p).toBe(true);
  expect(d.deniedInWorkspace(p, none), "workspace " + p).toBe(true);
};
/** Whether a walk that asks about each folder on the way, then the entry itself, finds one denied. */
const walked = (d: DenyList, p: string): boolean => P.names(p).some((_, i, n) => d.deniedEntry(n.slice(0, i + 1).join("/")));

// Such names come out of archives made on Windows.
test("a name with a backslash is also read as a path", () => {
  const d = list("secrets/**", "conf/db.yml");
  for (const p of ["secrets\\prod.key", "secrets\\old\\a", "a\\.env", "x/a\\id_rsa", "conf\\db.yml", "a/secrets\\b"]) deniedEveryWay(d, p);
  for (const p of ["secrets2\\a", "a\\b", "x\\conf", "\\"]) open(d, p);
  // Not where a match gives something back, or in a list that means only what it says.
  expect(DenyList.only(["secrets/**"]).denied("secrets\\prod.key")).toBe(false);
});

describe("DenyListUnicodeTest", () => {
  test("theFormsDiffer", () => {
    expect(nfc("données")).not.toBe(nfd("données"));
    expect(nfc("*.clé")).not.toBe(nfd("*.clé"));
  });
  test("aComposedFolderGlobDeniesADecomposedName", () => {
    const d = list(nfc("données/**"));
    for (const p of ["données/a.txt", "données", "sub/données/x/y"].map(nfd)) {
      denied(d, p);
      expect(d.deniedInWorkspace(p, none)).toBe(true);
    }
    expect(d.deniedEntry(nfd("données"))).toBe(true);
    expect(d.deniedEntry(nfd("données/a.txt"))).toBe(true);
    open(d, nfd("donnees/a.txt"));
  });
  test("aDecomposedFolderGlobDeniesAComposedName", () => {
    const d = list(nfd("données/**"));
    for (const p of ["données/a.txt", "données", "sub/données/x/y"].map(nfc)) {
      denied(d, p);
      expect(d.deniedInWorkspace(p, none)).toBe(true);
    }
    expect(d.deniedEntry(nfc("données"))).toBe(true);
    open(d, nfc("donnees/a.txt"));
  });
  test("aComposedNameGlobDeniesADecomposedName", () => {
    const d = list(nfc("*.clé"));
    for (const p of ["a.clé", "x/y/b.clé"].map(nfd)) deniedEveryWay(d, p);
    open(d, nfd("a.cle"));
  });
  test("aDecomposedNameGlobDeniesAComposedName", () => {
    const d = list(nfd("*.clé"));
    for (const p of ["a.clé", "x/y/b.clé"].map(nfc)) deniedEveryWay(d, p);
    open(d, nfc("a.cle"));
  });
  test("aCharacterClassMatchesEitherForm", () => {
    const d = list(nfc("[é]tat"), nfd("caf[é]"));
    for (const p of ["état", "café"]) { denied(d, nfc(p)); denied(d, nfd(p)); }
  });
  test("aDecomposedBuildFolderAboveADeniedNameStillDenies", () => {
    expect(list(nfc("données/**")).deniedInWorkspace(nfd("données/target/x"), all)).toBe(true);
  });
  // NFC lengthens a composition exclusion (U+0958 becomes two characters); it never narrows what is denied.
  test("compositionExclusionsMatchAsWritten", () => {
    for (const c of ["\u0958", "\u0344", "\uFB2A"]) {
      expect(nfc(c)).not.toBe(c);
      const d = list("secret-?.txt", `key[${c}]`, `dir${c}/**`);
      for (const p of [`secret-${c}.txt`, "key" + c, "a/key" + c, `dir${c}/x`, "dir" + c]) deniedEveryWay(d, p);
      denied(d, nfc("dir" + c) + "/x");
    }
  });
});

describe("DenyListLineBreakTest", () => {
  test("namesWithLineBreaksAreMatched", () => {
    const d = list("vault/**", "secret*");
    for (const p of ["vault/a\nb", "vault/\uFFFD: \nx", "vault/a\rb", "x/a\n.key", "secret\nfile", "a b/.env.local"]) denied(d, p);
    for (const p of ["vault", "x/a\n.key", "secret\nfile"]) expect(d.deniedEntry(p), p).toBe(true);
    open(d, "notes\ntxt");
    expect(d.deniedEntry("notes\ntxt")).toBe(false);
  });
  test("contentsWithLineBreaksOfADeniedFolderAreDenied", () => {
    const d = list("a/vault", "b/v**t");
    for (const p of ["a/vault/x\ny", "a/vault/x\ny/z", "a/vault/x\r\ny", "b/v\nx/t/f", "b/vault/x\ny"]) denied(d, p);
    open(d, "a/vaults/x\ny");
  });
  // Java's own trouble with LC_ALL=C; here the names, and a file on disk, have to come through it too.
  test("namesWithLineBreaksAreMatchedWithAnAsciiFileNameEncoding", () => {
    const t = temp(), ws = dir(t, "ws");
    file(ws + "/clé\n.key");
    const code = `
      const { DenyList } = await import(${JSON.stringify(import.meta.dir + "/../../src/security/denylist.ts")});
      const { readdirSync } = await import("node:fs");
      const d = new DenyList(["vault/**", "secret*", "cl\\u00e9*"]);
      const say = [d.denied("vault/a\\nb"), d.denied("x/a\\n.key"), d.denied("secret\\nfile"), !d.denied("notes\\ntxt"),
        d.deniedEntry("x/a\\n.key"), !d.deniedEntry("notes\\ntxt"), readdirSync(${JSON.stringify(ws)}).every(n => d.denied(n))];
      console.log(JSON.stringify(say));`;
    const r = Bun.spawnSync([process.execPath, "-e", code], { env: { LC_ALL: "C", PATH: "/usr/bin:/bin", HOME: t } });
    expect(r.stdout.toString().trim(), r.stderr.toString()).toBe(JSON.stringify(Array(7).fill(true)));
  });
  // The answers come from JHarness's own Java: see jdk-globs.test.ts.
});

describe("DenyListCaseTest", () => {
  test("ignoringCaseDeniesEverySpelling", () => {
    const d = withCase(["vault/**", "*.Clé", "[a-c]x"], true);
    for (const p of [".ENV", ".Env", ".ENV.LOCAL", "sub/SERVER.KEY", "X.PEM", "ID_RSA.pub", ".GIT/config", "sub/.Git/HEAD",
      "VAULT/notes.txt", "Vault", "a/b.CLÉ", "a/b.clé", "Bx", "log.BODIES.JSONL"]) {
      denied(d, p);
      expect(d.deniedInWorkspace(p, none), p).toBe(true);
    }
    for (const p of [".ENV", "VAULT", "sub/X.PEM"]) expect(d.deniedEntry(p), p).toBe(true);
    open(d, "README.md");
    open(d, "dx");
  });
  test("keepingCaseDeniesOnlyTheSpellingWritten", () => {
    const d = withCase(["vault/**"], false);
    denied(d, ".env");
    open(d, ".ENV");
    open(d, "VAULT/notes.txt");
    expect(d.deniedEntry("X.PEM")).toBe(false);
  });
  // Spec 256, D-317.
  test("aDenyListIgnoresCaseOnEverySystemAndWhatGivesBackFollowsTheSystem", () => {
    expect(READS_IGNORE_CASE).toBe(MAC);
    const d = list("vault", "a/closed/**", "*.p12");
    for (const p of [".ENV", ".Env.Local", "x/Server.KEY", "ID_RSA", ".GIT", "x/Vault", "A/Closed", "b/a/CLOSED", "my.P12"]) {
      deniedEveryWay(d, p);
      denied(d, p + "/x");
      expect(DenyList.byItself(d.each(), p), "by itself " + p).toBe(true);
      expect(d.apart().own.denied(p), "own " + p).toBe(true);
      expect(DenyList.only(["vault", "a/closed/**", "*.p12", ...new DenyList([]).globs]).denied(p), "to give back " + p).toBe(MAC);
      expect(d.asWritten().denied(p), "as written " + p).toBe(MAC);
    }
    const project = new DenyList(["*.p12"], { bounded: ["*.p12"] });
    expect([project.apart().projects.denied("my.P12"), project.apart().own.denied("my.P12")]).toEqual([true, false]);
  });
  test("aBuildFolderIsOneByItsExactNameOnly", () => {
    const d = list("*.p12");
    for (const f of ["Target", "TARGET", "Node_Modules"]) for (const x of ["a.p12", "a.P12", ".ENV"]) {
      expect(d.deniedInWorkspace(`${f}/${x}`, all), `${f}/${x}`).toBe(true);
      expect(d.inBuildFolder(`${f}/${x}`, all), `${f}/${x}`).toBe(false);
    }
    for (const x of ["target/a.P12", "node_modules/p/.ENV"]) expect(d.deniedInWorkspace(x, all), x).toBe(false);
  });
  test("twoNamesThatDifferOnlyInCaseAreBothDenied", () => {
    const d = list("secrets", "/conf/keys");
    for (const p of ["secrets", "Secrets", "src/SECRETS", "conf/keys", "Conf/Keys"]) { deniedEveryWay(d, p); denied(d, p + "/a"); }
    // The way out that the guide names: from the top, a glob leaves folders of that name further down alone.
    const top = list("/secrets");
    denied(top, "Secrets/a");
    open(top, "src/Secrets/a");
  });
  test("theTurkishIAndClassesCountInAnyCase", () => {
    const d = list("private*", "[A-Z]*.txt", "x[!a]");
    for (const p of ["PR\u0130VATE.md", "pr\u0131vate", "PRIVATE", "notes.txt", "Notes.txt", "xb", "XB", "xA"]) deniedEveryWay(d, p);
    for (const p of ["_notes.txt", "1.txt", "xa"]) open(d, p);
  });
  // A walk asks about every file, so a plain name takes a short way, and a glob that says the same when it is folded is matched once.
  test("theShortWaysChangeNoAnswer", () => {
    const g = new Gen(9), GLOB = ["a", "B", "k", "S", "i", "z", "_", "*", "?", "/", "[a-c]", "[!B]", "[_-b]", "[+-z]", "[!+-z]", "[!+-Z]", "[Kk]", "{a,Sz}", "\\K", "-"],
      NAME = ["a", "A", "b", "B", "k", "K", "s", "S", "i", "I", "z", "_", "^", "-", "/"], some = (from: readonly string[], most: number): string => Array.from({ length: 1 + g.below(most) }, () => g.of(from)).join("");
    let hits = 0, onlyFolded = 0;
    for (let i = 0; i < 20_000; i++) {
      const glob = some(GLOB, 3), name = some(NAME, 3), upper = name.toUpperCase();
      expect([canonical(name), canonical(Spelling.fold(Spelling.withoutIgnored(name)))], name).toEqual([name.toLowerCase(), name.toLowerCase()]);
      if (!valid(glob)) continue;
      // Without what the glob says with case kept, which the next test asks.
      const one = (x: string, n = name): boolean => new DenyList([x], { builtIn: false, oneWay: true }).denied(n), is = one(glob);
      expect(one(glob, upper), `${glob} ${upper}`).toBe(is);
      if (is) hits++;
      // Nor does the glob as written go, whose range may hold what the folded one doesn't. A class that leaves letters out leaves out both cases of them.
      if (!glob.includes("[!") && new DenyList([glob], { builtIn: false, ignoreCase: false }).denied(name)) expect(is, `${glob} as written, ${name}`).toBe(true);
      if (valid(glob.toUpperCase()) && one(glob.toUpperCase())) expect(is, `${glob} folded, ${name}`).toBe(true);
      if (is && /\[!\+-z/.test(glob) && name.includes("_")) onlyFolded++;
    }
    expect(hits).toBeGreaterThan(1000);
    expect(onlyFolded, "names that only the folded class holds").toBeGreaterThan(5);
  });
  // What a list hides with case kept, as it was on Linux, or without, as it was on macOS, may not open now, whatever is asked. An entry that counts only when
  // no folder above it is denied could, as more folders are.
  test("nothingThatIsDeniedInOneWayIsOpen", () => {
    const g = new Gen(12), CLASS = ["[!a-z]", "[!A-Z]", "[!a]", "[!B]", "[!\u00e9_]", "[a-c]", "[Bk]"], CHAR = ["a", "B", "k", "K", "s", "x.", "_", "\u00df", "\u00c9", "\u017f", "\u0130", "\u200d"],
      GLOB = [...CHAR, ...CHAR, ...CLASS, "*", "*", "**", "?", "/", "/", "{a,B}", "{[!a],s/}"], NAME = [...CHAR, "b", "A", "S", "SS", "\u00e9", "1", "/", "/", "/"],
      some = (from: readonly string[], most: number): string => Array.from({ length: 1 + g.below(most) }, () => g.of(from)).join(""), hits: Record<string, number> = {};
    for (let i = 0; i < 25_000; i++) {
      const glob = g.of(["", "", "", "/", "**/"]) + some(GLOB, 4) + g.of(["", "", "/", "/**", "/*"]), path = g.of(["", "", "", "target/", "a/B/"]) + some(NAME, 5);
      if (!valid(glob) || path.startsWith("/")) continue;
      const bounded = g.below(2) === 0 ? [glob] : [], both = new DenyList([glob], { builtIn: false, bounded }), before = [false, true].map(ignoreCase => new DenyList([glob], { builtIn: false, ignoreCase, oneWay: true, bounded }));
      for (const [what, ask] of Object.entries<(d: DenyList) => boolean>({
        denied: d => d.denied(path), deniedEntry: d => d.deniedEntry(path), deniedInWorkspace: d => d.deniedInWorkspace(path, all), notInBuildFolder: d => !d.inBuildFolder(path, all),
        namesEntry: d => atOnce(d.namesEntry(".jharness/skills", path, true)), byItself: d => DenyList.byItself(d.each(), path), own: d => bounded.length === 0 && d.apart().own.denied(path),
      })) for (const [n, one] of before.entries()) if (ask(one)) {
        const kind = `${what} ${n === 0 ? "kept" : "ignored"}${glob.includes("[!") ? " [!" : ""}`;
        hits[kind] = (hits[kind] ?? 0) + 1;
        expect(ask(both), `${kind} ${JSON.stringify([glob, path])}`).toBe(true);
      }
    }
    expect(Object.keys(hits)).toHaveLength(28);
    for (const [what, n] of Object.entries(hits)) expect(n, what).toBeGreaterThan(200);
  }, 60_000);
  test("aClassHoldsAllCasesOfAPlainLetter", () => {
    const others: string[] = [];
    for (let x = 0; x < 0x20000; x++) {
      const c = String.fromCodePoint(x), low = canonical(c);
      if (low >= "\x80" || low === c) continue;
      if (x >= 0x80) others.push(c);
      expect(glob(`[${c}]`, true)(low), c).toBe(true);
      expect(glob(`[!${c}]`, true)(low), c).toBe(false);
    }
    expect(others).toEqual(["\u017f", "\u212a"]);
  });
  test("theJharnessFolderAndCredentialFilesAreHiddenInAnySpelling", () => {
    const home = dir(temp(), "home"), p = new FilePolicy(new Workspace(home), { home });
    for (const x of [".JHARNESS/settings.json", ".JHarness", ".NETRC", ".Aws/Credentials", ".CONFIG/GH/hosts.yml", ".Git-Credentials", ".SSH/config"])
      expect(p.hidden(x), x).toBe(true);
    expect(p.hidden("notes.txt")).toBe(false);
  });
  test("ignoringCaseFoldsCharactersThatBecomeSeveral", () => {
    const d = withCase(["passwords/**", "config/**", "*.list", "secret*", "fish.txt"], true);
    for (const p of ["paßwords/x.txt", "paẞwords/x.txt", "PAßWORDS", "conﬁg/a.txt", "sub/conﬁg/a", "a.liﬆ", "ſecret.txt", "ﬁsh.txt"]) deniedEveryWay(d, p);
    const reverse = withCase(["paßwords/**", "conﬁg/**", "*.liﬆ", "ſecret*", "paẞ2/**"], true);
    for (const p of ["passwords/x.txt", "PASSWORDS/x.txt", "config/a.txt", "a.list", "secret.txt", "SECRET.md", "pass2/x"]) {
      denied(reverse, p);
      expect(reverse.deniedEntry(p), p).toBe(true);
    }
    open(d, "pasword/x.txt");
    open(d, "conf/a.txt");
    // Case kept: ß stays ß.
    open(withCase(["passwords/**"], false), "paßwords/x.txt");
  });
  test("theFoldKeepsGlobSyntax", () => {
    const d = withCase(["[a-c]ß{x,y}?\\*", "[ÿ-ā]z", "q[!a]ß"], true);
    for (const p of ["Bssxq*", "bßyq*", "ÿz", "qbss"]) denied(d, p);
    for (const p of ["dssxq*", "bssxqz", "qass"]) open(d, p);
  });
});

describe("DenyListFolderTest", () => {
  const PATHS = ["vault", "vault/x", "a/vault", "a/vault/x", "a/vault/d/x", "a/vaults/x", "a/x", "b/vault/x", "b/a/vault/x", "a", "top"];
  const matched = (d: DenyList): string[] => PATHS.filter(p => d.denied(p));
  const denies = (glob: string, ...paths: string[]): void => {
    const d = list(glob);
    expect(matched(d), glob).toEqual(paths);
    for (const p of PATHS) {
      expect(d.deniedInWorkspace(p, none), glob + " " + p).toBe(d.denied(p));
      expect(walked(d, p), `walk: ${glob} ${p}`).toBe(d.denied(p));
    }
  };
  /** What a deny list promises: a denied folder's contents are denied, and calls by name and the walk agree. */
  const consistent = (d: DenyList, p: string, what: string): void => {
    const names = p.split("/"), is = d.denied(p), say = (m: string): string => `${m}: ${what}`;
    const above = names.some((_, i) => d.denied(names.slice(0, i + 1).join("/")));
    const build = names.slice(0, -1).indexOf("target");
    const below = build < 0 ? is : d.denied(names.slice(0, build + 1).join("/"));
    // Plain comparisons: expect() 700,000 times takes longer than the matching.
    if (above !== is) throw new Error(say("a folder is denied and what is in it isn't"));
    if (walked(d, p) !== is) throw new Error(say("walk"));
    if (d.deniedInWorkspace(p, none) !== is) throw new Error(say("in the workspace"));
    if (d.deniedInWorkspace(p, all) !== below) throw new Error(say("build folder"));
  };

  test("aFolderNamedByItsPathIsDeniedWithItsContents", () => {
    denies("a/vault", "a/vault", "a/vault/x", "a/vault/d/x");
    denies("a/*", "a/vault", "a/vault/x", "a/vault/d/x", "a/vaults/x", "a/x");
    denies("{a,b}/vault", "a/vault", "a/vault/x", "a/vault/d/x", "b/vault/x");
    denies("*/vault", "a/vault", "a/vault/x", "a/vault/d/x", "b/vault/x");
  });
  test("theSpellingsAreReadAsInGitignore", () => {
    const at = ["a/vault", "a/vault/x", "a/vault/d/x"];
    for (const g of ["vault", "vault/", "vault//", "vault\\/", "**/vault", "**/vault/", "/**/vault", "**/vault/**", "vault/**"])
      denies(g, "vault", "vault/x", ...at, "b/vault/x", "b/a/vault/x");
    for (const g of ["/vault", "./vault", "/vault/", "././vault", "//vault", "/vault/**", "./vault/**"]) denies(g, "vault", "vault/x");
    for (const g of ["a/vault/", "/a/vault", "/a/vault/", "./a/vault", "/a/vault/**"]) denies(g, ...at);
    for (const g of ["**/a/vault", "a/vault/**", "a/vault/**/"]) denies(g, ...at, "b/a/vault/x");
    for (const g of ["./a/*", "/a/*/", "a/*/"]) denies(g, ...at, "a/vaults/x", "a/x");
  });

  /** The bodies of everyCombination: whether each says exactly these names, one below the other. */
  const BODIES: Record<string, (n: string[]) => boolean> = {
    "vault": n => n.join("/") === "vault",
    "a/vault": n => n.join("/") === "a/vault",
    "a/*": n => n.length === 2 && n[0] === "a",
    "{a,b}/x": n => ["a/x", "b/x"].includes(n.join("/")),
    // A "**" inside a name crosses folders.
    "a**b": n => n[0]!.startsWith("a") && n.at(-1)!.endsWith("b") && n.join("/") !== "a",
    "a/v**t": n => n.length > 1 && n[0] === "a" && n[1]!.startsWith("v") && n.at(-1)!.endsWith("t"),
  };
  /** Whether some folder or file on the way is what the body says, at the top or with `anywhere` at any level. */
  const holds = (body: (n: string[]) => boolean, names: string[], anywhere: boolean): boolean => {
    for (let at = 0; at < (anywhere ? names.length : 1); at++)
      for (let end = at + 1; end <= names.length; end++) if (body(names.slice(at, end))) return true;
    return false;
  };
  test("everyCombination", () => {
    const paths: string[] = [];
    let level = [""];
    for (let depth = 0; depth < 4; depth++)
      paths.push(...level = level.flatMap(up => ["a", "b", "ab", "vault", "x", "target"].map(n => up === "" ? n : up + "/" + n)));
    expect(paths.length).toBe(1554);
    for (const [body, meaning] of Object.entries(BODIES))
      for (const prefix of ["", "/", "./", "**/", "/**/", "./**/", "**/**/"])
        for (const suffix of ["", "/", "/**", "/**/"]) {
          const glob = prefix + body + suffix, d = list(glob);
          const anywhere = prefix.includes("**") || prefix === "" && (!body.includes("/") || suffix.includes("**"));
          for (const p of paths) {
            if (holds(meaning, p.split("/"), anywhere) !== d.denied(p)) throw new Error(`"${glob}" ${p}`);
            consistent(d, p, `"${glob}" ${p}`);
          }
        }
  }, 120_000);
  test("oddGlobs", () => {
    for (const g of ["", "/", "//", "./", ".//", ".", "/.", "..", "../vault", "a/../vault", "x{/,y}"]) denies(g);
    for (const g of ["**", "**/", "/**", "./**", "*", "*/", "/*", "**/*", "**/**"]) denies(g, ...PATHS);
    for (const g of ["vault\\", "[a/b]", "{a,{b,c}}", "{a", "[]", "[!]", "[\t-[a-c]", "[A-\\]"]) expect(() => list(g), g).toThrow(GlobError);
    const escaped = list("a/\\*x/", "/\\[b\\]", "q\\\\/");
    for (const p of ["a/*x/f", "[b]/f", "d/q\\/f"]) denied(escaped, p);
    open(escaped, "a/yx/f");
  });
  test("anAbsolutePathIsNotMatchedFolderByFolder", () => {
    const d = list("*/home", "**/home/me");
    open(d, "/home/me/ws/App.java");
    denied(d, "/home/me");
  });
  test("aGlobIntoABuildFolderStillHidesNothingThere", () => {
    const d = list("target/classes", "vault/", "/app", "**/keep");
    for (const p of ["target/classes/x", "target/vault/x", "target/keep/x"]) expect(d.deniedInWorkspace(p, all), p).toBe(false);
    expect(d.deniedInWorkspace("target/classes/x", none)).toBe(true);
    for (const p of ["vault/target/x", "app/target/x"]) expect(d.deniedInWorkspace(p, all), p).toBe(true);
    expect(d.inBuildFolder("target/classes", all)).toBe(true);
    expect(d.inBuildFolder("app/target", all)).toBe(false);
    expect(list("a/target/").deniedInWorkspace("a/target/x", all)).toBe(true);
    expect(list("a/target/").deniedInWorkspace("b/target/x", all)).toBe(false);
  });
  test("buildFolderAnswersAsRecorded", () => {
    const vault = ["vault/target/f", "z/vault/target/f"], below = ["a/target", "a/target/f", "a/x/target/f", "z/a/target/f"];
    const recorded: Record<string, string[]> = {
      "target": ["target", "target/f", "target/classes/f", ...below, "z/ax/yb/target", "z/ax/yb/target/f", "a/vx/yt/target/f", ...vault],
      "a/target": ["a/target", "a/target/f"],
      "a/target/**": ["a/target", "a/target/f", "z/a/target/f"],
      "**/target": [...below, "z/ax/yb/target", "z/ax/yb/target/f", "a/vx/yt/target/f", ...vault],
      "vault": vault, "vault/**": vault,
      "a/**": [...below, "a/vx/yt/target/f"],
      "**/a/*": ["z/a/target/f"],
      "**/a**b": ["z/ax/yb", "z/ax/yb/target/f"],
      "a/v**t": ["a/vx/yt/target/f"],
      "a**b/**": ["z/ax/yb", "z/ax/yb/target", "z/ax/yb/target/f"],
    };
    for (const [glob, paths] of Object.entries(recorded))
      for (const p of paths) expect(list(glob).deniedInWorkspace(p, all), glob + " " + p).toBe(true);
  });
  test("foldersMatchInAnyCaseAndUnicodeFormAsPathsDo", () => {
    for (const g of ["a/vault", "/a/vault/", "**/a/vault"]) {
      denied(withCase([g], true), "A/Vault/x", g);
      open(withCase([g], false), "A/Vault/x", g);
    }
    denied(withCase(["a/paßwords/"], true), "a/PASSWORDS/x");
    denied(list(nfc("a/données")), nfd("a/données") + "/x");
    denied(list("./" + nfd("a/données") + "/"), nfc("a/données") + "/x");
  });
  test("theReadingNeverDeniesLessThanTheGlobAsWritten", () => {
    const pieces = ["a", "b", "/", "/", "./", "**/", "/**", "*", "?", "{a,b}", "[ab]", "\\/", "..", ".", "a**b", "**"];
    const parts = ["a", "b", "ab", "a.b", "..b", "target"], g = new Gen(222);
    let checked = 0;
    for (let n = 0; n < 20_000; n++) {
      const glob = Array.from({ length: g.below(5) + 1 }, () => g.of(pieces)).join("");
      const path = Array.from({ length: g.below(4) + 1 }, () => g.of(parts)).join("/"), what = `"${glob}" ${path}`;
      let written: DenyList;
      try { written = DenyList.only([glob]); }
      catch (e) { if (e instanceof GlobError) continue; throw e; }
      const d = list(glob);
      if (written.denied(path) && !d.denied(path)) throw new Error(what);
      if (written.deniedInWorkspace(path, all) && !d.deniedInWorkspace(path, all)) throw new Error("build folder: " + what);
      consistent(d, path, what);
      checked++;
    }
    expect(checked).toBeGreaterThan(19_000);
  }, 60_000);
  test("aReadBackListIsNotWidened", () => {
    for (const g of ["a/vault", "a/vault/", "/a/vault", "./a/vault", "vault/", "/vault", "./vault", "/", "**/"])
      expect(matched(DenyList.only([g])), g).toEqual(g === "a/vault" ? ["a/vault"] : []);
    expect(matched(DenyList.only(["**/vault", "**/vault/**"])), "not the one at the top")
      .toEqual(["a/vault", "a/vault/x", "a/vault/d/x", "b/vault/x", "b/a/vault/x"]);
    expect(matched(DenyList.only(["a/*"]))).toEqual(["a/vault", "a/x"]);
    open(DenyList.only(["a/vault"]), "a/vault/.env");
  });
});

describe("BuildFoldersPolicyTest, the rule on paths", () => {
  test("theRuleOnPaths", () => {
    const d = list("vault"), is = (p: string, build = all, x = d): boolean => x.deniedInWorkspace(p, build);
    expect(is("target/x.key")).toBe(false);
    expect(is("target/x.key", none), "not a real folder of that name").toBe(true);
    expect(is("a/b/node_modules/c/.env")).toBe(false);
    expect(is("target"), "the folder itself is checked as any entry").toBe(false);
    for (const p of ["vault/target/x", ".git/target/x", "x.key", "target/../x.key", "./target/x.key", "target//x.key"]) expect(is(p), p).toBe(true);
    for (const [g, p] of [["target", "target"], ["target", "target/x"], ["a/target/**", "a/target/x"], ["a/vault", "a/vault/target/x"]] as const)
      expect(is(p, all, list(g)), g).toBe(true);
    expect(is(".")).toBe(false);
    const asked: string[] = [], note = (yes: (x: string) => boolean) => (x: string): boolean => { asked.push(x); return yes(x); };
    expect(is("a/target/b/node_modules/x.key", note(all))).toBe(false);
    expect(asked.splice(0), "the first build folder counts").toEqual(["a/target"]);
    expect(is("a/target/b/node_modules/x.key", note(x => x.endsWith("node_modules")))).toBe(false);
    expect(asked.splice(0), "a folder that isn't one is passed").toEqual(["a/target", "a/target/b/node_modules"]);
    expect(BUILD_FOLDERS).toEqual(["node_modules", "target"]);
    expect(is("target/App.class", note(all))).toBe(false);
    expect(asked, "nothing denied, nothing to ask").toEqual([]);
  });
  test("theRuleForSearchFolders", () => {
    const d = list("vault");
    for (const p of ["target", "a/node_modules/pkg"]) expect(d.inBuildFolder(p, all), p).toBe(true);
    expect(d.inBuildFolder("target", none)).toBe(false);
    for (const p of ["src", "vault/target", "vault/target/x", "target/../src", "./target", ".", "", "Target"]) expect(d.inBuildFolder(p, all), p).toBe(false);
    expect(list("target").inBuildFolder("target", all)).toBe(false);
    expect(list("node_modules/**").inBuildFolder("node_modules/x", all)).toBe(false);
  });
});

describe("BodyLogPathTest", () => {
  test("theBodyLogIsOnTheBuiltInDenyList", () => {
    expect(new DenyList([]).globs).toContain("*.bodies.jsonl");
    denied(list(), ".jharness/sessions/p-1234567/s-1.bodies.jsonl");
    denied(list(), "s-1.bodies.jsonl");
    open(list(), ".jharness/sessions/p-1234567/s-1.jsonl");
  });
  test("aWorkspaceThatHoldsTheHomesJharnessFolderStillCantReadIt", () => {
    const t = temp(), home = dir(t, "home"), log = file(home + "/.jharness/sessions/p-1234567/s-1.bodies.jsonl", '{"kind":"request"}\n');
    for (const ws of [home, t]) {
      const p = new FilePolicy(new Workspace(ws)), rel = P.relativize(ws, log);
      refused(() => p.read(rel), rel, "deny list");
      refused(() => p.read(log), log);
      refused(() => p.write(rel), rel);
    }
  });
  test("anotherWorkspaceOrAMountCantReachIt", () => {
    const t = temp(), log = file(t + "/home/.jharness/sessions/p-1234567/s-1.bodies.jsonl"), mount = dir(t, "copies");
    file(mount + "/old.bodies.jsonl");
    const p = new FilePolicy(new Workspace(dir(t, "ws")), { mounts: [mount] });
    refused(() => p.read(log), "outside the workspace and every mount");
    refused(() => p.read(mount + "/old.bodies.jsonl"), "a copy in a mount");
  });
});

// Not in Java.
describe("new here", () => {
  test("a name that Bun would change on its way to the disk is refused", () => {
    const t = temp(), p = new FilePolicy(new Workspace(t));
    denied(list(), "a\ud800");
    denied(list(), "a\0");
    refused(() => p.read("a\ud800"), "a lone surrogate", "invalid path");
    expect(p.hidden("a\ud800")).toBe(true);
  });
  test("no name on the way to a build folder is a link", () => {
    const t = temp();
    dir(t, "real/target");
    link(t + "/lnk", "real");
    expect([isBuildFolder(t, "real/target"), isBuildFolder(t, "lnk/target"), isBuildFolder(t, "/real/target")]).toEqual([true, false, false]);
  });
  test("a file is no build folder, nor is what can't be looked at", () => {
    const t = temp();
    file(t + "/app/target");
    dir(t, "locked/target");
    expect(isBuildFolder(t, "app/target"), "a file").toBe(false);
    for (const x of ["a\0/target", "a\ud800/target"]) expect(isBuildFolder(t, x), JSON.stringify(x)).toBe(false);
    expect(isBuildFolder(t, "locked/target")).toBe(true);
    chmod(t + "/locked", 0o300);
    // Root reads it all the same.
    if (process.getuid!() !== 0) expect(isBuildFolder(t, "locked/target"), "in a folder whose names can't be read").toBe(false);
    chmod(t + "/locked", 0o700);
  });
});

describe("the globs' own matcher", () => {
  test("folds case as the patterns that ignore it do", () => {
    const cased: string[] = [];
    for (let c = 0; c < 0x20000; c++) { const s = String.fromCodePoint(c); if (/\p{Changes_When_Casemapped}/u.test(s)) cased.push(s); }
    const text = cased.join(""), forms = Map.groupBy(cased, canonical);
    for (const c of cased) expect(text.match(new RegExp(`\\u{${c.codePointAt(0)!.toString(16)}}`, "giu"))!.join(""), c).toBe(forms.get(canonical(c))!.join(""));
  }, 30_000);
  test("a character that folding leaves out leaves the glob it stood behind", () => {
    const d = withCase(["\\/**\uf000"], true);
    for (const p of ["/target", "a/b"]) denied(d, p);
  });
  test("reads runs, classes and groups", () => {
    for (const [g, yes, no] of [
      ["a**b*c", ["abc", "a/b/bxc"], ["a/b/c/", "ab/c", "xabc"]], ["{*.pem,,a/**}x", ["x", "k.pemx", "a/x", "a/b/x"], ["pemx", "k/.pemx", "ax"]],
      ["[!a-c]?", ["d😀", "😀d"], ["ax", "/x", "d", "d/"]], ["[a-]*", ["a", "-", "-x"], ["b", "a/"]], ["*a*a*b", ["aab", "xaxaxb"], ["ab", "a/ab"]], ["**", ["", "a/b\n"], []], ["\ude00", [], ["😀"]], ["*\ude00", [], ["😀"]],
    ] as const) { const m = glob(g); for (const s of yes) expect(m(s), `${g} ${s}`).toBe(true); for (const s of no) expect(m(s), `${g} ${s}`).toBe(false); }
    const m = glob("[\u2100-\u2130]\u00c9[!s]", true);
    expect(["k\u00e9x", "K\u00c9X", "\u212a\u00e9x", "k\u00e9\u017f", "j\u00e9x"].map(m)).toEqual([true, true, true, false, false]);
  });
});

// Spec 220: whether a deny list names an entry of a folder, or only the folder as a whole.
describe("DenyListEntryTest", () => {
  const names = (glob: string, path: string): boolean => atOnceOr(list(glob).namesEntry(".jharness/skills", path, true));
  const atOnceOr = (r: unknown): boolean => typeof r === "boolean" ? r : atOnce(r as Generator<void, boolean>);
  const answer = async (d: DenyList, path: string, workspace: boolean): Promise<boolean> => {
    const r: unknown = d.namesEntry(".jharness/skills", path, workspace);
    return typeof r === "boolean" ? r : inSlices(r as Generator<void, boolean>);
  };
  // A project's list is read before the project is trusted, and each group doubles the choices.
  test("manyBracesDontHoldUpTheAnswer", () => {
    expect(names(".jharness/skills/*" + "{a,}".repeat(40), "release")).toBe(true);
  }, 2000);
  // Ours. Choices times length is what they take, for each glob, whether it matches or not.
  test("long globs with choices don't hold up the answer either", async () => {
    const many = "{a,b}".repeat(9) + "c".repeat(20_000), stars = ".jharness/skills/" + "{*,**}".repeat(9) + "*".repeat(20_000);
    for (const [globs, path, workspace, is] of [[[many, "?*"], "mine", false, true], [[many, "?*"], "mine", true, true], [[...Array(20).fill(many) as string[], "x"], "x", true, true],
      [[stars], "release", true, true], [[stars], "release", false, false], [Array.from({ length: 300 }, (_, i) => `.jharness/skills/{a,b}${i}`), "a7", true, true]] as const) {
      const { longest, took } = await longestWait(async () => { expect(await answer(list(...globs), path, workspace), globs[0].slice(0, 30)).toBe(is); });
      expect(took, `${globs[0].slice(0, 30)} ${workspace}`).toBeLessThan(1500);
      expect(longest, `${globs[0].slice(0, 30)} ${workspace}`).toBeLessThan(400);
    }
  }, 60_000);
  // N4: each glob's choices were kept, compiled, for the whole session.
  test("many globs with many choices take little memory and no long turn", async () => {
    // Each names the folder as a whole in one of its 512 choices and definitions in the others, so all of them are worked out for each definition.
    const globs = Array.from({ length: 300 }, (_, i) => `.jharness/*s/{*,${String.fromCodePoint(0x4e00 + i)}}` + [..."abcdefgh"].map(c => `{,${c}}`).join("")), d = list(...globs),
      paths = Array.from({ length: 5 }, (_, i) => "Z" + i);
    const used = (): number => { Bun.gc(true); return process.memoryUsage().rss; }, before = used();
    const { longest } = await longestWait(async () => { for (const f of [".jharness/skills", ".jharness/agents"]) for (const p of paths) await inSlices(d.namesEntry(f, p, true)); });
    expect(used() - before).toBeLessThan(200 << 20);
    expect(longest).toBeLessThan(400);
  }, 120_000);
  test("eachChoiceInBracesIsAskedByItself", () => {
    expect(names(".jharness/{skills/*/*,skills/release}", "release")).toBe(true);
    expect(names(".jharness/{skills/*/*,skills/release}", "other")).toBe(false);
    expect(names(".jharness/{skills,commands}/**", "release")).toBe(false);
    expect(names(".jharness/skills/{*,release}", "mine"), "one choice names the folder, the other another entry").toBe(false);
    // A comma in a class parts no choices.
    expect(names(".jharness/{skills[x,],skills/re[l,]ease}", "release")).toBe(true);
    expect(names(".jharness/{skills,skill[s,]}/**", "release")).toBe(false);
  });
  test("a glob for all entries, or from the top of the workspace, names no entry by itself", () => {
    for (const g of [".jharness/skills/*", ".jharness/skills/**", ".jharness/skills/*/**", ".jharness/*/*", "/release", "./release"])
      expect(names(g, "release"), g).toBe(false);
    for (const g of ["release", "rel*", "/.jharness/skills/release", ".jharness/skills/r*"]) expect(names(g, "release"), g).toBe(true);
  });
  test("the user's own definitions have no path in a workspace", () => {
    const user = (globs: string[], path: string): boolean => atOnce(list(...globs).namesEntry(".jharness/skills", path, false));
    expect(user(["/release", ".jharness/skills/release"], "release")).toBe(false);
    expect(user(["release"], "release")).toBe(true);
  });
  test("a list without the built-in globs doesn't answer with them", () => {
    const d = new DenyList(["/x.key"], { builtIn: false });
    expect(atOnce(d.namesEntry(".jharness/skills", "x.key", true))).toBe(false);
  });
  test("an entry that no glob denies is answered at once, without a look at each glob", () => {
    for (const workspace of [true, false])
      expect(list(".jharness/skills/a", "b").namesEntry(".jharness/skills", "release", workspace).next()).toEqual({ done: true, value: false });
    // This one denies it by the path in the workspace only.
    expect(list(".jharness/skills/release").namesEntry(".jharness/skills", "release", false).next()).toEqual({ done: true, value: false });
  });
  // Up to the limits each choice is looked at; above them the glob counts as one for the entries.
  test("the limits hold to the last choice and character, over all globs together", () => {
    const choices = (...groups: number[]): string => ".jharness/skills/*" + groups.map(n => `{${",".repeat(n - 1)}}`).join("");
    const long = (length: number): string => ".jharness/skills/".padEnd(length, "*");
    for (const [globs, is] of [[[choices(10, 10, 10)], false], [[choices(7, 11, 13)], true], [[choices(1001)], true],
      [[choices(20, 30)], false], [[choices(20, 30), choices(25, 25)], true],
      [[long(50_000)], false], [[long(50_001)], true], [[long(30_000)], false], [[long(30_000), long(29_999)], true]] as const)
      expect(atOnce(list(...globs).namesEntry(".jharness/skills", "mine", true)), globs.map(g => `${g.slice(0, 30)} ${g.length}`).join()).toBe(is);
  });
  test("a glob that names the folder only in another case doesn't take the entry's name from it", () => {
    // What doesn't end in an S: with case kept the folder too, and without only the release in it.
    expect(names(".jharness/**[!S]", "release")).toBe(true);
    expect(names(".jharness/**[!S]", "releases")).toBe(false);
  });
  test("a group of very many empty choices is given up at once", () => {
    const glob = ".jharness/skills/*{" + ",".repeat(50_000) + "}";
    expect(spent(() => { expect(names(glob, "mine")).toBe(true); })).toBeLessThan(2000);
  }, 60_000);
  test("each glob is read once for all entries", () => {
    const d = list(...Array.from({ length: 20 }, (_, i) => `x${i}/${"{a,b}".repeat(2000)}`), "?*");
    const all = (): void => { for (let i = 0; i < 300; i++) expect(atOnce(d.namesEntry(".jharness/skills", "r" + i, true))).toBe(true); };
    expect(spent(all)).toBeLessThan(2500);
  }, 60_000);
});

test("a class beside one that folding breaks still matches both cases of its letter", () => {
  // The newest letters have another case that a pattern without regard to case doesn't know yet, so the class must hold both.
  for (const c of ["ɷ", "é", "ß"]) for (const name of [c, c.toLowerCase(), c.toUpperCase()]) if ([...name].length === 1) denied(withCase([`[_-a][${c}]`], true), "_" + name);
});

// Spec 233: how deny globs are matched. That they match what the JDK's own matcher does is asked by compare/security.
describe("GlobTest", () => {
  const quick = (glob: string, name: string, is: boolean): void => {
    for (const ignoreCase of [false, true]) {
      const t = performance.now();
      expect(withCase([glob], ignoreCase).denied(name), glob.slice(0, 40)).toBe(is);
      // Far more than a match takes, for slow machines.
      expect(performance.now() - t, glob.slice(0, 40)).toBeLessThan(2000);
    }
  };
  // With many ways to match, a name that doesn't is told at once, and one that does is still denied.
  test("aGlobWithManyWaysToMatchIsQuick", () => {
    const a200 = "a".repeat(200);
    for (const choices of ["{a,a}", "{a,?}", "{a,[a-c]}", "{*,a}", "{a,aa,}"]) {
      quick(choices.repeat(200) + "b", a200 + "c", false);
      quick(choices.repeat(200) + "b", a200 + "b", true);
    }
    quick("*a".repeat(60) + "b", a200 + "c", false);
    quick("*a".repeat(60) + "b", a200 + "b", true);
    quick("**a".repeat(60) + "b", "a/".repeat(200) + "c", false);
    quick("**/a".repeat(60) + "/b", "a/".repeat(200) + "b", true);
    quick("x/" + "{a,a}".repeat(200) + "/**", `x/${a200}/y`, true);
    // Longer than a regular expression can be matched without running out of stack.
    quick("{a,b}".repeat(20_000), "a".repeat(20_000), true);
  }, 30_000);
  test("aCapitalSharpSIsTheSmallOneWhereCaseIsIgnored", () => {
    for (const [glob, name] of [["stra\u00dfe", "STRA\u1e9eE"], ["STRA\u1e9eE", "stra\u00dfe"], ["[\u00df]x", "\u1e9ex"], ["[\u1e9e]x", "\u00dfx"]] as const) {
      denied(withCase([glob], true), name);
      open(withCase([glob], false), name);
    }
  });
});

// Ours. In a build folder each folder above was matched by itself, from its start.
describe("the folders above a path", () => {
  test("a deep path in a build folder takes one match", () => {
    const slow = "{**,a}".repeat(66) + "[!a-z]", yes = (): boolean => true;
    for (const depth of [600, 2000]) {
      const path = "a/".repeat(depth) + "target/x.key", d = list(slow), only = DenyList.only([slow, "**/*.key"]);
      // One match of the longer path takes a second. Each of 600 folders by itself took 29.
      expect(spent(() => { expect([d.deniedInWorkspace(path, yes), d.inBuildFolder(path, yes), only.deniedInWorkspace(path, yes)]).toEqual([false, true, false]); }), String(depth)).toBeLessThan(6000);
    }
  }, 120_000);
  // What each folder's own answer adds up to, asked of random globs and paths.
  test("its answer is that of each folder by itself", () => {
    const g = new Gen(11), GLOB = ["a", "b", "x", "/", "/", "*", "**", "**/", "/**", "?", "[ab]", "{a,b}", "{a/b,x}", ".", "\\/", "target", "\\\\", "\u00e9", "e\u0301"], NAME = ["a", "b", "x", "ab", "target", "node_modules", "a\\b", "\\a", "e\u0301", "x.key"];
    let hits = 0;
    for (let i = 0; i < 6000; i++) {
      const globs = Array.from({ length: 1 + g.below(2) }, () => Array.from({ length: 1 + g.below(5) }, () => g.of(GLOB)).join("")), path = Array.from({ length: 1 + g.below(6) }, () => g.of(NAME)).join("/");
      const ignoreCase = g.below(3) === 0, at = g.below(4), folder = (p: string): boolean => p.split("/").length > at;
      let lists: DenyList[];
      try { lists = [withCase(globs, ignoreCase), DenyList.only(globs)]; }
      catch (e) { if (!(e instanceof GlobError)) throw e; continue; }
      for (const d of lists) {
        const parts = path.split("/"), above = (end: number): boolean => parts.some((_, j) => j < end && d.denied(parts.slice(0, j + 1).join("/")));
        const build = (end: number): number => parts.findIndex((n, j) => j < end && BUILD_FOLDERS.includes(n) && folder(parts.slice(0, j + 1).join("/")));
        const inside = build(parts.length), below = build(parts.length - 1), what = `${JSON.stringify(globs)} ${path} ${d === lists[1]}`;
        if (inside >= 0) hits++;
        expect(d.inBuildFolder(path, folder), what).toBe(inside >= 0 && !above(inside + 1));
        expect(d.deniedInWorkspace(path, folder), what).toBe(!d.denied(path) && !above(parts.length - 1) ? false : below < 0 ? d.denied(path) : above(below + 1));
      }
    }
    expect(hits).toBeGreaterThan(2000);
  }, 60_000);
});

// Ours, N3. A project's list is asked about every path before anyone trusts the project.
describe("a project's globs take bounded time", () => {
  const slow = Array.from({ length: 40 }, (_, i) => "a/" + "{?,*,/}".repeat(60) + `{\u00e9,z}${i}/**`), classes = Array.from({ length: 40 }, (_, i) => `a/*[${Array.from({ length: 220 }, (_, n) => String.fromCharCode(0x4e00 + 2 * n)).join("")}]*[!x]*?${i}`);
  const policyWith = (deny: readonly string[]): FilePolicy => new FilePolicy(new Workspace(temp()), { deny, projectDeny: deny });
  test("for many paths and for a long one", () => {
    for (const deny of [slow, classes]) {
      const p = policyWith(deny);
      const t = performance.now();
      for (let i = 0; i < 1000; i++) p.hidden(`a/some/folder/of/the/project/with/a/longer/name/File${i}.java`);
      expect(performance.now() - t, "1000 files").toBeLessThan(20_000);
      for (const long of ["a/" + "bcdefghi".repeat(490), "a/" + "\u4e01".repeat(1300)]) {
        expect(spent(() => { expect(p.hidden(long)).toBe(true); }), "a long path").toBeLessThan(300);
      }
    }
  }, 600_000);
  // Each call asks about the same paths again.
  test("a path is worked out once, and the list's owner hears once that it takes too long", () => {
    const deep = "a/" + "bcdefghi".repeat(30) + "/", said: number[] = [], p = new FilePolicy(new Workspace(temp()), { deny: slow, projectDeny: slow, onSpent: () => { said.push(1); } });
    const once = (): boolean[] => Array.from({ length: 1000 }, (_, i) => p.hidden(`${deep}File${i}.java`));
    const first = once(), t = performance.now();
    for (let i = 0; i < 10; i++) expect(once()).toEqual(first);
    expect(performance.now() - t).toBeLessThan(5000);
    expect(first).not.toContain(false);
    expect(said).toEqual([1]);
    const ordinary = new FilePolicy(new Workspace(temp()), { deny: ["*.log"], projectDeny: ["*.log"], onSpent: () => { said.push(2); } });
    expect(ordinary.hidden(deep + "x.java")).toBe(false);
    expect(said).toEqual([1]);
  }, 120_000);
  test("the user's own globs are asked to the end", () => {
    const long = "a/" + "bcdefghi/".repeat(20) + "x", glob = "a/" + "{?,*,/}".repeat(60) + "\u00e9";
    expect(new DenyList([glob]).denied(long)).toBe(false);
  }, 60_000);
  test("an ordinary list never meets the limit", () => {
    const words = ["src", "build", "dist", "secret", "vault", "conf", "private", "keys", "test", "data"], ends = ["*.log", "*.p12", "*.key", "**", "*.{jks,p12}", "*-prod.*", "[Dd]ebug", "?ackup*"], deny: string[] = [];
    for (const a of words) for (const b of words) for (const e of ends) if (deny.length < 500) deny.push([`${a}/${e}`, `**/${a}/**/${b}/${e}`, `**/${a}-${b}*/${e}`][deny.length % 3]!);
    const g = new Gen(5), all = new DenyList(deny), theirs = new DenyList(deny, { bounded: deny }), name = (): string => g.of(words) + g.of(["", "-prod.yml", "Service.java", "1", "-conf.log"]);
    for (let i = 0; i < 3000; i++) {
      const path = Array.from({ length: 1 + g.below(i % 100 === 0 ? 400 : 12) }, name).join("/");
      expect(theirs.denied(path), path).toBe(all.denied(path));
      expect(theirs.deniedEntry(path), path).toBe(all.deniedEntry(path));
    }
  }, 60_000);
});

describe("rules that only these tests ask about", () => {
  const without = (...globs: string[]): DenyList => new DenyList(globs, { builtIn: false });
  test("ripgrep is given what the globs mean, in both forms, and for a mount from its top", () => {
    for (const [glob, mount, given] of [
      ["vault", null, ["vault"]], ["a/vault", null, ["a/vault"]], ["vault/**", null, ["vault/**"]], ["vault/", null, ["**/vault"]],
      ["/vault", null, ["/vault"]], ["./a/x", null, ["/a/x"]], ["**/vault", null, ["**/vault"]], ["/", null, []], [".", null, []],
      ["/**", null, ["**"]], ["**", null, ["**"]], ["vault", "/m", ["vault"]], ["vault/", "/m", ["**/vault"]], ["x/**", "/m", ["**/x"]],
      ["**/a/b", "/m", ["**/a/b"]], ["**", "/m", ["**"]], ["/", "/m", []],
      // One '/' more, as rg takes one for "from the top"; the mount's own name isn't a glob.
      ["/vault", "/m", ["//m/vault"]], ["a/x", "/m[1]", ["//m\\[1\\]/a/x"]],
      ["\u00e9*", null, ["\u00e9*", "e\u0301*"]], ["e\u0301*", null, ["e\u0301*", "\u00e9*"]],
      // A class takes one character, so a form that parts one isn't given.
      ["[\u00e9]\u00e9", null, ["[\u00e9]\u00e9"]], ["\\[\u00e9]", null, ["\\[\u00e9]", "\\[e\u0301]"]],
    ] as const) expect(without(glob).ripgrepGlobs(mount), `${glob} ${mount}`).toEqual([...given]);
  });
  test("the globs as written, and each by itself, bring no built-in ones along", () => {
    const d = without("vault/", "*.txt").asWritten();
    expect(["vault/x", ".env", "a.txt"].map(p => d.denied(p))).toEqual([false, false, true]);
    expect(list("vault/").asWritten().denied(".env"), "but keep those there are").toBe(true);
    expect(without("vault").each().map(one => one.globs)).toEqual(Array(4).fill(["vault"]));
  });
  // A denied link is hidden where it leads, but not for the folder it lies in.
  test("a glob denies an entry by itself when it denies no folder above it", () => {
    for (const [glob, entry, is] of [
      ["vault", "notes", false], ["vault", "vault", true], ["vault", "a/b/vault", true], ["vault", "vault/x", false], ["vault/**", "vault", true],
      ["vault/**", "vault/x", false], ["vault/**", "vault/a/x", false], ["a/vault", "a/vault/x", false], ["a/*", "a/x", true], ["a/*", "a/x/y", false],
      ["*.txt", "a/b.txt/c.txt", false],
    ] as const) expect(DenyList.byItself(without(glob).each(), entry), `${glob} ${entry}`).toBe(is);
    // Each way of taking case by itself: with case kept both are denied, and without only the entry.
    expect(DenyList.byItself(without("[!a]b/").each(), "Ab/xb")).toBe(true);
    for (const [entry, is] of [["Vault/vault", true], ["Vault/x", false], ["Vault/Vault", false]] as const) expect(DenyList.byItself(without("vault/**").each(), entry), entry).toBe(is);
    const lists = list("vault/**", "vault/*.pem").each();
    expect(DenyList.byItself(lists, "vault/x"), "named by the folder's glob only").toBe(false);
    expect(DenyList.byItself(lists, "vault/x.pem"), "one glob names the folder, another the entry").toBe(true);
    // A project's glob that takes too long hides rather than shows.
    const slow = "a/" + "{?,*,/}".repeat(60) + "{\u00e9,z}";
    expect(DenyList.byItself(new DenyList([slow], { builtIn: false, bounded: [slow] }).each(), "a/" + "bcdefghi".repeat(490))).toBe(true);
  });
  test("the folder itself is no entry, whatever the globs say, and neither is the top of the disk", () => {
    for (const g of ["**", "*", "**/*", "/*", "{.,x}", "*/"]) {
      const d = list(g);
      for (const p of ["", "."]) {
        open(d, p, `${g} ${JSON.stringify(p)}`);
        expect(d.deniedInWorkspace(p, all), g).toBe(false);
        expect(d.inBuildFolder(p, all), g).toBe(false);
      }
      expect(d.deniedEntry("/"), g).toBe(false);
    }
  });
  test("a name counts in every folder of an absolute path too, whatever marks its glob has", () => {
    for (const g of ["vault", "vault/", "**/vault", "vault/**"])
      for (const p of ["/x/vault", "/x/vault/y", "/vault/y"]) denied(list(g), p, `${g} ${p}`);
  });
  test("a path that no disk holds is denied below a build folder too, when the odd name is above it", () => {
    for (const x of ["a\0/target/x", "a\ud800/target/x"]) expect(list().deniedInWorkspace(x, all), JSON.stringify(x)).toBe(true);
  });
  test("a list for reading back asks about build folders only when that changes the answer", () => {
    const asked: string[] = [], d = DenyList.only(["vault"]);
    expect(d.deniedInWorkspace("src/target/App.class", x => { asked.push(x); return true; })).toBe(false);
    expect(asked).toEqual([]);
  });
  test("a glob whose folding turns a class around is folded all the same", () => {
    const d = withCase(["[_-a]\\\u00df", "va\uf000?"], true);
    denied(d, "_SS");
    open(d, "_s");
    // On exFAT a name ends before this character, so nothing behind it counts, be it a glob's.
    denied(d, "VA");
  });
  // Steps, not time: a glob of a project's that is asked twice would use up what all of them may take twice as fast.
  test("a glob is matched once for an entry", () => {
    const body = "{?,*}".repeat(30) + "{y,z}";
    /** How long a name that it doesn't match may be before the list gives up. */
    const longest = (glob: string, folder: string, reading: "denied" | "as-written", ignoreCase = false): number => {
      let from = 1, to = 4000;
      while (from < to) {
        const n = Math.ceil((from + to) / 2);
        let spent = false;
        new DenyList([glob], { builtIn: false, reading, ignoreCase, bounded: [glob], onSpent: () => { spent = true; } }).deniedEntry(folder + "b".repeat(n));
        if (spent) to = n - 1; else from = n;
      }
      return from;
    };
    for (const [glob, folder] of [["a/" + body, "a/"], ["**/a/" + body, "x/a/"], ["**/" + body, "x/"]] as const) {
      const once = longest(glob, folder, "as-written");
      expect(once, glob.slice(0, 6)).toBeWithin(50, 4000);
      for (const ignoreCase of [false, true]) expect(longest(glob, folder, "denied", ignoreCase), `${glob.slice(0, 6)} ${ignoreCase}`).toBeGreaterThan(0.8 * once);
    }
    // One with a class that leaves something out is asked twice, and both count.
    const twice = "a/" + "{?,*}".repeat(30) + "[!b]";
    expect(longest(twice, "a/", "denied", true)).toBeWithin(10, 0.7 * longest(twice, "a/", "denied"));
  }, 30_000);
  test("an answer given again takes no more steps than the first time", () => {
    for (const g of ["{q,r}*/s", "a/" + "{?,*}".repeat(30) + "z"]) {
      const d = new DenyList([g], { bounded: [g] }), path = "src/site/target/" + "b".repeat(50) + ".key";
      for (let i = 0; i < 3; i++) expect(d.deniedInWorkspace(path, all), `${g.slice(0, 10)}, time ${i + 1}`).toBe(false);
    }
  });
  test("cheap answers aren't kept, however many paths are asked about", () => {
    const g = "a/{?,*}*z", d = new DenyList([g], { bounded: [g] }), used = (): number => { Bun.gc(true); return heapStats().heapSize; }, before = used();
    for (let i = 0; i < 400_000; i++) d.denied("a/" + i.toString(36).padStart(5, "0"));
    const kept = used() - before;
    // Asked once more after the measuring, or the list and all it kept would be gone by then.
    denied(d, "a/z");
    // Next to nothing. All of them kept take some tens of megabytes.
    expect(kept).toBeLessThan(10 << 20);
  }, 60_000);
  test("the answers that are kept take a bounded part of the memory", () => {
    const g = "a/{?,*}*z", d = new DenyList([g], { bounded: [g] });
    const used = (): number => { Bun.gc(true); return process.memoryUsage().rss; }, before = used();
    for (let i = 0; i < 300; i++) denied(d, "a/" + i + "b".repeat(1_000_000), "path " + i);
    expect(used() - before).toBeLessThan(150 << 20);
  }, 60_000);
});

// Spec 254: a search for links asks a project's globs on their own, as they get so much time and no more.
describe("a project's globs apart from the others", () => {
  test("the built-in ones and the user's stay together, whatever the project lists", () => {
    const d = new DenyList(["*.mine", "*.log", ".env", "*.key"], { bounded: ["*.log", ".env", "*.key"] }), { own, projects } = d.apart();
    expect([d.bounded, own.bounded, projects.bounded, new DenyList(["*.mine"]).bounded]).toEqual([true, false, true, false]);
    const says = (l: DenyList): string[] => [".env", "a.key", "a.pem", "a.mine", "a.log", "a.txt"].filter(f => l.deniedEntry(f));
    expect(says(own)).toEqual([".env", "a.key", "a.pem", "a.mine"]);
    expect(says(projects)).toEqual([".env", "a.key", "a.log"]);
    expect(says(d)).toEqual([".env", "a.key", "a.pem", "a.mine", "a.log"]);
  });
});
