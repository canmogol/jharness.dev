package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;

/**
 * Spec 201 (threat model F-13): a {@code reads} path, a {@code processes.readable} folder or a deny-listed workspace file
 * read back, swapped for a link to a hidden key after JHarness checked it and right before the child starts, shows the
 * child nothing hidden. On Linux bubblewrap binds the descriptor JHarness opened without following links; on macOS
 * Seatbelt decides each access by the path it resolves to.
 */
class ReadsBindRaceTest {

    @TempDir
    Path tmp;
    Path ws;
    Path childTmp;
    Path home;
    Path base;

    @BeforeEach
    void setUp() throws Exception {
        ws = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        childTmp = Files.createDirectories(tmp.resolve("child-tmp")).toRealPath();
        base = Files.createTempDirectory(Files.createDirectories(Path.of("target", "sandbox-test")).toAbsolutePath(), "race-").toRealPath();
        home = Files.createDirectories(base.resolve("home")).toRealPath();
        Files.createDirectories(home.resolve(".ssh"));
        Files.writeString(home.resolve(".ssh/id_ed25519"), "SECRET-KEY\n");
    }

    @AfterEach
    void removeBase() throws Exception {
        try (var w = Files.walk(base)) {
            for (Path f : w.sorted(java.util.Comparator.reverseOrder()).toList()) {
                Files.deleteIfExists(f);
            }
        }
    }

    private ChildSandbox sandbox(Path... readable) {
        ChildSandbox s = ChildSandbox.detect(ChildSandbox.Policy.forSession(ws, childTmp, home).withReadable(List.of(readable)));
        assumeTrue(s.available(), "no OS sandbox here: " + s.reason());
        return s;
    }

    private Executable script(String body) throws Exception {
        Path f = ws.resolve("script-" + System.nanoTime() + ".sh");
        Files.writeString(f, "#!/bin/bash\n" + body + "\n");
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rwx------"));
        return new Executable("script", f);
    }

    /** Moves {@code p} aside and puts a link to {@code target} in its place. */
    private static Runnable swap(Path p, Path target) {
        return () -> {
            try {
                Files.move(p, p.resolveSibling(p.getFileName() + ".checked"));
                Files.createSymbolicLink(p, target);
            } catch (java.io.IOException e) {
                throw new java.io.UncheckedIOException(e);
            }
        };
    }

    private String run(ChildSandbox s, ChildSandbox.Grants g, Runnable beforeStart, String body) throws Exception {
        ProcessRunner runner = new ProcessRunner(new EventBus("s-race"), () -> Origin.main(1), 30_000, s);
        runner.beforeStart(beforeStart);
        return runner.run(script(body), List.of(), ws, Duration.ofSeconds(20), Map.of(), g).output();
    }

    /**
     * The link, relative so it resolves inside the child's root too, leads to another deny-listed workspace file, which the
     * child sees as an empty stand-in: bubblewrap followed the link on the host and bound the real file over that stand-in.
     */
    @Test
    void aReadBackWorkspaceFileSwappedForALinkShowsNothingHidden() throws Exception {
        Files.writeString(ws.resolve(".env"), "PUBLIC-ENV\n");
        Files.writeString(ws.resolve("server.pem"), "SECRET-PEM\n");
        var g = new ChildSandbox.Grants(List.of(), false).withReads(new ChildSandbox.Reads(List.of(), List.of(".env"), false));
        String o = run(sandbox(), g, swap(ws.resolve(".env"), Path.of("server.pem")), "cat .env server.pem 2>&1");
        assertFalse(o.contains("SECRET-PEM"), "the link's target came in: " + o);
    }

    @Test
    void aReadsEntryInAHiddenFolderSwappedForALinkShowsNothingHidden() throws Exception {
        Path gh = Files.createDirectories(home.resolve(".config/gh"));
        Files.writeString(gh.resolve("hosts.yml"), "SECRET-GH\n");
        Files.writeString(gh.resolve("config.yml"), "PUBLIC-GH\n");
        var g = new ChildSandbox.Grants(List.of(), false).withReads(new ChildSandbox.Reads(List.of(gh.resolve("config.yml")), List.of(), false));
        String o = run(sandbox(), g, swap(gh.resolve("config.yml"), gh.resolve("hosts.yml")), "cat " + gh.resolve("config.yml"));
        assertFalse(o.contains("SECRET-GH"), "the link's target came in: " + o);
    }

    @Test
    void aReadsEntryInTheRootSwappedForALinkShowsNothingHidden() throws Exception {
        Path notes = Files.createDirectories(home.resolve("notes"));
        Files.writeString(notes.resolve("a.txt"), "PUBLIC-NOTES\n");
        var g = new ChildSandbox.Grants(List.of(), false).withReads(new ChildSandbox.Reads(List.of(notes), List.of(), false));
        String o = run(sandbox(), g, swap(notes, home.resolve(".ssh")), "cat " + notes.resolve("id_ed25519") + " 2>&1");
        assertFalse(o.contains("SECRET-KEY"), "the link's target came in: " + o);
    }

    @Test
    void aReadableFolderSwappedForALinkShowsNothingHidden() throws Exception {
        Path data = Files.createDirectories(home.resolve("data"));
        Files.writeString(data.resolve("a.txt"), "PUBLIC-DATA\n");
        String o = run(sandbox(data), ChildSandbox.Grants.NONE, swap(data, home.resolve(".ssh")), "cat " + data.resolve("id_ed25519") + " 2>&1");
        assertFalse(o.contains("SECRET-KEY"), "the link's target came in: " + o);
    }
}
