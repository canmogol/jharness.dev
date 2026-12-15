package dev.jharness.mcp;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;

import dev.jharness.process.ChildSandbox.Mechanism;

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
}
