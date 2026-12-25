package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.Timeouts;
import dev.jharness.events.Event;
import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;
import dev.jharness.security.FilePolicy;
import dev.jharness.security.Workspace;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 233: rg reads the deny list in ways of its own and prints some of what the file policy then leaves out of a call's
 * answer. The event of its run holds only what the file policy shows.
 */
class SearchEventTest {

    @TempDir
    Path tmp;

    private Path root;
    private Path mount;
    private ProcessRunner runner;
    private Search search;
    private final List<Event> events = new CopyOnWriteArrayList<>();

    @BeforeEach
    void setUp() throws Exception {
        root = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        mount = Files.createDirectories(tmp.resolve("lib")).toRealPath();
        put(root.resolve("a/closed/hiddenname.txt"), "word hiddentext\n");
        put(root.resolve("a/open.txt"), "word opentext\n");
        put(root.resolve("node_modules/pkg/server.key"), "word builttext\n");
        put(mount.resolve("certs/hiddenprod.txt"), "word hiddentext\n");
        put(mount.resolve("certs/open.txt"), "word opentext\n");
        Workspace ws = new Workspace(root);
        FilePolicy files = new FilePolicy(
                ws,
                List.of(mount),
                List.of("closed/**", "certs/hiddenprod.txt"),
                Files.createDirectories(tmp.resolve("home")));
        EventBus bus = new EventBus("s");
        bus.subscribe(events::add);
        runner = new ProcessRunner(bus, () -> Origin.main(1), 30_000, TestSandboxes.in(root));
        search = Search.create(
                ws, runner, Timeouts.defaults(), files.denyList(), files::mounts, files::hiddenPlaces, files::hidden);
        assumeTrue(search.engine().equals("rg"), "rg not installed; CI covers this path");
    }

    private static void put(Path f, String text) throws Exception {
        Files.createDirectories(f.getParent());
        Files.writeString(f, text);
    }

    private JsonNode completed() {
        return events.stream()
                .filter(e -> e.type().equals("process.completed"))
                .reduce((a, b) -> b)
                .orElseThrow()
                .body();
    }

    /** The output in the last event, which holds nothing hidden. */
    private String shown() {
        String out = completed().path("output").asText();
        assertFalse(out.contains("hidden") || out.contains("/closed"), out);
        return out;
    }

    @Test
    void theEventLeavesOutWhatTheFilePolicyHides() {
        for (Path dir : List.of(root, root.resolve("a"), mount, mount.resolve("certs"))) {
            search.grep("word", dir, null, false, 100);
            assertTrue(shown().contains("opentext"), dir + ": " + shown());
            assertTrue(shown().contains("\"type\":\"summary\""), shown());
            search.listFiles(dir, null, 100);
            assertTrue(shown().contains("open.txt\0"), dir + ": " + shown());
        }
        search.grepOutside("word", java.util.Set.of("node_modules"), 100);
        assertTrue(shown().contains("opentext"), shown());
        // Only hidden files match.
        search.grep("hiddentext", mount, null, false, 100);
        assertFalse(shown().contains("\"match\""), shown());
        search.listFiles(mount, "hidden*", 100);
        assertEquals("", shown());
    }

    /** A build folder's own files are ordinary ones for a search in it. */
    @Test
    void theEventKeepsABuildFoldersFiles() {
        Path built = root.resolve("node_modules");
        search.grep("word", built, null, false, 100, true);
        assertTrue(shown().contains("builttext"), shown());
        search.listFiles(built, null, 100, true);
        assertTrue(shown().contains("server.key"), shown());
    }

    @Test
    void theEventKeepsAnErrorThatEndsTheSearch() {
        assertThrows(OperationException.class, () -> search.grep("(", root, null, false, 100));
        assertTrue(shown().contains("regex"), shown());
        assertThrows(OperationException.class, () -> search.listFiles(root, "{", 100));
        assertTrue(shown().contains("glob"), shown());
    }

    /** What a stopped search had printed goes the same way. */
    @Test
    void aStoppedSearchsEventLeavesItOutToo() {
        runner.waiting((p, args, timeout) -> {
            p.waitFor();
            return false;
        });
        assertThrows(OperationException.class, () -> search.grep("word", root, null, false, 100));
        assertTrue(completed().path("timedOut").asBoolean());
        assertTrue(shown().contains("opentext"), shown());
        assertThrows(OperationException.class, () -> search.listFiles(root, null, 100));
        assertTrue(shown().contains("open.txt"), shown());

        runner.waiting((p, args, timeout) -> {
            p.waitFor();
            Thread.sleep(200); // real time: the reader takes what was printed, and nothing tells when it has
            throw new InterruptedException();
        });
        assertThrows(IllegalStateException.class, () -> search.grep("word", root, null, false, 100));
        assertTrue(Thread.interrupted());
        assertTrue(completed().path("cancelled").asBoolean());
        assertTrue(shown().contains("opentext"), shown());
        assertThrows(IllegalStateException.class, () -> search.listFiles(root, null, 100));
        assertTrue(Thread.interrupted());
        assertTrue(shown().contains("open.txt"), shown());
    }

    /** The file policy is asked about each file, so an event doesn't hold every one of a large search. */
    @Test
    void anEventHoldsSoManyFilesAtMost() throws Exception {
        for (int i = 0; i < RipgrepSearch.EVENT_FILES + 5; i++) {
            put(root.resolve("many/f" + i + ".txt"), "often\noften\n");
        }
        Path many = root.resolve("many");
        assertEquals(
                2 * (RipgrepSearch.EVENT_FILES + 5),
                search.grep("often", many, null, false, Search.MAX)
                        .get("matches")
                        .size());
        assertEquals(2 * RipgrepSearch.EVENT_FILES, shown().split("\"type\":\"match\"", -1).length - 1);
        assertTrue(shown().endsWith(RipgrepSearch.MORE), shown());
        assertEquals(
                RipgrepSearch.EVENT_FILES + 5,
                search.listFiles(many, null, Search.MAX).get("files").size());
        assertEquals(RipgrepSearch.EVENT_FILES, shown().split("\0", -1).length - 1);
        assertTrue(shown().endsWith(RipgrepSearch.MORE), shown());
    }

    /** A record that was cut off, and a path that isn't text, can't be asked about. */
    @Test
    void whatCantBeReadIsLeftOut() throws Exception {
        Path rg = root.resolve("fake-rg");
        Files.writeString(rg, """
                #!/bin/sh
                case "$*" in *--json*)
                  printf '%s\\n' '{"type":"match","data":{"path":{"bytes":"aGlkZGVu"},"lines":{"text":"hidden"}}}'
                  printf '%s\\n' 'rg: hidden warning'
                  printf '%s' '{"type":"match","data":{"path":{"text":"a/open.txt"},"lines":{"text":"hid';;
                *) printf './a/open.txt\\000./a/x\\377\\000rg: hidden warning\\n./a/open.txt\\000./a/hid';;
                esac
                exit 2
                """);
        Files.setPosixFilePermissions(rg, java.nio.file.attribute.PosixFilePermissions.fromString("rwx------"));
        Search s = new RipgrepSearch(
                runner,
                new Executable("rg", rg),
                new Workspace(root),
                java.time.Duration.ofSeconds(60),
                new dev.jharness.security.DenyList(List.of()),
                List::of,
                p -> false);
        s.grep("word", root, null, false, 100);
        assertEquals("", completed().path("output").asText());
        assertThrows(OperationException.class, () -> s.listFiles(root, null, 100));
        assertEquals("./a/open.txt\0", completed().path("output").asText());
    }
}
