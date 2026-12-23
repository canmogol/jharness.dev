package dev.jharness.lsp;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import dev.jharness.config.LanguageServerSettings;
import dev.jharness.config.Settings;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.process.ChildSandbox;
import dev.jharness.process.Executable;
import dev.jharness.process.Executables;
import dev.jharness.process.ProcessRunner;
import dev.jharness.security.FilePolicy;
import dev.jharness.security.Workspace;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * Spec 166: the shipped entries against the real servers, each skipped when its program isn't on {@code PATH}: a file with
 * a type error gets an error back, in the OS sandbox without network. Spec 180: a rename across two files comes back as a plan
 * the host applies.
 */
class RealServersTest {

    @TempDir
    Path tmp;

    /** Each server's files: the one edited first, then the project files around it. */
    static final Map<String, List<String[]>> PROJECTS = Map.of(
            "python",
                    List.of(
                            new String[] {"a.py", "x: int = \"s\"\nprint(undefined_name)\n"},
                            new String[] {"pyproject.toml", "[project]\nname = \"a\"\n"}),
            "typescript",
                    List.of(
                            new String[] {"a.ts", "const x: number = \"s\";\nexport {};\n"},
                            new String[] {"tsconfig.json", "{\"compilerOptions\": {\"strict\": true}}\n"}),
            "go",
                    List.of(
                            new String[] {"main.go", "package main\n\nfunc main() {\n\tundefinedFn()\n}\n"},
                            new String[] {"go.mod", "module example.com/a\n\ngo 1.21\n"}));

    @ParameterizedTest
    @ValueSource(strings = {"python", "typescript", "go"})
    void aTypeErrorComesBack(String name) throws Exception {
        LanguageServerSettings shipped = Settings.defaults().languageServers();
        LanguageServerSettings.Server s = shipped.servers().get(name);
        Path ws = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        assumeTrue(Executables.resolve(s.command(), ws).isPresent(), s.command() + " is not on PATH");
        Path home = Files.createDirectories(tmp.resolve("home"));
        EventBus bus = new EventBus("test");
        Origin main = new Origin("main", 1);
        ChildSandbox sandbox = ChildSandbox.detect(
                ChildSandbox.Policy.forSession(ws, Files.createDirectories(tmp.resolve("ctmp")), home));
        assumeTrue(sandbox.available(), "needs the OS sandbox");
        ProcessRunner runner = new ProcessRunner(bus, () -> main, 4000, sandbox);
        LanguageServerSettings settings = Settings.parse(
                        "{\"languageServers\": {\"" + name + "\": {\"wait\": \"60s\", \"start\": \"2m\"}}}", "test")
                .languageServers();
        List<String[]> files = PROJECTS.get(name);
        for (String[] f : files.reversed()) {
            Path p = ws.resolve(f[0]);
            Files.createDirectories(p.getParent());
            Files.writeString(p, f[1]);
        }
        if (name.equals("typescript")) {
            // As in a project that depends on typescript: the server uses the workspace's own (a copy: the sandbox has
            // its own /tmp).
            copyTypescript(ws);
        }
        try (LanguageServers l = new LanguageServers(
                settings,
                runner,
                ws,
                home,
                true,
                bus,
                () -> main,
                new FilePolicy(new Workspace(ws), List.of(), List.of(), home)::readsPlain)) {
            l.beginStep("main");
            bus.publish(
                    main,
                    "file.changed",
                    Json.object().put("path", files.getFirst()[0]).put("diff", ""));
            String out = l.afterStep(main, 1, () -> false);
            assertTrue(out.contains("- " + name + " (" + s.command() + "): ") && out.contains(": error: "), out);
        }
    }

