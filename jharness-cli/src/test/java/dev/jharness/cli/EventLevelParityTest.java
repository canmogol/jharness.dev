package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Event;
import dev.jharness.events.EventLevel;
import dev.jharness.events.Json;
import dev.jharness.web.EventFeed;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.graalvm.polyglot.Context;
import org.graalvm.polyglot.Engine;
import org.graalvm.polyglot.Source;
import org.graalvm.polyglot.Value;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

/**
 * Spec 176 (D-212) AC-05: one fixture stream, written as a log from before levels, goes to the terminal as the bus's
 * {@link Event}s and to the browser through its {@link EventFeed}; the terminal's filter ({@link EventPrinter#shown}) and
 * the page's ({@code jharnessShows} from {@code app.js}, in GraalJS) show the same events at each of the four levels.
 */
class EventLevelParityTest {

    static Engine engine;
    static Context js;
    static Value shows;

    @BeforeAll
    static void load() throws IOException {
        String app = resource(dev.jharness.web.SessionViewer.class, "app.js");
        Matcher m = Pattern.compile("(?s)\nfunction jharnessShows\\(.*?\n}\n").matcher(app);
        assertTrue(m.find(), "app.js defines jharnessShows at the top level");
        engine = Engine.newBuilder("js")
                .option("engine.SpawnIsolate", "true")
                .out(OutputStream.nullOutputStream())
                .err(OutputStream.nullOutputStream())
                .build();
        js = Context.newBuilder("js").engine(engine).build();
        js.eval(Source.create("js", m.group()));
        shows = js.eval("js", "(choice, line) => jharnessShows(choice, JSON.parse(line).level)");
    }

    @AfterAll
    static void close() {
        js.close();
        engine.close();
    }

    private static String resource(Class<?> c, String name) throws IOException {
        try (InputStream in = c.getResourceAsStream(name)) {
            assertNotNull(in, name);
            return new String(in.readAllBytes(), StandardCharsets.UTF_8);
        }
    }

    private static List<String> fixture() throws IOException {
        return resource(EventLevelParityTest.class, "event-levels.jsonl")
                .lines()
                .filter(l -> !l.isBlank())
                .toList();
    }

    /** The terminal's input: the event as the bus makes it, its level from the host's function. */
    private static Event asEvent(String line) {
        ObjectNode o = Json.parseObject(line);
        ObjectNode body = o.deepCopy();
        Event.ENVELOPE.forEach(body::remove);
        return new Event(
                o.get("id").asText(),
                Instant.parse(o.get("ts").asText()),
                o.get("session").asText(),
                o.get("agent").asText(),
                o.get("turn").asInt(),
                o.get("source").asText(),
                o.get("type").asText(),
                body);
    }

    /** The browser's input: the lines its feed sends, each with the host's level. */
    private static List<String> browserLines(List<String> lines) {
        EventFeed feed = new EventFeed();
        lines.forEach(feed::add);
        List<String> out = new ArrayList<>();
        feed.attach(out::add);
        return out;
    }

    @Test
    void theTerminalAndTheBrowserShowTheSameEventsAtEachLevel() throws IOException {
        List<String> lines = fixture();
        List<Event> terminal = lines.stream().map(EventLevelParityTest::asEvent).toList();
        List<String> browser = browserLines(lines);
        assertEquals(terminal.size(), browser.size());
        List<Integer> sizes = new ArrayList<>();
        for (String choice : EventLevel.LEVELS) {
            List<String> t = new ArrayList<>();
            List<String> b = new ArrayList<>();
            for (int i = 0; i < terminal.size(); i++) {
                if (EventPrinter.shown(choice, terminal.get(i))) {
                    t.add(terminal.get(i).id());
                }
                if (shows.execute(choice, browser.get(i)).asBoolean()) {
                    b.add(Json.parseObject(browser.get(i)).get("id").asText());
                }
            }
            assertEquals(t, b, "the same events at " + choice);
            sizes.add(t.size());
        }
        // Each level shows more than the one before, and all shows every event.
        for (int i = 1; i < sizes.size(); i++) {
            assertTrue(sizes.get(i) > sizes.get(i - 1), "more events at " + EventLevel.LEVELS.get(i) + ": " + sizes);
        }
        assertEquals(lines.size(), sizes.getLast());
    }

    /** The fixture covers every level, and both sides got the same level for each event. */
    @Test
    void bothSidesReadTheHostsLevel() throws IOException {
        List<String> lines = fixture();
        List<String> browser = browserLines(lines);
        java.util.Set<String> levels = new java.util.TreeSet<>();
        for (int i = 0; i < lines.size(); i++) {
            assertFalse(Json.parseObject(lines.get(i)).has("level"), "the fixture is an old log");
            String l = Json.parseObject(browser.get(i)).get("level").asText();
            assertEquals(asEvent(lines.get(i)).level(), l, lines.get(i));
            levels.add(l);
        }
        assertEquals(new java.util.TreeSet<>(EventLevel.LEVELS), levels);
    }
}
