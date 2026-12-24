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
        Settings s = Settings.parse(
                "{\"processes\": {\"readable\": [\"~/.sdkman/\", \"/data/sdk\", \"~/tools/bin\"]}}", "t");
        assertEquals(
                List.of("~/.sdkman", "/data/sdk", "~/tools/bin"), s.processes().readable());
        Path home = Path.of("/home/u");
        assertEquals(
                List.of(home.resolve(".sdkman"), Path.of("/data/sdk"), home.resolve("tools/bin")),
                s.processes().readablePaths(home));
        assertEquals(4, s.processes().max(), "the other values keep their defaults");
    }

    @Test
    void readableRefusesTheWholeHomeTheRootAndJHarnesssOwnFolder() throws Exception {
        for (String bad : List.of(
                "\"~\"",
                "\"~/\"",
                "\"/\"",
                "\"relative/x\"",
                "\"~/.jharness\"",
                "\"~/.jharness/secrets\"",
                "\"/data/../etc\"",
                "\"~/./x\"",
                "1",
                "null")) {
            ConfigException e = assertThrows(
                    ConfigException.class,
                    () -> Settings.parse("{\"processes\": {\"readable\": [" + bad + "]}}", "t"),
                    bad);
            assertTrue(e.getMessage().contains("processes.readable"), e.getMessage());
        }
        assertThrows(
                ConfigException.class, () -> Settings.parse("{\"processes\": {\"readable\": \"~/.sdkman\"}}", "t"));
        StringBuilder many = new StringBuilder();
        for (int i = 0; i <= ProcessSettings.MAX_READABLE; i++) {
            many.append(i == 0 ? "" : ",").append("\"/d").append(i).append('"');
        }
        assertThrows(
                ConfigException.class, () -> Settings.parse("{\"processes\": {\"readable\": [" + many + "]}}", "t"));
        assertTrue(
                Settings.parse("{\"processes\": {\"readable\": [\"~/.m2/repository\", \"~/.config\"]}}", "t")
                        .processes()
                        .readable()
                        .contains("~/.config"),
                "a folder above a hidden one: the sandbox hides that one inside it");
    }

    @Test
    void aProjectCantSetReadable() throws Exception {
        Path home = tmp.resolve("home");
        Path ws = tmp.resolve("ws");
        Files.createDirectories(home.resolve(".jharness"));
        Files.createDirectories(ws.resolve(".jharness"));
        Files.writeString(
                ws.resolve(".jharness/settings.json"),
                "{\"processes\": {\"readable\": [\"~/Documents\"], \"max\": 2}}");
        Settings.Layered l = Settings.layered(home, ws, true, null);
        assertEquals(List.of(), l.settings().processes().readable());
        assertEquals(2, l.settings().processes().max(), "the rest of the section still applies");
        assertTrue(l.ignored().contains("processes.readable"), l.ignored().toString());
    }

    /** Review A5 of PR #308: the home, a folder above it and ~/.jharness are refused by any spelling, links resolved. */
    @Test
    void readableRefusesTheHomeAndJHarnesssFolderByAnySpelling(@org.junit.jupiter.api.io.TempDir Path tmp)
            throws Exception {
        Path home = java.nio.file.Files.createDirectories(tmp.resolve("home")).toRealPath();
        java.nio.file.Files.createDirectories(home.resolve(".jharness"));
        java.nio.file.Files.createDirectories(home.resolve("tools"));
        java.nio.file.Files.createSymbolicLink(home.resolve("jh"), home.resolve(".jharness"));
        java.nio.file.Files.createSymbolicLink(tmp.resolve("me"), home);
        for (String bad : List.of(
                home.toString(),
                home.getParent().toString(),
                home + "/.jharness",
                home + "/.jharness/secrets",
                "~/jh",
                "~/jh/secrets",
                tmp.resolve("me").toString(),
                tmp.resolve("me") + "/.jharness")) {
            var v = dev.jharness.events.Json.parse("["
                    + dev.jharness.events.Json.write(com.fasterxml.jackson.databind.node.TextNode.valueOf(bad)) + "]");
            ConfigException e = assertThrows(ConfigException.class, () -> ProcessSettings.readable("t", v, home), bad);
            assertTrue(e.getMessage().contains(bad), e.getMessage());
        }
        var ok = dev.jharness.events.Json.parse("[\"~/tools\", \"" + tmp + "/elsewhere\"]");
        assertEquals(List.of("~/tools", tmp + "/elsewhere"), ProcessSettings.readable("t", ok, home));
    }

    /** Spec 230: a path that starts with a name the system reserves could lead to the home. */
    @Test
    @org.junit.jupiter.api.condition.EnabledOnOs(org.junit.jupiter.api.condition.OS.MAC)
    void aReadableFolderByAReservedNameIsRefused(@org.junit.jupiter.api.io.TempDir java.nio.file.Path t)
            throws Exception {
        java.nio.file.Path home = java.nio.file.Files.createDirectories(
                        t.toRealPath().resolve("home/.jharness"))
                .getParent();
        for (java.nio.file.Path p : java.util.List.of(home, home.resolve(".jharness"), t.toRealPath())) {
            for (java.nio.file.Path alias : dev.jharness.events.OtherNames.of(p)) {
                assertThrows(
                        ConfigException.class,
                        () -> ProcessSettings.readable(
                                "t",
                                dev.jharness.events.Json.object().putArray("a").add(alias.toString()),
                                home),
                        alias + "");
            }
        }
    }
}
