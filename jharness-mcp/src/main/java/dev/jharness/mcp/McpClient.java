package dev.jharness.mcp;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.fasterxml.jackson.databind.node.TextNode;
import dev.jharness.events.Json;
import dev.jharness.process.Redaction;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicLong;

/**
 * A small MCP client (spec 037, D-023, D-076): JSON-RPC 2.0 over a stdio server's pipes or a streamable
 * HTTP endpoint. It speaks {@code initialize}, {@code tools/list} and {@code tools/call}; it answers a
 * server's {@code ping} and refuses its other requests.
 */
public final class McpClient implements AutoCloseable {

    public static final String PROTOCOL = "2025-06-18";
    /** Longest JSON message accepted from a server. */
    static final int MAX_MESSAGE = 8 << 20;

    /** One way to send messages to a server. */
    interface Transport extends AutoCloseable {
        JsonNode request(ObjectNode message, Duration timeout)
                throws IOException, TimeoutException, InterruptedException;

        void notify(ObjectNode message) throws IOException, InterruptedException;

        @Override
        void close();
    }

    /** A failed call: the server's JSON-RPC error, or a broken connection. */
    public static final class McpException extends Exception {
        public McpException(String message) {
            super(message);
        }
    }

    private final Transport transport;
    private final AtomicLong ids = new AtomicLong();
    private volatile JsonNode serverInfo;
    private volatile List<String> secrets = List.of();

    private McpClient(Transport transport) {
        this.transport = transport;
    }

    /** Over a stdio server's pipes: one JSON message per line. */
    public static McpClient stdio(InputStream fromServer, OutputStream toServer, String name) {
        return new McpClient(new Stdio(fromServer, toServer, name));
    }

    /** Over streamable HTTP; {@code token} is sent as a bearer token, or null. */
    public static McpClient http(HttpClient client, URI url, String token) {
        return new McpClient(new Http(client, url, token));
    }

    /**
     * Review F1 (spec 193): the secrets this server was given; no text it sends back (results, errors, tool lists) shows
     * them.
     */
    public McpClient redacting(List<String> secrets) {
        this.secrets = List.copyOf(secrets);
        return this;
    }

    /** {@code initialize} then {@code notifications/initialized}. */
    public JsonNode initialize(Duration timeout) throws McpException {
        ObjectNode params = Json.object().put("protocolVersion", PROTOCOL);
        params.putObject("capabilities");
        params.putObject("clientInfo").put("name", "jharness").put("version", "0.1");
        JsonNode r = call("initialize", params, timeout);
        serverInfo = r;
        guarded(() -> {
            transport.notify(Json.object().put("jsonrpc", "2.0").put("method", "notifications/initialized"));
            return null;
        });
        return r;
    }

    public JsonNode serverInfo() {
        return serverInfo;
    }

    /** Every tool, following {@code nextCursor}. */
    public ArrayNode listTools(Duration timeout) throws McpException {
        ArrayNode all = Json.array();
        String cursor = null;
        for (int page = 0; page < 50; page++) {
            ObjectNode p = Json.object();
            if (cursor != null) {
                p.put("cursor", cursor);
            }
            JsonNode r = call("tools/list", p, timeout);
            r.path("tools").forEach(all::add);
            cursor = r.path("nextCursor").isTextual() ? r.get("nextCursor").asText() : null;
            if (cursor == null) {
                break;
            }
        }
        return all;
    }

    /** {@code tools/call}: the result object ({@code content}, {@code isError}, {@code structuredContent}). */
    public JsonNode callTool(String name, JsonNode arguments, Duration timeout) throws McpException {
        ObjectNode p = Json.object().put("name", name);
        p.set("arguments", arguments == null || arguments.isNull() ? Json.object() : arguments);
        return call("tools/call", p, timeout);
    }

    /**
     * Review F1 (spec 193): every answer and every error passes here, so this is the one place a server's secrets are
     * taken out of what it sends back, before any of it reaches events, the session log or the model.
     */
    private JsonNode call(String method, ObjectNode params, Duration timeout) throws McpException {
        List<String> hidden = secrets;
        return guarded(() -> clean(callRaw(method, params, timeout), hidden));
    }

    /** One step that talks to the server; it may throw anything. */
    private interface Step<T> {
        T run() throws Exception;
    }

