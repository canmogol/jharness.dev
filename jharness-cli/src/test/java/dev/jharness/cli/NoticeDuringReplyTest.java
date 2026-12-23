package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.agent.Session;
import dev.jharness.config.Settings;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.llm.ChatReply;
import dev.jharness.llm.ChatRequest;
import dev.jharness.llm.ModelException;
import dev.jharness.llm.ModelProvider;
import java.io.ByteArrayOutputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import java.util.function.Supplier;
import org.jline.terminal.Terminal;
import org.jline.terminal.impl.ExternalTerminal;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Release test 4, F-A07: a notice printed while a reply streams, from the prompt's thread or the browser's, leaves the
 * reply's text whole and in order.
 */
@org.junit.jupiter.api.Timeout(value = 60, threadMode = org.junit.jupiter.api.Timeout.ThreadMode.SEPARATE_THREAD)
class NoticeDuringReplyTest {

    private static final String BEFORE = "alpha bravo char";
    private static final String AFTER = "lie delta echo";

    @TempDir
    Path tmp;

    final ByteArrayOutputStream screen = new ByteArrayOutputStream();
    final Tui[] tui = new Tui[1];
    final CountDownLatch halfway = new CountDownLatch(1);
    final CountDownLatch rest = new CountDownLatch(1);
    Keys input;
    volatile Throwable failed;

    @org.junit.jupiter.api.AfterEach
    void keysRanThrough() {
        assertNull(failed, () -> "a browser request failed: " + failed);
        if (input != null) {
            input.check();
        }
    }

    /** A model whose first reply stops in the middle of a word until the test lets it go on; thinking text too. */
    private final class HalfwayModel implements ModelProvider {
        private final EventBus bus;
        private final Supplier<Origin> origin;
        private final boolean thinking;
        private int calls;

        HalfwayModel(EventBus bus, Supplier<Origin> origin, boolean thinking) {
            this.bus = bus;
            this.origin = origin;
            this.thinking = thinking;
        }

        @Override
        public String provider() {
            return "halfway";
        }

        @Override
        public String model() {
            return "halfway";
        }

        private void say(String text, Consumer<String> onDelta) {
            bus.publish(
                    origin.get(),
                    onDelta == null ? "model.thinking_delta" : "model.delta",
                    Json.object().put("text", text));
            if (onDelta != null) {
                onDelta.accept(text);
            }
        }

        @Override
        public ChatReply stream(ChatRequest request, Consumer<String> onDelta) throws ModelException {
            String text;
            if (calls++ == 0) {
                Consumer<String> to = thinking ? null : onDelta;
                say(BEFORE, to);
                halfway.countDown();
                try {
                    assertTrue(rest.await(30, java.util.concurrent.TimeUnit.SECONDS), "the test lets the reply go on");
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    throw new ModelException("interrupted");
                }
                say(AFTER, to);
                say("\n\nThe end.", onDelta);
                text = BEFORE + AFTER + "\n\nThe end.";
            } else {
                say("Second reply.", onDelta);
                text = "Second reply.";
            }
            bus.publish(
                    origin.get(),
                    "model.completed",
                    Json.object()
                            .put("provider", "halfway")
                            .put("model", "halfway")
                            .put("stopReason", "stop")
                            .put("inputTokens", 0)
                            .put("outputTokens", 0)
                            .put("text", text));
            return new ChatReply(text, "", "stop", 0, 0, 0, 0, 0);
        }

        @Override
        public void cancel() {}
    }

