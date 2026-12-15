package dev.jharness.mcp;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;

import dev.jharness.process.ChildSandbox.Mechanism;

class McpServersTest {

    /** Spec 184 AC-04: a server that failed on the macOS keychain is told to pass its token with secretEnv. */
    @Test
    void aKeychainFailureNamesSecretEnv() {
        String keytar = "Error: The specified item could not be found in the keychain.";
        String note = McpServers.keychainNote(Mechanism.SEATBELT, keytar);
        assertTrue(note.contains("the OS sandbox keeps the keychain out of reach of MCP servers"), note);
        assertTrue(note.contains("\"secretEnv\" in ~/.jharness/settings.json") && note.contains("~/.jharness/secrets"), note);
        assertTrue(McpServers.keychainNote(Mechanism.SEATBELT,
                "security: SecKeychainSearchCreateFromAttributes: One or more parameters passed to a function were not valid.").startsWith(". If"));
        assertEquals("", McpServers.keychainNote(Mechanism.BUBBLEWRAP, keytar), "Linux has no keychain to block");
        assertEquals("", McpServers.keychainNote(Mechanism.SEATBELT, "Error: ECONNREFUSED"), "other failures");
        for (String name : java.util.List.of("Error: Cannot find module '/Users/u/x/node_modules/@napi-rs/keyring/index.js'",
                "Exception in thread main java.lang.NoClassDefFoundError: org/bouncycastle/openpgp/PGPPublicKeyRing",
                "Collecting keyring>=23", "keychain-mcp: missing config")) {
            assertEquals("", McpServers.keychainNote(Mechanism.SEATBELT, name), name);
        }
    }
}
