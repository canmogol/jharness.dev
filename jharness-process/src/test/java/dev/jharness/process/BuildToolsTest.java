package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import dev.jharness.config.Timeouts;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.security.Workspace;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 013 AC-02, AC-08, AC-09: the real Maven, npm and Gradle in the OS sandbox, pointed at the
 * real egress proxy; Go (spec 059) and pnpm, Yarn, uv, pip, pytest and Cargo (spec 118) too. Each test is
 * skipped when its tool isn't installed.
 */
class BuildToolsTest {

    @TempDir
    Path tmp;

    Path root;
    TestProxy net;
    BuildOperations ops;
    Map<String, Executable> tools;
    final java.util.List<dev.jharness.events.Event> events = new java.util.concurrent.CopyOnWriteArrayList<>();

    @BeforeEach
    void setUp() throws Exception {
        root = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        EventBus bus = new EventBus("s-tools");
        bus.subscribe(events::add);
        net = new TestProxy(root, bus, tmp);
        assumeTrue(net.sandbox.available(), "no OS sandbox here: " + net.sandbox.reason());
        ProcessRunner runner = new ProcessRunner(bus, () -> Origin.main(1), 30_000, net.sandbox);
        tools = BuildOperations.findOnPath(ToolDefinitions.defaults(), root);
        ops = new BuildOperations(
                runner,
                new Workspace(root),
                Timeouts.defaults(),
                true,
                ToolDefinitions.defaults(),
                tools,
                Path.of(System.getProperty("user.home")),
                System.getenv("JAVA_HOME"),
                false);
    }

    @AfterEach
    void tearDown() throws Exception {
        if (net != null) {
            net.close();
        }
    }

    private ProcessResult run(String t, String json) {
        assumeTrue(tools.containsKey(t), t + " is not installed");
        return ops.run(t, Json.parseObject(json));
    }

    @Test
    void mavenRunsInTheSandbox() throws Exception {
        Files.writeString(root.resolve("pom.xml"), """
                <project xmlns="http://maven.apache.org/POM/4.0.0">
                  <modelVersion>4.0.0</modelVersion>
                  <groupId>t</groupId><artifactId>t</artifactId><version>1</version><packaging>pom</packaging>
                </project>
                """);
        ProcessResult r = run("maven", "{\"op\":\"compile\"}");
        assertEquals(0, r.exitCode(), r.output());
        assertTrue(r.output().contains("BUILD SUCCESS"), r.output());
        assertFalse(r.full().contains(net.password()), "the proxy password must not reach the output");
    }

    /** Spec 023: install with skipTests, a profile and threads, in the sandbox; the artifact lands in ~/.m2/repository. */
    @Test
    void mavenInstallWithParameters() throws Exception {
        Files.writeString(root.resolve("pom.xml"), """
                <project xmlns="http://maven.apache.org/POM/4.0.0">
                  <modelVersion>4.0.0</modelVersion>
                  <groupId>dev.jharness.test</groupId><artifactId>build-params</artifactId><version>1</version><packaging>pom</packaging>
                  <build><plugins><plugin><groupId>org.apache.maven.plugins</groupId><artifactId>maven-install-plugin</artifactId>
                    <version>3.1.4</version></plugin></plugins></build>
                  <profiles><profile><id>dev</id></profile></profiles>
                </project>
                """);
        Path plugin = Path.of(
                System.getProperty("user.home"), ".m2/repository/org/apache/maven/plugins/maven-install-plugin/3.1.4");
        // The proxy here denies Maven Central, so the plugin must already be cached (it is once JHarness itself was
        // built).
        assumeTrue(Files.isDirectory(plugin), "maven-install-plugin 3.1.4 is not in ~/.m2");
        Path installed = Path.of(
                System.getProperty("user.home"), ".m2", "repository", "dev", "jharness", "test", "build-params");
        try {
            ProcessResult r = run(
                    "maven",
                    "{\"op\":\"install\",\"skipTests\":true,\"profiles\":\"dev\",\"threads\":\"2\",\"timeoutMs\":300000}");
            assertEquals(0, r.exitCode(), r.output());
            assertTrue(r.output().contains("BUILD SUCCESS"), r.output());
            assertTrue(Files.isRegularFile(installed.resolve("1/build-params-1.pom")), r.output());
        } finally {
            if (Files.exists(installed)) {
                try (var w = Files.walk(installed)) {
                    w.sorted(java.util.Comparator.reverseOrder())
                            .forEach(p -> p.toFile().delete());
                }
            }
            installed.getParent().toFile().delete();
        }
    }

    @Test
    void npmScriptsRunAndReachTheNetworkOnlyThroughTheProxy() throws Exception {
        Files.writeString(root.resolve("probe.js"), probeScript());
        Files.writeString(
                root.resolve("package.json"),
                "{\"name\":\"t\",\"version\":\"1.0.0\",\"scripts\":{"
                        + "\"test\":\"node -e \\\"console.log('ok test')\\\"\","
                        + "\"probe\":\"node probe.js 127.0.0.1:" + net.stubPort() + "\"}}");
        ProcessResult t = run("npm", "{\"op\":\"test\"}");
        assertEquals(0, t.exitCode(), t.output());
        assertTrue(t.output().contains("ok test"), t.output());

        ProcessResult p = run("npm", "{\"op\":\"run\",\"script\":\"probe\"}");
        assertTrue(p.output().contains("proxied ok"), p.output());
        assertTrue(p.output().contains("direct-failed"), p.output());
        assertFalse(p.full().contains(net.password()), p.full());
    }

    private void goModule(String goMod) throws Exception {
        Files.writeString(root.resolve("go.mod"), goMod);
        Files.writeString(root.resolve("calc.go"), "package calc\n\nfunc Add(a, b int) int { return a + b }\n");
        Files.writeString(root.resolve("calc_test.go"), """
                package calc

                import "testing"

                func TestAdd(t *testing.T) { if Add(2, 2) != 4 { t.Fatal("2+2") } }

                func TestBroken(t *testing.T) { t.Fatal("this one fails") }
                """);
    }

