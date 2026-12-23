package dev.jharness.config;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** D-263: which of a project's configuration may load, and what the user is told about the links in it. */
class ProjectFolderTest {

    @TempDir
    Path tmp;

    private void link(Path ws, String name) throws Exception {
        Path at = ws.resolve(".jharness").resolve(name);
        Files.createDirectories(at.getParent());
        Files.createSymbolicLink(at, tmp.resolve("nowhere"));
    }

    @Test
    void theNoticeNamesWhatDoesNotLoadAndNothingElse() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        assertNull(ProjectFolder.linkNotice(home, ws), "no folder");
        for (String other : List.of("README.md", "tools/notes.txt", "agents/.cache", "plugins/p/data.txt")) {
            link(ws, other);
        }
        assertNull(ProjectFolder.linkNotice(home, ws), "links that no kind reads");
        link(ws, "agents/a/agent.json");
        String one = ProjectFolder.linkNotice(home, ws);
        assertTrue(one.startsWith(".jharness/agents/a/agent.json is a link, and"), one);
        assertFalse(one.contains("count"), one);
        link(ws, "settings.json");
        String two = ProjectFolder.linkNotice(home, ws);
        assertTrue(two.startsWith(".jharness/settings.json, .jharness/agents/a/agent.json are links"), two);
        assertTrue(
                two.contains("of linked settings only files.deny, a stricter permission mode, \"offline\": true and"
                        + " \"folderInstructions\": false count"),
                two);
        assertFalse(two.contains("network"), two);
        link(ws, "network.rules");
        assertTrue(ProjectFolder.linkNotice(home, ws)
                .contains("of linked network rules only deny lines and a stricter default count"));
        Files.delete(ws.resolve(".jharness/network.rules"));
        for (int i = 0; i < 12; i++) {
            link(ws, "hooks/h" + i + ".js");
        }
        String many = ProjectFolder.linkNotice(home, ws);
        assertTrue(many.contains(" and 4 more are links"), many);
    }

    @Test
    void whatIsTheUsersOwnIsNotNamed() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path real = Files.createDirectories(tmp.resolve("dotfiles/tools")).getParent();
        Files.createSymbolicLink(home.resolve(".jharness"), real);
        assertNull(ProjectFolder.linkNotice(home, home));
        Path whole = Files.createDirectories(tmp.resolve("whole"));
        Files.createSymbolicLink(whole.resolve(".jharness"), real);
        assertNull(ProjectFolder.linkNotice(home, whole));
        Path part = Files.createDirectories(tmp.resolve("part/.jharness")).getParent();
        Files.createSymbolicLink(part.resolve(".jharness/tools"), real.resolve("tools"));
        assertNull(ProjectFolder.linkNotice(home, part));
        for (Path ws : List.of(home, whole, part)) {
            assertFalse(ProjectFolder.loads(home, ws, "tools"), "read once, as the user's: " + ws);
        }
    }

    /** A skill's files are read some folders deep, and one folder that can't be listed hides no other's links. */
    @Test
    void linksDeepInASkillAndBesideAnUnreadableFolderAreNamed() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        link(ws, "skills/z/ref/a/b/c/deep.md");
        link(ws, "skills/z/ref/a/b/c/d/too-deep.md");
        link(ws, "skills/z/ref/.hidden/x.md");
        assertEquals(List.of(".jharness/skills/z/ref/a/b/c/deep.md"), ProjectFolder.links(home, ws));
        Path no = Files.createDirectories(ws.resolve(".jharness/skills/a"));
        Files.setPosixFilePermissions(no, java.nio.file.attribute.PosixFilePermissions.fromString("---------"));
        try {
            assertEquals(List.of(".jharness/skills/z/ref/a/b/c/deep.md"), ProjectFolder.links(home, ws));
        } finally {
            Files.setPosixFilePermissions(no, java.nio.file.attribute.PosixFilePermissions.fromString("rwx------"));
        }
    }
}
