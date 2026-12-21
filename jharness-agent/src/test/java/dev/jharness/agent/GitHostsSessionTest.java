package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.ConfigException;
import dev.jharness.config.Settings;
import dev.jharness.events.SessionLog;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.process.Executables;
import dev.jharness.security.Prompter;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 172, AC-04, AC-08: git hosts in a session: start-up, {@code /extensions git}, and a merge request with no token. */
class GitHostsSessionTest {

    @TempDir
    Path tmp;

    ReplayProvider replay;

    private Path home(String secrets) throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path f = Files.createDirectories(home.resolve(".jharness")).resolve("secrets");
        Files.writeString(f, secrets);
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rw-------"));
        return home;
    }

    @Test
    void extensionsSayWherePullRequestsGo() throws Exception {
        Path home = home("GL_172=tok-gl-secret\nACME_172=tok-acme-secret\nGH_172=tok-gh-secret\n");
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        String settings =
                "{\"git\":{\"credentials\":{\"gitlab.com/g\":\"GL_172\",\"git.acme.corp\":\"ACME_172\",\"github.com\":\"GH_172\"},"
                        + "\"hosts\":{\"git.acme.corp\":\"gitlab\"}}}";
        try (Session s = Session.open(
                home,
                ws,
                Settings.parse(settings, "t"),
                Session.Access.prompter(op -> Prompter.Answer.ONCE),
                (bus, turns) -> replay = ReplayProvider.ofReplies(List.of("done"), bus, turns))) {
            var x = s.extensions("git");
            assertEquals(
                    List.of(
                            List.of(
                                    "git.acme.corp",
                                    "ACME_172",
                                    "git: https://git.acme.corp/…; merge requests: git.acme.corp/api/v4"),
                            List.of("github.com", "GH_172", "git: https://github.com/…; pull requests: api.github.com"),
                            List.of(
                                    "gitlab.com/g",
                                    "GL_172",
                                    "git: https://gitlab.com/g/…; merge requests: gitlab.com/api/v4")),
                    x.rows());
            assertFalse(x.toString().contains("tok-"), x.toString());
        }
    }

    /** Spec 173: Bitbucket keys say where their pull requests go: Cloud's API host, Data Center's own. */
    @Test
    void bitbucketExtensions() throws Exception {
        Path home = home("BB_173=tok-bb-secret\nDC_173=tok-dc-secret\n");
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        String settings =
                "{\"git\":{\"credentials\":{\"bitbucket.org/acme\":\"BB_173\",\"stash.acme.corp\":\"DC_173\"},"
                        + "\"hosts\":{\"stash.acme.corp\":\"bitbucket-datacenter\"}}}";
        try (Session s = Session.open(
                home,
                ws,
                Settings.parse(settings, "t"),
                Session.Access.prompter(op -> Prompter.Answer.ONCE),
                (bus, turns) -> replay = ReplayProvider.ofReplies(List.of("done"), bus, turns))) {
            var x = s.extensions("git");
            assertEquals(
                    List.of(
                            List.of(
                                    "bitbucket.org/acme",
                                    "BB_173",
                                    "git: https://bitbucket.org/acme/…; pull requests: api.bitbucket.org/2.0"),
                            List.of(
                                    "stash.acme.corp",
                                    "DC_173",
                                    "git: https://stash.acme.corp/…; pull requests: stash.acme.corp/rest/api/latest")),
                    x.rows());
            assertFalse(x.toString().contains("tok-"), x.toString());
        }
    }

    /** Spec 173, AC-04, AC-06: a Bitbucket Cloud pull request with no token fails before asking; the host-stamped event names Bitbucket. */
    @Test
    void aBitbucketPullRequestWithoutItsTokenSaysHow() throws Exception {
        var git = Executables.resolve("git", tmp);
        assumeTrue(git.isPresent(), "no git");
        Path home = home("GH_173=tok-gh-secret\n");
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        for (List<String> cmd : List.of(
                List.of("init", "-q", "-b", "main"),
                List.of("remote", "add", "origin", "git@bitbucket.org:acme/menu.git"))) {
            List<String> argv =
                    new java.util.ArrayList<>(List.of(git.get().path().toString()));
            argv.addAll(cmd);
            assertEquals(
                    0, new ProcessBuilder(argv).directory(ws.toFile()).start().waitFor());
        }
        Path log;
        String code =
                "```js\nlet out; try { api.git({op: 'pr', title: 'T', base: 'main', head: 'work', draft: true}); out = 'opened'; } catch (e) { out = e.message; }\nout\n```";
        try (Session s = Session.open(
                home,
                ws,
                Settings.parse("{\"git\":{\"credentials\":{\"github.com\":\"GH_173\"}}}", "t"),
                Session.Access.prompter(op -> Prompter.Answer.ONCE).trusted(true),
                (bus, turns) -> replay = ReplayProvider.ofReplies(List.of(code, "done"), bus, turns))) {
            s.loop().turn("open a pull request", d -> {});
            log = s.logPath();
        }
        String result = replay.requests().get(1).messages().getLast().content();
        assertTrue(
                result.contains("needs a Bitbucket Cloud token, and none is mapped for bitbucket.org/acme/menu")
                        && result.contains("write:pullrequest:bitbucket")
                        && result.contains("restart JHarness"),
                result);
        List<JsonNode> events = SessionLog.read(log);
        JsonNode needed = events.stream()
                .filter(e -> e.get("type").asText().equals("git.credentials_needed"))
                .findFirst()
                .orElseThrow();
        assertEquals("host", needed.get("source").asText(), "stamped by the host");
        assertEquals("bitbucket.org/acme/menu", needed.get("target").asText());
        assertTrue(
                needed.get("notice")
                                .asText()
                                .startsWith(
                                        "opening a pull request on bitbucket.org/acme/menu needs a Bitbucket Cloud token: add")
                        && needed.get("notice").asText().contains("BITBUCKET_TOKEN"),
                needed.toString());
        assertTrue(
                events.stream().noneMatch(e -> e.get("type").asText().equals("permission.asked")),
                "refused before asking");
        assertFalse(events.toString().contains("tok-gh-secret"), "no token in the log");
    }

    @Test
    void aBuiltInHostNamedAsAnotherKindStopsStartUp() throws Exception {
        Path home = home("");
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        ConfigException e = assertThrows(
                ConfigException.class,
                () -> Session.open(
                        home,
                        ws,
                        Settings.parse("{\"git\":{\"hosts\":{\"gitlab.com\":\"gitea\"}}}", "t"),
                        Session.Access.prompter(op -> Prompter.Answer.ONCE),
                        (bus, turns) -> ReplayProvider.ofReplies(List.of("done"), bus, turns)));
        assertTrue(
                e.getMessage().contains("git.hosts.gitlab.com: gitlab.com is gitlab already")
                        && e.getMessage().contains("settings.json"),
                e.getMessage());
    }

    /** AC-04: a merge request on a named GitLab host with no token fails before asking and tells the user's view what to map. */
    @Test
    void aMergeRequestWithoutItsTokenSaysHow() throws Exception {
        var git = Executables.resolve("git", tmp);
        assumeTrue(git.isPresent(), "no git");
        Path home = home("GH_172=tok-gh-secret\n");
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        for (List<String> cmd : List.of(
                List.of("init", "-q", "-b", "main"),
                List.of("remote", "add", "origin", "git@git.acme.corp:platform/api.git"))) {
            List<String> argv =
                    new java.util.ArrayList<>(List.of(git.get().path().toString()));
            argv.addAll(cmd);
            assertEquals(
                    0, new ProcessBuilder(argv).directory(ws.toFile()).start().waitFor());
        }
        Path log;
        String code =
                "```js\nlet out; try { api.git({op: 'pr', title: 'T', base: 'main', head: 'work'}); out = 'opened'; } catch (e) { out = e.message; }\nout\n```";
        try (Session s = Session.open(
                home,
                ws,
                Settings.parse(
                        "{\"git\":{\"credentials\":{\"github.com\":\"GH_172\"},"
                                + "\"hosts\":{\"git.acme.corp\":\"gitlab\"}}}",
                        "t"),
                Session.Access.prompter(op -> Prompter.Answer.ONCE).trusted(true),
                (bus, turns) -> replay = ReplayProvider.ofReplies(List.of(code, "done"), bus, turns))) {
            s.loop().turn("open a merge request", d -> {});
            log = s.logPath();
        }
        String result = replay.requests().get(1).messages().getLast().content();
        assertTrue(
                result.contains("needs a GitLab token, and none is mapped for git.acme.corp/platform/api")
                        && result.contains("api scope")
                        && result.contains("restart JHarness"),
                result);
        List<JsonNode> events = SessionLog.read(log);
        JsonNode needed = events.stream()
                .filter(e -> e.get("type").asText().equals("git.credentials_needed"))
                .findFirst()
                .orElseThrow();
        assertEquals("git.acme.corp/platform/api", needed.get("target").asText());
        assertTrue(
                needed.get("notice")
                                .asText()
                                .startsWith(
                                        "opening a merge request on git.acme.corp/platform/api needs a GitLab token: add")
                        && needed.get("notice").asText().contains("GIT_TOKEN"),
                needed.toString());
        assertTrue(
                events.stream().noneMatch(e -> e.get("type").asText().equals("permission.asked")),
                "refused before asking");
        assertFalse(events.toString().contains("tok-gh-secret"), "no token in the log");
    }
}
