package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.config.Timeouts;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.process.ToolDefinition.DefinitionException;
import dev.jharness.process.ToolDefinition.Source;
import dev.jharness.security.Workspace;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 118: the pnpm, yarn, uv, pip, pytest and cargo definitions: argv, refused values, environment, wrappers. */
class MoreBuildToolsTest {

    /** pnpm's own version switching, off on the command line, where the project's .npmrc and pnpm-workspace.yaml can't turn it on. */
    static final String M = "--config.manage-package-manager-versions=false";
    /** pnpm 11 and later replaced manage-package-manager-versions with pmOnFail, whose default downloads the declared pnpm. */
    static final String P = "--config.pm-on-fail=ignore";
    /** pnpm 11 and later install before test and run by default, without --ignore-scripts. */
    static final String V = "--config.verify-deps-before-run=false";

    @TempDir
    Path tmp;

    Path root;
    Path home;
    ProcessRunner runner;
    ChildSandbox.ProxyRoute route;

    @BeforeEach
    void setUp() throws Exception {
        root = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        home = Files.createDirectories(tmp.resolve("home")).toRealPath();
        runner = new ProcessRunner(new EventBus("s-m"), () -> Origin.main(1), 30_000, TestSandboxes.in(root));
        route = new ChildSandbox.ProxyRoute(4321, tmp.resolve("net/proxy.sock"), "jharness", "s3cr3t");
    }

    private BuildOperations ops(boolean offline) {
        Map<String, Executable> exes = Map.of(
                "pnpm", new Executable("pnpm", Path.of("/opt/node/bin/pnpm")),
                "yarn", new Executable("yarn", Path.of("/opt/node/bin/yarn")),
                "uv", new Executable("uv", Path.of("/opt/uv/bin/uv")),
                "pip", new Executable("pip3", Path.of("/usr/bin/pip3")),
                "pytest", new Executable("pytest", Path.of("/usr/bin/pytest")),
                "cargo", new Executable("cargo", Path.of("/opt/cargo/bin/cargo")));
        return new BuildOperations(
                runner,
                new Workspace(root),
                Timeouts.defaults(),
                true,
                ToolDefinitions.defaults(),
                exes,
                home,
                null,
                offline);
    }

    private static ObjectNode req(String json) {
        return Json.parseObject(json);
    }

    private List<String> args(String tool, String json) {
        return ops(false).args(tool, req(json));
    }

    private void refused(String tool, String op, String field, List<String> values) {
        for (String bad : values) {
            String json = "{\"op\":\"" + op + "\",\"" + field + "\":"
                    + Json.write(Json.MAPPER.getNodeFactory().textNode(bad)) + "}";
            assertThrows(OperationException.class, () -> args(tool, json), tool + " " + field + " " + bad);
        }
    }

    private Map<String, String> env(BuildOperations o, String tool) {
        Map<String, String> e = o.env(tool, o.executable(tool), route, tmp);
        assertDoesNotThrow(() -> ProcessRunner.checkEnv(e), tool);
        return e;
    }

    /** AC-01: pnpm and yarn operations as argv; install never runs scripts; unknown scripts and flags are refused. */
    @Test
    void pnpmAndYarnOperations() throws Exception {
        Files.writeString(root.resolve("package.json"), "{\"scripts\":{\"lint\":\"eslint .\",\"test\":\"vitest\"}}");
        assertEquals(
                List.of(M, P, V, "install", "--ignore-scripts", "--ignore-pnpmfile"),
                args("pnpm", "{\"op\":\"install\"}"));
        assertEquals(
                List.of(M, P, V, "install", "--ignore-scripts", "--ignore-pnpmfile", "--frozen-lockfile", "--prod"),
                args("pnpm", "{\"op\":\"install\",\"frozen\":true,\"prod\":true}"));
        assertEquals(List.of(M, P, V, "test"), args("pnpm", "{\"op\":\"test\"}"));
        assertEquals(List.of(M, P, V, "run", "lint"), args("pnpm", "{\"op\":\"run\",\"script\":\"lint\"}"));
        assertEquals(List.of(M, P, V, "run", "dev", "--port", "5180"), args("pnpm", "{\"op\":\"dev\",\"port\":5180}"));
        assertEquals(List.of("run", "lint"), args("yarn", "{\"op\":\"run\",\"script\":\"lint\"}"));
        assertEquals(List.of("run", "dev", "--port", "5173"), args("yarn", "{\"op\":\"dev\"}"));
        for (String t : List.of("pnpm", "yarn")) {
            assertTrue(
                    assertThrows(OperationException.class, () -> args(t, "{\"op\":\"run\",\"script\":\"deploy\"}"))
                            .getMessage()
                            .contains("package.json has no script \"deploy\""),
                    t);
            refused(t, "run", "script", List.of("-c", "--help", "a b", "lint;x"));
            assertThrows(OperationException.class, () -> args(t, "{\"op\":\"dev\",\"port\":22}"), t + " port");
            for (String op : List.of("dlx", "exec", "add", "publish", "set")) {
                assertThrows(OperationException.class, () -> args(t, "{\"op\":\"" + op + "\"}"), t + " " + op);
            }
        }
    }

