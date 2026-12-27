package dev.jharness.mcp;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.sun.net.httpserver.HttpServer;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.net.http.HttpClients;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** What the original's MCP classes answer to the questions of compare.ts. */
public final class McpAnswers {
    static final Duration T = Duration.ofSeconds(20);

    /** A server's output: a part more after each request, and the end once everything that is waited for was written. */
    static final class Script extends InputStream {
        final List<byte[]> parts;
        final int lines;
        final ByteArrayOutputStream sent = new ByteArrayOutputStream();
        private ByteArrayInputStream now = new ByteArrayInputStream(new byte[0]);
        private int given;
        private boolean over;

        Script(JsonNode parts, int lines) {
            this.parts = new ArrayList<>();
            parts.forEach(p -> this.parts.add(Base64.getDecoder().decode(p.asText())));
            this.lines = lines;
        }

        private List<String> lines() {
            String all = sent.toString(StandardCharsets.UTF_8);
            return List.of(all.isEmpty() ? new String[0] : all.split("\n"));
        }

        private int requests() {
            return (int) lines().stream().filter(l -> l.matches("(?s)\\{\"jsonrpc\":\"2.0\",(\"id\":\\d+,)?\"method\":.*")).count();
        }

        @Override
        public synchronized int read(byte[] b, int off, int len) {
            while (now.available() == 0) {
                if (given < parts.size() && requests() > given) {
                    now = new ByteArrayInputStream(parts.get(given++));
                } else if (given == parts.size() && requests() >= lines) {
                    over = true;
                    notifyAll();
                    return -1;
                } else {
                    try {
                        wait();
                    } catch (InterruptedException e) {
                        return -1;
                    }
                }
            }
            return now.read(b, off, len);
        }

        @Override
        public int read() {
            throw new UnsupportedOperationException();
        }

        OutputStream out() {
            return new OutputStream() {
                @Override
                public void write(int b) {
                    throw new UnsupportedOperationException();
                }

                @Override
                public void write(byte[] b, int off, int len) {
                    synchronized (Script.this) {
                        sent.write(b, off, len);
                        Script.this.notifyAll();
                    }
                }
            };
        }

        /** Everything the client wrote, once it read to the end: its requests, then its answers. */
        synchronized String all() throws InterruptedException {
            // A call that failed asks no more.
            for (long end = System.nanoTime() + 50_000_000L; !over && (requests() >= lines || System.nanoTime() < end); ) {
                wait(20);
            }
            List<String> own = new ArrayList<>(), replies = new ArrayList<>();
            lines().forEach(l -> (l.contains("\"method\":") && !l.contains("\"error\":") ? own : replies).add(l));
            return String.join("\n", own) + "\n--\n" + String.join("\n", replies);
        }
    }

    interface Call {
        JsonNode run() throws McpClient.McpException;
    }

    static List<String> texts(JsonNode n) {
        List<String> out = new ArrayList<>();
        n.forEach(x -> out.add(x.asText()));
        return out;
    }

    static String result(Call c) {
        try {
            JsonNode r = c.run();
            return r.isMissingNode() ? "nothing" : Json.write(r) + "|" + String.join("|", McpClient.texts(r));
        } catch (McpClient.McpException e) {
            return "failed: " + e.getMessage();
        }
    }

    static String call(McpClient c, String what) {
        return result(() -> switch (what) {
            case "init" -> c.initialize(T);
            case "list" -> c.listTools(T);
            default -> c.callTool("t", Json.parse("{\"a\":[1.0,\"\\u001f\"]}"), T);
        });
    }

    static volatile JsonNode canned;
    static HttpServer server;

    static String http(JsonNode q) throws Exception {
        if (server == null) {
            server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
            server.createContext("/mcp", x -> {
                x.getRequestBody().readAllBytes();
                byte[] body = Base64.getDecoder().decode(canned.get("body").asText());
                if (canned.hasNonNull("type")) {
                    x.getResponseHeaders().add("Content-Type", canned.get("type").asText());
                }
                x.sendResponseHeaders(canned.get("status").asInt(), body.length == 0 ? -1 : body.length);
                x.getResponseBody().write(body);
                x.close();
            });
            server.start();
        }
        canned = q;
        McpClient c = McpClient.http(
                        HttpClients.create(),
                        URI.create("http://127.0.0.1:" + server.getAddress().getPort() + "/mcp"),
                        "tok")
                .redacting(texts(q.get("secrets")));
        return call(c, "tool").replace(":" + server.getAddress().getPort() + "/", ":PORT/");
    }

    static String servers(JsonNode q) {
        Map<String, McpServers.Server> all = new LinkedHashMap<>();
        q.get("servers").forEach(s -> all.put(
                s.get("name").asText(),
                new McpServers.Server(
                        s.get("name").asText(), "stdio", null, (ArrayNode) s.get("tools"), s.get("error").asText(null), T, null)));
        // One at most, as of() copies them into a map without an order.
        McpServers m = McpServers.of(all, new EventBus("s-compare"), () -> Origin.main(1));
        String server = q.get("server").asText(null);
        try {
            if (q.get("tool").isNull()) {
                return Json.write(m.list(server));
            }
            return m.check(server, q.get("tool").asText()).name();
        } catch (IllegalArgumentException e) {
            return "failed: " + e.getMessage();
        }
    }

    public static String answer(JsonNode q) throws Exception {
        switch (q.get("kind").asText()) {
            case "lines" -> {
                Lines r = new Lines(new ByteArrayInputStream(Base64.getDecoder().decode(q.get("bytes").asText())), q.get("max").asInt());
                List<String> out = new ArrayList<>();
                for (String l; (l = r.next()) != null; ) {
                    out.add(r.tooLong() ? "too long" : "=" + l);
                }
                return String.join("|", out);
            }
            case "stdio" -> {
                Script s = new Script(q.get("parts"), q.get("lines").asInt());
                McpClient c = McpClient.stdio(s, s.out(), "compare").redacting(texts(q.get("secrets")));
                String r = call(c, q.get("call").asText());
                return r + "\n" + s.all();
            }
            case "http" -> {
                return http(q);
            }
            case "servers" -> {
                return servers(q);
            }
            default -> {
                return null;
            }
        }
    }

    public static void close() {
        if (server != null) {
            server.stop(0);
        }
    }
}
