package dev.jharness.lsp;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.config.LanguageServerSettings;
import dev.jharness.config.Settings;
import dev.jharness.events.Event;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.process.ChildSandbox;
import dev.jharness.process.Executables;
import dev.jharness.process.ProcessRunner;
import dev.jharness.testing.Await;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.TimeUnit;
import java.util.function.Predicate;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 180 (D-229): {@code api.code}'s requests against the fake server (python3) in the real OS sandbox: rename by
 * position and by symbol, organize imports, code actions and their ids, commands and their {@code applyEdit}s, an
 * {@code applyEdit} outside a command, hostile edits, and the failures when there is no server or capability.
 */
class CodeEditsTest {

    @TempDir
    Path tmp;

    Path home;
    Path ws;
    Path script;
    Path extra;
    EventBus bus;
    /** What the agent may read; a test narrows it. */
    volatile Predicate<Path> readable = f -> true;

    final List<Event> events = new CopyOnWriteArrayList<>();
    ProcessRunner runner;
    final List<LanguageServers> opened = new ArrayList<>();
    static final Origin MAIN = new Origin("main", 1);

    @BeforeEach
    void setUp() throws Exception {
        assumeTrue(Executables.resolve("python3", Path.of("/nonexistent")).isPresent(), "needs python3");
        home = Files.createDirectories(tmp.resolve("home"));
        ws = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        script = ws.resolve("fake_lsp_server.py");
        try (InputStream in = getClass().getResourceAsStream("/fake_lsp_server.py")) {
            Files.write(script, in.readAllBytes());
        }
        extra = ws.resolve("extra.json");
        Files.writeString(extra, "[]");
        bus = new EventBus("test");
        bus.subscribe(events::add);
        ChildSandbox sandbox = ChildSandbox.detect(
                ChildSandbox.Policy.forSession(ws, Files.createDirectories(tmp.resolve("ctmp")), home));
        assumeTrue(sandbox.available(), "needs the OS sandbox");
        runner = new ProcessRunner(bus, () -> MAIN, 4000, sandbox);
    }

    @AfterEach
    void tearDown() {
        opened.forEach(LanguageServers::close);
    }

    private LanguageServers servers(String settings, boolean trusted, String... args) throws Exception {
        StringBuilder a = new StringBuilder("\"-I\", \"" + script + "\", \"--extra\", \"" + extra + "\"");
        for (String x : args) {
            a.append(", \"").append(x).append('"');
        }
        String json = "{\"languageServers\": {\"fake\": {\"command\": \"python3\", \"args\": [" + a
                + "], \"files\": [\"*.fake\"]," + " \"settle\": \"200ms\", \"wait\": \"10s\"" + settings + "}}}";
        LanguageServerSettings s = Settings.parse(json, "test").languageServers();
        LanguageServers l = new LanguageServers(s, runner, ws, home, trusted, bus, () -> MAIN, f -> readable.test(f));
        opened.add(l);
        return l;
    }

    private Path write(String rel, String text) throws Exception {
        Path f = ws.resolve(rel);
        Files.createDirectories(f.getParent());
        Files.writeString(f, text);
        return f;
    }

    /** A step that changed the file, as after api.writeFile: the server opens it and publishes its diagnostics. */
    private String step(LanguageServers l, String rel, String text) throws Exception {
        write(rel, text);
        l.beginStep("main");
        bus.publish(MAIN, "file.changed", Json.object().put("path", rel).put("diff", ""));
        return l.afterStep(MAIN, 1, () -> false);
    }

    private static String after(WorkspaceEdits.Plan p, Path f) {
        return p.changes().stream()
                .filter(c -> c.path().equals(f))
                .findFirst()
                .orElseThrow()
                .after();
    }

