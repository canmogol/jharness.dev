package dev.jharness.security;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.events.SecondPath;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 230: macOS shows the folders of its data volume at two paths, neither of them a link. The file policy answers the same
 * for both. {@link SecondPath} makes such a pair on any system.
 */
class SecondPathPolicyTest {

    @TempDir
    Path t;

    Path top;
    Path home;
    Path project;
    SecondPath second;

    @BeforeEach
    void setUp() throws Exception {
        top = t.toRealPath();
        home = top.resolve("Users/me");
        project = home.resolve("project");
        for (String f : List.of(
                ".jharness/secrets",
                ".jharness/settings.json",
                ".aws/credentials",
                ".ssh/id_x",
                ".netrc",
                "Library/Keychains/x.keychain-db",
                "notes.txt",
                "project/.env",
                "project/a.txt",
                "project/.jharness/settings.json",
                "project/sub/.jharness/settings.json",
                "docs/d.txt",
                "docs/.env")) {
            Files.createDirectories(home.resolve(f).getParent());
            Files.writeString(home.resolve(f), "FAKE\n");
        }
        second = new SecondPath(top);
        second.show();
    }

    @AfterEach
    void close() {
        second.close();
    }

    private static void refused(Runnable call, String what, String says) {
        Workspace.PathException e = assertThrows(Workspace.PathException.class, call::run, what);
        assertTrue(e.getMessage().contains(says), what + " -> " + e.getMessage());
    }

    private void homeIsHidden(FilePolicy p, String what) {
        for (String x : List.of(
                ".jharness/secrets", ".jharness", ".aws/credentials", ".ssh/id_x", ".netrc", "Library/Keychains")) {
            for (Path at : List.of(home.resolve(x), second.of(home.resolve(x)))) {
                assertThrows(Workspace.PathException.class, () -> p.read(at.toString()), what + ": read " + at);
                assertThrows(Workspace.PathException.class, () -> p.write(at.toString()), what + ": write " + at);
                assertThrows(Workspace.PathException.class, () -> p.stage(at.toString()), what + ": stage " + at);
                assertThrows(Workspace.PathException.class, () -> p.delete(at.toString()), what + ": delete " + at);
                assertTrue(p.hidden(at.toString()), what + ": hidden " + at);
            }
        }
    }

    @Test
    void theHomesHiddenFilesAreHiddenAtBothPaths() {
        for (Path h : List.of(home, second.of(home))) {
            for (Path ws : List.of(top, home, second.of(home), top.resolve("Users"), second.volume())) {
                homeIsHidden(new FilePolicy(new Workspace(ws), List.of(), List.of(), h), h + " from " + ws);
            }
            for (Path mount : List.of(home, second.of(home), second.volume())) {
                homeIsHidden(
                        new FilePolicy(new Workspace(project), List.of(mount), List.of(), h), h + " mounted " + mount);
            }
        }
    }

    /** Before they exist too, in any spelling, and through a link. */
    @Test
    void whatIsntThereYetOrIsNamedAnotherWayIsHiddenToo() throws Exception {
        Files.createSymbolicLink(home.resolve("project/lnk"), second.of(home.resolve(".aws")));
        FilePolicy p = new FilePolicy(new Workspace(top), List.of(), List.of(), home);
        String v = second.of(home).toString();
        refused(() -> p.write(v + "/.kube/config"), "new", "credential file or folder");
        refused(() -> p.write(v + "/.jharness/new/x"), "new", "JHarness's own folder");
        refused(() -> p.write(v + "/.AWS/new"), "case", "credential file or folder");
        refused(() -> p.write(v + "/./project/../.JHARNESS/x"), "case", "JHarness's own folder");
        refused(() -> p.read(project + "/lnk/credentials"), "link", "credential file or folder");
        refused(() -> p.read(second.of(project) + "/lnk/credentials"), "link", "credential file or folder");
    }

