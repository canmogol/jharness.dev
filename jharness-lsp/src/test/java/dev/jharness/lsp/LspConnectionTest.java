package dev.jharness.lsp;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.events.Json;
import dev.jharness.testing.Await;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.channels.Channels;
import java.nio.channels.Pipe;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** Spec 166, AC-01: Content-Length framing, requests and their answers, the server's requests, timeouts and the end. */
class LspConnectionTest {

    /**
     * The fake server's ends of two OS pipes, as a real server has them. A {@code PipedInputStream} fails a read once the
     * thread that last wrote to it has ended ("Write end dead"), and here the server's thread often ends first.
     */
    OutputStream toClient;

    InputStream fromClient;
    LspConnection c;
    final List<String> notes = new CopyOnWriteArrayList<>();
    final List<String> closed = new CopyOnWriteArrayList<>();
    /** Runs on the connection's reader thread, which reads on only after it. */
    volatile Runnable onNotification = () -> {};

    @BeforeEach
    void setUp() throws IOException {
        Pipe toC = Pipe.open();
        Pipe fromC = Pipe.open();
        toClient = Channels.newOutputStream(toC.sink());
        fromClient = Channels.newInputStream(fromC.source());
        var folders = Json.array();
        folders.addObject().put("uri", Path.of("/w").toUri().toString()).put("name", "w");
        c = new LspConnection(
                Channels.newInputStream(toC.source()),
                Channels.newOutputStream(fromC.sink()),
                "test",
                new LspConnection.Listener() {
                    @Override
                    public void notification(String method, JsonNode params) {
                        notes.add(method + " " + Json.write(params));
                        onNotification.run();
                    }

                    @Override
                    public void closed(String why) {
                        closed.add(why);
                    }
                },
                folders);
    }

    @AfterEach
    void tearDown() throws IOException {
        c.close();
        toClient.close();
        fromClient.close();
    }

    private static InputStream in(String s) {
        return new ByteArrayInputStream(s.getBytes(StandardCharsets.UTF_8));
    }

    private void serverSends(String json) throws IOException {
        toClient.write(LspConnection.frame(Json.parse(json)));
        toClient.flush();
    }

    private JsonNode serverReads() throws IOException {
        return Json.parse(new String(LspConnection.readMessage(fromClient), StandardCharsets.UTF_8));
    }

    @Test
    void framesReadAsTheSpecificationWritesThem() throws IOException {
        assertEquals(
                "{}", new String(LspConnection.readMessage(in("Content-Length: 2\r\n\r\n{}")), StandardCharsets.UTF_8));
        assertEquals(
                "{}",
                new String(
                        LspConnection.readMessage(
                                in("content-length:2\r\nContent-Type: application/vscode-jsonrpc\r\n\r\n{}")),
                        StandardCharsets.UTF_8),
                "any case, other headers");
        assertEquals(
                "{}",
                new String(LspConnection.readMessage(in("Content-Length: 2\n\n{}")), StandardCharsets.UTF_8),
                "a bare LF");
        String two = "{\"a\":\"é\"}";
        int bytes = two.getBytes(StandardCharsets.UTF_8).length;
        assertEquals(
                two,
                new String(
                        LspConnection.readMessage(in("Content-Length: " + bytes + "\r\n\r\n" + two)),
                        StandardCharsets.UTF_8),
                "the length counts bytes, not characters");
        assertNull(LspConnection.readMessage(in("")), "the end before a message");
        assertThrows(IOException.class, () -> LspConnection.readMessage(in("Content-Type: x\r\n\r\n{}")), "no length");
        assertThrows(
                IOException.class, () -> LspConnection.readMessage(in("Content-Length: x\r\n\r\n{}")), "a bad length");
        assertThrows(
                IOException.class, () -> LspConnection.readMessage(in("Content-Length: 10\r\n\r\n{}")), "a cut body");
        assertThrows(IOException.class, () -> LspConnection.readMessage(in("Content-Length: 2\r\n")), "a cut header");
        assertThrows(
                IOException.class,
                () -> LspConnection.readMessage(in("Content-Length: " + (LspConnection.MAX_MESSAGE + 1) + "\r\n\r\n")),
                "too large");
        assertThrows(
                IOException.class,
                () -> LspConnection.readMessage(in("X".repeat(LspConnection.MAX_HEADER + 1) + "\r\n")),
                "a long header");
        byte[] f = LspConnection.frame(Json.parse("{\"k\":\"é\"}"));
        assertTrue(
                new String(f, StandardCharsets.UTF_8).startsWith("Content-Length: 10\r\n\r\n"),
                new String(f, StandardCharsets.UTF_8));
        assertEquals(
                "{\"k\":\"é\"}",
                new String(LspConnection.readMessage(new ByteArrayInputStream(f)), StandardCharsets.UTF_8));
    }

