package dev.jharness.testkit;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.agent.Session;
import dev.jharness.agent.TurnResult;
import dev.jharness.config.Settings;
import dev.jharness.security.PermissionGate;
import dev.jharness.testing.Contracts;
import dev.jharness.testing.EventContract;
import dev.jharness.testing.LogCheck;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 168: the event stream's contract ({@code contracts/events/events.schema.json}) against the code: every type a
 * publish call names has an entry, every field a publish call puts on its body is listed for its type, the browser
 * viewer reads only fields the contract defines for the type it is handling, and a whole session's log fits.
 */
class EventStreamContractTest {

    static final EventContract CONTRACT = EventContract.get();

    @TempDir
    Path tmp;

    /** One publish call in the product code: its type, the fields its body names in the same statement, and where. */
    record Publish(String type, List<String> fields, String where) {}

    static final Pattern TYPE = Pattern.compile("\"([a-z][a-z_]*(?:\\.[a-z_]+)+)\"");
    static final Pattern PUT =
            Pattern.compile("\\.(?:put|putArray|putObject|set|putNull)\\(\\s*\"([A-Za-z_][A-Za-z0-9_]*)\"");

    /** Every {@code publish(…, "type", body)} with a literal type in the main sources of the root pom's modules. */
    static List<Publish> publishes() throws IOException {
        Path root = Contracts.root();
        List<Publish> out = new ArrayList<>();
        for (String module : ArchitectureTest.productModules(root)) {
            Path src = root.resolve(module).resolve("src/main/java");
            if (!Files.isDirectory(src)) {
                continue;
            }
            try (Stream<Path> files = Files.walk(src)) {
                for (Path f : files.filter(x -> x.toString().endsWith(".java")).toList()) {
                    String code = Files.readString(f);
                    int at = 0;
                    while ((at = code.indexOf("publish(", at)) >= 0) {
                        at += 8;
                        String args = arguments(code, at);
                        Matcher t = TYPE.matcher(args);
                        if (!t.find()) {
                            continue; // the type is a parameter: its callers name it
                        }
                        String line = root.relativize(f) + ":"
                                + (code.substring(0, at).split("\n", -1).length);
                        // The body's own chain only: a lambda inside it builds something else.
                        String body = args.substring(t.end()).split("->")[0];
                        List<String> fields = new ArrayList<>();
                        Matcher p = PUT.matcher(body);
                        while (p.find()) {
                            fields.add(p.group(1));
                        }
                        out.add(new Publish(t.group(1), fields, line));
                    }
                }
            }
        }
        return out;
    }

    /** The text of a call's arguments from {@code from} (just after the opening parenthesis) to its closing one. */
    private static String arguments(String code, int from) {
        int depth = 0;
        boolean str = false;
        for (int i = from; i < code.length(); i++) {
            char c = code.charAt(i);
            if (str) {
                if (c == '\\') {
                    i++;
                } else if (c == '"') {
                    str = false;
                }
            } else if (c == '"') {
                str = true;
            } else if (c == '(' || c == '[' || c == '{') {
                depth++;
            } else if (c == ')' || c == ']' || c == '}') {
                if (depth-- == 0) {
                    return code.substring(from, i);
                }
            }
        }
        return code.substring(from);
    }

    @Test
    void everyTypeTheCodePublishesHasASchemaEntry() throws IOException {
        List<Publish> all = publishes();
        assertTrue(all.size() > 100, "found " + all.size() + " publish calls");
        List<String> bad = all.stream()
                .filter(p -> CONTRACT.type(p.type()).isMissingNode() && !CONTRACT.isGuestType(p.type()))
                .map(p -> p.where() + " publishes " + p.type())
                .toList();
        assertTrue(
                bad.isEmpty(),
                "types without an entry in contracts/events/events.schema.json:\n" + String.join("\n", bad));
    }

