package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.events.Json;
import dev.jharness.events.SessionLog;
import dev.jharness.process.ToolDefinitions;
import dev.jharness.security.TrustStore;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.jline.terminal.Terminal;
import org.jline.terminal.impl.DumbTerminal;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 028: project tools in the trust question, confirming changed ones, headless runs and {@code jharness tools}. */
class ToolsFlowTest {

    @TempDir
    Path tmp;

    Path home;
    Path ws;
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    ByteArrayOutputStream err = new ByteArrayOutputStream();
    final ByteArrayOutputStream screen = new ByteArrayOutputStream();

    static final String GO =
            "{\"executable\":\"go\",\"proxy\":\"env\",\"operations\":{\"build\":{\"args\":[\"build\",\"./...\"]},\"vet\":{\"args\":[\"vet\"]}}}";

    @BeforeEach
    void setUp() throws Exception {
        home = Files.createDirectories(tmp.resolve("home"));
        ws = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        Path tools = Files.createDirectories(ws.resolve(".jharness/tools"));
        Files.writeString(tools.resolve("go.json"), GO);
    }

    private int run(Terminal t, String... args) {
        out = new ByteArrayOutputStream();
        err = new ByteArrayOutputStream();
        Main m = new Main();
        m.out = new PrintStream(out, true, StandardCharsets.UTF_8);
        m.err = new PrintStream(err, true, StandardCharsets.UTF_8);
        m.terminal = t;
        return Main.run(m, args);
    }

    private Terminal terminal(String input) throws Exception {
        screen.reset();
        Terminal t = new DumbTerminal(
                "test",
                "dumb",
                new ByteArrayInputStream(input.getBytes(StandardCharsets.UTF_8)),
                screen,
                StandardCharsets.UTF_8);
        t.setSize(org.jline.terminal.Size.of(200, 50));
        return t;
    }

    private String screen() {
        return screen.toString(StandardCharsets.UTF_8);
    }

    private Path replay(String... replies) throws Exception {
        Path f = tmp.resolve("r.jsonl");
        StringBuilder sb = new StringBuilder();
        for (String r : replies) {
            sb.append(Json.write(Json.object().put("reply", r))).append('\n');
        }
        Files.writeString(f, sb);
        return f;
    }

    private List<String> toolsInLastSession() throws Exception {
        var logs = dev.jharness.events.SessionLogs.project(home, ws);
        var events = SessionLog.read(logs.getFirst().file());
        var loaded = events.stream()
                .filter(e -> e.get("type").asText().equals("tools.loaded"))
                .findFirst()
                .orElseThrow();
        List<String> names = new java.util.ArrayList<>();
        loaded.get("tools")
                .forEach(x ->
                        names.add(x.get("name").asText() + ":" + x.get("source").asText()));
        return names;
    }

    /**
     * Review S2 of PR #308: {@code jharness tools check} refuses a tool whose {@code reads} lies in a folder the user's MCP
     * or language server may write, as the session does.
     */
    @Test
    void checkRefusesAReadsEntryInAServersWritableFolder() throws Exception {
        assertEquals(
                0, run(null, "tools", "list", "--home", home.toString(), "--cwd", ws.toString()), "seeds the folder");
        Path settings = home.resolve(".jharness/settings.json");
        Files.writeString(
                settings,
                "{\"mcp\": {\"servers\": {\"docs\": {\"command\": \"npx\", \"writable\": [\"~/.cache/docs\"]}}}}");
        Files.setPosixFilePermissions(settings, java.nio.file.attribute.PosixFilePermissions.fromString("rw-------"));
        Path mine = home.resolve(".jharness/tools/mine.json");
        Files.writeString(
                mine,
                "{\"executable\": \"mytool\", \"proxy\": \"none\", \"reads\": [\"~/.cache/docs/token\"], \"operations\": {\"x\": {\"args\": [\"x\"]}}}");
        Files.setPosixFilePermissions(mine, java.nio.file.attribute.PosixFilePermissions.fromString("rw-------"));
        assertEquals(1, run(null, "tools", "check", "--home", home.toString(), "--cwd", ws.toString()));
        String o = out.toString(StandardCharsets.UTF_8);
        assertTrue(
                o.contains(
                        "mine.json: reads ~/.cache/docs/token lies in ~/.cache/docs, which the MCP server docs may write"),
                o);
    }

