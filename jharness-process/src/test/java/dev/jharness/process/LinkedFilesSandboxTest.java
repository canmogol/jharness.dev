package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.security.FilePolicy;
import dev.jharness.security.LinkedFiles;
import dev.jharness.security.Workspace;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** What the session's {@link LinkedFiles} holds is hidden from processes, with no link that leads there. */
class LinkedFilesSandboxTest {

    @TempDir
    Path tmp;

    Path ws;
    Path home;
    final LinkedFiles linked = new LinkedFiles();
    ChildSandbox.Policy policy;

    @BeforeEach
    void plant() throws Exception {
        ws = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        home = Files.createDirectories(tmp.resolve("home")).toRealPath();
        Files.createDirectories(ws.resolve("cfg"));
        Files.createDirectories(ws.resolve("folder"));
        Files.writeString(ws.resolve("cfg/dev.txt"), "DEV\n");
        Files.writeString(ws.resolve("folder/in.txt"), "IN\n");
        Files.writeString(ws.resolve("plain.txt"), "PLAIN\n");
        policy = ChildSandbox.Policy.forSession(
                        ws, Files.createDirectories(tmp.resolve("t")).toRealPath(), home)
                .withLinked(linked);
    }

    private List<Path> hidden(String... reads) {
        return ChildSandbox.deniedInWorkspace(policy, List.of(reads)).stream()
                .sorted()
                .toList();
    }

    private ProcessRunner runner() {
        ChildSandbox sandbox = ChildSandbox.detect(policy);
        assumeTrue(sandbox.available(), "no OS sandbox here");
        return new ProcessRunner(new EventBus("s"), () -> Origin.main(1), 30_000, sandbox);
    }

    private String sh(ProcessRunner runner, String code) throws Exception {
        Path probe = Files.writeString(ws.resolve("probe.sh"), "#!/bin/sh\n" + code + "\necho end\n");
        assertTrue(probe.toFile().setExecutable(true));
        ProcessResult r = runner.run(new Executable("probe", probe), List.of(), ws, Duration.ofSeconds(30), Map.of());
        assertEquals(0, r.exitCode(), r.output());
        return r.full();
    }

    /** Entries added after the sandbox was made count for the next process; the files are held in place. */
    @Test
    void aProcessDoesNotSeeThem() throws Exception {
        ProcessRunner runner = runner();
        String cat = "cat cfg/dev.txt folder/in.txt plain.txt 2>/dev/null";
        assertEquals("DEV\nIN\nPLAIN\nend\n", sh(runner, cat));
        linked.add(ws.resolve("cfg/dev.txt"));
        linked.add(ws.resolve("folder"));
        linked.add(ws.resolve("gone.txt"));
        linked.add(ws.resolve("gone/too"));
        assertEquals("PLAIN\nend\n", sh(runner, cat));
        sh(runner, "mv cfg cfg2 2>/dev/null; rm -f cfg/dev.txt 2>/dev/null; true");
        assertEquals("DEV\n", Files.readString(ws.resolve("cfg/dev.txt")));
    }

    @Test
    void thePolicysCopiesKeepTheList() {
        assertSame(linked, policy.withReadable(List.of()).linked());
        assertSame(linked, ChildSandbox.detect(policy).policy().linked());
    }

    /** What leads elsewhere, is gone, or would hide the workspace, is left out; a tool's reads give back what a list names. */
    @Test
    void whatIsHidden() throws Exception {
        linked.add(ws.resolve("cfg/dev.txt"));
        linked.add(ws.resolve("gone.txt"));
        linked.add(ws);
        linked.add(ws.getParent());
        assertEquals(List.of(ws.resolve("cfg/dev.txt")), hidden());
        // A link on the list hides what it leads to now.
        Files.createSymbolicLink(ws.resolve("now"), Path.of("plain.txt"));
        linked.add(ws.resolve("now"));
        assertEquals(List.of(ws.resolve("cfg/dev.txt"), ws.resolve("plain.txt")), hidden());
        assertEquals(hidden(), hidden("cfg/dev.txt"), "only the deny list's own files can be given back");
    }

    private void closed(Path folder, boolean close) throws Exception {
        Files.setPosixFilePermissions(folder, PosixFilePermissions.fromString(close ? "---------" : "rwx------"));
    }

    /** What can't be looked at isn't gone: the nearest folder that can be is hidden whole, wherever it is. */
    @Test
    void aFolderThatCantBeOpened() throws Exception {
        ProcessRunner runner = runner();
        for (String top : List.of("target", "app/node_modules", ".git", "plain")) {
            Path gen = Files.createDirectories(ws.resolve(top).resolve("gen"));
            Path deep = Files.createDirectories(gen.resolve("deep"));
            Files.writeString(deep.resolve("a.txt"), "LISTED\n");
            Files.writeString(gen.resolve("gone.txt"), "x");
            linked.add(deep.resolve("a.txt"));
            linked.add(gen.resolve("gone.txt"));
            Files.delete(gen.resolve("gone.txt"));
            String open = "chmod 700 " + top + " " + top + "/gen " + top + "/gen/deep 2>/dev/null; cat " + top
                    + "/gen/deep/a.txt 2>/dev/null";
            assertTrue(hidden().contains(deep.resolve("a.txt")), top);
            for (Path folder : List.of(deep, gen, gen.getParent())) {
                closed(folder, true);
                try {
                    assertTrue(hidden().contains(folder), top + ": " + hidden());
                    assertEquals("end\n", sh(runner, open), folder.toString());
                } finally {
                    closed(folder, false);
                }
            }
            assertEquals("LISTED\n", Files.readString(deep.resolve("a.txt")));
        }
    }

