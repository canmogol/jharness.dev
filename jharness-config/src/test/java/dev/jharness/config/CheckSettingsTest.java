package dev.jharness.config;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 164 (D-200): the checks section, and that only a trusted project may set it. */
class CheckSettingsTest {

    @TempDir
    Path tmp;

    @Test
    void defaultsHaveNoChecks() {
        CheckSettings c = Settings.defaults().checks();
        assertFalse(c.any());
        assertFalse(c.subagents());
        assertEquals(2, c.maxContinues());
        assertEquals(4_000, c.outputChars());
    }

    @Test
    void checksParseWithTheirOwnKeysKeptApart() throws Exception {
        CheckSettings c = Settings.parse("""
                {"checks": {
                  "afterEdit": [
                    {"tool": "npm", "op": "run", "script": "lint", "folder": "web", "paths": ["web/**"]},
                    {"tool": "maven", "op": "compile", "label": "compile", "paths": ["*.java", "**/pom.xml"]}
                  ],
                  "beforeDone": [{"tool": "maven", "op": "test", "skipTests": false, "threads": 2}],
                  "subagents": true, "maxContinues": 5, "outputChars": 500
                }}
                """, "s").checks();
        assertTrue(c.any());
        var lint = c.afterEdit().getFirst();
        assertEquals("npm", lint.tool());
        assertEquals("npm run lint in web/", lint.label());
        assertEquals(List.of("web/**"), lint.paths());
        assertEquals(
                "{\"op\":\"run\",\"script\":\"lint\",\"folder\":\"web\"}",
                lint.requestJson(),
                "tool, label and paths stay out of the request");
        assertEquals("compile", c.afterEdit().get(1).label());
        var test = c.beforeDone().getFirst();
        assertEquals("maven test 2", test.label());
        assertEquals(List.of(), test.paths());
        assertTrue(c.subagents());
        assertEquals(5, c.maxContinues());
        assertEquals(500, c.outputChars());
    }

    @Test
    void badChecksAreRefusedNamingTheKey() {
        String one = "{\"tool\": \"maven\", \"op\": \"test\"}";
        StringBuilder eleven = new StringBuilder("[");
        for (int i = 0; i < 11; i++) {
            eleven.append(i == 0 ? "" : ",").append(one);
        }
        eleven.append("]");
        String[][] cases = {
            {"[]", "\"checks\" must be an object"},
            {"{\"after\": []}", "checks.after is not a known setting"},
            {"{\"afterEdit\": {}}", "checks.afterEdit must be a list"},
            {"{\"afterEdit\": " + eleven + "}", "at most 10"},
            {"{\"afterEdit\": [\"maven test\"]}", "checks.afterEdit[0] must be an object"},
            {"{\"afterEdit\": [{\"op\": \"test\"}]}", "checks.afterEdit[0].tool"},
            {"{\"afterEdit\": [{\"tool\": \"Maven!\", \"op\": \"test\"}]}", "checks.afterEdit[0].tool"},
            {"{\"beforeDone\": [{\"tool\": \"maven\"}]}", "checks.beforeDone[0].op"},
            {"{\"beforeDone\": [{\"tool\": \"maven\", \"op\": 3}]}", "checks.beforeDone[0].op"},
            {
                "{\"beforeDone\": [{\"tool\": \"npm\", \"op\": \"dev\", \"background\": true}]}",
                "checks.beforeDone[0].background"
            },
            {
                "{\"beforeDone\": [{\"tool\": \"npm\", \"op\": \"dev\", \"waitFor\": \"ready\"}]}",
                "checks.beforeDone[0].waitFor"
            },
            {
                "{\"afterEdit\": [{\"tool\": \"maven\", \"op\": \"test\", \"paths\": \"src/**\"}]}",
                "checks.afterEdit[0].paths"
            },
            {"{\"afterEdit\": [{\"tool\": \"maven\", \"op\": \"test\", \"paths\": []}]}", "checks.afterEdit[0].paths"},
            {
                "{\"afterEdit\": [{\"tool\": \"maven\", \"op\": \"test\", \"paths\": [\"/etc/**\"]}]}",
                "checks.afterEdit[0].paths"
            },
            {"{\"afterEdit\": [{\"tool\": \"maven\", \"op\": \"test\", \"paths\": [\"src/{a\"]}]}", "is not a glob"},
            {"{\"afterEdit\": [{\"tool\": \"maven\", \"op\": \"test\", \"label\": \"\"}]}", "checks.afterEdit[0].label"
            },
            {
                "{\"afterEdit\": [{\"tool\": \"maven\", \"op\": \"test\", \"label\": \"a\\nb\"}]}",
                "checks.afterEdit[0].label"
            },
            {"{\"subagents\": \"yes\"}", "checks.subagents must be true or false"},
            {"{\"maxContinues\": 6}", "checks.maxContinues=6"},
            {"{\"maxContinues\": -1}", "checks.maxContinues=-1"},
            {"{\"outputChars\": 499}", "checks.outputChars=499"},
            {"{\"outputChars\": 30001}", "checks.outputChars=30001"},
        };
        for (String[] c : cases) {
            ConfigException e =
                    assertThrows(ConfigException.class, () -> Settings.parse("{\"checks\": " + c[0] + "}", "s"), c[0]);
            assertTrue(e.getMessage().contains(c[1]), c[0] + " → " + e.getMessage());
        }
    }

