package dev.jharness.lsp;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.LanguageServerSettings;
import dev.jharness.config.Settings;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.process.ChildSandbox;
import dev.jharness.process.Executables;
import dev.jharness.process.ProcessRunner;
import dev.jharness.testing.Await;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.TimeUnit;
import java.util.function.Function;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

/**
 * Spec 225: who holds a file open in a language server, and the order its texts go out in, when several agents and renames
 * use one server at once. Against the fake server (python3), with a reader the test can hold up.
 */
class LspServerTest {

    /** Rounds of each race: a few in every build, more on request. */
    static final int ROUNDS = Integer.getInteger("jharness.lsp.races", 300);

    @TempDir
    Path tmp;

    Path ws;
    Path log;
    LspServer server;
    /** How the host reads a file for the server; a test replaces it. */
    volatile Function<Path, String> reader = LspServerTest::text;

    @BeforeEach
    void setUp() throws Exception {
        var python = Executables.resolve("python3", Path.of("/nonexistent"));
        assumeTrue(python.isPresent(), "needs python3");
        Path home = Files.createDirectories(tmp.resolve("home"));
        ws = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        log = Files.createFile(ws.resolve("received.log"));
        Path script = ws.resolve("fake_lsp_server.py");
        try (InputStream in = getClass().getResourceAsStream("/fake_lsp_server.py")) {
            Files.write(script, in.readAllBytes());
        }
        ChildSandbox sandbox = ChildSandbox.detect(
                ChildSandbox.Policy.forSession(ws, Files.createDirectories(tmp.resolve("ctmp")), home));
        assumeTrue(sandbox.available(), "needs the OS sandbox");
        ProcessRunner runner = new ProcessRunner(new EventBus("test"), () -> new Origin("main", 1), 4000, sandbox);
        LanguageServerSettings.Server config = Settings.parse(
                        "{\"languageServers\": {\"fake\": {\"command\": \"python3\", \"files\": [\"*.fake\"]}}}",
                        "test")
                .languageServers()
                .servers()
                .get("fake");
        server = new LspServer(config, ws, f -> reader.apply(f), new LspServer.Events() {
            @Override
            public void ready(LspServer s, long durationMs) {}

            @Override
            public void ended(LspServer s, String why, String reason) {}
        });
        server.attach(runner.start(
                python.get(),
                List.of("-I", script.toString(), "--silent", "--log", log.toString()),
                ws,
                Map.of("PATH", "/usr/bin:/bin"),
                new ChildSandbox.Grants(List.of(), false, false)));
        assertEquals(LspServer.State.READY, server.awaitReady(System.nanoTime() + TimeUnit.SECONDS.toNanos(20)));
    }

    @AfterEach
    void tearDown() {
        if (server != null) {
            server.stop();
        }
    }

    private static String text(Path f) {
        try {
            return Files.readString(f);
        } catch (NoSuchFileException e) {
            return null;
        } catch (IOException e) {
            throw new java.io.UncheckedIOException(e);
        }
    }

    /** How a file's text goes out: after a step, before a request about it, for a rename. */
    enum Use {
        SYNC,
        ASK,
        BORROW
    }

    private void use(Use how, Path f, Set<Path> borrowed) {
        try {
            switch (how) {
                case SYNC -> server.sync(List.of(f));
                case ASK -> server.ensureSynced(f);
                case BORROW -> server.borrow(f, borrowed);
            }
        } catch (LspConnection.LspException e) {
            throw new IllegalStateException(e);
        }
    }

    /** The last text the server got of a file. */
    private String received(Path f) throws IOException {
        String last = null;
        for (String line : Files.readAllLines(log)) {
            JsonNode j = Json.parse(line);
            if (j.get(0).asText().equals(LspServer.uri(f))) {
                last = j.get(1).asText();
            }
        }
        return last;
    }