    /** The same for a link on the list that leads into such a folder; one that leads nowhere hides nothing. */
    @Test
    void aLinkIntoAFolderThatCantBeOpened() throws Exception {
        Path gen = Files.createDirectories(ws.resolve("target/gen"));
        Files.writeString(gen.resolve("a.txt"), "x");
        Files.createSymbolicLink(ws.resolve("now"), Path.of("cfg/../target/gen/a.txt"));
        Files.createSymbolicLink(ws.resolve("nowhere"), Path.of("cfg/none/a.txt"));
        Files.createSymbolicLink(ws.resolve("round"), Path.of("round"));
        Files.createSymbolicLink(ws.resolve("through"), Path.of("plain.txt/a.txt"));
        for (String l : List.of("now", "nowhere", "round", "through")) {
            linked.add(ws.resolve(l));
        }
        assertEquals(List.of(gen.resolve("a.txt")), hidden());
        closed(gen, true);
        try {
            assertEquals(List.of(gen), hidden());
        } finally {
            closed(gen, false);
        }
    }

    /** A name the system takes for no file at all leads nowhere, in the workspace's top folder and below; nothing is closed. */
    @Test
    void aLinkToANameThatCantBe() throws Exception {
        String tooLong = "n".repeat(300);
        for (String l : List.of("top", "cfg/below")) {
            for (String to : List.of(tooLong, tooLong + "/a.txt", "./" + tooLong)) {
                Path link = ws.resolve(l);
                Files.createSymbolicLink(link, Path.of(to));
                linked.add(link);
                assertEquals(List.of(), hidden(), l + " to " + to.length());
                Files.delete(link);
            }
        }
        Files.createSymbolicLink(ws.resolve("top"), Path.of(tooLong));
        assertEquals("PLAIN\nend\n", sh(runner(), "cat plain.txt"));
    }

    /**
     * An entry that stands there, though the system won't tell of it by its path (here one too long as a whole), isn't gone:
     * its folder is hidden.
     */
    @Test
    void anEntryThatIsListedButCantBeLookedAt() throws Exception {
        assumeTrue(
                System.getProperty("os.name").equals("Linux"), "makes a path of 5,000 characters with a Linux shell");
        String name = "d".repeat(200);
        try {
            host("i=0; while [ $i -lt 25 ]; do mkdir " + name + "; cd " + name + "; i=$((i+1)); done; echo x > a.txt");
            Path deep = ws;
            Path last = ws;
            for (int i = 0; i < 25; i++) {
                deep = deep.resolve(name);
                last = deep.toString().length() < 4096 ? deep : last;
            }
            linked.add(deep.resolve("a.txt"));
            assertEquals(List.of(last), hidden());
        } finally {
            host("rm -rf " + name);
        }
    }

    private void host(String code) throws Exception {
        Process p = new ProcessBuilder("/bin/sh", "-c", code)
                .directory(ws.toFile())
                .redirectErrorStream(true)
                .start();
        String said = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        assertEquals(0, p.waitFor(), said);
    }

    /** Folders further up that were closed since: the nearest that can still be seen. */
    @Test
    void theLastFolderThatCanBeSeen() throws Exception {
        Path deep = Files.createDirectories(ws.resolve("a/b/c/d"));
        Files.writeString(deep.resolve("f.txt"), "x");
        Path b = ws.resolve("a/b");
        assertEquals(Optional.of(deep), WorkspaceHides.Walk.lastSeen(deep));
        assertEquals(Optional.empty(), WorkspaceHides.Walk.lastSeen(deep.resolve("f.txt")));
        assertEquals(Optional.empty(), WorkspaceHides.Walk.lastSeen(deep.resolve("gone")));
        closed(b, true);
        try {
            assertEquals(Optional.of(b), WorkspaceHides.Walk.lastSeen(deep));
        } finally {
            closed(b, false);
        }
    }

    /** With no folder left to hide but the workspace itself, nothing runs. */
    @Test
    void aWorkspaceThatIsClosedAfterItWasListed() throws Exception {
        linked.add(ws.resolve("plain.txt"));
        var walk = new WorkspaceHides.Walk(policy, List.of(), List.of(), List.of());
        Files.walkFileTree(ws, walk);
        closed(ws, true);
        try {
            assertThrows(OperationException.class, walk::result);
        } finally {
            closed(ws, false);
        }
    }

    /** git add of a folder leaves the file out and counts it, as a deny-listed one. */
    @Test
    void gitAddLeavesThemOut() throws Exception {
        ProcessRunner runner = runner();
        linked.add(ws.resolve("cfg/dev.txt"));
        Files.writeString(ws.resolve("cfg/other.txt"), "x\n");
        Executable git = Executables.resolve("git", ws).orElseThrow();
        Process init = new ProcessBuilder(git.path().toString(), "init", "-q")
                .directory(ws.toFile())
                .redirectErrorStream(true)
                .start();
        String said = new String(init.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        assertEquals(0, init.waitFor(), said);
        FilePolicy files = new FilePolicy(new Workspace(ws), List.of(), List.of(), home, linked);
        GitOperations ops = new GitOperations(runner, git, new Workspace(ws), Duration.ofSeconds(30));
        assertEquals("cfg", files.stage("cfg").relative());
        String added = ops.run(Json.parseObject("{\"op\": \"add\", \"paths\": [\"cfg\"]}"), files::hidden)
                .output();
        assertTrue(added.contains("hidden from the agent"), added);
        assertFalse(added.contains("dev.txt"), added);
        String status =
                ops.run(Json.parseObject("{\"op\": \"status\"}"), files::hidden).output();
        assertTrue(status.contains("A  cfg/other.txt"), status);
        assertFalse(status.contains("dev.txt"), status);
    }
}
