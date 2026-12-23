package dev.jharness.lsp;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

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
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.function.Predicate;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * Spec 166: the session's language servers against a fake server (python3) in the real OS sandbox: diagnostics after a
 * step, a slow start, a crash and its one restart, limits, idle and {@code /lsp off}, trust, and no process left behind.
 */
class LanguageServersTest {

    @TempDir
    Path tmp;

    Path home;
    Path ws;
    Path script;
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

    private LanguageServers servers(String extra, boolean trusted, String... args) throws Exception {
        StringBuilder a = new StringBuilder("\"-I\", \"" + script + "\"");
        for (String x : args) {
            a.append(", \"").append(x).append('"');
        }
        String json = "{\"languageServers\": {\"fake\": {\"command\": \"python3\", \"args\": [" + a
                + "], \"files\": [\"*.fake\"],"
                + " \"rootMarkers\": [\"fake.root\"], \"settle\": \"200ms\", \"wait\": \"10s\"" + extra + "}}}";
        LanguageServerSettings s = Settings.parse(json, "test").languageServers();
        LanguageServers l = new LanguageServers(s, runner, ws, home, trusted, bus, () -> MAIN, f -> readable.test(f));
        opened.add(l);
        return l;
    }

    private void change(String rel, String text) throws Exception {
        Path f = ws.resolve(rel);
        Files.createDirectories(f.getParent());
        Files.writeString(f, text);
        bus.publish(MAIN, "file.changed", Json.object().put("path", rel).put("diff", ""));
    }

    private String step(LanguageServers l, int n, String rel, String text) throws Exception {
        l.beginStep("main");
        if (rel != null) {
            change(rel, text);
        }
        return l.afterStep(MAIN, n, () -> false);
    }

    private List<Event> of(String type) {
        return events.stream().filter(e -> e.type().equals(type)).toList();
    }

    /** AC-03, AC-04: the edited file's errors and warnings follow the step, with the server started on the first edit. */
    @Test
    void diagnosticsFollowTheStepThatEditedTheFile() throws Exception {
        LanguageServers l = servers("", true);
        assertTrue(of("process.started").isEmpty(), "nothing starts before an edit");
        String out = step(l, 1, "src/a.fake", "fine\nan ERROR here\nWARN me\n");
        assertTrue(out.startsWith("\n\n" + LanguageServers.HEAD), out);
        assertTrue(out.contains("- fake (python3): 1 error, 1 warning (checked src/a.fake)"), out);
        assertTrue(out.contains("  - src/a.fake:2:4: error: found ERROR … [fake 7]"), out);
        assertTrue(out.contains("  - src/a.fake:3:1: warning: found WARN … [fake 7]"), out);
        assertTrue(out.indexOf("error: found") < out.indexOf("warning: found"), "errors first");
        Event started = of("process.started").getFirst();
        assertEquals("python3", started.body().get("executable").asText());
        assertFalse(started.body().get("network").asBoolean(), "no network by default");
        assertEquals(1, of("lsp.started").size());
        Event d = of("lsp.diagnostics").getFirst();
        assertEquals(1, d.body().get("errors").asInt());
        assertEquals(1, d.body().get("warnings").asInt());
        assertEquals("settled", d.body().get("outcome").asText());
        // A second step changes the file in the same server, now clean.
        String again = step(l, 2, "src/a.fake", "fine\n");
        assertTrue(again.contains("- fake (python3): no errors or warnings in src/a.fake"), again);
        assertEquals(1, of("lsp.started").size(), "still the same server");
        // A step that edits nothing it checks adds nothing.
        assertEquals("", step(l, 3, "notes.txt", "x"));
        assertEquals("", step(l, 4, null, null));
        assertTrue(
                String.join("\n", l.describe()).contains("fake (python3): running in ., 1 file open"),
                l.describe().toString());
        // A deleted file is closed in the server, and there is nothing to wait for.
        Files.delete(ws.resolve("src/a.fake"));
        l.beginStep("main");
        bus.publish(
                MAIN,
                "file.changed",
                Json.object().put("path", "src/a.fake").put("diff", "").put("deleted", true));
        long t0 = System.nanoTime();
        assertEquals("", l.afterStep(MAIN, 5, () -> false));
        assertTrue(System.nanoTime() - t0 < Duration.ofSeconds(5).toNanos(), "no wait for a deleted file");
        assertTrue(
                String.join("\n", l.describe()).contains("fake (python3): running in ., 0 files open"),
                l.describe().toString());
    }

