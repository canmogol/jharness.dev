package dev.jharness.net.forge;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;
import org.junit.jupiter.api.Test;

/** Spec 172, AC-06: remote URLs in git's three shapes, taken apart for finding the repository. */
class GitRemoteTest {

    @Test
    void httpsRemotes() {
        GitRemote r = GitRemote.parse("https://GitHub.com/acme/menu.stream.git");
        assertEquals(new GitRemote("https", "github.com", -1, List.of("acme", "menu.stream")), r);
        assertEquals("github.com", r.webHost());
        assertEquals(
                List.of("acme", "menu.stream"),
                GitRemote.parse("https://github.com/acme/menu.stream/").path());
        assertEquals(
                List.of("acme", "menu.stream"),
                GitRemote.parse("  https://github.com//acme/menu.stream  ").path());
        GitRemote port = GitRemote.parse("https://git.acme.corp:8443/g/p.git");
        assertEquals(8443, port.port());
        assertEquals(
                "git.acme.corp:8443", port.webHost(), "an https port is the web server's, so it is part of the host");
        assertEquals(
                "git.acme.corp",
                GitRemote.parse("https://git.acme.corp:443/g/p").webHost(),
                "443 is the default");
        assertEquals(
                List.of("group", "sub", "deeper", "project"),
                GitRemote.parse("https://gitlab.com/group/sub/deeper/project.git")
                        .path());
    }

    @Test
    void sshRemotes() {
        GitRemote r = GitRemote.parse("ssh://git@gitlab.example.org:2222/group/sub/project.git");
        assertEquals("ssh", r.scheme());
        assertEquals(2222, r.port());
        assertEquals("gitlab.example.org", r.webHost(), "an ssh port is the ssh server's, not the web server's");
        assertEquals(List.of("group", "sub", "project"), r.path());
        assertEquals(
                List.of("PROJ", "repo"),
                GitRemote.parse("ssh://git@bitbucket.acme.corp:7999/PROJ/repo.git")
                        .path());
        assertEquals("github.com", GitRemote.parse("ssh://github.com/a/b").host());
        assertEquals("ssh://gitlab.example.org:2222/group/sub/project", r.toString(), "shown without the user");
    }

    @Test
    void scpLikeRemotes() {
        GitRemote r = GitRemote.parse("git@github.com:acme/menu.stream.git");
        assertEquals(new GitRemote("ssh", "github.com", -1, List.of("acme", "menu.stream")), r);
        assertEquals(List.of("g", "s", "p"), GitRemote.parse("gitlab.com:g/s/p").path(), "no user");
        assertEquals(
                List.of("srv", "repo"),
                GitRemote.parse("git@host.example:/srv/repo.git").path(),
                "an absolute path");
        assertEquals(
                "host.example", GitRemote.parse("deploy.bot@host.example:a/b").host());
    }

    @Test
    void refusedRemotes() {
        for (String bad : List.of(
                "",
                " ",
                "http://github.com/a/b",
                "git://github.com/a/b",
                "file:///srv/a/b",
                "ext::sh -c x",
                "/srv/repo.git",
                "../repo",
                "https://u:secret-pw@github.com/a/b",
                "https://tok@github.com/a/b",
                "ssh://u:secret-pw@github.com/a/b",
                "https://github.com",
                "https://github.com/",
                "https://github.com/a/b?x=1",
                "https://github.com/a/b#f",
                "https://github.com/a/%2e%2e/b",
                "https://github.com/a/../b",
                "https://github.com/a/./b",
                "git@github.com:",
                "bad user@github.com:a/b",
                "git@-bad.host:a/b",
                "https://under_score.host/a/b",
                "https://github.com/a/b c",
                "https://github.com/a/\u0000b",
                "https://github.com/" + "a/".repeat(1100) + "b")) {
            IllegalArgumentException e = assertThrows(IllegalArgumentException.class, () -> GitRemote.parse(bad), bad);
            assertFalse(e.getMessage().contains("secret-pw"), e.getMessage());
        }
        assertThrows(IllegalArgumentException.class, () -> GitRemote.parse(null));
        assertTrue(assertThrows(IllegalArgumentException.class, () -> GitRemote.parse("https://u:pw@github.com/a/b"))
                .getMessage()
                .contains("user name or password"));
        assertTrue(assertThrows(IllegalArgumentException.class, () -> GitRemote.parse("http://github.com/a/b"))
                .getMessage()
                .contains("https://, ssh:// or USER@HOST:PATH"));
    }

    @Test
    void anAdversarialHostIsRefusedQuickly() {
        // SpotBugs REDOS on the host pattern: labels of digits and dashes that never end well must not backtrack for
        // long.
        String host = "a" + "-a".repeat(1000) + "-";
        long start = System.nanoTime();
        assertThrows(IllegalArgumentException.class, () -> GitRemote.parse("https://" + host + "/a/b"));
        assertThrows(IllegalArgumentException.class, () -> GitRemote.parse("https://" + "a.".repeat(1000) + "-/a/b"));
        assertTrue(System.nanoTime() - start < 1_000_000_000L, "parsing took over a second");
        assertEquals(
                "a-b.example.org",
                GitRemote.parse("https://A-B.example.org/a/b").host());
        assertEquals(
                "x".repeat(64) + ".org",
                GitRemote.parse("https://" + "x".repeat(64) + ".org/a/b").host());
    }
}
