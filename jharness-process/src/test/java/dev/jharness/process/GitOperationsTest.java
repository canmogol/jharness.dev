package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.events.Event;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.security.Operation;
import dev.jharness.security.Workspace;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class GitOperationsTest {

    @TempDir
    Path tmp;

    Path ws;
    GitOperations git;
    final List<Event> events = new ArrayList<>();

    /** Test setup only: git init and identity, outside ProcessRunner. */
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
        Executable exe = Executables.resolve("git", ws).orElseThrow();
        sh(exe.path().toString(), "init", "-q", "-b", "main");
        sh(exe.path().toString(), "config", "user.email", "test@example.invalid");
        sh(exe.path().toString(), "config", "user.name", "Test");
        EventBus bus = new EventBus("s-git");
        bus.subscribe(events::add);
        git = new GitOperations(
                new ProcessRunner(bus, () -> Origin.main(1), 30_000, TestSandboxes.in(ws)),
                exe,
                new Workspace(ws),
                Duration.ofSeconds(30));
    }

    private static com.fasterxml.jackson.databind.node.ObjectNode req(String json) {
        return Json.parseObject(json);
    }

    @Test
    void localWorkflow() throws Exception {
        Files.writeString(ws.resolve("A.java"), "class A {}\n");
        ProcessResult st = git.run(req("{\"op\":\"status\"}"));
        assertTrue(st.output().contains("?? A.java"), st.output());
        assertEquals(0, git.run(req("{\"op\":\"add\",\"paths\":[\"A.java\"]}")).exitCode());
        ProcessResult c = git.run(req("{\"op\":\"commit\",\"message\":\"--amend first\"}"));
        assertEquals(0, c.exitCode(), c.output());
        ProcessResult log = git.run(req("{\"op\":\"log\",\"oneline\":true,\"max\":5}"));
        assertTrue(log.output().contains("--amend first"), log.output());
        Files.writeString(ws.resolve("A.java"), "class A { int x; }\n");
        assertTrue(git.run(req("{\"op\":\"diff\",\"paths\":[\"A.java\"]}"))
                .output()
                .contains("+class A { int x; }"));
        assertTrue(git.run(req("{\"op\":\"show\",\"rev\":\"HEAD\",\"stat\":true}"))
                .output()
                .contains("A.java"));
        assertEquals(
                0, git.run(req("{\"op\":\"restore\",\"paths\":[\"A.java\"]}")).exitCode());
        assertEquals("class A {}\n", Files.readString(ws.resolve("A.java")));
        assertTrue(git.run(req("{\"op\":\"branch\"}")).output().contains("main"));
    }

    @Test
    void everyCallCarriesTheHardeningPrefix() {
        git.run(req("{\"op\":\"status\"}"));
        var args = events.getFirst().body().get("args");
        List<String> a = new ArrayList<>();
        args.forEach(n -> a.add(n.asText()));
        assertEquals(GitOperations.HARDENING, a.subList(0, GitOperations.HARDENING.size()));
        assertTrue(a.contains("protocol.allow=never"));
        // Spec 216: stats never shorten names to .../tail.
        assertTrue(git.args(req("{\"op\":\"diff\",\"stat\":true}")).contains("--stat=4096,4096"));
        assertTrue(git.args(req("{\"op\":\"show\",\"rev\":\"HEAD\",\"stat\":true}"))
                .contains("--stat=4096,4096"));
    }

    @Test
    void hooksAndFsmonitorDoNotRun() throws Exception {
        // Inside .git: the sandbox lets git write there, so a hook that ran would leave the marker.
        Path marker = ws.resolve(".git/ran");
        Path hook = ws.resolve(".git/hooks/pre-commit");
        Files.writeString(hook, "#!/bin/sh\ntouch " + marker + "\n");
        Files.setPosixFilePermissions(hook, PosixFilePermissions.fromString("rwx------"));
        Path mon = tmp.resolve("monitor.sh");
        Files.writeString(mon, "#!/bin/sh\ntouch " + marker + "\n");
        Files.setPosixFilePermissions(mon, PosixFilePermissions.fromString("rwx------"));
        sh(Executables.resolve("git", ws).orElseThrow().path().toString(), "config", "core.fsmonitor", mon.toString());
        Files.writeString(ws.resolve("B.txt"), "b");
        git.run(req("{\"op\":\"status\"}"));
        git.run(req("{\"op\":\"add\",\"paths\":[\"B.txt\"]}"));
        assertEquals(0, git.run(req("{\"op\":\"commit\",\"message\":\"b\"}")).exitCode());
        assertFalse(Files.exists(marker), "a hook or fsmonitor ran");
    }

    @Test
    void rejectsUnknownOpsFieldsAndUnsafeArguments() {
        for (String bad : List.of(
                "{\"op\":\"push\",\"ref\":\"+main\"}",
                "{\"op\":\"merge\"}",
                "{\"op\":\"clone\"}",
                "{}",
                "{\"op\":\"status\",\"args\":[\"-c\"]}",
                "{\"op\":\"diff\",\"rev\":\"--output=/tmp/x\"}",
                "{\"op\":\"show\"}",
                "{\"op\":\"log\",\"rev\":\"-p\"}",
                "{\"op\":\"add\"}",
                "{\"op\":\"add\",\"paths\":[]}",
                "{\"op\":\"commit\"}",
                "{\"op\":\"commit\",\"message\":\"  \"}",
                "{\"op\":\"diff\",\"staged\":\"yes\"}",
                "{\"op\":\"log\",\"max\":0}")) {
            assertThrows(OperationException.class, () -> git.args(req(bad)), bad);
        }
        assertThrows(Workspace.PathException.class, () -> git.args(req("{\"op\":\"add\",\"paths\":[\"../x\"]}")));
        assertThrows(
                Workspace.PathException.class, () -> git.args(req("{\"op\":\"add\",\"paths\":[\"/etc/passwd\"]}")));
    }

    @Test
    void pathsComeAfterDoubleDashAndFlagLikePathsAreLiteral() throws Exception {
        Files.writeString(ws.resolve("-p"), "x");
        List<String> a = git.args(req("{\"op\":\"add\",\"paths\":[\"-p\"]}"));
        assertEquals(List.of("add", "--", "-p"), a);
        assertEquals(0, git.run(req("{\"op\":\"add\",\"paths\":[\"-p\"]}")).exitCode());
    }

    @Test
    void kinds() {
        assertEquals(Operation.Kind.GIT_READ, GitOperations.kind(req("{\"op\":\"diff\"}")));
        assertEquals(Operation.Kind.GIT_WRITE, GitOperations.kind(req("{\"op\":\"commit\",\"message\":\"m\"}")));
        assertEquals(Operation.Kind.GIT_WRITE, GitOperations.kind(req("{\"op\":\"restore\",\"paths\":[\"a\"]}")));
    }

    /** Spec 114, AC-01: switch makes and moves between branches; names are plain branch names. */
    @Test
    void switchMakesAndMovesBetweenBranches() throws Exception {
        Files.writeString(ws.resolve("A.java"), "class A {}\n");
        git.run(req("{\"op\":\"add\",\"paths\":[\"A.java\"]}"));
        assertEquals(
                0, git.run(req("{\"op\":\"commit\",\"message\":\"first\"}")).exitCode());
        assertEquals(
                List.of("switch", "--no-overwrite-ignore", "-c", "docs-move"),
                git.args(req("{\"op\":\"switch\",\"branch\":\"docs-move\",\"create\":true}")));
        assertEquals(
                List.of("switch", "--no-overwrite-ignore", "main"),
                git.args(req("{\"op\":\"switch\",\"branch\":\"main\"}")));
        ProcessResult made = git.run(req("{\"op\":\"switch\",\"branch\":\"docs-move\",\"create\":true}"));
        assertEquals(0, made.exitCode(), made.output());
        assertTrue(git.run(req("{\"op\":\"branch\"}")).output().contains("* docs-move"));
        assertEquals(0, git.run(req("{\"op\":\"switch\",\"branch\":\"main\"}")).exitCode());
        assertNotEquals(
                0,
                git.run(req("{\"op\":\"switch\",\"branch\":\"nowhere\"}")).exitCode(),
                "a missing branch without create fails");
        assertEquals(
                "git switch -c x",
                git.summary(req("{\"op\":\"switch\",\"branch\":\"x\",\"create\":true}"), x -> false, null));
        assertEquals(Operation.Kind.GIT_WRITE, GitOperations.kind(req("{\"op\":\"switch\",\"branch\":\"x\"}")));
        for (String bad : List.of("-x", "--orphan", "a..b", "x.lock", "a:b", "+x", "x/", "a@{1}", "a b", "", "x.")) {
            assertThrows(
                    OperationException.class,
                    () -> git.args(req("{\"op\":\"switch\",\"branch\":" + "\"" + bad + "\"" + "}")),
                    bad);
        }
        assertThrows(OperationException.class, () -> git.args(req("{\"op\":\"switch\"}")));
        assertThrows(
                OperationException.class,
                () -> git.args(req("{\"op\":\"switch\",\"branch\":\"x\",\"create\":\"yes\"}")));
        assertThrows(
                OperationException.class,
                () -> git.args(req("{\"op\":\"switch\",\"branch\":\"x\",\"start\":\"HEAD\"}")));
    }

    private GitOperations withToken(boolean offline) {
        Executable exe = Executables.resolve("git", ws).orElseThrow();
        return new GitOperations(
                new ProcessRunner(new EventBus("s-pr"), () -> Origin.main(1), 30_000, TestSandboxes.in(ws)),
                exe,
                new Workspace(ws),
                Duration.ofSeconds(30),
                Duration.ofMinutes(10),
                offline,
                java.util.Map.of("github.com", "tok-123"));
    }

    /** Spec 114, AC-02 to AC-04: a pull request's repository comes from the push URL, its head from the current branch. */
    @Test
    void pullRequestsAreCheckedBeforeAnythingIsSent() throws Exception {
        Executable exe = Executables.resolve("git", ws).orElseThrow();
        Files.writeString(ws.resolve("A.java"), "class A {}\n");
        sh(exe.path().toString(), "add", "A.java");
        sh(exe.path().toString(), "commit", "-q", "-m", "first");
        sh(exe.path().toString(), "switch", "-q", "-c", "docs-move");
        String pr = "{\"op\":\"pr\",\"title\":\"Move the docs\",\"body\":\"Why\",\"base\":\"main\"}";
        GitOperations gh = withToken(false);
        assertThrows(OperationException.class, () -> gh.pullRequest(req(pr), x -> false), "no remote");
        // Spec 172: gitlab.com is a known host now; a host nobody named is still refused, saying which remotes work.
        sh(exe.path().toString(), "remote", "add", "origin", "https://git.example.org/o/r.git");
        OperationException other = assertThrows(OperationException.class, () -> gh.pullRequest(req(pr), x -> false));
        assertTrue(other.getMessage().contains("https://github.com/OWNER/REPO"), other.getMessage());
        sh(exe.path().toString(), "remote", "set-url", "origin", "https://github.com/canmogol/menu.stream.git");
        GitOperations.PullRequest p = gh.pullRequest(req(pr), x -> false);
        assertEquals(
                new GitOperations.PullRequest(
                        "canmogol", "menu.stream", "Move the docs", "Why", "main", "docs-move", false),
                p);
        assertEquals(
                "GitHub pull request on canmogol/menu.stream: docs-move → main: Move the docs",
                gh.summary(req(pr), x -> false, null));
        assertEquals("tok-123", gh.githubToken(p));
        // Spec 134: no token for the repository: the message names its keys, the secret, the permissions and the
        // restart.
        OperationException noToken = assertThrows(OperationException.class, () -> git.pullRequest(req(pr), x -> false));
        assertTrue(
                noToken.getMessage().contains("\"github.com/canmogol/menu.stream\": \"GITHUB_TOKEN\""),
                noToken.getMessage());
        assertEquals("github.com/canmogol/menu.stream", GitOperations.unmappedGithubTarget(noToken.getMessage()));
        assertEquals(
                "other",
                gh.pullRequest(
                                req(
                                        "{\"op\":\"pr\",\"title\":\"T\",\"base\":\"main\",\"head\":\"other\",\"draft\":true}"),
                                any -> false)
                        .head());
        for (String bad : List.of(
                "{\"op\":\"pr\",\"base\":\"main\"}",
                "{\"op\":\"pr\",\"title\":\" \",\"base\":\"main\"}",
                "{\"op\":\"pr\",\"title\":\"T\"}",
                "{\"op\":\"pr\",\"title\":\"T\",\"base\":\"-main\"}",
                "{\"op\":\"pr\",\"title\":\"T\",\"base\":\"docs-move\"}",
                "{\"op\":\"pr\",\"title\":\"" + "x".repeat(GitOperations.TITLE_MAX + 1) + "\",\"base\":\"main\"}",
                "{\"op\":\"pr\",\"title\":\"T\",\"base\":\"main\",\"repo\":\"other/repo\"}")) {
            assertThrows(OperationException.class, () -> gh.pullRequest(req(bad), x -> false), bad);
        }
        assertThrows(OperationException.class, () -> gh.run(req(pr)), "pr never runs git");
        OperationException offline =
                assertThrows(OperationException.class, () -> withToken(true).pullRequest(req(pr), x -> false));
        assertTrue(offline.getMessage().contains("offline"), offline.getMessage());
        sh(exe.path().toString(), "remote", "set-url", "origin", "https://github.com/a/b/c.git");
        assertThrows(OperationException.class, () -> gh.pullRequest(req(pr), x -> false), "not OWNER/REPO");
    }

    /** Spec 134, AC-04: a pull request uses its repository's key, then its owner's, then github.com's; never another repository's. */
    @Test
    void pullRequestsUseTheirRepositorysToken() throws Exception {
        Executable exe = Executables.resolve("git", ws).orElseThrow();
        Files.writeString(ws.resolve("A.java"), "class A {}\n");
        sh(exe.path().toString(), "add", "A.java");
        sh(exe.path().toString(), "commit", "-q", "-m", "first");
        sh(exe.path().toString(), "switch", "-q", "-c", "work");
        GitOperations g = new GitOperations(
                new ProcessRunner(new EventBus("s-pr"), () -> Origin.main(1), 30_000, TestSandboxes.in(ws)),
                exe,
                new Workspace(ws),
                Duration.ofSeconds(30),
                Duration.ofMinutes(10),
                false,
                java.util.Map.of("github.com/a/x", "tok-ax", "github.com/b", "tok-b"),
                List.of(),
                java.util.Map.of("github.com/a/x", "AX_TOKEN"));
        String pr = "{\"op\":\"pr\",\"title\":\"T\",\"base\":\"main\"}";
        sh(exe.path().toString(), "remote", "add", "origin", "https://github.com/a/x.git");
        GitOperations.PullRequest ax = g.pullRequest(req(pr), x -> false);
        assertEquals("tok-ax", g.githubToken(ax));
        assertEquals("the token in AX_TOKEN (git.credentials key \"github.com/a/x\")", g.githubTokenSource(ax));
        assertEquals("tok-ax", g.githubToken(g.pullRequest(req(pr.replace("}", ",\"head\":\"other\"}")), x -> false)));
        sh(exe.path().toString(), "remote", "set-url", "origin", "https://github.com/B/z");
        assertEquals("tok-b", g.githubToken(g.pullRequest(req(pr), x -> false)), "the owner's key, ignoring case");
        for (String other :
                List.of("https://github.com/a/y.git", "https://github.com/c/x.git", "https://github.com/a/X.git")) {
            sh(exe.path().toString(), "remote", "set-url", "origin", other);
            OperationException e =
                    assertThrows(OperationException.class, () -> g.pullRequest(req(pr), x -> false), other);
            assertTrue(
                    e.getMessage().contains("needs a GitHub token, and none is mapped")
                            && e.getMessage().contains("Pull requests: read and write"),
                    e.getMessage());
            assertFalse(e.getMessage().contains("tok-"), e.getMessage());
        }
        sh(exe.path().toString(), "remote", "set-url", "origin", "https://u:tok-in-url@github.com/a/x.git");
        OperationException e = assertThrows(OperationException.class, () -> g.pullRequest(req(pr), x -> false));
        assertTrue(
                e.getMessage().contains("user name or password")
                        && !e.getMessage().contains("tok-in-url"),
                e.getMessage());
        assertEquals(
                "https://github.com/a/x.git", GitOperations.withoutUserInfo("https://u:tok-in-url@github.com/a/x.git"));
        assertEquals("GITHUB_TOKEN", GitOperations.suggestedSecret("github.com"));
        assertEquals("GITLAB_TOKEN", GitOperations.suggestedSecret("gitlab.com"));
    }

    /** Spec 114: switching to a branch whose .jharness differs would change project configuration, so it is refused. */
    @Test
    void switchRefusesToChangeProjectConfiguration() throws Exception {
        Executable exe = Executables.resolve("git", ws).orElseThrow();
        Files.createDirectories(ws.resolve(".jharness"));
        Files.writeString(ws.resolve(".jharness/network.rules"), "default ask\n");
        Files.writeString(ws.resolve("A.java"), "class A {}\n");
        sh(exe.path().toString(), "add", ".");
        sh(exe.path().toString(), "commit", "-q", "-m", "first");
        sh(exe.path().toString(), "switch", "-q", "-c", "same");
        Files.writeString(ws.resolve("A.java"), "class A { int x; }\n");
        sh(exe.path().toString(), "commit", "-q", "-am", "code only");
        sh(exe.path().toString(), "switch", "-q", "main");
        sh(exe.path().toString(), "switch", "-q", "-c", "rules");
        Files.writeString(ws.resolve(".jharness/network.rules"), "default allow\n");
        sh(exe.path().toString(), "commit", "-q", "-am", "open the network");
        sh(exe.path().toString(), "switch", "-q", "main");
        assertEquals(0, git.run(req("{\"op\":\"switch\",\"branch\":\"same\"}")).exitCode(), "only code differs");
        assertEquals(0, git.run(req("{\"op\":\"switch\",\"branch\":\"main\"}")).exitCode());
        OperationException e =
                assertThrows(OperationException.class, () -> git.run(req("{\"op\":\"switch\",\"branch\":\"rules\"}")));
        assertTrue(
                e.getMessage().contains(".jharness/network.rules")
                        && e.getMessage().contains("ask the user"),
                e.getMessage());
        assertEquals("default ask\n", Files.readString(ws.resolve(".jharness/network.rules")));
        assertEquals(
                0,
                git.run(req("{\"op\":\"switch\",\"branch\":\"new-one\",\"create\":true}"))
                        .exitCode(),
                "a new branch changes no files");
        Files.writeString(ws.resolve(".jharness/network.rules"), "default deny\n");
        Files.writeString(ws.resolve("A.java"), "changed\n");
        OperationException r =
                assertThrows(OperationException.class, () -> git.run(req("{\"op\":\"restore\",\"paths\":[\".\"]}")));
        assertTrue(r.getMessage().contains("name the files to restore"), r.getMessage());
        assertEquals(
                "default deny\n",
                Files.readString(ws.resolve(".jharness/network.rules")),
                "restoring the workspace leaves .jharness alone");
        assertEquals(
                0, git.run(req("{\"op\":\"restore\",\"paths\":[\"A.java\"]}")).exitCode());
        assertEquals("class A {}\n", Files.readString(ws.resolve("A.java")));
    }
}
