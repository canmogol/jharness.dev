// Asks this port and JHarness's own Java classes the same random questions and shows where the answers differ.
//   port/compare/run.sh runs both sides and compares them.
import { existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DenyList } from "../../src/security/denylist.ts";
import { FilePolicy, type Target } from "../../src/security/filepolicy.ts";
import { check, glob, GlobError } from "../../src/events/glob.ts";
import * as P from "../../src/events/paths.ts";
import { atOnce } from "../../src/events/slices.ts";
import * as Spelling from "../../src/security/spelling.ts";
import { PathError, Workspace } from "../../src/security/workspace.ts";
import { Gen } from "../../test/support/gen.ts";

const [out = "", seed = "1", size = "1"] = process.argv.slice(2), g = new Gen(Number(seed)), k = Number(size);
const many = (min: number, max: number, of: readonly string[]): string[] => Array.from({ length: min + g.below(max - min + 1) }, () => g.of(of));
mkdirSync(out, { recursive: true });
const base = realpathSync(out) + "/tree";

const GLOB = ["a", "b", "c", "K", "x", ".", "-", "^", "!", "/", "/", "*", "**", "**/", "/**", "./", "?", "[", "]", "[ab]", "[!a]", "[a-c]", "[^a]", "[-a]", "[a-]",
  "[.-0]", "{", "}", ",", "{a,b}", "{a,*b/}", "\\", "\\/", "\\*", "\\[", "&&", "[a&&b]", "[a[b]", "é", "e\u0301", "ß", "ſ", "ﬁ", "İ", "ı", "ς", "Σ", "\u212a", "\u0958", "😀", "\n",
  "target", "node_modules", "vault", "$", "(", ")", "|", "+", "#", " ", "\u200d", "\uf000"];
const NAME = ["a", "b", "c", "k", "K", "x", ".", "-", "^", "!", "ab", "A", "é", "e\u0301", "E\u0301", "ß", "SS", "ss", "ſ", "s", "ﬁ", "fi", "İ", "i", "ı", "I", "ς", "Σ", "σ", "\u212a", "\u0958", "😀", "\n",
  "[", "]", "{", ",", "}", "\\", "*", "?", "&", "$", "(", "+", "#", " ", "\u200d", "\uf000", "\ufeff", ".env", ".git", "id_rsa", ".key", "target", "node_modules", "vault"];
const nameOf = (): string => many(1, 3, NAME).join("");
const lists: { globs: string[]; ignoreCase: boolean; folder: string; paths: string[] }[] = Array.from({ length: 6000 * k }, () => ({
  folder: g.of(["a", "a/b", "target", "vault"]),
  globs: Array.from({ length: 1 + g.below(2) }, () => many(1, 5, GLOB).join("")), ignoreCase: g.below(2) === 0,
  paths: Array.from({ length: 40 }, () => g.below(12) === 0 ? g.of(["", ".", "/", "a//b", "./target/a", "/a/b", "a/../b", "a/"]) : Array.from({ length: 1 + g.below(4) }, nameOf).join("/").replaceAll("\\", "-")), // a "\\" denies more here than there (product/differences.md)
}));
// Of folders whose entries are asked about: the definitions in .jharness, and any other.
const FOLDER = [".jharness/skills", ".jharness/agents", "a/b", "vault"], IN = [".jharness", ".jharness/", "skills", "agents", "/skills/", "zorro", "release", "zorro.*", "SKILL.md",
  "*.md", "**/", "/**", "/*", "/*.*", "./", "/", "*", "**", "{skills,agents}", "{skills/*/*,skills/zorro}", "{a,zorro}", "{,x}", ",", "{", "}", "[!f]*", "z*", ".", "a/b", "vault", "\\"];