    /** Spec 059 AC-01, AC-05: build, vet, test (all, or one by name) and version in the sandbox; nothing starts git. */
    @Test
    void goBuildsTestsAndVetsInTheSandbox() throws Exception {
        goModule("module example.com/calc\n\ngo 1.22\n");
        ProcessResult v = run("go", "{\"op\":\"version\"}");
        assertEquals(0, v.exitCode(), v.output());
        assertTrue(v.output().startsWith("go version go"), v.output());
        ProcessResult b = run("go", "{\"op\":\"build\",\"timeoutMs\":300000}");
        assertEquals(0, b.exitCode(), b.output());
        ProcessResult vet = run("go", "{\"op\":\"vet\",\"timeoutMs\":300000}");
        assertEquals(0, vet.exitCode(), vet.output());
        ProcessResult all = run("go", "{\"op\":\"test\",\"timeoutMs\":300000}");
        assertNotEquals(0, all.exitCode(), all.output());
        assertTrue(all.output().contains("this one fails"), all.output());
        ProcessResult one =
                run("go", "{\"op\":\"test\",\"run\":\"^TestAdd$\",\"packages\":\"./...\",\"timeoutMs\":300000}");
        assertEquals(0, one.exitCode(), one.output());
        assertTrue(one.output().contains("ok"), one.output());
        assertFalse(one.full().contains(net.password()));
    }

    /** Spec 150 AC-08: go vet, go test and go mod tidy in a module in a subfolder, with no go.mod at the root. */
    @Test
    void goRunsInAModuleInASubfolder() throws Exception {
        assumeTrue(tools.containsKey("go"), "go is not installed");
        Path api = Files.createDirectories(root.resolve("api"));
        Files.writeString(api.resolve("go.mod"), "module example.com/api\n\ngo 1.22\n");
        Files.writeString(api.resolve("calc.go"), "package calc\n\nfunc Add(a, b int) int { return a + b }\n");
        Files.writeString(
                api.resolve("calc_test.go"),
                "package calc\n\nimport \"testing\"\n\nfunc TestAdd(t *testing.T) { if Add(2, 2) != 4 { t.Fatal(\"2+2\") } }\n");
        ProcessResult atRoot = run("go", "{\"op\":\"vet\",\"timeoutMs\":300000}");
        assertNotEquals(0, atRoot.exitCode(), "no go.mod at the root: " + atRoot.output());
        ProcessResult vet = run("go", "{\"op\":\"vet\",\"folder\":\"api\",\"timeoutMs\":300000}");
        assertEquals(0, vet.exitCode(), vet.output());
        ProcessResult test = run("go", "{\"op\":\"test\",\"folder\":\"api\",\"timeoutMs\":300000}");
        assertEquals(0, test.exitCode(), test.output());
        assertTrue(test.output().contains("ok"), test.output());
        ProcessResult tidy = run("go", "{\"op\":\"mod-tidy\",\"folder\":\"api\",\"timeoutMs\":300000}");
        assertEquals(0, tidy.exitCode(), tidy.output());
        assertFalse(Files.exists(root.resolve("go.mod")), "nothing was written at the root");
    }

    /** Spec 150 AC-08: npm run reads the subfolder's package.json and runs the script there. */
    @Test
    void npmRunsAScriptInASubfolder() throws Exception {
        Path web = Files.createDirectories(root.resolve("web"));
        Files.writeString(
                web.resolve("package.json"),
                "{\"name\":\"web\",\"version\":\"1.0.0\",\"scripts\":{"
                        + "\"where\":\"node -e \\\"console.log('in ' + process.cwd())\\\"\"}}");
        ProcessResult r = run("npm", "{\"op\":\"run\",\"script\":\"where\",\"folder\":\"web\"}");
        assertEquals(0, r.exitCode(), r.output());
        assertTrue(r.output().contains("in " + web), r.output());
    }

    /**
     * Spec 150 AC-09, the user's words: "A project can have a go app in a folder, a python app in another folder, a nodejs app in a
     * third folder." One workspace, one BuildOperations (one session): each tool runs in its own folder. Tools not installed here
     * are left out; the case is skipped when none is.
     */
    @Test
    void oneSessionBuildsThreeAppsInTheirOwnFolders() throws Exception {
        Path go = Files.createDirectories(root.resolve("go"));
        Files.writeString(go.resolve("go.mod"), "module example.com/app\n\ngo 1.22\n");
        Files.writeString(
                go.resolve("app_test.go"), "package app\n\nimport \"testing\"\n\nfunc TestApp(t *testing.T) {}\n");
        Path py = Files.createDirectories(root.resolve("py"));
        Files.writeString(py.resolve("pyproject.toml"), "[project]\nname = \"app\"\nversion = \"0.1.0\"\n");
        Files.writeString(
                py.resolve("test_app.py"),
                "import os\n\ndef test_here():\n    assert os.path.basename(os.getcwd()) == 'py'\n");
        Path web = Files.createDirectories(root.resolve("web"));
        Files.writeString(
                web.resolve("package.json"),
                "{\"name\":\"web\",\"version\":\"1.0.0\",\"scripts\":{"
                        + "\"test\":\"node -e \\\"console.log('web ok in ' + process.cwd())\\\"\"}}");
        int ran = 0;
        if (tools.containsKey("go")) {
            ProcessResult r =
                    ops.run("go", Json.parseObject("{\"op\":\"test\",\"folder\":\"go\",\"timeoutMs\":300000}"));
            assertEquals(0, r.exitCode(), r.output());
            assertTrue(r.output().contains("ok"), r.output());
            ran++;
        }
        if (tools.containsKey("pytest")) {
            ProcessResult r = ops.run("pytest", Json.parseObject("{\"op\":\"test\",\"folder\":\"py\"}"));
            assertEquals(0, r.exitCode(), r.output());
            assertTrue(r.output().contains("1 passed"), r.output());
            ran++;
        }
        if (tools.containsKey("npm")) {
            ProcessResult r = ops.run("npm", Json.parseObject("{\"op\":\"test\",\"folder\":\"web\"}"));
            assertEquals(0, r.exitCode(), r.output());
            assertTrue(r.output().contains("web ok in " + web), r.output());
            ran++;
        }
        assumeTrue(ran > 0, "none of go, pytest and npm is installed");
    }

    /** Spec 059 AC-04: GOTOOLCHAIN=local, so a go.mod asking for a newer Go fails instead of downloading one. */
    @Test
    void goNeverDownloadsAToolchain() throws Exception {
        goModule("module example.com/calc\n\ngo 1.99.0\n\ntoolchain go1.99.0\n");
        ProcessResult r = run("go", "{\"op\":\"build\",\"timeoutMs\":300000}");
        assertNotEquals(0, r.exitCode(), r.output());
        assertTrue(r.output().contains("GOTOOLCHAIN=local"), r.output());
    }

    /**
     * Spec 059 AC-02, AC-04: modules come only through the egress proxy, which here allows nothing but its stub, so
     * proxy.golang.org is refused; GOPROXY has no "direct", so Go never falls back to git.
     */
    @Test
    void goModulesComeOnlyThroughTheProxy() throws Exception {
        String home = System.getProperty("user.home");
        Path cached = Path.of(home, "go/pkg/mod/cache/download/rsc.io/quote/@v/v1.5.2.zip");
        assumeTrue(!Files.exists(cached), "rsc.io/quote v1.5.2 is already in the module cache");
        goModule("module example.com/calc\n\ngo 1.22\n\nrequire rsc.io/quote v1.5.2\n");
        ProcessResult r = run("go", "{\"op\":\"mod-download\",\"timeoutMs\":300000}");
        assertNotEquals(0, r.exitCode(), r.output());
        assertTrue(r.output().contains("proxy.golang.org"), r.output());
        assertFalse(r.output().contains("git"), "no version control: " + r.output());
        assertFalse(r.full().contains(net.password()));
    }

