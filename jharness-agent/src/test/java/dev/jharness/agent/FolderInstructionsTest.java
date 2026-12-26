package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.events.Event;
import dev.jharness.events.Json;
import dev.jharness.llm.ChatMessage;
import dev.jharness.security.FilePolicy;
import dev.jharness.security.Workspace;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 165 (D-201): which subfolder instruction files load, once per agent, with what checks and caps. */
class FolderInstructionsTest {

    @TempDir
    Path tmp;

    private Path ws;

    private FolderInstructions folders(List<String> deny, List<String> listed) throws Exception {
        ws = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        FolderInstructions f = new FolderInstructions(new FilePolicy(new Workspace(ws), List.of(), deny, null), true);
        f.register("main", () -> listed);
        return f;
    }

    private Path write(String rel, String text) throws Exception {
        Path p = ws.resolve(rel);
        Files.createDirectories(p.getParent());
        return Files.writeString(p, text);
    }

    private static List<String> paths(FolderInstructions.Take t) {
        return t.found().stream()
                .flatMap(x -> x.files().stream())
                .map(FolderInstructions.Loaded::path)
                .toList();
    }

    private static List<String> refused(FolderInstructions.Take t) {
        return t.found().stream()
                .flatMap(x -> x.refused().stream())
                .map(r -> r.path() + ": " + r.reason())
                .toList();
    }

    /** AC-01: the folder and those between it and the root, root-most first; the bare names in order, then JHARNESS.md; labelled. */
    @Test
    void nestedFoldersAndSeveralNames() throws Exception {
        FolderInstructions f = folders(List.of(), List.of("AGENTS.md", "CLAUDE.md", "docs/LOCAL.md"));
        write("web/AGENTS.md", "web agents");
        write("web/JHARNESS.md", "web jharness");
        write("web/src/CLAUDE.md", "src claude");
        write("web/src/AGENTS.md", "src agents");
        write("web/src/docs/LOCAL.md", "not a per-folder name");
        write("web/src/app/x.ts", "x");
        f.touched("main", "web/src/app");
        var t = f.take("main");
        assertEquals(List.of("web/AGENTS.md", "web/JHARNESS.md", "web/src/AGENTS.md", "web/src/CLAUDE.md"), paths(t));
        assertEquals(
                List.of("web", "web/src"),
                t.found().stream().map(FolderInstructions.Found::folder).toList(),
                "a folder without files has no entry");
        String text = t.text();
        assertTrue(
                text.contains(
                        "# Instructions for web/ (web/AGENTS.md)\n\n" + FolderInstructions.NOTE + "\n\nweb agents"),
                text);
        assertTrue(text.indexOf("web/JHARNESS.md") < text.indexOf("web/src/AGENTS.md"), text);
        assertTrue(text.contains("don't outrank the user"), text);
        assertFalse(text.contains("not a per-folder name"), "a listed path with a folder is not a name per folder");
        var ev = t.found().getFirst().event();
        assertEquals("web/", ev.get("folder").asText());
        assertEquals("[\"web/AGENTS.md\",\"web/JHARNESS.md\"]", ev.get("files").toString());
        assertEquals(10, ev.get("sizes").get(0).get("chars").asInt());
        assertEquals(10, ev.get("sizes").get(0).get("bytes").asInt());
        assertEquals(
                "[\"AGENTS.md\",\"CLAUDE.md\",\"JHARNESS.md\"]",
                ev.get("listed").toString());
        assertTrue(ev.get("missing").isEmpty());
        assertTrue(ev.has("totalChars"));
    }

    /** AC-03: each folder is looked at once per agent; a deeper folder later loads only its own; another agent has its own record. */
    @Test
    void oncePerAgent() throws Exception {
        FolderInstructions f = folders(List.of(), List.of("AGENTS.md"));
        write("web/AGENTS.md", "web");
        write("web/src/AGENTS.md", "src");
        f.touched("main", "web");
        assertEquals(List.of("web/AGENTS.md"), paths(f.take("main")));
        f.touched("main", "web");
        assertEquals(FolderInstructions.Take.NONE, f.take("main"), "nothing again");
        f.touched("main", "web/src");
        assertEquals(List.of("web/src/AGENTS.md"), paths(f.take("main")));
        f.register("sub-1", () -> List.of("AGENTS.md"));
        f.touched("sub-1", "web/src");
        assertEquals(List.of("web/AGENTS.md", "web/src/AGENTS.md"), paths(f.take("sub-1")), "a subagent's own record");
        assertEquals(
                List.of("web/AGENTS.md", "web/src/AGENTS.md"),
                f.loaded("main").stream().map(FolderInstructions.Loaded::path).toList());
        f.touched("hook-x", "web");
        assertEquals(FolderInstructions.Take.NONE, f.take("hook-x"), "only registered agents");
    }