const ENTRY = ["zorro", "release", "zorro/SKILL.md", "release/SKILL.md", "zorro.md", "a", "x", "f/helpers.js", "vault", ".env"];
lists.push(...Array.from({ length: 6000 * k }, () => ({ globs: Array.from({ length: 1 + g.below(2) }, () => many(1, 6, IN).join("")), ignoreCase: g.below(4) === 0, folder: g.of(FOLDER), paths: ENTRY })));
// Many braces and stars, and names that almost match: each took minutes or longer with a regular expression.
const AGAIN = ["{a,a}", "{a,?}", "{a,[a-c]}", "{*,a}", "{**,a}", "{a,aa,}", "{a,}", "*a", "**a", "**/a", "?*", "{a,b/}", "{*a,a*}", "*", "**"];
const hostile = Array.from({ length: 600 * k }, () => {
  const again = many(1, 3, AGAIN).join("").repeat(20 + g.below(180)), end = g.of(["", "b", "/b", "/**", "x*"]), n = 20 + g.below(130);
  return { glob: g.of(["", "x/", "**/"]) + again + end, name: g.of(["", "x/"]) + g.of(["a", "a/", "ab/"]).repeat(n).replace(/\/$/, "") };
});
lists.push(...hostile.slice(0, 300 * k).map(({ glob, name }, i) => ({ globs: [glob], ignoreCase: i % 2 === 0, folder: "x", paths: [name, name + "c", name + "b", name + "/b", "x/" + name + "/y"] })));
/** Globs that folding breaks as a whole, or changes, with names that only the folded form matches. */
const FOLDS = ["[_-a]", "[Z-a]", "[A-ß]", "[a-\u0131]", "[s-\u0131]", "[!\u0131]", "\u0131", "ma\u00df", "\u00df", "\\\u00df", "\\\u200d", "\u200d", "\uf000", "{gru\u00df\u200d,x}", "\ufb01x", "\u0130", "e\u0301", "\\/", "\\/**", "/**", "/", "**", "a", ".txt", "*"];
const FOLDED = ["a", "_", "b", "mass", "MASS", "ss", "SS", "\u00df", "\u1e9e", "gruss", "x", "fix", "FI", "i\u0307", "\u0131", "\u0130", "z", "\u00e9", "E\u0301", ".txt", "target", "\ufeff"];
lists.push(...Array.from({ length: 6000 * k }, () => ({ globs: [many(1, 4, FOLDS).join("")], ignoreCase: g.below(8) > 0, folder: "x",
  paths: Array.from({ length: 24 }, () => g.of(["", "", "/", "x/"]) + Array.from({ length: 1 + g.below(3) }, () => many(1, 2, FOLDED).join("")).join("/")) })));
lists.push({ globs: ["\\/**\uf000"], ignoreCase: true, folder: "x", paths: ["/target", "\ufeff/target", "a/b", "a"] });
const NO_JDK = /[\n]/;
const globs = [...Array.from({ length: 20_000 * k }, () => {
  const glob = many(1, 6, GLOB).join(""), paths = Array.from({ length: 20 }, () => Array.from({ length: 1 + g.below(3) }, nameOf).join("/")).map(p => P.of(p)).filter(p => p !== ""),
    jdk = !NO_JDK.test(glob);
  return { glob, ignoreCase: false, jdk, paths: jdk ? paths.filter(p => !NO_JDK.test(p)) : paths };
}), ...hostile.slice(300 * k).map(({ glob, name }, i) => ({ glob, ignoreCase: i % 2 === 0, jdk: false, paths: [name, name + "c", name + "b", name + "/b"] }))];
/** Whether the settings take a glob, and what they say of one that isn't valid. */
const SPELLED = ["[", "[", "]", "]", "[!", "[^", "[-", "-", "-", "!", "^", "&&", "&", "{", "}", ",", "\\", "/", "*", "**", "?", "a", "b", "z", "A", "_", "0", "é", "e\u0301", "\u212b", "\u2126", "\u2100", "ß",
  "\u200d", " ", "\n", "[a-z]", "[z-a]", "[]", "[!]", "[\u2100-\u2126]", "{a,b}"], checks = Array.from({ length: 60_000 * k }, () => many(1, 7, SPELLED).join(""));