    /** AC-01: a rename by position changes every use in every file; by symbol too; planning writes nothing. */
    @Test
    void renameByPositionOrSymbolAcrossFiles() throws Exception {
        LanguageServers l = servers("", true);
        Path a = write("src/a.fake", "def foo\nfoo()\nfood\n");
        Path b = write("src/b.fake", "x = foo()\n");
        CodeEdits.Edit e = l.code().rename(a, 2, 2, null, "bar", WordSearch.in(ws));
        assertEquals("rename foo to bar", e.title());
        assertEquals("fake", e.server());
        assertEquals(2, e.plan().changes().size());
        assertEquals(3, e.plan().edits());
        assertEquals("def bar\nbar()\nfood\n", after(e.plan(), a));
        assertEquals("x = bar()\n", after(e.plan(), b));
        assertEquals("def foo\nfoo()\nfood\n", Files.readString(a), "the host applies edits, not the planner");
        assertNull(e.commandName());

        CodeEdits.Edit bySymbol = l.code().rename(a, null, null, "foo", "baz", WordSearch.in(ws));
        assertEquals("x = baz()\n", after(bySymbol.plan(), b));
        var none = assertThrows(
                CodeEdits.Failed.class, () -> l.code().rename(a, null, null, "nope", "x", WordSearch.in(ws)));
        assertTrue(none.getMessage().contains("no symbol nope in src/a.fake (its symbols: foo)"), none.getMessage());
        assertTrue(assertThrows(CodeEdits.Failed.class, () -> l.code().rename(a, 9, 1, null, "x", WordSearch.in(ws)))
                .getMessage()
                .contains("has 4 lines"));
        assertTrue(assertThrows(CodeEdits.Failed.class, () -> l.code().rename(a, 1, 99, null, "x", WordSearch.in(ws)))
                .getMessage()
                .contains("isn't on it"));
        assertTrue(assertThrows(CodeEdits.Failed.class, () -> l.code().rename(a, 1, 1, null, "a\nb", WordSearch.in(ws)))
                .getMessage()
                .contains("one line"));
        assertTrue(assertThrows(CodeEdits.Failed.class, () -> l.code().rename(a, null, 1, null, "x", WordSearch.in(ws)))
                .getMessage()
                .contains("line and column"));
    }

    /** AC-01: a rename that renames the file too comes back as a checked file rename. */
    @Test
    void aRenameCanRenameTheFile() throws Exception {
        LanguageServers l = servers("", true, "--rename-files");
        Path w = write("Widget.fake", "def Widget\n");
        CodeEdits.Edit e = l.code().rename(w, 1, 5, null, "Gadget", WordSearch.in(ws));
        assertEquals(2, e.plan().changes().size());
        assertNull(e.plan().changes().get(0).after(), "the old name is gone");
        WorkspaceEdits.FileChange moved = e.plan().changes().get(1);
        assertEquals(ws.resolve("Gadget.fake"), moved.path());
        assertEquals(w, moved.movedFrom());
        assertEquals("def Gadget\n", moved.after());
    }

    /** AC-01: organize imports gives the server's edit, or nothing when there is nothing to organize; a command is kept. */
    @Test
    void organizeImports() throws Exception {
        LanguageServers l = servers("", true);
        Path f = write("m.fake", "import b\nimport a\nimport b\n\nuse()\n");
        CodeEdits.Edit e = l.code().organizeImports(f);
        assertEquals("import a\nimport b\n\nuse()\n", after(e.plan(), f));
        assertEquals("Organize imports", e.title());
        Path sorted = write("s.fake", "import a\n\nuse()\n");
        CodeEdits.Edit nothing = l.code().organizeImports(sorted);
        assertTrue(nothing.plan().empty());
        assertNull(nothing.commandName());

        LanguageServers c = servers("", true, "--organize-command");
        CodeEdits.Edit cmd = c.code().organizeImports(f);
        assertTrue(cmd.plan().empty());
        assertEquals("fake.organize", cmd.commandName());
    }

