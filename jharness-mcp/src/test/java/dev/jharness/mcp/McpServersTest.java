package dev.jharness.mcp;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import dev.jharness.config.McpSettings;
import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;
import dev.jharness.process.ChildSandbox;
import dev.jharness.process.ChildSandbox.Mechanism;
import dev.jharness.process.ProcessRunner;

class McpServersTest {

    /**
     * Spec 184 AC-04: on macOS every stdio server that fails to start is told how to pass its token with secretEnv, as a
     * condition: keytar 7 says only "An unknown error occurred.", which no output test could tell from another failure.
     */
    @Test
    void aStartFailureOnMacOsNamesSecretEnv() {
        String note = McpServers.keychainNote(Mechanism.SEATBELT);
        assertTrue(note.startsWith(". If it reads its token from the macOS keychain: the OS sandbox keeps the keychain out of reach of MCP servers"), note);
        assertTrue(note.contains("\"secretEnv\" in ~/.jharness/settings.json") && note.contains("~/.jharness/secrets"), note);
        assertEquals("", McpServers.keychainNote(Mechanism.BUBBLEWRAP), "Linux has no keychain to block");
        assertEquals("", McpServers.keychainNote(Mechanism.NONE));
    }

    /** Spec 184: a failed handshake's error gets the note for a stdio server under Seatbelt only; the mechanism is the runner's. */
    @Test
    void theHandshakeErrorCarriesTheNoteForStdioServersUnderSeatbelt(@org.junit.jupiter.api.io.TempDir java.nio.file.Path tmp) throws Exception {
        var stdio = new McpSettings.Server("s", "node", List.of(), Map.of(), Map.of(), List.of(), null, null, McpSettings.DEFAULT_TIMEOUT);
        var http = new McpSettings.Server("h", null, List.of(), Map.of(), Map.of(), List.of(), "https://mcp.example.com/mcp", null,
                McpSettings.DEFAULT_TIMEOUT);
        assertEquals("closed" + McpServers.keychainNote(Mechanism.SEATBELT), McpServers.handshakeError(stdio, "closed", Mechanism.SEATBELT));
        assertEquals("closed", McpServers.handshakeError(http, "closed", Mechanism.SEATBELT), "HTTP servers run no process here");
        assertEquals("closed", McpServers.handshakeError(stdio, "closed", Mechanism.BUBBLEWRAP), "Linux");
        ChildSandbox sandbox = ChildSandbox.detect(ChildSandbox.Policy.forSession(tmp, tmp, tmp));
        assertEquals(sandbox.mechanism(), McpServers.mechanism(new ProcessRunner(new EventBus("s-mcp"), () -> Origin.main(1), 1000, sandbox)));
    }
}
