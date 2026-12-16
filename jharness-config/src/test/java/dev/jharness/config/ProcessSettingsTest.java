package dev.jharness.config;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 197 AC-04 (D-227): {@code processes.readable}, more folders every process may read on Linux, from the user only. */
class ProcessSettingsTest {

    @TempDir
    Path tmp;

    @Test
    void readableHoldsHomeAndAbsolutePaths() throws Exception {
        assertEquals(List.of(), Settings.defaults().processes().readable());
        Settings s = Settings.parse("{\"processes\": {\"readable\": [\"~/.sdkman/\", \"/data/sdk\", \"~/tools/bin\"]}}", "t");
        assertEquals(List.of("~/.sdkman", "/data/sdk", "~/tools/bin"), s.processes().readable());
        Path home = Path.of("/home/u");
        assertEquals(List.of(home.resolve(".sdkman"), Path.of("/data/sdk"), home.resolve("tools/bin")), s.processes().readablePaths(home));
        assertEquals(4, s.processes().max(), "the other values keep their defaults");
    }

    @Test
    void readableRefusesTheWholeHomeTheRootAndHiddenPaths() throws Exception {
        for (String bad : List.of("\"~\"", "\"~/\"", "\"/\"", "\"relative/x\"", "\"~/.jharness\"", "\"~/.jharness/secrets\"", "\"~/.ssh\"",
                "\"~/.ssh/id_ed25519\"", "\"~/.m2/settings.xml\"", "\"~/.config/gh\"", "\"/data/../etc\"", "\"~/./x\"", "1", "null")) {
            ConfigException e = assertThrows(ConfigException.class, () -> Settings.parse("{\"processes\": {\"readable\": [" + bad + "]}}", "t"), bad);
            assertTrue(e.getMessage().contains("processes.readable"), e.getMessage());
        }
        assertThrows(ConfigException.class, () -> Settings.parse("{\"processes\": {\"readable\": \"~/.sdkman\"}}", "t"));
        StringBuilder many = new StringBuilder();
        for (int i = 0; i <= ProcessSettings.MAX_READABLE; i++) {
            many.append(i == 0 ? "" : ",").append("\"/d").append(i).append('"');
        }
        assertThrows(ConfigException.class, () -> Settings.parse("{\"processes\": {\"readable\": [" + many + "]}}", "t"));
        assertTrue(Settings.parse("{\"processes\": {\"readable\": [\"~/.m2/repository\", \"~/.config\"]}}", "t").processes().readable()
                .contains("~/.config"), "a folder above a hidden one: the hidden one stays hidden inside it");
    }

    @Test
    void aProjectCantSetReadable() throws Exception {
        Path home = tmp.resolve("home");
        Path ws = tmp.resolve("ws");
        Files.createDirectories(home.resolve(".jharness"));
        Files.createDirectories(ws.resolve(".jharness"));
        Files.writeString(ws.resolve(".jharness/settings.json"), "{\"processes\": {\"readable\": [\"~/Documents\"], \"max\": 2}}");
        Settings.Layered l = Settings.layered(home, ws, true, null);
        assertEquals(List.of(), l.settings().processes().readable());
        assertEquals(2, l.settings().processes().max(), "the rest of the section still applies");
        assertTrue(l.ignored().contains("processes.readable"), l.ignored().toString());
    }
}