    @Test
    void anUntrustedProjectCantSetChecksAndATrustedOneCan() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home/.jharness"));
        Path ws = Files.createDirectories(tmp.resolve("ws/.jharness"));
        Files.writeString(
                home.resolve("settings.json"),
                "{\"checks\": {\"beforeDone\": [{\"tool\": \"maven\", \"op\": \"test\"}]}}");
        Files.writeString(ws.resolve("settings.json"), """
                {"checks": {"afterEdit": [{"tool": "npm", "op": "run", "script": "lint"}], "beforeDone": [{"tool": "npm", "op": "test"}]}}
                """);
        Settings.Layered untrusted = Settings.layered(tmp.resolve("home"), tmp.resolve("ws"), false, null);
        assertEquals(List.of(), untrusted.settings().checks().afterEdit(), "an untrusted project adds no check");
        assertEquals(
                "maven test",
                untrusted.settings().checks().beforeDone().getFirst().label(),
                "the user's own checks stay");
        assertTrue(
                untrusted.ignored().containsAll(List.of("checks.afterEdit", "checks.beforeDone")),
                untrusted.ignored().toString());
        Settings.Layered trusted = Settings.layered(tmp.resolve("home"), tmp.resolve("ws"), true, null);
        assertEquals(
                "npm run lint",
                trusted.settings().checks().afterEdit().getFirst().label());
        assertEquals(
                "npm test",
                trusted.settings().checks().beforeDone().getFirst().label(),
                "a trusted project's list replaces the user's");
        assertTrue(trusted.ignored().isEmpty(), trusted.ignored().toString());
    }

    /** AC-11: the example settings parse, and each check names a shipped tool, one of its operations and its fields. */
    @Test
    void theExamplesParseAndNameShippedToolsAndFields() throws Exception {
        Path dir = Path.of("..", "examples", "checks");
        List<String> files;
        try (var l = Files.list(dir)) {
            files = l.map(f -> f.getFileName().toString()).sorted().toList();
        }
        assertEquals(List.of("go.json", "maven.json", "node.json", "python.json"), files);
        for (String f : files) {
            CheckSettings c =
                    Settings.parse(Files.readString(dir.resolve(f)), f).checks();
            assertTrue(c.any(), f);
            for (var check : java.util.stream.Stream.concat(c.afterEdit().stream(), c.beforeDone().stream())
                    .toList()) {
                var tool = dev.jharness.events.Json.parse(
                        Files.readString(Path.of("..", "examples", ".jharness", "tools", check.tool() + ".json")));
                String op = check.request().get("op").asText();
                assertTrue(tool.path("operations").has(op), f + ": " + check.tool() + " has no " + op);
                for (var field : check.request().properties()) {
                    String k = field.getKey();
                    assertTrue(
                            k.equals("op")
                                    || k.equals("folder") && tool.has("folder")
                                    || tool.path("fields").has(k),
                            f + ": " + check.tool() + " has no field " + k);
                }
            }
        }
    }

    @Test
    void theLabelNamesTheCall() {
        var r = dev.jharness.events.Json.parseObject(
                "{\"op\": \"test\", \"packages\": \"./...\", \"skipTests\": true, \"folder\": \"api/\"}");
        assertEquals("go test ./... skipTests in api/", CheckSettings.label("go", r));
        assertEquals(
                "maven test",
                CheckSettings.label(
                        "maven", dev.jharness.events.Json.parseObject("{\"op\": \"test\", \"folder\": \".\"}")));
    }
}
