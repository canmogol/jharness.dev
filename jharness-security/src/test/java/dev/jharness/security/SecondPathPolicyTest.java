package dev.jharness.security;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.events.OtherNames;
import dev.jharness.events.SecondPath;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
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

    /** A link in the project named by its long path is the link the short one names, and so is a new file behind it. */
    @Test
    void aLinkInTheProjectIsTheSameAtBothPaths() throws Exception {
        Files.createDirectories(project.resolve("real"));
        Files.createSymbolicLink(project.resolve("lnk"), Path.of("real"));
        Files.createSymbolicLink(second.of(project).resolve("lnk"), Path.of("real"));
        Files.createSymbolicLink(project.resolve("one"), Path.of("a.txt"));
        Files.createSymbolicLink(second.of(project).resolve("one"), Path.of("a.txt"));
        second.show();
        FilePolicy p = new FilePolicy(new Workspace(project), List.of(), List.of(), home);
        for (Path at : List.of(project, second.of(project))) {
            assertEquals("a.txt", p.read(at + "/one").display());
            assertEquals("real/new.txt", p.write(at + "/lnk/new.txt").display());
        }
    }

    /** A second path that nothing here knows by name: the disk says which folder it is. */
    @Test
    void aFolderIsKnownByWhatTheDiskSaysItIs() throws Exception {
        second.close();
        Path elsewhere = Files.createDirectories(top.resolve("data/gcloud"));
        Files.writeString(elsewhere.resolve("token"), "FAKE");
        Files.createDirectories(home.resolve(".config"));
        Files.createSymbolicLink(home.resolve(".config/gcloud"), elsewhere);
        try (SecondPath unknown = new SecondPath(top, false)) {
            unknown.show();
            for (Path ws : List.of(top, unknown.of(home), unknown.volume())) {
                homeIsHidden(new FilePolicy(new Workspace(ws), List.of(), List.of(), home), "from " + ws);
            }
            FilePolicy p = new FilePolicy(
                    new Workspace(project), List.of(unknown.of(home), unknown.of(elsewhere)), List.of(), home);
            homeIsHidden(p, "mounted");
            refused(() -> p.read(unknown.of(elsewhere) + "/token"), "a linked place", "credential file or folder");
            assertTrue(p.hidden(unknown.of(elsewhere) + "/token"));
            FilePolicy one = new FilePolicy(
                    new Workspace(project),
                    List.of(unknown.of(home.resolve(".ssh")), unknown.of(home.resolve(".jharness"))),
                    List.of(),
                    home);
            refused(() -> one.read(unknown.of(home) + "/.ssh/id_x"), "a hidden folder itself", "credential file");
            refused(() -> one.read(unknown.of(home) + "/.jharness/secrets"), "JHarness's itself", "own folder");
            assertEquals(
                    unknown.of(home) + "/notes.txt",
                    p.read(unknown.of(home) + "/notes.txt").display());
            assertFalse(p.hidden(unknown.of(home) + "/notes.txt"));
            for (Path x : List.of(unknown.of(home), unknown.of(home.getParent()))) {
                assertTrue(
                        p.jharnessFolder(x, true).isPresent()
                                && p.credential(x, true).isPresent(),
                        "holds " + x);
            }
        }
    }

    /** Names the system reserves at the top of the disk start no path here, whatever they lead to. */
    @Test
    @EnabledOnOs(OS.MAC)
    void aPathThatStartsWithAReservedNameIsRefused() throws Exception {
        second.close();
        Files.createDirectories(home.resolve("project/links"));
        FilePolicy whole = new FilePolicy(new Workspace(Path.of("/")), List.of(), List.of(), home);
        FilePolicy inHome = new FilePolicy(new Workspace(home), List.of(), List.of(), home);
        int n = 0;
        for (Path alias : OtherNames.of(home)) {
            for (String x : List.of("", "/.aws", "/.aws/credentials", "/.aws/new", "/.netrc", "/notes.txt")) {
                String at = alias + x;
                for (FilePolicy p : List.of(whole, inHome)) {
                    assertThrows(Workspace.PathException.class, () -> p.read(at), "read " + at);
                    assertThrows(Workspace.PathException.class, () -> p.write(at), "write " + at);
                    assertThrows(Workspace.PathException.class, () -> p.stage(at), "stage " + at);
                    assertThrows(Workspace.PathException.class, () -> p.delete(at), "delete " + at);
                    assertThrows(Workspace.PathException.class, () -> p.read("/usr/.." + at), "read /usr/.." + at);
                    assertTrue(p.hidden(at), "hidden " + at);
                    assertThrows(
                            Workspace.PathException.class, () -> p.jharnessFolder(Path.of(at), true), "compared " + at);
                }
            }
            Path link = Files.createSymbolicLink(home.resolve("project/links/l" + n++), alias);
            for (FilePolicy p : List.of(whole, inHome)) {
                assertThrows(Workspace.PathException.class, () -> p.read(link + "/notes.txt"), alias + "");
                assertThrows(Workspace.PathException.class, () -> p.write(link + "/new"), alias + "");
            }
            assertThrows(RuntimeException.class, () -> new Workspace(alias), alias + "");
            assertThrows(
                    RuntimeException.class,
                    () -> new FilePolicy(new Workspace(project), List.of(alias), List.of(), home),
                    alias + "");
            assertThrows(
                    RuntimeException.class,
                    () -> new FilePolicy(new Workspace(project), List.of(), List.of(), alias),
                    alias + "");
        }
    }

    /** A file this process has open has a path by its number, which on macOS doesn't lead to the file's own. */
    @Test
    @EnabledOnOs(OS.MAC)
    void anOpenFilesNumberIsNoPath() throws Exception {
        second.close();
        FilePolicy p = new FilePolicy(new Workspace(Path.of("/")), List.of(), List.of(), home);
        try (var _ = Files.newByteChannel(home.resolve(".jharness/secrets"))) {
            int seen = 0;
            for (int i = 0; i < 4096; i++) {
                for (String at : List.of("/dev/fd/" + i, "/DEV/fd/" + i, "dev/fd/" + i)) {
                    if (Files.exists(Path.of("/").resolve(at))) {
                        seen++;
                        assertThrows(Workspace.PathException.class, () -> p.read(at), at);
                        assertTrue(p.hidden(at), at);
                    }
                }
            }
            assertTrue(seen > 0, "nothing open");
        }
    }
}
