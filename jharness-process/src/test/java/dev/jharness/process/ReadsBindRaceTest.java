package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 201 (threat model F-13): a {@code reads} path, a {@code processes.readable} folder or a deny-listed workspace file
 * read back, swapped for a link to a hidden key after JHarness checked it and right before the child starts, shows the
 * child nothing hidden. On Linux bubblewrap binds the descriptor JHarness opened without following links; on macOS
 * Seatbelt decides each access by the path it resolves to.
 */
class ReadsBindRaceTest {

    @TempDir
    Path tmp;

    Path ws;
    Path childTmp;
    Path home;
    Path base;

    @BeforeEach
    void setUp() throws Exception {
        ws = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        childTmp = Files.createDirectories(tmp.resolve("child-tmp")).toRealPath();
        base = Files.createTempDirectory(
                        Files.createDirectories(Path.of("target", "sandbox-test"))
                                .toAbsolutePath(),
                        "race-")
                .toRealPath();
        home = Files.createDirectories(base.resolve("home")).toRealPath();
        Files.createDirectories(home.resolve(".ssh"));
        Files.writeString(home.resolve(".ssh/id_ed25519"), "SECRET-KEY\n");
    }

    @AfterEach
    void removeBase() throws Exception {
        try (var w = Files.walk(base)) {
            for (Path f : w.sorted(java.util.Comparator.reverseOrder()).toList()) {
                Files.deleteIfExists(f);
            }
        }
    }

    private ChildSandbox sandbox(Path... readable) {
        ChildSandbox s = ChildSandbox.detect(
                ChildSandbox.Policy.forSession(ws, childTmp, home).withReadable(List.of(readable)));
        assumeTrue(s.available(), "no OS sandbox here: " + s.reason());
        return s;
    }

    private Executable script(String body) throws Exception {
        Path f = ws.resolve("script-" + System.nanoTime() + ".sh");
        Files.writeString(f, "#!/bin/bash\n" + body + "\n");
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rwx------"));
        return new Executable("script", f);
    }

    /** Moves {@code p} aside and puts a link to {@code target} in its place. */
    private static Runnable swap(Path p, Path target) {
        return () -> {
            try {
                Files.move(p, p.resolveSibling(p.getFileName() + ".checked"));
                Files.createSymbolicLink(p, target);
            } catch (java.io.IOException e) {
                throw new java.io.UncheckedIOException(e);
            }
        };
    }

    /** On Linux the file that was checked is what the child reads: bubblewrap bound its descriptor. */
    private static void linuxSees(String output, String... checkedOrRefused) {
        if (ChildSandbox.Mechanism.BUBBLEWRAP.wire().equals(mechanismHere())) {
            assertTrue(
                    java.util.Arrays.stream(checkedOrRefused).anyMatch(output::contains),
                    "the checked file is bound: " + output);
        }
    }

    private static String mechanismHere() {
        return System.getProperty("os.name", "").startsWith("Linux") ? ChildSandbox.Mechanism.BUBBLEWRAP.wire() : "";
    }

    private String run(ChildSandbox s, ChildSandbox.Grants g, Runnable beforeStart, String body) throws Exception {
        ProcessRunner runner = new ProcessRunner(new EventBus("s-race"), () -> Origin.main(1), 30_000, s);
        runner.beforeStart(beforeStart);
        return runner.run(script(body), List.of(), ws, Duration.ofSeconds(20), Map.of(), g)
                .output();
    }