    @Test
    void everyFieldTheCodePutsIsInTheSchema() throws IOException {
        List<String> bad = new ArrayList<>();
        for (Publish p : publishes()) {
            Set<String> allowed = CONTRACT.fields(p.type());
            for (String f : p.fields()) {
                if (!allowed.contains(f) && !EventContract.envelope().contains(f)) {
                    bad.add(p.where() + ": " + p.type() + "." + f);
                }
            }
        }
        assertTrue(
                bad.isEmpty(),
                "fields without an entry in contracts/events/events.schema.json:\n" + String.join("\n", bad));
    }

    /** Types the schema lists that no code publishes: kept on purpose, so a new one is a decision. */
    static final Set<String> NOT_PUBLISHED_BY_NAME = Set.of(
            // Published through Dictation.Host.publish(type, …) and Session.publish(type, …) with literal types: found.
            // Registered for log formatting, never emitted (spec 168 found it; see its plan).
            "command.shadowed");

    @Test
    void everySchemaTypeIsPublishedSomewhere() throws IOException {
        Set<String> published = new LinkedHashSet<>();
        publishes().forEach(p -> published.add(p.type()));
        List<String> unused = CONTRACT.hostTypes().stream()
                .filter(t -> !published.contains(t) && !NOT_PUBLISHED_BY_NAME.contains(t))
                .toList();
        assertTrue(unused.isEmpty(), "schema types no code publishes by name: " + unused);
    }

    // ---- The browser viewer ----

    /** One field read in the viewer: the event types it is read for (empty: outside a switch on the type), the field, the line. */
    record Read(Set<String> types, String field, int line) {}

    static final Pattern CASE = Pattern.compile("^\\s*case \"([^\"]+)\":");
    static final Pattern FIELD = Pattern.compile("\\bev\\.([A-Za-z_][A-Za-z0-9_]*)");

    /**
     * Every {@code ev.FIELD} in the viewer's script, with the types of the {@code case} labels it sits under inside a
     * {@code switch (ev.type)}. Consecutive labels share their code.
     */
    static List<Read> viewerReads(String js) {
        List<Read> out = new ArrayList<>();
        String[] lines = js.split("\n", -1);
        int depth = 0;
        int switchDepth = -1;
        Set<String> current = new LinkedHashSet<>();
        boolean lastWasCase = false;
        for (int n = 0; n < lines.length; n++) {
            String line = lines[n].replaceAll("//.*$", "");
            if (line.contains("switch (ev.type)")) {
                switchDepth = depth;
                current = new LinkedHashSet<>();
            }
            Matcher c = CASE.matcher(line);
            boolean isCase = switchDepth >= 0 && c.find();
            if (isCase) {
                if (!lastWasCase) {
                    current = new LinkedHashSet<>();
                }
                current.add(c.group(1));
            } else if (switchDepth >= 0 && line.trim().startsWith("default:")) {
                current = new LinkedHashSet<>();
            }
            lastWasCase = isCase && line.trim().endsWith(":");
            Matcher f = FIELD.matcher(line);
            while (f.find()) {
                if (!f.group(1).equals("type")) {
                    out.add(new Read(
                            switchDepth >= 0 && !current.isEmpty() ? Set.copyOf(current) : Set.of(),
                            f.group(1),
                            n + 1));
                }
            }
            for (int i = 0; i < line.length(); i++) {
                char ch = line.charAt(i);
                if (ch == '{') {
                    depth++;
                } else if (ch == '}') {
                    depth--;
                    if (switchDepth >= 0 && depth == switchDepth) {
                        switchDepth = -1;
                        current = new LinkedHashSet<>();
                    }
                }
            }
        }
        return out;
    }

    private Set<String> fieldsOf(String type) {
        Set<String> out = new LinkedHashSet<>(CONTRACT.fields(type));
        CONTRACT.record(type).path("properties").fieldNames().forEachRemaining(out::add);
        return out;
    }

