package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.security.FilePolicy;
import dev.jharness.security.Workspace;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 144 (D-179): which listed instruction files are read, in what order, and which are refused. */
class InstructionFilesTest {

    @TempDir
    Path tmp;

    private Path ws() throws Exception {
        return Files.createDirectories(tmp.resolve("ws"));
    }

    private static List<String> reasons(InstructionFiles.Loaded l) {
        return l.refused().stream().map(r -> r.path() + ": " + r.reason()).toList();
    }

    /** AC-01: the listed files in order, then JHARNESS.md last even when listed first; missing files are skipped and listed. */
    @Test
    void listedFilesThenJharnessMdLast() throws Exception {
        Path ws = ws();
        Files.writeString(ws.resolve("AGENTS.md"), "agents");
        Files.createDirectories(ws.resolve("docs"));
        Files.writeString(ws.resolve("docs/STYLE.md"), "style");
        Files.writeString(ws.resolve("JHARNESS.md"), "jharness");
        var l = InstructionFiles.read(
                new FilePolicy(new Workspace(ws), List.of(), List.of(), null),
                List.of("JHARNESS.md", "AGENTS.md", "CLAUDE.md", "docs/STYLE.md"));
        assertEquals(List.of("AGENTS.md", "docs/STYLE.md", "JHARNESS.md"), l.names());
        assertEquals(List.of("CLAUDE.md"), l.missing());
        assertTrue(l.refused().isEmpty(), reasons(l).toString());
        assertEquals("jharness", l.files().getLast().text());
        var none = InstructionFiles.read(new FilePolicy(new Workspace(ws), List.of(), List.of(), null), List.of());
        assertEquals(List.of("JHARNESS.md"), none.names(), "an empty list still reads JHARNESS.md");
    }

    /** AC-02: absolute paths, "..", .jharness/, deny-listed files, folders and symlinks that lead outside are refused, with a reason. */
    @Test
    void refusesPathsOutsideOrOffLimits() throws Exception {
        Path ws = ws();
        Path outside = Files.writeString(tmp.resolve("outside.md"), "secret outside");
        Files.writeString(ws.resolve(".env"), "KEY=1");
        Files.createDirectories(ws.resolve(".jharness"));
        Files.writeString(ws.resolve(".jharness/settings.json"), "{}");
        Files.createDirectories(ws.resolve("docs"));
        Files.createSymbolicLink(ws.resolve("LINK.md"), outside);
        Files.createSymbolicLink(ws.resolve("SETTINGS.md"), ws.resolve(".jharness/settings.json"));
        Files.writeString(ws.resolve("private.md"), "hidden");
        Files.createSymbolicLink(ws.resolve("JHARNESS.md"), outside);
        var l = InstructionFiles.read(
                new FilePolicy(new Workspace(ws), List.of(), List.of("private.md"), null),
                List.of(
                        outside.toString(),
                        "../outside.md",
                        "docs/../../outside.md",
                        ".env",
                        ".jharness/settings.json",
                        "docs",
                        "LINK.md",
                        "SETTINGS.md",
                        "private.md",
                        "~/x.md"));
        assertEquals(List.of(), l.names(), "nothing is read: " + reasons(l));
        assertEquals(
                List.of(
                        outside.toString(),
                        "../outside.md",
                        "docs/../../outside.md",
                        ".env",
                        ".jharness/settings.json",
                        "docs",
                        "LINK.md",
                        "SETTINGS.md",
                        "private.md",
                        "~/x.md",
                        "JHARNESS.md"),
                l.refused().stream().map(InstructionFiles.Refused::path).toList());
        String all = String.join("\n", reasons(l));
        assertTrue(all.contains("relative to the workspace"), all);
        assertTrue(all.contains("\"..\""), all);
        assertTrue(all.contains("deny list"), all);
        assertTrue(all.contains("symlink"), all);
        assertTrue(all.contains("not a regular file"), all);
        assertTrue(all.contains(".jharness/"), all);
        assertFalse(all.contains("secret outside"));
        assertTrue(l.refused().getFirst().line().startsWith("instruction file " + outside + " isn't read: "));
    }

    /** AC-02: a symlink inside the workspace is followed; a file linked twice goes in once. */
    @Test
    void linksInsideAreReadOnce() throws Exception {
        Path ws = ws();
        Files.writeString(ws.resolve("AGENTS.md"), "shared");
        Files.createSymbolicLink(ws.resolve("CLAUDE.md"), ws.resolve("AGENTS.md"));
        var l = InstructionFiles.read(
                new FilePolicy(new Workspace(ws), List.of(), List.of(), null), List.of("CLAUDE.md", "AGENTS.md"));
        assertEquals(List.of("CLAUDE.md"), l.names());
    }

    /** AC-02: over 1 MiB is refused; each file is cut at 32 KB; the listed files together at 64 KB, then refused. */
    @Test
    void sizeCaps() throws Exception {
        Path ws = ws();
        Files.writeString(ws.resolve("huge.md"), "h".repeat((1 << 20) + 1));
        Files.writeString(ws.resolve("a.md"), "a".repeat(40_000));
        Files.writeString(ws.resolve("b.md"), "b".repeat(40_000));
        Files.writeString(ws.resolve("c.md"), "c");
        Files.writeString(ws.resolve("JHARNESS.md"), "j".repeat(40_000));
        var l = InstructionFiles.read(
                new FilePolicy(new Workspace(ws), List.of(), List.of(), null),
                List.of("huge.md", "a.md", "b.md", "c.md"));
        assertEquals(List.of("a.md", "b.md", "JHARNESS.md"), l.names());
        assertTrue(
                reasons(l).getFirst().contains("larger than 1 MiB"), reasons(l).toString());
        assertTrue(
                reasons(l).get(1).startsWith("c.md: the listed files already fill"),
                reasons(l).toString());
        String a = l.files().get(0).text();
        String b = l.files().get(1).text();
        assertTrue(a.endsWith("[cut at 32 KB]"));
        assertEquals(
                InstructionFiles.TOTAL_CHARS,
                a.length() + b.length() - "\n[cut: the listed instruction files take at most 64 KB together]".length());
        assertTrue(b.endsWith("take at most 64 KB together]"), b.substring(b.length() - 80));
        assertTrue(
                l.files().get(2).text().endsWith("[cut at 32 KB]"), "JHARNESS.md has its own cap, outside the total");
    }

    /**
     * Review R2 of PR #343 (spec 212): with another home (--home) in the workspace, an instruction file linked into its
     * .jharness is never read.
     */
    @Test
    void aFileLinkedIntoTheSessionHomesJharnessFolderIsRefused() throws Exception {
        Path ws = ws().toRealPath();
        Path home = Files.createDirectories(ws.resolve("home"));
        Path secret = Files.writeString(
                Files.createDirectories(home.resolve(".jharness")).resolve("secrets"), "MARKER-SECRET");
        Files.createSymbolicLink(ws.resolve("AGENTS.md"), secret);
        Files.createSymbolicLink(ws.resolve("JHARNESS.md"), secret);
        var l = InstructionFiles.read(
                new FilePolicy(new Workspace(ws), List.of(), List.of(), home), List.of("AGENTS.md"));
        assertEquals(List.of(), l.names(), reasons(l).toString());
        assertEquals(2, l.refused().size(), reasons(l).toString());
        assertTrue(l.files().stream().noneMatch(f -> f.text().contains("MARKER-SECRET")));
    }
}
