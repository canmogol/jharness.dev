package dev.jharness.events;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.io.ByteArrayInputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** JHarness's own answers about events; compare.ts has the questions. */
public final class EventAnswers {
    static List<String> strings(JsonNode n) {
        List<String> out = new ArrayList<>();
        n.forEach(x -> out.add(x.asText()));
        return out;
    }

    static String hex(String s) {
        return HexFormat.of().formatHex(s.getBytes(StandardCharsets.UTF_8));
    }

    static Map<String, List<String>> headers(JsonNode n) {
        Map<String, List<String>> out = new LinkedHashMap<>();
        n.forEach(h -> out.computeIfAbsent(h.get(0).asText(), k -> new ArrayList<>()).add(h.get(1).asText()));
        return out;
    }

    static String text(JsonNode n) {
        return n == null || n.isNull() ? null : n.asText();
    }

    /**
     * The one listed difference (product/differences.md): a stream that ends inside the JSON of its last line loses that line's
     * payload. The original is asked with a line that it leaves alone in its place, which {@link #cutLine} then fills in.
     */
    static String withoutCutLine(String stream, List<String> secrets) {
        int start = stream.lastIndexOf('\n') + 1;
        String line = stream.substring(start);
        if (secrets.stream().noneMatch(s -> s.length() >= BodyLog.MIN_SECRET) || !line.startsWith("data:")) {
            return stream;
        }
        String cr = line.endsWith("\r") ? "\r" : "";
        String payload = line.substring(5, line.length() - cr.length());
        payload = payload.startsWith(" ") ? payload.substring(1) : payload;
        if (!payload.startsWith("{") && !payload.startsWith("[") || payload.equals("[DONE]")) {
            return stream;
        }
        try {
            Json.parse(payload);
            return stream;
        } catch (IllegalArgumentException e) {
            return stream.substring(0, start) + ":cut:" + cr;
        }
    }

    static String cutLine(String answer) {
        return answer.replace(":cut:", "data: (unfinished line, left out)");
    }

    /** What differs in every run, replaced. */
    static String masked(String s) {
        return s.replaceAll("\"id\":\"[0-9a-f]{8}-", "\"id\":\"X-")
                .replaceAll("\"time\":\"[^\"]*\"", "\"time\":\"T\"")
                .replaceAll("\"durationMs\":\\d+", "\"durationMs\":0");
    }