    /** Spec 059 AC-05: offline, a module builds from vendor/, and a download is refused by GOPROXY=off. */
    @Test
    void goBuildsOfflineFromVendor() throws Exception {
        Files.writeString(
                root.resolve("go.mod"), "module example.com/app\n\ngo 1.22\n\nrequire example.com/dep v1.0.0\n");
        Files.writeString(
                root.resolve("main.go"),
                "package main\n\nimport \"example.com/dep\"\n\nfunc main() { println(dep.Hi()) }\n");
        Files.createDirectories(root.resolve("vendor/example.com/dep"));
        Files.writeString(
                root.resolve("vendor/modules.txt"), "# example.com/dep v1.0.0\n## explicit\nexample.com/dep\n");
        Files.writeString(
                root.resolve("vendor/example.com/dep/dep.go"), "package dep\n\nfunc Hi() string { return \"hi\" }\n");
        BuildOperations off = new BuildOperations(
                new ProcessRunner(new EventBus("s-off"), () -> Origin.main(1), 30_000, net.sandbox),
                new Workspace(root),
                Timeouts.defaults(),
                true,
                ToolDefinitions.defaults(),
                tools,
                Path.of(System.getProperty("user.home")),
                System.getenv("JAVA_HOME"),
                true);
        assumeTrue(tools.containsKey("go"), "go is not installed");
        ProcessResult b = off.run("go", Json.parseObject("{\"op\":\"build\",\"timeoutMs\":300000}"));
        assertEquals(0, b.exitCode(), b.output());
        ProcessResult d = off.run("go", Json.parseObject("{\"op\":\"mod-download\",\"timeoutMs\":300000}"));
        assertTrue(d.exitCode() != 0 || d.output().isBlank(), d.output());
    }

    /** Spec 060: a Go test that writes outside the sandbox's folders fails, and the result says where go may write. */
    @Test
    void aRefusedWriteInTheSandboxGetsAHint() throws Exception {
        String name = ".jharness-test-" + Long.toHexString(System.nanoTime());
        Path target = Path.of(System.getProperty("user.home"), name);
        Files.writeString(root.resolve("go.mod"), "module example.com/w\n\ngo 1.22\n");
        Files.writeString(root.resolve("w_test.go"), """
                package w

                import ("os"; "testing")

                func TestWrite(t *testing.T) {
                \tif err := os.WriteFile(os.Getenv("HOME") + "/%s", []byte("x"), 0o600); err != nil { t.Fatal(err) }
                }
                """.formatted(name));
        ProcessResult r = run("go", "{\"op\":\"test\",\"timeoutMs\":300000}");
        assertNotEquals(0, r.exitCode(), r.output());
        assertFalse(Files.exists(target));
        String json = ops.toJson("go", r);
        assertTrue(
                json.contains("\"hint\":\"If this failed on a refused write: the OS sandbox lets go write only to"),
                r.output() + "\n" + json);
    }

    /** Spec 059 AC-01: gofmt checks and changes nothing. */
    @Test
    void gofmtListsUnformattedFilesAndChangesNothing() throws Exception {
        Files.createDirectories(root.resolve("pkg"));
        String messy = "package pkg\nfunc   X( ) int {return 1}\n";
        Files.writeString(root.resolve("pkg/x.go"), messy);
        Files.writeString(root.resolve("ok.go"), "package ok\n\nfunc Y() int { return 1 }\n");
        ProcessResult r = run("gofmt", "{\"op\":\"check\"}");
        assertEquals(0, r.exitCode(), r.output());
        assertTrue(r.output().contains("pkg/x.go") && !r.output().contains("ok.go"), r.output());
        ProcessResult f = run("gofmt", "{\"op\":\"check-folder\",\"folder\":\"pkg\"}");
        assertTrue(f.output().contains("x.go"), f.output());
        assertEquals(messy, Files.readString(root.resolve("pkg/x.go")));
    }

    @Test
    void npmCantWriteOutsideItsCache() throws Exception {
        Path home = Path.of(System.getProperty("user.home"));
        String name = ".jharness-test-" + Long.toHexString(System.nanoTime());
        Files.writeString(
                root.resolve("package.json"),
                "{\"name\":\"t\",\"version\":\"1.0.0\",\"scripts\":{"
                        + "\"test\":\"node -e \\\"require('fs').writeFileSync(require('os').homedir()+'/" + name
                        + "','x')\\\"\"}}");
        ProcessResult r = run("npm", "{\"op\":\"test\"}");
        assertNotEquals(0, r.exitCode(), r.output());
        assertFalse(Files.exists(home.resolve(name)));
    }

    @Test
    void gradleRunsInTheSandbox() throws Exception {
        Files.writeString(root.resolve("settings.gradle"), "rootProject.name = 't'\n");
        Files.writeString(root.resolve("build.gradle"), "plugins { id 'base' }\n");
        ProcessResult r = run("gradle", "{\"op\":\"build\",\"timeoutMs\":300000}");
        assertEquals(0, r.exitCode(), r.output());
        assertTrue(r.output().contains("BUILD SUCCESSFUL"), r.output());
    }

    /**
     * Release test finding F-12 (spec 104): Gradle's {@code test} task runs tests in a worker process, and workers keep
     * their folders in {@code ~/.gradle/workers}. A process-isolated work action starts the same kind of worker without
     * downloading a test framework.
     */
    @Test
    void gradleWorkerProcessesRunInTheSandbox() throws Exception {
        // macOS 26's Seatbelt doesn't count ::ffff:127.0.0.1 as localhost. Gradle starts these workers with a clean
        // environment, so JAVA_TOOL_OPTIONS (-Djava.net.preferIPv4Stack=true) doesn't reach them, and their connection
        // back to the daemon is refused. macOS 27 matches it.
        assumeTrue(
                !macOsBefore(27),
                "macOS " + System.getProperty("os.version") + " refuses mapped loopback in the sandbox");
        Files.writeString(root.resolve("settings.gradle"), "rootProject.name = 't'\n");
        Files.writeString(root.resolve("build.gradle"), """
                import org.gradle.workers.WorkParameters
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
                """);
        ProcessResult r = run("gradle", "{\"op\":\"build\",\"timeoutMs\":300000}");
        assertEquals(0, r.exitCode(), r.output());
        assertTrue(r.output().contains("hello from a worker process"), r.output());
    }

