package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import dev.jharness.agent.Session;
import dev.jharness.config.Settings;
import dev.jharness.events.SessionLog;
import dev.jharness.testing.SimClock;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.BooleanSupplier;
import org.jline.terminal.Terminal;
import org.jline.terminal.impl.ExternalTerminal;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 171 (D-207): against a model server that answers HTTP 502, the terminal says what failed in words, shows the
 * retries in place, switches models during a retry wait, applies a queued /model after Esc, and keeps the message.
 *
 * <p>Spec 183 (D-219): the session runs on a simulated clock, so a retry wait ends only when the test moves time, and
 * the waiting line's seconds stand still: what the screen says no longer depends on how fast the machine draws it.
 */
@org.junit.jupiter.api.Timeout(value = 60, threadMode = org.junit.jupiter.api.Timeout.ThreadMode.SEPARATE_THREAD)
class TuiModelErrorsTest {

    @TempDir
    Path tmp;

    final ByteArrayOutputStream screen = new ByteArrayOutputStream();
    final Tui[] tui = new Tui[1];
    Keys input;
    HttpServer server;
    /** How the failing profile's server answers: 502, a 502 asking to wait 30 s, or no answer for 30 s. */
    volatile String failing = "502";

    final AtomicInteger failed = new AtomicInteger();
    /** What the session's waits read: the retry back-off and the waiting line's seconds. */
    final SimClock clock = new SimClock();
    /** Holds a "slow" answer until the test ends. */
    final java.util.concurrent.CountDownLatch done = new java.util.concurrent.CountDownLatch(1);

    @BeforeEach
    void start() throws IOException {
        server = HttpServer.create(new InetSocketAddress(java.net.InetAddress.getLoopbackAddress(), 0), 0);
        server.setExecutor(java.util.concurrent.Executors.newCachedThreadPool());
        server.createContext("/bad/", this::bad);
        server.createContext("/good/", TuiModelErrorsTest::good);
        server.start();
    }

    @AfterEach
    void stop() {
        done.countDown();
        server.stop(0);
        if (input != null) {
            input.check();
        }
    }