    /** AC-01: actions for a line come with its diagnostics and ids; one applies by id, resolved when it needs to be. */
    @Test
    void actionsAndApplyById() throws Exception {
        LanguageServers l = servers("", true);
        step(l, "q.fake", "fine\nan ERROR here\n");
        Path f = ws.resolve("q.fake");
        ObjectNode r = l.code().actions(f, 2, null, null, null, null);
        assertEquals("fake", r.get("server").asText());
        assertEquals("q.fake", r.get("path").asText());
        assertEquals("2:4: error: found ERROR …", r.get("diagnostics").get(0).asText());
        JsonNode list = r.get("actions");
        JsonNode fix = find(list, "Replace ERROR with FIXED");
        assertTrue(fix.get("preferred").asBoolean());
        assertTrue(fix.get("edit").asBoolean());
        assertFalse(fix.get("command").asBoolean());
        assertEquals("quickfix", fix.get("kind").asText());
        assertEquals("2:4: error: found ERROR …", fix.get("diagnostics").get(0).asText());
        assertEquals("not here", find(list, "Disabled one").get("disabled").asText());

        CodeEdits.Edit e = l.code().action(fix.get("id").asText());
        assertEquals("fine\nan FIXED here\n", after(e.plan(), f));
        var used = assertThrows(
                CodeEdits.Failed.class, () -> l.code().action(fix.get("id").asText()));
        assertTrue(used.getMessage().contains("lists them"), "an id is used once: " + used.getMessage());

        CodeEdits.Edit resolved =
                l.code().action(find(list, "Resolve me").get("id").asText());
        assertEquals("# resolved\nfine\nan ERROR here\n", after(resolved.plan(), f));
        CodeEdits.Edit byCommand =
                l.code().action(find(list, "Fix by command").get("id").asText());
        assertEquals("fake.fix", byCommand.commandName());
        assertTrue(byCommand.plan().empty());
        var unlisted = assertThrows(
                CodeEdits.Failed.class,
                () -> l.code().action(find(list, "Not offered").get("id").asText()));
        assertTrue(unlisted.getMessage().contains("isn't among the commands it runs"), unlisted.getMessage());
        assertTrue(assertThrows(
                        CodeEdits.Failed.class,
                        () -> l.code()
                                .action(find(list, "Disabled one").get("id").asText()))
                .getMessage()
                .contains("disabled: not here"));
        assertTrue(assertThrows(CodeEdits.Failed.class, () -> l.code().actions(f, 2, null, null, null, "everything"))
                .getMessage()
                .contains("quickfix, refactor or source"));
    }

    /** AC-03: an id is refused once its file changed since the actions were listed. */
    @Test
    void aStaleActionIdIsRefused() throws Exception {
        LanguageServers l = servers("", true);
        step(l, "q.fake", "an ERROR here\n");
        Path f = ws.resolve("q.fake");
        String id = find(
                        l.code().actions(f, 1, null, null, null, "quickfix").get("actions"), "Replace ERROR with FIXED")
                .get("id")
                .asText();
        Files.writeString(f, "an ERROR here\nmore\n");
        var e = assertThrows(WorkspaceEdits.Refused.class, () -> l.code().action(id));
        assertTrue(e.getMessage().contains("stale"), e.getMessage());
    }