    /** Spec 180, AC-01: the real server renames a function in the file that declares it and in the one that imports it. */
    @ParameterizedTest
    @ValueSource(strings = {"python", "typescript"})
    void aRenameReachesEveryFile(String name) throws Exception {
        LanguageServerSettings.Server s =
                Settings.defaults().languageServers().servers().get(name);
        Path ws = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        assumeTrue(Executables.resolve(s.command(), ws).isPresent(), s.command() + " is not on PATH");
        Path home = Files.createDirectories(tmp.resolve("home"));
        EventBus bus = new EventBus("test");
        Origin main = new Origin("main", 1);
        ChildSandbox sandbox = ChildSandbox.detect(
                ChildSandbox.Policy.forSession(ws, Files.createDirectories(tmp.resolve("ctmp")), home));
        assumeTrue(sandbox.available(), "needs the OS sandbox");
        boolean py = name.equals("python");
        String ext = py ? ".py" : ".ts";
        Path a = ws.resolve("a" + ext);
        Path b = ws.resolve("b" + ext);
        Files.writeString(
                ws.resolve(py ? "pyproject.toml" : "tsconfig.json"),
                py ? "[project]\nname = \"a\"\n" : "{\"compilerOptions\": {\"strict\": true}}\n");
        Files.writeString(
                a,
                py
                        ? "def total(x: int) -> int:\n    return x\n"
                        : "export function total(x: number): number {\n  return x;\n}\n");
        Files.writeString(
                b,
                py
                        ? "from a import total\n\nprint(total(1))\n"
                        : "import { total } from \"./a\";\n\nconsole.log(total(1));\n");
        if (!py) {
            copyTypescript(ws);
        }
        ProcessRunner runner = new ProcessRunner(bus, () -> main, 4000, sandbox);
        LanguageServerSettings settings = Settings.parse(
                        "{\"languageServers\": {\"" + name
                                + "\": {\"wait\": \"60s\", \"start\": \"2m\", \"request\": \"2m\"}}}",
                        "test")
                .languageServers();
        try (LanguageServers l = new LanguageServers(
                settings,
                runner,
                ws,
                home,
                true,
                bus,
                () -> main,
                new FilePolicy(new Workspace(ws), List.of(), List.of(), home)::readsPlain)) {
            l.beginStep("main");
            bus.publish(
                    main, "file.changed", Json.object().put("path", "b" + ext).put("diff", ""));
            l.afterStep(main, 1, () -> false);
            CodeEdits.Edit e = l.code().rename(a, null, null, "total", "sum", WordSearch.in(ws));
            assertEquals("rename total to sum", e.title());
            List<String> paths = e.plan().changes().stream()
                    .map(c -> ws.relativize(c.path()).toString())
                    .sorted()
                    .toList();
            assertEquals(List.of("a" + ext, "b" + ext), paths, e.plan().toString());
            for (WorkspaceEdits.FileChange c : e.plan().changes()) {
                assertFalse(c.after().contains("total"), c.after());
                assertTrue(c.after().contains("sum"), c.after());
            }
            assertTrue(Files.readString(b).contains("total"), "planning writes nothing");
        }
    }

    /** Spec 225: how many new sessions in a row the first-use tests start. */
    static final int FIRST_USES = Integer.getInteger("jharness.lsp.firstUses", 3);

    private record Project(String a, String aText, String b, String bText, String marker, String markerText) {}

    private static final Map<String, Project> TWO_FILES = Map.of(
            "python",
                    new Project(
                            "a.py",
                            "def total(x: int) -> int:\n    return x\n",
                            "b.py",
                            "from a import total\n\nprint(total(1))\n",
                            "pyproject.toml",
                            "[project]\nname = \"a\"\n"),
            "typescript",
                    new Project(
                            "a.ts",
                            "export function total(x: number): number {\n  return x;\n}\n",
                            "b.ts",
                            "import { total } from \"./a\";\n\nconsole.log(total(1));\n",
                            "tsconfig.json",
                            "{\"compilerOptions\": {\"strict\": true}}\n"),
            "go",
                    new Project(
                            "a.go",
                            "package a\n\nfunc total(x int) int {\n\treturn x\n}\n",
                            "b.go",
                            "package a\n\nvar three = total(3)\n",
                            "go.mod",
                            "module example.com/a\n\ngo 1.21\n"));