    /**
     * The link, relative so it resolves inside the child's root too, leads to another deny-listed workspace file, which the
     * child sees as an empty stand-in: bubblewrap followed the link on the host and bound the real file over that stand-in.
     */
    @Test
    void aReadBackWorkspaceFileSwappedForALinkShowsNothingHidden() throws Exception {
        Files.writeString(ws.resolve(".env"), "PUBLIC-ENV\n");
        Files.writeString(ws.resolve("server.pem"), "SECRET-PEM\n");
        var g = new ChildSandbox.Grants(List.of(), false)
                .withReads(new ChildSandbox.Reads(List.of(), List.of(".env"), false));
        String o = run(sandbox(), g, swap(ws.resolve(".env"), Path.of("server.pem")), "cat .env server.pem 2>&1");
        assertFalse(o.contains("SECRET-PEM"), "the link's target came in: " + o);
        // The bind's place is the same path, which the swap made a link too: bubblewrap binds the checked file and,
        // seeing
        // it landed elsewhere, stops before the program runs.
        linuxSees(o, "PUBLIC-ENV", "Race condition binding dirfd");
    }

    @Test
    void aReadsEntryInAHiddenFolderSwappedForALinkShowsNothingHidden() throws Exception {
        Path gh = Files.createDirectories(home.resolve(".config/gh"));
        Files.writeString(gh.resolve("hosts.yml"), "SECRET-GH\n");
        Files.writeString(gh.resolve("config.yml"), "PUBLIC-GH\n");
        var g = new ChildSandbox.Grants(List.of(), false)
                .withReads(new ChildSandbox.Reads(List.of(gh.resolve("config.yml")), List.of(), false));
        String o = run(
                sandbox(),
                g,
                swap(gh.resolve("config.yml"), gh.resolve("hosts.yml")),
                "cat " + gh.resolve("config.yml"));
        assertFalse(o.contains("SECRET-GH"), "the link's target came in: " + o);
        linuxSees(o, "PUBLIC-GH");
    }

    @Test
    void aReadsEntryInTheRootSwappedForALinkShowsNothingHidden() throws Exception {
        Path notes = Files.createDirectories(home.resolve("notes"));
        Files.writeString(notes.resolve("a.txt"), "PUBLIC-NOTES\n");
        var g = new ChildSandbox.Grants(List.of(), false)
                .withReads(new ChildSandbox.Reads(List.of(notes), List.of(), false));
        String o = run(
                sandbox(),
                g,
                swap(notes, home.resolve(".ssh")),
                "cat " + notes.resolve("id_ed25519") + " " + notes.resolve("a.txt") + " 2>&1");
        assertFalse(o.contains("SECRET-KEY"), "the link's target came in: " + o);
        linuxSees(o, "PUBLIC-NOTES");
    }

    @Test
    void aReadableFolderSwappedForALinkShowsNothingHidden() throws Exception {
        Path data = Files.createDirectories(home.resolve("data"));
        Files.writeString(data.resolve("a.txt"), "PUBLIC-DATA\n");
        String o = run(
                sandbox(data),
                ChildSandbox.Grants.NONE,
                swap(data, home.resolve(".ssh")),
                "cat " + data.resolve("id_ed25519") + " " + data.resolve("a.txt") + " 2>&1");
        assertFalse(o.contains("SECRET-KEY"), "the link's target came in: " + o);
        linuxSees(o, "PUBLIC-DATA");
    }

    @Test
    void readBacksBoundByDescriptorAreSeenAndReadOnly() throws Exception {
        Files.writeString(ws.resolve(".env"), "PUBLIC-ENV\n");
        Path notes = Files.createDirectories(home.resolve("notes"));
        Files.writeString(notes.resolve("a.txt"), "PUBLIC-NOTES\n");
        ChildSandbox s = sandbox();
        var g = new ChildSandbox.Grants(List.of(), false)
                .withReads(new ChildSandbox.Reads(List.of(notes), List.of(".env"), false));
        String o = run(
                s,
                g,
                () -> {},
                String.join(
                        "\n",
                        "cat .env " + notes.resolve("a.txt"),
                        "echo changed > .env 2>/dev/null && echo WROTE-ENV",
                        "echo x > " + notes.resolve("b.txt") + " 2>/dev/null && echo WROTE-NOTES",
                        "true"));
        assertTrue(o.contains("PUBLIC-ENV") && o.contains("PUBLIC-NOTES"), o);
        assertFalse(o.contains("WROTE"), "read-backs are read-only: " + o);
        assertEquals("PUBLIC-ENV\n", Files.readString(ws.resolve(".env")));
        if (s.mechanism() == ChildSandbox.Mechanism.BUBBLEWRAP) {
            try (ChildSandbox.Launch l = s.prepare(List.of("/usr/bin/true"), ws, g, Map.of(), () -> {})) {
                assertTrue(l.byDescriptor(), "bound by descriptor: " + l.argv());
                assertTrue(
                        l.argv()
                                .containsAll(List.of(
                                        "--ro-bind-fd", ws.resolve(".env").toString(), notes.toString())),
                        l.argv().toString());
                int i = l.argv().indexOf(ws.resolve(".env").toString());
                assertFalse(l.argv().get(i - 1).equals(ws.resolve(".env").toString()), "not by path: " + l.argv());
            }
        }
    }