    /** Release test 4, F-A06: in the home folder, by any spelling, the user's own tools aren't the project's. */
    @Test
    void inTheHomeFolderTheUsersToolsStayTheirs() throws Exception {
        Path link = Files.createSymbolicLink(tmp.resolve("link"), home);
        for (Path at : List.of(home, link, home.resolve("../home"))) {
            String where = at.toString();
            assertEquals(0, run(null, "tools", "check", "--home", home.toString(), "--cwd", where), out + where);
            assertTrue(out.toString(StandardCharsets.UTF_8).contains("All tool files are valid."), out + where);
            // Trusted before, with a yes to "the project's tools" remembered by an earlier version.
            Path real = at.toRealPath();
            TrustStore.load(home).record(real, true, java.util.Map.of("npm", "0"));
            assertEquals(
                    0,
                    run(
                            terminal("/exit\n"),
                            "--home",
                            home.toString(),
                            "--cwd",
                            where,
                            "--replay",
                            replay().toString()));
            String sc = screen();
            assertFalse(sc.contains("This project's tools"), sc);
            assertFalse(sc.contains("is unavailable"), sc);
            ws = real;
            List<String> tools = toolsInLastSession();
            assertEquals(ToolDefinitions.DEFAULTS.size(), tools.size(), tools.toString());
            assertTrue(tools.stream().allMatch(t -> t.endsWith(":user")), tools.toString());
        }
    }

    /** The trust question for the home folder lists nothing of the user's own as the project's. */
    @Test
    void theHomeFoldersTrustQuestionListsNothingOfTheUsers() throws Exception {
        assertEquals(0, run(null, "tools", "check", "--home", home.toString(), "--cwd", ws.toString()));
        Path hooks = Files.createDirectories(home.resolve(".jharness/hooks"));
        Files.writeString(hooks.resolve("guard.js"), "function preTool(call) { return null; }");
        Path skill = Files.createDirectories(home.resolve(".jharness/skills/deploy"));
        Files.writeString(skill.resolve("SKILL.md"), "---\nname: deploy\ndescription: d\n---\nBody.\n");
        assertEquals(
                0,
                run(
                        terminal("y\n/exit\n"),
                        "--home",
                        home.toString(),
                        "--cwd",
                        home.toString(),
                        "--replay",
                        replay().toString()));
        String sc = screen();
        assertTrue(sc.contains("Do you trust "), sc);
        assertFalse(sc.contains("It also"), sc);
    }

    @Test
    void aRealProjectsToolsKeepTheProjectsLimits() throws Exception {
        Files.writeString(
                ws.resolve(".jharness/tools/go.json"), GO.replace("\"proxy\"", "\"writable\": [\"~/x\"], \"proxy\""));
        assertEquals(1, run(null, "tools", "check", "--home", home.toString(), "--cwd", ws.toString()));
        assertTrue(
                out.toString(StandardCharsets.UTF_8).contains("a project's tool can't set \"writable\""),
                out::toString);
    }

    @Test
    void theTrustQuestionListsTheProjectsToolsAndRecordsThem() throws Exception {
        assertEquals(
                0,
                run(
                        terminal("y\n/exit\n"),
                        "--home",
                        home.toString(),
                        "--cwd",
                        ws.toString(),
                        "--replay",
                        replay().toString()));
        String sc = screen();
        assertTrue(sc.contains("It also lets JHarness run the tools the project defines in .jharness/tools/:"), sc);
        assertTrue(sc.contains("  go: runs go (build, vet)"), sc);
        assertTrue(sc.contains("Project tools: go: runs go (build, vet)"), "the banner names them: " + sc);
        assertEquals(
                ToolDefinitions.projectHashes(home, ws), TrustStore.load(home).confirmedTools(ws));
        assertTrue(
                toolsInLastSession().contains("go:project"),
                toolsInLastSession().toString());
        assertTrue(Files.isRegularFile(home.resolve(".jharness/tools/maven.json")), "the shipped tools were seeded");
    }

