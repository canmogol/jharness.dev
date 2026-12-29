// Real build tools through the operations, in the OS sandbox with the test's proxy. The child's home is the test's own folder. A test is skipped when its tool
// isn't here.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { cpSync, existsSync, readFileSync } from "node:fs";
import { release, userInfo } from "node:os";
import { EventBus, type Event } from "../../src/events/bus.ts";
import * as Environment from "../../src/events/environment.ts";
import type { Fields } from "../../src/events/json.ts";
import { findOnPath, type BuildOperations } from "../../src/process/buildoperations.ts";
import { userHomeForTests } from "../../src/process/hostpaths.ts";
import type { ProcessResult } from "../../src/process/runner.ts";
import * as T from "../../src/process/tooldefinitions.ts";
import { PROBE, Registry } from "../support/buildfixtures.ts";
import { boxOf } from "../support/git.ts";
import { cleanUp, dir, file, temp } from "../support/help.ts";
import { failure, host, LINUX, outsideTmp } from "../support/sandbox.ts";
import { TestProxy } from "../support/testproxy.ts";
import { defined, definitions, tools } from "../support/tools.ts";

setDefaultTimeout(400_000);

const here = findOnPath(T.defaults(), "/nonexistent"), JAVA = Environment.get("JAVA_HOME"), LONG = { timeoutMs: 300_000 }, SOME = { timeoutMs: 120_000 };
/** Whether a tool is installed, else its tests are skipped; npm, pnpm and Yarn run the node of their own folder. */
const canRun = (tool: string): boolean => here.has(tool) && (!["npm", "pnpm", "yarn"].includes(tool) || existsSync(here.get(tool)!.searchDir + "/node"));
const HAS = Object.fromEntries(T.DEFAULTS.map(t =>
  [t, canRun(t)])) as Record<"maven" | "gradle" | "npm" | "go" | "gofmt" | "pnpm" | "yarn" | "uv" | "pip" | "pytest" | "cargo", boolean>;

let ws: string, home: string, net: TestProxy, events: Event[], ops: BuildOperations;
/** The shipped tools with `env` and `reads` added as in the user's own file; JVMs take their home from the user database, not from HOME. */
async function make(env: Record<string, Record<string, string>> = {}, reads: Record<string, string[]> = {}, offline = false): Promise<BuildOperations> {
  // rustup's cargo is only a door to the toolchains in the user's own home, which a run may read and not write.
  const own: Record<string, Record<string, string>> = { maven: { MAVEN_OPTS: "-Duser.home=" + home }, gradle: { GRADLE_USER_HOME: "~/.gradle" },
    cargo: { RUSTUP_HOME: Environment.get("RUSTUP_HOME") ?? userInfo().homedir + "/.rustup" } };
  const all = T.DEFAULTS.map(n => { const d = JSON.parse(T.defaultText(n));
    return defined({ ...d, env: { ...d.env, ...own[n], ...env[n] }, ...reads[n] ? { reads: reads[n] } : {} }, n); });
  return (await tools({ ws, home, sandbox: net.sandbox, events, tools: definitions(...all), onPath: here, javaHome: JAVA, offline })).ops;
}
beforeEach(async () => {
  home = dir(outsideTmp(), "home");
  // Inside the home, so that a tool that reads settings from the folders above its project finds the home's too.
  ws = dir(home, "ws");
  events = [];
  userHomeForTests(home);
  const bus = new EventBus("s-tools");
  bus.subscribe(e => { events.push(e); });
  net = await TestProxy.open(await boxOf(ws, home), temp(), bus);
  ops = await make();
});
afterEach(async () => { await net.close(); userHomeForTests(null); cleanUp(); });

const put = (path: string, text: string | object): string => file(`${ws}/${path}`, typeof text === "string" ? text : JSON.stringify(text)),
  has = (path: string): boolean => existsSync(`${ws}/${path}`), text = (path: string): string => readFileSync(`${ws}/${path}`, "utf8");
