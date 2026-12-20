package dev.jharness.testkit;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.events.Json;
import dev.jharness.testing.Contracts;
import dev.jharness.testing.JsonSchema;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;

/** Spec 168: the stream rules of the model contracts, and the event-stream chunks written out in source files. */
final class Shapes {

    /** How much of a stream's order to check. */
    enum Mode {
        /** A whole reply: it starts and ends as the contract's rules say. */
        WHOLE,
        /** A reply cut short (a fault): it starts as a real one does. */
        CUT,
        /** Single events, such as a docs snippet: each event fits. */
        EVENTS
    }

    static final Set<String> ANTHROPIC_TYPES = Set.of(
            "message_start",
            "content_block_start",
            "content_block_delta",
            "content_block_stop",
            "message_delta",
            "message_stop",
            "ping",
            "error");

    private Shapes() {}

    static List<String> stream(String contract, String stream, boolean whole) {
        return stream(contract, stream, whole ? Mode.WHOLE : Mode.CUT);
    }

    /** What in {@code stream} breaks contract {@code contract} ({@code anthropic-messages} or {@code openai-chat}); empty when nothing. */
    static List<String> stream(String contract, String stream, Mode mode) {
        JsonSchema schema = Contracts.schema(Contracts.path("models", contract, "contract.json"));
        List<Contracts.Sse> events = Contracts.sse(stream);
        List<String> bad = new ArrayList<>();
        boolean anthropic = contract.equals(ModelContractTest.ANTHROPIC);
        boolean done = false;
        boolean finished = false;
        for (int i = 0; i < events.size(); i++) {
            Contracts.Sse e = events.get(i);
            if (!anthropic && e.data().equals("[DONE]")) {
                done = i == events.size() - 1;
                if (!done) {
                    bad.add("event " + i + ": [DONE] before the end");
                }
                continue;
            }
            JsonNode j;
            try {
                j = Json.parse(e.data());
            } catch (IllegalArgumentException x) {
                bad.add("event " + i + " is not JSON: " + e.data());
                continue;
            }
            for (String m : schema.errors(definition(contract, j), j)) {
                bad.add("event " + i + " " + m);
            }
            if (anthropic) {
                if (e.event() == null || !e.event().equals(j.path("type").asText())) {
                    bad.add("event " + i + ": named " + e.event() + " but of type "
                            + j.path("type").asText());
                }
                if (i == 0 && mode != Mode.EVENTS && !j.path("type").asText().equals("message_start")) {
                    bad.add("the stream starts with " + j.path("type").asText() + ", not message_start");
                }
                finished = j.path("type").asText().equals("message_stop") && i == events.size() - 1;
            } else {
                finished |=
                        j.path("choices").findValues("finish_reason").stream().anyMatch(f -> !f.isNull());
            }
        }
        if (mode == Mode.WHOLE) {
            if (events.isEmpty()) {
                bad.add("no events");
            } else if (anthropic && !finished) {
                bad.add("a whole stream ends with message_stop");
            } else if (!anthropic && (!finished || !done)) {
                bad.add("a whole stream has a finish_reason and ends with [DONE]");
            }
        }
        return bad;
    }

    /** The contract's definition for one event: an OpenAI-compatible event with an error field is an error body. */
    static String definition(String contract, JsonNode event) {
        return contract.equals(ModelContractTest.OPENAI) && event.has("error")
                ? "/definitions/errorBody"
                : "/definitions/event";
    }

    /** A JSON object that follows {@code data: } in a source file, and its line. */
    record Found(int line, JsonNode json) {}

    /**
     * The JSON objects after {@code data: } in source text: in a string literal with escaped quotes they are unescaped
     * first; text that isn't a whole JSON object (a fault on purpose, or code that builds one) is skipped.
     */
    static List<Found> chunksIn(String source) {
        List<Found> out = new ArrayList<>();
        String[] lines = source.split("\n", -1);
        for (int n = 0; n < lines.length; n++) {
            String line = lines[n];
            int at = 0;
            while ((at = line.indexOf("data: {", at)) >= 0) {
                String rest = line.substring(at + 6);
                String text = rest.contains("\\\"") ? unescape(rest) : rest;
                String obj = object(text);
                at += 7;
                if (obj == null) {
                    continue;
                }
                try {
                    out.add(new Found(n + 1, Json.parse(obj)));
                } catch (IllegalArgumentException e) {
                    // Not JSON: a broken chunk on purpose.
                }
            }
        }
        return out;
    }

    /** A Java or Python string literal's text up to its end: \" and \\ unescaped; an escaped line end ends it. */
    private static String unescape(String s) {
        StringBuilder b = new StringBuilder();
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '\\' && i + 1 < s.length()) {
                char d = s.charAt(++i);
                if (d == 'n' || d == 'r') {
                    break;
                }
                b.append(d == '"' || d == '\\' || d == '\'' ? String.valueOf(d) : "\\" + d);
            } else if (c == '"') {
                break;
            } else {
                b.append(c);
            }
        }
        return b.toString();
    }

    /** The first balanced {...} at the start of {@code s}, braces in JSON strings ignored; null when it isn't closed. */
    private static String object(String s) {
        int depth = 0;
        boolean str = false;
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (str) {
                if (c == '\\') {
                    i++;
                } else if (c == '"') {
                    str = false;
                }
            } else if (c == '"') {
                str = true;
            } else if (c == '{') {
                depth++;
            } else if (c == '}' && --depth == 0) {
                return s.substring(0, i + 1);
            }
        }
        return null;
    }
}