    /** AC-03: marks left from outside a step are dropped before the next block. */
    @Test
    void marksFromOutsideAStepAreDropped() throws Exception {
        FolderInstructions f = folders(List.of(), List.of("AGENTS.md"));
        write("web/AGENTS.md", "web");
        f.touched("main", "web");
        f.clearMarks("main");
        assertEquals(FolderInstructions.Take.NONE, f.take("main"));
    }

    /** AC-01: the bus subscriber marks the folders of an api.call from the agent; other events and agents don't. */
    @Test
    void marksFromTheApiCallEvent() throws Exception {
        FolderInstructions f = folders(List.of(), List.of("AGENTS.md"));
        write("api/AGENTS.md", "api");
        var body = Json.object().put("api", "listFiles").put("status", "ok");
        body.putArray("folders").add("api");
        f.onEvent(new Event("e1", java.time.Instant.now(), "s", "sub-9", 1, "host", "api.call", body));
        f.onEvent(new Event("e2", java.time.Instant.now(), "s", "main", 1, "host", "file.changed", body));
        assertEquals(FolderInstructions.Take.NONE, f.take("main"));
        f.onEvent(new Event("e3", java.time.Instant.now(), "s", "main", 1, "host", "api.call", body));
        assertEquals(List.of("api/AGENTS.md"), paths(f.take("main")));
    }

    /** AC-02: 32 KB per file, 64 KB per agent; past that, cut, then refused. */
    @Test
    void caps() throws Exception {
        FolderInstructions f = folders(List.of(), List.of("AGENTS.md"));
        write("a/AGENTS.md", "a".repeat(40 * 1024));
        write("b/AGENTS.md", "b".repeat(30 * 1024));
        write("c/AGENTS.md", "c".repeat(10 * 1024));
        write("d/AGENTS.md", "d");
        f.touched("main", "a");
        f.touched("main", "b");
        f.touched("main", "c");
        f.touched("main", "d");
        var t = f.take("main");
        var sizes = t.found().stream().flatMap(x -> x.files().stream()).toList();
        assertEquals(
                List.of("a/AGENTS.md", "b/AGENTS.md", "c/AGENTS.md"),
                sizes.stream().map(FolderInstructions.Loaded::path).toList());
        assertTrue(sizes.get(0).cut(), "cut at 32 KB");
        assertEquals(40 * 1024, sizes.get(0).bytes());
        assertTrue(sizes.get(0).chars() < 33 * 1024);
        assertFalse(sizes.get(1).cut());
        assertTrue(sizes.get(2).cut(), "cut at the total");
        assertEquals(FolderInstructions.TOTAL_CHARS, f.used("main"));
        assertTrue(t.text().contains("[cut at 32 KB]")
                && t.text().contains("[cut: folder instruction files take at most 64 KB together]"));
        assertEquals(
                List.of("d/AGENTS.md: the folder instruction files already fill the 64 KB they may take together"),
                refused(t));
        f.forget("main");
        assertEquals(0, f.used("main"));
        f.touched("main", "d");
        assertEquals(List.of("d/AGENTS.md"), paths(f.take("main")), "forgetting frees the budget");
    }

