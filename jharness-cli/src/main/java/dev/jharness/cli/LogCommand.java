package dev.jharness.cli;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.events.Json;
import dev.jharness.events.SessionLogs;
import java.io.IOException;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Callable;
import picocli.CommandLine.Command;
import picocli.CommandLine.Option;
import picocli.CommandLine.Parameters;
import picocli.CommandLine.ParentCommand;

/** {@code jharness log [SESSION]} (spec 021): lists sessions, or prints one as a timeline. Exit codes: 0, 2 bad argument. */
@Command(
        name = "log",
        mixinStandardHelpOptions = true,
        description = {"List this folder's sessions, or show one session's events."})
final class LogCommand implements Callable<Integer> {

    @ParentCommand
    Main parent;

    @Parameters(
            arity = "0..1",
            paramLabel = "SESSION",
            description = "The session to show: an id, a unique prefix of one, \"last\", or the path of a session's log"
                    + " file. Without it, the sessions are listed.")
    String session;

    @Option(names = "--cwd", paramLabel = "DIR", description = "Workspace folder (default: the current folder).")
    Path cwd;

    @Option(
            names = "--home",
            hidden = true,
            paramLabel = "DIR",
            description = "Tests only: use DIR instead of the home folder.")
    Path home;

    @Option(names = "--all", description = "List the sessions of every project.")
    boolean all;

    @Option(names = "--limit", paramLabel = "N", defaultValue = "20", description = "Sessions to list (default: 20).")
    int limit;

    @Option(
            names = "--type",
            paramLabel = "PREFIX",
            description = "Show only event types starting with PREFIX (repeatable), e.g. network. or model.error.")
    List<String> types = new ArrayList<>();

    @Option(
            names = "--agent",
            paramLabel = "NAME",
            description = "Show only this agent's events (repeatable): main, or a subagent such as sub-1.")
    List<String> agents = new ArrayList<>();

    @Option(
            names = "--source",
            paramLabel = "SOURCE",
            description = "Show only events JHarness wrote (host) or the agent's code sent with api.emit (guest).")
    String source;

    @Option(names = "--full", description = "Show whole event bodies instead of the main fields.")
    boolean full;

    @Option(names = "--json", description = "Print the log lines as JSON, control characters escaped.")
    boolean json;

    @Option(
            names = "--bodies",
            description = "Show each logged model request and response under its event, from the session's body log"
                    + " (written with --log-model-bodies or a profile's \"logBodies\").")
    boolean bodies;

    /** Tests set the zone; null means the system's. */
    ZoneId zone;

    private static final DateTimeFormatter STARTED = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm");

    @Override
    public Integer call() {
        PrintStream out = parent.out;
        PrintStream err = parent.err;
        Path h = home != null ? home : parent.home != null ? parent.home : Path.of(System.getProperty("user.home"));
        Path c = cwd != null ? cwd : parent.cwd;
        Path ws = (c != null ? c : Path.of("")).toAbsolutePath().normalize();
        String unnamed = Main.unnamedFolder(h, ws);
        if (unnamed != null) {
            err.println("jharness: " + TerminalSafe.escape(unnamed));
            return 2;
        }
        ZoneId z = zone != null ? zone : ZoneId.systemDefault();
        if (limit < 1) {
            err.println("jharness log: --limit must be at least 1");
            return 2;
        }
        if (source != null && !source.equals("host") && !source.equals("guest")) {
            err.println("jharness log: --source must be host or guest");
            return 2;
        }
        try {
            if (session == null) {
                if (!all && !Files.isDirectory(ws)) {
                    err.println("jharness log: " + ws + " is not a folder");
                    return 2;
                }
                list(out, h, ws, z);
                return 0;
            }
            Path file = SessionLogs.resolve(h, ws, session);
            show(out, file, z);
            return 0;
        } catch (SessionLogs.LookupException e) {
            err.println("jharness log: " + e.getMessage());
            return 2;
        } catch (IOException | RuntimeException e) {
            err.println("jharness log: " + e.getMessage());
            return 2;
        }
    }

    /** One log line: the parsed event, or null when the line isn't JSON. */
    record Line(int number, JsonNode event, String raw) {}

    static List<Line> read(Path file) throws IOException {
        List<Line> out = new ArrayList<>();
        int n = 0;
        for (String raw : Files.readAllLines(file, StandardCharsets.UTF_8)) {
            n++;
            if (raw.isBlank()) {
                continue;
            }
            JsonNode e = null;
            try {
                JsonNode p = Json.parse(raw);
                if (p.isObject()) {
                    e = p;
                }
            } catch (RuntimeException ignored) {
                // Shown as "not JSON".
            }
            out.add(new Line(n, e, raw));
        }
        return out;
    }

