package dev.jharness.net.forge;

import static org.junit.jupiter.api.Assertions.*;

import java.net.URI;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Test;

import dev.jharness.config.GitCredentials;
import dev.jharness.config.GitSettings;

/** Spec 172, AC-01, AC-06, AC-07: which adapter serves a remote, the repository it names, and where its API is. */
class ForgesTest {

    private static Forges.Found find(Forges f, String url) {
        return f.find(GitRemote.parse(url));
    }

    @Test
    void builtInHosts() {
        Forges f = Forges.builtIn();
        Forges.Found gh = find(f, "git@github.com:acme/menu.stream.git");
        assertSame(GitHubForge.INSTANCE, gh.forge());
        assertEquals(new ForgeRepo("github.com", List.of("acme", "menu.stream")), gh.repo());
        assertEquals(URI.create("https://api.github.com"), gh.forge().api(gh.repo()));
        Forges.Found gl = find(f, "https://gitlab.com/group/sub/project.git");
        assertSame(GitLabForge.INSTANCE, gl.forge());
        assertEquals("group/sub/project", gl.repo().fullName());
        assertEquals("group/sub", gl.repo().namespace());
        assertEquals("project", gl.repo().name());
        assertEquals(URI.create("https://gitlab.com/api/v4"), gl.forge().api(gl.repo()));
        Forges.Found cb = find(f, "ssh://git@codeberg.org/forgejo/forgejo.git");
        assertSame(GiteaForge.FORGEJO, cb.forge());
        assertEquals(URI.create("https://codeberg.org/api/v1"), cb.forge().api(cb.repo()));
    }

    /** AC-07: a self-hosted host is unknown until the user names it; then its API is on that host, with the https port. */
    @Test
    void selfHostedHostsAreNamedByTheUser() {
        IllegalArgumentException e = assertThrows(IllegalArgumentException.class, () -> find(Forges.builtIn(), "https://ghe.acme.corp/o/r.git"));
        assertTrue(e.getMessage().contains("https://github.com/OWNER/REPO") && e.getMessage().contains("\"git\": {\"hosts\": {\"ghe.acme.corp\": \"KIND\"}}")
                && e.getMessage().contains("github, gitlab, gitea, forgejo") && e.getMessage().contains("GitHub Enterprise Server is github"),
                e.getMessage());
        Forges f = Forges.of(Map.of("ghe.acme.corp", "github", "git.acme.corp:8443", "gitlab", "code.acme.corp", "gitea", "forge.acme.corp", "forgejo"));
        Forges.Found ghe = find(f, "git@ghe.acme.corp:o/r.git");
        assertSame(GitHubForge.INSTANCE, ghe.forge());
        assertEquals(URI.create("https://ghe.acme.corp/api/v3"), ghe.forge().api(ghe.repo()));
        Forges.Found gl = find(f, "https://git.acme.corp:8443/g/s/p");
        assertEquals("git.acme.corp:8443", gl.repo().host());
        assertEquals(URI.create("https://git.acme.corp:8443/api/v4"), gl.forge().api(gl.repo()));
        assertThrows(IllegalArgumentException.class, () -> find(f, "ssh://git@git.acme.corp:2222/g/p"),
                "the entry is for the web server on 8443; an ssh remote's host has no port");
        assertSame(GiteaForge.GITEA, find(f, "https://code.acme.corp/o/r").forge());
        assertEquals(URI.create("https://code.acme.corp/api/v1"), find(f, "https://code.acme.corp/o/r").forge().api(find(f, "https://code.acme.corp/o/r").repo()));
        assertSame(GiteaForge.FORGEJO, find(f, "https://forge.acme.corp/o/r").forge());
        assertSame(GitHubForge.INSTANCE, f.forHost("github.com"), "built-ins stay");
        assertNull(f.forHost("other.acme.corp"));
    }

    @Test
    void builtInHostsKeepTheirKind() {
        IllegalArgumentException e = assertThrows(IllegalArgumentException.class, () -> Forges.of(Map.of("github.com", "gitlab")));
        assertTrue(e.getMessage().contains("github.com is github already"), e.getMessage());
        assertSame(GitHubForge.INSTANCE, Forges.of(Map.of("github.com", "github")).forHost("github.com"), "naming it as itself is fine");
        assertThrows(IllegalArgumentException.class, () -> Forges.of(Map.of("x.test", "bitbucket")));
    }

    /** Every kind the settings accept has an adapter, and every adapter's kind is accepted. */
    @Test
    void everyKindHasAnAdapter() {
        assertEquals(GitSettings.KINDS, Forges.ADAPTERS.stream().map(Forge::kind).toList());
        for (String k : GitSettings.KINDS) {
            assertEquals(k, Forges.kind(k).kind());
        }
    }

    /** AC-06: each adapter's own path rules. */
    @Test
    void pathsPerAdapter() {
        Forges f = Forges.builtIn();
        for (String bad : List.of("https://github.com/a/b/c", "https://github.com/a", "git@github.com:a/b/c.git", "https://github.com/a~b/c")) {
            IllegalArgumentException e = assertThrows(IllegalArgumentException.class, () -> find(f, bad), bad);
            assertTrue(e.getMessage().contains("pull requests need a https://github.com/OWNER/REPO remote"), e.getMessage());
        }
        assertEquals(List.of("g", "p"), find(f, "https://gitlab.com/g/p").repo().path());
        String deep = "https://gitlab.com/" + "g/".repeat(GitLabForge.MAX_DEPTH - 1) + "p";
        assertEquals(GitLabForge.MAX_DEPTH, find(f, deep).repo().path().size());
        for (String bad : List.of("https://gitlab.com/g", "https://gitlab.com/g/-/p", "https://gitlab.com/g/p.", "https://gitlab.com/-g/p",
                "https://gitlab.com/" + "g/".repeat(GitLabForge.MAX_DEPTH) + "p")) {
            IllegalArgumentException e = assertThrows(IllegalArgumentException.class, () -> find(f, bad), bad);
            assertTrue(e.getMessage().contains("GROUP/PROJECT") && e.getMessage().contains("GROUP/SUBGROUP/PROJECT"), e.getMessage());
        }
        assertThrows(IllegalArgumentException.class, () -> find(f, "https://codeberg.org/a/b/c"));
    }

    /** AC-07: the token's key is always the git host's; a subgroup's project matches the group and host keys, never a sibling's. */
    @Test
    void tokenTargetsAreTheGitHosts() {
        assertEquals(new GitCredentials.Target("github.com", "a", "b"), new ForgeRepo("github.com", List.of("a", "b")).target());
        GitCredentials.Target deep = new ForgeRepo("gitlab.com", List.of("g", "s", "p")).target();
        assertEquals(new GitCredentials.Target("gitlab.com", "g", null), deep);
        assertEquals(List.of("gitlab.com/g", "gitlab.com"), deep.keys());
        assertFalse(GitCredentials.Key.parse("gitlab.com/g/s").matches(deep), "g/s is a project key; it doesn't cover g/s/p");
        assertTrue(GitCredentials.Key.parse("gitlab.com/g").matches(deep));
        assertThrows(IllegalArgumentException.class, () -> new ForgeRepo("x.test", List.of("only")));
    }
}