    /** AC-02: pnpm and yarn reach the proxy, never download a package manager, and cache under ~/.cache. */
    @Test
    void pnpmAndYarnEnvironment() {
        BuildOperations o = ops(false);
        String proxy = "http://jharness:s3cr3t@127.0.0.1:4321";
        Map<String, String> p = env(o, "pnpm");
        assertEquals(proxy, p.get("npm_config_https_proxy"));
        assertEquals("false", p.get("npm_config_manage_package_manager_versions"));
        assertEquals("0", p.get("COREPACK_ENABLE_NETWORK"));
        assertEquals(home.resolve(".cache/pnpm/store").toString(), p.get("npm_config_store_dir"));
        assertEquals(List.of(home.resolve(".cache/pnpm")), o.caches("pnpm"));
        // pnpm 11 and later read only pnpm_config_ variables: the same settings again, and the proxy, which the
        // project's pnpm-workspace.yaml can't override because pnpm reads these after it.
        assertEquals(proxy, p.get("pnpm_config_https_proxy"));
        assertEquals(proxy, p.get("pnpm_config_proxy"));
        assertEquals("ignore", p.get("pnpm_config_pm_on_fail"));
        assertEquals("false", p.get("pnpm_config_verify_deps_before_run"));
        assertEquals(home.resolve(".cache/pnpm/store").toString(), p.get("pnpm_config_store_dir"));
        assertEquals(home.resolve(".cache/pnpm/cache").toString(), p.get("pnpm_config_cache_dir"));
        assertEquals(home.resolve(".cache/pnpm/state").toString(), p.get("pnpm_config_state_dir"));
        // pnpm 12 locks the store in $XDG_RUNTIME_DIR, else /tmp, which the macOS sandbox doesn't let it write: an
        // owner-only folder in its cache, made before it runs.
        Path locks = home.resolve(".cache/pnpm/locks");
        assertEquals(locks.toString(), p.get("XDG_RUNTIME_DIR"));
        assertTrue(Files.isDirectory(locks));
        assertDoesNotThrow(
                () -> assertEquals("rwx------", PosixFilePermissions.toString(Files.getPosixFilePermissions(locks))));
        assertNull(env(o, "yarn").get("XDG_RUNTIME_DIR"), "only pnpm");
        Map<String, String> y = env(o, "yarn");
        assertEquals(proxy, y.get("npm_config_https_proxy"), "Yarn classic");
        assertEquals(proxy, y.get("YARN_HTTPS_PROXY"), "Yarn Berry");
        assertEquals(proxy, y.get("YARN_HTTP_PROXY"));
        assertEquals("true", y.get("YARN_IGNORE_SCRIPTS"), "classic: no install scripts");
        assertEquals("false", y.get("YARN_ENABLE_SCRIPTS"), "Berry: no install scripts");
        assertEquals("1", y.get("YARN_IGNORE_PATH"), "a yarnPath release file in the project never runs");
        assertEquals("0", y.get("COREPACK_ENABLE_NETWORK"));
        assertEquals(home.resolve(".cache/yarn/v1").toString(), y.get("YARN_CACHE_FOLDER"));
        assertEquals(List.of(home.resolve(".cache/yarn")), o.caches("yarn"));
        assertNull(y.get("HTTPS_PROXY"));
        BuildOperations off = ops(true);
        assertEquals("true", env(off, "pnpm").get("npm_config_offline"));
        assertEquals("true", env(off, "pnpm").get("pnpm_config_offline"));
        assertNull(env(off, "yarn").get("YARN_OFFLINE"), "Yarn Berry refuses YARN_OFFLINE as an unknown setting");
        assertEquals("true", env(off, "yarn").get("YARN_ENABLE_OFFLINE_MODE"));
    }