    /** The answer, or null when the question isn't about events. */
    public static String answer(String kind, JsonNode q, Path tree) throws Exception {
        switch (kind) {
            case "json":
                return Json.write(Json.parse(q.get("text").asText()));
            case "double":
                return Json.write(Json.object().put("v", Double.parseDouble(q.get("text").asText())));
            case "string":
                return hex(Json.write(Json.object().put("v", q.get("text").asText())));
            case "event": {
                EventBus bus = new EventBus("s-1", Clock.fixed(Instant.ofEpochMilli(q.get("at").asLong()), ZoneOffset.UTC));
                Origin o = new Origin(q.get("agent").asText(), q.get("turn").asInt());
                Event e = null;
                for (int i = 0; i < 2; i++) {
                    e = switch (q.get("by").asText()) {
                        case "host" -> bus.publish(o, q.get("type").asText(), Json.parseObject(q.get("raw").asText()));
                        case "guest" -> bus.publishGuest(o, q.get("raw").asText());
                        default -> bus.publishPlugin(o, q.get("by").asText(), q.get("raw").asText());
                    };
                }
                String line = e.toJsonLine();
                return line.substring(0, 23) + line.substring(29);
            }
            case "level":
                return EventLevel.of(q.get("agent").asText(), q.get("type").asText(), Json.parse(q.get("raw").asText()));
            case "shows":
                return "" + EventLevel.shows(text(q.get("choice")), text(q.get("level")));
            case "stamp":
                return EventLevel.stampLine(q.get("text").asText());
            case "folder":
                return SessionLog.folderFor(q.get("text").asText());
            case "log": {
                Path file = tree.resolve("log-" + q.get("n").asInt() + ".jsonl");
                byte[] bytes = Base64.getDecoder().decode(q.get("bytes").asText());
                Files.write(file, bytes);
                StringBuilder b = new StringBuilder();
                try {
                    for (JsonNode n : SessionLog.read(file)) {
                        b.append(Json.write(n)).append(' ');
                    }
                } catch (java.nio.charset.CharacterCodingException e) {
                    b.append("not UTF-8");
                } catch (IllegalArgumentException e) {
                    b.append("no: ").append(e.getMessage());
                }
                // Opening cuts a torn tail; the next event follows the last whole line.
                Path ws = Files.createDirectories(tree.resolve("ws"));
                Path home = tree.resolve("home");
                Path in = SessionLog.pathFor(home, ws, "s-" + q.get("n").asInt());
                SessionLog.createPrivateDirs(home, in.getParent());
                Files.write(in, bytes);
                SessionLog.open(home, ws, "s-" + q.get("n").asInt()).close();
                return b + "| " + HexFormat.of().formatHex(Files.readAllBytes(in));
            }
            case "find": {
                Path home = tree.resolve("find-" + q.get("n").asInt());
                Path ws = tree.getParent().resolve("found");
                Files.createDirectories(ws);
                for (JsonNode f : q.get("files")) {
                    String folder = f.get("folder").asText();
                    Path p = SessionLogs.root(home)
                            .resolve(folder.isEmpty() ? SessionLog.projectFolder(ws) : folder)
                            .resolve(f.get("name").asText());
                    Files.createDirectories(p.getParent());
                    Files.writeString(p, "");
                    Files.setLastModifiedTime(p, java.nio.file.attribute.FileTime.fromMillis(f.get("at").asLong()));
                }
                StringBuilder b = new StringBuilder();
                SessionLogs.project(home, ws).forEach(e -> b.append(e.id()).append(' ').append(e.started().toEpochMilli()).append(' '));
                b.append('|');
                SessionLogs.all(home).forEach(e -> b.append(home.relativize(e.file())).append(' '));
                for (String arg : strings(q.get("args"))) {
                    try {
                        b.append('|').append(home.relativize(SessionLogs.resolve(home, ws, arg)));
                    } catch (SessionLogs.LookupException e) {
                        b.append(e.getMessage());
                    }
                }
                return b.toString();
            }
            case "redact":
                return BodyLog.redact(q.get("text").asText(), strings(q.get("secrets"))) + " | "
                        + BodyLog.dropSecretPrefix(q.get("text").asText(), strings(q.get("secrets")));
            case "url":
                try {
                    return BodyLog.redactUrl(new URI(q.get("text").asText()), strings(q.get("secrets")));
                } catch (java.net.URISyntaxException e) {
                    return "not a URI";
                }
            case "stream":
                return cutLine(BodyLog.redactStream(
                        withoutCutLine(q.get("text").asText(), strings(q.get("secrets"))), strings(q.get("secrets"))));
            case "bodies": {
                Path file = tree.resolve("bodies-" + q.get("n").asInt() + "/.jharness/s" + BodyLog.SUFFIX);
                try (BodyLog log = BodyLog.at(file, q.get("max").asLong())) {
                    log.secrets(strings(q.get("session")));
                    List<String> known = new ArrayList<>(strings(q.get("session")));
                    known.addAll(strings(q.get("secrets")));
                    known.removeIf(String::isBlank);
                    for (JsonNode r : q.get("requests")) {
                        BodyLog.Exchange x = log.request("main", "p", 1, "POST", URI.create("http://h/v1"), headers(r.get("headers")),
                                text(r.get("body")), strings(q.get("secrets")));
                        x.received(r.get("status").asInt(), headers(r.get("answered")));
                        byte[] all = withoutCutLine(r.get("stream").asText(), known).getBytes(StandardCharsets.UTF_8);
                        try (var in = x.capture(new ByteArrayInputStream(all))) {
                            in.readNBytes(all.length);
                        }
                        x.ended(r.get("end").asText(), text(r.get("reason")));
                    }
                }
                return cutLine(masked(Files.readString(file)));
            }
            default:
                return null;
        }
    }
}