    private void bad(HttpExchange x) throws IOException {
        x.getRequestBody().readAllBytes();
        if (!x.getRequestURI().getPath().endsWith("/chat/completions")) {
            x.sendResponseHeaders(404, -1);
            x.close();
            return;
        }
        failed.incrementAndGet();
        if (failing.equals("slow")) {
            try {
                // A server that doesn't answer while the test runs, so the turn waits for the model.
                var _ = done.await(30, java.util.concurrent.TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
        if (failing.equals("wait")) {
            x.getResponseHeaders().add("retry-after", "30");
        }
        byte[] b = "<html>502 Bad Gateway</html>".getBytes(StandardCharsets.UTF_8);
        try {
            x.sendResponseHeaders(502, b.length);
            x.getResponseBody().write(b);
        } catch (IOException e) {
            // The client went away.
        }
        x.close();
    }

    private static void good(HttpExchange x) throws IOException {
        x.getRequestBody().readAllBytes();
        if (!x.getRequestURI().getPath().endsWith("/chat/completions")) {
            x.sendResponseHeaders(404, -1);
            x.close();
            return;
        }
        x.getResponseHeaders().add("content-type", "text/event-stream");
        x.sendResponseHeaders(200, 0);
        try (OutputStream o = x.getResponseBody()) {
            o.write(
                    ("data: {\"id\":\"chatcmpl-stub\",\"object\":\"chat.completion.chunk\",\"created\":1700000000,\"model\":\"m-1\","
                                    + "\"choices\":[{\"index\":0,\"delta\":{\"content\":\"From the good model.\"}}]}\n\n"
                                    + "data: {\"id\":\"chatcmpl-stub\",\"object\":\"chat.completion.chunk\",\"created\":1700000000,\"model\":\"m-1\","
                                    + "\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":5,\"completion_tokens\":4,\"total_tokens\":9}}\n\n"
                                    + "data: [DONE]\n\n")
                            .getBytes(StandardCharsets.UTF_8));
        }
    }

    private String settings(int retries, String maxWait) {
        String base = "http://127.0.0.1:" + server.getAddress().getPort();
        return "{\"model\":\"local\",\"models\":{"
                + "\"local\":{\"provider\":\"openai-compatible\",\"baseUrl\":\"" + base
                + "/bad/v1\",\"model\":\"q\",\"contextWindow\":32768,"
                + "\"retries\":" + retries + ",\"retryMaxWait\":\"" + maxWait + "\"},"
                + "\"good\":{\"provider\":\"openai-compatible\",\"baseUrl\":\"" + base
                + "/good/v1\",\"model\":\"g\",\"contextWindow\":32768}}}";
    }

    private Tui live(Object... keys) throws IOException {
        var raw = new org.jline.terminal.Attributes();
        raw.setInputFlag(org.jline.terminal.Attributes.InputFlag.ICRNL, false);
        Terminal t = new ExternalTerminal(
                null,
                "test",
                "xterm-256color",
                input = new Keys(keys),
                screen,
                StandardCharsets.UTF_8,
                Terminal.SignalHandler.SIG_DFL,
                false,
                raw,
                org.jline.terminal.Size.of(160, 40));
        tui[0] = new Tui(t, null, java.util.Map.of());
        return tui[0];
    }

    private String plain() {
        return screen.toString(StandardCharsets.UTF_8).replaceAll("\u001b(\\[[0-9;?>]*[a-zA-Z]|[78=>]|\\(.)", "");
    }

    private BooleanSupplier shows(String text) {
        return () -> plain().contains(text);
    }

    private Session open(String name, String settings) throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws-" + name));
        return Session.open(
                tmp.resolve("home-" + name),
                ws,
                Settings.parse(settings, "t"),
                "local",
                Session.Access.prompter(tui[0].prompter()).clock(clock));
    }

    /**
     * Once the model's request waits to be retried (on the simulated clock), moves time past the longest wait (1 s). The
     * wait it ended no longer counts as parked, so the next call waits for the next retry's wait.
     */
    private boolean retryWaitEnds() {
        if (clock.parked() == 0) {
            return false;
        }
        clock.advance(java.time.Duration.ofSeconds(1));
        return true;
    }

    /** Spec 183: the turn ended and the prompt reads again; exact, where {@link Keys#settled} waits out a grace time. */
    private boolean atPrompt() {
        Tui t = tui[0];
        return t != null && t.idle() && t.reading();
    }

    private String server() {
        return "127.0.0.1:" + server.getAddress().getPort();
    }

    @Test
    void retriesShowInPlaceThenTheFailureSaysWhatToDoAndKeepsTheMessage() throws Exception {
        live(
                "What is the status?\r",
                shows("retry 2 of 3 in 1s"),
                "typed meanwhile",
                (BooleanSupplier) this::retryWaitEnds,
                (BooleanSupplier) this::retryWaitEnds,
                shows("after 3 attempts"),
                (BooleanSupplier) this::atPrompt,
                "\u0015/exit\r");
        Path log;
        try (Session s = open("fail", settings(2, "1s"))) {
            log = s.logPath();
            tui[0].run(s);
            assertTrue(
                    s.loop().conversation().isEmpty(),
                    "the message left the conversation: " + s.loop().conversation());
        }
        String sc = plain();
        assertTrue(
                sc.contains("local at " + server() + " isn't answering properly (HTTP 502) · retry 2 of 3 in"),
                "the waiting line: " + sc);
        assertFalse(sc.contains("▸ local at"), "no line per retry on a live terminal: " + sc);
        assertTrue(
                sc.contains(
                        "✗ local at " + server()
                                + " isn't answering properly (HTTP 502), after 3 attempts. Check the server, or switch with /model NAME."),
                sc);
        assertTrue(sc.contains(Tui.KEPT), sc);
        assertFalse(sc.contains("[error"), sc);
        assertTrue(
                tui[0].historyLines().contains("What is the status?"),
                tui[0].historyLines().toString());
        assertEquals(3, failed.get());
        assertEquals(java.time.Duration.ofSeconds(2), clock.elapsed(), "two retry waits, each ended by the test");
        // The session log keeps each retry.
        assertEquals(
                2,
                SessionLog.read(log).stream()
                        .filter(e -> e.get("type").asText().equals("model.retry"))
                        .count());
    }

    @Test
    void modelDuringARetryWaitSwitchesAtOnce() throws Exception {
        failing = "wait";
        live(
                "hi\r",
                shows("retry 2 of 5 in"),
                "/model good\r",
                shows("From the good model."),
                (BooleanSupplier) this::atPrompt,
                "/exit\r");
        try (Session s = open("switch", settings(4, "60s"))) {
            tui[0].run(s);
            assertEquals("good", s.profile());
            assertEquals(
                    2,
                    s.loop().conversation().size(),
                    "one message, one answer: " + s.loop().conversation());
        }
        assertEquals(
                java.time.Duration.ZERO,
                clock.elapsed(),
                "the 30 s wait ended by the switch alone, with no time passing");
        String sc = plain();
        assertTrue(sc.contains("Switched to good; trying again with it."), sc);
        assertTrue(sc.contains("retry 2 of 5 in 30s"), "the server's 30 s, with no second gone: " + sc);
        assertEquals(1, failed.get(), "no second attempt to the failing server");
    }

    @Test
    void aQueuedModelAppliesAfterEsc() throws Exception {
        failing = "slow";
        live(
                "hi\r",
                shows("local is thinking"),
                "/model good\r",
                shows("will apply when this turn ends"),
                "\u001b",
                shows("Now using good."),
                (BooleanSupplier) this::atPrompt,
                "/exit\r");
        try (Session s = open("queued", settings(4, "60s"))) {
            tui[0].run(s);
            assertEquals("good", s.profile());
            assertTrue(
                    s.loop().conversation().isEmpty(), s.loop().conversation().toString());
        }
        String sc = plain();
        assertTrue(sc.contains("/model good will apply when this turn ends; Esc stops the turn now."), sc);
        assertTrue(sc.contains("Stopped while waiting for local to answer. Now using good."), sc);
        assertTrue(sc.contains(Tui.KEPT), sc);
        assertFalse(sc.contains("[interrupted]"), sc);
    }

    @Test
    void aBadNameIsSaidAtOnceAndNothingIsQueued() throws Exception {
        failing = "slow";
        live(
                "hi\r",
                shows("local is thinking"),
                "/model nope\r",
                shows("nope"),
                "\u001b",
                shows("Stopped while"),
                (BooleanSupplier) this::atPrompt,
                "/exit\r");
        try (Session s = open("bad", settings(4, "60s"))) {
            tui[0].run(s);
            assertEquals("local", s.profile());
        }
        assertFalse(plain().contains("will apply"), plain());
        assertFalse(plain().contains("Now using"), plain());
    }
}