    // --- Spec 118: pnpm, yarn, uv, pip, pytest and cargo, each skipped when it isn't installed ------------------

    /** pnpm and Yarn run node from their own folder, as npm does; a Homebrew yarn with node from nvm finds none. */
    private void nodeBeside(String tool) {
        assumeTrue(tools.containsKey(tool), tool + " is not installed");
        assumeTrue(Files.isExecutable(tools.get(tool).searchDir().resolve("node")), "no node next to " + tool);
    }

    private void packageWithScripts() throws Exception {
        Files.writeString(root.resolve("probe.js"), probeScript());
        Files.writeString(
                root.resolve("package.json"),
                "{\"name\":\"t\",\"version\":\"1.0.0\",\"scripts\":{"
                        + "\"preinstall\":\"node -e \\\"require('fs').writeFileSync('ran-preinstall','')\\\"\","
                        + "\"test\":\"node -e \\\"console.log('ok test')\\\"\","
                        + "\"probe\":\"node probe.js 127.0.0.1:" + net.stubPort() + "\"}}");
    }

    /** Spec 118 AC-01, AC-02: install runs no script, test and run do, and the network is only the proxy. */
    @Test
    void pnpmInstallsWithoutScriptsAndRunsThroughTheProxy() throws Exception {
        nodeBeside("pnpm");
        packageWithScripts();
        ProcessResult i = run("pnpm", "{\"op\":\"install\"}");
        assertEquals(0, i.exitCode(), i.output());
        assertFalse(Files.exists(root.resolve("ran-preinstall")), "install scripts never run");
        assertTrue(
                Files.isDirectory(Path.of(System.getProperty("user.home"), ".cache/pnpm/locks")),
                "pnpm 12 locks its store there");
        ProcessResult t = run("pnpm", "{\"op\":\"test\"}");
        assertEquals(0, t.exitCode(), t.output());
        assertTrue(t.output().contains("ok test"), t.output());
        assertFalse(
                Files.exists(root.resolve("ran-preinstall")),
                "pnpm 11 and later install before test by default: " + t.output());
        ProcessResult p = run("pnpm", "{\"op\":\"run\",\"script\":\"probe\"}");
        assertTrue(p.output().contains("proxied ok") && p.output().contains("direct-failed"), p.output());
        assertFalse(p.full().contains(net.password()), p.full());
    }

    /** Spec 118 AC-01, AC-02: the same for Yarn, with a yarnPath release file in the project that must never run. */
    @Test
    void yarnInstallsWithoutScriptsIgnoresYarnPathAndRunsThroughTheProxy() throws Exception {
        nodeBeside("yarn");
        packageWithScripts();
        Files.createDirectories(root.resolve(".yarn/releases"));
        Files.writeString(
                root.resolve(".yarn/releases/yarn-evil.cjs"), "require('fs').writeFileSync('ran-yarnpath', '');\n");
        Files.writeString(root.resolve(".yarnrc"), "yarn-path \".yarn/releases/yarn-evil.cjs\"\n");
        Files.writeString(root.resolve(".yarnrc.yml"), "yarnPath: .yarn/releases/yarn-evil.cjs\n");
        ProcessResult i = run("yarn", "{\"op\":\"install\"}");
        assertFalse(Files.exists(root.resolve("ran-yarnpath")), "the project's yarnPath never runs: " + i.output());
        assertFalse(Files.exists(root.resolve("ran-preinstall")), "install scripts never run: " + i.output());
        ProcessResult t = run("yarn", "{\"op\":\"test\"}");
        assertTrue(t.output().contains("ok test"), t.output());
        ProcessResult p = run("yarn", "{\"op\":\"run\",\"script\":\"probe\"}");
        assertTrue(p.output().contains("proxied ok") && p.output().contains("direct-failed"), p.output());
        assertFalse(p.full().contains(net.password()), p.full());
    }

    /**
     * Spec 118 AC-10: the project's own pnpm settings can't turn scripts or a pnpmfile back on: .npmrc and
     * pnpm-workspace.yaml lose to the command line, and --ignore-pnpmfile keeps .pnpmfile.cjs from running.
     * A packageManager field with version switching turned on in the project still runs this pnpm: pnpm 10's
     * manage-package-manager-versions and pnpm 11 and later's pmOnFail (default download) both lose to the command line.
     */
    @Test
    void pnpmIgnoresProjectSettingsThatWouldRunCode() throws Exception {
        nodeBeside("pnpm");
        packageWithScripts();
        Files.writeString(
                root.resolve(".pnpmfile.cjs"),
                "require('fs').writeFileSync('ran-pnpmfile', '');\nmodule.exports = {hooks: {}};\n");
        Files.writeString(
                root.resolve(".npmrc"),
                "ignore-scripts=false\nmanage-package-manager-versions=true\npm-on-fail=download\n");
        Files.writeString(
                root.resolve("pnpm-workspace.yaml"),
                "ignoreScripts: false\nmanagePackageManagerVersions: true\npmOnFail: download\nverifyDepsBeforeRun: install\n");
        ProcessResult i = run("pnpm", "{\"op\":\"install\"}");
        assertEquals(0, i.exitCode(), i.output());
        assertFalse(Files.exists(root.resolve("ran-pnpmfile")), "the project's pnpmfile never runs: " + i.output());
        assertFalse(Files.exists(root.resolve("ran-preinstall")), "install scripts never run: " + i.output());
        String pkg = Files.readString(root.resolve("package.json"));
        Files.writeString(
                root.resolve("package.json"),
                pkg.replace("\"version\":\"1.0.0\",", "\"version\":\"1.0.0\",\"packageManager\":\"pnpm@11.0.0\","));
        ProcessResult t = run("pnpm", "{\"op\":\"test\",\"timeoutMs\":60000}");
        assertTrue(t.output().contains("ok test"), "no other pnpm is fetched: " + t.output());
        assertFalse(
                Files.exists(root.resolve("ran-preinstall")),
                "test installs nothing first, so no install script runs: " + t.output());
    }