    /** AC-05: a command's applyEdit reaches the host's handler, which answers it; the plan has the usual checks. */
    @Test
    void aCommandsEditsGoThroughTheHost() throws Exception {
        LanguageServers l = servers("", true);
        step(l, "q.fake", "an ERROR here\n");
        Path f = ws.resolve("q.fake");
        CodeEdits.Edit e = l.code()
                .action(find(l.code().actions(f, 1, null, null, null, null).get("actions"), "Fix by command")
                        .get("id")
                        .asText());
        List<WorkspaceEdits.Plan> plans = new ArrayList<>();
        CodeEdits.CommandResult r = l.code().runCommand(e, edit -> {
            try {
                plans.add(l.code().plan(e, edit));
                return Json.object().put("applied", true);
            } catch (WorkspaceEdits.Refused x) {
                return LspConnection.refusedEdit(x.getMessage());
            }
        });
        assertEquals(1, r.applyEdits());
        assertTrue(r.result().contains("\"applied\":true"), r.result());
        assertEquals("an FIXED here\n", after(plans.getFirst(), f));
        assertEquals("an ERROR here\n", Files.readString(f), "the handler decides; nothing was written");

        // A hostile command's edit outside the workspace is refused by the same plan checks.
        Files.writeString(
                extra,
                "[{\"textDocument\": {\"uri\": \"file:///etc/passwd\", \"version\": null}, \"edits\": [{\"range\": "
                        + "{\"start\": {\"line\": 0, \"character\": 0}, \"end\": {\"line\": 0, \"character\": 0}}, \"newText\": \"x\"}]}]");
        CodeEdits.Edit h = l.code()
                .action(find(l.code().actions(f, 1, null, null, null, null).get("actions"), "Hostile command")
                        .get("id")
                        .asText());
        List<String> why = new ArrayList<>();
        CodeEdits.CommandResult hr = l.code().runCommand(h, edit -> {
            try {
                l.code().plan(h, edit);
                return Json.object().put("applied", true);
            } catch (WorkspaceEdits.Refused x) {
                why.add(x.getMessage());
                return LspConnection.refusedEdit(x.getMessage());
            }
        });
        assertTrue(why.getFirst().contains("outside the workspace"), why.toString());
        assertTrue(hr.result().contains("\"applied\":false"), hr.result());
    }

    /** AC-05: a server that asks to edit a file by itself, outside a command, is told no, and the file stays. */
    @Test
    void anApplyEditOutsideACommandIsRefused() throws Exception {
        LanguageServers l = servers("", true, "--edit-on-open");
        String out = step(l, "q.fake", "keep me\n");
        Await.until("the refusal", () -> events.stream().anyMatch(e -> e.type().equals("code.refused")));
        Event refused = events.stream()
                .filter(e -> e.type().equals("code.refused"))
                .findFirst()
                .orElseThrow();
        assertEquals("applyEdit", refused.body().get("via").asText());
        assertEquals("fake", refused.body().get("server").asText());
        assertEquals("keep me\n", Files.readString(ws.resolve("q.fake")));
        // The server heard "applied": false; it says so in a diagnostic the step reports.
        assertTrue(out.contains("applyEdit answered {\"applied\": false"), out);
    }

    /** AC-02: a rename whose edit names a file outside the workspace is refused whole. */
    @Test
    void aHostileRenameIsRefusedWhole() throws Exception {
        LanguageServers l = servers("", true);
        Path a = write("a.fake", "foo\n");
        Files.writeString(extra, "[{\"kind\": \"delete\", \"uri\": \"{root}/a.fake\"}]");
        var e = assertThrows(
                WorkspaceEdits.Refused.class, () -> l.code().rename(a, 1, 1, null, "bar", WordSearch.in(ws)));
        assertTrue(e.getMessage().contains("doesn't let a server delete"), e.getMessage());
        Files.writeString(extra, "[{\"kind\": \"create\", \"uri\": \"file:///tmp/jharness-180-evil.fake\"}]");
        assertTrue(assertThrows(
                        WorkspaceEdits.Refused.class, () -> l.code().rename(a, 1, 1, null, "bar", WordSearch.in(ws)))
                .getMessage()
                .contains("outside the workspace"));
        assertEquals("foo\n", Files.readString(a));
    }

    /** AC-03: a rename of a file the agent edited since the server last got it is sent the new text first, so it isn't stale. */
    @Test
    void theServerGetsTheTextOnDiskBeforeARequest() throws Exception {
        LanguageServers l = servers("", true);
        step(l, "a.fake", "foo\n");
        Path a = ws.resolve("a.fake");
        Files.writeString(a, "foo foo\n");
        CodeEdits.Edit e = l.code().rename(a, 1, 1, null, "bar", WordSearch.in(ws));
        assertEquals("bar bar\n", after(e.plan(), a));
    }

