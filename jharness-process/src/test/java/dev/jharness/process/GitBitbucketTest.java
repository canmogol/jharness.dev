package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.config.GitCredentials;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.net.forge.BitbucketCloudForge;
import dev.jharness.net.forge.BitbucketDataCenterForge;
import dev.jharness.net.forge.Forges;
import dev.jharness.security.Workspace;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 173, AC-01 to AC-04, AC-06, AC-07: Bitbucket remotes in {@code pr}, their tokens by the git host's keys, the header
 * git sends them with, and the hints for a push that wants one.
 */
class GitBitbucketTest {

    @TempDir
    Path tmp;

    Path ws;
    Executable exe;
    static final String PR = "{\"op\":\"pr\",\"title\":\"Move the docs\",\"base\":\"main\"}";
    static final Forges HOSTS = Forges.of(Map.of("bitbucket.acme.corp", "bitbucket-datacenter"));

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
        sh(exe.path().toString(), "remote", "add", "origin", "https://bitbucket.org/acme/menu.git");
    }

    private GitOperations git(Map<String, String> tokens, Forges forges) {
        return new GitOperations(
                new ProcessRunner(new EventBus("s-bb"), () -> Origin.main(1), 30_000, TestSandboxes.in(ws)),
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

    private static String basic(String user, String token) {
        return "Basic " + Base64.getEncoder().encodeToString((user + ":" + token).getBytes(StandardCharsets.UTF_8));
    }

    /** AC-01, AC-02: bitbucket.org is built in, from https, ssh and scp-like remotes; drafts are allowed. */
    @Test
    void bitbucketCloud() throws Exception {
        GitOperations g =
                git(Map.of("bitbucket.org/acme", "tok-acme", "api.bitbucket.org", "tok-api"), Forges.builtIn());
        for (String url : List.of(
                "https://bitbucket.org/acme/menu.git",
                "git@bitbucket.org:acme/menu.git",
                "ssh://git@bitbucket.org/acme/menu.git")) {
            remote(url);
            GitOperations.PullRequest p = g.pullRequest(req(PR.replace("}", ",\"draft\":true}")), x -> false);
            assertSame(BitbucketCloudForge.INSTANCE, p.forge(), url);
            assertEquals("bitbucket.org", p.where().host());
            assertEquals("tok-acme", g.token(p), url);
            assertEquals("the token in the secret (git.credentials key \"bitbucket.org/acme\")", g.tokenSource(p));
            assertEquals(
                    "Bitbucket Cloud pull request on acme/menu: work → main (draft): Move the docs",
                    g.summary(req(PR.replace("}", ",\"draft\":true}")), x -> false, null));
        }
        GitOperations apiOnly = git(Map.of("api.bitbucket.org", "tok-api"), Forges.builtIn());
        OperationException e = assertThrows(
                OperationException.class,
                () -> apiOnly.pullRequest(req(PR), x -> false),
                "the API host's key doesn't count");
        assertTrue(
                e.getMessage()
                                .startsWith(
                                        "opening a pull request on acme/menu needs a Bitbucket Cloud token, and none is mapped for"
                                                + " bitbucket.org/acme/menu.")
                        && e.getMessage().contains("\"bitbucket.org/acme/menu\": \"BITBUCKET_TOKEN\"")
                        && e.getMessage().contains("write:pullrequest:bitbucket")
                        && e.getMessage().contains("restart JHarness"),
                e.getMessage());
        assertFalse(e.getMessage().contains("tok-"), e.getMessage());
        assertEquals(
                new GitOperations.Unmapped("pull request", "Bitbucket Cloud", "bitbucket.org/acme/menu"),
                GitOperations.unmapped(e.getMessage()),
                "a product name with a space");
    }

    /** AC-01, AC-03: a Data Center host named in git.hosts, from /scm/ and port 7999 remotes, keyed by project and repository. */
    @Test
    void bitbucketDataCenter() throws Exception {
        GitOperations g =
                git(Map.of("bitbucket.acme.corp/plat/api", "tok-repo", "bitbucket.acme.corp", "tok-host"), HOSTS);
        for (String url : List.of(
                "https://bitbucket.acme.corp/scm/PLAT/api.git",
                "ssh://git@bitbucket.acme.corp:7999/PLAT/api.git",
                "git@bitbucket.acme.corp:PLAT/api.git")) {
            remote(url);
            GitOperations.PullRequest p = g.pullRequest(req(PR), x -> false);
            assertSame(BitbucketDataCenterForge.INSTANCE, p.forge(), url);
            assertEquals("PLAT", p.owner());
            assertEquals("api", p.repo());
            assertEquals("tok-repo", g.token(p), url + ": the project and repository key, never scm");
            assertEquals(
                    "Bitbucket Data Center pull request on bitbucket.acme.corp/PLAT/api: work → main: Move the docs",
                    g.summary(req(PR), x -> false, null));
        }
        remote("https://bitbucket.acme.corp/scm/OTHER/web.git");
        assertEquals("tok-host", g.token(g.pullRequest(req(PR), x -> false)));
        GitOperations unnamed = git(Map.of("bitbucket.acme.corp", "tok-host"), Forges.builtIn());
        OperationException e = assertThrows(OperationException.class, () -> unnamed.pullRequest(req(PR), x -> false));
        assertTrue(
                e.getMessage().contains("\"hosts\": {\"bitbucket.acme.corp\": \"KIND\"}")
                        && e.getMessage().contains("bitbucket-datacenter"),
                e.getMessage());
        remote("https://bitbucket.acme.corp/bitbucket/scm/PLAT/api.git");
        e = assertThrows(OperationException.class, () -> g.pullRequest(req(PR), x -> false));
        assertTrue(e.getMessage().contains("isn't supported"), e.getMessage());
    }

    /** AC-07: git over https gets the token with the header its host takes, keyed like the host's pull requests. */
    @Test
    void gitSendsTheHostsHeader() {
        GitOperations g = git(
                Map.of("bitbucket.org", "tok-cloud", "bitbucket.acme.corp/plat/api", "tok-dc", "github.com", "tok-gh"),
                HOSTS);
        ChildSandbox.ProxyRoute route = new ChildSandbox.ProxyRoute(3128, null, "u", "p");
        assertEquals(
                List.of(Map.entry(
                        "http.https://bitbucket.org/acme/menu.git.extraHeader",
                        "Authorization: " + basic("x-token-auth", "tok-cloud"))),
                headers(g.networkConfig(route, "https://bitbucket.org/acme/menu.git")));
        assertEquals(
                List.of(Map.entry(
                        "http.https://bitbucket.acme.corp/scm/PLAT/api.git.extraHeader",
                        "Authorization: Bearer tok-dc")),
                headers(g.networkConfig(route, "https://bitbucket.acme.corp/scm/PLAT/api.git")),
                "/scm/PLAT/api is PLAT/api's key");
        assertTrue(
                headers(g.networkConfig(route, "https://bitbucket.acme.corp/scm/PLAT/web.git"))
                        .isEmpty(),
                "no key covers PLAT/web");
        assertEquals(
                List.of(Map.entry(
                        "http.https://github.com/a/b.git.extraHeader",
                        "Authorization: " + basic("x-access-token", "tok-gh"))),
                headers(g.networkConfig(route, "https://github.com/a/b.git")),
                "GitHub as before");
        GitOperations unnamed = git(Map.of("bitbucket.acme.corp", "tok-dc"), Forges.builtIn());
        assertEquals(
                List.of(Map.entry(
                        "http.https://bitbucket.acme.corp/scm/PLAT/api.git.extraHeader",
                        "Authorization: " + basic("x-access-token", "tok-dc"))),
                headers(unnamed.networkConfig(route, "https://bitbucket.acme.corp/scm/PLAT/api.git")),
                "an unnamed host is a plain git host");
        assertEquals(
                "bitbucket.acme.corp/scm",
                unnamed.gitTarget("https://bitbucket.acme.corp/scm/PLAT/api.git")
                        .text());
        assertEquals(
                "bitbucket.acme.corp/PLAT/api",
                g.gitTarget("https://bitbucket.acme.corp/scm/PLAT/api.git").text());
        assertEquals(
                "bitbucket.acme.corp",
                g.gitTarget("https://bitbucket.acme.corp/x").text(),
                "a path the adapter doesn't take: the URL's own");
    }

    /**
     * Review R1: a Data Center personal repository ({@code ~USER}) gets the keys its messages suggest, and those keys parse,
     * for its pull requests and for git alike.
     */
    @Test
    void personalRepositoriesHaveKeysThatWork() throws Exception {
        remote("https://bitbucket.acme.corp/scm/~jane/notes.git");
        OperationException e = assertThrows(
                OperationException.class, () -> git(Map.of(), HOSTS).pullRequest(req(PR), x -> false));
        assertTrue(
                e.getMessage().contains("\"bitbucket.acme.corp/~jane/notes\": \"BITBUCKET_TOKEN\"")
                        && e.getMessage().contains("\"bitbucket.acme.corp/~jane\""),
                e.getMessage());
        for (String key :
                List.of("bitbucket.acme.corp/~jane/notes", "bitbucket.acme.corp/~jane", "bitbucket.acme.corp/~Jane")) {
            dev.jharness.config.GitCredentials.Key.parse(key); // the suggested keys parse
            GitOperations g = git(Map.of(key, "tok-jane", "bitbucket.acme.corp/~bob", "tok-bob"), HOSTS);
            assertEquals("tok-jane", g.token(g.pullRequest(req(PR), x -> false)), key);
            assertEquals("tok-jane", g.tokenFor("https://bitbucket.acme.corp/scm/~jane/notes.git"), key + ": git too");
            assertEquals(
                    List.of(Map.entry(
                            "http.https://bitbucket.acme.corp/scm/~jane/notes.git.extraHeader",
                            "Authorization: Bearer tok-jane")),
                    headers(g.networkConfig(
                            new ChildSandbox.ProxyRoute(3128, null, "u", "p"),
                            "https://bitbucket.acme.corp/scm/~jane/notes.git")));
        }
        assertEquals(
                "bitbucket.acme.corp/~jane/notes",
                git(Map.of(), HOSTS)
                        .gitTarget("https://bitbucket.acme.corp/scm/~jane/notes.git")
                        .text());
        assertNull(
                git(Map.of("bitbucket.acme.corp/~bob", "tok-bob"), HOSTS)
                        .tokenFor("https://bitbucket.acme.corp/scm/~jane/notes.git"),
                "another user's key never covers it");
    }

    /**
     * Review R2: spec 134's rule holds on every adapter's host: a URL whose own path isn't plain names (a leading {@code //},
     * a segment over 100 characters) matches host keys only; only Data Center's leading {@code ~USER} owner is read further.
     */
    @Test
    void pathsThatArentPlainMatchHostKeysOnly() {
        Forges all = Forges.of(Map.of(
                "bitbucket.acme.corp", "bitbucket-datacenter", "ghe.acme.corp", "github", "code.acme.corp", "gitea"));
        GitOperations g = git(Map.of(), all);
        String longName = "a".repeat(101);
        for (String url : List.of(
                "https://github.com//acme/x.git",
                "https://ghe.acme.corp//acme/x.git",
                "https://code.acme.corp//acme/x.git",
                "https://codeberg.org//acme/x.git",
                "https://gitlab.com//group/sub/proj.git",
                "https://bitbucket.org//acme/x.git",
                "https://gitlab.com/group/" + longName,
                "https://gitlab.com/" + longName + "/p",
                "https://bitbucket.org/acme/" + longName,
                "https://code.acme.corp/acme/" + longName,
                "https://bitbucket.acme.corp//scm/~jane/notes.git",
                "https://bitbucket.acme.corp/scm/~jane/" + longName)) {
            GitCredentials.Target t = g.gitTarget(url);
            assertNull(t.owner(), url + " -> " + t.text());
            assertEquals(GitCredentials.Target.of(java.net.URI.create(url)), t, url + ": as spec 134 reads it");
        }
        assertEquals(
                "bitbucket.acme.corp/~jane/notes",
                g.gitTarget("https://bitbucket.acme.corp/scm/~jane/notes.git").text());
        assertEquals(
                "bitbucket.acme.corp/PLAT/api",
                g.gitTarget("https://bitbucket.acme.corp/scm/PLAT/api.git").text());
        assertEquals(
                "github.com/acme/x",
                g.gitTarget("https://github.com/acme/x.git").text());
        GitOperations owner = git(Map.of("github.com/acme", "tok-acme", "gitlab.com/group", "tok-group"), all);
        assertNull(owner.tokenFor("https://github.com//acme/x.git"), "an owner key never covers a // path");
        assertNull(owner.tokenFor("https://gitlab.com//group/sub/proj.git"));
        assertNull(owner.tokenFor("https://gitlab.com/group/" + longName));
    }

    /** AC-04: a push to a Bitbucket host that wants a token says what Bitbucket's token needs, not GitHub's. */
    @Test
    void pushHintsNameTheProduct() throws Exception {
        remote("https://bitbucket.acme.corp/scm/PLAT/api.git");
        ProcessResult failed = new ProcessResult(
                128,
                "fatal: could not read Username for 'https://bitbucket.acme.corp'",
                false,
                "fatal: could not read Username for 'https://bitbucket.acme.corp'",
                false,
                false,
                5);
        ObjectNode push = req("{\"op\":\"push\",\"ref\":\"work\"}");
        GitOperations.CredentialHint h = git(Map.of(), HOSTS).credentialHint(push, failed);
        assertEquals("bitbucket.acme.corp/PLAT/api", h.target());
        assertTrue(
                h.message().startsWith("git push to bitbucket.acme.corp/PLAT/api needs a Bitbucket Data Center token")
                        && h.message().contains("Repository write permission")
                        && !h.message().contains("GitHub"),
                h.message());
        h = git(Map.of("bitbucket.acme.corp", "tok-dc-secret"), HOSTS).credentialHint(push, failed);
        assertTrue(
                h.refused()
                        && h.message().contains("Repository write permission")
                        && h.notice().contains("Repository write permission"),
                h.message());
        assertFalse((h.message() + h.notice()).contains("tok-dc-secret"));
    }

    private static List<Map.Entry<String, String>> headers(List<Map.Entry<String, String>> config) {
        return config.stream().filter(e -> e.getKey().endsWith(".extraHeader")).toList();
    }
}