    @Test
    void aRunWithoutReadsHasNoDescriptors() throws Exception {
        ChildSandbox s = sandbox();
        try (ChildSandbox.Launch l =
                s.prepare(List.of("/usr/bin/true"), ws, ChildSandbox.Grants.NONE, Map.of(), () -> {})) {
            assertFalse(l.byDescriptor(), l.argv().toString());
            assertFalse(l.argv().contains("--ro-bind-fd"), l.argv().toString());
        }
        assertTrue(run(s, ChildSandbox.Grants.NONE, () -> {}, "echo plain-run").contains("plain-run"));
    }

    /** A path swapped for a link after the checks but before JHarness opens it refuses the run, with {@code process.refused}. */
    @Test
    void aPathSwappedBeforeItsOpenRefusesTheRun() throws Exception {
        ChildSandbox s = sandbox();
        assumeTrue(s.mechanism() == ChildSandbox.Mechanism.BUBBLEWRAP, "Linux only: Seatbelt opens nothing");
        Path notes = Files.createDirectories(home.resolve("notes"));
        var g = new ChildSandbox.Grants(List.of(), false)
                .withReads(new ChildSandbox.Reads(List.of(notes), List.of(), false));
        EventBus bus = new EventBus("s-race-open");
        List<String> refused = new java.util.concurrent.CopyOnWriteArrayList<>();
        bus.subscribe(e -> {
            if (e.type().equals("process.refused")) {
                refused.add(e.body().toString());
            }
        });
        ProcessRunner runner = new ProcessRunner(bus, () -> Origin.main(1), 30_000, s);
        java.util.concurrent.atomic.AtomicBoolean once = new java.util.concurrent.atomic.AtomicBoolean();
        Runnable swap = swap(notes, home.resolve(".ssh"));
        runner.beforeOpen(() -> {
            if (once.compareAndSet(false, true)) {
                swap.run();
            }
        });
        OperationException ex = assertThrows(
                OperationException.class,
                () -> runner.run(
                        script("cat " + notes.resolve("id_ed25519")),
                        List.of(),
                        ws,
                        Duration.ofSeconds(20),
                        Map.of(),
                        g));
        assertTrue(
                ex.getMessage().contains("a link is on its way now")
                        || ex.getMessage().contains("it is a link now"),
                ex.getMessage());
        assertEquals(1, refused.size(), refused.toString());
    }

