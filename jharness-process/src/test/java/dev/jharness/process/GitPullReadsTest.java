package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.net.forge.BitbucketDataCenterForge;
import dev.jharness.net.forge.Forges;
import dev.jharness.net.forge.GitHubForge;
import dev.jharness.net.forge.GitLabForge;
import dev.jharness.security.Operation;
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

/** Spec 200, AC-01, AC-02, AC-04, AC-07: {@code prList} and {@code prView}: fields, the repository, tokens, kind and offline mode. */
class GitPullReadsTest {

    @TempDir
    Path tmp;

    Path ws;
    Executable exe;
    static final Forges HOSTS = Forges.of(Map.of("git.acme.corp", "gitlab", "bb.acme.corp", "bitbucket-datacenter"));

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
        sh(exe.path().toString(), "remote", "add", "origin", "https://github.com/a/b.git");
    }

    private GitOperations git(boolean offline, Map<String, String> tokens) {
        return new GitOperations(
                new ProcessRunner(new EventBus("s-prr"), () -> Origin.main(1), 30_000, TestSandboxes.in(ws)),
                exe,
                new Workspace(ws),
                Duration.ofSeconds(30),
                Duration.ofMinutes(10),
                offline,
                tokens,
                List.of(),
                Map.of("github.com/a", "GH_A"),
                HOSTS);
    }

    private static ObjectNode req(String json) {
        return Json.parseObject(json);
    }

    @Test
    void readsAreGitReadsAndNotRunByGit() {
        for (String op : List.of("{\"op\":\"prList\"}", "{\"op\":\"prView\",\"number\":3}")) {
            assertEquals(Operation.Kind.GIT_READ, GitOperations.kind(req(op)), op);
            assertTrue(GitOperations.pullRead(req(op)));
            assertFalse(
                    GitOperations.NETWORK_OPS.contains(GitOperations.op(req(op))), "no git process reaches a remote");
            OperationException e = assertThrows(
                    OperationException.class, () -> git(false, Map.of()).run(req(op)));
            assertTrue(e.getMessage().contains("through the host's API"), e.getMessage());
        }
        assertTrue(GitOperations.operations().containsAll(List.of("prList", "prView")));
    }

    @Test
    void theRepositoryAndTokenAreThePullRequests() throws Exception {
        GitOperations g = git(false, Map.of("github.com/a", "tok-a"));
        GitOperations.PullTarget t = g.pullTarget(req("{\"op\":\"prList\"}"), x -> false);
        assertSame(GitHubForge.INSTANCE, t.forge());
        assertEquals("a/b", t.where().fullName());
        assertEquals(20, t.max());
        assertEquals("tok-a", g.token(t.where()));
        assertEquals("the token in GH_A (git.credentials key \"github.com/a\")", g.tokenSource(t.where()));
        assertEquals(
                "list open GitHub pull requests on a/b (up to 20)",
                g.summary(req("{\"op\":\"prList\"}"), x -> false, null));
        sh(exe.path().toString(), "remote", "set-url", "origin", "git@git.acme.corp:platform/api.git");
        t = g.pullTarget(req("{\"op\":\"prView\",\"number\":12}"), x -> false);
        assertSame(GitLabForge.INSTANCE, t.forge());
        assertEquals(12, t.number());
        assertNull(g.token(t.where()), "no key for git.acme.corp: the read goes without a token");
        assertEquals("no token", g.tokenSource(t.where()));
        assertEquals(
                "view GitLab merge request !12 on git.acme.corp/platform/api",
                g.summary(req("{\"op\":\"prView\",\"number\":12}"), x -> false, null));
        sh(exe.path().toString(), "remote", "set-url", "origin", "ssh://git@bb.acme.corp:7999/PLAT/api.git");
        assertSame(
                BitbucketDataCenterForge.INSTANCE,
                g.pullTarget(req("{\"op\":\"prList\",\"max\":50}"), x -> false).forge());
    }

    @Test
    void fieldsAreChecked() {
        GitOperations g = git(false, Map.of());
        for (String bad : List.of(
                "{\"op\":\"prList\",\"max\":0}",
                "{\"op\":\"prList\",\"max\":51}",
                "{\"op\":\"prList\",\"max\":\"5\"}",
                "{\"op\":\"prList\",\"max\":2.5}",
                "{\"op\":\"prList\",\"state\":\"closed\"}",
                "{\"op\":\"prView\"}",
                "{\"op\":\"prView\",\"number\":0}",
                "{\"op\":\"prView\",\"number\":\"7\"}",
                "{\"op\":\"prView\",\"number\":3,\"title\":\"x\"}",
                "{\"op\":\"prList\",\"remote\":\"-x\"}")) {
            assertThrows(OperationException.class, () -> g.pullTarget(req(bad), x -> false), bad);
        }
    }

    @Test
    void offlineRefusesReads() {
        GitOperations g = git(true, Map.of());
        OperationException e =
                assertThrows(OperationException.class, () -> g.pullTarget(req("{\"op\":\"prList\"}"), x -> false));
        assertEquals("offline mode: git prList needs the network", e.getMessage());
        assertThrows(
                OperationException.class, () -> g.summary(req("{\"op\":\"prView\",\"number\":1}"), x -> false, null));
    }

    @Test
    void aRemoteOnAnUnknownHostSaysHowToNameIt() throws Exception {
        sh(exe.path().toString(), "remote", "set-url", "origin", "https://code.example.com/a/b.git");
        OperationException e = assertThrows(
                OperationException.class,
                () -> git(false, Map.of()).pullTarget(req("{\"op\":\"prList\"}"), x -> false));
        assertTrue(e.getMessage().contains("\"git\": {\"hosts\""), e.getMessage());
    }
}