    @Test
    void foldersThatHoldTheHomesAreKnownToHoldThem() {
        FilePolicy p = new FilePolicy(new Workspace(project), List.of(), List.of(), home);
        for (Path x : List.of(top, second.volume(), home, second.of(home), second.of(top.resolve("Users")))) {
            assertTrue(p.jharnessFolder(x, true).isPresent(), "holds " + x);
            assertTrue(p.credential(x, true).isPresent(), "holds " + x);
        }
        assertTrue(p.jharnessFolder(second.of(home.resolve("docs")), true).isEmpty());
        refused(
                () -> new FilePolicy(new Workspace(top), List.of(), List.of(), home).delete(second.volume() + ""),
                "delete",
                "holds");
    }

    /** One project at two paths: one root, one set of rules, one answer to the trust question. */
    @Test
    void aProjectIsTheSameAtBothPaths() {
        for (Path ws : List.of(project, second.of(project))) {
            FilePolicy p = new FilePolicy(new Workspace(ws), List.of(), List.of(), home);
            assertEquals(project, p.workspace().root());
            for (Path at : List.of(project, second.of(project))) {
                assertEquals("a.txt", p.read(at + "/a.txt").display());
                assertEquals("new/b.txt", p.write(at + "/new/b.txt").display());
                refused(() -> p.read(at + "/.env"), "deny list", "deny list");
                refused(() -> p.write(at + "/.jharness/settings.json"), "own", "project configuration");
                refused(() -> p.write(at + "/sub/.jharness/settings.json"), "deep", "project configuration");
            }
            refused(() -> p.read(second.of(home) + "/notes.txt"), "outside", "outside the workspace");
            FilePolicy denies = new FilePolicy(new Workspace(ws), List.of(), List.of("/a.txt"), home);
            for (Path at : List.of(project, second.of(project))) {
                refused(() -> denies.read(at + "/a.txt"), "a glob from the top", "deny list");
                assertTrue(denies.hidden(at + "/a.txt"), "a glob from the top: " + at);
            }
        }
        TrustStore trust = TrustStore.load(home);
        trust.record(project, true);
        assertEquals(true, trust.trusted(second.of(project)).orElseThrow());
        assertTrue(
                trust.trusted(home).isEmpty() && trust.trusted(second.of(home)).isEmpty());
    }

    @Test
    void aMountIsTheSameAtBothPaths() {
        Path docs = home.resolve("docs");
        for (Path mount : List.of(docs, second.of(docs))) {
            FilePolicy p = new FilePolicy(new Workspace(project), List.of(mount), List.of(), home);
            assertEquals(List.of(docs), p.mounts());
            for (Path at : List.of(docs, second.of(docs))) {
                assertEquals(docs + "/d.txt", p.read(at + "/d.txt").display());
                refused(() -> p.read(at + "/.env"), "deny list", "deny list");
                assertThrows(Workspace.PathException.class, () -> p.write(at + "/d.txt"));
            }
            assertFalse(p.addMount(docs));
            assertTrue(p.removeMount(docs));
        }
    }

    /** A folder only the volume has, or whose short path is another folder, keeps its path. */
    @Test
    void whatIsOnlyOnTheVolumeKeepsWorking() throws Exception {
        Path only = Files.createDirectories(second.volume().resolve("mnt/work"));
        Files.writeString(only.resolve("a.txt"), "x");
        FilePolicy p = new FilePolicy(new Workspace(only), List.of(), List.of(), home);
        assertEquals(only, p.workspace().root());
        assertEquals("a.txt", p.read(only + "/a.txt").display());
        assertEquals("n/b.txt", p.write("n/b.txt").display());
        // The volume itself: what is in it has its names there.
        FilePolicy v = new FilePolicy(new Workspace(second.volume()), List.of(), List.of(), home);
        assertEquals(
                "Users/me/notes.txt", v.read(second.of(home) + "/notes.txt").display());
        refused(() -> v.read("Users/me/project/.env"), "deny list", "deny list");
        refused(() -> v.write("Users/me/project/.jharness/x"), "own", "project configuration");
    }
}
