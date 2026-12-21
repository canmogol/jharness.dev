package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.Settings;
import dev.jharness.events.SessionLog;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.process.Executables;
import dev.jharness.security.Prompter;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 166, AC-03: in a session, a step that writes a file a language server checks gets its diagnostics with its result. */
class LanguageServerSessionTest {

    @TempDir
    Path tmp;

    ReplayProvider replay;

    static final Path FAKE = Path.of("../jharness-lsp/src/test/resources/fake_lsp_server.py")
            .toAbsolutePath()
            .normalize();

    private List<JsonNode> session(boolean trusted, String... replies) throws Exception {
        assumeTrue(Executables.resolve("python3", Path.of("/nonexistent")).isPresent(), "needs python3");
        assumeTrue(Files.exists(FAKE), "needs the fake server from jharness-lsp's tests");
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path ws = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        Files.copy(FAKE, ws.resolve("fake_lsp_server.py"));
        Files.createDirectories(home.resolve(".jharness"));
        Files.writeString(
                Settings.userFile(home),
                "{\"languageServers\": {\"fake\": {\"command\": \"python3\", \"args\": [\"-I\", \""
                        + ws.resolve("fake_lsp_server.py")
                        + "\"], \"files\": [\"*.fake\"], \"settle\": \"200ms\", \"wait\": \"10s\"}}}");
        Settings settings = Settings.layered(home, ws, trusted, null).settings();
        Path log;
        try (Session s = Session.open(
                home,
                ws,
                settings,
                Session.Access.prompter(op -> Prompter.Answer.ONCE).trusted(trusted),
                (bus, turns) -> replay = ReplayProvider.ofReplies(List.of(replies), bus, turns))) {
            s.loop().turn("go", d -> {});
            assertFalse(s.describeLanguageServers().isEmpty());
            log = s.logPath();
        }
        return SessionLog.read(log);
    }

    private String resultOf(int request) {
        return replay.requests().get(request).messages().getLast().content();
    }

    @Test
    void theStepsResultCarriesTheDiagnostics() throws Exception {
        List<JsonNode> events =
                session(true, "```js\napi.writeFile('src/a.fake', 'an ERROR\\n'); 'written'\n```", "done");
        assumeTrue(
                events.stream()
                        .anyMatch(e -> e.get("type").asText().equals("sandbox.os")
                                && e.get("available").asBoolean()),
                "needs the OS sandbox");
        String r = resultOf(1);
        assertTrue(r.contains("written"), r);
        assertTrue(
                r.contains(
                        "Language server diagnostics after this step (languageServers in settings):\n- fake (python3): 1 error, 0 warnings"
                                + " (checked src/a.fake)\n  - src/a.fake:1:4: error: found ERROR … [fake 7]"),
                r);
        assertTrue(events.stream()
                .anyMatch(e -> e.get("type").asText().equals("lsp.diagnostics")
                        && e.get("errors").asInt() == 1));
        assertTrue(
                events.stream()
                        .anyMatch(e -> e.get("type").asText().equals("lsp.stopped")
                                && e.get("reason").asText().equals("exit")),
                "the session's end stops it");
    }

    @Test
    void anUntrustedProjectGetsNone() throws Exception {
        List<JsonNode> events = session(false, "```js\napi.writeFile('a.fake', 'an ERROR\\n'); 'written'\n```", "done");
        assertFalse(resultOf(1).contains("Language server"), resultOf(1));
        assertTrue(events.stream().noneMatch(e -> e.get("type").asText().startsWith("lsp.")));
    }
}