    private void live(Object... keys) throws Exception {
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
                org.jline.terminal.Size.of(200, 50));
        tui[0] = new Tui(t, null, java.util.Map.of());
    }

    private String plain() {
        return screen.toString(StandardCharsets.UTF_8).replaceAll("\u001b(\\[[0-9;?>]*[a-zA-Z]|[78=>]|\\(.)", "");
    }

    private BooleanSupplier shows(String text) {
        return () -> plain().contains(text);
    }

    // Read as a step among the other steps of live(...), so it stays a method.
    @SuppressWarnings("UnnecessaryLambda")
    private BooleanSupplier halfway() {
        return () -> halfway.getCount() == 0;
    }

    // Read as a step among the other steps of live(...), so it stays a method.
    @SuppressWarnings("UnnecessaryLambda")
    private BooleanSupplier goOn() {
        return () -> {
            rest.countDown();
            return true;
        };
    }

    private void run(String settings, boolean thinking) throws Exception {
        try (Session s = Session.open(
                tmp.resolve("home"),
                Files.createDirectories(tmp.resolve("ws")),
                Settings.parse(settings, "t"),
                Session.Access.prompter(tui[0].prompter()).trusted(true),
                (bus, turns) -> new HalfwayModel(bus, turns, thinking))) {
            tui[0].run(s);
        }
    }

    private void whole(String notice) {
        String sc = plain();
        int at = sc.indexOf(BEFORE + AFTER);
        assertTrue(at >= 0, "the line is whole: " + sc);
        assertTrue(sc.indexOf(notice) < at, "the notice came while the line was unfinished: " + sc);
        assertTrue(sc.indexOf("The end.") > at, "in order: " + sc);
        assertEquals(sc.indexOf("alpha bravo"), sc.lastIndexOf("alpha bravo"), "once: " + sc);
    }

    @Test
    void aCommandsNoticeLeavesTheReplyWhole() throws Exception {
        live(
                "go\r",
                halfway(),
                "/mode plan\r",
                shows("▸ plan mode on"),
                goOn(),
                shows("The end."),
                Keys.settled(() -> tui[0]),
                "/exit\r");
        run("{}", false);
        whole("▸ plan mode on");
    }

    @Test
    void aCommandsNoticeLeavesTheThinkingWhole() throws Exception {
        live(
                "go\r",
                halfway(),
                "/mode plan\r",
                shows("▸ plan mode on"),
                goOn(),
                shows("The end."),
                Keys.settled(() -> tui[0]),
                "/exit\r");
        run("{\"ui\": {\"thinking\": \"show\"}}", true);
        whole("▸ plan mode on");
    }

    @Test
    void aMessageFromTheBrowserLeavesTheReplyWhole() throws Exception {
        live(
                "/view\r",
                shows("Control: "),
                "go\r",
                halfway(),
                (BooleanSupplier) () -> {
                    Thread.ofPlatform().daemon().start(() -> {
                        try {
                            String u = tui[0].viewer().controlUrl();
                            String base = "http://127.0.0.1:" + tui[0].viewer().port();
                            HttpClient.newBuilder()
                                    .proxy(HttpClient.Builder.NO_PROXY)
                                    .build()
                                    .send(
                                            HttpRequest.newBuilder(URI.create(base + "/control/send"))
                                                    .header("X-JHarness-Token", u.substring(u.indexOf("?t=") + 3))
                                                    .header("Origin", base)
                                                    .header("Content-Type", "application/json")
                                                    .POST(HttpRequest.BodyPublishers.ofString(
                                                            "{\"text\":\"and this\"}"))
                                                    .build(),
                                            HttpResponse.BodyHandlers.ofString());
                        } catch (Throwable e) {
                            failed = e;
                        }
                    });
                    return true;
                },
                shows("▸ from the browser: queued: and this"),
                // The web.control event follows the note; it is what ended the reply's line.
                Keys.pause(300),
                goOn(),
                shows("Second reply."),
                Keys.settled(() -> tui[0]),
                "/exit\r");
        run("{}", false);
        whole("▸ from the browser: queued: and this");
        assertTrue(plain().indexOf("Second reply.") > plain().indexOf("The end."), plain());
    }

    /** Without a live prompt the reply's open line is on the screen: another thread's notice starts on its own line. */
    @Test
    void aNoticeAfterAnOpenLineStartsOnItsOwn() throws Exception {
        Terminal t = new org.jline.terminal.impl.DumbTerminal(
                "test", "dumb", new java.io.ByteArrayInputStream(new byte[0]), screen, StandardCharsets.UTF_8);
        Tui u = new Tui(t, null);
        u.stream("alpha bravo");
        assertTrue(u.flushPending());
        Thread.ofPlatform()
                .start(() -> u.onEvent(new dev.jharness.events.Event(
                        "e1",
                        java.time.Instant.now(),
                        "s",
                        "main",
                        1,
                        "host",
                        "plan.mode",
                        Json.object().put("plan", true))))
                .join();
        String sc = plain().replace("\r", "");
        assertTrue(sc.contains("alpha bravo\n▸ plan mode on"), sc);
        List<String> lines = sc.lines().toList();
        assertEquals(2, lines.size(), sc);
    }
}