    @Test
    void serversAndBackgroundRunsWithReadsWork() throws Exception {
        Files.writeString(ws.resolve(".env"), "PUBLIC-ENV\n");
        ChildSandbox s = sandbox();
        var g = new ChildSandbox.Grants(List.of(), false)
                .withReads(new ChildSandbox.Reads(List.of(), List.of(".env"), false));
        ProcessRunner runner = new ProcessRunner(new EventBus("s-race-live"), () -> Origin.main(1), 30_000, s);
        try (ProcessRunner.Live live = runner.start(
                script("read line; echo \"got $line\"; cat .env; echo to-stderr >&2"), List.of(), ws, Map.of(), g)) {
            live.stdin().write("hello\n".getBytes(java.nio.charset.StandardCharsets.UTF_8));
            live.stdin().flush();
            String out = new String(live.stdout().readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
            assertTrue(out.contains("got hello") && out.contains("PUBLIC-ENV"), out);
            assertEquals(0, live.awaitExit(Duration.ofSeconds(20)));
            assertTrue(live.stderr().contains("to-stderr"), live.stderr());
        }
        java.util.concurrent.CompletableFuture<ProcessRunner.Background> ended =
                new java.util.concurrent.CompletableFuture<>();
        ProcessRunner.Background bg = runner.startBackground(
                "p1", script("cat .env; exit 3"), List.of(), ws, Map.of(), g, 10_000, ended::complete);
        assertSame(bg, ended.get(20, java.util.concurrent.TimeUnit.SECONDS));
        assertEquals(3, bg.exitCode());
        assertTrue(bg.tail(1000).contains("PUBLIC-ENV"), bg.tail(1000));
    }

    /**
     * Review F2: where bubblewrap or the C library can't bind by descriptor, a {@code processes.readable} folder is bound by
     * path (said in the start-up notice) so every run still works; a tool's {@code reads} and read-backs are refused.
     */
    @Test
    void aReadableFolderIsBoundByPathWhereDescriptorsArentSupported() throws Exception {
        Path data = Files.createDirectories(home.resolve("data"));
        Files.writeString(data.resolve("a.txt"), "PUBLIC-DATA\n");
        Files.writeString(ws.resolve(".env"), "PUBLIC-ENV\n");
        ChildSandbox s = sandbox(data);
        assumeTrue(s.mechanism() == ChildSandbox.Mechanism.BUBBLEWRAP, "Linux only");
        ChildSandbox.descriptorBindsForTests("bubblewrap 0.6 has no --ro-bind-fd");
        try {
            assertTrue(run(s, ChildSandbox.Grants.NONE, () -> {}, "cat " + data.resolve("a.txt"))
                    .contains("PUBLIC-DATA"));
            try (ChildSandbox.Launch l =
                    s.prepare(List.of("/usr/bin/true"), ws, ChildSandbox.Grants.NONE, Map.of(), () -> {})) {
                assertFalse(l.byDescriptor(), l.argv().toString());
            }
            assertTrue(s.descriptorBindNotice().orElseThrow().contains("bubblewrap 0.6 has no --ro-bind-fd"));
            assertTrue(s.descriptorBindNotice().orElseThrow().contains("F-13"));
            var g = new ChildSandbox.Grants(List.of(), false)
                    .withReads(new ChildSandbox.Reads(List.of(), List.of(".env"), false));
            OperationException ex = assertThrows(OperationException.class, () -> run(s, g, () -> {}, "cat .env"));
            assertTrue(ex.getMessage().contains("bubblewrap 0.6 has no --ro-bind-fd"), ex.getMessage());
            var t = new ChildSandbox.Grants(List.of(), false)
                    .withReads(new ChildSandbox.Reads(List.of(data), List.of(), false));
            assertThrows(OperationException.class, () -> run(s, t, () -> {}, "cat " + data.resolve("a.txt")));
        } finally {
            ChildSandbox.descriptorBindsForTests(null);
        }
        assertTrue(s.descriptorBindNotice().isEmpty(), "this host binds by descriptor");
    }

    /** Review F3: as many read-back files as the deny list allows (more than 512) are bound by descriptor. */
    @Test
    void sixHundredReadBackFilesAreBound() throws Exception {
        for (int i = 0; i < 600; i++) {
            Path d = Files.createDirectories(ws.resolve("m/p" + i));
            Files.writeString(d.resolve(".env"), "E" + i + "\n");
        }
        var g = new ChildSandbox.Grants(List.of(), false)
                .withReads(new ChildSandbox.Reads(List.of(), List.of("**/.env"), false));
        String o = run(sandbox(), g, () -> {}, "cat m/p0/.env m/p599/.env");
        assertTrue(o.contains("E0") && o.contains("E599"), o);
    }
}
