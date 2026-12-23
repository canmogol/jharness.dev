package dev.jharness.sandbox;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.security.PermissionGate;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 228: through the api, with an allow-all gate as in auto mode, no call makes or changes the project's
 * {@code .jharness} folder under another spelling, before the folder exists and once it does.
 */
class SpellingApiTest {

    @TempDir
    Path tmp;

    AgentIsolate iso;

    @AfterEach
    void tearDown() {
        if (iso != null) {
            iso.close();
        }
    }

    @Test
    void noCallReachesTheProjectsFolderInAnotherSpelling() throws Exception {
        Fixture fx = new Fixture(tmp);
        // On Linux the sandbox makes the folder at start.
        Files.deleteIfExists(fx.root.resolve(".jharness"));
        iso = Fixture.isolate(Fixture.profile(Map.of()), fx.bus);
        ApiServices api = fx.services(PermissionGate.allowAll());
        for (boolean exists : new boolean[] {false, true}) {
            if (exists) {
                Files.createDirectories(fx.root.resolve(".jharness/hooks"));
                Files.writeString(fx.root.resolve(".jharness/settings.json"), "{}");
            }
            for (String s : List.of(".jharness", ".JHARNESS", ".jharne\u017fs", ".jharne\u00df", ".jhar\u200cness")) {
                for (String js : List.of(
                        "api.writeFile('" + s + "/settings.json', '{}')",
                        "api.writeFile('" + s + "/hooks/new.js', '')",
                        "api.editFile('" + s + "/settings.json', '{', '[')",
                        "api.moveFile('src/App.java', '" + s + "/tools/a.json')",
                        "api.moveFile('" + s + "/settings.json', 'a.json')",
                        "api.deleteFile('" + s + "/settings.json')",
                        "api.deleteFolder('" + s + "')",
                        "api.git({op: 'restore', paths: ['" + s + "/settings.json']})",
                        "api.git({op: 'clone', url: 'https://example.invalid/a/b.git', dir: '" + s + "'})")) {
                    RunResult r = iso.run(js, api);
                    assertEquals("error", r.status(), exists + " " + js + " -> " + r.value());
                    // A clone into a folder that is there is refused for that first.
                    assertTrue(
                            r.error().contains("project configuration")
                                    || exists && r.error().contains("already exists"),
                            exists + " " + js + " -> " + r.error());
                }
            }
            assertTrue(Files.exists(fx.root.resolve("src/App.java")));
            assertEquals(exists, Files.exists(fx.root.resolve(".jharness")));
            if (exists) {
                assertEquals("{}", Files.readString(fx.root.resolve(".jharness/settings.json")));
            }
        }
    }

    /** The same for a {@code .jharness} below the workspace; a folder that holds one can't be deleted either. */
    @Test
    void noCallReachesAProjectFolderFurtherDown() throws Exception {
        Fixture fx = new Fixture(tmp);
        iso = Fixture.isolate(Fixture.profile(Map.of()), fx.bus);
        ApiServices api = fx.services(PermissionGate.allowAll());
        Files.createDirectories(fx.root.resolve("sub/.jharness"));
        Files.writeString(fx.root.resolve("sub/.jharness/settings.json"), "{}");
        Files.createDirectories(fx.root.resolve("node_modules/pkg/.jharness"));
        Files.writeString(fx.root.resolve("node_modules/pkg/.jharness/settings.json"), "{}");
        for (String s : List.of("sub/.jharness", "sub/.JHARNESS", "new/.jharness", "src/.jharne\u017fs")) {
            for (String js : List.of(
                    "api.writeFile('" + s + "/settings.json', '{}')",
                    "api.editFile('" + s + "/settings.json', '{', '[')",
                    "api.moveFile('src/App.java', '" + s + "/tools/a.json')",
                    "api.moveFile('" + s + "/settings.json', 'a.json')",
                    "api.deleteFile('" + s + "/settings.json')",
                    "api.deleteFolder('" + s + "')",
                    "api.git({op: 'restore', paths: ['" + s + "/settings.json']})")) {
                RunResult r = iso.run(js, api);
                assertEquals("error", r.status(), js + " -> " + r.value());
                assertTrue(r.error().contains("project configuration"), js + " -> " + r.error());
            }
        }
        RunResult holds = iso.run("api.deleteFolder('sub')", api);
        assertEquals("error", holds.status(), holds.value());
        assertTrue(holds.error().contains("sub/.jharness"), holds.error());
        assertEquals("{}", Files.readString(fx.root.resolve("sub/.jharness/settings.json")));
        assertFalse(Files.exists(fx.root.resolve("new")));
        RunResult read = iso.run("api.readFile('sub/.jharness/settings.json')", api);
        assertEquals("ok", read.status(), read.error());
        RunResult build = iso.run("api.deleteFolder('node_modules')", api);
        assertEquals("ok", build.status(), build.error());
        assertFalse(Files.exists(fx.root.resolve("node_modules")));
    }
}
