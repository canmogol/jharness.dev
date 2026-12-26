package dev.jharness.sandbox;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.security.FilePolicy;
import dev.jharness.security.PermissionGate;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Each folder on the way to a file is opened, so a file in one that may be entered but not read is refused, and every call
 * says so: nothing "changed after it was checked".
 */
class UnreadableFolderApiTest {

    @TempDir
    Path tmp;

    @Test
    void everyCallSaysThatTheFolderCantBeRead() throws Exception {
        Fixture fx = new Fixture(tmp);
        Path ws = fx.ws.root();
        Path shut = Files.createDirectories(ws.resolve("shut"));
        Files.writeString(shut.resolve("a.txt"), "TEXT\n");
        FilePolicy policy = new FilePolicy(fx.ws, List.of(), List.of(), null);
        String why = ", as the folder " + shut + " can't be read";
        try (AgentIsolate iso = Fixture.isolate(Fixture.profile(Map.of()), fx.bus)) {
            for (boolean undo : new boolean[] {false, true}) {
                ApiServices api = new ApiServices(
                        policy,
                        PermissionGate.allowAll(),
                        fx.bus,
                        () -> dev.jharness.events.Origin.main(1),
                        fx.search,
                        fx.git,
                        undo
                                ? new Checkpoints(
                                        tmp.resolve("home/checkpoints/s-test"),
                                        ws,
                                        fx.bus,
                                        () -> dev.jharness.events.Origin.main(1))
                                : null);
                Files.setPosixFilePermissions(shut, PosixFilePermissions.fromString("-wx------"));
                try {
                    for (String[] c : new String[][] {
                        {"api.readFile('shut/a.txt')", "shut/a.txt wasn't read"},
                        {"api.writeFile('shut/a.txt', 'x')", "shut/a.txt wasn't written"},
                        {"api.editFile('shut/a.txt', 'TEXT', 'x')", "shut/a.txt wasn't read"},
                        {"api.writeFile('shut/new.txt', 'x')", "shut/new.txt wasn't written"},
                        {"api.moveFile('shut/a.txt', 'b.txt')", "shut/a.txt wasn't moved"},
                        {"api.moveFile('src/App.java', 'shut/App.java')", "shut/App.java wasn't written"},
                        {"api.deleteFile('shut/a.txt')", "shut/a.txt wasn't deleted"}
                    }) {
                        RunResult r = iso.run(c[0], api);
                        assertEquals("error", r.status(), c[0]);
                        assertTrue(r.error().contains(c[1] + why), undo + " " + c[0] + " -> " + r.error());
                    }
                } finally {
                    Files.setPosixFilePermissions(shut, PosixFilePermissions.fromString("rwx------"));
                }
                assertEquals("TEXT\n", Files.readString(shut.resolve("a.txt")));
                assertTrue(Files.exists(ws.resolve("src/App.java")));
                assertFalse(Files.exists(ws.resolve("b.txt")));
            }
        }
    }
}
