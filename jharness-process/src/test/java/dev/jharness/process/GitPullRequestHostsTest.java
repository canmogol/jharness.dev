package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.net.forge.Forges;
import dev.jharness.net.forge.GitHubForge;
import dev.jharness.net.forge.GitLabForge;
import dev.jharness.net.forge.GiteaForge;
import dev.jharness.security.Workspace;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 172, AC-01 to AC-03, AC-06 to AC-08: a pull request's remote on every supported host, its token and its checks. */
class GitPullRequestHostsTest {

    @TempDir
    Path tmp;

    Path ws;
    Executable exe;
    static final String PR = "{\"op\":\"pr\",\"title\":\"Move the docs\",\"base\":\"main\"}";
    static final Forges HOSTS =
            Forges.of(Map.of("ghe.acme.corp", "github", "git.acme.corp", "gitlab", "code.acme.corp", "gitea"));

    private void sh(String... cmd) throws Exception {
        Process p = new ProcessBuilder(cmd)
                .directory(ws.toFile())
                .redirectErrorStream(true)
                .start();
        String out = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        assertEquals(0, p.waitFor(), out);
    }

    @BeforeEach
    void setUp() throws Exception {
        ws = Files.createDirectories(tmp.resolve("repo"));
        exe = Executables.resolve("git", ws).orElseThrow();
        sh(exe.path().toString(), "init", "-q", "-b", "main");
        sh(exe.path().toString(), "config", "user.email", "test@example.invalid");
        sh(exe.path().toString(), "config", "user.name", "Test");
        Files.writeString(ws.resolve("A.java"), "class A {}\n");
        sh(exe.path().toString(), "add", "A.java");
        sh(exe.path().toString(), "commit", "-q", "-m", "first");
        sh(exe.path().toString(), "switch", "-q", "-c", "work");
        sh(exe.path().toString(), "remote", "add", "origin", "https://github.com/a/b.git");
    }

    private GitOperations git(Map<String, String> tokens, Forges forges) {
        return new GitOperations(
                new ProcessRunner(new EventBus("s-pr"), () -> Origin.main(1), 30_000, TestSandboxes.in(ws)),
                exe,
                new Workspace(ws),
                Duration.ofSeconds(30),
                Duration.ofMinutes(10),
                false,
                tokens,
                List.of(),
                Map.of(),
                forges);
    }

    private void remote(String url) throws Exception {
        sh(exe.path().toString(), "remote", "set-url", "origin", url);
    }

    private static ObjectNode req(String json) {
        return Json.parseObject(json);
    }

    /** AC-02, AC-06: GitLab, gitlab.com and self-managed, with subgroups, from https, ssh and scp-like remotes. */
    @Test
    void gitLabMergeRequests() throws Exception {
        GitOperations g = git(Map.of("gitlab.com/group", "tok-group", "git.acme.corp", "tok-acme"), HOSTS);
        for (String url : List.of(
                "https://gitlab.com/group/sub/project.git",
                "git@gitlab.com:group/sub/project.git",
                "ssh://git@gitlab.com:2222/group/sub/project.git")) {
            remote(url);
            GitOperations.PullRequest p = g.pullRequest(req(PR), any -> false);
            assertSame(GitLabForge.INSTANCE, p.forge(), url);
            assertEquals("group/sub", p.owner());
            assertEquals("project", p.repo());
            assertEquals("gitlab.com", p.where().host());
            assertEquals("tok-group", g.token(p), url);
            assertEquals("the token in the secret (git.credentials key \"gitlab.com/group\")", g.tokenSource(p));
            assertEquals(
                    "GitLab merge request on group/sub/project: work → main: Move the docs",
                    g.summary(req(PR), any -> false, null));
        }
        remote("git@git.acme.corp:platform/api.git");
        GitOperations.PullRequest p = g.pullRequest(req(PR.replace("}", ",\"draft\":true}")), any -> false);
        assertEquals("tok-acme", g.token(p));
        assertEquals(
                "GitLab merge request on git.acme.corp/platform/api: work → main (draft): Move the docs",
                g.summary(req(PR.replace("}", ",\"draft\":true}")), any -> false, null),
                "a self-hosted host is named in the prompt");
    }

    /** AC-01: GitHub Enterprise Server is github on a named host; github.com is unchanged. */
    @Test
    void gitHubEnterpriseServer() throws Exception {
        GitOperations g = git(Map.of("ghe.acme.corp/o", "tok-ghe", "github.com", "tok-gh"), HOSTS);
        remote("https://ghe.acme.corp/o/r.git");
        GitOperations.PullRequest p = g.pullRequest(req(PR), any -> false);
        assertSame(GitHubForge.INSTANCE, p.forge());
        assertEquals("tok-ghe", g.token(p));
        assertEquals(
                "GitHub pull request on ghe.acme.corp/o/r: work → main: Move the docs",
                g.summary(req(PR), any -> false, null));
        remote("git@github.com:a/b.git");
        p = g.pullRequest(req(PR), any -> false);
        assertEquals(
                new GitOperations.PullRequest("a", "b", "Move the docs", null, "main", "work", false),
                p,
                "an ssh github.com remote");
        assertEquals("tok-gh", g.githubToken(p));
        assertEquals("GitHub pull request on a/b: work → main: Move the docs", g.summary(req(PR), any -> false, null));
    }

