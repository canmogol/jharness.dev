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

/** Spec 134: git tokens in a session: start-up, {@code /extensions git}, and a pull request with no token for its repository. */
class GitTokensTest {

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

    private static final String SETTINGS =
            "{\"git\":{\"credentials\":{\"github.com/acme/other\":\"ACME_OTHER_TOKEN_134\","
                    + "\"github.com\":\"GH_TOKEN_134\"}}}";

    /** AC-08: /extensions git lists keys and secret names, never a token. */
    @Test
    void extensionsListKeysNeverTokens() throws Exception {
        Path home = home("ACME_OTHER_TOKEN_134=tok-acme-other-secret\nGH_TOKEN_134=tok-github-secret\n");
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        try (Session s = Session.open(
                home,
                ws,
                Settings.parse(SETTINGS, "t"),
                Session.Access.prompter(op -> Prompter.Answer.ONCE),
                (bus, turns) -> replay = ReplayProvider.ofReplies(List.of("done"), bus, turns))) {
            var x = s.extensions("git");
            assertEquals(
                    List.of(
                            List.of(
                                    "github.com",
                                    "GH_TOKEN_134",
                                    "git: https://github.com/…; pull requests: api.github.com"),
                            List.of(
                                    "github.com/acme/other",
                                    "ACME_OTHER_TOKEN_134",
                                    "git: https://github.com/acme/other/…; pull requests: api.github.com")),
                    x.rows());
            assertFalse(x.toString().contains("tok-"), x.toString());
            assertNull(s.extension("git", "github.com"));
        }
    }

    /**
     * Review F4 (spec 193): a secret too short to redact (it would garble every match in output) is named once at start,
     * in {@code secrets.short}, never with its value.
     */
    @Test
    void aSecretTooShortToRedactIsNamedOnceAtStart() throws Exception {
        Path home = home("ACME_OTHER_TOKEN_134=tok-acme-other-secret\nGH_TOKEN_134=q7Z\n");
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        Path log;
        try (Session s = Session.open(
                home,
                ws,
                Settings.parse(SETTINGS, "t"),
                Session.Access.prompter(op -> Prompter.Answer.ONCE),
                (bus, turns) -> replay = ReplayProvider.ofReplies(List.of("done"), bus, turns))) {
            s.loop().turn("go", d -> {});
            log = s.logPath();
        }
        List<JsonNode> events = SessionLog.read(log);
        List<JsonNode> warned = events.stream()
                .filter(e -> e.get("type").asText().equals("secrets.short"))
                .toList();
        assertEquals(1, warned.size(), events.toString());
        assertEquals("[\"GH_TOKEN_134\"]", warned.getFirst().get("names").toString());
        assertEquals(4, warned.getFirst().get("minLength").asInt());
        assertTrue(events.stream().noneMatch(e -> e.toString().contains("q7Z")), "the value is never logged");
    }

    /** AC-06: a mapped secret that isn't set stops start-up, saying where it goes. */
    @Test
    void anUnsetSecretStopsStartUpAndSaysWhereItGoes() throws Exception {
        Path home = home("GH_TOKEN_134=tok-github-secret\n");
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        ConfigException e = assertThrows(
                ConfigException.class,
                () -> Session.open(
                        home,
                        ws,
                        Settings.parse(SETTINGS, "t"),
                        Session.Access.prompter(op -> Prompter.Answer.ONCE),
                        (bus, turns) -> ReplayProvider.ofReplies(List.of("done"), bus, turns)));
        assertTrue(
                e.getMessage().contains("git.credentials.github.com/acme/other: secret ACME_OTHER_TOKEN_134 is not set")
                        && e.getMessage().contains("~/.jharness/secrets (mode 0600)")
                        && e.getMessage().contains("environment"),
                e.getMessage());
        assertFalse(e.getMessage().contains("tok-github-secret"));
    }

    /**
     * Spec 200 review F3: a token with a control character or a space would break the header it goes in (the JDK's error
     * then carries it); start-up refuses it, naming the secret and key, never the value.
     */
    @Test
    void aTokenThatCantBeAHeaderStopsStartUp() throws Exception {
        for (String bad :
                List.of("tok-github\u0001secret", "tok-github secret", "tok-github\u007fsecret", "tok-gïthub-secret")) {
            Path home = home("ACME_OTHER_TOKEN_134=tok-acme-other-secret\nGH_TOKEN_134=" + bad + "\n");
            Path ws = Files.createDirectories(tmp.resolve("ws"));
            ConfigException e = assertThrows(
                    ConfigException.class,
                    () -> Session.open(
                            home,
                            ws,
                            Settings.parse(SETTINGS, "t"),
                            Session.Access.prompter(op -> Prompter.Answer.ONCE),
                            (bus, turns) -> ReplayProvider.ofReplies(List.of("done"), bus, turns)),
                    bad);
            assertTrue(
                    e.getMessage().contains("git.credentials.github.com: secret GH_TOKEN_134")
                            && e.getMessage().contains("printable"),
                    e.getMessage());
            assertFalse(
                    e.getMessage().contains("secret\u0001") || e.getMessage().contains(bad), e.getMessage());
        }
    }

    /** AC-04, AC-05, AC-08: a pull request on a repository no key covers fails before asking, says how, and tells the user's view. */
    @Test
    void aPullRequestWithoutItsTokenSaysHow() throws Exception {
        var git = Executables.resolve("git", tmp);
        assumeTrue(git.isPresent(), "no git");
        Path home = home("ACME_OTHER_TOKEN_134=tok-acme-other-secret\n");
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        for (List<String> cmd : List.of(
                List.of("init", "-q", "-b", "main"),
                List.of("remote", "add", "origin", "https://github.com/acme/menu.stream.git"))) {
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
                Settings.parse("{\"git\":{\"credentials\":{\"github.com/acme/other\":\"ACME_OTHER_TOKEN_134\"}}}", "t"),
                Session.Access.prompter(op -> Prompter.Answer.ONCE).trusted(true),
                (bus, turns) -> replay = ReplayProvider.ofReplies(List.of(code, "done"), bus, turns))) {
            s.loop().turn("open a pull request", d -> {});
            log = s.logPath();
        }
        String result = replay.requests().get(1).messages().getLast().content();
        assertTrue(
                result.contains("needs a GitHub token, and none is mapped for github.com/acme/menu.stream")
                        && result.contains("GITHUB_TOKEN")
                        && result.contains("~/.jharness/secrets (mode 0600)")
                        && result.contains("restart JHarness"),
                result);
        List<JsonNode> events = SessionLog.read(log);
        JsonNode needed = events.stream()
                .filter(e -> e.get("type").asText().equals("git.credentials_needed"))
                .findFirst()
                .orElseThrow();
        assertEquals("pr", needed.get("op").asText());
        assertEquals("github.com/acme/menu.stream", needed.get("target").asText());
        assertTrue(needed.get("notice").asText().contains("restart JHarness"), needed.toString());
        assertTrue(
                events.stream().noneMatch(e -> e.get("type").asText().equals("permission.asked")),
                "refused before asking");
        assertFalse(events.toString().contains("tok-acme-other-secret"), "no token in the log");
    }
}