    /**
     * Review F6: a publication for a version of a file that was closed since arrives late; it is dropped, so the reopened
     * file (from version 1 again) gets its diagnostics at once instead of waiting until the step's limit.
     */
    @Test
    void aLatePublicationForAClosedFileDoesntHideTheReopenedOnes() throws Exception {
        LanguageServers l = servers("", true, "--late-on-close");
        for (int i = 1; i <= 3; i++) {
            step(l, i, "a.fake", "fine " + i + "\n");
        }
        Files.delete(ws.resolve("a.fake"));
        l.beginStep("main");
        bus.publish(
                MAIN,
                "file.changed",
                Json.object().put("path", "a.fake").put("diff", "").put("deleted", true));
        assertEquals("", l.afterStep(MAIN, 4, () -> false));
        // The server's publication for the closed version 3 comes 0.3 s after the close.
        Thread.sleep(800); // real time: the server sends it 0.3 s after the close, and nothing tells the host it came
        long t0 = System.nanoTime();
        String out = step(l, 5, "a.fake", "an ERROR again\n");
        assertTrue(out.contains("a.fake:1:4: error: found ERROR"), out);
        assertFalse(out.contains("late for a closed file"), out);
        assertEquals(
                "settled", of("lsp.diagnostics").getLast().body().get("outcome").asText());
        assertTrue(System.nanoTime() - t0 < Duration.ofSeconds(5).toNanos(), "no wait until the step's limit");
    }

    /** AC-03: other files the edit broke come after the edited ones, the cap holds, and the root is the marker's folder. */
    @Test
    void otherFilesAndTheCap() throws Exception {
        LanguageServers l = servers(", \"maxDiagnostics\": 2", true);
        Files.createDirectories(ws.resolve("app"));
        Files.writeString(ws.resolve("app/fake.root"), "");
        String out = step(l, 1, "app/a.fake", "ERROR one\nERROR two\nBREAKS b.fake\n");
        assertTrue(out.contains("3 errors, 0 warnings"), out);
        assertTrue(out.contains("app/a.fake:1:1: error"), out);
        assertTrue(out.contains("  - 1 more not shown (languageServers.fake.maxDiagnostics)"), out);
        assertFalse(out.contains("app/b.fake"), "the other file's error is past the cap");
        assertEquals("app", of("lsp.started").getFirst().body().get("root").asText());
        String other = step(servers(", \"maxDiagnostics\": 5", true), 1, "c.fake", "BREAKS d.fake\n");
        assertTrue(
                other.contains("1 error, 0 warnings (checked c.fake)")
                        && other.contains("  - d.fake:1:1: error: broken by an edit elsewhere [fake]"),
                other);
    }