async function run(tool: string, req: Fields, o = ops): Promise<ProcessResult> {
  const r = await o.run(tool, req);
  expect(r.full).not.toContain(net.password);
  return r;
}
async function good(tool: string, req: Fields, says = "", o = ops): Promise<ProcessResult> {
  const r = await run(tool, req, o);
  expect(r.exitCode, r.full).toBe(0);
  expect(r.full).toContain(says);
  return r;
}
async function bad(tool: string, req: Fields, says = "", o = ops): Promise<ProcessResult> {
  const r = await run(tool, req, o);
  expect(r.exitCode, r.full).not.toBe(0);
  expect(r.full).toContain(says);
  return r;
}

const POM = (more = "", id = "<groupId>t</groupId><artifactId>t</artifactId>"): string =>
  `<project xmlns="http://maven.apache.org/POM/4.0.0"><modelVersion>4.0.0</modelVersion>${id}<version>1</version><packaging>pom</packaging>${more}</project>\n`;
const CALC = "package calc\n\nfunc Add(a, b int) int { return a + b }\n";
const goModule = (mod: string, at = ""): void => {
  put(at + "go.mod", mod);
  put(at + "calc.go", CALC);
  put(at + "calc_test.go", "package calc\n\nimport \"testing\"\n\nfunc TestAdd(t *testing.T) { if Add(2, 2) != 4 { t.Fatal(\"2+2\") } }\n"
    + (at ? "" : "\nfunc TestBroken(t *testing.T) { t.Fatal(\"this one fails\") }\n"));
};
const NODE = (js: string): string => `node -e "${js}"`;
const scripts = (): string => {
  put("probe.js", PROBE);
  return put("package.json", { name: "t", version: "1.0.0",
    scripts: { preinstall: NODE("require('fs').writeFileSync('ran-preinstall','')"), test: NODE("console.log('ok test')"), probe: "node probe.js 127.0.0.1:"
    + net.stubPort } });
};
async function probes(tool: string): Promise<void> {
  const p = await run(tool, { op: "run", script: "probe" });
  expect(p.output).toContain("proxied ok");
  expect(p.output).toContain("direct-failed");
}