const names = Array.from({ length: 20_000 * k }, () => g.below(3) === 0
  ? String.fromCodePoint(...Array.from({ length: 3 }, () => { const c = 0x80 + g.below(0x2fff); return c; }), 0x2f, 0x10000 + g.below(0x1ffff)).normalize(g.of(["NFC", "NFD"]))
  : Array.from({ length: 1 + g.below(3) }, () => many(1, 3, [...NAME, ".jharness", ".JHARNE\u1e9e", ".jharne\u017fs"]).join("")).join("/")).filter(s => !s.includes("\n"));

if (!existsSync(base)) {
  const home = "ws/home/me", files = ["ws/a/f.txt", "ws/a/.env", "ws/.env", "ws/target/x.key", "ws/target/d/y.pem", "ws/a/node_modules/p/k.key", "ws/vault/s", "ws/a/vault/s", "ws/.git/config",
    "ws/sub/.git/HEAD", "ws/.jharness/settings.json", "ws/sub/.jharness/x", "ws/Target/z.key", "docs/d.txt", "docs/.env", "docs/vault/x", "out/secret", "ws/xdg/gh/hosts.yml",
    ...[".jharness/secrets", ".aws/credentials", ".netrc", ".config/gh/hosts.yml", "notes.txt", ".jharness-x"].map(f => `${home}/${f}`), "ws/dot/ssh/config"];
  for (const f of files) { mkdirSync(join(base, dirname(f)), { recursive: true }); writeFileSync(join(base, f), "x"); }
  for (const [l, to] of [["ws/in", "a"], ["ws/up", ".."], ["ws/esc", "../out"], ["ws/gone", "nowhere"], ["ws/loop", "loop"], ["ws/env", ".env"], ["ws/cfg", ".jharness"], ["ws/a/target", "../vault"],
    ["ws/tl", "target"], ["ws/pub.txt", "target/x.key"], [`${home}/.ssh`, "../../dot/ssh"], ["ws/me", "home/me"], ["dl", "docs"], ["wl", "ws"]] as const) symlinkSync(to, join(base, l));
}
const PART = ["a", "f.txt", ".env", ".ENV", "target", "Target", "TARGET", "node_modules", "p", "k.key", "x.key", "vault", "Vault", "s", "..", "..", ".", "", ".git", ".GIT", "config", ".jharness", ".JHARNESS",
  ".jharne\u017fs", "settings.json", "home", "me", "ME", ".aws", ".AWS", "credentials", ".netrc", ".config", "gh", "hosts.yml", ".ssh", "dot", "ssh", "in", "up", "esc", "gone", "loop", "env", "cfg", "tl", "pub.txt",
  "sub", "xdg", "new", "docs", "d.txt", "ws", "notes.txt", ".jharness-x", "\n", " "];
const START = ["", "", "", "", "./", base + "/ws/", base + "/ws/", base + "/docs/", base + "/dl/", base + "/wl/", base + "/out/", base + "/", "/", base + "/ws/home/me/", "home/me/"];
const policies = [["ws", ["docs"], []], ["ws", ["docs"], ["vault", "/a/f.txt", "d.*"]], ["ws/home/me", [], ["notes.txt/"]], ["", [], ["**/vault/**"]], ["docs", ["ws/home/me", "ws"], []], ["wl", ["dl"], ["target"]]].map(
  ([ws, mounts, deny]) => ({ workspace: join(base, ws as string), mounts: (mounts as string[]).map(m => join(base, m)), deny: deny as string[], home: base + "/ws/home/me",
    paths: ["", " ", ".", "/", "..", ...Array.from({ length: 2500 * k }, () => g.of(START) + many(1, 5, PART).join("/"))] }));