    /** AC-06: no server, untrusted, off, a missing capability and a slow server fail, naming the cause. */
    @Test
    void failuresNameTheirCause() throws Exception {
        Path a = write("a.fake", "foo\n");
        Path txt = write("a.txt", "foo\n");
        LanguageServers l = servers("", true);
        assertTrue(assertThrows(CodeEdits.Failed.class, () -> l.code().rename(txt, 1, 1, null, "x", WordSearch.in(ws)))
                .getMessage()
                .contains("no language server checks a.txt"));
        LanguageServers u = servers("", false);
        assertTrue(assertThrows(CodeEdits.Failed.class, () -> u.code().rename(a, 1, 1, null, "x", WordSearch.in(ws)))
                .getMessage()
                .contains("untrusted project"));
        l.turn(false, "user");
        assertTrue(assertThrows(CodeEdits.Failed.class, () -> l.code().rename(a, 1, 1, null, "x", WordSearch.in(ws)))
                .getMessage()
                .contains("/lsp off"));
        LanguageServers bare = servers("", true, "--no-edits");
        assertTrue(assertThrows(CodeEdits.Failed.class, () -> bare.code().rename(a, 1, 1, null, "x", WordSearch.in(ws)))
                .getMessage()
                .contains("doesn't offer rename"));
        assertTrue(assertThrows(CodeEdits.Failed.class, () -> bare.code().organizeImports(a))
                .getMessage()
                .contains("doesn't offer code actions"));
        LanguageServers slow = servers(", \"request\": \"1s\"", true, "--slow-rename", "3");
        var t = assertThrows(CodeEdits.Failed.class, () -> slow.code().rename(a, 1, 1, null, "x", WordSearch.in(ws)));
        assertTrue(t.getMessage().contains("took longer than 1 s (languageServers.fake.request)"), t.getMessage());
        LanguageServers starting = servers(", \"request\": \"1s\"", true, "--slow-init", "5");
        assertTrue(assertThrows(
                        CodeEdits.Failed.class, () -> starting.code().rename(a, 1, 1, null, "x", WordSearch.in(ws)))
                .getMessage()
                .contains("still starting"));
    }

    private static JsonNode find(JsonNode actions, String title) {
        for (JsonNode a : actions) {
            if (a.get("title").asText().equals(title)) {
                return a;
            }
        }
        throw new AssertionError("no action " + title + " in " + actions);
    }

    /**
     * Spec 225, AC-01: a server that is still loading the project knows only the open files; the first use of it renames in
     * every file all the same, and leaves none of the others open.
     */
    @Test
    void aRenameWaitsForAServerThatIsStillLoading() throws Exception {
        LanguageServers l = servers("", true, "--loads", "1");
        Path a = write("a.fake", "def foo\n");
        Path b = write("b.fake", "foo()\n");
        CodeEdits.Edit e = l.code().rename(a, null, null, "foo", "bar", WordSearch.in(ws));
        assertEquals(2, e.plan().changes().size(), e.plan().toString());
        assertEquals("bar()\n", after(e.plan(), b));
        assertNull(e.note());
        assertTrue(
                String.join("\n", l.describe()).contains(", 1 file open"),
                l.describe().toString());
    }