    /** AC-03: Gitea refuses a draft before anything else, saying what to do instead. */
    @Test
    void giteaRefusesDraftsBeforeAsking() throws Exception {
        GitOperations g = git(Map.of("code.acme.corp", "tok-gitea"), HOSTS);
        remote("https://code.acme.corp/o/r");
        assertSame(GiteaForge.GITEA, g.pullRequest(req(PR), any -> false).forge());
        assertEquals(
                "Gitea pull request on code.acme.corp/o/r: work → main: Move the docs",
                g.summary(req(PR), any -> false, null));
        OperationException e = assertThrows(
                OperationException.class,
                () -> g.summary(req(PR.replace("}", ",\"draft\":true}")), any -> false, null));
        assertTrue(
                e.getMessage().contains("has no draft pull requests")
                        && e.getMessage().contains("WIP:"),
                e.getMessage());
    }

    /** AC-07: a token goes by its git host's key only: another host's, or the API host's, never counts. */
    @Test
    void tokensAreTheGitHosts() throws Exception {
        GitOperations g =
                git(Map.of("github.com", "tok-gh", "ghe.acme.corp", "tok-ghe", "api.github.com", "tok-api"), HOSTS);
        remote("https://git.acme.corp/g/p.git");
        OperationException e = assertThrows(OperationException.class, () -> g.pullRequest(req(PR), any -> false));
        assertTrue(
                e.getMessage()
                                .startsWith(
                                        "opening a merge request on g/p needs a GitLab token, and none is mapped for git.acme.corp/g/p.")
                        && e.getMessage().contains("\"git.acme.corp/g/p\": \"GIT_TOKEN\"")
                        && e.getMessage().contains("api scope")
                        && e.getMessage().contains("restart JHarness"),
                e.getMessage());
        assertFalse(e.getMessage().contains("tok-"), e.getMessage());
        assertEquals(
                new GitOperations.Unmapped("merge request", "GitLab", "git.acme.corp/g/p"),
                GitOperations.unmapped(e.getMessage()));
        assertNull(GitOperations.unmappedGithubTarget(e.getMessage()), "not GitHub's");
        assertNull(GitOperations.unmapped("something else"));
        remote("https://github.com/a/b");
        GitOperations.PullRequest p = g.pullRequest(req(PR), any -> false);
        assertEquals("tok-gh", g.token(p), "github.com's key, not api.github.com's");
        GitOperations noGh = git(Map.of("api.github.com", "tok-api", "ghe.acme.corp", "tok-ghe"), HOSTS);
        assertThrows(
                OperationException.class,
                () -> noGh.pullRequest(req(PR), any -> false),
                "a key for the API host doesn't cover github.com");
        remote("https://ghe.acme.corp:8443/a/b");
        assertThrows(
                OperationException.class,
                () -> g.pullRequest(req(PR), any -> false),
                "ghe.acme.corp:8443 isn't the named host ghe.acme.corp");
    }

    /** AC-06, AC-08: unknown hosts, local paths, http and passwords are refused; built-ins need no setting. */
    @Test
    void remotesThatAreRefused() throws Exception {
        GitOperations g = git(Map.of("gitlab.com", "tok"), Forges.builtIn());
        remote("https://git.acme.corp/g/p.git");
        OperationException e = assertThrows(OperationException.class, () -> g.pullRequest(req(PR), any -> false));
        assertTrue(
                e.getMessage()
                                .startsWith(
                                        "remote \"origin\" is https://git.acme.corp/g/p.git; pull requests need a https://github.com/OWNER/REPO")
                        && e.getMessage().contains("\"hosts\": {\"git.acme.corp\": \"KIND\"}"),
                e.getMessage());
        for (String bad : List.of(
                "http://gitlab.com/g/p.git",
                "/srv/git/p.git",
                "file:///srv/git/p.git",
                "ssh://u:pw-secret@gitlab.com/g/p.git")) {
            remote(bad);
            OperationException x =
                    assertThrows(OperationException.class, () -> g.pullRequest(req(PR), any -> false), bad);
            assertFalse(x.getMessage().contains("pw-secret"), x.getMessage());
        }
        remote("https://u:pw-secret@gitlab.com/g/p.git");
        OperationException x = assertThrows(OperationException.class, () -> g.pullRequest(req(PR), any -> false));
        assertTrue(
                x.getMessage().contains("user name or password")
                        && !x.getMessage().contains("pw-secret"),
                x.getMessage());
        remote("git@gitlab.com:g/p.git");
        assertEquals("tok", g.token(g.pullRequest(req(PR), any -> false)));
    }
}
