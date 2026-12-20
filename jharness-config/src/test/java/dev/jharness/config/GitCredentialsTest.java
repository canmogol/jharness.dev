package dev.jharness.config;

import static org.junit.jupiter.api.Assertions.*;

import java.net.URI;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** Spec 134 (D-169): {@code git.credentials} keys and the most specific match for a remote's URL. */
class GitCredentialsTest {

    private static GitCredentials.Target t(String url) {
        return GitCredentials.Target.of(URI.create(url));
    }

    private static Map<GitCredentials.Key, String> keys(String... k) {
        Map<GitCredentials.Key, String> m = new LinkedHashMap<>();
        for (String s : k) {
            m.put(GitCredentials.Key.parse(s), s);
        }
        return m;
    }

    private static String best(Map<GitCredentials.Key, String> m, String url) {
        var e = GitCredentials.best(m, t(url));
        return e == null ? null : e.getValue();
    }

    /** AC-01: the three forms, canonical: host and owner in lower case, the repository as written. */
    @Test
    void keysParseStrictly() {
        assertEquals(new GitCredentials.Key("github.com", null, null), GitCredentials.Key.parse("GitHub.com"));
        assertEquals(
                new GitCredentials.Key("github.com", "canmogol", null),
                GitCredentials.Key.parse("github.com/CanMogol"));
        assertEquals(
                new GitCredentials.Key("github.com", "acme", "menu.stream"),
                GitCredentials.Key.parse("github.com/acme/menu.stream"));
        assertEquals(
                "git.test:8443/a/X",
                GitCredentials.Key.parse("git.test:8443/a/X").text());
        assertEquals(3, GitCredentials.Key.parse("h.io/a/b").rank());
        Map<String, String> bad = Map.ofEntries(
                Map.entry("", "empty"),
                Map.entry("https://github.com", "scheme"),
                Map.entry("user@github.com", "user name"),
                Map.entry("github.com/", "trailing /"),
                Map.entry("github.com/acme/", "trailing /"),
                Map.entry("github.com/a/b/c", "at most three"),
                Map.entry("github.com//b", "isn't a valid owner"),
                Map.entry("github.com/a b", "isn't a valid owner"),
                Map.entry("github.com/%61", "isn't a valid owner"),
                Map.entry("github.com/../x", "isn't a valid owner"),
                Map.entry("github.com/a/..", "isn't a valid repository"),
                Map.entry("github.com/a/x.git", "leave out .git"),
                Map.entry("github.com/a/x?y", "isn't a valid repository"),
                Map.entry("git hub.com", "isn't a host"),
                Map.entry("-github.com", "isn't a host"));
        bad.forEach((key, why) -> {
            IllegalArgumentException e =
                    assertThrows(IllegalArgumentException.class, () -> GitCredentials.Key.parse(key), key);
            assertTrue(
                    e.getMessage().contains(why) && e.getMessage().contains("HOST/OWNER/REPO"),
                    key + ": " + e.getMessage());
        });
    }

    /** AC-02, AC-03: a repository's token is never used for another repository of the owner, or another owner's of the same name. */
    @Test
    void aRepositoryKeyMatchesOnlyThatRepository() {
        var m = keys("github.com/a/x");
        assertEquals("github.com/a/x", best(m, "https://github.com/a/x.git"));
        assertEquals("github.com/a/x", best(m, "https://github.com/a/x"));
        assertEquals("github.com/a/x", best(m, "https://github.com/a/x/"));
        assertEquals("github.com/a/x", best(m, "https://GitHub.com/A/x.git"), "host and owner ignore case");
        assertEquals("github.com/a/x", best(m, "https://github.com:443/a/x.git"), "443 is the default port");
        for (String other : List.of(
                "https://github.com/a/y.git",
                "https://github.com/b/x.git",
                "https://github.com/a/X.git",
                "https://github.com/a/x.github.io.git",
                "https://github.com/a/xx",
                "https://github.com/a/x/y.git",
                "https://github.com/a",
                "https://github.com.evil.test/a/x.git",
                "https://evil.test/github.com/a/x.git",
                "https://github.com:8443/a/x.git",
                "https://github.com/a/%78.git",
                "https://github.com/a/./x.git",
                "https://github.com/a/../a/x.git",
                "https://github.com//a/x.git",
                "https://gitlab.com/a/x.git")) {
            assertNull(best(m, other), other);
        }
    }

    /** AC-02: the most specific key wins; the host key stays the fallback, even for odd or encoded paths. */
    @Test
    void theMostSpecificKeyWins() {
        var m = keys("github.com", "github.com/a", "github.com/a/x", "gitlab.com/group");
        assertEquals("github.com/a/x", best(m, "https://github.com/a/x.git"));
        assertEquals("github.com/a", best(m, "https://github.com/a/y.git"));
        assertEquals("github.com/a", best(m, "https://github.com/A/y.git"));
        assertEquals("github.com", best(m, "https://github.com/b/x.git"));
        assertEquals("github.com", best(m, "https://github.com/a/%78.git"), "an encoded path matches host keys only");
        assertEquals("github.com", best(m, "https://github.com/repo.git"), "one segment is no owner");
        assertEquals(
                "gitlab.com/group",
                best(m, "https://gitlab.com/group/sub/repo.git"),
                "an owner key covers nested paths");
        assertNull(best(m, "https://gitlab.com/other/repo.git"));
        assertEquals(
                List.of("github.com/a/x", "github.com/a", "github.com"),
                t("https://github.com/a/x.git").keys());
        assertEquals(
                List.of("git.test:8443"), t("https://git.test:8443/repo.git").keys());
        assertEquals("gitlab.com/g", t("https://gitlab.com/g/s/r.git").text());
    }

    /** AC-03: a URL with a user name or password, or that isn't https, has no target. */
    @Test
    void userInfoAndOtherSchemesHaveNoTarget() {
        for (String url : List.of(
                "https://u:p@github.com/a/x.git",
                "https://u@github.com/a/x.git",
                "http://github.com/a/x.git",
                "ssh://git@github.com/a/x.git")) {
            assertThrows(IllegalArgumentException.class, () -> t(url), url);
        }
    }
}
