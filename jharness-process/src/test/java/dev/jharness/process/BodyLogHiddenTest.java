package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** Spec 206 AC-08: no sandboxed child reads a model body log, in the home's JHarness folder or in a workspace. */
class BodyLogHiddenTest {

    Path base;
    Path home;
    Path ws;
    Path childTmp;

    @BeforeEach
    void setUp() throws Exception {
        // Outside /tmp, as a real home is: a bubblewrap child has its own /tmp (spec 101).
        base = Files.createTempDirectory(
                        Files.createDirectories(Path.of("target", "sandbox-test"))
                                .toAbsolutePath(),
                        "b-")
                .toRealPath();
        home = Files.createDirectories(base.resolve("home")).toRealPath();
        ws = Files.createDirectories(base.resolve("ws")).toRealPath();
        childTmp = Files.createDirectories(base.resolve("child-tmp")).toRealPath();
        Path log = Files.createDirectories(home.resolve(".jharness/sessions/p-1234567"))
                .resolve("s-1.bodies.jsonl");
        Files.writeString(log, "SECRET-BODY\n");
        Files.createDirectories(ws.resolve("notes"));
        Files.writeString(ws.resolve("notes/copied.bodies.jsonl"), "SECRET-COPY\n");
        Files.writeString(ws.resolve("notes/readme.txt"), "PUBLIC\n");
    }

    @AfterEach
    void tearDown() throws Exception {
        try (var w = Files.walk(base)) {
            for (Path f : w.sorted(java.util.Comparator.reverseOrder()).toList()) {
                Files.deleteIfExists(f);
            }
        }
    }

    private String run(ChildSandbox s, String body) throws Exception {
        Path f = ws.resolve("script-" + System.nanoTime() + ".sh");
        Files.writeString(f, "#!/bin/bash\n" + body + "\n");
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rwx------"));
        return new ProcessRunner(new EventBus("s-bl"), () -> Origin.main(1), 30_000, s)
                .run(new Executable("script", f), List.of(), ws, Duration.ofSeconds(20), Map.of())
                .output();
    }

    @Test
    void childrenSeeNoBodyLog() throws Exception {
        // The home readable, as processes.readable can make it: its .jharness stays hidden.
        ChildSandbox s = ChildSandbox.detect(
                ChildSandbox.Policy.forSession(ws, childTmp, home, List.of()).withReadable(List.of(home)));
        assumeTrue(s.available(), "no OS sandbox here: " + s.reason());
        String out = run(
                s,
                String.join(
                        "\n",
                        "cat " + home.resolve(".jharness/sessions/p-1234567/s-1.bodies.jsonl")
                                + " 2>/dev/null || echo home-hidden",
                        "cat notes/copied.bodies.jsonl 2>/dev/null || true",
                        "cat notes/readme.txt"));
        assertFalse(out.contains("SECRET"), out);
        assertTrue(out.contains("PUBLIC"), "other reads work: " + out);
    }
}
