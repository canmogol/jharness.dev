package dev.jharness.lsp;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.config.LanguageServerSettings;
import dev.jharness.config.Settings;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.mcp.McpAnswers;
import dev.jharness.process.ChildSandbox;
import dev.jharness.process.ProcessRunner;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;

/** The original's answers to the questions of compare.ts, one line of JSON each. */
public final class Answers {
    static LanguageServers servers;

    public static void main(String[] a) throws Exception {
        List<String> out = new ArrayList<>();
        servers = new LanguageServers(
                Settings.parse(Files.readString(Path.of(a[0]).resolveSibling("settings.json")), "test").languageServers(),
                null, Path.of("/w"), Path.of("/h"), true, new EventBus("s-compare"), () -> Origin.main(1), p -> true);
        for (JsonNode q : Json.parse(Files.readString(Path.of(a[0])))) {
            String r;
            try {
                r = answer(q);
            } catch (WorkspaceEdits.Refused | CodeEdits.Failed | IOException e) {
                r = "refused: " + e.getMessage();
            }
            out.add(Json.write(Json.object().put("a", r)));
        }
        Files.write(Path.of(a[1]), (String.join("\n", out) + "\n").getBytes(StandardCharsets.UTF_8));
        McpAnswers.close();
        System.exit(0);
    }

    static byte[] bytes(JsonNode n) {
        return Base64.getDecoder().decode(n.asText());
    }

    static JsonNode json(JsonNode q, String name) {
        return q.hasNonNull(name) ? Json.parse(q.get(name).asText()) : null;
    }

    static String answer(JsonNode q) throws Exception {
        String text = q.path("text").asText();
        switch (q.get("kind").asText()) {
            case "frames" -> {
                InputStream in = new ByteArrayInputStream(bytes(q.get("bytes")));
                StringBuilder said = new StringBuilder();
                try {
                    for (byte[] b; (b = LspConnection.readMessage(in)) != null; ) {
                        said.append("=").append(Base64.getEncoder().encodeToString(b)).append("|");
                    }
                } catch (IOException e) {
                    said.append(e.getMessage());
                }
                return said.toString();
            }
            case "connection" -> {
                return connection(q);
            }
            case "uri" -> {
                return LspServer.uri(Path.of(text));
            }
            case "path" -> {
                return String.valueOf(LspServer.path(text));
            }
            case "language" -> {
                return LspServer.languageIdFor(text, "other");
            }
            case "cause" -> {
                return LspServer.cause(text);
            }
            case "position" -> {
                ObjectNode p = CodeEdits.position(text, q.get("line").asInt(), q.get("column").asInt(), "f");
                return p + CodeEdits.wordAt(text, p);
            }
            case "diagnostic" -> {
                JsonNode d = json(q, "json");
                JsonNode start = d.path("range").path("start");
                // As LspServer.publish makes them.
                String code = d.path("code").isMissingNode() || d.path("code").isNull() ? "" : d.path("code").asText();
                LspServer.Diagnostic x = new LspServer.Diagnostic(
                        start.path("line").asInt(0) + 1,
                        start.path("character").asInt(0) + 1,
                        d.path("severity").asInt(1),
                        d.path("message").asText(""),
                        d.path("source").asText(""),
                        code);
                Path f = Path.of(q.get("file").asText());
                return CodeEdits.diagnostic(d) + "\n" + servers.line(f, x) + "\n" + LanguageServers.missesFromMaven(f, x);
            }
            case "server" -> {
                LanguageServerSettings.Server s = servers.serverFor(text);
                return s == null ? "none" : s.name();
            }
            case "seconds" -> {
                return LanguageServers.seconds(q.get("ms").asLong()) + LanguageServers.count(q.get("ms").asInt(), "x");
            }
            case "plan" -> {
                return plan(q);
            }
            case "session" -> {
                return Sessions.run(q);
            }
            default -> {
                return McpAnswers.answer(q);
            }
        }
    }

    static String plan(JsonNode q) throws Exception {
        Path ws = Path.of(q.get("ws").asText());
        Map<Path, LspServer.Sent> sent = new HashMap<>();
        q.get("sent").forEach(s -> sent.put(ws.resolve(s.get("file").asText()), new LspServer.Sent(s.get("version").asInt(), s.get("text").asText())));
        JsonNode l = q.get("limits");
        WorkspaceEdits.Plan p = WorkspaceEdits.plan(
                json(q, "edit"),
                ws,
                sent::get,
                f -> q.get("old").asText().contains(f.getFileName().toString()),
                new LanguageServerSettings.Edits(l.get(0).asInt(), l.get(1).asInt(), l.get(2).asInt(), Duration.ofSeconds(30)),
                System.nanoTime() + 60_000_000_000L);
        return text(p);
    }

    static String text(WorkspaceEdits.Plan p) {
        StringBuilder out = new StringBuilder("edits " + p.edits());
        p.changes().forEach(c -> out.append("\n" + c.path() + "|" + c.before() + "|" + c.after() + "|" + c.edits() + "|" + c.movedFrom() + "|" + c.created()));
        return out.toString();
    }

    /** A connection whose server says all it has to say once it was asked something. */
    static String connection(JsonNode q) throws Exception {
        CountDownLatch asked = new CountDownLatch(1);
        CountDownLatch over = new CountDownLatch(1);
        ByteArrayInputStream all = new ByteArrayInputStream(bytes(q.get("bytes")));
        InputStream in = new InputStream() {
            @Override
            public int read() throws IOException {
                byte[] b = new byte[1];
                return read(b, 0, 1) < 0 ? -1 : b[0] & 255;
            }

            @Override
            public int read(byte[] b, int off, int len) throws IOException {
                try {
                    asked.await();
                } catch (InterruptedException e) {
                    throw new IOException(e);
                }
                return all.read(b, off, len);
            }
        };
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        StringBuffer heard = new StringBuffer();
        var folders = Json.array();
        folders.addObject().put("uri", "file:///w").put("name", "w");
        LspConnection c = new LspConnection(in, out, "compare", new LspConnection.Listener() {
            @Override
            public void notification(String method, JsonNode params) {
                heard.append("\n~").append(method).append(" ").append(params.isMissingNode() ? "nothing" : Json.write(params));
            }

            @Override
            public void closed(String why) {
                heard.append("\nclosed: ").append(why);
                over.countDown();
            }
        }, folders);
        LspConnection.Pending p = c.requestAsync("x", Json.parse("{\"é\":1.0}"));
        asked.countDown();
        over.await();
        String r;
        try {
            JsonNode n = c.await(p, Duration.ofSeconds(5));
            r = n.isMissingNode() ? "nothing" : Json.write(n);
        } catch (LspConnection.LspException e) {
            r = "failed: " + e.getMessage();
        }
        return r + heard + "\n" + out.toString(StandardCharsets.UTF_8);
    }

    static ProcessRunner runner(EventBus bus, Path ws, Path tmp, Path home) throws Exception {
        ChildSandbox s = ChildSandbox.detect(ChildSandbox.Policy.forSession(ws, tmp, home));
        if (!s.available()) {
            throw new IllegalStateException(s.reason());
        }
        return new ProcessRunner(bus, () -> Origin.main(1), 4000, s);
    }
}