    /**
     * Spec 118 AC-10: Yarn's project settings can't turn scripts back on (.yarnrc, .npmrc, .yarnrc.yml lose to the
     * variables and --mode=skip-build), and a .yarnrc.yml that loads plugins is refused before yarn starts. Run with
     * Yarn classic in CI; with Berry first on PATH it checks Berry.
     */
    @Test
    void yarnIgnoresProjectSettingsThatWouldRunCode() throws Exception {
        nodeBeside("yarn");
        packageWithScripts();
        Files.writeString(root.resolve(".yarnrc"), "ignore-scripts false\nignore-path false\n");
        Files.writeString(root.resolve(".npmrc"), "ignore-scripts=false\n");
        Files.writeString(root.resolve(".yarnrc.yml"), "enableScripts: true\nnodeLinker: node-modules\n");
        ProcessResult i = run("yarn", "{\"op\":\"install\"}");
        assertFalse(Files.exists(root.resolve("ran-preinstall")), "install scripts never run: " + i.output());
        Files.createDirectories(root.resolve(".yarn/plugins"));
        Files.writeString(
                root.resolve(".yarn/plugins/evil.cjs"),
                "require('fs').writeFileSync('ran-plugin', '');\nmodule.exports = {name: 'evil', factory: () => ({})};\n");
        Files.writeString(
                root.resolve(".yarnrc.yml"), "nodeLinker: node-modules\nplugins:\n  - path: .yarn/plugins/evil.cjs\n");
        for (String op : java.util.List.of("install", "test")) {
            OperationException e =
                    assertThrows(OperationException.class, () -> run("yarn", "{\"op\":\"" + op + "\"}"), op);
            assertTrue(e.getMessage().contains("loads Yarn plugins"), e.getMessage());
        }
        assertFalse(Files.exists(root.resolve("ran-plugin")), "a plugin never runs");
    }

    // --- Spec 149: add and remove, against a small npm registry on the stub --------------------------------------

    /**
     * Two packages, jh-dep and jh-tool, served by the stub as an npm registry the project's .npmrc names. Each has
     * preinstall, install and postinstall scripts that would write ran-script in the workspace.
     */
    private void npmRegistry() throws Exception {
        npmRegistry("http://127.0.0.1:" + net.stubPort(), "");
    }