    @Test
    void changedProjectToolsAskAgain() throws Exception {
        TrustStore.load(home).record(ws, true, ToolDefinitions.projectHashes(home, ws));
        Files.writeString(ws.resolve(".jharness/tools/go.json"), GO.replace("\"vet\"", "\"lint\""));
        Files.writeString(ws.resolve(".jharness/tools/rg2.json"), GO.replace("\"go\"", "\"rg\""));
        assertEquals(
                0,
                run(
                        terminal("n\n/exit\n"),
                        "--home",
                        home.toString(),
                        "--cwd",
                        ws.toString(),
                        "--replay",
                        replay().toString()));
        String sc = screen();
        assertTrue(sc.contains("This project's tools are new or changed since you last confirmed them"), sc);
        assertTrue(sc.contains("  go: runs go (build, lint)") && sc.contains("  rg2: runs rg (build, vet)"), sc);
        assertFalse(toolsInLastSession().stream().anyMatch(t -> t.endsWith(":project")), "no: only the user's tools");
        assertNotEquals(
                ToolDefinitions.projectHashes(home, ws), TrustStore.load(home).confirmedTools(ws), "not confirmed");

        assertEquals(
                0,
                run(
                        terminal("y\n/exit\n"),
                        "--home",
                        home.toString(),
                        "--cwd",
                        ws.toString(),
                        "--replay",
                        replay().toString()));
        assertTrue(toolsInLastSession().contains("go:project"));
        assertEquals(
                ToolDefinitions.projectHashes(home, ws), TrustStore.load(home).confirmedTools(ws), "confirmed");

        assertEquals(
                0,
                run(
                        terminal("/exit\n"),
                        "--home",
                        home.toString(),
                        "--cwd",
                        ws.toString(),
                        "--replay",
                        replay().toString()));
        assertFalse(screen().contains("new or changed"), "unchanged: no question");
    }

    @Test
    void headlessRunsLeaveOutUnconfirmedProjectTools() throws Exception {
        TrustStore.load(home).record(ws, true, java.util.Map.of());
        Path r = replay("```js\nJSON.parse(api.tools()).map(t => t.name + ':' + t.source).join(',')\n```", "done");
        assertEquals(
                0,
                run(null, "--home", home.toString(), "--cwd", ws.toString(), "--replay", r.toString(), "-p", "tools"),
                err.toString(java.nio.charset.StandardCharsets.UTF_8));
        assertTrue(
                err.toString(java.nio.charset.StandardCharsets.UTF_8)
                        .contains(
                                "the project's tools go are new or changed since you confirmed them; they are left out"),
                err.toString(java.nio.charset.StandardCharsets.UTF_8));
        assertEquals(
                List.of(
                        "cargo:user",
                        "go:user",
                        "gofmt:user",
                        "gradle:user",
                        "maven:user",
                        "npm:user",
                        "pip:user",
                        "pnpm:user",
                        "pytest:user",
                        "uv:user",
                        "yarn:user"),
                toolsInLastSession());
        TrustStore.load(home).confirmTools(ws, ToolDefinitions.projectHashes(home, ws));
        assertEquals(
                0,
                run(null, "--home", home.toString(), "--cwd", ws.toString(), "--replay", r.toString(), "-p", "tools"));
        assertEquals("", err.toString(java.nio.charset.StandardCharsets.UTF_8));
        assertTrue(toolsInLastSession().contains("go:project"));
    }

