package dev.jharness.process;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

import net.jqwik.api.Arbitraries;
import net.jqwik.api.Arbitrary;
import net.jqwik.api.ForAll;
import net.jqwik.api.Property;
import net.jqwik.api.Provide;
import net.jqwik.api.lifecycle.AfterContainer;
import net.jqwik.api.lifecycle.BeforeContainer;

import com.fasterxml.jackson.databind.node.ObjectNode;

import dev.jharness.config.Timeouts;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.security.Workspace;

/**
 * Spec 103, AC-01 (constitution Article IV): a value the agent gives a string field reaches the command line only when
 * the whole value matches the field's pattern. For every string field of every shipped tool, and every operation that
 * uses it, a value either matches or the request is refused; and no argument carries a newline or a NUL.
 */
class ToolArgsPropertiesTest {

    static Path base;
    static BuildOperations ops;

    record Use(String tool, String op, ToolDefinition.Field field) {}

    @BeforeContainer
    static void setUp() throws IOException {
        Path target = Path.of("target").toAbsolutePath();
        Files.createDirectories(target);
        base = Files.createTempDirectory(target, "args-").toRealPath();
        Path root = Files.createDirectories(base.resolve("ws"));
        Path home = Files.createDirectories(base.resolve("home"));
        ProcessRunner runner = new ProcessRunner(new EventBus("s-p"), () -> Origin.main(1), 30_000, TestSandboxes.in(root));
        Map<String, Executable> exes = Map.of("maven", new Executable("mvn", Path.of("/opt/maven/bin/mvn")),
                "gradle", new Executable("gradle", Path.of("/opt/gradle/bin/gradle")),
                "npm", new Executable("npm", Path.of("/opt/node/lib/npm-cli.js"), Path.of("/opt/node/bin")),
                "go", new Executable("go", Path.of("/opt/go/bin/go")), "gofmt", new Executable("gofmt", Path.of("/opt/go/bin/gofmt")));
        ops = new BuildOperations(runner, new Workspace(root), Timeouts.defaults(), true, ToolDefinitions.defaults(), exes, home, null, false);
    }

    @AfterContainer
    static void clean() throws IOException {
        try (Stream<Path> all = Files.walk(base)) {
            for (Path p : all.sorted((x, y) -> y.getNameCount() - x.getNameCount()).toList()) {
                Files.deleteIfExists(p);
            }
        }
    }

    static List<Use> uses() {
        List<Use> out = new ArrayList<>();
        ToolDefinitions all = ToolDefinitions.defaults();
        for (String tool : List.of("maven", "gradle", "npm", "go", "gofmt")) {
            ToolDefinition d = all.get(tool);
            for (String op : d.operations().keySet()) {
                for (String f : d.fieldsOf(op)) {
                    ToolDefinition.Field field = d.fields().get(f);
                    if (field.type() == ToolDefinition.Type.STRING) {
                        out.add(new Use(tool, op, field));
                    }
                }
            }
        }
        return out;
    }

    @Provide
    Arbitrary<Use> fieldUses() {
        return Arbitraries.of(uses());
    }

    @Provide
    Arbitrary<String> values() {
        Arbitrary<Character> tricky = Arbitraries.of('-', '=', ' ', '\n', '\u0000', '$', '`', ';', '|', '&', '/', '.', '*', '#', ',', '!', ':',
                '@', '"', '\'', 'a', 'Z', '0', '9', '_', '\u00e9', '\u202e');
        return Arbitraries.oneOf(Arbitraries.strings().all().ofMaxLength(30),
                tricky.list().ofMaxSize(20).map(cs -> {
                    StringBuilder b = new StringBuilder();
                    cs.forEach(b::append);
                    return b.toString();
                }),
                Arbitraries.of("--settings=/tmp/x", "-Dexec.executable=sh", "./..", "../../etc", "core\n-X", "a,b", ":app", "AppTest#adds"));
    }

    @Property(tries = 4000)
    void aStringReachesTheArgsOnlyWhenItMatches(@ForAll("fieldUses") Use u, @ForAll("values") String value) {
        ObjectNode req = Json.object().put("op", u.op()).put(u.field().name(), value);
        List<String> args;
        try {
            args = ops.args(u.tool(), req);
        } catch (RuntimeException e) {
            return;
        }
        if (u.field().pattern() == null) {
            throw new AssertionError(u.tool() + " " + u.op() + ": " + u.field().name() + " has no pattern but took " + args);
        }
        if (!u.field().pattern().matcher(value).matches()) {
            throw new AssertionError(u.tool() + " " + u.op() + ": " + u.field().name() + "=" + Json.write(Json.object().put("v", value))
                    + " doesn't match " + u.field().pattern() + " but reached " + args);
        }
        for (String a : args) {
            if (a.indexOf('\n') >= 0 || a.indexOf('\0') >= 0) {
                throw new AssertionError(u.tool() + " " + u.op() + ": an argument holds a newline or NUL: " + args);
            }
        }
    }
}
