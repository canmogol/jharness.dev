package dev.jharness.lsp;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Json;
import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicLong;

/**
 * A small LSP client connection (spec 166, D-202): JSON-RPC 2.0 over a language server's stdin and stdout, each message
 * framed by a {@code Content-Length} header. A reader thread matches responses to requests by id, hands notifications to
 * the {@link Listener}, and answers the few requests servers send a client: {@code workspace/configuration} (no settings),
 * {@code workspace/workspaceFolders}, capability registration and progress tokens; any other request gets "method not found".
 * Spec 180 (D-229): {@code workspace/applyEdit} goes to {@link Listener#applyEdit}, which answers it with {@link #reply}.
 */
final class LspConnection implements AutoCloseable {

    /** Longest message accepted from a server; a longer one ends the connection. */
    static final int MAX_MESSAGE = 16 << 20;
    /** Longest header line. */
    static final int MAX_HEADER = 1024;

    /** What the server sends that isn't a response. */
    interface Listener {
        void notification(String method, JsonNode params);

        /** The server's output ended or broke; called once. */
        void closed(String why);

        /**
         * Spec 180: the server asks the client to apply an edit; the listener must answer with {@link #reply}, now or later.
         * Called on the reader thread, so it must not wait. By default it is refused.
         */
        default void applyEdit(LspConnection c, JsonNode id, JsonNode params) {
            c.reply(id, refusedEdit("JHarness applies a language server's edits only through api.code"));
        }
    }

    /** An {@code ApplyWorkspaceEditResult} that says no. */
    static JsonNode refusedEdit(String why) {
        return Json.object().put("applied", false).put("failureReason", why);
    }

    /** A failed request: the server's JSON-RPC error, a timeout or a broken connection. */
    static final class LspException extends Exception {
        private static final long serialVersionUID = 1L;

        LspException(String message) {
            super(message);
        }
    }

    private final OutputStream out;
    private final Listener listener;
    private final ArrayNode folders;
    private final AtomicLong ids = new AtomicLong();
    private final Map<Long, CompletableFuture<JsonNode>> waiting = new ConcurrentHashMap<>();
    private volatile String closed;

    /**
     * @param folders the workspace folders to answer {@code workspace/workspaceFolders} with
     */
    LspConnection(InputStream in, OutputStream out, String name, Listener listener, ArrayNode folders) {
        this.out = out;
        this.listener = listener;
        this.folders = folders.deepCopy();
        Thread.ofPlatform().daemon().name("lsp-" + name).start(() -> read(in));
    }

    boolean open() {
        return closed == null;
    }

    private void read(InputStream raw) {
        String why = "the server's output ended";
        try (InputStream in = new BufferedInputStream(raw)) {
            while (true) {
                byte[] body = readMessage(in);
                if (body == null) {
                    break;
                }
                JsonNode m;
                try {
                    m = Json.parse(new String(body, StandardCharsets.UTF_8));
                } catch (IllegalArgumentException e) {
                    continue;
                }
                handle(m);
            }
        } catch (IOException e) {
            why = e.getMessage() == null ? "the server's output broke" : e.getMessage();
        }
        end(why);
    }

    private void end(String why) {
        synchronized (this) {
            if (closed != null) {
                return;
            }
            closed = why;
        }
        IOException e = new IOException(why);
        waiting.values().forEach(f -> f.completeExceptionally(e));
        waiting.clear();
        listener.closed(why);
    }

    /**
     * One framed message's body, or null at the end of the stream before a header.
     *
     * @throws IOException on a missing or bad {@code Content-Length}, a message over {@link #MAX_MESSAGE}, or a cut message
     */
    static byte[] readMessage(InputStream in) throws IOException {
        long length = -1;
        boolean any = false;
        while (true) {
            String line = headerLine(in, any);
            if (line == null) {
                return null;
            }
            any = true;
            if (line.isEmpty()) {
                break;
            }
            int colon = line.indexOf(':');
            if (colon > 0
                    && line.substring(0, colon).trim().toLowerCase(Locale.ROOT).equals("content-length")) {
                try {
                    length = Long.parseLong(line.substring(colon + 1).trim());
                } catch (NumberFormatException e) {
                    throw new IOException("the server sent a bad Content-Length: " + line);
                }
            }
        }
        if (length < 0) {
            throw new IOException("the server sent a message without Content-Length");
        }
        if (length > MAX_MESSAGE) {
            throw new IOException("the server sent a message of " + length + " bytes (at most " + MAX_MESSAGE + ")");
        }
        byte[] body = in.readNBytes((int) length);
        if (body.length < length) {
            throw new IOException("the server's output ended inside a message");
        }
        return body;
    }