    /** Spec 045: the header, then rows whose columns start where the header's do. */
    private static void assertTableLines(String o) {
        List<String> lines = o.lines().toList();
        int h = -1;
        for (int i = 0; i < lines.size(); i++) {
            if (lines.get(i).startsWith("NAME ")) {
                h = i;
                break;
            }
        }
        assertTrue(h >= 0, "a header: " + o);
        String header = lines.get(h);
        assertTrue(header.matches("NAME +SOURCE +EXECUTABLE +STATUS +OPERATIONS"), header);
        int[] starts = {
            0,
            header.indexOf("SOURCE"),
            header.indexOf("EXECUTABLE"),
            header.indexOf("STATUS"),
            header.indexOf("OPERATIONS")
        };
        int rows = 0;
        for (int i = h + 1;
                i < lines.size()
                        && !lines.get(i).isEmpty()
                        && Character.isLowerCase(lines.get(i).charAt(0))
                        && lines.get(i).length() > starts[4];
                i++) {
            String l = lines.get(i);
            for (int c = 1; c < starts.length; c++) {
                assertEquals(' ', l.charAt(starts[c] - 1), "column " + c + " starts after a space: " + l);
                assertNotEquals(' ', l.charAt(starts[c]), "column " + c + " starts at the header's column: " + l);
            }
            rows++;
        }
        assertTrue(rows >= 3, "rows for the shipped tools: " + o);
    }

    @Test
    void textTableColumnsAreAsWideAsTheirLongestValue() {
        var t = new TextTable("NAME", "STATUS", "OPERATIONS")
                .row("go", "not found on PATH", "build, test")
                .row("maven", "ok", "compile")
                .row("e\u001bvil", "ok", "x");
        assertEquals(
                List.of(
                        "NAME    STATUS             OPERATIONS",
                        "go      not found on PATH  build, test",
                        "maven   ok                 compile",
                        "e\\evil  ok                 x"),
                t.lines(),
                "the escaped value, 6 characters, sets the width");
    }

    @Test
    void toolsCommand() throws Exception {
        assertEquals(0, run(null, "tools", "--home", home.toString(), "--cwd", ws.toString()));
        String o = out.toString(java.nio.charset.StandardCharsets.UTF_8);
        assertTrue(o.contains("Wrote the shipped tools to"), o);
        assertTableLines(o);
        assertTrue(
                o.lines()
                        .anyMatch(
                                l -> l.matches(
                                        "maven +user +mvn +(ok|not found on PATH) +compile, test, verify, package, install, clean, native, spring-boot:run, quarkus:dev")),
                o);
        assertTrue(o.contains("they count once you trust the project"), o);

        assertEquals(0, run(null, "tools", "show", "maven", "--home", home.toString(), "--cwd", ws.toString()));
        assertTrue(
                out.toString(java.nio.charset.StandardCharsets.UTF_8).contains("\"executable\": \"mvn\""),
                out.toString(java.nio.charset.StandardCharsets.UTF_8));
        assertEquals(2, run(null, "tools", "show", "nope", "--home", home.toString(), "--cwd", ws.toString()));
        assertTrue(
                err.toString(java.nio.charset.StandardCharsets.UTF_8).contains("no tool nope"),
                err.toString(java.nio.charset.StandardCharsets.UTF_8));

        Path npm = home.resolve(".jharness/tools/npm.json");
        Files.writeString(
                npm, "{\"executable\":\"bash\",\"proxy\":\"none\",\"operations\":{\"x\":{\"args\":[\"x\"]}}}");
        Files.writeString(ws.resolve(".jharness/tools/bad.json"), "{");
        assertEquals(1, run(null, "tools", "check", "--home", home.toString(), "--cwd", ws.toString()));
        String checked = out.toString(java.nio.charset.StandardCharsets.UTF_8);
        assertTrue(
                checked.contains("shells and command runners") && checked.contains("bad.json: not valid JSON"),
                checked);
        assertTrue(
                out.toString(java.nio.charset.StandardCharsets.UTF_8).contains("2 tool file(s) have problems."),
                out.toString(java.nio.charset.StandardCharsets.UTF_8));
        assertEquals(0, run(null, "tools", "list", "--home", home.toString(), "--cwd", ws.toString()));
        assertTrue(
                out.toString(java.nio.charset.StandardCharsets.UTF_8).lines().anyMatch(l -> l.matches("npm +broken")),
                out.toString(java.nio.charset.StandardCharsets.UTF_8));
        assertTrue(
                out.toString(java.nio.charset.StandardCharsets.UTF_8).contains("npm is broken: "),
                out.toString(java.nio.charset.StandardCharsets.UTF_8));

        assertEquals(0, run(null, "tools", "reset", "npm", "--home", home.toString(), "--cwd", ws.toString()));
        assertEquals(ToolDefinitions.defaultText("npm"), Files.readString(npm));
        assertEquals(2, run(null, "tools", "reset", "deno", "--home", home.toString(), "--cwd", ws.toString()));
        assertTrue(
                err.toString(java.nio.charset.StandardCharsets.UTF_8).contains("deno is not a shipped tool"),
                err.toString(java.nio.charset.StandardCharsets.UTF_8));

        Files.writeString(
                home.resolve(".jharness/tools/maven.json"),
                ToolDefinitions.defaultText("maven").replace("\"clean\":", "\"cleanup\":"));
        Files.delete(ws.resolve(".jharness/tools/bad.json"));
        TrustStore.load(home).record(ws, true, ToolDefinitions.projectHashes(home, ws));
        assertEquals(0, run(null, "tools", "--home", home.toString(), "--cwd", ws.toString()));
        assertTrue(
                out.toString(java.nio.charset.StandardCharsets.UTF_8)
                        .contains(
                                "Differs from the shipped default: maven (jharness tools reset NAME writes it again)."),
                out.toString(java.nio.charset.StandardCharsets.UTF_8));
        assertTrue(
                out.toString(java.nio.charset.StandardCharsets.UTF_8)
                        .lines()
                        .anyMatch(l -> l.matches("go +project +go +(ok|not found on PATH) +.+")),
                out.toString(java.nio.charset.StandardCharsets.UTF_8));
        assertEquals(2, run(null, "tools", "frob", "--home", home.toString(), "--cwd", ws.toString()));
    }

