package dev.jharness.lsp;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.junit.jupiter.api.io.TempDir;

import dev.jharness.config.LanguageServerSettings;
import dev.jharness.config.Settings;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.process.ChildSandbox;
import dev.jharness.process.Executables;
import dev.jharness.process.ProcessRunner;

/**
 * Spec 166: the shipped entries against the real servers, each skipped when its program isn't on {@code PATH}: a file with
 * a type error gets an error back, in the OS sandbox without network.
 */
class RealServersTest {

    @TempDir
    Path tmp;

    /** Each server's files: the one edited first, then the project files around it. */
    static final Map<String, List<String[]>> PROJECTS = Map.of(
            "python", List.of(new String[] {"a.py", "x: int = \"s\"\nprint(undefined_name)\n"}, new String[] {"pyproject.toml", "[project]\nname = \"a\"\n"}),
            "typescript", List.of(new String[] {"a.ts", "const x: number = \"s\";\nexport {};\n"},
                    new String[] {"tsconfig.json", "{\"compilerOptions\": {\"strict\": true}}\n"}),
            "go", List.of(new String[] {"main.go", "package main\n\nfunc main() {\n\tundefinedFn()\n}\n"}, new String[] {"go.mod", "module example.com/a\n\ngo 1.21\n"}),
            "java", List.of(new String[] {"src/main/java/A.java", "class A {\n  void f() {\n    int x = \"s\";\n  }\n}\n"},
                    new String[] {"pom.xml", "<project><modelVersion>4.0.0</modelVersion><groupId>a</groupId><artifactId>a</artifactId><version>1</version></project>\n"}));

    @ParameterizedTest
    @ValueSource(strings = {"python", "typescript", "go", "java"})
    void aTypeErrorComesBack(String name) throws Exception {
        LanguageServerSettings shipped = Settings.defaults().languageServers();
        LanguageServerSettings.Server s = shipped.servers().get(name);
        Path ws = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        assumeTrue(Executables.resolve(s.command(), ws).isPresent(), s.command() + " is not on PATH");
        Path home = Files.createDirectories(tmp.resolve("home"));
        EventBus bus = new EventBus("test");
        Origin main = new Origin("main", 1);
        ChildSandbox sandbox = ChildSandbox.detect(ChildSandbox.Policy.forSession(ws, Files.createDirectories(tmp.resolve("ctmp")), home));
        assumeTrue(sandbox.available(), "needs the OS sandbox");
        ProcessRunner runner = new ProcessRunner(bus, () -> main, 4000, sandbox);
        LanguageServerSettings settings = Settings.parse("{\"languageServers\": {\"" + name + "\": {\"wait\": \"60s\", \"start\": \"2m\"}}}", "test")
                .languageServers();
        List<String[]> files = PROJECTS.get(name);
        for (String[] f : files.reversed()) {
            Path p = ws.resolve(f[0]);
            Files.createDirectories(p.getParent());
            Files.writeString(p, f[1]);
        }
        if (name.equals("typescript")) {
            // As in a project that depends on typescript: the server uses the workspace's own (a copy: the sandbox has its own /tmp).
            Path tsc = Executables.resolve("tsc", ws).map(e -> e.path()).orElse(null);
            assumeTrue(tsc != null, "typescript (tsc) is not on PATH");
            Path pkg = tsc.getParent().getParent();
            Path to = ws.resolve("node_modules/typescript");
            Files.createDirectories(to.getParent());
            try (var walk = Files.walk(pkg.toRealPath())) {
                Path from = pkg.toRealPath();
                for (Path p : walk.toList()) {
                    Files.copy(p, to.resolve(from.relativize(p).toString()));
                }
            }
        }
        try (LanguageServers l = new LanguageServers(settings, runner, ws, home, true, bus, () -> main)) {
            l.beginStep("main");
            bus.publish(main, "file.changed", Json.object().put("path", files.getFirst()[0]).put("diff", ""));
            String out = l.afterStep(main, 1, () -> false);
            assertTrue(out.contains("- " + name + " (" + s.command() + "): ") && out.contains(": error: "), out);
        }
    }
}