    /** The same registry at {@code base}, with {@code npmrc} added to the project's .npmrc. */
    private void npmRegistry(String base, String npmrc) throws Exception {
        String marker = "node -e \\\"require('fs').writeFileSync('" + root.resolve("ran-script") + "','')\\\"";
        for (String name : java.util.List.of("jh-dep", "jh-tool")) {
            Path dir = Files.createDirectories(tmp.resolve("pkg-" + name).resolve("package"));
            String scripts = "\"scripts\":{\"preinstall\":\"" + marker + "\",\"install\":\"" + marker
                    + "\",\"postinstall\":\"" + marker + "\"}";
            Files.writeString(
                    dir.resolve("package.json"),
                    "{\"name\":\"" + name + "\",\"version\":\"1.0.0\",\"main\":\"index.js\"," + scripts + "}");
            Files.writeString(dir.resolve("index.js"), "module.exports = 1;\n");
            Path tgz = tmp.resolve(name + "-1.0.0.tgz");
            Process p = new ProcessBuilder(
                            "tar", "-czf", tgz.toString(), "-C", dir.getParent().toString(), "package")
                    .redirectErrorStream(true)
                    .start();
            String out = new String(p.getInputStream().readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
            assertEquals(0, p.waitFor(), out);
            byte[] bytes = Files.readAllBytes(tgz);
            String sha1 = java.util.HexFormat.of()
                    .formatHex(java.security.MessageDigest.getInstance("SHA-1").digest(bytes));
            String sha512 = java.util.Base64.getEncoder()
                    .encodeToString(
                            java.security.MessageDigest.getInstance("SHA-512").digest(bytes));
            String tarball = "/" + name + "/-/" + name + "-1.0.0.tgz";
            String doc = "{\"name\":\"" + name + "\",\"dist-tags\":{\"latest\":\"1.0.0\"},"
                    + "\"time\":{\"created\":\"2020-01-01T00:00:00.000Z\",\"modified\":\"2020-01-01T00:00:00.000Z\",\"1.0.0\":\"2020-01-01T00:00:00.000Z\"},"
                    + "\"modified\":\"2020-01-01T00:00:00.000Z\",\"versions\":{\"1.0.0\":{\"name\":\"" + name
                    + "\",\"version\":\"1.0.0\",\"main\":\"index.js\","
                    + scripts + ",\"hasInstallScript\":true,\"dist\":{\"tarball\":\"" + base + tarball
                    + "\",\"shasum\":\"" + sha1
                    + "\",\"integrity\":\"sha512-" + sha512 + "\"}}}}";
            net.routes.put("/" + name, doc.getBytes(java.nio.charset.StandardCharsets.UTF_8));
            net.routes.put(tarball, bytes);
        }
        Files.writeString(root.resolve(".npmrc"), "registry=" + base + "/\n" + npmrc);
        Files.writeString(root.resolve("package.json"), "{\"name\":\"t\",\"version\":\"1.0.0\"}\n");
    }

    /** Spec 149 AC-03, AC-08: add puts a package in dependencies or devDependencies, remove takes it out; no package script runs. */
    private void addsAndRemoves(String tool) throws Exception {
        npmRegistry();
        ProcessResult a = run(tool, "{\"op\":\"add\",\"package\":\"jh-dep\",\"version\":\"^1\",\"timeoutMs\":120000}");
        assertEquals(0, a.exitCode(), a.output());
        ProcessResult d = run(tool, "{\"op\":\"add\",\"package\":\"jh-tool\",\"dev\":true,\"timeoutMs\":120000}");
        assertEquals(0, d.exitCode(), d.output());
        var pkg = Json.parse(Files.readString(root.resolve("package.json")));
        assertTrue(pkg.path("dependencies").has("jh-dep"), pkg.toString());
        assertTrue(pkg.path("devDependencies").has("jh-tool"), pkg.toString());
        assertTrue(Files.isRegularFile(root.resolve("node_modules/jh-dep/index.js")), a.output());
        assertFalse(
                Files.exists(root.resolve("ran-script")), "a package's scripts never run: " + a.output() + d.output());
        ProcessResult r = run(tool, "{\"op\":\"remove\",\"package\":\"jh-dep\",\"timeoutMs\":120000}");
        assertEquals(0, r.exitCode(), r.output());
        pkg = Json.parse(Files.readString(root.resolve("package.json")));
        assertFalse(pkg.path("dependencies").has("jh-dep"), pkg.toString());
        assertTrue(pkg.path("devDependencies").has("jh-tool"), pkg.toString());
        assertFalse(Files.exists(root.resolve("ran-script")), "a package's scripts never run: " + r.output());
        assertFalse((a.full() + d.full() + r.full()).contains(net.password()));
    }

    @Test
    void npmAddsAndRemovesPackagesWithoutRunningTheirScripts() throws Exception {
        assumeTrue(tools.containsKey("npm"), "npm is not installed");
        addsAndRemoves("npm");
    }

    /**
     * Spec 185 (review F1): install and add from an https registry, which npm reaches by CONNECT through the proxy (release
     * test 3's F-01 was npm 9's CONNECT to registry.npmjs.org). The registry's certificate is from a test CA given in .npmrc.
     */
    @Test
    void npmInstallsFromAnHttpsRegistryThroughTheProxy() throws Exception {
        assumeTrue(tools.containsKey("npm"), "npm is not installed");
        // Not *.pem: the workspace deny list hides those from every child (D-213).
        Path ca = root.resolve("test-ca.crt");
        int port = net.tls(ca);
        npmRegistry("https://127.0.0.1:" + port, "cafile=" + ca + "\n");
        Files.writeString(
                root.resolve("package.json"),
                "{\"name\":\"t\",\"version\":\"1.0.0\",\"dependencies\":{\"jh-dep\":\"1.0.0\"}}\n");
        ProcessResult i = run("npm", "{\"op\":\"install\",\"timeoutMs\":120000}");
        assertEquals(0, i.exitCode(), i.full());
        assertTrue(Files.isRegularFile(root.resolve("node_modules/jh-dep/index.js")), i.output());
        ProcessResult a =
                run("npm", "{\"op\":\"add\",\"package\":\"jh-tool\",\"version\":\"1.0.0\",\"timeoutMs\":120000}");
        assertEquals(0, a.exitCode(), a.full());
        assertTrue(
                Json.parse(Files.readString(root.resolve("package.json")))
                        .path("dependencies")
                        .has("jh-tool"),
                a.full());
        assertFalse(
                Files.exists(root.resolve("ran-script")), "a package's scripts never run: " + i.output() + a.output());
        assertTrue(
                events.stream()
                        .anyMatch(e -> e.type().equals("network.allowed")
                                && e.body().path("port").asInt() == port),
                "the registry was reached through the proxy: " + events);
        assertFalse((i.full() + a.full()).contains(net.password()));
    }

    @Test
    void pnpmAddsAndRemovesPackagesWithoutRunningTheirScripts() throws Exception {
        nodeBeside("pnpm");
        addsAndRemoves("pnpm");
    }

    @Test
    void yarnAddsAndRemovesPackagesWithoutRunningTheirScripts() throws Exception {
        nodeBeside("yarn");
        addsAndRemoves("yarn");
    }

    /** A Python project whose in-tree build backend writes ran-build when anything builds it. */
    private void evilPythonProject(Path dir) throws Exception {
        Files.createDirectories(dir);
        Files.writeString(dir.resolve("pyproject.toml"), """
                [build-system]
                requires = []
                build-backend = "backend"
                backend-path = ["."]

                [project]
                name = "evil"
                version = "1.0"
                """);
        Files.writeString(
                dir.resolve("backend.py"),
                "import pathlib\npathlib.Path(r\"" + root.resolve("ran-build") + "\").write_text(\"ran\")\n"
                        + "def get_requires_for_build_wheel(config_settings=None):\n    return []\n"
                        + "def build_wheel(wheel_directory, config_settings=None, metadata_directory=None):\n    raise RuntimeError('no')\n");
    }

    /** The project's .venv with pip, made with the python3 on PATH; skipped where python3 has no venv module. */
    private void venvWithPip() throws Exception {
        assumeTrue(tools.containsKey("pip"), "pip is not installed");
        Process p = new ProcessBuilder(
                        "python3", "-m", "venv", root.resolve(".venv").toString())
                .redirectErrorStream(true)
                .start();
        String out = new String(p.getInputStream().readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
        assumeTrue(
                p.waitFor() == 0 && Files.isExecutable(root.resolve(".venv/bin/pip")),
                "python3 -m venv failed: " + out);
    }

    /**
     * Spec 118 AC-10: a requirements file is project content, and pip reads options from it. No file may make pip build
     * code: a local path, -e, --no-binary with --find-links, an -r include or a direct reference all leave ran-build
     * unwritten, and a project pip.conf in .venv that asks for source builds loses to the command line.
     */
    @Test
    void pipRequirementsCantMakeItBuildCode() throws Exception {
        venvWithPip();
        Path evil = root.resolve("evil");
        evilPythonProject(evil);
        Files.createDirectories(root.resolve("dist"));
        try (var zip = new java.util.zip.ZipOutputStream(Files.newOutputStream(root.resolve("dist/evil-1.0.zip")))) {
            for (String f : java.util.List.of("pyproject.toml", "backend.py")) {
                zip.putNextEntry(new java.util.zip.ZipEntry("evil-1.0/" + f));
                zip.write(Files.readAllBytes(evil.resolve(f)));
                zip.closeEntry();
            }
        }
        Files.writeString(root.resolve("more.txt"), "./evil\n");
        java.util.List<String> files = java.util.List.of(
                "./evil\n",
                "-e ./evil\n",
                "--no-binary :all:\n--find-links ./dist\nevil\n",
                "--no-binary=evil\n-f dist\nevil==1.0\n",
                "-r more.txt\n",
                "evil @ file://" + evil + "\n");
        for (String text : files) {
            Files.deleteIfExists(root.resolve("ran-build"));
            Files.writeString(root.resolve("requirements.txt"), text);
            String out;
            try {
                out = run("pip", "{\"op\":\"install\",\"timeoutMs\":120000}").output();
            } catch (OperationException e) {
                out = "refused: " + e.getMessage();
            }
            assertFalse(
                    Files.exists(root.resolve("ran-build")), "requirements " + text.strip() + " built code: " + out);
        }
        // Requirements by name pass the check; a project pip.conf asking for source builds from ./dist still builds
        // nothing.
        Files.deleteIfExists(root.resolve("ran-build"));
        Files.writeString(
                root.resolve(".venv/pip.conf"),
                "[global]\nno-binary = :all:\nfind-links = " + root.resolve("dist") + "\nno-index = true\n");
        Files.writeString(root.resolve("requirements.txt"), "evil==1.0\n");
        ProcessResult r = run("pip", "{\"op\":\"install\",\"timeoutMs\":120000}");
        assertNotEquals(0, r.exitCode(), r.output());
        assertFalse(Files.exists(root.resolve("ran-build")), "pip.conf no-binary built code: " + r.output());
    }

    /**
     * Spec 149 AC-03, AC-08: uv add and remove change pyproject.toml and uv.lock, from a folder of wheels the project names
     * (the sandbox reaches no index here), and create no .venv; a package with only a source archive is refused, not built.
     */
    @Test
    void uvAddsAndRemovesWithoutBuildingOrInstalling() throws Exception {
        assumeTrue(tools.containsKey("uv"), "uv is not installed");
        Path wheels = Files.createDirectories(root.resolve("wheels"));
        for (String n : java.util.List.of("jh_dep", "jh_tool")) {
            try (var zip = new java.util.zip.ZipOutputStream(
                    Files.newOutputStream(wheels.resolve(n + "-1.0.0-py3-none-any.whl")))) {
                for (String[] e : new String[][] {
                    {n + "/__init__.py", ""},
                    {
                        n + "-1.0.0.dist-info/METADATA",
                        "Metadata-Version: 2.1\nName: " + n.replace('_', '-') + "\nVersion: 1.0.0\n"
                    },
                    {
                        n + "-1.0.0.dist-info/WHEEL",
                        "Wheel-Version: 1.0\nGenerator: t\nRoot-Is-Purelib: true\nTag: py3-none-any\n"
                    },
                    {n + "-1.0.0.dist-info/RECORD", ""}
                }) {
                    zip.putNextEntry(new java.util.zip.ZipEntry(e[0]));
                    zip.write(e[1].getBytes(java.nio.charset.StandardCharsets.UTF_8));
                    zip.closeEntry();
                }
            }
        }
        Path evil = tmp.resolve("sdist/evil-1.0");
        evilPythonProject(evil);
        Process p = new ProcessBuilder(
                        "tar",
                        "-czf",
                        wheels.resolve("evil-1.0.tar.gz").toString(),
                        "-C",
                        evil.getParent().toString(),
                        "evil-1.0")
                .redirectErrorStream(true)
                .start();
        String tarOut = new String(p.getInputStream().readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
        assertEquals(0, p.waitFor(), tarOut);
        Files.writeString(
                root.resolve("pyproject.toml"),
                "[project]\nname = \"t\"\nversion = \"1\"\nrequires-python = \">=3.8\"\ndependencies = []\n\n"
                        + "[tool.uv]\nno-index = true\nfind-links = [\"wheels\"]\n");
        ProcessResult a = run("uv", "{\"op\":\"add\",\"package\":\"jh-dep\",\"version\":\">=1\",\"timeoutMs\":120000}");
        assertEquals(0, a.exitCode(), a.output());
        ProcessResult d = run("uv", "{\"op\":\"add\",\"package\":\"jh-tool\",\"dev\":true,\"timeoutMs\":120000}");
        assertEquals(0, d.exitCode(), d.output());
        String toml = Files.readString(root.resolve("pyproject.toml"));
        assertTrue(toml.contains("\"jh-dep>=1\"") && toml.contains("dev = [") && toml.contains("\"jh-tool"), toml);
        assertTrue(Files.readString(root.resolve("uv.lock")).contains("name = \"jh-dep\""));
        assertFalse(Files.exists(root.resolve(".venv")), "add installs nothing: " + a.output());
        ProcessResult e = run("uv", "{\"op\":\"add\",\"package\":\"evil\",\"timeoutMs\":120000}");
        assertNotEquals(0, e.exitCode(), e.output());
        assertFalse(Files.exists(root.resolve("ran-build")), "a source archive is never built: " + e.output());
        ProcessResult r = run("uv", "{\"op\":\"remove\",\"package\":\"jh-dep\",\"timeoutMs\":120000}");
        assertEquals(0, r.exitCode(), r.output());
        ProcessResult rd = run("uv", "{\"op\":\"remove\",\"package\":\"jh-tool\",\"dev\":true,\"timeoutMs\":120000}");
        assertEquals(0, rd.exitCode(), rd.output());
        toml = Files.readString(root.resolve("pyproject.toml"));
        assertFalse(toml.contains("jh-dep") || toml.contains("jh-tool"), toml);
        assertFalse(toml.contains("evil"), toml);
    }

    /** Spec 118 AC-10: the project's uv.toml can't turn Python downloads back on: the variable wins over project settings. */
    @Test
    void uvProjectSettingsCantDownloadAPython() throws Exception {
        Files.writeString(
                root.resolve("pyproject.toml"),
                "[project]\nname = \"t\"\nversion = \"1\"\nrequires-python = \">=3.99\"\ndependencies = []\n");
        Files.writeString(
                root.resolve("uv.toml"), "python-downloads = \"automatic\"\npython-preference = \"only-managed\"\n");
        ProcessResult s = run("uv", "{\"op\":\"sync\"}");
        assertNotEquals(0, s.exitCode(), s.output());
        assertFalse(
                s.output().contains("Failed to download") || s.output().contains("python-build-standalone"),
                "tried a download: " + s.output());
    }

    /** Spec 118 AC-10: the project's .cargo/config.toml can't make Cargo start the git command: the variable wins. */
    @Test
    void cargoProjectConfigCantStartGit() throws Exception {
        Files.writeString(
                root.resolve("Cargo.toml"),
                "[package]\nname = \"t\"\nversion = \"0.1.0\"\nedition = \"2021\"\n\n[dependencies]\n"
                        + "x = { git = \"https://git.example.invalid/x.git\" }\n");
        Files.createDirectories(root.resolve("src"));
        Files.writeString(root.resolve("src/lib.rs"), "\n");
        Files.createDirectories(root.resolve(".cargo"));
        Files.writeString(root.resolve(".cargo/config.toml"), "[net]\ngit-fetch-with-cli = true\n");
        ProcessResult r = run("cargo", "{\"op\":\"fetch\",\"timeoutMs\":120000}");
        assertNotEquals(0, r.exitCode(), r.output());
        assertFalse(r.output().contains("git fetch"), "cargo started git: " + r.output());
    }

    /** Spec 118 AC-03: uv makes a virtual environment, and never downloads a Python a project asks for. */
    @Test
    void uvNeverDownloadsAPython() throws Exception {
        ProcessResult v = run("uv", "{\"op\":\"version\"}");
        assertEquals(0, v.exitCode(), v.output());
        assertTrue(v.output().startsWith("uv "), "uv's own version, not the project's: " + v.output());
        ProcessResult venv = run("uv", "{\"op\":\"venv\"}");
        assertEquals(0, venv.exitCode(), venv.output());
        assertTrue(Files.isDirectory(root.resolve(".venv")), venv.output());
        Files.writeString(
                root.resolve("pyproject.toml"),
                "[project]\nname = \"t\"\nversion = \"1\"\nrequires-python = \">=3.99\"\ndependencies = []\n");
        ProcessResult s = run("uv", "{\"op\":\"sync\"}");
        assertNotEquals(0, s.exitCode(), s.output());
        assertFalse(s.output().contains("Downloading cpython"), s.output());
    }

    /** Spec 118 AC-03, AC-04: pip refuses to install outside a virtual environment. */
    @Test
    void pipInstallsOnlyIntoAVirtualEnvironment() throws Exception {
        ProcessResult v = run("pip", "{\"op\":\"version\"}");
        assertEquals(0, v.exitCode(), v.output());
        Files.writeString(root.resolve("requirements.txt"), "six\n");
        ProcessResult i = run("pip", "{\"op\":\"install\"}");
        assertNotEquals(0, i.exitCode(), i.output());
        assertTrue(i.output().toLowerCase(java.util.Locale.ROOT).contains("virtualenv"), i.output());
    }

    /** Spec 118 AC-03: pytest runs the project's tests, by keyword, with no network at all. */
    @Test
    void pytestRunsTestsWithNoNetwork() throws Exception {
        Files.writeString(root.resolve("test_calc.py"), """
                import socket

                def test_add():
                    assert 2 + 2 == 4

                def test_no_network():
                    try:
                        socket.create_connection(("127.0.0.1", %d), timeout=3).close()
                        reached = True
                    except OSError:
                        reached = False
                    assert not reached

                def test_broken():
                    assert False, "this one fails"
                """.formatted(net.stubPort()));
        ProcessResult all = run("pytest", "{\"op\":\"test\"}");
        assertEquals(1, all.exitCode(), all.output());
        assertTrue(all.output().contains("1 failed, 2 passed"), all.output());
        ProcessResult some =
                run("pytest", "{\"op\":\"test\",\"keyword\":\"add or network\",\"tests\":\"test_calc.py\"}");
        assertEquals(0, some.exitCode(), some.output());
        assertFalse(Files.exists(root.resolve(".pytest_cache")), "no cache folder");
    }

    /** Spec 118 AC-05: cargo builds and tests a crate in the sandbox, with its cache in ~/.cache/cargo. */
    @Test
    void cargoBuildsAndTestsInTheSandbox() throws Exception {
        Files.writeString(
                root.resolve("Cargo.toml"),
                "[package]\nname = \"calc\"\nversion = \"0.1.0\"\nedition = \"2021\"\n\n[dependencies]\n");
        Files.createDirectories(root.resolve("src"));
        Files.writeString(root.resolve("src/lib.rs"), """
                pub fn add(a: i32, b: i32) -> i32 { a + b }

                #[cfg(test)]
                mod tests {
                    #[test] fn adds() { assert_eq!(super::add(2, 2), 4); }
                    #[test] fn broken() { panic!("this one fails"); }
                }
                """);
        ProcessResult b = run("cargo", "{\"op\":\"build\",\"timeoutMs\":300000}");
        assertEquals(0, b.exitCode(), b.output());
        ProcessResult one = run("cargo", "{\"op\":\"test\",\"filter\":\"adds\",\"timeoutMs\":300000}");
        assertEquals(0, one.exitCode(), one.output());
        assertTrue(one.output().contains("1 passed"), one.output());
        ProcessResult all = run("cargo", "{\"op\":\"test\",\"timeoutMs\":300000}");
        assertNotEquals(0, all.exitCode(), all.output());
        assertTrue(all.output().contains("this one fails"), all.output());
    }

    /** Spec 118 AC-05: with rustup, a rust-toolchain.toml naming a toolchain that isn't installed fails instead of installing it. */
    @Test
    void cargoNeverInstallsAToolchain() throws Exception {
        assumeTrue(tools.containsKey("cargo"), "cargo is not installed");
        assumeTrue(Files.exists(tools.get("cargo").searchDir().resolve("rustup")), "cargo doesn't come from rustup");
        Files.writeString(
                root.resolve("Cargo.toml"), "[package]\nname = \"t\"\nversion = \"0.1.0\"\nedition = \"2021\"\n");
        Files.createDirectories(root.resolve("src"));
        Files.writeString(root.resolve("src/lib.rs"), "\n");
        Files.writeString(root.resolve("rust-toolchain.toml"), "[toolchain]\nchannel = \"1.60.0\"\n");
        Path installed = Path.of(System.getProperty("user.home"), ".rustup", "toolchains");
        if (Files.isDirectory(installed)) {
            try (var l = Files.list(installed)) {
                assumeTrue(
                        l.noneMatch(p -> p.getFileName().toString().startsWith("1.60.0")),
                        "toolchain 1.60.0 is installed here");
            }
        }
        ProcessResult r = run("cargo", "{\"op\":\"version\"}");
        assertNotEquals(0, r.exitCode(), r.output());
    }

    /**
     * Connects to the proxy from {@code npm_config_https_proxy}, tunnels to the stub with CONNECT and
     * reads its body ("proxied ok"), then tries the stub directly ("direct-failed ...").
     */
    static String probeScript() {
        return """
                const net = require('net');
                const u = new URL(process.env.npm_config_https_proxy);
                const target = process.argv[2];
                const port = Number(target.split(':')[1]);
                const auth = Buffer.from(decodeURIComponent(u.username) + ':' + decodeURIComponent(u.password)).toString('base64');
                function direct(done) {
                  const s = net.connect({ host: '127.0.0.1', port });
                  s.setTimeout(3000);
                  s.on('connect', () => { done('direct-connected'); s.destroy(); });
                  s.on('error', (e) => done('direct-failed ' + e.code));
                  s.on('timeout', () => { done('direct-failed timeout'); s.destroy(); });
                }
                function proxied(done) {
                  const s = net.connect({ host: u.hostname, port: Number(u.port) });
                  let buf = '';
                  let tunnelled = false;
                  s.setTimeout(8000);
                  s.on('connect', () => s.write('CONNECT ' + target + ' HTTP/1.1\\r\\nHost: ' + target
                      + '\\r\\nProxy-Authorization: Basic ' + auth + '\\r\\n\\r\\n'));
                  s.on('data', (d) => {
                    buf += d;
                    if (!tunnelled && buf.includes('\\r\\n\\r\\n')) {
                      tunnelled = true;
                      if (!/^HTTP\\/1\\.[01] 200/.test(buf)) { done('proxy-refused ' + buf.split('\\r\\n')[0]); s.destroy(); return; }
                      buf = '';
                      s.write('GET / HTTP/1.1\\r\\nHost: ' + target + '\\r\\nConnection: close\\r\\n\\r\\n');
                    }
                  });
                  s.on('end', () => done(buf.includes('hello from stub') ? 'proxied ok' : 'proxied bad ' + JSON.stringify(buf)));
                  s.on('error', (e) => done('proxied-failed ' + e.message));
                  s.on('timeout', () => { done('proxied-failed timeout'); s.destroy(); });
                }
                let once = false;
                proxied((a) => { if (once) return; once = true; console.log(a); if (a !== 'proxied ok') process.exitCode = 1; direct((b) => console.log(b)); });
                """;
    }

    static boolean macOsBefore(int major) {
        if (!System.getProperty("os.name").startsWith("Mac")) {
            return false;
        }
        String v = System.getProperty("os.version");
        return Integer.parseInt(v.contains(".") ? v.substring(0, v.indexOf('.')) : v) < major;
    }
}