    @Test
    void theViewerReadsOnlyFieldsTheContractDefines() throws IOException {
        String js =
                Files.readString(Contracts.root().resolve("jharness-web/src/main/resources/dev/jharness/web/app.js"));
        List<Read> reads = viewerReads(js);
        assertTrue(reads.size() > 100, "found " + reads.size() + " reads");
        Set<String> any = new LinkedHashSet<>(EventContract.envelope());
        CONTRACT.hostTypes().forEach(t -> any.addAll(CONTRACT.fields(t)));
        List<String> bad = new ArrayList<>();
        Map<String, Set<String>> byType = new TreeMap<>();
        for (Read r : reads) {
            if (EventContract.envelope().contains(r.field())) {
                continue;
            }
            if (r.types().isEmpty()) {
                if (!any.contains(r.field())) {
                    bad.add("app.js:" + r.line() + " reads ev." + r.field() + ", which no event type has");
                }
                continue;
            }
            for (String t : r.types()) {
                byType.computeIfAbsent(t, k -> new LinkedHashSet<>()).add(r.field());
                if (CONTRACT.type(t).isMissingNode() && CONTRACT.record(t).isMissingNode()) {
                    bad.add("app.js:" + r.line() + " handles " + t + ", which isn't in the contract");
                } else if (!fieldsOf(t).contains(r.field())) {
                    bad.add("app.js:" + r.line() + " reads ev." + r.field() + " for " + t
                            + ", which the contract doesn't define for it");
                }
            }
        }
        assertTrue(byType.size() > 30, "types handled: " + byType.keySet());
        assertTrue(bad.isEmpty(), String.join("\n", bad));
    }

    /** The reader finds what a viewer change could get wrong: a field the type lacks, and a type the contract lacks. */
    @Test
    void theViewerCheckCatchesAWrongRead() {
        String js = """
                function show(ev) {
                  switch (ev.type) {
                    case "turn.started":
                    case "turn.completed":
                      step(ev.prompt + ev.stopReason);
                      break;
                    case "model.retry": {
                      step(ev.waitMs);
                      break;
                    }
                    default:
                      step(ev.agent);
                  }
                  return ev.notAField;
                }
                """;
        List<Read> r = viewerReads(js);
        assertEquals(
                List.of(
                        new Read(Set.of("turn.started", "turn.completed"), "prompt", 5),
                        new Read(Set.of("turn.started", "turn.completed"), "stopReason", 5),
                        new Read(Set.of("model.retry"), "waitMs", 8),
                        new Read(Set.of(), "agent", 12),
                        new Read(Set.of(), "notAField", 14)),
                r);
        assertFalse(
                fieldsOf("turn.started").contains("stopReason"),
                "turn.started has no stopReason: the check would report it");
    }

    // ---- A whole session ----

    /** A session that runs code, writes a file and keeps a todo list: every event its log holds fits the contract. */
    @Test
    void aSessionsLogFitsTheContract() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        Files.writeString(ws.resolve("a.txt"), "one\n");
        Path log;
        Map<String, Integer> seen = new LinkedHashMap<>();
        try (StubModelServer stub = new StubModelServer()) {
            stub.enqueue(StubModelServer.Reply.sse(Streams.openAiReply(
                    "```js\nconst t = api.readFile('a.txt');\napi.writeFile('b.txt', t + 'two\\n');\n"
                            + "api.todos([{text: 'copy', status: 'done'}]);\n```")));
            stub.enqueue(StubModelServer.Reply.sse(Streams.openAiReply("Done.")));
            Settings settings = Settings.parse(
                    "{\"model\":\"o\",\"models\":{\"o\":{\"provider\":\"openai-compatible\",\"baseUrl\":\""
                            + stub.baseUrl() + "/v1\",\"model\":\"m\",\"retries\":0}}}",
                    "t");
            try (Session s = Session.open(
                    tmp.resolve("home"), ws, settings, null, Session.Access.gate(PermissionGate.allowAll()))) {
                TurnResult r = s.loop().turn("copy a.txt to b.txt", d -> {});
                assertEquals("done", r.stopReason(), String.valueOf(r));
                log = s.logPath();
            }
        }
        List<JsonNode> events = LogCheck.valid(log); // each line checked against the contract
        events.forEach(e -> seen.merge(e.get("type").asText(), 1, Integer::sum));
        for (String t : List.of(
                "session.started",
                "turn.started",
                "model.request",
                "model.completed",
                "loop.code",
                "loop.result",
                "file.changed",
                "turn.completed")) {
            assertTrue(seen.containsKey(t), t + " in " + seen.keySet());
        }
    }
}
