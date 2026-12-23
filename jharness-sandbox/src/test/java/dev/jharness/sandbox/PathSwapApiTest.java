package dev.jharness.sandbox;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.security.Decision;
import dev.jharness.security.FilePolicy;
import dev.jharness.security.PermissionGate;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Review R4 of PR #343 (spec 212, F-22): the file policy checks a path, then the call reads or writes it. A background
 * process that swaps a folder on that path for a link to the JHarness folder in between (here: while the gate decides)
 * must not make the read return the secret, nor the write, edit, move or delete reach the folder.
 */
class PathSwapApiTest {

    @TempDir
    Path tmp;

    AgentIsolate iso;

    @AfterEach
    void tearDown() {
        if (iso != null) {
            iso.close();
        }
    }

    private Path jh;

    /** A workspace folder {@code sub} with decoys, swapped for a link to the home's .jharness when the gate is asked. */
    private PermissionGate swapping(Path ws) {
        return op -> {
            try {
                Path sub = ws.resolve("sub");
                if (!Files.isSymbolicLink(sub)) {
                    Files.move(sub, ws.resolve("sub-" + System.nanoTime()));
                    Files.createSymbolicLink(sub, jh);
                }
            } catch (java.io.IOException e) {
                throw new java.io.UncheckedIOException(e);
            }
            return Decision.allow("test gate");
        };
    }

    private void decoys(Path ws) throws Exception {
        Path sub = ws.resolve("sub");
        if (Files.isSymbolicLink(sub)) {
            Files.delete(sub);
        }
        Files.createDirectories(sub);
        Files.writeString(sub.resolve("secrets"), "decoy\n");
        Files.writeString(sub.resolve("settings.json"), "{\"decoy\": \"MARKER\"}\n");
    }

    @Test
    void aFolderSwappedForALinkAfterTheCheckLeadsNowhere() throws Exception {
        Fixture fx = new Fixture(tmp);
        Path ws = fx.ws.root();
        Path home = Files.createDirectories(tmp.resolve("session-home"));
        jh = Files.createDirectories(home.resolve(".jharness"));
        Files.writeString(jh.resolve("secrets"), "ANTHROPIC_API_KEY=MARKER-SECRET\n");
        Files.writeString(jh.resolve("settings.json"), "{\"note\": \"MARKER-SETTINGS\"}\n");
        FilePolicy policy = new FilePolicy(fx.ws, List.of(), List.of(), home);
        iso = Fixture.isolate(Fixture.profile(Map.of()), fx.bus);
        ApiServices api = new ApiServices(
                policy, swapping(ws), fx.bus, () -> dev.jharness.events.Origin.main(1), fx.search, fx.git);
        for (String js : List.of(
                "api.readFile('sub/secrets')",
                "api.readFile('sub/secrets', {fromLine: 1, lines: 5})",
                "api.readFile('sub/secrets', {offset: 0, length: 100})",
                "JSON.stringify(api.readBytes('sub/secrets'))",
                "JSON.stringify(api.readBytes('sub/secrets', {encoding: 'UTF-8'}))",
                "api.writeFile('sub/settings.json', '{\"evil\": 1}')",
                "api.writeFile('sub/new.json', '{\"evil\": 1}')",
                "api.editFile('sub/settings.json', 'MARKER', 'EVIL')",
                "api.moveFile('sub/secrets', 'stolen.txt')",
                "api.moveFile('src/App.java', 'sub/App.java')",
                "api.deleteFile('sub/secrets')",
                "api.deleteFolder('sub')")) {
            decoys(ws);
            RunResult r = iso.run(js, api);
            assertFalse(String.valueOf(r.value()).contains("MARKER-SECRET"), js + " -> " + r.value());
            assertEquals("error", r.status(), js + " -> " + r.value());
            assertEquals("ANTHROPIC_API_KEY=MARKER-SECRET\n", Files.readString(jh.resolve("secrets")), js);
            assertEquals("{\"note\": \"MARKER-SETTINGS\"}\n", Files.readString(jh.resolve("settings.json")), js);
            try (var l = Files.list(jh)) {
                List<Path> in = l.toList();
                assertEquals(2, in.size(), js + ": nothing new in the folder: " + in);
            }
            assertFalse(Files.exists(ws.resolve("stolen.txt")), js);
        }
        assertTrue(Files.exists(ws.resolve("src/App.java")), "the moved file's source is still there");
        decoys(ws);
        ApiServices plain = new ApiServices(
                policy, PermissionGate.allowAll(), fx.bus, () -> dev.jharness.events.Origin.main(1), fx.search, fx.git);
        assertEquals("decoy\n", iso.run("api.readFile('sub/secrets')", plain).value(), "without a swap the file reads");
        assertEquals(
                "ok", iso.run("api.writeFile('sub/out/new.txt', 'x')", plain).status());
        assertEquals("x", Files.readString(ws.resolve("sub/out/new.txt")));
    }

    /** Spec 228: nor does the removal of the folder's empty folders: one of the same name in the other folder stays. */
    @Test
    void anEmptiedFolderSwappedForALinkLeadsNowhere() throws Exception {
        Fixture fx = new Fixture(tmp);
        Path ws = fx.ws.root();
        Path home = Files.createDirectories(tmp.resolve("session-home"));
        jh = Files.createDirectories(home.resolve(".jharness"));
        Files.createDirectories(jh.resolve("empty"));
        Files.createDirectories(ws.resolve("sub/empty"));
        FilePolicy policy = new FilePolicy(fx.ws, List.of(), List.of(), home);
        iso = Fixture.isolate(Fixture.profile(Map.of()), fx.bus);
        ApiServices api = new ApiServices(
                policy, swapping(ws), fx.bus, () -> dev.jharness.events.Origin.main(1), fx.search, fx.git);
        RunResult r = iso.run("api.deleteFolder('sub')", api);
        assertEquals("error", r.status(), String.valueOf(r.value()));
        assertTrue(Files.exists(jh.resolve("empty")));
    }
}