    @Test
    void aRequestGetsItsAnswerById() throws Exception {
        Thread server = Thread.ofPlatform().start(() -> {
            try {
                JsonNode req = serverReads();
                assertEquals("initialize", req.get("method").asText());
                serverSends("{\"jsonrpc\":\"2.0\",\"method\":\"window/logMessage\",\"params\":{\"message\":\"hi\"}}");
                serverSends("{\"jsonrpc\":\"2.0\",\"id\":999,\"result\":{}}");
                serverSends("{\"jsonrpc\":\"2.0\",\"id\":" + req.get("id") + ",\"result\":{\"capabilities\":{}}}");
            } catch (IOException e) {
                throw new IllegalStateException(e);
            }
        });
        JsonNode r = c.request("initialize", Json.object(), Duration.ofSeconds(10));
        server.join();
        assertTrue(r.has("capabilities"));
        assertEquals(List.of("window/logMessage {\"message\":\"hi\"}"), notes);
    }

    @Test
    void theServersRequestsAreAnswered() throws Exception {
        serverSends(
                "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"workspace/configuration\",\"params\":{\"items\":[{},{}]}}");
        assertEquals("[null,null]", Json.write(serverReads().get("result")));
        serverSends("{\"jsonrpc\":\"2.0\",\"id\":\"s2\",\"method\":\"workspace/workspaceFolders\"}");
        JsonNode f = serverReads();
        assertEquals("s2", f.get("id").asText());
        assertEquals("w", f.get("result").get(0).get("name").asText());
        serverSends("{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"client/registerCapability\",\"params\":{}}");
        assertTrue(serverReads().get("result").isNull());
        serverSends("{\"jsonrpc\":\"2.0\",\"id\":4,\"method\":\"workspace/applyEdit\",\"params\":{}}");
        JsonNode refused = serverReads();
        // Spec 180: a listener that doesn't take edits says no; nothing is applied.
        assertEquals(4, refused.get("id").asInt());
        assertFalse(
                refused.get("result").get("applied").asBoolean(), "JHarness never lets a server edit files by itself");
        assertTrue(refused.get("result").get("failureReason").asText().contains("api.code"));
        serverSends("{\"jsonrpc\":\"2.0\",\"id\":5,\"method\":\"workspace/executeCommand\",\"params\":{}}");
        assertEquals(-32601, serverReads().get("error").get("code").asInt(), "other requests are refused");
    }

    /** A server's output stays open when the thread that wrote to it ends; the reader comes back to it only after that. */
    @Test
    void theConnectionOutlivesTheThreadThatWroteLast() throws Exception {
        Thread first = Thread.ofPlatform().unstarted(() -> {
            try {
                serverSends("{\"jsonrpc\":\"2.0\",\"method\":\"one\",\"params\":{}}");
            } catch (IOException e) {
                throw new IllegalStateException(e);
            }
        });
        onNotification = () -> {
            try {
                first.join();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        };
        first.start();
        Await.until("the first notification", () -> !notes.isEmpty());
        first.join();
        serverSends("{\"jsonrpc\":\"2.0\",\"method\":\"two\",\"params\":{}}");
        Await.until("the second notification or the end", () -> notes.size() == 2 || !closed.isEmpty());
        assertEquals(List.of(), closed);
        assertEquals(List.of("one {}", "two {}"), notes);
    }

    @Test
    void errorsTimeoutsAndTheEnd() throws Exception {
        Thread server = Thread.ofPlatform().start(() -> {
            try {
                JsonNode req = serverReads();
                serverSends("{\"jsonrpc\":\"2.0\",\"id\":" + req.get("id")
                        + ",\"error\":{\"code\":-32600,\"message\":\"no\"}}");
                serverReads();
            } catch (IOException e) {
                throw new IllegalStateException(e);
            }
        });
        var e = assertThrows(LspConnection.LspException.class, () -> c.request("a", null, Duration.ofSeconds(10)));
        assertEquals("the server answered -32600: no", e.getMessage());
        var t = assertThrows(LspConnection.LspException.class, () -> c.request("slow", null, Duration.ofMillis(100)));
        assertEquals("slow took longer than 1 s", t.getMessage());
        server.join();
        toClient.write("garbage\r\n\r\n".getBytes(StandardCharsets.US_ASCII));
        toClient.flush();
        Await.until("the connection to end", () -> !closed.isEmpty());
        assertEquals(List.of("the server sent a message without Content-Length"), closed);
        assertFalse(c.open());
        assertThrows(LspConnection.LspException.class, () -> c.notify("x", null));
    }
}
