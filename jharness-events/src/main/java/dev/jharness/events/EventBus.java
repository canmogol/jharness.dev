package dev.jharness.events;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.function.Consumer;

/**
 * Stamps, validates and publishes events (D-006). Publishing is serialised, and subscribers are
 * called in subscription order on the publishing thread, so every subscriber sees the same order.
 */
public final class EventBus {

    private final String session;
    private final Clock clock;
    private final List<Consumer<Event>> subscribers = new CopyOnWriteArrayList<>();
    private final SecureRandom random = new SecureRandom();
    private long lastMillis;
    private int sequence;

    public EventBus(String session, Clock clock) {
        this.session = session;
        this.clock = clock;
    }

    public EventBus(String session) {
        this(session, Clock.systemUTC());
    }

    /** A session id (D-070): {@code s-}, the UTC start time to the second, and 4 random hex characters, such as {@code s-2026-11-24T105226Z-18a9}. */
    public static String newSessionId() {
        return newSessionId(java.time.Instant.now());
    }

    static final java.time.format.DateTimeFormatter ID_TIME = java.time.format.DateTimeFormatter.ofPattern(
                    "yyyy-MM-dd'T'HHmmss'Z'")
            .withZone(java.time.ZoneOffset.UTC);

    static String newSessionId(java.time.Instant at) {
        byte[] b = new byte[2];
        new SecureRandom().nextBytes(b);
        return "s-" + ID_TIME.format(at) + "-" + String.format("%02x%02x", b[0], b[1]);
    }

    public String session() {
        return session;
    }

    public void subscribe(Consumer<Event> subscriber) {
        subscribers.add(subscriber);
    }

    /**
     * Subscribes {@code subscriber} and returns what {@code earlier} kept, with no event between the two: each event is
     * either among the earlier ones or reaches the subscriber.
     */
    public synchronized <T> T subscribeAfter(java.util.function.Supplier<T> earlier, Consumer<Event> subscriber) {
        T t = earlier.get();
        subscribers.add(subscriber);
        return t;
    }

    /** Publishes a host event; the body must carry the type's required fields. */
    public Event publish(Origin origin, String type, ObjectNode body) {
        ObjectNode copy = body.deepCopy();
        Event.ENVELOPE.forEach(copy::remove);
        EventTypes.validateHost(type, copy);
        return emit(origin, "host", type, copy);
    }

    /**
     * Publishes an event a guest sent as a JSON string through {@code api.emit}. The size is checked
     * before parsing; the type must be {@code agent.*} or {@code custom.*}; envelope fields the guest
     * sent are replaced by the host's.
     */
    public Event publishGuest(Origin origin, String raw) {
        if (raw == null) {
            throw new EventException("event is null");
        }
        int size = raw.getBytes(StandardCharsets.UTF_8).length;
        if (size > EventTypes.MAX_GUEST_EVENT_BYTES) {
            throw new EventException("event is " + size + " bytes; the limit is " + EventTypes.MAX_GUEST_EVENT_BYTES);
        }
        ObjectNode body;
        try {
            body = Json.parseObject(raw);
        } catch (IllegalArgumentException e) {
            throw new EventException("event is not a JSON object: " + e.getMessage());
        }
        JsonNode t = body.get("type");
        String type = t != null && t.isTextual() ? t.asText() : null;
        if (!EventTypes.isGuestType(type)) {
            throw new EventException(
                    "guest events must have type agent.* or custom.*, got " + (type == null ? "none" : type));
        }
        Event.ENVELOPE.forEach(body::remove);
        return emit(origin, "guest", type, body);
    }

    /**
     * Spec 128 (D-167): publishes an event plugin {@code plugin} sent as a JSON string, from its result's {@code emit} or
     * {@code api.emit}. As for {@link #publishGuest}, the size is checked first and envelope fields are replaced by the
     * host's; the type must be {@code plugin.PLUGIN.*} for this plugin's own name.
     */
    public Event publishPlugin(Origin origin, String plugin, String raw) {
        ObjectNode body = pluginEvent(plugin, raw);
        String type = body.remove("type").asText();
        return emit(origin, "guest", type, body);
    }

    /** Spec 128: checks a plugin's event without publishing it; its {@code type} and body without the other envelope fields, or an {@link EventException}. */
    public static ObjectNode pluginEvent(String plugin, String raw) {
        if (raw == null) {
            throw new EventException("event is null");
        }
        int size = raw.getBytes(StandardCharsets.UTF_8).length;
        if (size > EventTypes.MAX_GUEST_EVENT_BYTES) {
            throw new EventException("event is " + size + " bytes; the limit is " + EventTypes.MAX_GUEST_EVENT_BYTES);
        }
        ObjectNode body;
        try {
            body = Json.parseObject(raw);
        } catch (IllegalArgumentException e) {
            throw new EventException("event is not a JSON object: " + e.getMessage());
        }
        JsonNode t = body.get("type");
        String type = t != null && t.isTextual() ? t.asText() : null;
        if (!EventTypes.isPluginType(plugin, type)) {
            throw new EventException(
                    "a plugin's events must have type plugin." + plugin + ".*, got " + (type == null ? "none" : type));
        }
        Event.ENVELOPE.forEach(f -> {
            if (!f.equals("type")) {
                body.remove(f);
            }
        });
        return body;
    }

    private synchronized Event emit(Origin origin, String source, String type, ObjectNode body) {
        Instant now = clock.instant();
        Event e =
                new Event(nextId(now.toEpochMilli()), now, session, origin.agent(), origin.turn(), source, type, body);
        for (Consumer<Event> s : subscribers) {
            s.accept(e);
        }
        return e;
    }

    /** Time-ordered id: 12 hex digits of milliseconds, 4 of sequence, 6 random. */
    private String nextId(long millis) {
        if (millis <= lastMillis) {
            millis = lastMillis;
            sequence++;
        } else {
            lastMillis = millis;
            sequence = 0;
        }
        return String.format("%012x%04x%06x", millis, sequence & 0xffff, random.nextInt(1 << 24));
    }
}
