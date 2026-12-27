import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync } from "node:fs";
import { interpreter, RootAllowlist, type Asked } from "../../src/process/rootallowlist.ts";
import { cleanUp, dir, file, link } from "../support/help.ts";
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
});