    private void list(PrintStream out, Path h, Path ws, ZoneId z) throws IOException {
        var entries = all ? SessionLogs.all(h) : SessionLogs.project(h, ws);
        if (entries.isEmpty()) {
            out.println(all ? "No sessions yet." : "No sessions for " + TerminalSafe.escape(ws.toString()) + ".");
            return;
        }
        out.println((all ? "Sessions of every project" : "Sessions in " + TerminalSafe.escape(ws.toString()))
                + ", newest first:");
        String fmt = "%-26s  %-16s  %-32s  %5s  %6s  %6s%s%n";
        out.printf(fmt, "ID", "STARTED", "MODEL", "TURNS", "EVENTS", "ERRORS", all ? "  WORKSPACE" : "");
        for (var e : entries.subList(0, Math.min(limit, entries.size()))) {
            String model = "";
            String workspace = "";
            int turns = 0;
            int events = 0;
            int errors = 0;
            for (Line l : read(e.file())) {
                if (l.event() == null) {
                    continue;
                }
                events++;
                turns = Math.max(turns, l.event().path("turn").asInt());
                if (LogFormat.error(l.event())) {
                    errors++;
                }
                String t = l.event().path("type").asText();
                if (t.equals("session.started") || t.equals("session.model_changed")) {
                    model = l.event().path("provider").asText() + "/"
                            + l.event().path("model").asText();
                }
                if (t.equals("session.started")) {
                    workspace = l.event().path("workspace").asText();
                }
            }
            Path b = dev.jharness.events.BodyLog.beside(e.file());
            // Spec 206: a session with a body log says so, with its size.
            String bodyNote = Files.isRegularFile(b, java.nio.file.LinkOption.NOFOLLOW_LINKS)
                    ? "  bodies " + size(Files.size(b))
                    : "";
            out.printf(
                    fmt,
                    TerminalSafe.escape(e.id()),
                    STARTED.format(e.started().atZone(z)),
                    TerminalSafe.escape(LogFormat.cut(model, 32)),
                    turns,
                    events,
                    errors,
                    (all ? "  " + TerminalSafe.escape(workspace) : "") + bodyNote);
        }
        if (entries.size() > limit) {
            out.println((entries.size() - limit) + " older; --limit N shows more.");
        }
        out.println("jharness log SESSION shows one (an id, a unique prefix or \"last\").");
    }

    private void show(PrintStream out, Path file, ZoneId z) throws IOException {
        List<Line> lines = read(file);
        // Spec 073: colored on a terminal; LogFormat escapes each part, so colored lines go out raw.
        boolean color = !json && parent.color;
        LogFormat f = new LogFormat(z, full).colored(color);
        PrintStream lineOut = color ? parent.rawOut : out;
        Path bodyFile = dev.jharness.events.BodyLog.beside(file);
        boolean haveBodies = Files.isRegularFile(bodyFile, java.nio.file.LinkOption.NOFOLLOW_LINKS);
        if (!json) {
            out.println("Session log " + TerminalSafe.escape(file.toString()));
            if (haveBodies) {
                out.println("Body log " + TerminalSafe.escape(bodyFile.toString()) + " (" + size(Files.size(bodyFile))
                        + ")" + (bodies ? "" : "; --bodies shows it"));
            } else if (bodies) {
                out.println("No model bodies were logged in this session.");
            }
        }
        BodyLines bl = bodies && haveBodies ? BodyLines.read(bodyFile, lines) : null;
        for (Line l : lines) {
            if (l.event() == null) {
                out.println(json ? TerminalSafe.escapeJson(l.raw()) : "line " + l.number() + ": not JSON");
                continue;
            }
            String type = l.event().path("type").asText();
            if (!types.isEmpty() && types.stream().noneMatch(type::startsWith)) {
                continue;
            }
            if (!agents.isEmpty() && !agents.contains(l.event().path("agent").asText("main"))) {
                continue;
            }
            if (source != null && !source.equals(l.event().path("source").asText())) {
                continue;
            }
            if (json) {
                out.println(TerminalSafe.escapeJson(Json.write(l.event())));
            } else {
                lineOut.println(f.line(l.event()));
            }
            if (bl != null) {
                String id = l.event().path("bodyId").asText("");
                if (type.equals("model.request") && !id.isEmpty()) {
                    bl.show(out, json, id, "request");
                    if (!bl.answered.contains(id)) {
                        // No model.response came (the connection failed): its response line goes here.
                        bl.show(out, json, id, "response");
                    }
                } else if (type.equals("model.response") && !id.isEmpty()) {
                    bl.show(out, json, id, "response");
                }
            }
        }
        if (bl != null) {
            bl.rest(out, json, agents);
        }
    }

    /** Spec 206: a size as people read it. */
    static String size(long bytes) {
        if (bytes < 1024) {
            return bytes + " B";
        }
        if (bytes < 1024 * 1024) {
            return String.format(java.util.Locale.ROOT, "%.1f KiB", bytes / 1024.0);
        }
        return String.format(java.util.Locale.ROOT, "%.1f MiB", bytes / (1024.0 * 1024));
    }