// Without the words of D-318 in a refusal.
const tried = (f: () => string): string => {
  try { return f(); }
  catch (e) { return e instanceof PathError ? "no: " + e.message.replace("; only the user can open it, in ~/.jharness/protected-files", "") : "error"; }
};
const show = (t: Target): string => `${t.path} ${t.display} ${t.relative} ${t.mounted}`, bit = (b: boolean): number => b ? 1 : 0;
const answers: [string, string][] = [];
let slowest = { ms: 0, what: "" };
/** One match, which has to be quick whatever the glob is. */
const timed = (glob: string, name: string, f: () => boolean): boolean => {
  const t = performance.now(), is = f(), ms = performance.now() - t;
  if (ms > slowest.ms) slowest = { ms, what: `${glob.slice(0, 60)}…, ${glob.length} characters, on ${name.length} characters` };
  return is;
};
/** The globs for rg as the original gives them: ours come in both Unicode forms too, and in a mount those with a path from its top have the mount's in front. */
const forRg = (d: DenyList, inMount: boolean): string[] => d.globs.flatMap(g => {
  const one = new DenyList([g], { builtIn: false }), [plain] = one.ripgrepGlobs(), [there] = one.ripgrepGlobs("/mount");
  return plain === undefined ? [] : [inMount && !there!.startsWith("//mount/") ? there! : plain];
});
for (const q of lists) {
  const what = JSON.stringify(q);
  // Ours also asks a class that leaves something out with case kept, which the original didn't.
  let d: DenyList, only: DenyList;
  try { d = new DenyList(q.globs, { ignoreCase: q.ignoreCase, oneWay: true }); only = DenyList.only(q.globs); }
  catch (e) {
    if (!(e instanceof GlobError)) throw e;
    answers.push([what, "bad glob"]);
    continue;
  }
  const yes = (): boolean => true;
  answers.push([what, `rg [${forRg(d, false).join(", ")}] [${forRg(d, true).join(", ")}] ` + q.paths.map(p => [timed(q.globs.join(" "), p, () => d.denied(p)), only.denied(p), d.deniedInWorkspace(p, yes), d.deniedInWorkspace(p, x => x.length % 2 === 0),
    only.deniedInWorkspace(p, yes), d.inBuildFolder(p, yes), atOnce(d.namesEntry(q.folder, p, true)), atOnce(d.namesEntry(q.folder, p, false))].map(bit).join("") + tried(() => String(bit(d.deniedEntry(p)))) + " ").join("")]);
}
for (const q of globs) answers.push([JSON.stringify(q), ((): string => {
  try { const m = glob(q.glob, q.ignoreCase); return q.paths.map(p => bit(timed(q.glob, p, () => m(p)))).join(""); }
  catch (e) { if (!(e instanceof GlobError)) throw e; return "bad glob"; }
})()]);
for (const s of checks) answers.push([JSON.stringify(s), ((): string => { try { check(s); return "valid"; } catch (e) { if (e instanceof GlobError) return e.why; throw e; } })()]);
for (const s of names) answers.push([JSON.stringify(s), [Spelling.key(s), Spelling.fold(Spelling.withoutIgnored(s)), Spelling.inAnyProjectFolder(s), Spelling.inProjectFolder(s)].join("|")]);
for (const q of policies) {
  const p = new FilePolicy(new Workspace(q.workspace), q);
  for (const x of q.paths) {
    const what = `${q.workspace.slice(base.length)} ${JSON.stringify(x)}`;
    for (const c of ["read", "write", "stage", "delete"] as const) answers.push([`${c} ${what}`, tried(() => show(p[c](x)))]);
    answers.push(["hidden, keepsFolder, givenInBuildFolder, readsPlain " + what, [p.hidden(x), p.keepsFolder(x), p.givenInBuildFolder(x), p.readsPlain(x)].join(" ")]);
  }
}
writeFileSync(join(out, "questions.json"), JSON.stringify({ lists, globs, checks, names, policies }));
writeFileSync(join(out, "bun"), answers.map(([, a]) => a.replaceAll("\n", "\\n")).join("\n") + "\n");
writeFileSync(join(out, "what"), answers.map(([w]) => w).join("\n") + "\n");
console.log(`${answers.length} questions: ${lists.length} glob lists with up to 40 paths each, ${globs.length} globs (${globs.filter(q => q.jdk).length} asked of the JDK's own matcher), ${checks.length} checks of globs, ${names.length} names, ${answers.length - lists.length - globs.length - checks.length - names.length} policy calls; ${answers.filter(([, a]) => a === "bad glob").length} lists with a bad glob`);
console.log(`the slowest match took ${slowest.ms.toFixed(1)} ms: ${slowest.what}`);
if (slowest.ms > 1000) throw new Error("a match takes too long");
