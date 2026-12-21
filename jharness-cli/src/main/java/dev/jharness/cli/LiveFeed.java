package dev.jharness.cli;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.agent.Session;
import dev.jharness.events.Event;
import dev.jharness.events.Json;
import dev.jharness.events.SessionLog;
import dev.jharness.web.EventFeed;
import java.io.IOException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.function.Consumer;

/**
 * This run's events as one feed, the stream of {@code --output stream-json} (D-082): what the session log already
 * holds from this run's {@code session.started} on, then each live event, streamed chunks too, each once.
 */
final class LiveFeed {

    private LiveFeed() {}

    /** Calls {@code sink} with each JSON line, in order; returns the follower, for tests. */
    static Follower follow(Session s, Consumer<String> sink) throws IOException {
        Follower f = new Follower(sink);
        s.bus().subscribe(f::live);
        f.catchUp(SessionLog.read(s.logPath()));
        return f;
    }

    /**
     * Sends the log's lines, then live events. Live events that come while the log is read are held; any the log already
     * had is dropped, by the ids of the lines read. Spec 169: that set is fixed once caught up; before, every live
     * event's id was added to it, so it grew for the whole session.
     */
    static final class Follower {

        private final Consumer<String> sink;
        private List<Event> held = new ArrayList<>();
        private final Set<String> logged = new HashSet<>();

        Follower(Consumer<String> sink) {
            this.sink = sink;
        }

        synchronized void live(Event e) {
            if (held != null) {
                held.add(e);
            } else if (!logged.contains(e.id())) {
                sink.accept(e.toJsonLine());
            }
        }

        synchronized void catchUp(List<JsonNode> lines) {
            int from = 0;
            for (int i = 0; i < lines.size(); i++) {
                if (lines.get(i).path("type").asText().equals("session.started")) {
                    from = i;
                }
            }
            for (JsonNode line : lines.subList(from, lines.size())) {
                if (logged.add(line.path("id").asText())) {
                    // Spec 176: a line logged before levels gets one, as a live event has.
                    sink.accept(Json.write(
                            line instanceof com.fasterxml.jackson.databind.node.ObjectNode o
                                    ? dev.jharness.events.EventLevel.stamp(o)
                                    : line));
                }
            }
            List<Event> early = held;
            held = null;
            early.forEach(this::live);
        }

        /** Ids and events kept: fixed once caught up. */
        synchronized int remembered() {
            return logged.size() + (held == null ? 0 : held.size());
        }
    }

    static EventFeed of(Session s) throws IOException {
        EventFeed feed = new EventFeed();
        follow(s, feed::add);
        return feed;
    }
}