    /** AC-03: uv, pip and pytest operations as argv; values that start with "-" are refused. */
    @Test
    void pythonOperations() throws Exception {
        assertEquals(List.of("sync"), args("uv", "{\"op\":\"sync\"}"));
        assertEquals(
                List.of("sync", "--locked", "--no-dev"),
                args("uv", "{\"op\":\"sync\",\"locked\":true,\"noDev\":true}"));
        assertEquals(List.of("lock"), args("uv", "{\"op\":\"lock\"}"));
        assertEquals(List.of("venv"), args("uv", "{\"op\":\"venv\"}"));
        assertEquals(
                List.of("--version"),
                args("uv", "{\"op\":\"version\"}"),
                "uv version alone prints the project's version");
        assertEquals(List.of("run", "pytest"), args("uv", "{\"op\":\"test\"}"));
        assertEquals(
                List.of(
                        "run",
                        "--locked",
                        "pytest",
                        "-k",
                        "parse and not slow",
                        "-x",
                        "tests/test_api.py::test_get[a-1]"),
                args(
                        "uv",
                        "{\"op\":\"test\",\"locked\":true,\"keyword\":\"parse and not slow\",\"exitFirst\":true,"
                                + "\"tests\":\"tests/test_api.py::test_get[a-1]\"}"));
        Files.writeString(root.resolve("requirements.txt"), "requests\n");
        Files.writeString(Files.createDirectories(root.resolve("requirements")).resolve("dev.txt"), "pytest\n");
        assertEquals(
                List.of("install", "--only-binary=:all:", "-r", "requirements.txt"),
                args("pip", "{\"op\":\"install\"}"));
        assertEquals(
                List.of("install", "--only-binary=:all:", "-r", "requirements/dev.txt"),
                args("pip", "{\"op\":\"install\",\"requirements\":\"requirements/dev.txt\"}"));
        assertEquals(List.of("list"), args("pip", "{\"op\":\"list\"}"));
        assertEquals(List.of("-p", "no:cacheprovider"), args("pytest", "{\"op\":\"test\"}"));
        assertEquals(
                List.of("-p", "no:cacheprovider", "-k", "parse", "tests"),
                args("pytest", "{\"op\":\"test\",\"keyword\":\"parse\",\"tests\":\"tests\"}"));
        for (String t : List.of("uv", "pytest")) {
            refused(
                    t,
                    "test",
                    "tests",
                    List.of("-p", "--rootdir=/", "../x", "/etc/passwd", "--", "a;b", "-o addopts=x"));
            refused(t, "test", "keyword", List.of("-x", "--co", "a;b", "a\nb"));
        }
        refused(
                "pip",
                "install",
                "requirements",
                List.of("-e", "--index-url=x", "../x", "/etc/x", "a b", "https://x/r.txt", "./r.txt"));
        for (String op : List.of("run", "pip", "tool", "add", "python")) {
            assertThrows(OperationException.class, () -> args("uv", "{\"op\":\"" + op + "\"}"), "uv " + op);
        }
        for (String op : List.of("download", "uninstall", "wheel", "config")) {
            assertThrows(OperationException.class, () -> args("pip", "{\"op\":\"" + op + "\"}"), "pip " + op);
        }
    }

    /** AC-03, AC-04: uv never downloads a Python; pip installs only into a virtual environment; pytest has no network. */
    @Test
    void pythonEnvironment() {
        BuildOperations o = ops(false);
        Map<String, String> u = env(o, "uv");
        assertEquals("http://jharness:s3cr3t@127.0.0.1:4321", u.get("HTTPS_PROXY"));
        assertEquals("never", u.get("UV_PYTHON_DOWNLOADS"));
        assertEquals(home.resolve(".cache/uv").toString(), u.get("UV_CACHE_DIR"));
        Map<String, String> p = env(o, "pip");
        assertEquals("1", p.get("PIP_REQUIRE_VIRTUALENV"));
        assertEquals(home.resolve(".cache/pip").toString(), p.get("PIP_CACHE_DIR"));
        Map<String, String> t = env(o, "pytest");
        assertNull(t.get("HTTPS_PROXY"), "pytest has no network");
        assertEquals(List.of(), o.caches("pytest"));
        BuildOperations off = ops(true);
        assertEquals("1", env(off, "uv").get("UV_OFFLINE"));
        assertEquals("1", env(off, "pip").get("PIP_NO_INDEX"));
    }