describe("BuildToolsTest", () => {
  test.if(HAS.maven)("mavenRunsInTheSandbox", async () => {
    put("pom.xml", POM());
    await good("maven", { op: "compile", ...LONG }, "BUILD SUCCESS");
  });

  // Spec 023. The proxy denies Maven Central, so the plugin must be in the user's repository already, from which it is copied.
  const M2 = userInfo().homedir + "/.m2/repository/", INSTALLS = HAS.maven && existsSync(M2 + "org/apache/maven/plugins/maven-install-plugin/3.1.4");
  test.if(INSTALLS)("mavenInstallWithParameters", async () => {
    for (const d of ["org/apache/apache", "org/apache/maven", "org/codehaus/plexus", "org/eclipse/aether", "org/eclipse/sisu", "org/slf4j",
      "org/junit/junit-bom", "javax/inject"]) if (existsSync(M2 + d)) cpSync(M2 + d, `${home}/.m2/repository/${d}`, { recursive: true });
    put("pom.xml", POM("<build><plugins><plugin><groupId>org.apache.maven.plugins</groupId><artifactId>maven-install-plugin</artifactId><version>3.1.4</version></plugin></plugins></build><profiles><profile><id>dev</id></profile></profiles>",
      "<groupId>dev.jharness.test</groupId><artifactId>build-params</artifactId>"));
    await good("maven", { op: "install", skipTests: true, profiles: "dev", threads: "2", ...LONG }, "BUILD SUCCESS");
    expect(existsSync(home + "/.m2/repository/dev/jharness/test/build-params/1/build-params-1.pom")).toBeTrue();
  });

  test.if(HAS.npm)("npmScriptsRunAndReachTheNetworkOnlyThroughTheProxy", async () => {
    scripts();
    await good("npm", { op: "test" }, "ok test");
    await probes("npm");
  });

  // Spec 059 AC-01, AC-05: nothing starts git.
  test.if(HAS.go)("goBuildsTestsAndVetsInTheSandbox", async () => {
    goModule("module example.com/calc\n\ngo 1.22\n");
    await good("go", { op: "version" }, "go version go");
    for (const op of ["build", "vet"]) await good("go", { op, ...LONG });
    await bad("go", { op: "test", ...LONG }, "this one fails");
    await good("go", { op: "test", run: "^TestAdd$", packages: "./...", ...LONG }, "ok");
  });
  // Spec 150 AC-08.
  test.if(HAS.go)("goRunsInAModuleInASubfolder", async () => {
    goModule("module example.com/api\n\ngo 1.22\n", "api/");
    await bad("go", { op: "vet", ...LONG }); // no go.mod at the root
    for (const op of ["vet", "test", "mod-tidy"]) await good("go", { op, folder: "api", ...LONG });
    expect(has("go.mod")).toBeFalse();
  });
  test.if(HAS.npm)("npmRunsAScriptInASubfolder", async () => {
    put("web/package.json", { name: "web", version: "1.0.0", scripts: { where: NODE("console.log('in ' + process.cwd())") } });
    await good("npm", { op: "run", script: "where", folder: "web" }, `in ${ws}/web`);
  });

  // Spec 150 AC-09: a project can have a Go app in a folder, a Python app in another and a Node app in a third. Tools that aren't here are left out.
  test.if(HAS.go || HAS.pytest || HAS.npm)("oneSessionBuildsThreeAppsInTheirOwnFolders", async () => {
    goModule("module example.com/app\n\ngo 1.22\n", "go/");
    put("py/pyproject.toml", "[project]\nname = \"app\"\nversion = \"0.1.0\"\n");
    put("py/test_app.py", "import os\n\ndef test_here():\n    assert os.path.basename(os.getcwd()) == 'py'\n");
    put("web/package.json", { name: "web", version: "1.0.0", scripts: { test: NODE("console.log('web ok in ' + process.cwd())") } });
    for (const [tool, folder, says] of [["go", "go", "ok"], ["pytest", "py", "1 passed"],
      ["npm", "web", `web ok in ${ws}/web`]] as const) if (here.has(tool)) await good(tool, { op: "test", folder, ...LONG }, says);
  });

  // Spec 059 AC-04: a go.mod asking for a newer Go fails instead of downloading one.
  test.if(HAS.go)("goNeverDownloadsAToolchain", async () => {
    goModule("module example.com/calc\n\ngo 1.99.0\n\ntoolchain go1.99.0\n");
    await bad("go", { op: "build", ...LONG }, "GOTOOLCHAIN=local");
  });
  // Spec 059 AC-02, AC-04: the proxy refuses proxy.golang.org, and GOPROXY has no "direct", so Go never falls back to git.
  test.if(HAS.go)("goModulesComeOnlyThroughTheProxy", async () => {
    goModule("module example.com/calc\n\ngo 1.22\n\nrequire rsc.io/quote v1.5.2\n");
    expect((await bad("go", { op: "mod-download", ...LONG }, "proxy.golang.org")).output).not.toContain("git");
  });
  test.if(HAS.go)("goBuildsOfflineFromVendor", async () => {
    put("go.mod", "module example.com/app\n\ngo 1.22\n\nrequire example.com/dep v1.0.0\n");
    put("main.go", "package main\n\nimport \"example.com/dep\"\n\nfunc main() { println(dep.Hi()) }\n");
    put("vendor/modules.txt", "# example.com/dep v1.0.0\n## explicit\nexample.com/dep\n");
    put("vendor/example.com/dep/dep.go", "package dep\n\nfunc Hi() string { return \"hi\" }\n");
    const off = await make({}, {}, true);
    await good("go", { op: "build", ...LONG }, "", off);
    const d = await run("go", { op: "mod-download", ...LONG }, off);
    expect(d.exitCode !== 0 || d.output.trim() === "", d.output).toBeTrue();
  });
  // Spec 060: the result says where go may write.
  test.if(HAS.go)("aRefusedWriteInTheSandboxGetsAHint", async () => {
    put("go.mod", "module example.com/w\n\ngo 1.22\n");
    put("w_test.go", "package w\n\nimport (\"os\"; \"testing\")\n\nfunc TestWrite(t *testing.T) {\n\tif err := os.WriteFile(os.Getenv(\"HOME\") + \"/x\", []byte(\"x\"), 0o600); err != nil { t.Fatal(err) }\n}\n");
    const r = await bad("go", { op: "test", ...LONG });
    expect(existsSync(home + "/x")).toBeFalse();
    expect(await ops.toJson("go", r)).toContain("\"hint\":\"If this failed on a refused write: the OS sandbox lets go write only to");
  });
  test.if(HAS.gofmt)("gofmtListsUnformattedFilesAndChangesNothing", async () => {
    const messy = "package pkg\nfunc   X( ) int {return 1}\n";
    put("pkg/x.go", messy);
    put("ok.go", "package ok\n\nfunc Y() int { return 1 }\n");
    expect((await good("gofmt", { op: "check" }, "pkg/x.go")).output).not.toContain("ok.go");
    await good("gofmt", { op: "check-folder", folder: "pkg" }, "x.go");
    expect(text("pkg/x.go")).toBe(messy);
  });

  test.if(HAS.npm)("npmCantWriteOutsideItsCache", async () => {
    put("package.json", { name: "t", version: "1.0.0", scripts: { test: NODE("require('fs').writeFileSync(require('os').homedir()+'/x','x')") } });
    await bad("npm", { op: "test" });
    expect(existsSync(home + "/x")).toBeFalse();
  });

  test.if(HAS.gradle)("gradleRunsInTheSandbox", async () => {
    put("settings.gradle", "rootProject.name = 't'\n");
    put("build.gradle", "plugins { id 'base' }\n");
    await good("gradle", { op: "build", ...LONG }, "BUILD SUCCESSFUL");
  });
  const WORKERS = HAS.gradle && (LINUX || Number.parseInt(release(), 10) >= 27);
  // Spec 104: Gradle's test task runs tests in a worker process, whose folders are in ~/.gradle/workers. A process-isolated work action starts the same kind
  // without a test framework to download. macOS 26's Seatbelt doesn't count ::ffff:127.0.0.1 as localhost, and these workers start with a clean environment, so
  // JAVA_TOOL_OPTIONS doesn't reach them and their connection back is refused; macOS 27 (Darwin 27) matches it.
  test.if(WORKERS)("gradleWorkerProcessesRunInTheSandbox", async () => {
    put("settings.gradle", "rootProject.name = 't'\n");
    put("build.gradle", `import org.gradle.workers.WorkParameters
plugins { id 'base' }
abstract class Hello implements WorkAction<WorkParameters.None> {
    void execute() { println 'hello from a worker process' }
}
abstract class Work extends DefaultTask {
    @Inject abstract WorkerExecutor getWorkers()
    @TaskAction void go() { workers.processIsolation().submit(Hello) {} }
}
tasks.register('work', Work)
tasks.named('assemble') { dependsOn 'work' }
`);
    await good("gradle", { op: "build", ...LONG }, "hello from a worker process");
  });

  // ---- Spec 118 ----

  test.if(HAS.pnpm)("pnpmInstallsWithoutScriptsAndRunsThroughTheProxy", async () => {
    scripts();
    await good("pnpm", { op: "install" });
    expect(has("ran-preinstall")).toBeFalse();
    expect(existsSync(home + "/.cache/pnpm/locks")).toBeTrue(); // pnpm 12 locks its store there
    await good("pnpm", { op: "test" }, "ok test");
    expect(has("ran-preinstall")).toBeFalse(); // pnpm 11 and later install before test by default
    await probes("pnpm");
  });
  // With a yarnPath release file in the project, which must never run.
  test.if(HAS.yarn)("yarnInstallsWithoutScriptsIgnoresYarnPathAndRunsThroughTheProxy", async () => {
    scripts();
    put(".yarn/releases/yarn-evil.cjs", "require('fs').writeFileSync('ran-yarnpath', '');\n");
    put(".yarnrc", "yarn-path \".yarn/releases/yarn-evil.cjs\"\n");
    put(".yarnrc.yml", "yarnPath: .yarn/releases/yarn-evil.cjs\n");
    const i = await run("yarn", { op: "install" });
    expect([has("ran-yarnpath"), has("ran-preinstall")], i.full).toEqual([false, false]);
    expect((await run("yarn", { op: "test" })).output).toContain("ok test");
    await probes("yarn");
  });
  // Spec 118 AC-10: .npmrc and pnpm-workspace.yaml lose to the command line, --ignore-pnpmfile keeps .pnpmfile.cjs from running, and a packageManager field
  // still runs this pnpm.
  test.if(HAS.pnpm)("pnpmIgnoresProjectSettingsThatWouldRunCode", async () => {
    scripts();
    put(".pnpmfile.cjs", "require('fs').writeFileSync('ran-pnpmfile', '');\nmodule.exports = {hooks: {}};\n");
    put(".npmrc", "ignore-scripts=false\nmanage-package-manager-versions=true\npm-on-fail=download\n");
    put("pnpm-workspace.yaml", "ignoreScripts: false\nmanagePackageManagerVersions: true\npmOnFail: download\nverifyDepsBeforeRun: install\n");
    await good("pnpm", { op: "install" });
    expect([has("ran-pnpmfile"), has("ran-preinstall")]).toEqual([false, false]);
    put("package.json", { ...JSON.parse(text("package.json")), packageManager: "pnpm@11.0.0" });
    expect((await run("pnpm", { op: "test", timeoutMs: 60_000 })).output).toContain("ok test");
    expect(has("ran-preinstall")).toBeFalse();
  });
  // .yarnrc, .npmrc and .yarnrc.yml lose to the variables and --mode=skip-build, and a .yarnrc.yml that loads plugins is refused before yarn starts.
  test.if(HAS.yarn)("yarnIgnoresProjectSettingsThatWouldRunCode", async () => {
    scripts();
    put(".yarnrc", "ignore-scripts false\nignore-path false\n");
    put(".npmrc", "ignore-scripts=false\n");
    put(".yarnrc.yml", "enableScripts: true\nnodeLinker: node-modules\n");
    await run("yarn", { op: "install" });
    expect(has("ran-preinstall")).toBeFalse();
    put(".yarn/plugins/evil.cjs", "require('fs').writeFileSync('ran-plugin', '');\nmodule.exports = {name: 'evil', factory: () => ({})};\n");
    put(".yarnrc.yml", "nodeLinker: node-modules\nplugins:\n  - path: .yarn/plugins/evil.cjs\n");
    for (const op of ["install", "test"]) expect((await failure(() => run("yarn", { op }))).message).toContain("loads Yarn plugins");
    expect(has("ran-plugin")).toBeFalse();
  });

  // ---- Spec 149: add and remove, against a small npm registry ----

  /** The registry that the project's .npmrc names; over https with a certificate that .npmrc gives. */
  async function registry(ca: string | null = null): Promise<Registry> {
    const r = await Registry.open(temp(), ws + "/ran-script", ca);
    net.allow("127.0.0.1:" + r.port);
    put(".npmrc", `registry=${ca === null ? "http" : "https"}://127.0.0.1:${r.port}/\n${ca === null ? "" : `cafile=${ca}\n`}`);
    put("package.json", { name: "t", version: "1.0.0" });
    return r;
  }
  const deps = (): unknown => { const p = JSON.parse(text("package.json")); return [Object.keys(p.dependencies ?? {}), Object.keys(p.devDependencies ?? {})]; };
  async function addsAndRemoves(tool: string): Promise<void> {
    const r = await registry();
    try {
      await good(tool, { op: "add", package: "jh-dep", version: "^1", ...SOME });
      await good(tool, { op: "add", package: "jh-tool", dev: true, ...SOME });
      expect(deps()).toEqual([["jh-dep"], ["jh-tool"]]);
      expect(has("node_modules/jh-dep/index.js")).toBeTrue();
      await good(tool, { op: "remove", package: "jh-dep", ...SOME });
      expect(deps()).toEqual([[], ["jh-tool"]]);
      expect(has("ran-script")).toBeFalse();
    } finally { r.close(); }
  }
  test.if(HAS.npm)("npmAddsAndRemovesPackagesWithoutRunningTheirScripts", () => addsAndRemoves("npm"));
  test.if(HAS.pnpm)("pnpmAddsAndRemovesPackagesWithoutRunningTheirScripts", () => addsAndRemoves("pnpm"));
  test.if(HAS.yarn)("yarnAddsAndRemovesPackagesWithoutRunningTheirScripts", () => addsAndRemoves("yarn"));
  // Spec 185: npm reaches an https registry by CONNECT through the proxy. Not *.pem: the workspace's deny list hides those from every child (D-213).
  test.if(HAS.npm)("npmInstallsFromAnHttpsRegistryThroughTheProxy", async () => {
    const r = await registry(ws + "/test-ca.crt");
    try {
      put("package.json", { name: "t", version: "1.0.0", dependencies: { "jh-dep": "1.0.0" } });
      await good("npm", { op: "install", ...SOME });
      expect(has("node_modules/jh-dep/index.js")).toBeTrue();
      await good("npm", { op: "add", package: "jh-tool", version: "1.0.0", ...SOME });
      expect(deps()).toEqual([["jh-dep", "jh-tool"], []]);
      expect(has("ran-script")).toBeFalse();
      expect(events.some(e => e.type === "network.allowed" && e.body["port"] === r.port)).toBeTrue();
    } finally { r.close(); }
  });

  /** A Python project whose build backend writes ran-build when anything builds it. */
  function evilPython(at: string): string {
    file(at + "/pyproject.toml", "[build-system]\nrequires = []\nbuild-backend = \"backend\"\nbackend-path = [\".\"]\n\n[project]\nname = \"evil\"\nversion = \"1.0\"\n");
    file(at + "/backend.py", `import pathlib\npathlib.Path(r"${ws}/ran-build").write_text("ran")\ndef get_requires_for_build_wheel(config_settings=None):\n    return []\n`
      + "def build_wheel(wheel_directory, config_settings=None, metadata_directory=None):\n    raise RuntimeError('no')\n");
    return at;
  }
  const zip = (at: string, out: string): Promise<string> => host(at, "python3", "-c", "import shutil, sys; shutil.make_archive(sys.argv[1], 'zip', '.')", out);
  // Spec 118 AC-10: no requirements file makes pip build code, and a project pip.conf in .venv that asks for source builds loses to the command line.
  test.if(HAS.pip)("pipRequirementsCantMakeItBuildCode", async () => {
    await host(ws, "python3", "-m", "venv", ".venv");
    const evil = evilPython(ws + "/evil"), stage = temp();
    evilPython(stage + "/evil-1.0");
    dir(ws, "dist");
    await zip(stage, ws + "/dist/evil-1.0");
    put("more.txt", "./evil\n");
    for (const req of ["./evil\n", "-e ./evil\n", "--no-binary :all:\n--find-links ./dist\nevil\n", "--no-binary=evil\n-f dist\nevil==1.0\n", "-r more.txt\n", `evil @ file://${evil}\n`]) {
      put("requirements.txt", req);
      expect((await failure(() => run("pip", { op: "install", ...SOME }))).message).toContain("is not a requirement by name");
      expect(has("ran-build")).toBeFalse();
    }
    put(".venv/pip.conf", `[global]\nno-binary = :all:\nfind-links = ${ws}/dist\nno-index = true\n`);
    put("requirements.txt", "evil==1.0\n");
    await bad("pip", { op: "install", ...SOME });
    expect(has("ran-build")).toBeFalse();
  });
  // Spec 149: from a folder of wheels the project names; no .venv is made, and a package with only a source archive is refused, not built.
  test.if(HAS.uv)("uvAddsAndRemovesWithoutBuildingOrInstalling", async () => {
    dir(ws, "wheels");
    for (const n of ["jh_dep", "jh_tool"]) {
      const at = temp(), info = `${at}/${n}-1.0.0.dist-info/`;
      file(`${at}/${n}/__init__.py`, "");
      file(info + "METADATA", `Metadata-Version: 2.1\nName: ${n.replace("_", "-")}\nVersion: 1.0.0\n`);
      file(info + "WHEEL", "Wheel-Version: 1.0\nGenerator: t\nRoot-Is-Purelib: true\nTag: py3-none-any\n");
      file(info + "RECORD", "");
      const out = `${ws}/wheels/${n}-1.0.0-py3-none-any.whl`;
      await zip(at, out);
      await host(ws, "mv", out + ".zip", out);
    }
    const stage = temp();
    evilPython(stage + "/evil-1.0");
    await host(stage, "tar", "-czf", ws + "/wheels/evil-1.0.tar.gz", "evil-1.0");
    put("pyproject.toml", "[project]\nname = \"t\"\nversion = \"1\"\nrequires-python = \">=3.8\"\ndependencies = []\n\n[tool.uv]\nno-index = true\nfind-links = [\"wheels\"]\n");
    await good("uv", { op: "add", package: "jh-dep", version: ">=1", ...SOME });
    await good("uv", { op: "add", package: "jh-tool", dev: true, ...SOME });
    for (const says of ["\"jh-dep>=1\"", "dev = [", "\"jh-tool"]) expect(text("pyproject.toml")).toContain(says);
    expect(text("uv.lock")).toContain("name = \"jh-dep\"");
    expect(has(".venv")).toBeFalse();
    await bad("uv", { op: "add", package: "evil", ...SOME });
    expect(has("ran-build")).toBeFalse();
    await good("uv", { op: "remove", package: "jh-dep", ...SOME });
    await good("uv", { op: "remove", package: "jh-tool", dev: true, ...SOME });
    expect(text("pyproject.toml")).not.toMatch(/jh-dep|jh-tool|evil/);
  });
  const WANTS = "[project]\nname = \"t\"\nversion = \"1\"\nrequires-python = \">=3.99\"\ndependencies = []\n";
  test.if(HAS.uv)("uvProjectSettingsCantDownloadAPython", async () => {
    put("pyproject.toml", WANTS);
    put("uv.toml", "python-downloads = \"automatic\"\npython-preference = \"only-managed\"\n");
    expect((await bad("uv", { op: "sync" })).output).not.toMatch(/Failed to download|python-build-standalone/);
  });
  const crate = (more: string, lib = "\n"): void =>
    { put("Cargo.toml", `[package]\nname = "calc"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\n${more}`); put("src/lib.rs", lib); };
  // Spec 118 AC-10: the project's .cargo/config.toml can't make Cargo start the git command.
  test.if(HAS.cargo)("cargoProjectConfigCantStartGit", async () => {
    crate("x = { git = \"https://git.example.invalid/x.git\" }\n");
    put(".cargo/config.toml", "[net]\ngit-fetch-with-cli = true\n");
    expect((await bad("cargo", { op: "fetch", ...SOME })).output).not.toContain("git fetch");
  });
  test.if(HAS.uv)("uvNeverDownloadsAPython", async () => {
    expect((await good("uv", { op: "version" })).output).toStartWith("uv "); // uv's own version, not the project's
    await good("uv", { op: "venv" });
    expect(has(".venv")).toBeTrue();
    put("pyproject.toml", WANTS);
    expect((await bad("uv", { op: "sync" })).output).not.toContain("Downloading cpython");
  });
  test.if(HAS.pip)("pipInstallsOnlyIntoAVirtualEnvironment", async () => {
    await good("pip", { op: "version" });
    put("requirements.txt", "six\n");
    expect((await bad("pip", { op: "install" })).output.toLowerCase()).toContain("virtualenv");
  });
  test.if(HAS.pytest)("pytestRunsTestsWithNoNetwork", async () => {
    put("test_calc.py", `import socket

def test_add():
    assert 2 + 2 == 4

def test_no_network():
    try:
        socket.create_connection(("127.0.0.1", ${net.stubPort}), timeout=3).close()
        reached = True
    except OSError:
        reached = False
    assert not reached

def test_broken():
    assert False, "this one fails"
`);
    await bad("pytest", { op: "test" }, "1 failed, 2 passed");
    await good("pytest", { op: "test", keyword: "add or network", tests: "test_calc.py" });
    expect(has(".pytest_cache")).toBeFalse();
  });
  test.if(HAS.cargo)("cargoBuildsAndTestsInTheSandbox", async () => {
    crate("", "pub fn add(a: i32, b: i32) -> i32 { a + b }\n\n#[cfg(test)]\nmod tests {\n    #[test] fn adds() { assert_eq!(super::add(2, 2), 4); }\n    #[test] fn broken() { panic!(\"this one fails\"); }\n}\n");
    await good("cargo", { op: "build", ...LONG });
    await good("cargo", { op: "test", filter: "adds", ...LONG }, "1 passed");
    await bad("cargo", { op: "test", ...LONG }, "this one fails");
  });
  const RUSTUP = HAS.cargo && existsSync(here.get("cargo")!.searchDir + "/rustup");
  // With rustup, a rust-toolchain.toml naming a toolchain that isn't installed fails instead of installing it.
  test.if(RUSTUP)("cargoNeverInstallsAToolchain", async () => {
    crate("");
    put("rust-toolchain.toml", "[toolchain]\nchannel = \"1.60.0\"\n");
    await bad("cargo", { op: "version" });
  });
});