    /**
     * Spec 225, AC-01, AC-02: a rename that is the session's first use of the server, with no file opened before it, reaches
     * the other file too, in every one of several new sessions (it was a race with the server's loading of the project).
     */
    @ParameterizedTest
    @ValueSource(strings = {"python", "typescript", "go"})
    void aFirstUseRenameReachesEveryFile(String name) throws Exception {
        LanguageServerSettings.Server s =
                Settings.defaults().languageServers().servers().get(name);
        assumeTrue(Executables.resolve(s.command(), tmp).isPresent(), s.command() + " is not on PATH");
        Project p = TWO_FILES.get(name);
        for (int i = 1; i <= FIRST_USES; i++) {
            Path ws = Files.createDirectories(tmp.resolve("ws" + i)).toRealPath();
            Path home = Files.createDirectories(tmp.resolve("home" + i));
            Files.writeString(ws.resolve(p.marker()), p.markerText());
            Files.writeString(ws.resolve(p.a()), p.aText());
            Files.writeString(ws.resolve(p.b()), p.bText());
            if (name.equals("typescript")) {
                copyTypescript(ws);
            }
            try (Session t = new Session(tmp.resolve("s" + i), home, ws, "{}")) {
                CodeEdits.Edit e =
                        t.servers.code().rename(ws.resolve(p.a()), null, null, "total", "sum", WordSearch.in(ws));
                assertEquals(List.of(p.a(), p.b()), names(ws, e), "session " + i + ": " + e.plan());
                assertNull(e.note());
            }
        }
    }

    /** As in a project that depends on typescript (a copy: the sandbox has its own /tmp). */
    private static void copyTypescript(Path ws) throws Exception {
        Path tsc = Executables.resolve("tsc", ws).map(x -> x.path()).orElse(null);
        assumeTrue(tsc != null, "typescript (tsc) is not on PATH");
        Path from = tsc.toRealPath().getParent().getParent();
        Path to = ws.resolve("node_modules/typescript");
        Files.createDirectories(to.getParent());
        try (var walk = Files.walk(from)) {
            for (Path p : walk.toList()) {
                Files.copy(p, to.resolve(from.relativize(p).toString()));
            }
        }
    }

    /**
     * Spec 225, AC-05: a Go module whose dependency is in the module cache, as {@code go test} left it: no error that isn't
     * the project's, and the server can't write that folder. The cache is in its default place, or where the user's
     * {@code GOPATH} or {@code GOMODCACHE} puts it.
     */
    @ParameterizedTest
    @CsvSource({"home/go/pkg/mod, ", "data/pkg/mod, GOPATH=data", "mods, GOMODCACHE=mods"})
    void goSeesTheModuleCache(String cache, String variable) throws Exception {
        assumeTrue(Executables.resolve("gopls", tmp).isPresent(), "gopls is not on PATH");
        Path go = Executables.resolve("go", tmp).map(Executable::path).orElse(null);
        assumeTrue(go != null, "go is not on PATH");
        Path base = outsideTmp();
        Path home = Files.createDirectories(base.resolve("home"));
        Path ws = Files.createDirectories(base.resolve("ws")).toRealPath();
        Files.writeString(ws.resolve("go.mod"), "module example.com/a\n\ngo 1.21\n\nrequire example.com/dep v1.0.0\n");
        Files.writeString(
                ws.resolve("a.go"),
                "package a\n\nimport \"example.com/dep\"\n\nfunc total(x int) int {\n\treturn x + dep.One()\n}\n");
        Files.writeString(
                ws.resolve("a_test.go"),
                "package a\n\nimport \"testing\"\n\nfunc TestTotal(t *testing.T) {\n\ttotal(1)\n}\n");
        // A module proxy in a folder, and the go tool filling the test home's cache from it.
        Path proxy = Files.createDirectories(base.resolve("proxy/example.com/dep/@v"));
        Files.writeString(proxy.resolve("list"), "v1.0.0\n");
        Files.writeString(proxy.resolve("v1.0.0.info"), "{\"Version\": \"v1.0.0\"}");
        Files.writeString(proxy.resolve("v1.0.0.mod"), "module example.com/dep\n\ngo 1.21\n");
        try (var zip = new ZipOutputStream(Files.newOutputStream(proxy.resolve("v1.0.0.zip")))) {
            for (String[] f : List.of(
                    new String[] {"go.mod", "module example.com/dep\n\ngo 1.21\n"},
                    new String[] {"dep.go", "package dep\n\nfunc One() int { return 1 }\n"})) {
                zip.putNextEntry(new ZipEntry("example.com/dep@v1.0.0/" + f[0]));
                zip.write(f[1].getBytes(StandardCharsets.UTF_8));
            }
        }
        ProcessBuilder tidy = new ProcessBuilder(go.toString(), "mod", "tidy").directory(ws.toFile());
        tidy.environment()
                .putAll(Map.of(
                        "GOPROXY", base.resolve("proxy").toUri().toString(),
                        "GOSUMDB", "off",
                        "GOTOOLCHAIN", "local",
                        "GOFLAGS", "-modcacherw",
                        "GOMODCACHE", base.resolve(cache).toString()));
        assertEquals(0, tidy.inheritIO().start().waitFor());
        String settings = "{}";
        if (variable != null) {
            String[] v = variable.split("=");
            settings = "{\"languageServers\": {\"go\": {\"env\": {\"" + v[0] + "\": \"" + base.resolve(v[1]) + "\"}}}}";
        }
        // Go finds its default folder from HOME, which children get from this property.
        String realHome = System.setProperty("user.home", home.toString());
        try (Session t = new Session(base, home, ws, settings)) {
            String out = t.step("a.go");
            assertTrue(out.contains("- go (gopls): no errors or warnings in a.go"), out);
            CodeEdits.Edit e =
                    t.servers.code().rename(ws.resolve("a.go"), null, null, "total", "sum", WordSearch.in(ws));
            assertEquals(List.of("a.go", "a_test.go"), names(ws, e));
            assertNull(e.note());
        } finally {
            System.setProperty("user.home", realHome);
        }
        assertEquals(1, files(base.resolve(cache).resolve("example.com")).size(), "the server wrote nothing there");
    }