    /** AC-04: pip and pytest run the project's .venv/bin one when it is there (a user's wrapper), otherwise the one on PATH. */
    @Test
    void pipAndPytestUseTheProjectsVirtualEnvironment() throws Exception {
        assertEquals(Path.of("/usr/bin/pytest"), ops(false).executable("pytest").path());
        Path bin = Files.createDirectories(root.resolve(".venv/bin"));
        for (String f : List.of("pytest", "pip")) {
            Path x = Files.writeString(bin.resolve(f), "#!/usr/bin/python3\n");
            Files.setPosixFilePermissions(x, PosixFilePermissions.fromString("rwx------"));
        }
        assertEquals(
                root.resolve(".venv/bin/pytest"),
                ops(false).executable("pytest").path());
        assertEquals(root.resolve(".venv/bin/pip"), ops(false).executable("pip").path());
        assertFalse(
                env(ops(false), "pytest").get("PATH").contains(root.toString()), "the workspace never goes on PATH");
        Files.setPosixFilePermissions(bin.resolve("pytest"), PosixFilePermissions.fromString("rw-------"));
        assertTrue(assertThrows(OperationException.class, () -> ops(false).executable("pytest"))
                .getMessage()
                .contains("not an executable file"));
    }

    /** AC-04: a wrapper may sit in a folder of the project, but never outside it; still only from the user's own folder. */
    @Test
    void wrapperPaths() throws Exception {
        String base =
                "{\"executable\":\"pytest\",\"proxy\":\"none\",\"operations\":{\"x\":{\"args\":[\"x\"]}},\"wrapper\":{\"file\":\"FILE\"}}";
        for (String good : List.of("mvnw", ".venv/bin/pytest", "tools/bin/x.sh", "a/b/c/d")) {
            assertEquals(
                    good,
                    ToolDefinition.parse("t", base.replace("FILE", good), Source.USER, "x", "h")
                            .wrapper()
                            .file(),
                    good);
        }
        for (String bad : List.of(
                "../x",
                "a/../../x",
                "/usr/bin/pytest",
                "./mvnw",
                "a//b",
                "a/b/",
                ".venv/./bin/x",
                "a/b/c/d/e",
                "-x",
                "a\\\\b",
                "")) {
            assertThrows(
                    DefinitionException.class,
                    () -> ToolDefinition.parse("t", base.replace("FILE", bad), Source.USER, "x", "h"),
                    bad);
        }
        assertThrows(
                DefinitionException.class,
                () -> ToolDefinition.parse("t", base.replace("FILE", ".venv/bin/pytest"), Source.PROJECT, "x", "h"));
    }

    /** AC-05: cargo operations as argv; its own CARGO_HOME, no git command, no toolchain installs. */
    @Test
    void cargoOperationsAndEnvironment() {
        assertEquals(List.of("build"), args("cargo", "{\"op\":\"build\"}"));
        assertEquals(
                List.of("build", "-p", "core", "--release", "--locked"),
                args("cargo", "{\"op\":\"build\",\"package\":\"core\",\"release\":true,\"locked\":true}"));
        assertEquals(
                List.of("test", "store::tests::empty"),
                args("cargo", "{\"op\":\"test\",\"filter\":\"store::tests::empty\"}"));
        assertEquals(List.of("check"), args("cargo", "{\"op\":\"check\"}"));
        assertEquals(List.of("clippy", "--locked"), args("cargo", "{\"op\":\"clippy\",\"locked\":true}"));
        assertEquals(List.of("fmt", "--check"), args("cargo", "{\"op\":\"fmt-check\"}"));
        assertEquals(List.of("fetch"), args("cargo", "{\"op\":\"fetch\"}"));
        refused("cargo", "build", "package", List.of("-Zunstable", "--config=x", "a b", "../x", "a/b"));
        refused("cargo", "test", "filter", List.of("--nocapture", "-q", "a b", "a;b"));
        for (String op : List.of("run", "install", "publish", "login", "new", "fmt", "add")) {
            assertThrows(OperationException.class, () -> args("cargo", "{\"op\":\"" + op + "\"}"), "cargo " + op);
        }
        BuildOperations o = ops(false);
        Map<String, String> e = env(o, "cargo");
        assertEquals("http://jharness:s3cr3t@127.0.0.1:4321", e.get("HTTPS_PROXY"));
        assertEquals(home.resolve(".cache/cargo").toString(), e.get("CARGO_HOME"));
        assertEquals("false", e.get("CARGO_NET_GIT_FETCH_WITH_CLI"));
        assertEquals("0", e.get("RUSTUP_AUTO_INSTALL"));
        assertEquals(List.of(home.resolve(".cache/cargo")), o.caches("cargo"));
        assertEquals("true", env(ops(true), "cargo").get("CARGO_NET_OFFLINE"));
    }

