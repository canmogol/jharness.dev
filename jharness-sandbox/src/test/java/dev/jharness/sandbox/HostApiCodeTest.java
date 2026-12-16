package dev.jharness.sandbox;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.fasterxml.jackson.databind.JsonNode;

import dev.jharness.config.LanguageServerSettings;
import dev.jharness.config.Settings;
import dev.jharness.events.Event;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.lsp.LanguageServers;
import dev.jharness.process.Executables;
import dev.jharness.security.Decision;
import dev.jharness.security.FilePolicy;
import dev.jharness.security.Operation;
import dev.jharness.security.PermissionGate;

/**
 * Spec 180 (D-229): {@code api.code} through the host against the fake language server: an applied edit asks one write
 * question with its diff, goes through checkpoints and {@code file.changed}, and {@code /undo} brings the files back; a
 * server's edit onto a denied file, {@code .jharness/} or outside is refused whole; a command asks as a build and its
 * {@code applyEdit} asks again; a denied question changes nothing.
 */
class HostApiCodeTest {

    /** The fake server of the lsp module's tests. */
    static final Path FAKE = Path.of("..", "jharness-lsp", "src", "test", "resources", "fake_lsp_server.py");

    @TempDir
    Path tmp;
    Fixture fx;
    LanguageServers lsp;
    Checkpoints checkpoints;
    Path extra;
    final List<Operation> asked = new CopyOnWriteArrayList<>();
    volatile String deny = "";

    @AfterEach
    void tearDown() {
        if (lsp != null) {
            lsp.close();
        }
    }

    private HostApi api(String... args) throws Exception {
        assumeTrue(Executables.resolve("python3", Path.of("/nonexistent")).isPresent(), "needs python3");
        fx = new Fixture(tmp);
        Path root = fx.ws.root();
        Path script = root.resolve("fake_lsp_server.py");
        Files.copy(FAKE, script);
        extra = root.resolve("extra.json");
        Files.writeString(extra, "[]");
        StringBuilder a = new StringBuilder("\"-I\", \"" + script + "\", \"--extra\", \"" + extra + "\"");
        for (String x : args) {
            a.append(", \"").append(x).append('"');
        }
        LanguageServerSettings s = Settings.parse("{\"languageServers\": {\"fake\": {\"command\": \"python3\", \"args\": [" + a
                + "], \"files\": [\"*.fake\"], \"settle\": \"200ms\", \"wait\": \"10s\"}}}", "test").languageServers();
        assumeTrue(fx.runner.sandbox().available(), "needs the OS sandbox");
        lsp = new LanguageServers(s, fx.runner, root, Files.createDirectories(tmp.resolve("home")), true, fx.bus, () -> Origin.main(1));
        checkpoints = new Checkpoints(tmp.resolve("home/checkpoints/s-test"), fx.bus, () -> Origin.main(1));
        PermissionGate gate = new PermissionGate() {
            @Override
            public Decision decide(Operation op) {
                asked.add(op);
                return !deny.isEmpty() && op.kind().wire().equals(deny) ? Decision.deny("test denies " + deny) : Decision.allow("test");
            }

            @Override
            public Decision precheck(Operation op) {
                return null;
            }
        };
        FilePolicy files = new FilePolicy(fx.ws, List.of(), List.of());
        ApiServices services = new ApiServices(files, gate, fx.bus, () -> Origin.main(1), fx.search, fx.git, checkpoints).withCode(lsp.code());
        return new HostApi(services, new RunClock());
    }

    private static JsonNode value(String out) {
        JsonNode r = Json.parse(out);
        assertTrue(r.has("value"), out);
        return Json.parse(r.get("value").asText());
    }

    private static String error(String out) {
        JsonNode r = Json.parse(out);
        assertTrue(r.has("error"), out);
        return r.get("error").asText();
    }

    private List<Event> of(String type) {
        return fx.events.stream().filter(e -> e.type().equals(type)).toList();
    }

    private Path write(String rel, String text) throws Exception {
        Path p = fx.ws.root().resolve(rel);
        Files.createDirectories(p.getParent());
        Files.writeString(p, text);
        return p;
    }