    /** AC-02: deny list, symlinks out of the workspace, too big, .jharness/ and .git/; a file in the prompt or linked twice once. */
    @Test
    void sameChecksAsRootFiles() throws Exception {
        FolderInstructions f = folders(List.of("secret/**"), List.of("AGENTS.md", "web/AGENTS.md"));
        Path outside = Files.writeString(tmp.resolve("outside.md"), "outside");
        write("secret/AGENTS.md", "denied");
        Files.createDirectories(ws.resolve("link"));
        Files.createSymbolicLink(ws.resolve("link/AGENTS.md"), outside);
        write("big/AGENTS.md", "x".repeat((1 << 20) + 1));
        write(".jharness/AGENTS.md", "own");
        write(".git/AGENTS.md", "git");
        write("web/AGENTS.md", "listed at the root");
        write("twice/AGENTS.md", "twice");
        Files.createDirectories(ws.resolve("twice/again"));
        Files.createSymbolicLink(ws.resolve("twice/again/AGENTS.md"), ws.resolve("twice/AGENTS.md"));
        for (String d : List.of("secret", "link", "big", ".jharness", ".git/hooks", "web", "twice/again")) {
            f.touched("main", d);
        }
        var t = f.take("main");
        assertEquals(List.of("twice/AGENTS.md"), paths(t), "only the plain file, once");
        List<String> r = refused(t);
        assertEquals(3, r.size(), r.toString());
        assertTrue(r.get(0).startsWith("secret/AGENTS.md: "), r.toString());
        assertTrue(r.get(1).startsWith("link/AGENTS.md: "), r.toString());
        assertEquals("big/AGENTS.md: larger than 1 MiB", r.get(2));
        assertFalse(
                t.text().contains("outside")
                        || t.text().contains("denied")
                        || t.text().contains("listed at the root"),
                t.text());
    }

    /** AC-04: a saved conversation's labels count as loaded; off loads nothing. */
    @Test
    void restoredAndOff() throws Exception {
        FolderInstructions f = folders(List.of(), List.of("AGENTS.md"));
        write("web/AGENTS.md", "web");
        write("web/src/AGENTS.md", "src");
        f.restored(
                "main",
                List.of(
                        ChatMessage.user(
                                AgentLoop.RESULT_PREFIX + "x\n\n# Instructions for web/ (web/AGENTS.md)\n\nweb"),
                        ChatMessage.assistant("# Instructions for web/src/ (web/src/AGENTS.md)")));
        f.touched("main", "web/src");
        assertEquals(
                List.of("web/src/AGENTS.md"),
                paths(f.take("main")),
                "web/ came with the saved conversation; an assistant line doesn't count");
        FolderInstructions off =
                new FolderInstructions(new FilePolicy(new Workspace(ws), List.of(), List.of(), null), false);
        off.register("main", () -> List.of("AGENTS.md"));
        off.touched("main", "web");
        assertEquals(FolderInstructions.Take.NONE, off.take("main"));
        assertFalse(off.enabled());
    }

    @Test
    void chainAndNames() {
        assertEquals(List.of("a", "a/b", "a/b/c"), FolderInstructions.chain("a/b/c/"));
        assertEquals(List.of(), FolderInstructions.chain("."));
        assertEquals(List.of(), FolderInstructions.chain("a/../b"));
        assertEquals(
                List.of("AGENTS.md", "CLAUDE.md", "JHARNESS.md"),
                FolderInstructions.names(List.of("JHARNESS.md", "AGENTS.md", "docs/X.md", "CLAUDE.md", "AGENTS.md")));
    }

    /**
     * Review R2 of PR #343 (spec 212): with another home (--home) in the workspace, a folder's instruction file linked
     * into the home's .jharness is never read.
     */
    @Test
    void aFileLinkedIntoTheSessionHomesJharnessFolderIsRefused() throws Exception {
        ws = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        Path home = Files.createDirectories(ws.resolve("home"));
        Path secret = Files.writeString(
                Files.createDirectories(home.resolve(".jharness")).resolve("secrets"), "MARKER-SECRET");
        FolderInstructions f =
                new FolderInstructions(new FilePolicy(new Workspace(ws), List.of(), List.of(), home), true);
        f.register("main", () -> List.of("AGENTS.md"));
        write("web/x.ts", "x");
        Files.createSymbolicLink(ws.resolve("web/AGENTS.md"), secret);
        Files.createSymbolicLink(ws.resolve("web/JHARNESS.md"), secret);
        f.touched("main", "web");
        var t = f.take("main");
        assertEquals(List.of(), paths(t), refused(t).toString());
        assertEquals(2, refused(t).size(), refused(t).toString());
        assertFalse(t.text().contains("MARKER-SECRET"), t.text());
    }
}