    /** Spec 225, AC-02: a rename that leaves the old name in another file says so. */
    @Test
    void aRenameThatMissesAFileSaysSo() throws Exception {
        // It never finishes loading, so it sees only what is open, and only this root's files are opened in it.
        LanguageServers l = servers(
                ", \"request\": \"2s\", \"wait\": \"1s\", \"rootMarkers\": [\"fake.root\"]", true, "--loads", "600");
        write("p/fake.root", "");
        Path a = write("p/a.fake", "def foo\n");
        write("q/b.fake", "foo()\n");
        write("q/other.fake", "food\n");
        write("q/notes.txt", "foo\n");
        CodeEdits.Edit e = l.code().rename(a, null, null, "foo", "bar", WordSearch.in(ws));
        assertEquals(1, e.plan().changes().size());
        assertEquals(List.of("q/b.fake"), e.unchanged(), "only files this server checks, with the whole word");
        assertTrue(e.note().contains("the word foo is in: q/b.fake. Check"), e.note());
        assertTrue(e.note().contains("may not have finished loading"), e.note());

        CodeEdits.Project broken = word -> {
            throw new IllegalStateException("no search");
        };
        String note = l.code().rename(a, null, null, "foo", "bar", broken).note();
        assertTrue(note.contains("couldn't check whether other files still use foo"), note);
    }

    /** Spec 225, AC-03: a server that gives version 0 for files that aren't open can rename in them. */
    @Test
    void aRenameInFilesThatArentOpenIsntRefused() throws Exception {
        LanguageServers l = servers("", true, "--zero");
        Path a = write("a.fake", "def foo\n");
        Path b = write("b.fake", "foo()\n");
        // The search misses b: the server's answer names it, so it is opened and asked again.
        CodeEdits.Project blind = word -> new CodeEdits.Uses(List.of(), List.of(), true);
        assertEquals(
                "bar()\n",
                after(l.code().rename(a, null, null, "foo", "bar", blind).plan(), b));
        // A file the agent may not read is never sent to the server; the edit is then for the text on disk.
        CodeEdits.Project closed = word -> new CodeEdits.Uses(List.of(b), List.of(), true);
        readable = f -> !f.equals(b);
        Thread.sleep(300); // real time: file times are compared with the server's start and what it was told
        var old = assertThrows(WorkspaceEdits.Refused.class, () -> {
            Files.writeString(b, "\nfoo()\n");
            l.code().rename(a, null, null, "foo", "bar", closed);
        });
        assertTrue(old.getMessage().contains("older text"), old.getMessage());
        assertEquals(
                "\nbar()\n",
                after(l.code().rename(a, null, null, "foo", "bar", closed).plan(), b));
    }

    /** Spec 225: a file swapped for a link after the search isn't read to the server. */
    @Test
    void aLinkIsNeverOpenedInTheServer() throws Exception {
        Path secret = Files.writeString(tmp.resolve("secret.txt"), "foo CANARY\n");
        LanguageServers l = servers("", true);
        Path a = write("a.fake", "def foo\n");
        Path link = Files.createSymbolicLink(ws.resolve("b.fake"), secret);
        CodeEdits.Project swapped = word -> new CodeEdits.Uses(List.of(link), List.of(), true);
        try {
            l.code().rename(a, null, null, "foo", "bar", swapped);
        } catch (WorkspaceEdits.Refused | CodeEdits.Failed e) {
            // The fake server can't read the link's target in the sandbox, and stops.
            assertFalse(e.getMessage().contains("CANARY"));
        }
        assertFalse(events.toString().contains("CANARY"));
        assertFalse(
                String.join("\n", l.describe()).contains("2 files open"),
                l.describe().toString());
    }

    /** Spec 225: jdtls names a method with its parameters. */
    @Test
    void aSymbolMatchesWithoutItsParameters() throws Exception {
        LanguageServers l = servers("", true, "--signatures");
        Path a = write("a.fake", "def foo\nfoo()\n");
        assertEquals(
                "def bar\nbar()\n",
                after(
                        l.code()
                                .rename(a, null, null, "foo", "bar", WordSearch.in(ws))
                                .plan(),
                        a));
    }