    /**
     * Review R1, R2 (fourth round): every request and notification runs here, so no exception text leaves the client
     * with a server's secret in it. The JDK's HTTP client quotes what the server sent (a Content-Length, a status line, a
     * header name) in its own messages; each is redacted and rethrown as an McpException with no cause to carry the raw
     * text.
     */
    private <T> T guarded(Step<T> step) throws McpException {
        List<String> hidden = secrets;
        try {
            return step.run();
        } catch (McpException e) {
            throw new McpException(Redaction.redact(e.getMessage(), hidden));
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new McpException("interrupted");
        } catch (IOException e) {
            throw new McpException(Redaction.redact("the server closed the connection: " + text(e), hidden));
        } catch (Exception e) {
            throw new McpException(Redaction.redact("the server's answer couldn't be read: " + text(e), hidden));
        }
    }

    private static String text(Exception e) {
        return e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
    }

    private static JsonNode clean(JsonNode n, List<String> hidden) {
        if (hidden.isEmpty()) {
            return n;
        }
        if (n.isTextual()) {
            return TextNode.valueOf(Redaction.redact(n.asText(), hidden));
        }
        if (n.isNumber()) {
            // Review R2 (third round): an all-digit secret sent back as a number becomes the redacted text. Review R3
            // (fourth round): a float or exponent renders as 7.3519024E7, so its plain digits are checked too.
            String t = n.asText();
            String r = Redaction.redact(t, hidden);
            if (!r.equals(t)) {
                return TextNode.valueOf(r);
            }
            if (!n.isBigDecimal() && !Double.isFinite(n.doubleValue())) {
                // Review R3 (fifth round): 1e400 reads as Infinity, which has no plain digits.
                return n;
            }
            String plain = n.decimalValue().toPlainString();
            String p = Redaction.redact(plain, hidden);
            if (!p.equals(plain)
                    || !Redaction.redact(plain.replace(".", ""), hidden).equals(plain.replace(".", ""))) {
                return TextNode.valueOf(p.equals(plain) ? "***" : p);
            }
            return n;
        }
        if (n.isArray()) {
            ArrayNode a = Json.array();
            n.forEach(x -> a.add(clean(x, hidden)));
            return a;
        }
        if (n.isObject()) {
            ObjectNode o = Json.object();
            n.properties().forEach(e -> o.set(Redaction.redact(e.getKey(), hidden), clean(e.getValue(), hidden)));
            return o;
        }
        return n;
    }

    private JsonNode callRaw(String method, ObjectNode params, Duration timeout) throws McpException {
        long id = ids.incrementAndGet();
        ObjectNode m = Json.object().put("jsonrpc", "2.0").put("id", id).put("method", method);
        m.set("params", params);
        JsonNode r;
        try {
            r = transport.request(m, timeout);
        } catch (TimeoutException e) {
            throw new McpException(method + " took longer than " + timeout.toSeconds() + " s");
        } catch (BadAnswer e) {
            throw new McpException(e.shown(secrets));
        } catch (IOException e) {
            throw new McpException("the server closed the connection: "
                    + (e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage()));
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new McpException("interrupted");
        }
        if (r.has("error")) {
            JsonNode e = r.get("error");
            throw new McpException("the server answered " + e.path("code").asInt() + ": "
                    + e.path("message").asText());
        }
        return r.path("result");
    }

    @Override
    public void close() {
        try {
            transport.close();
        } catch (RuntimeException e) {
            // Review R2 (fourth round): nothing to report on close, and its text could quote the server.
        }
    }

    /** Spec 163: the server answered, but not with what MCP expects: an HTTP error, text that isn't JSON, a line too long. */
    static final class BadAnswer extends IOException {
        /** Review R1 (third round): the server's own text this answer quotes, whole, so it is redacted before the cut. */
        private final String quoted;

        BadAnswer(String message) {
            this(message, null);
        }

        BadAnswer(String message, String quoted) {
            super(message);
            this.quoted = quoted;
        }

        /** The message, with the quoted text's secrets replaced first and only then cut to 80 characters. */
        String shown(List<String> secrets) {
            if (quoted == null) {
                return getMessage();
            }
            String q = Redaction.redact(quoted, secrets);
            q = q.length() > 80 ? q.substring(0, 80) + "…" : q;
            return getMessage() + q.replaceAll("\\p{Cntrl}", " ");
        }
    }

    /** Newline-delimited JSON over pipes; a reader thread matches responses to requests by id. */
    static final class Stdio implements Transport {
        private final OutputStream out;
        private final Map<Long, CompletableFuture<JsonNode>> waiting = new ConcurrentHashMap<>();
        private volatile IOException closed;