    /** AC-05: a slow start doesn't hold the step past its wait; the diagnostics come with the next step. */
    @Test
    void aSlowServerReportsWithALaterStep() throws Exception {
        LanguageServers l = servers(", \"wait\": \"1s\"", true, "--slow-init", "3");
        long t0 = System.nanoTime();
        String out = step(l, 1, "a.fake", "ERROR\n");
        assertTrue(System.nanoTime() - t0 < Duration.ofSeconds(3).toNanos(), "the step waited at most about its wait");
        assertTrue(out.contains("- fake (python3): still starting; its diagnostics come with a later step"), out);
        Await.until("the server to start", () -> !of("lsp.started").isEmpty());
        Await.until("its diagnostics", () -> {
            try {
                String later = step(l, 2, null, null);
                return later.contains("- fake (python3) (for earlier edits): 1 error, 0 warnings (checked a.fake)");
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
        });
    }

    /** AC-06: a crash restarts the server once; a second turns it off for the session, said once to the model. */
    @Test
    void aCrashRestartsOnceThenTurnsItOff() throws Exception {
        LanguageServers l = servers("", true, "--crash-on-open");
        String first = step(l, 1, "a.fake", "x\n");
        assertTrue(first.contains("- fake (python3): stopped while checking"), first);
        Await.until(
                "the second crash",
                () -> of("lsp.stopped").stream()
                        .anyMatch(e -> e.body().get("disabled").asBoolean()));
        List<Event> stops = of("lsp.stopped");
        assertTrue(stops.getFirst().body().get("restarting").asBoolean(), stops.toString());
        assertEquals("crashed", stops.getFirst().body().get("reason").asText());
        assertTrue(
                stops.getLast().body().get("message").asText().contains("exit")
                        || stops.getLast().body().get("message").asText().contains("ended"),
                stops.toString());
        String later = step(l, 2, "a.fake", "y\n");
        assertTrue(later.contains("- fake (python3): off for this session: it stopped twice; last: "), later);
        assertEquals("", step(l, 3, "a.fake", "z\n"), "said once");
        assertEquals(2, of("process.started").size(), "started twice, never a third time");
        assertTrue(String.join("\n", l.describe()).contains("off for this session: it stopped twice"));
    }

    /** AC-06: initialize that never answers is a failed start, within the server's start limit. */
    @Test
    void aServerThatNeverAnswersFailsItsStart() throws Exception {
        LanguageServers l = servers(", \"start\": \"5s\", \"wait\": \"1s\"", true, "--no-init");
        step(l, 1, "a.fake", "x\n");
        Await.until("the failed start", () -> !of("lsp.stopped").isEmpty());
        assertTrue(
                of("lsp.stopped").getFirst().body().get("message").asText().contains("initialize took longer than 5 s"),
                of("lsp.stopped").toString());
    }

    /**
     * Spec 202: CI's "Failed to close extension context" after {@link #aServerThatNeverAnswersFailsItsStart}: the failed
     * start restarts the server, and that start was still running when close returned. It went on to make the server's
     * cache folder in the test's home while JUnit deleted it, and its process outlived the close. Here the start waits
     * until close has stopped the server; close must not return before the start is over and its process gone.
     */
    @Test
    void aStartStillRunningWhenTheSessionClosesLeavesNothing() throws Exception {
        LanguageServers l = servers("", true);
        java.util.concurrent.CountDownLatch starting = new java.util.concurrent.CountDownLatch(1);
        l.beforeStart = () -> {
            starting.countDown();
            long end = System.nanoTime() + Duration.ofSeconds(20).toNanos();
            // Spins rather than Await: the old close interrupted this thread, and the start must still go on.
            while (of("lsp.stopped").stream()
                            .noneMatch(e -> e.body().path("reason").asText().equals("exit"))
                    && System.nanoTime() < end) {
                Thread.onSpinWait();
            }
        };
        Thread edit = Thread.ofPlatform().start(() -> {
            try {
                step(l, 1, "a.fake", "x\n");
            } catch (Exception e) {
                // the close ends the step's wait
            }
        });
        assertTrue(starting.await(20, java.util.concurrent.TimeUnit.SECONDS), "the start began");
        l.close();
        List<Event> started = of("process.started");
        assertFalse(started.isEmpty(), "the start had run by the time close returned");
        assertEquals(started.size(), of("process.completed").size(), "every process it started is gone: " + events);
        assertTrue(
                ProcessHandle.current()
                        .descendants()
                        .noneMatch(p -> p.info().commandLine().orElse("").contains("fake_lsp_server.py")),
                "no language server outlives the close");
        edit.join(Duration.ofSeconds(20));
    }

    /** AC-02: a server over its memory limit is killed and reported; idle servers stop and start again on the next edit. */
    @Test
    void limitsAndIdle() throws Exception {
        LanguageServers l = servers(", \"memory\": \"64MB\"", true, "--hog", "200");
        step(l, 1, "a.fake", "x\n");
        Await.until("the memory limit", () -> {
            l.watchOnce();
            return of("lsp.stopped").stream()
                    .anyMatch(e -> e.body().get("reason").asText().equals("limit"));
        });
        assertTrue(of("lsp.stopped")
                .getFirst()
                .body()
                .get("message")
                .asText()
                .startsWith("it used more than 64 MB of memory"));

        LanguageServers idle = servers("", true);
        step(idle, 1, "b.fake", "x\n");
        idle.watchAt(System.nanoTime() + Duration.ofMinutes(16).toNanos());
        Await.until(
                "the idle stop",
                () -> of("lsp.stopped").stream()
                        .anyMatch(e -> e.body().get("reason").asText().equals("idle")));
        assertTrue(idle.processes().isEmpty());
        String again = step(idle, 2, "b.fake", "ERROR\n");
        assertTrue(again.contains("1 error"), "an edit starts it again: " + again);
    }

    @Test
    void overLimitNamesTheSetting() throws Exception {
        LanguageServerSettings.Server s = Settings.parse(
                        "{\"languageServers\": {\"fake\": {\"command\": \"x\", \"files\": [\"*.f\"],"
                                + " \"memory\": \"128MB\", \"cpu\": \"10s\"}}}",
                        "t")
                .languageServers()
                .servers()
                .get("fake");
        assertNull(LanguageServers.overLimit(s, new ProcessUsage.Reading(100L << 20, Duration.ofSeconds(9))));
        assertEquals(
                "it used more than 128 MB of memory (languageServers.fake.memory)",
                LanguageServers.overLimit(s, new ProcessUsage.Reading(129L << 20, Duration.ZERO)));
        assertEquals(
                "it used more than 10s of CPU time (languageServers.fake.cpu)",
                LanguageServers.overLimit(s, new ProcessUsage.Reading(-1, Duration.ofSeconds(11))));
    }

    /** AC-04: /lsp off stops the servers and nothing starts; on lets the next edit start one. */
    @Test
    void offAndOn() throws Exception {
        LanguageServers l = servers("", true);
        step(l, 1, "a.fake", "x\n");
        List<ProcessHandle> before = l.processes();
        assertEquals(1, before.size());
        l.turn(false, "user");
        assertTrue(l.processes().isEmpty());
        Await.until("the server to end", () -> before.stream().noneMatch(ProcessHandle::isAlive));
        assertEquals("", step(l, 2, "a.fake", "ERROR\n"));
        assertTrue(l.describe().getFirst().contains("off for this session"));
        l.turn(true, "user");
        assertTrue(step(l, 3, "a.fake", "ERROR\n").contains("1 error"));
        assertEquals(2, of("lsp.toggled").size());
    }

    /** D-202: servers may run a project's code, so an untrusted project starts none. */
    @Test
    void anUntrustedProjectStartsNone() throws Exception {
        LanguageServers l = servers("", false);
        assertEquals("", step(l, 1, "a.fake", "ERROR\n"));
        assertTrue(of("process.started").isEmpty());
        assertTrue(l.describe().getFirst().contains("untrusted project"));
        assertFalse(l.any());
    }

    /** AC-07: the session's end stops every server and its process tree; nothing is left behind. */
    @Test
    void closeLeavesNoProcess() throws Exception {
        LanguageServers l = servers("", true);
        step(l, 1, "a.fake", "x\n");
        List<ProcessHandle> tree = new ArrayList<>();
        for (ProcessHandle p : l.processes()) {
            tree.add(p);
            p.descendants().forEach(tree::add);
        }
        assertFalse(tree.isEmpty());
        l.close();
        Await.until("every process to end", () -> tree.stream().noneMatch(ProcessHandle::isAlive));
        assertTrue(of("lsp.stopped").stream()
                .anyMatch(e -> e.body().get("reason").asText().equals("exit")));
    }

    /** AC-02: the server runs in the OS sandbox: the home's hidden files (spec 177) read as nothing. */
    @Test
    void theServerCantReadHiddenHomeFiles() throws Exception {
        Path key = Files.createDirectories(home.resolve(".ssh")).resolve("id_ed25519");
        Files.writeString(key, "CANARY-SECRET-166");
        Path npmrc = Files.writeString(home.resolve(".npmrc"), "//registry/:_authToken=CANARY-TOKEN-166");
        for (Path p : List.of(key, npmrc)) {
            LanguageServers l = servers("", true, "--read", p.toString());
            String out = step(l, 1, "a.fake", "x\n");
            assertTrue(out.contains("warning: read "), out);
            assertFalse(out.contains("CANARY"), "the server read a hidden file: " + out);
            l.close();
        }
    }

    /** Spec 225, AC-04: when the project file has an error, a file without diagnostics says that instead of "later". */
    @Test
    void aProjectThatDoesntLoadSaysWhy() throws Exception {
        Files.writeString(ws.resolve("fake.root"), "x\n");
        LanguageServers l = servers(", \"wait\": \"1s\"", true, "--project-error");
        String out = step(l, 1, "a.fake", "fine\n");
        assertTrue(out.contains("fake.root:1:1: error: Plugin p:1 could not be resolved"), out);
        String again = step(l, 2, "a.fake", "still fine\n");
        assertTrue(
                again.contains(
                        "no diagnostics yet within 1.0 s; the server couldn't load the project: fake.root:1:1: error: "
                                + "Plugin p:1 could not be resolved"),
                again);
        assertFalse(again.contains("come with a later step"), again);
    }

    /** Spec 225, AC-04: only an error about something Maven hasn't downloaded says how to get it. */
    @Test
    void onlyAMissingArtifactSaysHowToGetIt() {
        Path pom = Path.of("/w/pom.xml");
        String plugin =
                "CoreException: Could not calculate build plan: Plugin org.apache.maven.plugins:maven-compiler-plugin"
                        + ":3.15.0 or one of its dependencies could not be resolved:\n\tThe following artifacts";
        for (String m : List.of(
                plugin,
                "Offline / Missing artifact org.apache.commons:commons-lang3:jar:3.18.0",
                "Project build error: Non-resolvable parent POM for a:a:1: The following artifacts could not be resolved:"
                        + " org.springframework.boot:spring-boot-starter-parent:pom:3.5.0 (absent): Cannot access central")) {
            assertTrue(LanguageServers.missesFromMaven(pom, error(m)), m);
            assertFalse(LanguageServers.missesFromMaven(Path.of("/w/A.java"), error(m)), "not a pom.xml");
        }
        for (String m : List.of(
                "Project build error: Non-parseable POM /w/pom.xml: unexpected character",
                "Project build error: 'dependencies.dependency.version' for a:b:jar is missing.",
                "Plugin execution not covered by lifecycle configuration: a:b:1:run (execution: default, phase: compile)",
                "Plugin $(run this):b:1 or one of its dependencies could not be resolved",
                "Missing artifact ; run `this`:b:1",
                "x".repeat(5000) + plugin)) {
            assertFalse(LanguageServers.missesFromMaven(pom, error(m)), m);
        }
    }

    private static LspServer.Diagnostic error(String message) {
        return new LspServer.Diagnostic(1, 1, 1, message, "Java", "0");
    }

    /** Spec 225, AC-04: a step whose Maven project misses a plugin says how to get it, each time, in one line. */
    @Test
    void aStepSaysHowToGetAMissingPlugin() throws Exception {
        Files.writeString(ws.resolve("pom.xml"), "x\n");
        LanguageServers l =
                servers(", \"wait\": \"1s\", \"rootMarkers\": [\"pom.xml\"]", true, "--project-error", "--maven-error");
        for (int n = 1; n <= 2; n++) {
            String out = step(l, n, "a.fake", "fine\n");
            assertTrue(out.contains("Plugin g:a:1 or one of its dependencies could not be resolved"), out);
            assertEquals(2, out.split(java.util.regex.Pattern.quote(LanguageServers.GET_MISSING), -1).length, out);
        }
        String why = assertThrows(
                        CodeEdits.Failed.class,
                        () -> l.code().rename(ws.resolve("a.fake"), null, null, "foo", "bar", WordSearch.in(ws)))
                .getMessage();
        assertTrue(why.contains(LanguageServers.GET_MISSING), why);
    }

    /** Spec 225, AC-04: a long stack trace gives its cause, not its last frames. */
    @Test
    void aStackTraceGivesItsCause() {
        String frames = "\tat org.eclipse.equinox.launcher.Main.run(Main.java:1415)\n".repeat(20);
        assertEquals(
                "java.io.FileNotFoundException: /home/u/.eclipse/x.log (Read-only file system)",
                LspServer.cause(
                        "Picked up JAVA_TOOL_OPTIONS: -Dx\nAn exception occurred while writing to the platform log:\n"
                                + "java.io.FileNotFoundException: /home/u/.eclipse/x.log (Read-only file system)\n"
                                + frames
                                + "Logging to the console instead.\n"));
        assertEquals(
                "Caused by: java.nio.file.FileSystemException: /home/u/.m2: Read-only",
                LspServer.cause("java.io.UncheckedIOException: x\n" + frames
                        + "Caused by: java.nio.file.FileSystemException: /home/u/.m2: Read-only\n" + frames));
        assertEquals("short", LspServer.cause("short"));
        String words = "no error named here ".repeat(40);
        assertEquals("…" + words.substring(words.length() - 300), LspServer.cause(words));
    }

    /**
     * Spec 225, AC-05: a folder of the home that an entry's variable names, as Go's module cache, can be read and not
     * written, and a hidden folder stays hidden, by its name or through a link.
     */
    @Test
    void aVariableNamingAHomeFolderMakesItReadableOnly() throws Exception {
        // Outside /tmp, which is private to the sandbox and has its own rules.
        Path base = Files.createDirectories(
                Path.of("target").toAbsolutePath().resolve("readable-home-" + System.nanoTime()));
        home = Files.createDirectories(base.resolve("home")).toRealPath();
        ws = Files.createDirectories(base.resolve("ws")).toRealPath();
        script = Files.copy(script, ws.resolve("fake_lsp_server.py"));
        runner = new ProcessRunner(
                bus,
                () -> MAIN,
                4000,
                ChildSandbox.detect(
                        ChildSandbox.Policy.forSession(ws, Files.createDirectories(base.resolve("ctmp")), home)));
        Path mod = Files.createDirectories(home.resolve("go/pkg/mod"));
        Files.writeString(mod.resolve("dep.txt"), "DEP");
        Files.createDirectories(home.resolve(".ssh"));
        Files.writeString(home.resolve(".ssh/id"), "CANARY");
        Files.createSymbolicLink(home.resolve("linked"), home.resolve(".ssh"));
        String env =
                ", \"env\": {\"GOMODCACHE\": \"{home}/go/pkg/mod\", \"L\": \"{home}/linked\", \"S\": \"{home}/.ssh\"}";
        String out = step(servers(env, true, "--read", "$GOMODCACHE/dep.txt"), 1, "a.fake", "x\n");
        assertTrue(out.contains("read content 'DEP'"), out);
        for (String p : List.of("$S/id", "$L/id")) {
            String hidden = step(servers(env, true, "--read", p), 1, "a.fake", "x\n");
            assertTrue(hidden.contains("warning: read "), hidden);
            assertFalse(hidden.contains("CANARY"), p + ": " + hidden);
        }
        String wrote = step(servers(env, true, "--write", "$GOMODCACHE/new.txt"), 1, "a.fake", "x\n");
        assertTrue(wrote.contains("write refused"), wrote);
        assertFalse(Files.exists(mod.resolve("new.txt")));
    }

    /**
     * Spec 225: the host reads a server's files again, on a change, for a request and after a restart, without following
     * links: neither the file nor a folder above it. Files the agent edited ({@code b.fake}) and files opened only for a
     * rename ({@code c.fake}).
     */
    @CsvSource({"d/b.fake, false", "d/b.fake, true", "d, false", "d, true", "d/c.fake, false", "d/c.fake, true"})
    @ParameterizedTest
    void aServersFilesAreReadWithoutFollowingLinks(String swapped, boolean exits) throws Exception {
        Path outside = Files.createDirectories(tmp.resolve("outside"));
        Files.writeString(outside.resolve("b.fake"), "foo CANARY\n");
        Files.writeString(outside.resolve("c.fake"), "foo CANARY\n");
        Path target = swapped.equals("d") ? outside : outside.resolve(swapped.substring(2));
        Path log = Files.createFile(ws.resolve("received.log"));
        List<String> args = new ArrayList<>(List.of("--log", log.toString(), "--swap", swapped + "=" + target));
        if (exits) {
            args.add("--exit-after-swap");
        }
        LanguageServers l = servers(", \"wait\": \"2s\"", true, args.toArray(String[]::new));
        Files.createDirectories(ws.resolve("d"));
        Files.writeString(ws.resolve("d/c.fake"), "foo()\n");
        step(l, 1, "a.fake", "def foo\n");
        step(l, 2, "d/b.fake", "foo()\n");
        try {
            l.code().rename(ws.resolve("a.fake"), null, null, "foo", "bar", WordSearch.in(ws));
        } catch (CodeEdits.Failed | WorkspaceEdits.Refused e) {
            // It ended, or its edit names a file that is a link now.
        }
        assertTrue(Files.isSymbolicLink(ws.resolve(swapped)), "a link is there now");
        if (exits) {
            Await.until("the restart", () -> of("lsp.started").size() == 2);
        }
        step(l, 3, "a.fake", "def foo\n\n");
        for (String f : List.of("d/b.fake", "d/c.fake")) {
            l.beginStep("main");
            bus.publish(MAIN, "file.changed", Json.object().put("path", f).put("diff", ""));
            l.afterStep(MAIN, 4, () -> false);
            try {
                l.code().actions(ws.resolve(f), 1, null, null, null, null);
            } catch (CodeEdits.Failed e) {
                assertFalse(e.getMessage().contains("CANARY"), e.getMessage());
            }
        }
        step(l, 5, "a.fake", "def foo\n");
        String got = Files.readString(log);
        assertTrue(got.contains("foo()"), got);
        assertFalse(got.contains("CANARY"), got);
    }

    /** Spec 225: a file the agent may no longer read isn't sent to a server again, on a change or after a restart. */
    @ValueSource(booleans = {false, true})
    @ParameterizedTest
    void aServersFilesAreReadUnderTheAgentsPolicy(boolean exits) throws Exception {
        Path log = Files.createFile(ws.resolve("received.log"));
        List<String> args = new ArrayList<>(List.of("--log", log.toString()));
        if (exits) {
            Files.writeString(ws.resolve("x"), "");
            args.addAll(List.of("--swap", "x=a.fake", "--exit-after-swap"));
        }
        LanguageServers l = servers("", true, args.toArray(String[]::new));
        step(l, 1, "a.fake", "def foo\n");
        Path b = ws.resolve("b.fake");
        step(l, 2, "b.fake", "foo()\n");
        readable = f -> !f.equals(b);
        Files.writeString(b, "foo CANARY\n");
        if (exits) {
            assertThrows(
                    CodeEdits.Failed.class,
                    () -> l.code().rename(ws.resolve("a.fake"), null, null, "foo", "bar", WordSearch.in(ws)));
            Await.until("the restart", () -> of("lsp.started").size() == 2);
        }
        String out = step(l, 3, "b.fake", "foo CANARY\n");
        assertFalse(out.contains("no diagnostics yet"), "nothing to wait for: " + out);
        assertThrows(CodeEdits.Failed.class, () -> l.code().actions(b, 1, null, null, null, null));
        step(l, 4, "a.fake", "def foo\n\n");
        assertFalse(Files.readString(log).contains("CANARY"), Files.readString(log));
    }

    /** How a file comes up before the host reads it for a server. */
    enum CameUp {
        CHANGED,
        ASKED_ABOUT,
        SEARCHED,
        NAMED_BY_THE_SERVER,
        REOPENED
    }

    /**
     * Spec 225: a server gets nothing from the host that its own sandbox hides, whichever way the file comes up.
     */
    @EnumSource(CameUp.class)
    @ParameterizedTest
    void aFileTheServersSandboxHidesIsntSentToIt(CameUp how) throws Exception {
        Path log = Files.createFile(ws.resolve("received.log"));
        Path extra = Files.writeString(ws.resolve("extra.json"), "[]");
        Path target = Files.createDirectories(ws.resolve("certs")).resolve("current.fake");
        List<String> args = new ArrayList<>(
                List.of("--log", log.toString(), "--extra", extra.toString(), "--read", target.toString()));
        boolean reopened = how == CameUp.REOPENED;
        if (reopened) {
            args.addAll(List.of("--swap", "x=a.fake", "--exit-after-swap"));
            Files.writeString(ws.resolve("x"), "");
        } else {
            Files.createSymbolicLink(ws.resolve("server.pem"), Path.of("certs/current.fake"));
        }
        Files.writeString(target, reopened ? "foo()\n" : "foo CANARY\n");
        LanguageServers l = servers("", true, args.toArray(String[]::new));
        String first = step(l, 1, "a.fake", "def foo\n");
        assertTrue(first.contains("warning: read "), first);
        assertFalse(first.contains("CANARY"), "its sandbox hides the file: " + first);
        CodeEdits.Project none = word -> new CodeEdits.Uses(List.of(), List.of(), true);
        switch (how) {
            case CHANGED -> {
                String out = step(l, 2, "certs/current.fake", "foo CANARY\n");
                assertEquals("", out, "nothing to wait for");
            }
            case ASKED_ABOUT -> {
                String why = assertThrows(
                                CodeEdits.Failed.class, () -> l.code().actions(target, 1, null, null, null, null))
                        .getMessage();
                assertTrue(why.contains("certs/current.fake can't be opened in the server"), why);
            }
            case SEARCHED -> l.code().rename(ws.resolve("a.fake"), null, null, "foo", "bar", WordSearch.in(ws));
            case NAMED_BY_THE_SERVER -> {
                Files.writeString(
                        extra,
                        "[{\"textDocument\": {\"uri\": \"{root}/certs/current.fake\", \"version\": null}, \"edits\": []}]");
                l.code().rename(ws.resolve("a.fake"), null, null, "foo", "bar", none);
            }
            case REOPENED -> {
                step(l, 2, "certs/current.fake", "foo()\n");
                Files.createSymbolicLink(ws.resolve("server.pem"), Path.of("certs/current.fake"));
                assertThrows(
                        CodeEdits.Failed.class,
                        () -> l.code().rename(ws.resolve("a.fake"), null, null, "foo", "bar", none));
                // It started again, in a sandbox that hides what the link leads to.
                Await.until("the restart", () -> of("lsp.started").size() == 2);
                Files.writeString(target, "foo CANARY\n");
                step(l, 3, "certs/current.fake", "foo CANARY\n");
            }
        }
        step(l, 3, "a.fake", "def foo\n\n");
        String got = Files.readString(log);
        assertTrue(got.contains("a.fake"), got);
        assertFalse(got.contains("CANARY"), got);
        assertEquals(
                reopened ? 1 : 0, got.split("current\\.fake", -1).length - 1, "only the first server had it: " + got);
    }

    /** Spec 225: a file a server's answer names is opened in it only when it is one of the files it checks. */
    @Test
    void aFileOfAnotherTypeTheServerNamesIsntSentToIt() throws Exception {
        Path log = Files.createFile(ws.resolve("received.log"));
        Path extra = Files.writeString(
                ws.resolve("extra.json"),
                "[{\"textDocument\": {\"uri\": \"{root}/notes.txt\", \"version\": null}, \"edits\": []}]");
        Files.writeString(ws.resolve("notes.txt"), "foo CANARY\n");
        LanguageServers l = servers("", true, "--log", log.toString(), "--extra", extra.toString());
        step(l, 1, "a.fake", "def foo\n");
        l.code().rename(ws.resolve("a.fake"), null, null, "foo", "bar", WordSearch.in(ws));
        assertFalse(Files.readString(log).contains("CANARY"), Files.readString(log));
    }

    /**
     * Spec 225: a server can't have the host move or change a file its sandbox hides: at another name the sandbox would
     * no longer hide it.
     */
    @ValueSource(
            strings = {
                "{\"kind\": \"rename\", \"oldUri\": \"{root}/certs/current.fake\", \"newUri\": \"{root}/open.fake\"}",
                "{\"textDocument\": {\"uri\": \"{root}/certs/current.fake\", \"version\": null}, \"edits\": [{\"range\":"
                        + " {\"start\": {\"line\": 0, \"character\": 0}, \"end\": {\"line\": 0, \"character\": 0}},"
                        + " \"newText\": \"x\"}]}"
            })
    @ParameterizedTest
    void aServerCantChangeAFileItsSandboxHides(String change) throws Exception {
        Path extra = Files.writeString(ws.resolve("extra.json"), "[" + change + "]");
        Files.writeString(Files.createDirectories(ws.resolve("certs")).resolve("current.fake"), "CANARY\n");
        Files.createSymbolicLink(ws.resolve("server.pem"), Path.of("certs/current.fake"));
        LanguageServers l = servers("", true, "--extra", extra.toString());
        step(l, 1, "a.fake", "def foo\n");
        String why = assertThrows(
                        WorkspaceEdits.Refused.class,
                        () -> l.code().rename(ws.resolve("a.fake"), null, null, "foo", "bar", WordSearch.in(ws)))
                .getMessage();
        assertTrue(why.contains("certs/current.fake") && why.contains("sandbox hides"), why);
    }
}
