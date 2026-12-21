package dev.jharness.testing;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.events.Json;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

/**
 * Spec 168: the checked-in contracts under {@code contracts/} at the top of the repository, for every module's contract
 * tests: the folder, its JSON and event-stream files, and a reader for server-sent events as the fixtures and fakes
 * write them.
 */
public final class Contracts {

    private Contracts() {}

    /** One server-sent event: its {@code event:} name (or null) and its {@code data:} lines joined by newlines. */
    public record Sse(String event, String data) {}

    /** The repository's top folder: the first parent of the working folder that holds {@code contracts/}. */
    public static Path root() {
        Path p = Path.of("").toAbsolutePath();
        while (p != null && !Files.isDirectory(p.resolve("contracts"))) {
            p = p.getParent();
        }
        if (p == null) {
            throw new IllegalStateException(
                    "no contracts/ folder above " + Path.of("").toAbsolutePath());
        }
        return p;
    }

    /** A file or folder under {@code contracts/}. */
    public static Path path(String first, String... more) {
        return root().resolve("contracts").resolve(Path.of(first, more));
    }

    public static String text(Path p) {
        try {
            return Files.readString(p, StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    public static JsonNode json(Path p) {
        return Json.parse(text(p));
    }

    /** The schema document in a contract file. */
    public static JsonSchema schema(Path p) {
        return JsonSchema.of(json(p));
    }

    /**
     * The events of a server-sent event stream: {@code event:} and {@code data:} fields, comments skipped, an event
     * ended by a blank line (or the end of the text). Lines end with LF, CR or CRLF.
     */
    public static List<Sse> sse(String stream) {
        List<Sse> out = new ArrayList<>();
        String event = null;
        StringBuilder data = null;
        for (String line : stream.split("\r\n|\r|\n", -1)) {
            if (line.isEmpty()) {
                if (data != null || event != null) {
                    out.add(new Sse(event, data == null ? "" : data.toString()));
                }
                event = null;
                data = null;
            } else if (line.startsWith(":")) {
                continue;
            } else if (line.startsWith("event:")) {
                event = value(line.substring(6));
            } else if (line.startsWith("data:")) {
                data = data == null ? new StringBuilder() : data.append('\n');
                data.append(value(line.substring(5)));
            }
        }
        if (data != null || event != null) {
            out.add(new Sse(event, data == null ? "" : data.toString()));
        }
        return out;
    }

    private static String value(String rest) {
        return rest.startsWith(" ") ? rest.substring(1) : rest;
    }
}
