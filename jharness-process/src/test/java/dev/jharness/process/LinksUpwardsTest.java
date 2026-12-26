package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** A deny-listed link that leads to the workspace or to a folder above it hides nothing, so processes start. */
class LinksUpwardsTest {

    /** Outside /tmp, as a real project is: a Linux child has a /tmp of its own, where nothing above needs hiding. */
    private Path base;

    private Path home;
    private Path ws;

    @BeforeEach
    void plant() throws Exception {
        base = Files.createDirectories(Path.of("target").toAbsolutePath().resolve("upwards-" + System.nanoTime()))
                .toRealPath();
        home = Files.createDirectories(base.resolve("home"));
        ws = Files.createDirectories(home.resolve("src/ws"));
        Files.createDirectories(ws.resolve("vault"));
        Files.writeString(ws.resolve("plain.txt"), "PLAIN\n");
        Files.writeString(ws.resolve(".env"), "SECRET\n");
        Files.writeString(ws.resolve("vault/a.txt"), "SECRET\n");
    }

    @AfterEach
    void remove() throws IOException {
        try (Stream<Path> all = Files.walk(base)) {
            for (Path p : all.sorted(java.util.Comparator.reverseOrder()).toList()) {
                Files.delete(p);
            }
        }
    }

    /** What a process reads of the workspace's files. */
    private String seen(Path workspace) throws Exception {
        Path t = Files.createDirectories(base.resolve("t"));
        ChildSandbox sandbox =
                ChildSandbox.detect(ChildSandbox.Policy.forSession(workspace, t, home, List.of("vault")));
        assumeTrue(sandbox.available(), "no OS sandbox here");
        Path probe = Files.writeString(
                workspace.resolve("probe.sh"),
                "#!/bin/sh\ncd '" + ws + "'\ncat plain.txt .env vault/a.txt 2>/dev/null\necho end\n");
        assertTrue(probe.toFile().setExecutable(true));
        ProcessResult r = new ProcessRunner(new EventBus("s"), () -> Origin.main(1), 30_000, sandbox)
                .run(new Executable("probe", probe), List.of(), workspace, Duration.ofSeconds(30), Map.of());
        assertEquals(0, r.exitCode(), r.output());
        return r.full();
    }

    @Test
    void processesStartAndHiddenFilesStayHidden() throws Exception {
        for (String to : List.of(".", "..", "../..", ws.toString(), base.toString(), "/")) {
            for (String link : List.of("a.pem", "vault/a.pem")) {
                Path l = ws.resolve(link);
                Files.createSymbolicLink(l, Path.of(link.startsWith("vault") && to.startsWith(".") ? "../" + to : to));
                assertEquals("PLAIN\nend\n", seen(ws), link + " to " + to);
                Files.delete(l);
            }
        }
    }

    /** A link that leads into the workspace, or beside it, hides what it leads to as before. */
    @Test
    void otherLinksHideTheirTargets() throws Exception {
        Files.createSymbolicLink(ws.resolve("a.pem"), Path.of("plain.txt"));
        assertEquals("end\n", seen(ws));
        Path beside = Files.createDirectories(home.resolve("src/ws2"));
        Files.createSymbolicLink(ws.resolve("b.pem"), beside);
        assertEquals(
                List.of(ws.resolve(".env"), ws.resolve("plain.txt"), ws.resolve("vault"), beside),
                ChildSandbox.deniedInWorkspace(
                                ChildSandbox.Policy.forSession(ws, base.resolve("t"), home, List.of("vault")),
                                List.of())
                        .stream()
                        .sorted()
                        .toList());
    }

    /** With the home, or a folder above it, as the workspace, only links to that folder or above it are left out. */
    @Test
    void theHomeAsTheWorkspace() throws Exception {
        for (Path workspace : List.of(home, base)) {
            var policy = ChildSandbox.Policy.forSession(workspace, base.resolve("t"), home, List.of("vault"));
            Path l = workspace.resolve("a.pem");
            for (Path to : List.of(workspace, workspace.getParent(), Path.of("/"))) {
                Files.createSymbolicLink(l, to);
                assertEquals(
                        List.of(ws.resolve(".env"), ws.resolve("vault")),
                        ChildSandbox.deniedInWorkspace(policy, List.of()).stream()
                                .sorted()
                                .toList(),
                        workspace + ": " + to);
                Files.delete(l);
            }
            Files.createSymbolicLink(l, ws.getParent());
            assertTrue(ChildSandbox.deniedInWorkspace(policy, List.of()).contains(ws.getParent()));
            Files.delete(l);
        }
    }
}
