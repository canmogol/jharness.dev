// Asks this port and JHarness's own Java classes the same random questions about child processes: what a run's Seatbelt profile and
// bubblewrap arguments are over trees of files with links, credentials, build folders and sockets, and the smaller rules around them.
//   compare/process/run.sh runs both sides and compares them.
import { chmodSync, existsSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isDirectory } from "../../src/events/files.ts";
import { atOnce } from "../../src/events/slices.ts";
import * as Spelling from "../../src/security/spelling.ts";
import { DenyList } from "../../src/security/denylist.ts";
import { withAuth, authHeader, MAX_HEAD } from "../../src/process/bridge.ts";
import { bubblewrapArgs, namedUnder, writableAsGiven } from "../../src/process/bubblewrap.ts";
import { resolve } from "../../src/process/executables.ts";
import { hidden, hides, hidesWorkspace } from "../../src/process/hiding.ts";
import { realOrAbsolute, userHomeForTests } from "../../src/process/hostpaths.ts";
import { HostSockets, parse } from "../../src/process/hostsockets.ts";
import { NameChecks } from "../../src/process/namechecks.ts";
import { OperationException } from "../../src/process/operationexception.ts";
import { OtherSpellings } from "../../src/process/otherspellings.ts";
import { grants, policy, ProxyRoute, sessionPolicy, type Policy } from "../../src/process/policy.ts";
import { RootAllowlist } from "../../src/process/rootallowlist.ts";
import { checkEnv, proxyRefused } from "../../src/process/runner.ts";
import { keychainMentioned, seatbeltProfile, userTemp } from "../../src/process/seatbelt.ts";
import { StreamRedactor } from "../../src/process/streamredactor.ts";
import { envNameAllowed, EXECUTABLE, REFUSED } from "../../src/process/tooldefinition.ts";
import { Gen } from "../../test/support/gen.ts";

const [out = "", seed = "1", size = "1"] = process.argv.slice(2), g = new Gen(Number(seed)), k = Number(size);
const times = <T>(n: number, f: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => f(i));
const some = <T>(most: number, of: readonly T[]): T[] => times(g.below(most + 1), () => g.of(of));
const chance = (one: number): boolean => g.below(one) === 0;

// ---- Trees ----

/** Tries to make each; a name taken by something else stays as it is. */
const make = (f: () => void): void => { try { f(); } catch { /* taken */ } };
interface Tree { readonly top: string; readonly all: string[] }
const NAMES = ["a", "b", "vault", "certs", "conf", "target", "node_modules", "shared", "x.key", ".env", "plain", ".env.local", "s p", "é", "Target", ".git",
  "q\"b\\c"];
const HOME = [".jharness/settings.json", ".ssh/id_rsa", ".aws/credentials", ".netrc", ".npmrc", ".config/gh/hosts.yml", ".config/gh/config.yml",
  ".config/git/config", ".gitconfig",
  ".m2/settings.xml", ".m2/repository/x.pom", ".cargo/credentials.toml", ".local/lib/py/x.py", "notes/a.txt", ".rustup/t", "bin/tool"];