        Stdio(InputStream in, OutputStream out, String name) {
            this.out = out;
            Thread.ofPlatform().daemon().name("mcp-" + name).start(() -> read(in));
        }

        private void read(InputStream in) {
            try (in) {
                Lines r = new Lines(in, MAX_MESSAGE);
                String line;
                while ((line = r.next()) != null) {
                    if (r.tooLong() || line.isBlank()) {
                        continue;
                    }
                    JsonNode m;
                    try {
                        m = Json.parse(line);
                    } catch (IllegalArgumentException e) {
                        continue;
                    }
                    handle(m);
                }
                closed = new IOException("the server's output ended");
            } catch (IOException e) {
                closed = e;
            }
            waiting.values().forEach(f -> f.completeExceptionally(closed));
            waiting.clear();
        }

        private void handle(JsonNode m) {
            if (m.has("method")) {
                if (m.has("id")) {
                    // A request from the server: ping is answered; nothing else is offered.
                    ObjectNode reply = Json.object().put("jsonrpc", "2.0");
                    reply.set("id", m.get("id"));
                    if (m.get("method").asText().equals("ping")) {
                        reply.putObject("result");
                    } else {
                        reply.putObject("error")
                                .put("code", -32601)
                                .put(
                                        "message",
                                        "JHarness doesn't offer "
                                                + m.get("method").asText());
                    }
                    try {
                        send(reply);
                    } catch (IOException e) {
                        // The read loop sees the end.
                    }
                }
                return;
            }
            if (m.has("id") && m.get("id").canConvertToLong()) {
                CompletableFuture<JsonNode> f = waiting.remove(m.get("id").asLong());
                if (f != null) {
                    f.complete(m);
                }
            }
        }

        private synchronized void send(JsonNode m) throws IOException {
            out.write((Json.write(m) + "\n").getBytes(StandardCharsets.UTF_8));
            out.flush();
        }

        @Override
        public JsonNode request(ObjectNode message, Duration timeout)
                throws IOException, TimeoutException, InterruptedException {
            if (closed != null) {
                throw closed;
            }
            CompletableFuture<JsonNode> f = new CompletableFuture<>();
            long id = message.get("id").asLong();
            waiting.put(id, f);
            // Spec 163: the reader may have ended between the check above and the put; it completes only what it saw.
            IOException gone = closed;
            if (gone != null) {
                waiting.remove(id);
                throw gone;
            }
            send(message);
            try {
                return f.get(timeout.toMillis(), TimeUnit.MILLISECONDS);
            } catch (java.util.concurrent.ExecutionException e) {
                throw e.getCause() instanceof IOException io ? io : new IOException(e.getCause());
            } finally {
                waiting.remove(id);
            }
        }

        @Override
        public void notify(ObjectNode message) throws IOException {
            send(message);
        }

        @Override
        public void close() {
            try {
                out.close();
            } catch (IOException e) {
                // Already closed.
            }
        }
    }

    /** Streamable HTTP: each message is a POST; the answer is JSON or a server-sent event stream. */
    static final class Http implements Transport {
        private final HttpClient client;
        private final URI url;
        private final String token;
        private volatile String session;
        /** Spec 168: the protocol version the server answered to initialize, sent on every later request; null before. */
        private volatile String version;

        Http(HttpClient client, URI url, String token) {
            this.client = client;
            this.url = url;
            this.token = token;
        }

        private HttpRequest.Builder post(JsonNode m, Duration timeout) {
            HttpRequest.Builder b = HttpRequest.newBuilder(url)
                    .timeout(timeout)
                    .header("Content-Type", "application/json")
                    .header("Accept", "application/json, text/event-stream")
                    .POST(HttpRequest.BodyPublishers.ofString(Json.write(m)));
            if (token != null) {
                b.header("Authorization", "Bearer " + token);
            }
            if (session != null) {
                b.header("Mcp-Session-Id", session);
            }
            if (version != null) {
                b.header("MCP-Protocol-Version", version);
            }
            return b;
        }

