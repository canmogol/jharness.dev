// The shipped entries against the real servers, each skipped when its program isn't on PATH: a file with a type error gets an error back, in
// the OS sandbox without network, and a rename across two files comes back as a plan the host applies.
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { EventBus } from "../../src/events/bus.ts";
import type { Fields } from "../../src/events/json.ts";
import * as P from "../../src/events/paths.ts";
import type { Edit } from "../../src/lsp/codeedits.ts";
import { GET_MISSING } from "../../src/lsp/diagnostics.ts";
import { LanguageServers } from "../../src/lsp/languageservers.ts";
import { resolve } from "../../src/process/executables.ts";
import { userHomeForTests } from "../../src/process/hostpaths.ts";
import { ProcessRunner } from "../../src/process/runner.ts";
import { FilePolicy } from "../../src/security/filepolicy.ts";
import { Workspace } from "../../src/security/workspace.ts";
import { cleanUp, dir, file, temp } from "../support/help.ts";
import { host, main, outsideTmp, policyOf, PYTHON, sandbox } from "../support/sandbox.ts";
import { settings, wordSearch } from "./help.ts";

afterEach(cleanUp);
const missing = (...programs: string[]): boolean => programs.some(p => resolve(p, null) === null);
type Name = "python" | "typescript" | "go";
const NEEDS: Record<Name, string[]> = { python: ["pyright-langserver", "node"], typescript: ["typescript-language-server", "node", "tsc"],
  go: ["gopls", "go"] };
const NAMES = Object.keys(NEEDS) as Name[], STRICT = '{"compilerOptions": {"strict": true}}\n';
/** How many new sessions in a row the first-use tests start. */
const FIRST_USES = Number(process.env["JHARNESS_LSP_FIRST_USES"] ?? 3), SLOW = 300_000;

/** One session's servers for a workspace. */
async function session(base: string, home: string, ws: string, servers: Fields,
  use: (l: LanguageServers, step: (rel: string) => Promise<string>) => Promise<void>): Promise<void> {
  const bus = new EventBus("test"), policy = new FilePolicy(new Workspace(ws), { home });
  const runner = new ProcessRunner(bus, () => main, 4000, await sandbox(policyOf({ ws, childTmp: dir(base, "ctmp"), home })));
  const l = new LanguageServers({ settings: settings(servers), runner, workspace: ws, home, trusted: true, bus, origin: () => main,
    readable: f => policy.readsPlain(f) });
  try {
    await use(l, rel => {
      l.beginStep("main");
      bus.publish(main, "file.changed", { path: rel, diff: "" });
      return l.afterStep(main, 1);
    });
  } finally { await l.close(); }
}
/** As in a project that depends on typescript: the server uses the workspace's own (a copy: the sandbox has its own /tmp). */
function typescriptIn(ws: string): void {
  const from = P.parent(P.parent(realpathSync(resolve("tsc", ws)!.path))!)!;
  mkdirSync(join(ws, "node_modules"), { recursive: true });
  cpSync(from, join(ws, "node_modules/typescript"), { recursive: true });
}
const names = (ws: string, e: Edit): string[] => e.plan.changes.map(c => P.relativize(ws, c.path)).sort();

/** Each server's files: the one with an error first, then the project file. */
const WRONG: Record<Name, [string, string][]> = {
  python: [["a.py", 'x: int = "s"\nprint(undefined_name)\n'], ["pyproject.toml", '[project]\nname = "a"\n']],
  typescript: [["a.ts", 'const x: number = "s";\nexport {};\n'], ["tsconfig.json", STRICT]],
  go: [["main.go", "package main\n\nfunc main() {\n\tundefinedFn()\n}\n"], ["go.mod", "module example.com/a\n\ngo 1.21\n"]],
};
/** Two files that use `total`, the one that declares it first, and the project file. */
const TWO_FILES: Record<Name, [string, string][]> = {
  python: [["a.py", "def total(x: int) -> int:\n    return x\n"], ["b.py", "from a import total\n\nprint(total(1))\n"],
    ["pyproject.toml", '[project]\nname = "a"\n']],
  typescript: [["a.ts", "export function total(x: number): number {\n  return x;\n}\n"], ["b.ts", 'import { total } from "./a";\n\nconsole.log(total(1));\n'],
    ["tsconfig.json", STRICT]],
  go: [["a.go", "package a\n\nfunc total(x int) int {\n\treturn x\n}\n"], ["b.go", "package a\n\nvar three = total(3)\n"],
    ["go.mod", "module example.com/a\n\ngo 1.21\n"]],
};
function project(ws: string, name: Name, files: readonly [string, string][]): void {
  for (const [f, text] of files) file(join(ws, f), text);
  if (name === "typescript") typescriptIn(ws);
}

