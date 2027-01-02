import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync } from "node:fs";
import { interpreter, RootAllowlist, type Asked } from "../../src/process/rootallowlist.ts";
import { cleanUp, dir, file, link, temp } from "../support/help.ts";
import { LINUX, outsideTmp } from "../support/sandbox.ts";

afterEach(cleanUp);

/** Outside /tmp, which the allowlist leaves to the private /tmp's own rule. */
let base: string, home: string, sessionTmp: string;
beforeEach(() => {
  base = outsideTmp();
  home = dir(base, "home");
  sessionTmp = dir(base, "sess/tmp");
});
const of = (argv: string[] = [], env: Record<string, string> = {}, readable: string[] = [], more: Partial<Asked> = {}): RootAllowlist =>
  RootAllowlist.of({ home, sessionTmp, runtime: [], readable, commands: [argv], env, ...more });

// The allowlist builds bubblewrap's root, on Linux only; macOS's own folder layout isn't its business.
describe.if(LINUX)("RootAllowlistTest", () => {
  test("theSystemFoldersAndTheirLinks", () => {
    const r = of();
    expect(r.folders).toContain("/usr");
    expect(r.folders).toContain("/etc");
    for (const f of ["/", "/home", "/var"]) expect(r.folders).not.toContain(f);
    if (lstatSync("/bin").isSymbolicLink()) {
      expect(r.links.get("/bin")).toBe("usr/bin"); // merged /usr: /bin stays a link
      expect(r.folders).not.toContain("/usr/bin"); // inside /usr already
    }
    expect(r.folders.filter(f => !existsSync(f) || /^\/(tmp|run|proc)(\/|$)/.test(f))).toEqual([]);
  });

  test("aProgramInABinFolderBringsItsPrefix", () => {
    const v = base + "/nvm/versions/node/v26", cli = file(v + "/lib/node_modules/npm/bin/npm-cli.js", "");
    dir(v, "bin");
    const npm = link(v + "/bin/npm", "../lib/node_modules/npm/bin/npm-cli.js"), r = of([npm, "test"]);
    expect(r.folders).toContain(v);
    expect(r.folders).not.toContain(base + "/nvm"); // only the prefix
    expect([r.shows(cli), r.shows(npm)]).toEqual([true, true]);
  });

  test("aPathThroughLinksIsPutBackHopByHop", () => {
    const maven = base + "/sdkman/candidates/maven", jdk = dir(base, "jdks/25"), l = link(base + "/java-home", jdk);
    file(maven + "/3.9.9/bin/mvn", "");
    const current = link(maven + "/current", "3.9.9"), r = of([], { PATH: current + "/bin:/usr/bin", JAVA_HOME: l, HOME: home });
    expect(r.folders).toContain(maven + "/3.9.9");
    expect(r.folders).toContain(jdk);
    expect([r.links.get(current), r.links.get(l)]).toEqual(["3.9.9", jdk]);
    expect(r.folders).not.toContain(home);
    const s = r.args(home).join(" ");
    for (const x of ["--symlink 3.9.9 " + current, "--ro-bind /sys /sys", "--dir " + home]) expect(s).toContain(x);
  });

  test("neverTheRootTmpTheHomeOrAboveTheSessionTemp", () => {
    const bin = dir(home, "bin"), tool = file(bin + "/tool", ""), notes = file(home + "/notes.txt"), net = file(base + "/sess/proxy-auth");
    const r = of([tool, notes, net, "/", "/tmp/x"], { PATH: bin + ":/:/tmp" }, [home, "/"]);
    // ~/bin itself, not the home above it; a file in the home, or beside the session's temp folder, alone.
    for (const f of [bin, notes, net]) expect(r.folders).toContain(f);
    for (const never of [home, "/", "/tmp", base + "/sess", base]) expect(r.folders).not.toContain(never);
  });

  // A virtual environment's console script outside the workspace (pipx's): its #! line names the environment's python, a link to a
  // Python installed in the home (uv's, pyenv's), which comes with its prefix. One in the workspace brings nothing in.
  test("aScriptsInterpreterComesWithItsPrefixUnlessTheWorkspaceChoseIt", () => {
    const python = file(base + "/uv/python/cpython-3.12/bin/python3.12", ""), ws = dir(base, "ws"), venvs = [dir(base, "pipx/venvs/t/bin"), dir(ws, ".venv/bin")];
    for (const venv of venvs) {
      link(venv + "/python", python);
      file(venv + "/pytest", `#!${venv}/python -I\nimport pytest\n`);
    }
    expect(of([venvs[0] + "/pytest", "-x"]).folders).toContain(base + "/uv/python/cpython-3.12");
    expect(interpreter(venvs[0] + "/pytest")).toBe(venvs[0] + "/python");
    expect([interpreter(python), interpreter(base + "/missing")]).toEqual([null, null]);
    expect(of([venvs[1] + "/pytest"], {}, [], { workspace: ws }).folders.filter(f => f.startsWith(base + "/uv"))).toEqual([]);
  });

  // Arguments and environment variables a project's tool file or the model chose bring nothing in; the same values from the host or the
  // user do.
  test("confinedValuesBringNothingIn", () => {
    const app = dir(base, "app"), data = file(base + "/data/d.txt"), sdk = dir(base, "sdk"), argv = ["/usr/bin/true", data, "--x"], env = { APP_DIR: app, SDK: sdk };
    const open = of(argv, env).folders, confined = of(argv, env, [], { confined: { args: [data], env: ["APP_DIR"] } }).folders;
    for (const f of [app, base + "/data", sdk]) expect(open).toContain(f);
    expect([app, base + "/data", sdk].filter(f => confined.includes(f))).toEqual([sdk]);
  });

  test("jharnesssOwnFolderIsNeverBound", () => {
    const own = home + "/.jharness", tools = dir(own, "tools"), l = link(base + "/jh", own), r = of(["/usr/bin/true", tools], { J: l }, [own, l]);
    expect(r.shows(tools)).toBeFalse();
    expect(r.folders.filter(f => f.startsWith(own))).toEqual([]);
  });

  test("anArgumentFileBringsItsFolderAndAClassPathEachEntry", () => {
    const w = file(base + "/models/w.bin", ""), jar = file(base + "/m2/org/x/1.0/x-1.0.jar", ""), classes = dir(base, "proj/target/classes");
    const r = of(["/usr/bin/java", "-cp", jar + ":" + classes, "--weights", w, base + "/missing"]);
    for (const f of [base + "/models", base + "/m2/org/x/1.0", classes]) expect(r.folders).toContain(f);
    for (const f of [base + "/proj/target", base + "/missing"]) expect(r.folders).not.toContain(f);
  });

  test("settingsAddFoldersAndALinkLoopAddsNothing", () => {
    const sdk = dir(base, "data/sdk"), a = link(base + "/loop-a", base + "/loop-b");
    link(base + "/loop-b", a);
    const r = of([a + "/bin/x"], { PATH: a }, [sdk]);
    expect(r.readable).toEqual([sdk]);
    expect(r.links.has(a)).toBeFalse();
    expect([r.shows(sdk + "/deep/file"), r.shows(base + "/data")]).toEqual([true, false]);
  });

  test("theRealHomesDefaults", () => {
    file(home + "/.gitconfig", "[user]\n");
    file(home + "/.bashrc", "");
    dir(home, ".rustup/toolchains");
    dir(home, ".config/git");
    const r = of();
    for (const f of [".gitconfig", ".rustup", ".config/git"]) expect(r.folders).toContain(home + "/" + f);
    expect([r.shows(home + "/.bashrc"), r.shows(home + "/.config/other")]).toEqual([false, false]);
  });

  /** What a run brings in besides what every run has. */
  const brings = (...a: Parameters<typeof of>): string[] => { const every = of(); return of(...a).folders.filter(f => !every.folders.includes(f)); };

  test("a PATH entry brings its toolchain, and any other variable only the one path that it is", () => {
    const bin = dir(base, "t/one/bin"), tools = dir(base, "t/two/tools"), colon = dir(base, "t/three:four"), space = dir(base, "t/five six");
    expect(brings([], { PATH: `${bin}:${tools}` })).toEqual([base + "/t/one", tools]);
    expect(brings([], { TOOL: bin })).toEqual([bin]);
    // Several paths, or an option with one in it, aren't one path; nor is what begins at no root.
    for (const v of [`${bin}:${tools}`, colon, space, "-Dhome=" + bin, bin.slice(1), ""]) expect(brings([], { LIST: v }), v).toEqual([]);
    expect(brings([], { PATH: `${bin.slice(1)}::.:${tools.slice(1)}` }), "a relative entry of PATH").toEqual([]);
    expect(brings(["relative/tool", "--dir=" + bin, bin.slice(1)], {}, [bin.slice(1)])).toEqual([]);
  });

  test("a folder that holds the home or the session's temp folder isn't brought in by any of them", () => {
    const sess = base + "/sess", tool = file(home + "/tool"), beside = file(sess + "/tool");
    for (const [what, folders] of [["a setting", brings([], {}, [sess, home, base])], ["a variable", brings([], { A: sess, B: home, C: base })], ["PATH", brings([], { PATH: `${sess}:${home}:${base}` })],
      ["a program", brings([sess])], ["an argument", brings(["/usr/bin/true", sess, home])], ["a tool's own reads", brings([], {}, [], { toolReads: [sess, home] })]] as const) expect(folders, what).toEqual([]);
    // A program right in one of them comes alone.
    expect([brings([tool]), brings([beside])]).toEqual([[tool], [beside]]);
    // The temp folder itself is nobody's secret, and what lies in it neither.
    expect(brings([], { TMPDIR: sessionTmp })).toEqual([sessionTmp]);
  });

  test("a program's folder comes with the one above it only when it is called bin", () => {
    const tool = file(base + "/t/v1/tools/x"), other = file(base + "/t/v2/bin/y");
    expect(brings([tool])).toEqual([base + "/t/v1/tools"]);
    expect(brings([other])).toEqual([base + "/t/v2"]);
  });

  test("without a home, a temp folder or a workspace the rest is as ever", () => {
    const bin = dir(base, "t/one/bin"), none = of([], { PATH: bin }, [], { home: null, sessionTmp: null });
    expect(none.folders).toEqual([...of().folders, base + "/t/one"].toSorted());
    for (const h of [null, "/", "relative"]) expect(none.args(h), String(h)).not.toContain("--dir");
    expect(none.args(home).slice(-2)).toEqual(["--dir", home]);
    expect(none.args("/usr/x"), "one in a system folder is there already").not.toContain("--dir");
  });

  test("a script's interpreters come two deep, and only what a #! line names", () => {
    const tool = (n: number, text: string): string => file(`${base}/t/v${n}/x`, text), at = (n: number): string => `${base}/t/v${n}`;
    const last = tool(4, ""), third = tool(3, `#!${last}\n`), second = tool(2, `#!${third}\n`), first = tool(1, `#!${second}\n`), loop = file(at(5) + "/x", `#!${at(5)}/x\n`);
    expect(brings([first])).toEqual([at(1), at(2), at(3)]);
    expect(brings([loop])).toEqual([at(5)]);
    // A workspace elsewhere chose none of it.
    expect(brings([second], {}, [], { workspace: dir(base, "ws") })).toEqual([at(2), at(3), at(4)]);
    for (const [text, path] of [["#!/opt/x -a\n", "/opt/x"], ["#! /opt/x\r\n", "/opt/x"], ["#!/x", "/x"], ["#!/", "/"], ["#!x/y\n", null], ["xy/opt/x\n", null], ["# /opt/x\n", null], ["/opt/x\n", null], ["#!", null], ["#", null], ["", null]] as const)
      expect(interpreter(file(at(6) + "/x", text)), JSON.stringify(text)).toBe(path);
  });

  test("a link on the way is put back where the child needs it, and nowhere else", () => {
    dir(base, "links");
    const jdk = dir(base, "jdks/25/x"), up = link(base + "/links/up", "../jdks/./25"), dot = link(base + "/links/dot", "./up"), r = of([], { A: up + "/x", B: dot + "/x" });
    expect(r.folders).toContain(jdk);
    expect([r.links.get(up), r.links.get(dot)]).toEqual(["../jdks/./25", "./up"]);
    // One inside what is bound is there with it, and one under /tmp is another rule's.
    const v = dir(base, "v/bin"), inside = link(v + "/tool", "../lib/tool"), tmp = link(temp() + "/l", jdk);
    file(base + "/v/lib/tool");
    const all = of([inside], { T: tmp });
    expect([all.shows(inside), all.links.has(inside), all.shows(jdk), all.links.has(tmp)]).toEqual([true, false, true, false]);
  });

  test("as many links are followed as the kernel follows", () => {
    const end = dir(base, "end");
    for (let i = 0; i < 41; i++) link(`${base}/l${i}`, i === 0 ? end : `l${i - 1}`);
    expect([brings([], { A: base + "/l39" }), brings([], { A: base + "/l40" })]).toEqual([[end], []]);
  });
});