    /** AC-01, AC-04: a rename across files asks once with the diff, writes both, emits file.changed, and /undo restores them. */
    @Test
    void aRenameIsOneQuestionAndUndoBringsItBack() throws Exception {
        HostApi api = api();
        Path a = write("src/a.fake", "def foo\nfoo()\n");
        Path b = write("src/b.fake", "foo()\n");
        JsonNode r = value(api.code("{\"op\": \"rename\", \"path\": \"src/a.fake\", \"line\": 1, \"column\": 5, \"newName\": \"bar\"}"));
        assertEquals("rename", r.get("op").asText());
        assertEquals("fake", r.get("server").asText());
        assertEquals("rename foo to bar", r.get("title").asText());
        assertEquals(3, r.get("edits").asInt());
        assertEquals("src/a.fake", r.get("files").get(0).get("path").asText());
        assertEquals("def bar\nbar()\n", Files.readString(a));
        assertEquals("bar()\n", Files.readString(b));

        List<Operation> writes = asked.stream().filter(o -> o.kind() == Operation.Kind.WRITE).toList();
        assertEquals(1, writes.size(), "one question for the whole edit");
        Operation q = writes.getFirst();
        assertEquals("code", q.api());
        assertTrue(q.summary().startsWith("rename foo to bar by fake: 2 files, 3 edits (src/a.fake, src/b.fake)"), q.summary());
        assertEquals("[\"src/a.fake\",\"src/b.fake\"]", Json.write(q.detail().get("paths")));
        assertFalse(q.detail().has("path"), "a multi-file edit saves no single-path rule");
        assertTrue(q.detail().get("diff").asText().contains("+def bar"), q.detail().toString());

        assertEquals(List.of("src/a.fake", "src/b.fake"), of("file.changed").stream().map(e -> e.body().get("path").asText()).toList());
        Event applied = of("code.applied").getFirst();
        assertEquals(2, applied.body().get("files").asInt());
        assertEquals(3, applied.body().get("edits").asInt());
        assertTrue(of("api.call").stream().anyMatch(e -> e.body().get("api").asText().equals("code") && e.body().get("status").asText().equals("ok")));

        // The server got the new text: a second rename of the new name works and isn't stale.
        value(api.code("{\"op\": \"rename\", \"path\": \"src/a.fake\", \"symbol\": \"bar\", \"newName\": \"baz\"}"));
        assertEquals("baz()\n", Files.readString(b));

        Checkpoints.Restore undo = checkpoints.restore(0, false);
        assertTrue(undo.done(), undo.message());
        assertEquals("def foo\nfoo()\n", Files.readString(a));
        assertEquals("foo()\n", Files.readString(b));
    }

    /** AC-02: an edit that touches a denied file, .jharness/ or a file outside is refused whole, and nothing changes. */
    @Test
    void anEditOntoADeniedOrHiddenFileIsRefusedWhole() throws Exception {
        HostApi api = api();
        Path a = write("a.fake", "foo\n");
        write(".env", "SECRET=1\n");
        String edit = "{\"textDocument\": {\"uri\": \"{root}/%s\", \"version\": null}, \"edits\": [{\"range\": {\"start\": {\"line\": 0, \"character\": 0},"
                + " \"end\": {\"line\": 0, \"character\": 0}}, \"newText\": \"x\"}]}";
        for (String target : List.of(".env", ".git/config", ".jharness/settings.json")) {
            if (!target.equals(".env")) {
                write(target, "{}\n");
            }
            Files.writeString(extra, "[" + edit.replace("%s", target).replace("{root}/", "{root}") + "]");
            String err = error(api.code("{\"op\": \"rename\", \"path\": \"a.fake\", \"line\": 1, \"column\": 1, \"newName\": \"bar\"}"));
            assertTrue(err.startsWith("refused the language server's edit: "), err);
            assertTrue(err.contains("deny list") || err.contains("JHarness project configuration"), target + ": " + err);
        }
        Files.writeString(extra, "[{\"kind\": \"create\", \"uri\": \"file://" + tmp.resolve("evil.fake") + "\"}]");
        assertTrue(error(api.code("{\"op\": \"rename\", \"path\": \"a.fake\", \"line\": 1, \"column\": 1, \"newName\": \"bar\"}")).contains("outside the workspace"));
        assertEquals("foo\n", Files.readString(a));
        assertEquals("SECRET=1\n", Files.readString(fx.ws.root().resolve(".env")));
        assertFalse(Files.exists(tmp.resolve("evil.fake")));
        assertTrue(asked.stream().noneMatch(o -> o.kind() == Operation.Kind.WRITE), "a refused edit asks nothing");
        assertTrue(of("file.changed").isEmpty());
        assertEquals(4, of("code.refused").size());
        assertEquals("edit", of("code.refused").getFirst().body().get("via").asText());
    }