/** A home with projects in it, tools and services beside it, and links between them all. */
function tree(top: string): Tree {
  make(() => chmodSync(join(top, "home/me/ws/locked"), 0o700)); // from the last time
  rmSync(top, { recursive: true, force: true });
  const all: string[] = [], put = (p: string): void => make(() => {
    mkdirSync(dirname(join(top, p)), { recursive: true });
    writeFileSync(join(top, p), "x", { flag: "wx" });
    all.push(join(top, p));
  });
  for (const d of ["home/me/ws/.jharness", "sess/tmp", "net/callers/main", "net/callers/plugin-x", "serve-1", "run/user", "tmpdir/T",
    "cache/one"]) mkdirSync(join(top, d), { recursive: true });
  for (const f of HOME) if (!chance(5)) put("home/me/" + f);
  for (const f of ["tools/bin/mvn", "tools/lib/x.jar", "py/bin/python3", "venv/bin/pytest", "models/w.bin", "net/proxy-note", "run/user/x.json",
    "home/me/ws/run.sh", "sdk/d/x", "home/me/.jharness/keep"]) put(f);
  make(() => writeFileSync(join(top, "venv/bin/pytest"), `#!${top}/venv/bin/python3 -I\n`));
  make(() => writeFileSync(join(top, "home/me/ws/run.sh"), `#! ${top}/py/bin/python3\t-I\n`));
  make(() => symlinkSync("../../py/bin/python3", join(top, "venv/bin/python3")));
  for (let i = 0; i < 30; i++) {
    const p = "home/me/ws/" + times(1 + g.below(4), () => g.of(NAMES)).join("/");
    if (!chance(4)) put(p);
    else make(() => {
      const to = g.of(all), at = join(top, p);
      mkdirSync(dirname(at), { recursive: true });
      symlinkSync(chance(3) ? dirname(to) : chance(8) ? "nowhere" : to, at);
      all.push(at);
    });
  }
  // Links outside the workspace: a dotfile manager's, the home by another name, a tool's current version, a loop.
  for (const [at, to] of [["home/me/.azure", "dot/azure"], ["home/me/.oci", "ws/a"], ["h", "home/me"], ["w", "home/me/ws"], ["tools/current", "../tools"],
    ["loop", "loop"], ["home/me/.npm", ".ssh"],
    ["c", "cache/one"]] as const) if (!chance(3)) make(() => { symlinkSync(to, join(top, at)); all.push(join(top, at)); });
  if (chance(6)) make(() => { rmSync(join(top, "home/me/.jharness"), { recursive: true }); mkdirSync(join(top, "home/me/dot/jh"), { recursive: true });
    symlinkSync("dot/jh", join(top, "home/me/.jharness")); });
  // A link further along the way there: ~/.jharness -> ~/ws/lnk/jh, ~/ws/lnk -> ~/ws/real.
  // eslint-disable-next-line no-dupe-else-if -- each `chance` draws anew
  else if (chance(6)) make(() => {
    rmSync(join(top, "home/me/.jharness"), { recursive: true });
    mkdirSync(join(top, "home/me/ws/real/jh"), { recursive: true });
    symlinkSync(join(top, "home/me/ws/real"), join(top, "home/me/ws/lnk"));
    symlinkSync(chance(2) ? "ws/lnk/jh" : join(top, "home/me/ws/lnk/jh"), join(top, "home/me/.jharness"));
  });
  else if (chance(8)) make(() => rmSync(join(top, "home/me/.jharness"), { recursive: true }));
  if (chance(3)) make(() => { mkdirSync(join(top, "home/me/ws/locked"), { recursive: true }); writeFileSync(join(top, "home/me/ws/locked/x.key"), "x");
    chmodSync(join(top, "home/me/ws/locked"), 0); });
  return { top, all };
}
/** Sockets that stay when their maker is gone: Bun takes its own away, so another program binds them. */
function sockets(paths: string[]): string[] {
  const made = "import os, socket, sys\nfor p in sys.argv[1:]:\n  try:\n    os.chdir(os.path.dirname(p)); socket.socket(socket.AF_UNIX).bind(os.path.basename(p))\n  except OSError: pass";
  Bun.spawnSync(["/usr/bin/python3", "-I", "-c", made, ...paths], { env: {} });
  return paths.filter(p => existsSync(p));
}