    /**
     * Spec 225, AC-04: a Maven project whose dependency and plugins are in {@code ~/.m2/repository} gets its own errors and
     * a rename across files, without network and without a file of jdtls's in the project; one whose plugins aren't there
     * gets that as the reason.
     */
    @Test
    void javaChecksAMavenProjectOffline() throws Exception {
        assumeTrue(Executables.resolve("jdtls", tmp).isPresent(), "jdtls is not on PATH");
        Path m2 = Path.of(System.getProperty("user.home"), ".m2", "repository");
        String compiler = version(m2, "org/apache/maven/plugins/maven-compiler-plugin");
        String resources = version(m2, "org/apache/maven/plugins/maven-resources-plugin");
        String jackson = version(m2, "com/fasterxml/jackson/core/jackson-core");
        assumeTrue(compiler != null && resources != null && jackson != null, "needs the build's own ~/.m2/repository");
        Path base = outsideTmp();
        // A home of the test's own whose repository is the real one.
        Path home = Files.createDirectories(base.resolve("home"));
        Files.createDirectories(home.resolve(".m2"));
        Files.createSymbolicLink(home.resolve(".m2/repository"), m2);
        Path ws = Files.createDirectories(base.resolve("ws")).toRealPath();
        Path a = Files.createDirectories(ws.resolve("src/main/java/a")).resolve("A.java");
        Files.writeString(ws.resolve("pom.xml"), pom(jackson, compiler, resources));
        Files.writeString(
                a,
                "package a;\n\nimport com.fasterxml.jackson.core.JsonFactory;\n\nclass A {\n  JsonFactory f = new JsonFactory();\n"
                        + "  int total(int x) {\n    return x;\n  }\n  int y = \"s\";\n}\n");
        Files.writeString(a.resolveSibling("B.java"), "package a;\n\nclass B {\n  int z = new A().total(2);\n}\n");
        String slow = "{\"languageServers\": {\"java\": {\"wait\": \"60s\", \"start\": \"2m\", \"request\": \"2m\"}}}";
        try (Session t = new Session(base, home, ws, slow)) {
            CodeEdits.Edit e = t.servers.code().rename(a, null, null, "total", "sum", WordSearch.in(ws));
            assertEquals(List.of("src/main/java/a/A.java", "src/main/java/a/B.java"), names(ws, e));
            String out = t.step("src/main/java/a/A.java");
            assertTrue(out.contains("- java (jdtls): 1 error, 0 warnings (checked src/main/java/a/A.java)"), out);
            assertTrue(out.contains("A.java:10:11: error: Type mismatch"), out);
        }
        assertFalse(Files.exists(ws.resolve(".project")), "no project files of jdtls's in the workspace");
        assertFalse(Files.exists(ws.resolve("target/classes/a/A.class")), "nor classes Maven would take for its own");

        Path other = Files.createDirectories(base.resolve("other")).toRealPath();
        Files.createDirectories(other.resolve("src/main/java/a"));
        Files.copy(a, other.resolve("src/main/java/a/A.java"));
        Files.writeString(other.resolve("pom.xml"), pom(jackson, "3.99.9", resources));
        String quick = "{\"languageServers\": {\"java\": {\"wait\": \"30s\"}}}";
        try (Session t = new Session(base, home, other, quick)) {
            String out = t.step("src/main/java/a/A.java");
            assertTrue(out.contains("pom.xml:") && out.contains("maven-compiler-plugin:3.99.9"), out);
            assertTrue(out.contains(LanguageServers.GET_MISSING), out);
            assertTrue(t.step("src/main/java/a/A.java").contains("couldn't load the project: pom.xml:"));
        }
    }