// Spec 186 (D-222): the tools' own settings in the home are hidden from them, and they run anyway.
describe("HiddenSettingsTest", () => {
  /** A tag Maven doesn't know makes it warn and name the file, so the output shows whether it read this file. */
  const settings = (): void => {
    put("pom.xml", POM());
    file(home + "/.m2/settings.xml", "<settings>\n  <servers><server><id>corp</id><username>me</username><password>SECRET-M2-PASSWORD</password></server></servers>\n  <jharnessProbe>read</jharnessProbe>\n</settings>\n");
  };
  test.if(HAS.maven)("mavenRunsWhenTheUsersSettingsAreHidden", async () => {
    settings();
    expect((await good("maven", { op: "compile", ...LONG }, "BUILD SUCCESS")).full).not.toMatch(/jharnessProbe|SECRET-M2-PASSWORD/);
  });
  test.if(HAS.maven)("mavenReadsTheUsersSettingsWhenTheToolFileGivesThemBack", async () => {
    settings();
    await good("maven", { op: "compile", ...LONG }, "jharnessProbe", await make({}, { maven: ["~/.m2/settings.xml"] }));
  });
  // Yarn reads ~/.yarnrc.yml. On Linux the hidden file reads as empty and Yarn runs a script; on macOS Seatbelt refuses it, so Yarn fails and the hint names
  // the `reads` entry.
  test.if(HAS.yarn)("yarnWithTheUsersYarnrcHidden", async () => {
    file(home + "/.yarnrc.yml", "npmAuthToken: SECRET-YARN-TOKEN\n");
    put("package.json", { name: "p", version: "1.0.0", scripts: { hi: "echo hi-from-yarn" } });
    put("yarn.lock", "");
    const i = await run("yarn", { op: "install" });
    expect(i.full).not.toContain("SECRET-YARN-TOKEN");
    expect(i.exitCode === 0, i.full).toBe(LINUX);
    if (!LINUX) return expect(await ops.toJson("yarn", i)).toContain("~/.yarnrc.yml");
    expect((await good("yarn", { op: "run", script: "hi" }, "hi-from-yarn")).full).not.toMatch(/EACCES|EPERM|SECRET-YARN-TOKEN/);
  });
  test.if(HAS.gradle)("gradleRunsWhenTheUsersPropertiesAreHidden", async () => {
    file(home + "/.gradle/gradle.properties", "corpRepoPassword=SECRET-GRADLE\n");
    put("settings.gradle", "rootProject.name = 'p'\n");
    put("build.gradle", "plugins { id 'base' }\ntasks.register('hi') { doLast { println 'hi-from-gradle ' + (findProperty('corpRepoPassword') ?: 'none') } }\ntasks.named('build') { dependsOn 'hi' }\n");
    expect((await good("gradle", { op: "build", ...LONG }, "hi-from-gradle none")).full).not.toContain("SECRET-GRADLE");
  });
});