const GLOB = (t: Tree): string => {
  const own = g.of(t.all).slice(join(t.top, "home/me/ws/").length), p = chance(3) ? own.toUpperCase() : own, body = chance(4)
    ? g.of(["*", "**", "a/*", "*.key", "{a,b}/x.key", "*/vault", "*.xml", "home/me"]) : chance(2) ? p : p.split("/").at(-1)!;
  return g.of(["", "", "/", "./", "**/"]) + body.replace(/["\\]/g, "?") + g.of(["", "", "/", "/**", "/*"]);
};
const questions: Record<string, unknown>[] = [], what: string[] = [], answers: unknown[] = [];
const ask = (says: string, q: Record<string, unknown>, a: unknown): void => { what.push(says.replaceAll("\n", "\\n")); questions.push(q); answers.push(a); };
const tried = (f: () => unknown): unknown => {
  try { return f(); }
  catch (e) { return e instanceof OperationException ? "refused: " + e.message : "error"; }
};

// ---- Runs ----

function run(t: Tree, bound: string[]): void {
  const at = (p: string): string => join(t.top, p), any = (): string => g.of(t.all), folder = (): string => dirname(any());
  const home = chance(12) ? null : at("home/me"),
    workspace = realpathSync(at(g.of(["home/me/ws", "home/me/ws", "home/me/ws", "home/me", "home", "home/me/ws/a", "sdk"].filter(p => isDirectory(at(p)))))),
    tmp = at("sess/tmp");
  const writable = some(2, [at("cache/one"), at("c"), at("home/me/.m2"), at("home/me/.cache/new"), at("home/me/notes"), at("sdk"),
    folder()].filter(isDirectory));
  const network = chance(2), route = network || chance(3) ? at("net/proxy.sock") : null, noWorkspace = chance(6);
  const argv = [g.of(["/usr/bin/git", at("tools/bin/mvn"), at("tools/current/bin/mvn"), at("venv/bin/pytest"), at("home/me/ws/run.sh"), at("home/me/bin/tool"),
    at("run/user/x.json")]),
    ...some(4, ["-x", "a", at("models/w.bin"), at("tools/lib/x.jar") + ":" + at("sdk/d"), any(), any(), folder(), at("run/user/x.json"), at("gone"), "/tmp",
      "/etc/hosts", "/"])];
  const env: Record<string, string> = { ...chance(2)
    ? { PATH: some(4, ["/usr/bin", at("tools/bin"), at("tools/current/bin"), at("home/me/bin"), "rel", "", at("loop"), folder()]).join(":") } : {},
    ...chance(2) ? { JAVA_HOME: g.of([at("py"), at("tools/current"), at("home/me"), at("h"), any(), "a b", "/x:y"]) } : {}, ...chance(3) ? { APP: any() }
      : {} };
  const q = {
    kind: "run", user: chance(4) ? at("home/other") : at("home/me"), workspace, tmp, home, hidden: some(4, HOME.map(h => at("home/me/" + h))),
      deny: some(3, times(6, () => GLOB(t))),
    moved: chance(3) ? { XDG_CONFIG_HOME: g.of([at("sdk"), at("home/me"), "/", "rel"]), KUBECONFIG: `${any()}:/dev/fd/3`,
      GH_CONFIG_DIR: g.of([at("w"), at("h"), folder()]) } : {},
    readable: some(2, [at("sdk"), at("home/me"), at("home/me/notes"), at("run/user"), any(), "/nix", at("loop")]),
    reads: { home: some(3, [".npmrc", ".config/gh/hosts.yml", ".config/gh", ".m2/settings.xml", "notes", ".npm", "h", ".ssh", "ws/.env"].map(x =>
      at("home/me/" + x))),
      workspace: some(3, times(5, () => GLOB(t))), deniedFiles: chance(8) },
    confined: { args: argv.filter(() => chance(4)), env: Object.keys(env).filter(() => chance(4)) },
    writable, network, loopback: network && chance(4), semaphores: chance(8) && false, serveSocket: chance(5) ? at("serve-1/s") : null, userTemp: chance(4),
      temp: g.of([at("tmpdir/T"), t.top, "/", at("gone"), at("home/me/ws")]),
    noWorkspace, route, caller: g.of(["main", "plugin-x", "Sub Agent/1"]), argv, env, cwd: g.of([workspace, workspace, at("sdk"), t.top]),
    sockets: { folders: some(1, [at("run")]), bound: some(6, [...bound, at("gone.sock")]) }, files: times(20, any),
  };
  userHomeForTests(q.user);
  const p = home === null ? policy(workspace, tmp, q.hidden, { deny: new DenyList(q.deny), readable: q.readable })
    : { ...sessionPolicy(workspace, tmp, home, q.deny, q.moved), readable: q.readable };
  const answer = tried(() => {
    const real: Policy = { ...p, hidden: p.hidden.map(realOrAbsolute) };
    const gr = grants({ writable: writable.map(realOrAbsolute), network, loopback: q.loopback, serves: q.serveSocket === null ? 0
      : 8080, serveSocket: q.serveSocket,
      userTemp: q.userTemp, noWorkspace, reads: q.reads, confined: q.confined });
    const r = route === null ? null : new ProxyRoute(4321, route, "u", "p", q.caller), hideWorkspace = hidesWorkspace(real, gr, argv, q.cwd),
      s = new HostSockets(q.sockets.folders, q.sockets.bound);
    const root = (): RootAllowlist => RootAllowlist.of({ home: q.user, sessionTmp: tmp, runtime: s.folders, readable: real.readable, toolReads: gr.reads.home,
      commands: [argv], env, workspace,
      confined: gr.confined });
    const list = (x: readonly string[]): string => `[${x.join(", ")}]`;
    return {
      hides: hideWorkspace,
      seatbelt: tried(() => seatbeltProfile(real, gr, r,
        { userTemp: q.userTemp ? userTemp(q.temp, q.user, workspace) : null, hideWorkspace }).split("\n").slice(0, -1)),
      bubblewrap: tried(() => bubblewrapArgs(real, q.cwd, { ...gr, writable: writableAsGiven(writable) }, r,
        { named: namedUnder(argv, s.folders, gr.confined.args), hideWorkspace, sockets: s, root: root() })),
      root: tried(() => [list(root().readable), list(root().reads)]),
      seen: tried(() => q.files.map(hides(hidden(real, gr, hideWorkspace))).map(x => x ? "1" : "0").join("")),
    };
  });
  ask(`run ${JSON.stringify({ ...q, files: undefined, user: undefined }).replaceAll(t.top, "~")}`, q, answer);
}

/** One under /tmp, which a child sees empty, and one that isn't; run.sh takes the first away. */
const tops = [join(realpathSync(mkdirSync(out, { recursive: true }) ?? out), "tree"), `/tmp/jharness-compare-${Bun.hash(realpathSync(out)).toString(36)}`];
for (let n = 0; n < 40 * k; n++) for (const [i, base] of tops.entries()) {
  const t = tree(`${base}/${n}`), w = join(t.top, "home/me/ws");
  // A run that isn't refused for a missing ~/.jharness makes it, for its stand-in: Java starts from the same disk.
  const own = join(t.top, "home/me/.jharness"), missing = !existsSync(own);
  const bound = sockets([w + "/dev.sock", t.top + "/net/proxy.sock", t.top + "/sdk/svc.sock", t.top + "/run/user/bus", t.top + "/home/me/notes/n.sock"]);
  for (let j = 0; j < 25 + i; j++) run(t, bound);
  if (missing) rmSync(own, { recursive: true, force: true });
}
userHomeForTests(null);

// ---- Texts ----

const text = (of: readonly string[], most: number): string => times(g.below(most + 1), () => g.of(of)).join("");
for (let i = 0; i < 4000 * k; i++) {
  const secrets = times(1 + g.below(3), () => text(["a", "b", "*", "é"], 7)), reads = times(g.below(8), () => text(["a", "b", ".", "*", "é", "\n"], 9)),
    r = new StreamRedactor(secrets);
  ask(`redact ${JSON.stringify([secrets, reads])}`, { kind: "text", ask: "redact", text: "", secrets, reads }, reads.map(x => r.feed(x) + "|").join("")
    + r.finish());
}
for (let i = 0; i < 1500 * k; i++) {
  const s = times(g.below(5), () => text(["0: ", "2 ", "0 ", "10000 ", "0001 ", "01 ", "123 ", " ", "/", "a", "@", "b c", "\t", "..", "//", "\0", "\u00a0"],
    12)).join("\n");
  ask(`listing ${JSON.stringify(s)}`, { kind: "text", ask: "listing", text: s }, tried(() => parse(s)));
}
const auth = authHeader("jharness:tok");
for (let i = 0; i < 4000 * k; i++) {
  const s = g.of(["CONNECT h:1 HTTP/1.1\r\n", "GET http://h/ HTTP/1.1\r\n", ""])
    + text(["Host: h", "\r\n", "\r\n", "\r", "\n", "Proxy-Authorization", "proxy-AUTHORIZATION", ":", ": x", " ", "\t", "\u00a0", "-Note", "\x1c", chance(30)
    ? "a".repeat(MAX_HEAD - g.below(200)) : "a"], 12)
    + g.of(["\r\n\r\n", "\r\n\r\n", "", "\r\n\r\nbody\r\n\r\n"]);
  const b = Buffer.from(s, "latin1"), end = b.subarray(0, MAX_HEAD).indexOf("\r\n\r\n") + 4;
  ask(`head ${JSON.stringify(s.slice(0, 300))}`, { kind: "text", ask: "head", text: s },
    (end < 4 ? b : Buffer.concat([withAuth(b.subarray(0, end), auth), b.subarray(end)])).toString("latin1"));
}
for (let i = 0; i < 4000 * k; i++) {
  const s = text(["LD_", "ld_x", "PATH", "HTTP", "S", "_PROXY", "NPM", "P", "_CONFIG_", "PROXY", "NOPROXY", "YARN_", "GIT_", "GIT_CONFIG_KEY_", "VALUE_", "1",
    "12", "npm_config_", "color", "fund", "JAVA_HOME", "XDG_", "RUNTIME_DIR", "NODE_OPTIONS",
    "A", "é", "\n", " ", "sh", "bash", "make", "bubblewrap ", "0.8", "0.7.9", ".1", "connect EPERM ", "operation not Permitted", "127.0.0.1", "localhost",
      ":4321", " port 4321", "0", "KEYCHAIN", "-50", "OSStatus", "failed to get", "-", "K"], 5);
  ask(`words ${JSON.stringify(s)}`, { kind: "text", ask: "words", text: s },
    [envNameAllowed(s), EXECUTABLE.test(s), REFUSED.has(s), tried(() => { checkEnv({ [s]: "x" }); return "ok"; }), proxyRefused(s, 4321),
      keychainMentioned("seatbelt", s)]);
}
for (let i = 0; i < 2000 * k; i++) {
  const s = text(["a", "b", "c", "\n", "\n", "\r", "\u2028", "x".repeat(4096), "y"], 10),
    q = { kind: "lines", text: s, looks: g.below(4), cutStart: chance(2), cutEnd: chance(2) };
  const c = new NameChecks(n => n.includes("a"), Infinity, q.looks);
  ask(`lines ${JSON.stringify(q).slice(0, 300)}`, q, atOnce(c.lines(s, q.cutStart, q.cutEnd, l => !c.fits(l) || c.hides(l) ? null : `<${l}>`)));
}
const spelled = tops[0]! + "/spelled";
for (const f of ["a/b/c", "A/x", "b", "é/a", "a/.jharness/s", "ss/x"]) make(() =>
  { mkdirSync(dirname(join(spelled, f)), { recursive: true }); writeFileSync(join(spelled, f), "x"); });
for (let i = 0; i < 6000 * k; i++) {
  const name = (): string => times(1 + g.below(3),
    () => g.of(["a", "A", "b", "B", "c", "C", "x", "X", "é", "É", "e\u0301", "ß", "ss", ".jharness", ".JHARNESS", "s", "S"])).join("/");
  const q = { kind: "spellings", top: spelled, added: times(g.below(5), name).sort(), entries: times(g.below(5), () => g.of(["H ", "H ", "S ", "h "]) + name()),
    changed: some(2, times(3, name)) };
  const o = new OtherSpellings(), b = (s: string): Buffer => Buffer.from(s);
  q.added.forEach(a => o.added(b(a)));
  q.entries.forEach(a => o.entry(b(a)));
  q.changed.forEach(a => o.changed(b(a)));
  q.added.forEach(a => o.replacing(b(a)));
  const l = atOnce(o.lost(spelled, Spelling.same));
  ask(`spellings ${JSON.stringify(q)}`, q, [o.isEmpty, o.meets, o.nothingAtRisk, l === null ? "" : [l.entry, l.place, l.by, l.project].join("|")]);
}
const bins = tops[0]! + "/bins";
rmSync(bins, { recursive: true, force: true });
for (const d of ["one", "two", "ws/bin", "open"]) mkdirSync(join(bins, d), { recursive: true });
for (const [f, mode] of [["one/git", 0o755], ["one/rustup", 0o755], ["one/rg", 0o644], ["two/git", 0o757], ["two/npm-cli.js", 0o755], ["ws/bin/git", 0o755],
  ["open/rg", 0o755], ["open/rustup", 0o755]] as const) {
  writeFileSync(join(bins, f), "x");
  chmodSync(join(bins, f), mode);
}
for (const [at, to] of [["one/cargo", "rustup"], ["two/npm", "npm-cli.js"], ["two/rg", "../ws/bin/git"], ["lnk", "ws/bin"], ["open/cargo", "rustup"],
  ["two/cargo", "../one/rustup"], ["one/node", "gone"]] as const) symlinkSync(to, join(bins, at));
chmodSync(join(bins, "open"), 0o777);
for (let i = 0; i < 1500 * k; i++) {
  const q = { kind: "found", name: g.of(["git", "rg", "cargo", "npm", "node", "sh", "../git", ""]),
    path: some(4, ["one", "two", "ws/bin", "open", "lnk", "gone", "one/"].map(d => join(bins, d) + (d.endsWith("/") ? "/" : "")).concat("rel", "")).join(":"),
    workspace: join(bins, g.of(["ws", "ws", "lnk", "one"])) };
  ask(`found ${JSON.stringify(q)}`, q, tried(() => { const e = resolve(q.name, q.workspace, q.path); return e === null ? "none"
    : `${e.path} ${e.launchPath} ${e.searchDir}`; }));
}

const line = (a: unknown): string => JSON.stringify(a);
writeFileSync(join(out, "tmp"), tops[1]!);
writeFileSync(join(out, "questions.json"), JSON.stringify(questions));
writeFileSync(join(out, "bun"), answers.map(line).join("\n") + "\n");
writeFileSync(join(out, "what"), what.join("\n") + "\n");
const runs = answers.filter((_, i) => questions[i]!["kind"] === "run") as { bubblewrap: unknown; seatbelt: unknown }[];
console.log(`${answers.length} questions: ${runs.length} runs over ${2 * 40 * k} trees (${runs.filter(r => typeof r.bubblewrap === "string").length} refused by bubblewrap's rules, ${
  runs.filter(r => typeof r === "string" || typeof r.seatbelt === "string").length} by Seatbelt's), ${answers.length - runs.length} smaller ones`);