    private static String pom(String jackson, String compiler, String resources) {
        return "<project><modelVersion>4.0.0</modelVersion><groupId>a</groupId><artifactId>a</artifactId><version>1</version>"
                + "<properties><maven.compiler.release>21</maven.compiler.release></properties>"
                + "<dependencies><dependency><groupId>com.fasterxml.jackson.core</groupId><artifactId>jackson-core</artifactId>"
                + "<version>" + jackson + "</version></dependency></dependencies>"
                + "<build><pluginManagement><plugins>"
                + "<plugin><artifactId>maven-compiler-plugin</artifactId><version>" + compiler + "</version></plugin>"
                + "<plugin><artifactId>maven-resources-plugin</artifactId><version>" + resources + "</version></plugin>"
                + "</plugins></pluginManagement></build></project>\n";
    }

    /** The last version of an artifact whose jar the repository has, or null. */
    private static String version(Path m2, String artifact) throws Exception {
        Path dir = m2.resolve(artifact);
        if (!Files.isDirectory(dir)) {
            return null;
        }
        try (var l = Files.list(dir)) {
            return l.filter(v -> Files.exists(v.resolve(dir.getFileName() + "-" + v.getFileName() + ".jar")))
                    .map(v -> v.getFileName().toString())
                    .max(String::compareTo)
                    .orElse(null);
        }
    }

    /** A folder outside /tmp, which is private to the sandbox and has rules of its own. */
    private static Path outsideTmp() throws Exception {
        return Files.createDirectories(Path.of("target").toAbsolutePath().resolve("real-servers-" + System.nanoTime()))
                .toRealPath();
    }

    private static List<String> files(Path dir) throws Exception {
        try (var l = Files.list(dir)) {
            return l.map(p -> p.getFileName().toString()).sorted().toList();
        }
    }

    private static List<String> names(Path ws, CodeEdits.Edit e) {
        return e.plan().changes().stream()
                .map(c -> ws.relativize(c.path()).toString())
                .sorted()
                .toList();
    }

    /** One session's servers for a workspace. */
    private static final class Session implements AutoCloseable {
        final LanguageServers servers;
        private final EventBus bus = new EventBus("test");
        private static final Origin MAIN = new Origin("main", 1);

        Session(Path base, Path home, Path ws, String settings) throws Exception {
            ChildSandbox sandbox = ChildSandbox.detect(
                    ChildSandbox.Policy.forSession(ws, Files.createDirectories(base.resolve("ctmp")), home));
            assumeTrue(sandbox.available(), "needs the OS sandbox");
            servers = new LanguageServers(
                    Settings.parse(settings, "test").languageServers(),
                    new ProcessRunner(bus, () -> MAIN, 4000, sandbox),
                    ws,
                    home,
                    true,
                    bus,
                    () -> MAIN,
                    new FilePolicy(new Workspace(ws), List.of(), List.of(), home)::readsPlain);
        }

        String step(String rel) {
            servers.beginStep("main");
            bus.publish(MAIN, "file.changed", Json.object().put("path", rel).put("diff", ""));
            return servers.afterStep(MAIN, 1, () -> false);
        }

        @Override
        public void close() {
            servers.close();
        }
    }
}