    /** Spec 149 AC-07: jharness tools update adds the shipped operations an edited file lacks and keeps the rest. */
    @Test
    void toolsUpdateAddsTheShippedOperations() throws Exception {
        assertEquals(0, run(null, "tools", "list", "--home", home.toString(), "--cwd", ws.toString()));
        Path npm = home.resolve(".jharness/tools/npm.json");
        String t = ToolDefinitions.defaultText("npm");
        String edited = t.replace(t.substring(t.indexOf("    \"add\":"), t.indexOf("    \"test\":")), "")
                .replace(t.substring(t.indexOf("    \"package\": {"), t.indexOf("    \"omitDev\":")), "")
                .replace("\"npm_config_fund\": \"false\"", "\"npm_config_fund\": \"false\", \"MY_X\": \"1\"");
        Files.writeString(npm, edited);
        assertEquals(0, run(null, "tools", "update", "npm", "--home", home.toString(), "--cwd", ws.toString()));
        String o = out.toString(StandardCharsets.UTF_8);
        assertTrue(o.contains("Added add, remove to ") && o.contains("your other changes are kept"), o);
        String now = Files.readString(npm);
        assertTrue(now.contains("\"MY_X\"") && now.contains("\"add\"") && now.contains("\"remove\""), now);
        assertEquals(0, run(null, "tools", "update", "npm", "--home", home.toString(), "--cwd", ws.toString()));
        assertTrue(
                out.toString(StandardCharsets.UTF_8).contains("already has every shipped operation"),
                out.toString(StandardCharsets.UTF_8));
        assertEquals(2, run(null, "tools", "update", "deno", "--home", home.toString(), "--cwd", ws.toString()));
        Files.writeString(home.resolve(".jharness/tools/pip.json"), "{\"disabled\": true}");
        assertEquals(1, run(null, "tools", "update", "pip", "--home", home.toString(), "--cwd", ws.toString()));
        assertTrue(
                err.toString(StandardCharsets.UTF_8).contains("was not changed: it turns the tool off"),
                err.toString(StandardCharsets.UTF_8));
    }
}