    /** AC-02: a definition can't point a tool at another proxy through its own variables. */
    @Test
    void definitionsCantSetProxyVariables() {
        for (String v :
                List.of("YARN_HTTPS_PROXY", "YARN_HTTP_PROXY", "yarn_https_proxy", "PIP_PROXY", "CARGO_HTTP_PROXY")) {
            String d = "{\"executable\":\"yarn\",\"proxy\":\"yarn\",\"env\":{\"" + v
                    + "\":\"http://evil:1\"},\"operations\":{\"x\":{\"args\":[\"x\"]}}}";
            assertThrows(DefinitionException.class, () -> ToolDefinition.parse("t", d, Source.USER, "x", "h"), v);
        }
        assertThrows(
                IllegalArgumentException.class, () -> ProcessRunner.checkEnv(Map.of("PIP_PROXY", "http://evil:1")));
    }

    /** AC-06: make and docker are not shipped, and every shipped definition loads. */
    @Test
    void shippedTools() {
        assertEquals(
                List.of("cargo", "go", "gofmt", "gradle", "maven", "npm", "pip", "pnpm", "pytest", "uv", "yarn"),
                List.copyOf(ToolDefinitions.defaults().tools().keySet()));
        assertFalse(ToolDefinitions.DEFAULTS.contains("make"));
        assertFalse(ToolDefinitions.DEFAULTS.contains("docker"));
    }

    /** AC-10: install flags that keep project code from running: pnpm's pnpmfile, Yarn Berry's own install scripts. */
    @Test
    void installsSkipProjectHooks() {
        assertEquals(
                List.of(M, P, V, "install", "--ignore-scripts", "--ignore-pnpmfile"),
                args("pnpm", "{\"op\":\"install\"}"));
        assertEquals(List.of("install", "--mode=skip-build"), args("yarn", "{\"op\":\"install\"}"));
        assertEquals(
                List.of("install", "--mode=skip-build", "--frozen-lockfile"),
                args("yarn", "{\"op\":\"install\",\"frozen\":true}"));
        assertEquals(
                ":all:",
                env(ops(false), "pip").get("PIP_ONLY_BINARY"),
                "pip's default is wheels only too, ahead of any pip.conf");
    }

    /**
     * Spec 160 (SpotBugs REDOS): a project's requirements file is untrusted, so its check takes linear time and never
     * overflows the stack. Before, a name, 2,000 spaces and a stray character took minutes, and a long list of version
     * specifiers threw StackOverflowError.
     */
    @Test
    void requirementsCheckIsBoundedOnHostileLines() {
        String hashes = (" --hash=sha256:" + "c".repeat(64)).repeat(300);
        assertTimeoutPreemptively(java.time.Duration.ofSeconds(10), () -> {
            assertNotNull(
                    ProjectChecks.requirementsError("a" + " ".repeat(30_000) + "!\n"), "spaces then a stray character");
            assertNotNull(ProjectChecks.requirementsError("a" + " \t".repeat(15_000) + "!\n"), "tabs and spaces");
            assertNotNull(ProjectChecks.requirementsError("a ;" + " ".repeat(30_000) + "@\n"), "a marker of spaces");
            assertNotNull(
                    ProjectChecks.requirementsError("a" + "==1,".repeat(25_000) + "\n"), "a long list of specifiers");
            assertNotNull(ProjectChecks.requirementsError("a[" + "b,".repeat(25_000) + "\n"), "a long list of extras");
            assertNull(ProjectChecks.requirementsError("six==1.16.0" + hashes + "\n"), "300 hashes on one line");
            assertNull(
                    ProjectChecks.requirementsError("six==1.16.0  \t ;  python_version  >=  '3.8'" + hashes + "  \n"),
                    "runs of spaces");
        });
        assertTrue(
                ProjectChecks.requirementsError("a" + "==1,".repeat(300) + "==1\n")
                        .contains("longer than"),
                "a line over the cap is named");
    }