    /** A text read before another agent's change never goes out after it: the server's last text is the one on disk. */
    @EnumSource(Use.class)
    @ParameterizedTest
    void anOlderTextNeverGoesOutLast(Use how) throws Exception {
        Path f = Files.writeString(ws.resolve("a.fake"), "old\n");
        CountDownLatch read = new CountDownLatch(1);
        CountDownLatch changed = new CountDownLatch(1);
        Thread[] slow = new Thread[1];
        reader = p -> {
            String text = text(p);
            if (Thread.currentThread() == slow[0]) {
                read.countDown();
                try {
                    // Goes on when the other text is out, or when that one waits for this.
                    changed.await(1, TimeUnit.SECONDS);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            }
            return text;
        };
        slow[0] = Thread.ofPlatform().unstarted(() -> use(how, f, new LinkedHashSet<>()));
        slow[0].start();
        assertTrue(read.await(20, TimeUnit.SECONDS));
        Files.writeString(f, "new\n");
        server.sync(List.of(f));
        changed.countDown();
        slow[0].join();
        assertEquals("new\n", server.sent(f).text());
        Await.until("the server to have it", () -> {
            try {
                return "new\n".equals(received(f));
            } catch (IOException e) {
                return false;
            }
        });
    }

    /**
     * A rename holds a file until it gives it back, whatever happens to the file meanwhile: deleted, made again and opened
     * for another rename, it stays open until both are done.
     */
    @Test
    void aFileStaysOpenUntilEveryRenameThatBorrowedItIsDone() throws Exception {
        Path f = Files.writeString(ws.resolve("a.fake"), "one\n");
        for (boolean firstEndsFirst : new boolean[] {true, false}) {
            Set<Path> one = new LinkedHashSet<>();
            Set<Path> two = new LinkedHashSet<>();
            assertTrue(server.borrow(f, one));
            Files.delete(f);
            server.sync(List.of(f));
            assertNull(server.sent(f), "deleted, so closed");
            Files.writeString(f, "two\n");
            assertTrue(server.borrow(f, two));
            server.giveBack(firstEndsFirst ? one : two);
            assertNotNull(server.sent(f), "the other rename still needs it");
            server.giveBack(firstEndsFirst ? two : one);
            assertNull(server.sent(f), "nobody needs it");
        }
        // Given back twice counts once.
        Set<Path> one = new LinkedHashSet<>();
        Set<Path> two = new LinkedHashSet<>();
        server.borrow(f, one);
        server.borrow(f, one);
        server.borrow(f, two);
        server.giveBack(one);
        server.giveBack(one);
        assertNotNull(server.sent(f));
        server.giveBack(two);
        assertNull(server.sent(f));
    }

    /** A rename that gives a file back as an agent asks about it never closes it under that agent. */
    @Test
    void givingBackNeverClosesAFileAnAgentStartsToUse() throws Exception {
        Path f = Files.writeString(ws.resolve("a.fake"), "text\n");
        CyclicBarrier together = new CyclicBarrier(2);
        for (int i = 0; i < ROUNDS; i++) {
            reader = LspServerTest::text;
            Set<Path> borrowed = new LinkedHashSet<>();
            server.borrow(f, borrowed);
            CompletableFuture<Void> back = async(() -> {
                meet(together);
                server.giveBack(borrowed);
            });
            meet(together);
            assertEquals("text\n", server.ensureSynced(f).text());
            back.get(20, TimeUnit.SECONDS);
            assertNotNull(server.sent(f), "round " + i);
            reader = p -> null; // Closes it for the next round.
            server.sync(List.of(f));
        }
    }

    /** Two agents change a file and renames borrow it, all at once: the server ends with the text on disk. */
    @Test
    void theServerEndsWithTheTextOnDisk() throws Exception {
        Path f = Files.writeString(ws.resolve("a.fake"), "start\n");
        CyclicBarrier together = new CyclicBarrier(4);
        for (int i = 0; i < ROUNDS / 3; i++) {
            String round = "round " + i;
            var agents = List.of("x", "y").stream()
                    .map(who -> async(() -> {
                        meet(together);
                        try {
                            Path t = Files.writeString(ws.resolve(who), round + who + "\n");
                            Files.move(t, f, java.nio.file.StandardCopyOption.ATOMIC_MOVE);
                        } catch (IOException e) {
                            throw new java.io.UncheckedIOException(e);
                        }
                        server.sync(List.of(f));
                    }))
                    .toList();
            CompletableFuture<Void> rename = async(() -> {
                meet(together);
                Set<Path> borrowed = new LinkedHashSet<>();
                use(Use.BORROW, f, borrowed);
                server.giveBack(borrowed);
            });
            meet(together);
            use(Use.ASK, f, new LinkedHashSet<>());
            for (var a : agents) {
                a.get(20, TimeUnit.SECONDS);
            }
            rename.get(20, TimeUnit.SECONDS);
            assertEquals(Files.readString(f), server.sent(f).text(), round);
        }
        String last = Files.readString(f);
        Await.until("the server to have it", () -> {
            try {
                return last.equals(received(f));
            } catch (IOException e) {
                return false;
            }
        });
    }

    /** On a thread of its own: the common pool has too few on a small machine for all to meet. */
    private static CompletableFuture<Void> async(Runnable r) {
        return CompletableFuture.runAsync(
                r, task -> Thread.ofPlatform().daemon().start(task));
    }

    private static void meet(CyclicBarrier b) {
        try {
            b.await(20, TimeUnit.SECONDS);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }
}
