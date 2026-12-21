package dev.jharness.security;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 206 AC-08: {@code api.readFile} (the file policy) never reads a model body log. */
class BodyLogPathTest {

    @TempDir
    Path tmp;

    @Test
    void theBodyLogIsOnTheBuiltInDenyList() {
        assertTrue(DenyList.BUILT_IN.contains("*.bodies.jsonl"));
        DenyList d = new DenyList(List.of());
        assertTrue(d.denied(".jharness/sessions/p-1234567/s-1.bodies.jsonl"));
        assertTrue(d.denied("s-1.bodies.jsonl"));
        assertFalse(d.denied(".jharness/sessions/p-1234567/s-1.jsonl"), "only the body log");
    }

    @Test
    void aWorkspaceThatHoldsTheHomesJharnessFolderStillCantReadIt() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path log = Files.createDirectories(home.resolve(".jharness/sessions/p-1234567"))
                .resolve("s-1.bodies.jsonl");
        Files.writeString(log, "{\"kind\":\"request\"}\n");
        for (Path ws : List.of(home, tmp)) {
            FilePolicy p = new FilePolicy(new Workspace(ws), List.of(), List.of(), null);
            String rel = ws.relativize(log).toString();
            Workspace.PathException e = assertThrows(Workspace.PathException.class, () -> p.read(rel), rel);
            assertTrue(e.getMessage().contains("deny list"), e.getMessage());
            assertThrows(Workspace.PathException.class, () -> p.read(log.toString()));
            assertThrows(Workspace.PathException.class, () -> p.write(rel));
        }
    }

    @Test
    void anotherWorkspaceOrAMountCantReachIt() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path log = Files.createDirectories(home.resolve(".jharness/sessions/p-1234567"))
                .resolve("s-1.bodies.jsonl");
        Files.writeString(log, "x\n");
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        Path mount = Files.createDirectories(tmp.resolve("copies"));
        Files.writeString(mount.resolve("old.bodies.jsonl"), "x\n");
        FilePolicy p = new FilePolicy(new Workspace(ws), List.of(mount.toRealPath()), List.of(), null);
        assertThrows(
                Workspace.PathException.class, () -> p.read(log.toString()), "outside the workspace and every mount");
        assertThrows(
                Workspace.PathException.class,
                () -> p.read(mount.toRealPath().resolve("old.bodies.jsonl").toString()),
                "a copy in a mount");
    }
}