        @Override
        public JsonNode request(ObjectNode message, Duration timeout)
                throws IOException, TimeoutException, InterruptedException {
            long deadline = System.nanoTime() + timeout.toNanos();
            HttpResponse<InputStream> r;
            try {
                r = client.send(post(message, timeout).build(), HttpResponse.BodyHandlers.ofInputStream());
            } catch (java.net.http.HttpTimeoutException e) {
                throw new TimeoutException(e.getMessage());
            }
            r.headers().firstValue("Mcp-Session-Id").ifPresent(s -> session = s);
            if (r.statusCode() / 100 != 2) {
                r.body().close();
                throw new BadAnswer("the server answered HTTP " + r.statusCode() + " (" + url + ")");
            }
            String type = r.headers().firstValue("Content-Type").orElse("");
            // Spec 163: the request timeout ends at the headers; the body gets what is left of the call's time.
            InputStream body = r.body();
            java.util.concurrent.atomic.AtomicBoolean late = new java.util.concurrent.atomic.AtomicBoolean();
            Thread timer = Thread.ofVirtual().name("mcp-http-deadline").start(() -> {
                long left;
                while ((left = deadline - System.nanoTime()) > 0) {
                    java.util.concurrent.locks.LockSupport.parkNanos(left);
                    if (Thread.interrupted()) {
                        return;
                    }
                }
                late.set(true);
                try {
                    body.close();
                } catch (IOException e) {
                    // Closing ends the blocked read.
                }
            });
            try (InputStream in = body) {
                JsonNode answer = type.startsWith("text/event-stream")
                        ? events(in, message.get("id").asLong())
                        : parse(new String(in.readNBytes(MAX_MESSAGE), StandardCharsets.UTF_8));
                if (message.path("method").asText().equals("initialize")) {
                    // Spec 168: later requests carry the version the server answered (the transport's
                    // MCP-Protocol-Version).
                    JsonNode v = answer.path("result").path("protocolVersion");
                    version = v.isTextual() && !v.asText().isBlank() ? v.asText() : PROTOCOL;
                }
                return answer;
            } catch (IOException e) {
                if (late.get()) {
                    throw new TimeoutException("no answer in time");
                }
                throw e;
            } finally {
                timer.interrupt();
            }
        }

        private static JsonNode parse(String text) throws BadAnswer {
            try {
                return Json.parse(text);
            } catch (IllegalArgumentException e) {
                // Review R1 (third round): quoted whole (up to 64 KiB); BadAnswer.shown replaces secrets, then cuts.
                throw new BadAnswer(
                        "the server's answer is not JSON: ", text.length() > 65_536 ? text.substring(0, 65_536) : text);
            }
        }

        /** The first event whose data is the response to {@code id}. */
        private static JsonNode events(InputStream in, long id) throws IOException {
            Lines r = new Lines(in, MAX_MESSAGE);
            StringBuilder data = new StringBuilder();
            String line;
            while ((line = r.next()) != null) {
                if (r.tooLong() || data.length() + line.length() > MAX_MESSAGE) {
                    throw new BadAnswer("the server sent an event longer than " + (MAX_MESSAGE >> 20) + " MiB");
                }
                if (line.startsWith("data:")) {
                    data.append(line.substring(5).strip());
                } else if (line.isEmpty() && !data.isEmpty()) {
                    JsonNode m = parse(data.toString());
                    data.setLength(0);
                    if (!m.has("method") && m.path("id").asLong(-1) == id) {
                        return m;
                    }
                }
            }
            if (!data.isEmpty()) {
                JsonNode m = parse(data.toString());
                if (m.path("id").asLong(-1) == id) {
                    return m;
                }
            }
            throw new IOException("the event stream ended without an answer");
        }

        @Override
        public void notify(ObjectNode message) throws IOException, InterruptedException {
            HttpResponse<Void> r =
                    client.send(post(message, Duration.ofSeconds(30)).build(), HttpResponse.BodyHandlers.discarding());
            if (r.statusCode() / 100 != 2) {
                throw new BadAnswer("the server answered HTTP " + r.statusCode() + " (" + url + ")");
            }
        }

        @Override
        public void close() {
            String s = session;
            if (s != null) {
                try {
                    HttpRequest.Builder b = HttpRequest.newBuilder(url)
                            .timeout(Duration.ofSeconds(5))
                            .header("Mcp-Session-Id", s)
                            .DELETE();
                    if (token != null) {
                        b.header("Authorization", "Bearer " + token);
                    }
                    if (version != null) {
                        b.header("MCP-Protocol-Version", version);
                    }
                    client.send(b.build(), HttpResponse.BodyHandlers.discarding());
                } catch (IOException | RuntimeException e) {
                    // The server forgets the session on its own.
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            }
        }
    }

    static List<String> texts(JsonNode result) {
        List<String> out = new java.util.ArrayList<>();
        result.path("content").forEach(c -> {
            if (c.path("type").asText().equals("text")) {
                out.add(c.path("text").asText());
            }
        });
        return out;
    }
}
