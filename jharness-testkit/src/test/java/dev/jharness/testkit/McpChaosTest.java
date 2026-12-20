package dev.jharness.testkit;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.events.Json;
import dev.jharness.mcp.McpClient;
import dev.jharness.mcp.McpClient.McpException;
import dev.jharness.net.http.HttpClients;
import dev.jharness.testing.ChaosServer;
import dev.jharness.testing.ChaosServer.DropAfter;
import dev.jharness.testing.ChaosServer.Flood;
import dev.jharness.testing.ChaosServer.Silent;
import dev.jharness.testing.ChaosServer.StallAfter;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.PipedInputStream;
import java.io.PipedOutputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.function.BiConsumer;
import org.junit.jupiter.api.Test;

/**
 * Spec 163: the MCP client when its server crashes mid-call, hangs, or sends garbage, over stdio pipes and streamable
 * HTTP. Each call ends with an {@link McpException} that says what happened, within the call's timeout.
 */
class McpChaosTest {

    static final Duration T = Duration.ofSeconds(2);

    /** A stdio server: {@code onRequest} gets each request and the pipe to answer on; it may close the pipe. */
    private static McpClient stdio(BiConsumer<JsonNode, OutputStream> onRequest) throws IOException {
        PipedOutputStream toClient = new PipedOutputStream();
        PipedInputStream clientIn = new PipedInputStream(toClient, 1 << 16);
        PipedInputStream serverIn = new PipedInputStream(1 << 16);
        PipedOutputStream clientOut = new PipedOutputStream(serverIn);
        Thread.ofPlatform().daemon().name("fake-mcp").start(() -> {
            try (BufferedReader r = new BufferedReader(new InputStreamReader(serverIn, StandardCharsets.UTF_8));
                    OutputStream w = toClient) {
                String line;
                while ((line = r.readLine()) != null) {
                    JsonNode m = Json.parse(line);
                    if (m.has("id")) {
                        onRequest.accept(m, w);
                    }
                }
            } catch (IOException | RuntimeException e) {
                // closed
            }
        });
        return McpClient.stdio(clientIn, clientOut, "fake");
    }

    private static void answer(JsonNode m, OutputStream w, String extraLines) {
        try {
            String result = m.path("method").asText().equals("initialize")
                    ? "{\"protocolVersion\":\"" + McpClient.PROTOCOL
                            + "\",\"capabilities\":{\"tools\":{}},\"serverInfo\":{\"name\":\"fake\",\"version\":\"1\"}}"
                    : "{\"content\":[{\"type\":\"text\",\"text\":\"ok\"}]}";
            String reply = "{\"jsonrpc\":\"2.0\",\"id\":" + m.get("id") + ",\"result\":" + result + "}";
            // Spec 168: the fake's answer fits the MCP schema.
            dev.jharness.testing.McpContract.get()
                    .requireFromServer(Json.parse(reply), m.path("method").asText());
            w.write((extraLines + reply + "\n").getBytes(StandardCharsets.UTF_8));
            w.flush();
        } catch (IOException e) {
            // closed
        }
    }

    private static long timed(Runnable r) {
        long t0 = System.nanoTime();
        r.run();
        return (System.nanoTime() - t0) / 1_000_000;
    }

    @Test
    void aStdioServerThatCrashesMidCallFailsTheCallAtOnce() throws Exception {
        McpClient c = stdio((m, w) -> {
            if (m.path("method").asText().equals("tools/call")) {
                try {
                    w.close();
                } catch (IOException e) {
                    // closed
                }
            } else {
                answer(m, w, "");
            }
        });
        c.initialize(T);
        McpException[] e = new McpException[1];
        long ms = timed(() ->
                e[0] = assertThrows(McpException.class, () -> c.callTool("t", null, Duration.ofSeconds(30))));
        assertTrue(e[0].getMessage().contains("closed the connection"), e[0].getMessage());
        assertTrue(ms < 5000, "waited " + ms + " ms for a server that was gone");
        McpException again = assertThrows(McpException.class, () -> c.callTool("t", null, Duration.ofSeconds(30)));
        assertTrue(again.getMessage().contains("closed the connection"), again.getMessage());
        c.close();
    }

    @Test
    void aStdioServerThatHangsTimesOut() throws Exception {
        McpClient c = stdio((m, w) -> {
            if (!m.path("method").asText().equals("tools/call")) {
                answer(m, w, "");
            }
        });
        c.initialize(T);
        McpException e = assertThrows(McpException.class, () -> c.callTool("t", null, T));
        assertEquals("tools/call took longer than 2 s", e.getMessage());
        c.close();
    }

    @Test
    void aStdioServerThatSendsGarbageIsReadPast() throws Exception {
        String junk = "not json\n{\"jsonrpc\":\"2.0\",\"id\":999,\"result\":{}}\n{\"id\":\"x\"}\n[1,2]\n\u0000\u0001\n"
                + "{\"truncated\": \n" + "y".repeat(9 << 20) + "\n";
        McpClient c = stdio((m, w) -> answer(m, w, junk));
        c.initialize(T);
        assertEquals(
                "ok",
                c.callTool("t", null, Duration.ofSeconds(10))
                        .path("content")
                        .path(0)
                        .path("text")
                        .asText());
        c.close();
    }

