package dev.jharness.config;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 234: a glob in the settings that isn't valid is refused with its file and key, like any other bad value. */
class GlobSettingsTest {

    /** The last is valid as written, but its Unicode NFC form, which is matched too, isn't. */
    static final List<String> BAD =
            List.of("*.{key,{pem,crt}}", "{a,b", "[z", "a[", "[]", "[z-a]", "vault\\", "[\u2100-\u2126]x");

    @TempDir
    Path tmp;

    Path home;
    Path ws;

    @BeforeEach
    void setUp() throws Exception {
        home = tmp.resolve("home");
        ws = tmp.resolve("ws");
        Files.createDirectories(home.resolve(".jharness"));
        Files.createDirectories(ws.resolve(".jharness"));
    }

    private static String deny(String glob) {
        return dev.jharness.events.Json.write(dev.jharness.events.Json.object()
                .set(
                        "files",
                        dev.jharness.events.Json.object()
                                .set(
                                        "deny",
                                        dev.jharness.events.Json.array()
                                                .add("*.ok")
                                                .add(glob))));
    }

    private void refused(Path file, String key, String glob, boolean trusted) {
        String said = assertThrows(ConfigException.class, () -> Settings.layered(home, ws, trusted, null), glob)
                .getMessage();
        assertTrue(said.startsWith(file + ": " + key + ": \"" + glob + "\" is not a valid glob: "), said);
        assertEquals(1, said.lines().count(), said);
    }

    @Test
    void aBadDenyGlobNamesItsFileAndKey() throws Exception {
        for (String glob : BAD) {
            for (Path file : List.of(Settings.userFile(home), Settings.projectFile(ws))) {
                Files.writeString(file, deny(glob));
                refused(file, "files.deny", glob, true);
                refused(file, "files.deny", glob, false);
                Files.delete(file);
            }
        }
    }

    /** Of a linked project file only what tightens counts, and its deny list does. */
    @Test
    void aBadDenyGlobBehindALinkIsRefusedToo() throws Exception {
        Files.writeString(ws.resolve("elsewhere.json"), deny("{a,b"));
        Files.createSymbolicLink(Settings.projectFile(ws), ws.resolve("elsewhere.json"));
        refused(Settings.projectFile(ws), "files.deny", "{a,b", true);
        refused(Settings.projectFile(ws), "files.deny", "{a,b", false);
    }

    @Test
    void aBadLanguageServerGlobIsRefused() throws Exception {
        Files.writeString(Settings.userFile(home), "{\"languageServers\":{\"go\":{\"files\":[\"{a,{b}}\"]}}}");
        refused(Settings.userFile(home), "languageServers.go.files", "{a,{b}}", false);
    }

    @Test
    void aMountWithANulCharacterIsRefused() {
        String said = assertThrows(
                        ConfigException.class, () -> Settings.parse("{\"files\":{\"mounts\":[\"/a\\u0000\"]}}", "s"))
                .getMessage();
        assertEquals("s: files.mounts: path contains a NUL character", said);
    }

    @Test
    void theCharacterNamedIsInTheGlob() {
        for (var c : java.util.Map.of("[!]", 1, "[]", 1, "src/[!]", 5, "a[!]b", 2, "[z", 2, "[a-", 3)
                .entrySet()) {
            String said = assertThrows(ConfigException.class, () -> Settings.parse(deny(c.getKey()), "s"))
                    .getMessage();
            assertTrue(said.endsWith("(at character " + c.getValue() + ")"), said);
        }
    }

    @Test
    void goodGlobsPass() throws Exception {
        for (String glob : List.of("*.{pem,key}", "vault/", "/release", "**/x/**", "[!a-c]*", "a\\/**", "données/**")) {
            assertEquals(
                    List.of("*.ok", glob),
                    Settings.parse(deny(glob), "s").files().deny());
        }
    }
}
