package dev.jharness.testing;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.fail;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.fasterxml.jackson.databind.node.TextNode;
import dev.jharness.events.Event;
import dev.jharness.events.Json;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Spec 182 (D-218): golden files. A test renders what it checks as text, normalised so that two runs of the same code
 * give the same bytes, and {@link #check} compares it with a checked-in file. A change that changes the text is either
 * a bug or meant: then rerun with {@code -Djharness.golden.update=true}, which writes the files instead, and review the
 * diff before committing it.
 *
 * <p>{@link #events} normalises a session log the way the host stamps it: the envelope's {@code id}, {@code ts} and
 * {@code session} (new every run) become placeholders, and so do the run's folders, durations, process ids and
 * ports in the bodies, and the session's temporary folder ({@code <session-tmp>}). Every other field, the envelope's {@code agent}, {@code turn}, {@code source}, {@code type} and
 * {@code level} included, stays as written.
 */
public final class Golden {

    /** {@code -Djharness.golden.update=true}: write the golden files instead of comparing. */
    public static final boolean UPDATE = Boolean.getBoolean("jharness.golden.update");

    /** Body fields whose values differ between two runs of the same code (the differential test's list, spec 170). */
    static final Pattern VOLATILE = Pattern.compile(
            "^(duration|durationMs|\\w*Ms|\\w*Millis|\\w*Nanos|elapsed\\w*|pid|port|startedAt|endedAt|at)$");
    /** Configured limits end in Ms too, but they are what the code must read the same: kept. */
    static final Pattern LIMIT = Pattern.compile("(?i)(timeout|limit|max|min|wallclock|interval|budget|deadline)");

    static final Pattern SESSION_ID = Pattern.compile("\\bs-\\d{4}-\\d\\d-\\d\\dT\\d{6}Z-[0-9a-z]+\\b");
    static final Pattern ISO_TIME = Pattern.compile("\\b\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d(\\.\\d+)?Z\\b");
    /** The session's own temporary folder ({@code Files.createTempDirectory("jharness-")}) under the system's. */
    static final Pattern SESSION_TMP = sessionTmp();

    private Golden() {}

    static Pattern sessionTmp() {
        Path sys = Path.of(System.getProperty("java.io.tmpdir"));
        List<String> forms = new ArrayList<>(List.of(sys.toString()));
        try {
            forms.add(sys.toRealPath().toString());
        } catch (IOException e) {
            // A missing temp folder has no real path; the given one is enough.
        }
        StringBuilder alt = new StringBuilder();
        for (String f : forms) {
            String trimmed = f.endsWith("/") ? f.substring(0, f.length() - 1) : f;
            alt.append(alt.isEmpty() ? "" : "|").append(Pattern.quote(trimmed));
        }
        return Pattern.compile("(?:" + alt + ")/jharness-\\d+");
    }

    /**
     * Compares {@code actual} with {@code dir/name}, or writes it there under {@link #UPDATE}. {@code dir} is the golden
     * files' folder in the module's sources (tests run in the module's folder), so an update lands where git sees it.
     */
    public static void check(Path dir, String name, String actual) throws IOException {
        Path file = dir.resolve(name);
        if (UPDATE) {
            Files.createDirectories(dir);
            Files.writeString(file, actual, StandardCharsets.UTF_8);
            return;
        }
        if (!Files.isRegularFile(file)) {
            fail(
                    file
                            + " is missing: run the test with -Djharness.golden.update=true to write it, then review and commit it");
        }
        assertEquals(
                Files.readString(file, StandardCharsets.UTF_8),
                actual,
                name
                        + " changed: if that's meant, rerun with -Djharness.golden.update=true and review the diff (docs/testing/golden-tests.md)");
    }

    /**
     * A session log's lines as golden text: one event per line, envelope first, normalised. {@code paths} maps the run's
     * folders to their placeholders (such as the workspace to {@code <ws>}); each is also replaced by its real path.
     */
    public static String events(List<String> lines, Map<Path, String> paths) throws IOException {
        return events(lines, paths, Set.of());
    }

    /**
     * As {@link #events(List, Map)}, with the body fields named in {@code masked} also replaced by {@code <name>}: values
     * a test knows differ by platform, such as a token count over a system prompt that names the OS.
     */
    public static String events(List<String> lines, Map<Path, String> paths, Set<String> masked) throws IOException {
        List<Map.Entry<String, String>> order = paths(paths);
        StringBuilder out = new StringBuilder();
        for (String line : lines) {
            if (line.isBlank()) {
                continue;
            }
            ObjectNode o = (ObjectNode) Json.parse(line);
            for (String f : List.of("id", "ts", "session")) {
                if (o.has(f)) {
                    o.put(f, "<" + f + ">");
                }
            }
            for (String f : masked) {
                if (o.has(f) && !Event.ENVELOPE.contains(f)) {
                    o.put(f, "<" + f + ">");
                }
            }
            out.append(Json.write(normalise(o, order))).append('\n');
        }
        return out.toString();
    }

    /**
     * The folders to replace, as given and as their real paths, longest first, so a folder inside another is replaced by
     * its own placeholder.
     */
    public static List<Map.Entry<String, String>> paths(Map<Path, String> paths) throws IOException {
        Map<String, String> replace = new LinkedHashMap<>();
        for (Map.Entry<Path, String> e : paths.entrySet()) {
            replace.put(e.getKey().toString(), e.getValue());
            if (Files.exists(e.getKey())) {
                replace.put(e.getKey().toRealPath().toString(), e.getValue());
            }
        }
        List<Map.Entry<String, String>> order = new ArrayList<>(replace.entrySet());
        order.sort(Comparator.comparingInt(
                        (Map.Entry<String, String> e) -> e.getKey().length())
                .reversed());
        return order;
    }

    /** One value with the run's folders, session ids, times and volatile numbers replaced. */
    static JsonNode normalise(JsonNode n, List<Map.Entry<String, String>> paths) {
        if (n instanceof ObjectNode o) {
            List<Map.Entry<String, JsonNode>> fields = new ArrayList<>(o.properties());
            for (Map.Entry<String, JsonNode> f : fields) {
                String k = f.getKey();
                if (f.getValue().isNumber()
                        && VOLATILE.matcher(k).matches()
                        && !LIMIT.matcher(k).find()) {
                    o.put(k, "<" + k + ">");
                } else {
                    o.set(k, normalise(f.getValue(), paths));
                }
            }
            return o;
        }
        if (n instanceof ArrayNode a) {
            for (int i = 0; i < a.size(); i++) {
                a.set(i, normalise(a.get(i), paths));
            }
            return a;
        }
        if (n.isTextual()) {
            return new TextNode(text(n.asText(), paths));
        }
        return n;
    }

    /** A string with the run's folders, session ids and ISO times replaced. */
    public static String text(String s, List<Map.Entry<String, String>> paths) {
        String out = SESSION_TMP.matcher(s).replaceAll("<session-tmp>");
        for (Map.Entry<String, String> p : paths) {
            out = out.replace(p.getKey(), p.getValue());
        }
        out = SESSION_ID.matcher(out).replaceAll("<session>");
        return ISO_TIME.matcher(out).replaceAll(Matcher.quoteReplacement("<time>"));
    }
}