    /** A header line without its CRLF (a bare LF is accepted); null at the end of the stream before any byte of a message. */
    private static String headerLine(InputStream in, boolean inMessage) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        while (true) {
            int c = in.read();
            if (c < 0) {
                if (b.size() == 0 && !inMessage) {
                    return null;
                }
                throw new IOException("the server's output ended inside a header");
            }
            if (c == '\n') {
                String s = b.toString(StandardCharsets.US_ASCII);
                return s.endsWith("\r") ? s.substring(0, s.length() - 1) : s;
            }
            if (b.size() >= MAX_HEADER) {
                throw new IOException("the server sent a header line over " + MAX_HEADER + " bytes");
            }
            b.write(c);
        }
    }

    /** The bytes of one framed message. */
    static byte[] frame(JsonNode m) {
        byte[] body = Json.write(m).getBytes(StandardCharsets.UTF_8);
        byte[] head = ("Content-Length: " + body.length + "\r\n\r\n").getBytes(StandardCharsets.US_ASCII);
        byte[] all = new byte[head.length + body.length];
        System.arraycopy(head, 0, all, 0, head.length);
        System.arraycopy(body, 0, all, head.length, body.length);
        return all;
    }

    private void handle(JsonNode m) {
        if (m.has("method")) {
            String method = m.get("method").asText();
            if (m.has("id")) {
                answer(m.get("id"), method, m.path("params"));
            } else {
                try {
                    listener.notification(method, m.path("params"));
                } catch (RuntimeException e) {
                    // A listener's bug must not end the connection.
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

    /** Answers a request from the server. */
    private void answer(JsonNode id, String method, JsonNode params) {
        ObjectNode reply = Json.object().put("jsonrpc", "2.0");
        reply.set("id", id);
        if (method.equals("workspace/applyEdit")) {
            try {
                listener.applyEdit(this, id, params);
            } catch (RuntimeException e) {
                reply(id, refusedEdit("JHarness couldn't take the edit: " + e.getMessage()));
            }
            return;
        }
        switch (method) {
            case "workspace/configuration" -> {
                ArrayNode none = reply.putArray("result");
                params.path("items").forEach(i -> none.addNull());
            }
            case "workspace/workspaceFolders" -> reply.set("result", folders.deepCopy());
            case "client/registerCapability",
                    "client/unregisterCapability",
                    "window/workDoneProgress/create",
                    "window/showMessageRequest",
                    "window/showDocument" -> reply.putNull("result");
            default -> reply.putObject("error").put("code", -32601).put("message", "JHarness doesn't offer " + method);
        }
        try {
            send(reply);
        } catch (IOException e) {
            // The read loop sees the end.
        }
    }

    /** Spec 180: answers a request the server sent, with this result. */
    void reply(JsonNode id, JsonNode result) {
        ObjectNode r = Json.object().put("jsonrpc", "2.0");
        r.set("id", id);
        r.set("result", result);
        try {
            send(r);
        } catch (IOException e) {
            // The read loop sees the end.
        }
    }

    private synchronized void send(JsonNode m) throws IOException {
        if (closed != null) {
            throw new IOException(closed);
        }
        out.write(frame(m));
        out.flush();
    }

    /** A request sent, whose answer comes later. */
    record Pending(long id, String method, CompletableFuture<JsonNode> answer) {}

    /** Spec 180: sends a request without waiting; {@link #await} gets its result. */
    Pending requestAsync(String method, JsonNode params) throws LspException {
        long id = ids.incrementAndGet();
        ObjectNode m = Json.object().put("jsonrpc", "2.0").put("id", id).put("method", method);
        m.set("params", params == null ? Json.object() : params);
        CompletableFuture<JsonNode> f = new CompletableFuture<>();
        waiting.put(id, f);
        try {
            send(m);
        } catch (IOException e) {
            waiting.remove(id);
            throw new LspException("the server closed the connection: " + e.getMessage());
        }
        return new Pending(id, method, f);
    }

    /** The result of a request sent with {@link #requestAsync}, waiting at most {@code timeout}. */
    JsonNode await(Pending p, Duration timeout) throws LspException {
        String method = p.method();
        CompletableFuture<JsonNode> f = p.answer();
        long id = p.id();
        JsonNode r;
        try {
            r = f.get(Math.max(1, timeout.toMillis()), TimeUnit.MILLISECONDS);
        } catch (TimeoutException e) {
            throw new LspException(method + " took longer than " + Math.max(1, timeout.toSeconds()) + " s");
        } catch (ExecutionException e) {
            throw new LspException(
                    "the server closed the connection: " + e.getCause().getMessage());
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new LspException("interrupted");
        } finally {
            waiting.remove(id);
        }
        if (r.has("error")) {
            JsonNode e = r.get("error");
            throw new LspException("the server answered " + e.path("code").asInt() + ": "
                    + e.path("message").asText());
        }
        return r.path("result");
    }

    JsonNode request(String method, JsonNode params, Duration timeout) throws LspException {
        return await(requestAsync(method, params), timeout);
    }

    void notify(String method, JsonNode params) throws LspException {
        ObjectNode m = Json.object().put("jsonrpc", "2.0").put("method", method);
        m.set("params", params == null ? Json.object() : params);
        try {
            send(m);
        } catch (IOException e) {
            throw new LspException("the server closed the connection: " + e.getMessage());
        }
    }

    /** Closes the pipe to the server; the reader ends when the server's output does. */
    @Override
    public void close() {
        try {
            out.close();
        } catch (IOException e) {
            // Already closed.
        }
    }
}