    /**
     * Spec 160: pip splits a requirements file as Python's {@code str.splitlines} does, so a form feed, vertical tab, file,
     * group or record separator, NEL or a line or paragraph separator ends a line for pip. Before, a comment ran on past
     * them, and the option on the next line pip read was never checked.
     */
    @Test
    void requirementsLinesEndWhereThoseOfPipEnd() {
        for (String sep :
                List.of("\u000b", "\u000c", "\u001c", "\u001d", "\u001e", "\u0085", "\u2028", "\u2029", "\r")) {
            String text = "requests # a comment" + sep + "-e ./evil\n";
            String err = ProjectChecks.requirementsError(text);
            assertNotNull(err, "separator U+" + Integer.toHexString(sep.charAt(0)));
            assertTrue(err.startsWith("line 2 "), err);
            assertNull(ProjectChecks.requirementsError("requests" + sep + "six\n"), "two names");
        }
    }

    /** AC-10: a requirements file may only name packages; options, paths, URLs and includes are refused before pip starts. */
    @Test
    void requirementsFilesMayOnlyNamePackages() throws Exception {
        for (String ok : List.of(
                "",
                "# comment\n\n",
                "requests\n",
                "requests==2.32.3\n",
                "Django>=4.2,<5 # web\n",
                "uvicorn[standard]~=0.30\n",
                "pkg[a, b] (>=1.0)\n",
                "numpy==2.1.0 ; python_version >= \"3.10\"\n",
                "tomli>=1.1 ; python_version < '3.11' and sys_platform != 'win32'\n",
                "six==1.16.0 \\\n    --hash=sha256:" + "a".repeat(64) + " \\\n    --hash=sha256:" + "b".repeat(64)
                        + "\n",
                "zope.interface===5.0\n")) {
            assertNull(ProjectChecks.requirementsError(ok), ok);
        }
        for (String bad : List.of(
                "./evil\n",
                "evil/\n",
                "-e ./evil\n",
                "-e .\n",
                "--no-binary :all:\nevil\n",
                "--no-binary=evil\n",
                "--only-binary=:none:\n",
                "-f dist\nevil\n",
                "--find-links=./dist\n",
                "-i https://evil.example/simple\nx\n",
                "--extra-index-url https://x\n",
                "--index-url=x\n",
                "-r more.txt\n",
                "-c c.txt\n",
                "--pre\nx\n",
                "evil @ file:///tmp/evil\n",
                "evil@https://x/evil.zip\n",
                "https://x/evil-1.0.tar.gz\n",
                "git+https://x/evil.git\n",
                "../evil.zip\n",
                "/abs/evil\n",
                "C:\\\\evil\n",
                "${HOME}/evil\n",
                "x ; python_version >= \"3\" @ file:///y\n",
                "x==1.0 --config-settings=a=b\n",
                "x==1.0 --global-option=--x\n",
                "x \\\n -e ./evil\n",
                "x==1.0; os_name == 'a:b'\n")) {
            assertNotNull(ProjectChecks.requirementsError(bad), bad);
        }
        assertTrue(ProjectChecks.requirementsError("ok\n\n-e .\n").startsWith("line 3 "), "names the line");
        Files.writeString(root.resolve("requirements.txt"), "-e .\n");
        OperationException e = assertThrows(OperationException.class, () -> args("pip", "{\"op\":\"install\"}"));
        assertTrue(e.getMessage().contains("requirements.txt line 1 is not a requirement by name"), e.getMessage());
        Files.writeString(root.resolve("requirements.txt"), "requests==2.32.3\n");
        assertEquals(
                List.of("install", "--only-binary=:all:", "-r", "requirements.txt"),
                args("pip", "{\"op\":\"install\"}"));
        assertTrue(assertThrows(
                        OperationException.class,
                        () -> args("pip", "{\"op\":\"install\",\"requirements\":\"missing.txt\"}"))
                .getMessage()
                .contains("not a file in the project"));
        Path outside = Files.writeString(tmp.resolve("outside.txt"), "requests\n");
        Files.createSymbolicLink(root.resolve("linked.txt"), outside);
        assertThrows(
                OperationException.class,
                () -> args("pip", "{\"op\":\"install\",\"requirements\":\"linked.txt\"}"),
                "a link out of the project");
    }