    /** AC-04: a denied question writes nothing; a file that changed while the question waited is refused, nothing written. */
    @Test
    void aDeniedQuestionOrAChangeWhileAskingWritesNothing() throws Exception {
        HostApi api = api();
        Path a = write("a.fake", "foo\n");
        deny = "write";
        assertTrue(error(api.code("{\"op\": \"rename\", \"path\": \"a.fake\", \"line\": 1, \"column\": 1, \"newName\": \"bar\"}"))
                .startsWith("permission denied: test denies write"));
        assertEquals("foo\n", Files.readString(a));
        deny = "";
        // The user edits the file while the question is open.
        Path b = write("b.fake", "foo\n");
        HostApi racing = racing(b);
        String err = error(racing.code("{\"op\": \"rename\", \"path\": \"a.fake\", \"line\": 1, \"column\": 1, \"newName\": \"bar\"}"));
        assertTrue(err.contains("changed while the edit waited"), err);
        assertEquals("foo\n", Files.readString(a));
        assertEquals("foo changed\n", Files.readString(b));
        assertTrue(of("file.changed").isEmpty());
    }

    /** A host whose gate changes {@code b} on disk while it decides, as a user editing while the question is open. */
    private HostApi racing(Path b) {
        PermissionGate gate = new PermissionGate() {
            @Override
            public Decision decide(Operation op) {
                try {
                    Files.writeString(b, "foo changed\n");
                } catch (java.io.IOException e) {
                    throw new java.io.UncheckedIOException(e);
                }
                return Decision.allow("test");
            }

            @Override
            public Decision precheck(Operation op) {
                return null;
            }
        };
        return new HostApi(new ApiServices(new FilePolicy(fx.ws, List.of(), List.of()), gate, fx.bus, () -> Origin.main(1), fx.search, fx.git,
                checkpoints).withCode(lsp.code()), new RunClock());
    }

    /** AC-01, AC-05: actions list with ids; a command asks as a build, its applyEdit asks as a write and is applied. */
    @Test
    void actionsAndACommandWithItsApplyEdit() throws Exception {
        HostApi api = api();
        write("q.fake", "an ERROR here\n");
        // The server opens the file and publishes its diagnostics, as after the agent's own edit.
        lsp.beginStep("main");
        fx.bus.publish(Origin.main(1), "file.changed", Json.object().put("path", "q.fake").put("diff", ""));
        lsp.afterStep(Origin.main(1), 1, () -> false);
        fx.events.clear();
        JsonNode list = value(api.code("{\"op\": \"actions\", \"path\": \"q.fake\", \"line\": 1}"));
        assertEquals("1:4: error: found ERROR …", list.get("diagnostics").get(0).asText());
        String fix = id(list, "Replace ERROR with FIXED");
        String byCommand = id(list, "Fix by command");
        JsonNode r = value(api.code("{\"op\": \"apply\", \"id\": \"" + fix + "\"}"));
        assertEquals("an FIXED here\n", Files.readString(fx.ws.root().resolve("q.fake")));
        assertEquals("q.fake", r.get("files").get(0).get("path").asText());
        Operation one = asked.stream().filter(o -> o.kind() == Operation.Kind.WRITE).findFirst().orElseThrow();
        assertEquals("q.fake", one.detail().get("path").asText(), "a one-file edit is decided like editFile");

        // The command's id was listed before the fix: its file changed since, so it is stale.
        assertTrue(error(api.code("{\"op\": \"apply\", \"id\": \"" + byCommand + "\"}")).contains("stale"));
        Files.writeString(fx.ws.root().resolve("q.fake"), "an ERROR here\n");
        list = value(api.code("{\"op\": \"actions\", \"path\": \"q.fake\", \"line\": 1}"));
        asked.clear();
        fx.events.clear();
        JsonNode c = value(api.code("{\"op\": \"apply\", \"id\": \"" + id(list, "Fix by command") + "\"}"));
        assertEquals("fake.fix", c.get("command").get("name").asText());
        assertEquals(1, c.get("command").get("edits").asInt());
        assertEquals("an FIXED here\n", Files.readString(fx.ws.root().resolve("q.fake")));
        assertEquals(List.of(Operation.Kind.BUILD, Operation.Kind.WRITE), asked.stream().map(Operation::kind).toList());
        assertEquals("lsp fake fake.fix", asked.getFirst().detail().get("op").asText(), "a saved build rule can allow one command");
        assertTrue(asked.get(1).summary().startsWith("apply fake's edit from its command fake.fix: 1 file"), asked.get(1).summary());
        Event cmd = of("code.command").getFirst();
        assertEquals("ok", cmd.body().get("outcome").asText());
        assertEquals(1, cmd.body().get("applyEdits").asInt());
        assertEquals(1, of("file.changed").size());
    }