    /** Spec 206: the body log's lines by id, and which were shown under their events. */
    static final class BodyLines {
        final java.util.Map<String, JsonNode> requests = new java.util.LinkedHashMap<>();
        final java.util.Map<String, JsonNode> responses = new java.util.LinkedHashMap<>();
        final List<JsonNode> notices = new ArrayList<>();
        final java.util.Set<String> shown = new java.util.HashSet<>();
        /** Ids a {@code model.response} event names. */
        final java.util.Set<String> answered = new java.util.HashSet<>();

        static BodyLines read(Path file, List<Line> events) throws IOException {
            BodyLines b = new BodyLines();
            for (Line l : LogCommand.read(file)) {
                JsonNode n = l.event();
                if (n == null) {
                    continue; // a line torn by a crash
                }
                String id = n.path("id").asText("");
                switch (n.path("kind").asText("")) {
                    case "request" -> b.requests.put(id, n);
                    case "response" -> b.responses.put(id, n);
                    case "notice" -> b.notices.add(n);
                    default -> {
                        // Not a line this version writes.
                    }
                }
            }
            for (Line l : events) {
                if (l.event() != null
                        && l.event().path("type").asText().equals("model.response")
                        && l.event().has("bodyId")) {
                    b.answered.add(l.event().path("bodyId").asText());
                }
            }
            return b;
        }

        void show(PrintStream out, boolean json, String id, String kind) {
            JsonNode n = (kind.equals("request") ? requests : responses).get(id);
            if (n == null || !shown.add(kind + " " + id)) {
                return;
            }
            if (json) {
                out.println(TerminalSafe.escapeJson(Json.write(n)));
                return;
            }
            for (String line : lines(n)) {
                out.println(line);
            }
        }

        /** The exchanges no event points at (context lookups, the reviewer) and the cap's notice, in the file's order. */
        void rest(PrintStream out, boolean json, List<String> agents) {
            boolean first = true;
            for (var e : requests.entrySet()) {
                if (shown.contains("request " + e.getKey())
                        || !agents.isEmpty()
                                && !agents.contains(e.getValue().path("agent").asText("main"))) {
                    continue;
                }
                if (first && !json) {
                    out.println("Logged exchanges no event points at (context lookups, the reviewer):");
                    first = false;
                }
                show(out, json, e.getKey(), "request");
                show(out, json, e.getKey(), "response");
            }
            for (JsonNode n : notices) {
                out.println(
                        json
                                ? TerminalSafe.escapeJson(Json.write(n))
                                : "    ▸ "
                                        + TerminalSafe.escape(n.path("notice").asText()));
            }
        }

        /** One exchange line as indented text: a heading, the headers, then the body or stream, controls escaped. */
        static List<String> lines(JsonNode n) {
            List<String> out = new ArrayList<>();
            boolean req = n.path("kind").asText().equals("request");
            String cut = n.path("truncated").asBoolean()
                    ? "  (cut at 8 MiB of " + size(n.path("size").asLong()) + ")"
                    : "";
            if (req) {
                out.add("    ▸ request " + esc(n.path("id").asText()) + "  "
                        + esc(n.path("method").asText()) + " "
                        + esc(n.path("url").asText())
                        + "  (" + esc(n.path("agent").asText()) + ", profile "
                        + esc(n.path("profile").asText()) + ", attempt "
                        + n.path("attempt").asInt() + ")" + cut);
            } else {
                String status = n.path("status").isNull()
                        ? "no response"
                        : "HTTP " + n.path("status").asInt();
                String end = n.path("end").asText()
                        + (n.hasNonNull("reason") ? ": " + n.path("reason").asText() : "");
                out.add("    ▸ response " + esc(n.path("id").asText()) + "  " + status + "  "
                        + n.path("durationMs").asLong() + " ms  " + esc(end) + cut);
            }
            n.path("headers")
                    .properties()
                    .forEach(h -> out.add(
                            "      " + esc(h.getKey()) + ": " + esc(h.getValue().asText())));
            String text;
            JsonNode body = req ? n.get("body") : n.get("stream");
            if (body == null || body.isNull()) {
                text = "";
            } else if (body.isTextual()) {
                text = body.asText();
            } else {
                try {
                    text = Json.MAPPER.writerWithDefaultPrettyPrinter().writeValueAsString(body);
                } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
                    text = Json.write(body);
                }
            }
            if (!text.isEmpty()) {
                out.add("");
                for (String t : text.split("\n", -1)) {
                    out.add("      " + esc(t));
                }
            }
            return out;
        }

        private static String esc(String s) {
            return TerminalSafe.escape(s);
        }
    }
}
