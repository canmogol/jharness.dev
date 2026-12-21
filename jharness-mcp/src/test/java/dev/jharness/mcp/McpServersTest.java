package dev.jharness.mcp;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.jharness.config.McpSettings;
import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;
import dev.jharness.process.ChildSandbox;
import dev.jharness.process.ChildSandbox.Mechanism;
import dev.jharness.process.ProcessRunner;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class McpServersTest {

    /**
     * Spec 184 AC-04: on macOS every stdio server that fails to start is told how to pass its token with secretEnv, as a
     * condition: keytar 7 says only "An unknown error occurred.", which no output test could tell from another failure.
     */
    @Test
    void aStartFailureOnMacOsNamesSecretEnv() {
        String note = McpServers.keychainNote(Mechanism.SEATBELT);
        assertTrue(
                note.startsWith(
                        ". If it reads its token from the macOS keychain: the OS sandbox keeps the keychain out of reach of MCP servers"),
                note);
        assertTrue(
                note.contains("\"secretEnv\" in ~/.jharness/settings.json") && note.contains("~/.jharness/secrets"),
                note);
        assertEquals("", McpServers.keychainNote(Mechanism.BUBBLEWRAP), "Linux has no keychain to block");
        assertEquals("", McpServers.keychainNote(Mechanism.NONE));
    }

    /** Spec 184: a failed handshake's error gets the note for a stdio server under Seatbelt only; the mechanism is the runner's. */
    @Test
    void theHandshakeErrorCarriesTheNoteForStdioServersUnderSeatbelt(
            @org.junit.jupiter.api.io.TempDir java.nio.file.Path tmp) throws Exception {
        var stdio = new McpSettings.Server(
                "s", "node", List.of(), Map.of(), Map.of(), List.of(), null, null, McpSettings.DEFAULT_TIMEOUT);
        var http = new McpSettings.Server(
                "h",
                null,
                List.of(),
                Map.of(),
                Map.of(),
                List.of(),
                "https://mcp.example.com/mcp",
                null,
                McpSettings.DEFAULT_TIMEOUT);
        assertEquals(
                "closed" + McpServers.keychainNote(Mechanism.SEATBELT),
                McpServers.handshakeError(stdio, "closed", Mechanism.SEATBELT));
        assertEquals(
                "closed",
                McpServers.handshakeError(http, "closed", Mechanism.SEATBELT),
                "HTTP servers run no process here");
        assertEquals("closed", McpServers.handshakeError(stdio, "closed", Mechanism.BUBBLEWRAP), "Linux");
        ChildSandbox sandbox = ChildSandbox.detect(ChildSandbox.Policy.forSession(tmp, tmp, tmp));
        assertEquals(
                sandbox.mechanism(),
                McpServers.mechanism(new ProcessRunner(new EventBus("s-mcp"), () -> Origin.main(1), 1000, sandbox)));
    }

    /**
     * Review R6 (fourth round): a call the server breaks in a way the JDK reports (a Content-Length holding its token)
     * still publishes {@code mcp.called}, with the error and with no piece of the token.
     */
    @Test
    void aBrokenAnswerStillPublishesTheCallWithItsErrorRedacted() throws Exception {
        String secret = "tok-5f3a9c2e71abcdef";
        String init = McpClientTest.ok("{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"protocolVersion\":\""
                + McpClient.PROTOCOL + "\",\"capabilities\":{}}}");
        String accepted = "HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\n\r\n";
        String badLength =
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: " + secret + "\r\n\r\n{}";
        EventBus bus = new EventBus("s-r6");
        List<dev.jharness.events.Event> events = new java.util.concurrent.CopyOnWriteArrayList<>();
        bus.subscribe(events::add);
        try (McpClientTest.RawHttp raw = new McpClientTest.RawHttp(List.of(init, accepted, badLength))) {
            McpClient c = McpClient.http(dev.jharness.net.http.HttpClients.create(), raw.url(), secret)
                    .redacting(List.of(secret));
            c.initialize(java.time.Duration.ofSeconds(5));
            var tools = dev.jharness.events.Json.array();
            tools.addObject().put("name", "t");
            McpServers s = McpServers.of(
                    Map.of(
                            "h",
                            new McpServers.Server("h", "http", c, tools, null, java.time.Duration.ofSeconds(5), null)),
                    bus,
                    () -> Origin.main(1));
            assertThrows(McpClient.McpException.class, () -> s.call("h", "t", null, null));
            var called =
                    events.stream().filter(e -> e.type().equals("mcp.called")).toList();
            assertEquals(1, called.size(), "one mcp.called");
            String line = called.getFirst().toJsonLine();
            assertTrue(line.contains("\"isError\":true") && line.contains("\"error\":"), line);
            assertFalse(line.contains(secret.substring(4, 14)), line);
            c.close();
        }
    }
}