    /** AC-05: a command's applyEdit outside the workspace is refused and answered applied: false; a denied build runs nothing. */
    @Test
    void aHostileCommandsEditIsRefused() throws Exception {
        HostApi api = api();
        write("q.fake", "fine\n");
        Files.writeString(extra, "[{\"kind\": \"create\", \"uri\": \"file://" + tmp.resolve("evil.fake") + "\"}]");
        String hostile = id(value(api.code("{\"op\": \"actions\", \"path\": \"q.fake\", \"line\": 1}")), "Hostile command");
        JsonNode r = value(api.code("{\"op\": \"apply\", \"id\": \"" + hostile + "\"}"));
        assertEquals(0, r.get("command").get("edits").asInt());
        assertFalse(Files.exists(tmp.resolve("evil.fake")));
        Event refused = of("code.refused").getFirst();
        assertEquals("applyEdit", refused.body().get("via").asText());
        assertTrue(refused.body().get("reason").asText().contains("outside the workspace"));

        deny = "build";
        String again = id(value(api.code("{\"op\": \"actions\", \"path\": \"q.fake\", \"line\": 1}")), "Hostile command");
        int before = of("code.command").size();
        assertTrue(error(api.code("{\"op\": \"apply\", \"id\": \"" + again + "\"}")).startsWith("permission denied: test denies build"));
        assertEquals(before, of("code.command").size(), "a denied command doesn't run");
    }

    /** AC-06: bad requests and a file no server checks fail before the gate, naming the cause. */
    @Test
    void badRequestsFail() throws Exception {
        HostApi api = api();
        write("a.txt", "x\n");
        assertTrue(error(api.code("{\"op\": \"format\"}")).contains("needs op"));
        assertTrue(error(api.code("{\"op\": \"rename\", \"path\": \"a.txt\", \"line\": 1, \"column\": 1, \"newName\": \"y\", \"x\": 1}"))
                .contains("does not take \"x\""));
        assertTrue(error(api.code("{\"op\": \"rename\", \"path\": \"a.txt\", \"line\": 0, \"column\": 1, \"newName\": \"y\"}")).contains("from 1"));
        assertTrue(error(api.code("{\"op\": \"rename\", \"path\": \"a.txt\", \"line\": 1, \"column\": 1, \"newName\": \"y\"}"))
                .contains("no language server checks a.txt"));
        assertTrue(error(api.code("{\"op\": \"rename\", \"path\": \"../x.fake\", \"line\": 1, \"column\": 1, \"newName\": \"y\"}")).contains("outside"));
        assertTrue(error(api.code("{\"op\": \"organizeImports\", \"path\": \".env\"}")).contains("deny list"));
        assertTrue(error(api.code("{\"op\": \"apply\", \"id\": \"a99\"}")).contains("no code action a99"));
        assertTrue(asked.isEmpty(), "nothing reached the gate");
        HostApi none = new HostApi(new ApiServices(FilePolicy.workspaceOnly(fx.ws), op -> Decision.allow("t"), fx.bus, () -> Origin.main(1), fx.search,
                fx.git), new RunClock());
        assertTrue(error(none.code("{\"op\": \"organizeImports\", \"path\": \"a.txt\"}")).contains("isn't available here"));
    }

    private static String id(JsonNode list, String title) {
        for (JsonNode a : list.get("actions")) {
            if (a.get("title").asText().equals(title)) {
                return a.get("id").asText();
            }
        }
        throw new AssertionError("no action " + title + " in " + list);
    }
}