    @Test
    void aStdioLineWithoutAnEndIsNotHeldInMemory() throws Exception {
        // 64 MiB without a newline, then the answer on a line of its own: the reader drops the long line as it reads.
        Runtime rt = Runtime.getRuntime();
        McpClient c = stdio((m, w) -> {
            try {
                byte[] chunk = "z".repeat(1 << 16).getBytes(StandardCharsets.US_ASCII);
                for (int i = 0; i < 1024; i++) {
                    w.write(chunk);
                }
                w.write('\n');
            } catch (IOException e) {
                return;
            }
            answer(m, w, "");
        });
        long before = rt.totalMemory() - rt.freeMemory();
        assertEquals(
                "fake",
                c.initialize(Duration.ofSeconds(30))
                        .path("serverInfo")
                        .path("name")
                        .asText());
        long grew = rt.totalMemory() - rt.freeMemory() - before;
        assertTrue(grew < 256L << 20, "the long line grew the heap by " + (grew >> 20) + " MiB");
        c.close();
    }

    private static McpClient http(ChaosServer s) {
        return McpClient.http(HttpClients.create(), URI.create(s.baseUrl() + "/mcp"), null);
    }

    @Test
    void anHttpServerErrorIsNamed() throws Exception {
        try (ChaosServer s = new ChaosServer()) {
            s.enqueue(ChaosServer.json(500, "{\"oops\":true}"));
            McpException e = assertThrows(McpException.class, () -> http(s).initialize(T));
            assertTrue(e.getMessage().contains("HTTP 500"), e.getMessage());
        }
    }

    @Test
    void anHttpAnswerThatIsNotJsonIsAnMcpError() throws Exception {
        try (ChaosServer s = new ChaosServer()) {
            s.enqueue(ChaosServer.json(200, "<html>proxy login</html>"));
            McpException e = assertThrows(McpException.class, () -> http(s).initialize(T));
            assertTrue(e.getMessage().contains("not JSON"), e.getMessage());
            s.enqueue(ChaosServer.sse("data: {\"jsonrpc\":\"2.0\",\"id\":1,\"resu\n\n"));
            McpException e2 = assertThrows(McpException.class, () -> http(s).initialize(T));
            assertTrue(e2.getMessage().contains("not JSON"), e2.getMessage());
        }
    }

    @Test
    void anHttpServerThatResetsMidAnswerFails() throws Exception {
        try (ChaosServer s = new ChaosServer()) {
            s.enqueue(
                    new DropAfter(
                            "text/event-stream",
                            "data: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/progress\",\"params\":{\"progressToken\":1,\"progress\":0.5}}\n\n"));
            McpException e = assertThrows(McpException.class, () -> http(s).initialize(T));
            assertTrue(e.getMessage().contains("closed the connection"), e.getMessage());
        }
    }

    @Test
    void anHttpServerThatHangsBeforeOrInsideItsAnswerTimesOut() throws Exception {
        try (ChaosServer s = new ChaosServer()) {
            s.enqueue(new Silent(60_000));
            long ms = timed(() -> assertEquals(
                    "initialize took longer than 2 s",
                    assertThrows(McpException.class, () -> http(s).initialize(T))
                            .getMessage()));
            assertTrue(ms < 10_000, ms + " ms");
            s.enqueue(new StallAfter("text/event-stream", ": hold on\n\n", 60_000));
            ms = timed(() -> assertEquals(
                    "initialize took longer than 2 s",
                    assertThrows(McpException.class, () -> http(s).initialize(T))
                            .getMessage()));
            assertTrue(ms < 10_000, "a stalled answer held the call for " + ms + " ms");
            s.enqueue(new StallAfter("application/json", "{\"jsonrpc\":", 60_000));
            ms = timed(() -> assertEquals(
                    "initialize took longer than 2 s",
                    assertThrows(McpException.class, () -> http(s).initialize(T))
                            .getMessage()));
            assertTrue(ms < 10_000, "a stalled answer held the call for " + ms + " ms");
        }
    }

    @Test
    void anHttpEventStreamWithoutLineEndsIsCutOff() throws Exception {
        try (ChaosServer s = new ChaosServer()) {
            s.enqueue(new Flood("text/event-stream", 64L << 20, 'q'));
            McpException e = assertThrows(McpException.class, () -> http(s).initialize(Duration.ofSeconds(20)));
            assertTrue(e.getMessage().contains("longer than"), e.getMessage());
        }
    }

    @Test
    void aRefusedHttpServerIsNamed() {
        McpClient c = McpClient.http(HttpClients.create(), URI.create(ChaosServer.refusedUrl() + "/mcp"), null);
        McpException e = assertThrows(McpException.class, () -> c.initialize(T));
        assertTrue(e.getMessage().contains("ConnectException") || e.getMessage().contains("refused"), e.getMessage());
    }
}