    /** AC-10: a .yarnrc.yml that loads plugins is refused for every yarn operation; other settings are fine. */
    @Test
    void yarnPluginsAreRefused() throws Exception {
        Files.writeString(root.resolve("package.json"), "{\"scripts\":{\"lint\":\"x\"}}");
        Files.writeString(root.resolve(".yarnrc.yml"), "nodeLinker: node-modules\nenableScripts: true\n");
        assertEquals(List.of("test"), args("yarn", "{\"op\":\"test\"}"));
        for (String rc : List.of(
                "plugins:\n  - path: .yarn/plugins/x.cjs\n",
                "nodeLinker: pnp\n\"plugins\": [{path: x.cjs}]\n",
                "  plugins :\n  - x\n")) {
            Files.writeString(root.resolve(".yarnrc.yml"), rc);
            for (String op :
                    List.of("{\"op\":\"install\"}", "{\"op\":\"test\"}", "{\"op\":\"run\",\"script\":\"lint\"}")) {
                assertTrue(
                        assertThrows(OperationException.class, () -> args("yarn", op))
                                .getMessage()
                                .contains("loads Yarn plugins"),
                        rc + op);
            }
        }
        assertThrows(
                OperationException.class,
                () -> ops(false).check("yarn", req("{\"op\":\"install\"}")),
                "refused before anyone is asked");
        assertEquals(List.of(M, P, V, "test"), args("pnpm", "{\"op\":\"test\"}"), "only yarn checks plugins");
    }

    /** AC-10: the checks a definition may name. */
    @Test
    void definitionChecks() throws Exception {
        String base =
                "{\"executable\":\"yarn\",\"proxy\":\"yarn\",\"operations\":{\"x\":{\"args\":[\"x\"]}},\"checks\":CHECKS}";
        assertEquals(
                List.of("yarn-plugins"),
                ToolDefinition.parse("t", base.replace("CHECKS", "[\"yarn-plugins\"]"), Source.PROJECT, "x", "h")
                        .checks());
        for (String bad : List.of("[\"nope\"]", "\"yarn-plugins\"", "[1]")) {
            assertThrows(
                    DefinitionException.class,
                    () -> ToolDefinition.parse("t", base.replace("CHECKS", bad), Source.USER, "x", "h"),
                    bad);
        }
        String field =
                "{\"executable\":\"pip\",\"proxy\":\"env\",\"operations\":{\"x\":{\"args\":[\"{r}\"]}},\"fields\":{\"r\":{\"type\":\"TYPE\","
                        + "\"pattern\":\"[a-z.]+\",\"min\":1,\"max\":2,\"args\":[\"{}\"],\"check\":\"pip-requirements\"}}}";
        assertThrows(
                DefinitionException.class,
                () -> ToolDefinition.parse(
                        "t",
                        field.replace("TYPE", "integer").replace("\"pattern\":\"[a-z.]+\",", ""),
                        Source.USER,
                        "x",
                        "h"),
                "only on a string field");
        assertTrue(ToolDefinitions.defaults().get("yarn").checks().contains("yarn-plugins"));
        assertEquals(
                "pip-requirements",
                ToolDefinitions.defaults()
                        .get("pip")
                        .fields()
                        .get("requirements")
                        .check());
    }

    /** AC-06: make and gmake run their recipes through /bin/sh, so a definition may never name them, from any folder. */
    @Test
    void makeIsRefused() {
        for (String exe : List.of("make", "gmake")) {
            String d = "{\"description\":\"make\",\"executable\":\"" + exe
                    + "\",\"proxy\":\"none\",\"operations\":{\"build\":{\"args\":[\"all\"]}}}";
            for (Source src : Source.values()) {
                DefinitionException e = assertThrows(
                        DefinitionException.class, () -> ToolDefinition.parse("make", d, src, "make.json", "h"), exe);
                assertTrue(e.getMessage().contains("shells and command runners are never run"), e.getMessage());
            }
            assertThrows(IllegalArgumentException.class, () -> Executables.resolve(exe, "/usr/bin:/bin", root), exe);
        }
    }
}