describe("RealServersTest", () => {
  for (const name of NAMES) {
    const none = missing(...NEEDS[name]);
    test.skipIf(none)("aTypeErrorComesBack", async () => {
      const tmp = temp(), ws = dir(tmp, "ws");
      project(ws, name, WRONG[name]);
      await session(tmp, dir(tmp, "home"), ws, { [name]: { wait: "60s", start: "2m" } }, async (_, step) => {
        const out = await step(WRONG[name][0]![0]);
        expect(out).toContain(`- ${name} (`);
        expect(out).toContain(": error: ");
      });
    }, SLOW);

    // The real server renames a function in the file that declares it and in the one that imports it. For Go goSeesTheModuleCache asks that.
    if (name !== "go") test.skipIf(none)("aRenameReachesEveryFile", async () => {
      const tmp = temp(), ws = dir(tmp, "ws"), [[a], [b]] = TWO_FILES[name] as unknown as [[string], [string]];
      project(ws, name, TWO_FILES[name]);
      await session(tmp, dir(tmp, "home"), ws, { [name]: { wait: "60s", start: "2m", request: "2m" } }, async (l, step) => {
        await step(b);
        const e = await l.code.rename(join(ws, a), { symbol: "total" }, "sum", wordSearch(ws));
        expect(e.title).toBe("rename total to sum");
        expect(names(ws, e)).toEqual([a, b]);
        for (const c of e.plan.changes) { expect(c.after).not.toContain("total"); expect(c.after).toContain("sum"); }
        expect(readFileSync(join(ws, b), "utf8"), "planning writes nothing").toContain("total");
      });
    }, SLOW);

    // A rename that is the session's first use of the server, with no file opened before it, reaches the other file too, in every one of
    // several new sessions (it was a race with the server's loading of the project).
    test.skipIf(none)("aFirstUseRenameReachesEveryFile", async () => {
      const tmp = temp(), [[a], [b]] = TWO_FILES[name] as unknown as [[string], [string]];
      for (let i = 1; i <= FIRST_USES; i++) {
        const ws = dir(tmp, "ws" + i);
        project(ws, name, TWO_FILES[name]);
        await session(dir(tmp, "s" + i), dir(tmp, "home" + i), ws, {}, async l => {
          const e = await l.code.rename(join(ws, a), { symbol: "total" }, "sum", wordSearch(ws));
          expect(names(ws, e), `session ${i}`).toEqual([a, b]);
          expect(e.note).toBeNull();
        });
      }
    }, SLOW);
  }

  // A Go module whose dependency is in the module cache, as `go test` left it: no error that isn't the project's, and the server can't write
  // that folder. The cache is in its default place, or where the user's GOPATH or GOMODCACHE puts it.
  const noGo = missing(...NEEDS.go), caches = [["home/go/pkg/mod", null, ""], ["data/pkg/mod", "GOPATH", "data"], ["mods", "GOMODCACHE", "mods"]] as const;
  test.skipIf(noGo).each(caches)("goSeesTheModuleCache", async (cache, variable, value) => {
    const base = outsideTmp(), home = dir(base, "home"), ws = dir(base, "ws"), mod = "module example.com/dep\n\ngo 1.21\n",
      proxy = join(base, "proxy/example.com/dep/@v");
    file(join(ws, "go.mod"), "module example.com/a\n\ngo 1.21\n\nrequire example.com/dep v1.0.0\n");
    file(join(ws, "a.go"), 'package a\n\nimport "example.com/dep"\n\nfunc total(x int) int {\n\treturn x + dep.One()\n}\n');
    file(join(ws, "a_test.go"), 'package a\n\nimport "testing"\n\nfunc TestTotal(t *testing.T) {\n\ttotal(1)\n}\n');
    // A module proxy in a folder, and the go tool filling the test home's cache from it.
    for (const [f, text] of [["list", "v1.0.0\n"], ["v1.0.0.info", '{"Version": "v1.0.0"}'], ["v1.0.0.mod", mod]] as const) file(join(proxy, f), text);
    await host(base, PYTHON, "-I", "-c",
      "import sys,zipfile\nz=zipfile.ZipFile(sys.argv[1],'w')\nfor n,t in zip(sys.argv[2::2],sys.argv[3::2]): z.writestr('example.com/dep@v1.0.0/'+n,t)\nz.close()",
      join(proxy, "v1.0.0.zip"), "go.mod", mod, "dep.go", "package dep\n\nfunc One() int { return 1 }\n");
    const go = resolve("go", ws)!.path;
    await host(ws, "/usr/bin/env", "HOME=" + home, `GOPROXY=file://${base}/proxy`, "GOSUMDB=off", "GOTOOLCHAIN=local", "GOFLAGS=-modcacherw",
      `GOMODCACHE=${join(base, cache)}`, go, "mod", "tidy");
    // Go finds its default folder from HOME, which children get from this.
    userHomeForTests(home);
    try {
      await session(base, home, ws, variable === null ? {} : { go: { env: { [variable]: join(base, value) } } }, async (l, step) => {
        expect(await step("a.go")).toContain("- go (gopls): no errors or warnings in a.go");
        const e = await l.code.rename(join(ws, "a.go"), { symbol: "total" }, "sum", wordSearch(ws));
        expect(names(ws, e)).toEqual(["a.go", "a_test.go"]);
        expect(e.note).toBeNull();
      });
    } finally { userHomeForTests(null); }
    expect(readdirSync(join(base, cache, "example.com")), "the server wrote nothing there").toHaveLength(1);
  }, SLOW);

  // A Maven project whose dependency and plugins are in ~/.m2/repository gets its own errors and a rename across files, without network and
  // without a file of jdtls's in the project; one whose plugins aren't there gets that as the reason.
  const m2 = join(userInfo().homedir, ".m2/repository");
  /** The last version of an artifact whose jar the repository has, or null. */
  const version = (artifact: string): string | null => {
    const d = join(m2, artifact);
    return existsSync(d) ? readdirSync(d).filter(v => existsSync(join(d, v, `${P.fileName(d)}-${v}.jar`))).sort().at(-1) ?? null : null;
  };
  const compiler = version("org/apache/maven/plugins/maven-compiler-plugin"), resources = version("org/apache/maven/plugins/maven-resources-plugin"),
    jackson = version("com/fasterxml/jackson/core/jackson-core");
  const noJava = missing("jdtls") || compiler === null || resources === null || jackson === null;
  test.skipIf(noJava)("javaChecksAMavenProjectOffline", async () => {
    // A home of the test's own whose repository is the real one.
    const base = outsideTmp(), home = dir(base, "home"), ws = dir(base, "ws"), A = "src/main/java/a/A.java", B = "src/main/java/a/B.java";
    symlinkSync(m2, join(dir(home, ".m2"), "repository"));
    const plugin = (name: string, v: string): string => `<plugin><artifactId>maven-${name}-plugin</artifactId><version>${v}</version></plugin>`;
    const pom = (c: string): string => "<project><modelVersion>4.0.0</modelVersion><groupId>a</groupId><artifactId>a</artifactId><version>1</version>"
      + "<properties><maven.compiler.release>21</maven.compiler.release></properties><dependencies><dependency><groupId>com.fasterxml.jackson.core</groupId>"
      + `<artifactId>jackson-core</artifactId><version>${jackson}</version></dependency></dependencies><build><pluginManagement><plugins>${plugin("compiler", c)}${plugin("resources", resources!)}`
      + "</plugins></pluginManagement></build></project>\n";
    const a = "package a;\n\nimport com.fasterxml.jackson.core.JsonFactory;\n\nclass A {\n  JsonFactory f = new JsonFactory();\n  int total(int x) {\n    return x;\n  }\n  int y = \"s\";\n}\n";
    file(join(ws, "pom.xml"), pom(compiler!));
    file(join(ws, A), a);
    file(join(ws, B), "package a;\n\nclass B {\n  int z = new A().total(2);\n}\n");
    await session(base, home, ws, { java: { wait: "60s", start: "2m", request: "2m" } }, async (l, step) => {
      expect(names(ws, await l.code.rename(join(ws, A), { symbol: "total" }, "sum", wordSearch(ws)))).toEqual([A, B]);
      const out = await step(A);
      expect(out).toContain(`- java (jdtls): 1 error, 0 warnings (checked ${A})`);
      expect(out).toContain("A.java:10:11: error: Type mismatch");
    });
    expect(existsSync(join(ws, ".project")), "no project files of jdtls's in the workspace").toBeFalse();
    expect(existsSync(join(ws, "target/classes/a/A.class")), "nor classes Maven would take for its own").toBeFalse();

    const other = dir(base, "other");
    file(join(other, A), a);
    file(join(other, "pom.xml"), pom("3.99.9"));
    await session(base, home, other, { java: { wait: "30s" } }, async (_, step) => {
      const out = await step(A);
      expect(out).toContain("maven-compiler-plugin:3.99.9");
      expect(out).toContain(GET_MISSING);
      expect(await step(A)).toContain("couldn't load the project: pom.xml:");
    });
  }, SLOW);
});
