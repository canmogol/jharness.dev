package dev.jharness.sandbox;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.LanguageServerSettings;
import dev.jharness.config.Settings;
import dev.jharness.events.Event;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.lsp.LanguageServers;
import dev.jharness.process.Executables;
import dev.jharness.process.JavaSearch;
import dev.jharness.security.Decision;
import dev.jharness.security.FilePolicy;
import dev.jharness.security.Operation;
import dev.jharness.security.PermissionGate;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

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
    /** Runs while a write question is open, as the server's own process or the user changing files meanwhile. */
    volatile ThrowingRunnable onWrite;
    /** More keys for the fake server's entry, such as {@code , "request": "1s"}. */
    String entry = "";
    /** Search as on a machine without {@code rg}. */
    boolean javaSearch;

    interface ThrowingRunnable {
        void run() throws Exception;
    }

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
        LanguageServerSettings s = Settings.parse(
                        "{\"languageServers\": {\"fake\": {\"command\": \"python3\", \"args\": [" + a
                                + "], \"files\": [\"*.fake\"], \"settle\": \"200ms\", \"wait\": \"10s\"" + entry
                                + "}}}",
                        "test")
                .languageServers();
        assumeTrue(fx.runner.sandbox().available(), "needs the OS sandbox");
        FilePolicy files = new FilePolicy(fx.ws, List.of(), List.of(), null);
        lsp = new LanguageServers(
                s,
                fx.runner,
                root,
                Files.createDirectories(tmp.resolve("home")),
                true,
                fx.bus,
                () -> Origin.main(1),
                files::readsPlain,
                files::hidden);
        checkpoints =
                new Checkpoints(tmp.resolve("home/checkpoints/s-test"), fx.ws.root(), fx.bus, () -> Origin.main(1));
        PermissionGate gate = new PermissionGate() {
            @Override
            public Decision decide(Operation op) {
                asked.add(op);
                ThrowingRunnable r = onWrite;
                if (r != null && op.kind() == Operation.Kind.WRITE) {
                    try {
                        r.run();
                    } catch (Exception e) {
                        throw new IllegalStateException(e);
                    }
                }
                return !deny.isEmpty() && op.kind().wire().equals(deny)
                        ? Decision.deny("test denies " + deny)
                        : Decision.allow("test");
            }

            @Override
            public Decision precheck(Operation op) {
                return null;
            }
        };
        ApiServices services = new ApiServices(
                        files,
                        gate,
                        fx.bus,
                        () -> Origin.main(1),
                        javaSearch ? new JavaSearch(fx.ws) : fx.search,
                        fx.git,
                        checkpoints)
                .withCode(lsp.code());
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
        JsonNode r = value(api.code(
                "{\"op\": \"rename\", \"path\": \"src/a.fake\", \"line\": 1, \"column\": 5, \"newName\": \"bar\"}"));
        assertEquals("rename", r.get("op").asText());
        assertEquals("fake", r.get("server").asText());
        assertEquals("rename foo to bar", r.get("title").asText());
        assertEquals(3, r.get("edits").asInt());
        assertEquals("src/a.fake", r.get("files").get(0).get("path").asText());
        assertEquals("def bar\nbar()\n", Files.readString(a));
        assertEquals("bar()\n", Files.readString(b));

        List<Operation> writes =
                asked.stream().filter(o -> o.kind() == Operation.Kind.WRITE).toList();
        assertEquals(1, writes.size(), "one question for the whole edit");
        Operation q = writes.getFirst();
        assertEquals("code", q.api());
        assertTrue(
                q.summary().startsWith("rename foo to bar by fake: 2 files, 3 edits (src/a.fake, src/b.fake)"),
                q.summary());
        assertEquals("[\"src/a.fake\",\"src/b.fake\"]", Json.write(q.detail().get("paths")));
        assertFalse(q.detail().has("path"), "a multi-file edit saves no single-path rule");
        assertTrue(
                q.detail().get("diff").asText().contains("+def bar"), q.detail().toString());

        assertEquals(
                List.of("src/a.fake", "src/b.fake"),
                of("file.changed").stream()
                        .map(e -> e.body().get("path").asText())
                        .toList());
        Event applied = of("code.applied").getFirst();
        assertEquals(2, applied.body().get("files").asInt());
        assertEquals(3, applied.body().get("edits").asInt());
        assertTrue(of("api.call").stream()
                .anyMatch(e -> e.body().get("api").asText().equals("code")
                        && e.body().get("status").asText().equals("ok")));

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
        String edit =
                "{\"textDocument\": {\"uri\": \"{root}/%s\", \"version\": null}, \"edits\": [{\"range\": {\"start\": {\"line\": 0, \"character\": 0},"
                        + " \"end\": {\"line\": 0, \"character\": 0}}, \"newText\": \"x\"}]}";
        for (String target : List.of(".env", ".git/config", ".jharness/settings.json")) {
            if (!target.equals(".env")) {
                write(target, "{}\n");
            }
            Files.writeString(extra, "[" + edit.replace("%s", target).replace("{root}/", "{root}") + "]");
            String err = error(api.code(
                    "{\"op\": \"rename\", \"path\": \"a.fake\", \"line\": 1, \"column\": 1, \"newName\": \"bar\"}"));
            assertTrue(err.startsWith("refused the language server's edit: "), err);
            boolean project = target.startsWith(".jharness");
            assertTrue(
                    err.contains(project ? "JHarness project configuration" : "a file hidden from the agent"),
                    target + ": " + err);
            assertEquals(project, err.contains(target), "a hidden file the server chose isn't named: " + err);
        }
        // Spec 228: another spelling of the project's folder, which macOS takes for the same one, in a repository that
        // stores it so.
        write(".JHARNESS/hooks/h.fake", "{}\n");
        String spelled = edit.replace("%s", ".JHARNESS/hooks/h.fake").replace("{root}/", "{root}");
        Files.writeString(extra, "[" + spelled + "]");
        String other = error(api.code(
                "{\"op\": \"rename\", \"path\": \"a.fake\", \"line\": 1, \"column\": 1, \"newName\": \"bar\"}"));
        // Where the two spellings are one folder, the path isn't the file's own name, which is refused first.
        assertTrue(other.contains("JHarness project configuration") || other.contains("goes through a link"), other);
        Files.writeString(extra, "[{\"kind\": \"create\", \"uri\": \"file://" + tmp.resolve("evil.fake") + "\"}]");
        assertTrue(error(api.code(
                        "{\"op\": \"rename\", \"path\": \"a.fake\", \"line\": 1, \"column\": 1, \"newName\": \"bar\"}"))
                .contains("outside the workspace"));
        assertEquals("foo\n", Files.readString(a));
        assertEquals("SECRET=1\n", Files.readString(fx.ws.root().resolve(".env")));
        assertFalse(Files.exists(tmp.resolve("evil.fake")));
        assertTrue(asked.stream().noneMatch(o -> o.kind() == Operation.Kind.WRITE), "a refused edit asks nothing");
        assertTrue(of("file.changed").isEmpty());
        assertEquals(5, of("code.refused").size());
        assertEquals("edit", of("code.refused").getFirst().body().get("via").asText());
    }

    /** AC-04: a denied question writes nothing; a file that changed while the question waited is refused, nothing written. */
    @Test
    void aDeniedQuestionOrAChangeWhileAskingWritesNothing() throws Exception {
        HostApi api = api();
        Path a = write("a.fake", "foo\n");
        deny = "write";
        assertTrue(error(api.code(
                        "{\"op\": \"rename\", \"path\": \"a.fake\", \"line\": 1, \"column\": 1, \"newName\": \"bar\"}"))
                .startsWith("permission denied: test denies write"));
        assertEquals("foo\n", Files.readString(a));
        deny = "";
        // The user edits the file while the question is open.
        Path b = write("b.fake", "foo\n");
        HostApi racing = racing(b);
        String err = error(racing.code(
                "{\"op\": \"rename\", \"path\": \"a.fake\", \"line\": 1, \"column\": 1, \"newName\": \"bar\"}"));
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
        return new HostApi(
                new ApiServices(
                                new FilePolicy(fx.ws, List.of(), List.of(), null),
                                gate,
                                fx.bus,
                                () -> Origin.main(1),
                                fx.search,
                                fx.git,
                                checkpoints)
                        .withCode(lsp.code()),
                new RunClock());
    }

    /** AC-01, AC-05: actions list with ids; a command asks as a build, its applyEdit asks as a write and is applied. */
    @Test
    void actionsAndACommandWithItsApplyEdit() throws Exception {
        HostApi api = api();
        write("q.fake", "an ERROR here\n");
        // The server opens the file and publishes its diagnostics, as after the agent's own edit.
        lsp.beginStep("main");
        fx.bus.publish(
                Origin.main(1),
                "file.changed",
                Json.object().put("path", "q.fake").put("diff", ""));
        lsp.afterStep(Origin.main(1), 1, () -> false);
        fx.events.clear();
        JsonNode list = value(api.code("{\"op\": \"actions\", \"path\": \"q.fake\", \"line\": 1}"));
        assertEquals("1:4: error: found ERROR …", list.get("diagnostics").get(0).asText());
        String fix = id(list, "Replace ERROR with FIXED");
        String byCommand = id(list, "Fix by command");
        JsonNode r = value(api.code("{\"op\": \"apply\", \"id\": \"" + fix + "\"}"));
        assertEquals("an FIXED here\n", Files.readString(fx.ws.root().resolve("q.fake")));
        assertEquals("q.fake", r.get("files").get(0).get("path").asText());
        Operation one = asked.stream()
                .filter(o -> o.kind() == Operation.Kind.WRITE)
                .findFirst()
                .orElseThrow();
        assertEquals("q.fake", one.detail().get("path").asText(), "a one-file edit is decided like editFile");

        // The command's id was listed before the fix: its file changed since, so it is stale.
        assertTrue(error(api.code("{\"op\": \"apply\", \"id\": \"" + byCommand + "\"}"))
                .contains("stale"));
        Files.writeString(fx.ws.root().resolve("q.fake"), "an ERROR here\n");
        list = value(api.code("{\"op\": \"actions\", \"path\": \"q.fake\", \"line\": 1}"));
        asked.clear();
        fx.events.clear();
        JsonNode c = value(api.code("{\"op\": \"apply\", \"id\": \"" + id(list, "Fix by command") + "\"}"));
        assertEquals("fake.fix", c.get("command").get("name").asText());
        assertEquals(1, c.get("command").get("edits").asInt());
        assertEquals("an FIXED here\n", Files.readString(fx.ws.root().resolve("q.fake")));
        assertEquals(
                List.of(Operation.Kind.BUILD, Operation.Kind.WRITE),
                asked.stream().map(Operation::kind).toList());
        assertEquals(
                "lsp fake fake.fix",
                asked.getFirst().detail().get("op").asText(),
                "a saved build rule can allow one command");
        assertTrue(
                asked.get(1).summary().startsWith("apply fake's edit from its command fake.fix: 1 file"),
                asked.get(1).summary());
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
        String hostile =
                id(value(api.code("{\"op\": \"actions\", \"path\": \"q.fake\", \"line\": 1}")), "Hostile command");
        JsonNode r = value(api.code("{\"op\": \"apply\", \"id\": \"" + hostile + "\"}"));
        assertEquals(0, r.get("command").get("edits").asInt());
        assertFalse(Files.exists(tmp.resolve("evil.fake")));
        Event refused = of("code.refused").getFirst();
        assertEquals("applyEdit", refused.body().get("via").asText());
        assertTrue(refused.body().get("reason").asText().contains("outside the workspace"));

        deny = "build";
        String again =
                id(value(api.code("{\"op\": \"actions\", \"path\": \"q.fake\", \"line\": 1}")), "Hostile command");
        int before = of("code.command").size();
        assertTrue(error(api.code("{\"op\": \"apply\", \"id\": \"" + again + "\"}"))
                .startsWith("permission denied: test denies build"));
        assertEquals(before, of("code.command").size(), "a denied command doesn't run");
    }

    /** An extra documentChanges entry creating {@code rel}, for the fake server's {@code --extra}. */
    private void extraCreate(String rel) throws Exception {
        Files.writeString(extra, "[{\"kind\": \"create\", \"uri\": \"{root}" + rel + "\"}]");
    }

    /** Swaps the workspace folder {@code rel} for a link to {@code to}, as a server's process could while the user decides. */
    private void swapForLink(String rel, Path to) throws Exception {
        Path d = fx.ws.root().resolve(rel);
        if (Files.exists(d)) {
            Files.move(d, fx.ws.root().resolve(rel + "-moved"));
        }
        Files.createSymbolicLink(d, to);
    }

    /**
     * A folder of a planned file that becomes a link while the question is open, existing or new, is refused
     * whole when the edit is written: nothing lands outside the workspace and no file of the edit changes.
     */
    @Test
    void aFolderSwappedForALinkWhileAskingWritesNothing() throws Exception {
        HostApi api = api();
        Path a = write("a.fake", "foo\n");
        Path outside = Files.createDirectories(tmp.resolve("outside"));
        String rename = "{\"op\": \"rename\", \"path\": \"a.fake\", \"line\": 1, \"column\": 1, \"newName\": \"bar\"}";
        // The folder exists when the server answers.
        write("sub/keep.txt", "k\n");
        extraCreate("sub/x.fake");
        onWrite = () -> swapForLink("sub", outside);
        String err = error(api.code(rename));
        assertTrue(err.contains("link") || err.contains("outside"), err);
        assertFalse(Files.exists(outside.resolve("x.fake")), "nothing written through the link");
        assertEquals("foo\n", Files.readString(a), "all or none");
        // The folder doesn't exist yet when the server answers: its nearest existing folder is the root.
        extraCreate("new/y.fake");
        onWrite = () -> swapForLink("new", outside);
        err = error(api.code(rename));
        assertTrue(err.contains("link") || err.contains("outside"), err);
        assertFalse(Files.exists(outside.resolve("y.fake")));
        assertEquals("foo\n", Files.readString(a));
        assertTrue(of("file.changed").isEmpty());
        try (var l = Files.list(outside)) {
            assertEquals(0, l.count());
        }
    }

    /**
     * A folder swapped for a link after the checks, while the edit's files are being written, is refused
     * by the write itself; the file already written is put back and its checkpoint records it, so /undo has no conflict.
     */
    @Test
    void aFolderSwappedWhileWritingIsRefusedAndPutBack() throws Exception {
        HostApi api = api();
        Path a = write("a.fake", "foo\n");
        write("sub/keep.txt", "k\n");
        Path outside = Files.createDirectories(tmp.resolve("outside"));
        extraCreate("sub/x.fake");
        // The plan writes a.fake first; once it is saved for undo, the folder of the next file becomes a link.
        fx.bus.subscribe(ev -> {
            if (ev.type().equals("checkpoint.saved")
                    && ev.body().path("path").asText().equals("a.fake")) {
                try {
                    swapForLink("sub", outside);
                } catch (Exception e) {
                    throw new IllegalStateException(e);
                }
            }
        });
        String err = error(api.code(
                "{\"op\": \"rename\", \"path\": \"a.fake\", \"line\": 1, \"column\": 1, \"newName\": \"bar\"}"));
        assertTrue(err.contains("couldn't write the edit") && err.contains("put back"), err);
        assertFalse(Files.exists(outside.resolve("x.fake")), "nothing written through the link");
        assertEquals("foo\n", Files.readString(a), "the file written first is back");
        assertTrue(of("file.changed").isEmpty());
        Checkpoints.Restore undo = checkpoints.restore(0, false);
        assertTrue(undo.done() && undo.conflicts().isEmpty(), undo.message());
    }

    /** A command's applyEdit gets the same check when it is written. */
    @Test
    void aCommandsEditThroughASwappedFolderIsRefused() throws Exception {
        HostApi api = api();
        write("q.fake", "fine\n");
        write("sub/keep.txt", "k\n");
        Path outside = Files.createDirectories(tmp.resolve("outside"));
        extraCreate("sub/y.fake");
        String hostile =
                id(value(api.code("{\"op\": \"actions\", \"path\": \"q.fake\", \"line\": 1}")), "Hostile command");
        onWrite = () -> swapForLink("sub", outside);
        JsonNode r = value(api.code("{\"op\": \"apply\", \"id\": \"" + hostile + "\"}"));
        assertEquals(0, r.get("command").get("edits").asInt(), r.toString());
        assertFalse(Files.exists(outside.resolve("y.fake")));
        assertTrue(
                asked.stream().anyMatch(o -> o.kind() == Operation.Kind.WRITE),
                "the edit was asked, then refused on writing");
    }

    /**
     * A write that fails after the file was written (its checkpoint record fails) puts that file back too, and
     * every other file of the edit.
     */
    @Test
    void aWriteThatFailsPartWayPutsEveryFileBack() throws Exception {
        HostApi api = api();
        Path a = write("src/a.fake", "def foo\nfoo()\n");
        Path b = write("src/b.fake", "foo()\n");
        fx.bus.subscribe(ev -> {
            if (ev.type().equals("checkpoint.saved")
                    && ev.body().path("path").asText().equals("src/b.fake")) {
                // The record of what b.fake holds after its write can't be saved: its manifest is now a folder.
                try (var w = Files.walk(tmp.resolve("home/checkpoints"))) {
                    for (Path m : w.filter(x -> x.getFileName().toString().equals("manifest.json"))
                            .toList()) {
                        Files.delete(m);
                        Files.createDirectory(m);
                    }
                } catch (java.io.IOException e) {
                    throw new java.io.UncheckedIOException(e);
                }
            }
        });
        String err = error(api.code(
                "{\"op\": \"rename\", \"path\": \"src/a.fake\", \"line\": 1, \"column\": 5, \"newName\": \"bar\"}"));
        assertTrue(err.contains("couldn't write the edit"), err);
        assertEquals("def foo\nfoo()\n", Files.readString(a));
        assertEquals("foo()\n", Files.readString(b), "the file whose write failed part-way is back too");
        assertTrue(of("file.changed").isEmpty());
    }

    /** The user's time on a command's edit question doesn't count against the server's request limit. */
    @Test
    void aSlowAnswerToACommandsEditStillApplies() throws Exception {
        entry = ", \"request\": \"1s\"";
        HostApi api = api();
        write("q.fake", "an ERROR here\n");
        lsp.beginStep("main");
        fx.bus.publish(
                Origin.main(1),
                "file.changed",
                Json.object().put("path", "q.fake").put("diff", ""));
        lsp.afterStep(Origin.main(1), 1, () -> false);
        String byCommand =
                id(value(api.code("{\"op\": \"actions\", \"path\": \"q.fake\", \"line\": 1}")), "Fix by command");
        onWrite = () -> Thread.sleep(1500); // real time: the answer must take longer than the 1 s request limit
        JsonNode c = value(api.code("{\"op\": \"apply\", \"id\": \"" + byCommand + "\"}"));
        assertEquals(1, c.get("command").get("edits").asInt(), c.toString());
        assertEquals("an FIXED here\n", Files.readString(fx.ws.root().resolve("q.fake")));
        assertEquals("ok", of("code.command").getLast().body().get("outcome").asText());
    }

    /**
     * AC-01, AC-04: a rename that renames its file is one question with the rename in {@code moves}; the old name goes
     * (file.changed with movedTo), the new one comes, a created file too, and /undo brings back both names.
     */
    @Test
    void aFileRenameAndACreateAreAppliedAndUndone() throws Exception {
        HostApi api = api("--rename-files");
        Path w = write("Widget.fake", "def Widget\n");
        var bits = java.nio.file.attribute.PosixFilePermissions.fromString("rwx------");
        Files.setPosixFilePermissions(w, bits);
        extraCreate("made.fake");
        JsonNode r = value(api.code(
                "{\"op\": \"rename\", \"path\": \"Widget.fake\", \"symbol\": \"Widget\", \"newName\": \"Gadget\"}"));
        Path g = fx.ws.root().resolve("Gadget.fake");
        assertFalse(Files.exists(w));
        assertEquals("def Gadget\n", Files.readString(g));
        assertEquals(bits, Files.getPosixFilePermissions(g), "spec 227: a renamed file keeps its permission bits");
        assertEquals("", Files.readString(fx.ws.root().resolve("made.fake")));
        String files = r.get("files").toString();
        assertTrue(files.contains("\"movedFrom\":\"Widget.fake\"") && files.contains("\"created\":true"), files);
        Operation q = asked.stream()
                .filter(o -> o.kind() == Operation.Kind.WRITE)
                .findFirst()
                .orElseThrow();
        assertEquals(
                "[{\"from\":\"Widget.fake\",\"to\":\"Gadget.fake\"}]",
                Json.write(q.detail().get("moves")));
        assertTrue(
                q.detail().get("diff").asText().contains("renamed Widget.fake to Gadget.fake"),
                q.detail().toString());
        Event gone = of("file.changed").stream()
                .filter(e -> e.body().path("deleted").asBoolean(false))
                .findFirst()
                .orElseThrow();
        assertEquals("Widget.fake", gone.body().get("path").asText());
        assertEquals("Gadget.fake", gone.body().get("movedTo").asText());
        Checkpoints.Restore undo = checkpoints.restore(0, false);
        assertTrue(undo.done(), undo.message());
        assertEquals("def Widget\n", Files.readString(w));
        assertEquals(bits, Files.getPosixFilePermissions(w));
        assertFalse(Files.exists(g));
        assertFalse(Files.exists(fx.ws.root().resolve("made.fake")));
    }

    /** AC-01, AC-06: organize imports with nothing to change asks nothing; a few more bad requests fail before the gate. */
    @Test
    void nothingToChangeAndMoreBadRequests() throws Exception {
        HostApi api = api();
        write("s.fake", "import a\n\nuse()\n");
        JsonNode r = value(api.code("{\"op\": \"organizeImports\", \"path\": \"s.fake\"}"));
        assertEquals("nothing to change", r.get("message").asText());
        assertTrue(asked.stream().noneMatch(o -> o.kind() == Operation.Kind.WRITE));
        assertTrue(error(
                        api.code(
                                "{\"op\": \"rename\", \"path\": \"s.fake\", \"symbol\": \"a\", \"line\": 1, \"newName\": \"b\"}"))
                .contains("not both"));
        assertTrue(error(api.code("{\"op\": \"apply\"}")).contains("needs the id"));
        assertTrue(error(api.code("{\"op\": \"organizeImports\"}")).contains("needs a path"));
        assertTrue(
                error(api.code("{\"op\": \"actions\", \"path\": \"s.fake\"}")).contains("needs line"));
    }

    /**
     * Someone else creates a file the edit was to create, after the checks and before the write; the edit
     * is refused, the file the edit wrote first is put back, and the other file survives the rollback and /undo.
     */
    @Test
    void aFileCreatedMeanwhileByAnotherSurvives() throws Exception {
        HostApi api = api();
        Path a = write("a.fake", "foo\n");
        Path made = fx.ws.root().resolve("made.fake");
        extraCreate("made.fake");
        fx.bus.subscribe(ev -> {
            if (ev.type().equals("checkpoint.saved")
                    && ev.body().path("path").asText().equals("made.fake")) {
                try {
                    Files.writeString(made, "theirs\n");
                } catch (java.io.IOException e) {
                    throw new java.io.UncheckedIOException(e);
                }
            }
        });
        String err = error(api.code(
                "{\"op\": \"rename\", \"path\": \"a.fake\", \"line\": 1, \"column\": 1, \"newName\": \"bar\"}"));
        assertTrue(err.contains("appeared while the edit waited"), err);
        assertEquals("theirs\n", Files.readString(made), "not deleted by the rollback");
        assertEquals("foo\n", Files.readString(a));
        Checkpoints.Restore undo = checkpoints.restore(0, false);
        assertTrue(undo.done(), undo.message());
        assertEquals("theirs\n", Files.readString(made), "not deleted by /undo");
        assertFalse(undo.restored().contains("made.fake"), undo.restored().toString());
    }

    /** AC-06: bad requests and a file no server checks fail before the gate, naming the cause. */
    @Test
    void badRequestsFail() throws Exception {
        HostApi api = api();
        write("a.txt", "x\n");
        assertTrue(error(api.code("{\"op\": \"format\"}")).contains("needs op"));
        assertTrue(error(
                        api.code(
                                "{\"op\": \"rename\", \"path\": \"a.txt\", \"line\": 1, \"column\": 1, \"newName\": \"y\", \"x\": 1}"))
                .contains("does not take \"x\""));
        assertTrue(error(api.code(
                        "{\"op\": \"rename\", \"path\": \"a.txt\", \"line\": 0, \"column\": 1, \"newName\": \"y\"}"))
                .contains("from 1"));
        assertTrue(error(api.code(
                        "{\"op\": \"rename\", \"path\": \"a.txt\", \"line\": 1, \"column\": 1, \"newName\": \"y\"}"))
                .contains("no language server checks a.txt"));
        assertTrue(error(
                        api.code(
                                "{\"op\": \"rename\", \"path\": \"../x.fake\", \"line\": 1, \"column\": 1, \"newName\": \"y\"}"))
                .contains("outside"));
        assertTrue(error(api.code("{\"op\": \"organizeImports\", \"path\": \".env\"}"))
                .contains("deny list"));
        assertTrue(error(api.code("{\"op\": \"apply\", \"id\": \"a99\"}")).contains("no code action a99"));
        assertTrue(asked.isEmpty(), "nothing reached the gate");
        HostApi none = new HostApi(
                new ApiServices(
                        FilePolicy.workspaceOnly(fx.ws),
                        op -> Decision.allow("t"),
                        fx.bus,
                        () -> Origin.main(1),
                        fx.search,
                        fx.git),
                new RunClock());
        assertTrue(error(none.code("{\"op\": \"organizeImports\", \"path\": \"a.txt\"}"))
                .contains("isn't available here"));
    }

    private static String id(JsonNode list, String title) {
        for (JsonNode a : list.get("actions")) {
            if (a.get("title").asText().equals(title)) {
                return a.get("id").asText();
            }
        }
        throw new AssertionError("no action " + title + " in " + list);
    }

    /**
     * Spec 225, AC-02: a rename that leaves the old name in another file says so in its result and its event; a file on
     * the deny list isn't named, and its text doesn't reach the server.
     */
    @Test
    void aRenameThatMissesFilesSaysWhich() throws Exception {
        entry = ", \"rootMarkers\": [\"fake.root\"]";
        HostApi api = api();
        write("p/fake.root", "");
        write("p/a.fake", "def foo\n");
        write("q/b.fake", "foo()\n");
        write("secrets.pem/c.fake", "foo\n");
        JsonNode r = value(
                api.code("{\"op\": \"rename\", \"path\": \"p/a.fake\", \"symbol\": \"foo\", \"newName\": \"bar\"}"));
        assertEquals(1, r.get("files").size());
        String note = r.get("note").asText();
        assertTrue(note.contains("the word foo is in: q/b.fake. Check"), note);
        assertEquals(1, of("code.applied").getFirst().body().get("unchanged").asInt());

        write("q/b.fake", "nothing\n");
        JsonNode whole = value(
                api.code("{\"op\": \"rename\", \"path\": \"p/a.fake\", \"symbol\": \"bar\", \"newName\": \"baz\"}"));
        assertFalse(whole.has("note"), whole.toString());
    }

    /** Spec 225: a server whose answer names a file the agent may not read doesn't get that file's text. */
    @Test
    void aDeniedFileTheServerNamesIsntSentToIt() throws Exception {
        Path log = tmp.resolve("ws/received.log");
        HostApi api = api("--log", log.toString());
        write("a.fake", "def foo\n");
        write("b.fake", "foo()\n");
        write("secrets.pem/c.fake", "foo CANARY\n");
        Files.writeString(
                extra,
                "[{\"textDocument\": {\"uri\": \"{root}/secrets.pem/c.fake\", \"version\": null}, \"edits\": []}]");
        api.code("{\"op\": \"rename\", \"path\": \"a.fake\", \"symbol\": \"foo\", \"newName\": \"bar\"}");
        String got = Files.readString(log);
        assertTrue(got.contains("b.fake"), got);
        assertFalse(got.contains("CANARY"), got);
    }

    /** Spec 225, AC-02: the files that still hold the old name are named when the server's edit changes nothing at all. */
    @Test
    void anEmptyRenameSaysWhereTheNameStillIs() throws Exception {
        HostApi api = api("--empty-rename");
        write("a.fake", "def foo\n");
        write("q/b.fake", "foo()\n");
        JsonNode r = value(
                api.code("{\"op\": \"rename\", \"path\": \"a.fake\", \"symbol\": \"foo\", \"newName\": \"bar\"}"));
        assertEquals("nothing to change", r.get("message").asText());
        assertTrue(r.path("note").asText().contains("the word foo is in: q/b.fake. Check"), r.toString());
        JsonNode ev = of("code.applied").getFirst().body();
        assertEquals(0, ev.get("files").asInt());
        assertEquals(1, ev.get("unchanged").asInt());
    }

    /**
     * Spec 225: without {@code rg} nothing leaves out ignored folders, and installed packages must not take the project's
     * places among the files a rename opens, nor the first places in its note, however many matches they have.
     */
    @ParameterizedTest
    @ValueSource(ints = {1, 200})
    void installedPackagesDontCrowdOutTheProjectsFiles(int lines) throws Exception {
        // Never loaded: it renames only in the files it has open.
        entry = ", \"request\": \"2s\", \"wait\": \"1s\", \"rootMarkers\": [\"fake.root\"]";
        javaSearch = true;
        HostApi api = api("--loads", "600");
        write("p/fake.root", "");
        for (int i = 0; i < 60; i++) {
            write("p/node_modules/m/" + i + ".fake", "foo\n".repeat(lines));
        }
        write("p/build/out.fake", "foo\n");
        write("p/src/a.fake", "def foo\n");
        Path b = write("p/src/b.fake", "foo()\n");
        write("q/z.fake", "foo\n");
        JsonNode r = value(api.code(
                "{\"op\": \"rename\", \"path\": \"p/src/a.fake\", \"symbol\": \"foo\", \"newName\": \"bar\"}"));
        assertEquals("bar()\n", Files.readString(b));
        String note = r.get("note").asText();
        assertTrue(note.contains("the word foo is in: q/z.fake, p/node_modules/m/"), note);
        assertEquals(lines > 1, note.contains("too many"), note);
    }

    /** Spec 225: without {@code rg} too, a rename says when files of the server's weren't searched for the old name. */
    @Test
    void aRenameSaysWhichFilesWerentSearched() throws Exception {
        entry = ", \"rootMarkers\": [\"fake.root\"]";
        javaSearch = true;
        HostApi api = api();
        write("p/fake.root", "");
        write("p/a.fake", "def foo\n");
        Files.write(
                write("q/latin.fake", "").toAbsolutePath(),
                "foo() \u00e9\n".getBytes(java.nio.charset.StandardCharsets.ISO_8859_1));
        String big = "foo()\n" + "x".repeat(10 << 20);
        write("q/big.fake", big);
        write("q/big.csv", big);
        Path closed = write("q/closed/c.fake", "foo()\n").getParent();
        Files.setPosixFilePermissions(closed, java.nio.file.attribute.PosixFilePermissions.fromString("---------"));
        JsonNode r = value(
                api.code("{\"op\": \"rename\", \"path\": \"p/a.fake\", \"symbol\": \"foo\", \"newName\": \"bar\"}"));
        Files.setPosixFilePermissions(closed, java.nio.file.attribute.PosixFilePermissions.fromString("rwx------"));
        String note = r.get("note").asText();
        assertTrue(note.contains("the word foo is in: q/latin.fake. Check"), note);
        assertTrue(note.contains("the list may be incomplete: q/closed, q/big.fake."), note);
        JsonNode found = value(api.grep("{\"pattern\": \"foo\"}"));
        assertEquals(2, found.get("matches").size(), found.toString());
        assertFalse(found.has("unsearched"), "api.grep's result keeps its shape: " + found);
    }

    /**
     * Spec 225: names in either Unicode form and in capitals are read, sent and renamed as any other; macOS finds a file by
     * another form or case of its name too, and the file policy compares names.
     */
    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void aRenameReachesFilesWithAnyName(boolean java) throws Exception {
        assumeTrue(encodes("\u00e9"), "needs a locale whose file names hold any character");
        javaSearch = java;
        HostApi api = api();
        write("a.fake", "def foo\n");
        List<Path> others = List.of(
                write("composed-\u00e9.fake", "foo()\n"),
                write("decomposed-e\u0301.fake", "foo()\n"),
                write("Folder-e\u0301/UPPER.fake", "foo()\n"));
        JsonNode r = value(
                api.code("{\"op\": \"rename\", \"path\": \"a.fake\", \"symbol\": \"foo\", \"newName\": \"bar\"}"));
        for (Path f : others) {
            assertEquals("bar()\n", Files.readString(f), f + ": " + r);
        }
        assertFalse(r.has("note"), r.toString());
    }

    private static boolean encodes(String name) {
        try {
            return Path.of(name) != null;
        } catch (java.nio.file.InvalidPathException e) {
            return false;
        }
    }

    private static final String GADGET =
            "{\"op\": \"rename\", \"path\": \"%s\", \"symbol\": \"Widget\", \"newName\": \"Gadget\"}";

    /** Spec 231: what the user added to a file before a rename moved it is named under the new name, and stays. */
    @Test
    void aRenamedFileTheUserChangedBeforeIsNamedByUndo() throws Exception {
        HostApi api = api("--rename-files");
        value(api.writeFile("Widget.fake", "def Widget\n"));
        Path w = write("Widget.fake", "def Widget\nmine\n");
        value(api.code(GADGET.formatted("Widget.fake")));
        Path g = fx.ws.root().resolve("Gadget.fake");
        Checkpoints.Restore undo = checkpoints.restore(0, false);
        assertFalse(undo.done(), undo.message());
        assertEquals(List.of("Gadget.fake"), undo.conflicts(), undo.message());
        assertEquals("def Gadget\nmine\n", Files.readString(g));
        assertFalse(Files.exists(w));
    }

    /**
     * Spec 231: a rename that fails after its file moved. Put back, only the old name holds the user's text and is named;
     * when it can't be put back, the new name holds it and is named.
     */
    @Test
    void aFailedRenameNamesTheFileThatHoldsTheUsersText() throws Exception {
        for (boolean stuck : List.of(false, true)) {
            HostApi api = api("--rename-files");
            value(api.writeFile("src/Widget.fake", "def Widget\n"));
            Path w = write("src/Widget.fake", "def Widget\nmine\n");
            Path g = w.resolveSibling("Gadget.fake");
            write("sub/keep.txt", "k\n");
            Path outside = Files.createDirectories(tmp.resolve("outside"));
            extraCreate("sub/x.fake");
            var usual = Files.getPosixFilePermissions(w.getParent());
            fx.bus.subscribe(ev -> {
                if (ev.type().equals("checkpoint.saved")
                        && ev.body().path("path").asText().equals("sub/x.fake")) {
                    try {
                        swapForLink("sub", outside);
                        if (stuck) {
                            Files.setPosixFilePermissions(
                                    w.getParent(),
                                    java.nio.file.attribute.PosixFilePermissions.fromString("r-xr-xr-x"));
                        }
                    } catch (Exception e) {
                        throw new IllegalStateException(e);
                    }
                }
            });
            String err;
            try {
                err = error(api.code(GADGET.formatted("src/Widget.fake")));
            } finally {
                Files.setPosixFilePermissions(w.getParent(), usual);
            }
            assertTrue(err.contains(stuck ? "couldn't be put back" : "were put back"), err);
            Checkpoints.Restore undo = checkpoints.restore(0, false);
            assertFalse(undo.done(), undo.message());
            assertEquals(List.of(stuck ? "src/Gadget.fake" : "src/Widget.fake"), undo.conflicts(), undo.message());
            assertTrue(Files.readString(stuck ? g : w).contains("mine"));
            assertFalse(Files.exists(stuck ? w : g));

            // The second round starts from an empty workspace.
            lsp.close();
            lsp = null;
            try (var walk = Files.walk(tmp)) {
                for (Path p : walk.sorted(java.util.Comparator.reverseOrder()).toList()) {
                    if (!p.equals(tmp)) {
                        Files.delete(p);
                    }
                }
            }
        }
    }

    /** Spec 231: a rename put back under the old name while the new file can't be removed: both hold the user's text. */
    @Test
    void aRenameHalfPutBackLeavesTheTextInBothFiles() throws Exception {
        HostApi api = api();
        value(api.writeFile("w.fake", "def Widget\n"));
        Path w = write("w.fake", "def Widget\nmine\n");
        write("out/keep.txt", "k\n");
        write("sub/keep.txt", "k\n");
        Path out = fx.ws.root().resolve("out");
        Path outside = Files.createDirectories(tmp.resolve("outside"));
        Files.writeString(
                extra,
                "[{\"kind\": \"rename\", \"oldUri\": \"{root}w.fake\", \"newUri\": \"{root}out/w.fake\"},"
                        + " {\"kind\": \"create\", \"uri\": \"{root}sub/x.fake\"}]");
        var usual = Files.getPosixFilePermissions(out);
        fx.bus.subscribe(ev -> {
            if (ev.type().equals("checkpoint.saved")
                    && ev.body().path("path").asText().equals("sub/x.fake")) {
                try {
                    swapForLink("sub", outside);
                    Files.setPosixFilePermissions(
                            out, java.nio.file.attribute.PosixFilePermissions.fromString("r-xr-xr-x"));
                } catch (Exception e) {
                    throw new IllegalStateException(e);
                }
            }
        });
        String err;
        try {
            err = error(api.code(GADGET.formatted("w.fake")));
        } finally {
            Files.setPosixFilePermissions(out, usual);
        }
        assertTrue(err.contains("these couldn't be put back: out/w.fake"), err);
        assertEquals("def Widget\nmine\n", Files.readString(w));
        Files.delete(w);
        Checkpoints.Restore undo = checkpoints.restore(0, false);
        assertFalse(undo.done(), undo.message());
        assertEquals(List.of("out/w.fake"), undo.conflicts(), undo.message());
        assertEquals("def Gadget\nmine\n", Files.readString(out.resolve("w.fake")));
    }
}