    /** Spec 225: a rename doesn't close a file that another agent changed, and so uses, while the rename ran. */
    @Test
    void aRenameLeavesAFileAnotherAgentUsesOpen() throws Exception {
        LanguageServers l = servers("", true, "--slow-rename", "2");
        Path a = write("a.fake", "def foo\n");
        write("b.fake", "foo()\n");
        CompletableFuture<Object> rename = CompletableFuture.supplyAsync(() -> {
            try {
                return l.code().rename(a, null, null, "foo", "bar", WordSearch.in(ws));
            } catch (CodeEdits.Failed | WorkspaceEdits.Refused e) {
                return e; // Its text of b.fake is old by now.
            }
        });
        Await.until("the rename to open b.fake", () -> describe(l).contains(", 2 files open"));
        Origin other = new Origin("sub-1", 1);
        l.beginStep("sub-1");
        write("b.fake", "foo() ERROR\n");
        bus.publish(other, "file.changed", Json.object().put("path", "b.fake").put("diff", ""));
        String out = l.afterStep(other, 1, () -> false);
        assertTrue(out.contains("b.fake:1:7: error: found ERROR"), out);
        rename.get(20, TimeUnit.SECONDS);
        assertTrue(describe(l).contains(", 2 files open"), describe(l));
    }

    /** Spec 225: when several files changed on disk, asking again once is enough. */
    @Test
    void anEditForOlderTextsIsRefusedOnceForAllItsFiles() throws Exception {
        LanguageServers l = servers("", true, "--zero");
        Path a = write("a.fake", "def foo\n");
        readable = f -> f.equals(a); // so none of the others is opened, and the server gives version 0 for them
        l.code().rename(a, null, null, "foo", "bar", WordSearch.in(ws));
        for (int i = 1; i <= 4; i++) {
            write("b" + i + ".fake", "foo()\n");
        }
        String why = assertThrows(
                        WorkspaceEdits.Refused.class,
                        () -> l.code().rename(a, null, null, "foo", "bar", WordSearch.in(ws)))
                .getMessage();
        assertTrue(why.contains("b1.fake") && why.contains("3 more files"), why);
        assertEquals(
                5,
                l.code()
                        .rename(a, null, null, "foo", "bar", WordSearch.in(ws))
                        .plan()
                        .changes()
                        .size());
    }

    /** Spec 225: a server that ends during a rename starts again without the files opened only for that rename. */
    @Test
    void aRestartDoesntReopenARenamesFiles() throws Exception {
        write("c.fake", "x\n");
        LanguageServers l = servers("", true, "--swap", "c.fake=b0.fake", "--exit-after-swap");
        write("a.fake", "def foo\n");
        for (int i = 0; i < 20; i++) {
            write("b" + i + ".fake", "foo()\n");
        }
        step(l, "a.fake", "def foo\n");
        assertThrows(
                CodeEdits.Failed.class,
                () -> l.code().rename(ws.resolve("a.fake"), null, null, "foo", "bar", WordSearch.in(ws)));
        // The old server is still listed as running while it ends.
        Await.until(
                "the restart",
                () -> events.stream()
                                .filter(e -> e.type().equals("lsp.started"))
                                .count()
                        == 2);
        step(l, "a.fake", "def foo\n");
        assertTrue(describe(l).contains(", 1 file open"), describe(l));
    }

    /** Spec 225: a server that never publishes diagnostics holds up only the first rename. */
    @Test
    void aServerWithoutDiagnosticsHoldsUpOnlyTheFirstRename() throws Exception {
        LanguageServers l = servers(", \"request\": \"3s\", \"wait\": \"2s\"", true, "--silent");
        Path a = write("a.fake", "def foo\n");
        Path b = write("b.fake", "foo()\n");
        l.code().rename(a, null, null, "foo", "bar", WordSearch.in(ws));
        long t0 = System.nanoTime();
        CodeEdits.Edit e = l.code().rename(a, null, null, "foo", "bar", WordSearch.in(ws));
        long ms = (System.nanoTime() - t0) / 1_000_000;
        assertTrue(ms < 1500, "the second took " + ms + " ms");
        assertEquals("bar()\n", after(e.plan(), b));
        assertTrue(e.note().contains("may not have finished loading"), e.note());
    }

    private static String describe(LanguageServers l) {
        return String.join("\n", l.describe());
    }
}
