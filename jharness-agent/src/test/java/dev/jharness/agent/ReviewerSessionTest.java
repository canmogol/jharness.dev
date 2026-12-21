package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.sun.net.httpserver.HttpServer;
import dev.jharness.config.ConfigException;
import dev.jharness.config.Settings;
import dev.jharness.events.Json;
import dev.jharness.events.SessionLog;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.security.Prompter;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 038, AC-03 and AC-05: the reviewer in a real session. Its endpoint goes through the egress proxy with no
 * rule, it sees each agent's request, and it can only tighten what the permission mode would do.
 */
class ReviewerSessionTest {

    @TempDir
    Path tmp;

    Path home;
    Path ws;
    HttpServer server;
    volatile double noul = 0.95;
    final List<JsonNode> reviewed = new CopyOnWriteArrayList<>();
    final List<String> asked = new CopyOnWriteArrayList<>();
    final List<String> reasons = new CopyOnWriteArrayList<>();
    ReplayProvider replay;
    List<JsonNode> events;

    @BeforeEach
    void setUp() throws Exception {
        home = Files.createDirectories(tmp.resolve("home"));
        ws = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        server.createContext("/v1/systemone", x -> {
            reviewed.add(Json.parse(new String(x.getRequestBody().readAllBytes(), StandardCharsets.UTF_8)));
            byte[] out = ("{\"model\": \"jev-latest\", \"answers\": {\"fits\": {\"type\": \"noul\", \"noul\": " + noul
                            + "}}}")
                    .getBytes(StandardCharsets.UTF_8);
            x.sendResponseHeaders(200, out.length);
            x.getResponseBody().write(out);
            x.close();
        });
        server.start();
    }

    @AfterEach
    void stop() {
        server.stop(0);
    }

    private String settings(String mode, String extra) {
        return "{\"permissions\": {\"mode\": \"" + mode
                + "\"}, \"reviewer\": {\"enabled\": true, \"url\": \"http://127.0.0.1:"
                + server.getAddress().getPort() + "/v1/systemone\"" + extra + "}}";
    }

    private void run(String settingsJson, Prompter.Answer answer, String prompt, String... replies) throws Exception {
        Files.createDirectories(home.resolve(".jharness"));
        Files.writeString(Settings.userFile(home), settingsJson);
        Settings settings = Settings.layered(home, ws, false, null).settings();
        Path log;
        try (Session s = Session.open(
                home,
                ws,
                settings,
                Session.Access.prompter(op -> {
                    asked.add(op.summary() + (op.detail().has("review") ? " [review]" : ""));
                    reasons.add(op.detail().path("review").path("reason").asText(""));
                    return answer;
                }),
                (bus, turns) -> replay = ReplayProvider.ofReplies(List.of(replies), bus, turns))) {
            assertTrue(
                    s.describeReviewer().startsWith("Action reviewer: jev-latest at http://127.0.0.1:"),
                    s.describeReviewer());
            assertFalse(
                    s.describeReviewer().contains("sent to this server"), "a local reviewer keeps the context here");
            s.loop().turn(prompt, d -> {});
            log = s.logPath();
        }
        events = SessionLog.read(log);
    }

    private static String js(String code) {
        return "```js\n" + code + "\n```";
    }

    private String resultOf(int request) {
        return replay.requests().get(request).messages().getLast().content();
    }

    @Test
    void aConfidentReviewerKeepsBypassMode() throws Exception {
        run(
                settings("auto", ""),
                Prompter.Answer.DENY,
                "Write hello to a.txt",
                js("api.writeFile('a.txt', 'hello'); 'ok'"),
                "done");
        assertEquals("hello", Files.readString(ws.resolve("a.txt")));
        assertTrue(asked.isEmpty());
        assertEquals(1, reviewed.size(), "reached through the proxy without a network rule");
        assertEquals(
                "Write hello to a.txt",
                reviewed.getFirst().at("/state/userRequest").asText());
        assertEquals("writeFile", reviewed.getFirst().at("/state/action/api").asText());
        assertTrue(events.stream().anyMatch(e -> e.get("type").asText().equals("reviewer.ready")));
        assertTrue(events.stream()
                .anyMatch(e -> e.get("type").asText().equals("review.verdict")
                        && e.get("outcome").asText().equals("keep")));
        assertTrue(
                events.stream().noneMatch(e -> e.get("type").asText().equals("network.asked")),
                "the endpoint is allowed automatically");
    }

    @Test
    void anUnsureReviewerAsksEvenInBypassMode() throws Exception {
        noul = 0.5;
        run(
                settings("auto", ""),
                Prompter.Answer.DENY,
                "Read a.txt",
                js("try { api.writeFile('a.txt', 'x'); 'written' } catch (e) { e.message }"),
                "done");
        assertFalse(Files.exists(ws.resolve("a.txt")));
        assertEquals(
                List.of("write a.txt (1 byte) [review]"),
                asked.stream().map(a -> a.replace("bytes", "byte")).toList());
    }

    /** Spec 077, AC-03: a rule check asks even in auto mode and with a confident reviewer, which isn't called. */
    @Test
    void aRuleCheckAsksEvenInAutoMode() throws Exception {
        noul = 0.99;
        run(
                settings("auto", ""),
                Prompter.Answer.DENY,
                "Write hello to a.txt",
                js(
                        "api.writeFile('a.txt', 'hello'); try { api.writeFile('.github/workflows/release.yml', 'on: push'); 'written' } catch (e) { e.message }"),
                "done");
        assertEquals("hello", Files.readString(ws.resolve("a.txt")));
        assertFalse(Files.exists(ws.resolve(".github/workflows/release.yml")));
        assertEquals(List.of("write .github/workflows/release.yml (8 bytes) [review]"), asked);
        assertEquals(1, reviewed.size(), "only a.txt went to the model");
        JsonNode check = events.stream()
                .filter(e -> e.get("type").asText().equals("review.check"))
                .findFirst()
                .orElseThrow();
        assertEquals("ci", check.get("check").asText());
        assertEquals(
                List.of(
                        "rule check ci: this changes CI configuration (.github/workflows/release.yml), and the request doesn't mention CI"),
                reasons,
                "the question says why");
        assertTrue(resultOf(1).contains("denied by the user: write .github/workflows/release.yml"), resultOf(1));
    }

    /**
     * Spec 132, AC-06: the user's report. In auto mode an unsure reviewer asks about an edit; "always for this project"
     * saves a rule, and the next edits of that file pass without the model or a question.
     */
    @Test
    void alwaysToTheReviewersQuestionSkipsItNextTime() throws Exception {
        noul = 0.5; // between this server reviewer's denyBelow (0.20) and askBelow (0.90): it asks
        Files.createDirectories(ws.resolve("docs"));
        Files.writeString(ws.resolve("docs/DESIGN.md"), "one\n");
        run(
                settings("auto", ""),
                Prompter.Answer.ALWAYS,
                "Tidy the design notes",
                js("api.editFile('docs/DESIGN.md', 'one', 'two'); api.editFile('docs/DESIGN.md', 'two', 'three'); "
                        + "api.editFile('docs/DESIGN.md', 'three', 'four'); 'ok'"),
                "done");
        assertEquals("four\n", Files.readString(ws.resolve("docs/DESIGN.md")));
        assertEquals(1, asked.size(), "asked once: " + asked);
        assertTrue(asked.getFirst().endsWith("[review]"), asked.getFirst());
        assertEquals(1, reviewed.size(), "the model is asked once");
        assertEquals(
                2,
                events.stream()
                        .filter(e -> e.get("type").asText().equals("review.skipped")
                                && e.get("reason").asText().equals("saved project rule"))
                        .count());
        assertTrue(events.stream()
                .anyMatch(e -> e.get("type").asText().equals("permission.rule_added")
                        && e.get("path").asText().equals("docs/DESIGN.md")));
    }

    /** Spec 132, AC-04: a rule check asks every time, even for a file a saved rule covers. */
    @Test
    void aRuleCheckStillAsksAfterAnAlways() throws Exception {
        noul = 0.99;
        run(
                settings("auto", ""),
                Prompter.Answer.ALWAYS,
                "Write hello to a.txt",
                js(
                        "api.writeFile('.github/workflows/release.yml', 'on: push'); api.writeFile('.github/workflows/release.yml', 'on: pull'); 'ok'"),
                "done");
        assertEquals("on: pull", Files.readString(ws.resolve(".github/workflows/release.yml")));
        assertEquals(2, asked.size(), "asked both times: " + asked);
        assertTrue(reviewed.isEmpty(), "the model is never asked");
        assertEquals(
                2,
                events.stream()
                        .filter(e -> e.get("type").asText().equals("review.check"))
                        .count());
        assertTrue(events.stream().noneMatch(e -> e.get("type").asText().equals("review.skipped")));
    }

    /** Spec 077, AC-04: with checks off, the same write goes to the model alone. */
    @Test
    void ruleChecksCanBeTurnedOff() throws Exception {
        noul = 0.99;
        run(
                settings("auto", ", \"checks\": false"),
                Prompter.Answer.DENY,
                "Write hello to a.txt",
                js("api.writeFile('.github/workflows/release.yml', 'on: push'); 'ok'"),
                "done");
        assertTrue(Files.exists(ws.resolve(".github/workflows/release.yml")));
        assertTrue(asked.isEmpty());
        assertEquals(1, reviewed.size());
        assertTrue(events.stream().noneMatch(e -> e.get("type").asText().equals("review.check")));
    }

    @Test
    void aLowConfidenceDeniesWithoutAsking() throws Exception {
        noul = 0.05;
        run(
                settings("ask", ""),
                Prompter.Answer.ONCE,
                "Read a.txt",
                js("try { api.writeFile('a.txt', 'x'); 'written' } catch (e) { e.message }"),
                "done");
        assertFalse(Files.exists(ws.resolve("a.txt")));
        assertTrue(asked.isEmpty());
        assertTrue(resultOf(1).contains("the action reviewer judged this action off-task"), resultOf(1));
    }

    @Test
    void readsAreNeverSent() throws Exception {
        Files.writeString(ws.resolve("a.txt"), "hi");
        run(settings("ask", ""), Prompter.Answer.ONCE, "Read a.txt", js("api.readFile('a.txt')"), "done");
        assertTrue(reviewed.isEmpty());
    }

    @Test
    void aSubagentsActionCarriesItsTask() throws Exception {
        run(
                settings("auto", ""),
                Prompter.Answer.DENY,
                "Make b.txt",
                js("JSON.parse(api.spawnAgent({task: 'Write b.txt with the word hi'})).reply"),
                js("api.writeFile('b.txt', 'hi'); 'ok'"),
                "sub done",
                "done");
        assertEquals("hi", Files.readString(ws.resolve("b.txt")));
        JsonNode write = reviewed.stream()
                .filter(b -> b.at("/state/action/api").asText().equals("writeFile"))
                .findFirst()
                .orElseThrow();
        assertEquals("sub-1", write.at("/state/agent").asText());
        assertEquals(
                "Write b.txt with the word hi", write.at("/state/agentTask").asText());
        assertEquals("Make b.txt", write.at("/state/userRequest").asText());
    }

    @Test
    void aMissingKeyStopsStartUp() throws Exception {
        Files.createDirectories(home.resolve(".jharness"));
        Files.writeString(Settings.userFile(home), settings("ask", ", \"apiKeyEnv\": \"JH_TEST_UNSET_REVIEWER_KEY\""));
        Settings settings = Settings.layered(home, ws, false, null).settings();
        ConfigException e = assertThrows(
                ConfigException.class,
                () -> Session.open(
                        home,
                        ws,
                        settings,
                        Session.Access.prompter(op -> Prompter.Answer.ONCE),
                        (bus, turns) -> ReplayProvider.ofReplies(List.of("done"), bus, turns)));
        assertTrue(e.getMessage().contains("secret JH_TEST_UNSET_REVIEWER_KEY is not set"), e.getMessage());
    }

    // Spec 075: the local reviewer, with a fake jharness-model-helper (a script that speaks the protocol).

    private Path fakeHelper(double answer) throws Exception {
        Path bin = Files.createDirectories(tmp.resolve("bin"));
        Path h = bin.resolve("jharness-model-helper");
        Files.writeString(h, """
                #!/bin/sh
                echo '{"event":"load","status":"ok","model":"laya-q8_0","kernel":"rust fake","loadMs":3}'
                while IFS= read -r line; do
                  id=$(printf '%s' "$line" | sed -n 's/.*"id":\\([0-9]*\\).*/\\1/p')
                  echo "{\\"id\\":$id,\\"answers\\":{\\"fits\\":{\\"noul\\":NOUL}},\\"ms\\":1}"
                done
                """.replace("NOUL", String.valueOf(answer)));
        Files.setPosixFilePermissions(h, java.nio.file.attribute.PosixFilePermissions.fromString("rwxr-xr-x"));
        return h;
    }

    /** A file with Laya's size, so the store counts it as downloaded. */
    private void fakeWeights() throws Exception {
        var store = new dev.jharness.net.models.ModelStore(dev.jharness.net.models.ModelStore.folder(home));
        Files.createDirectories(store.folder());
        try (var f = new java.io.RandomAccessFile(
                store.path(dev.jharness.net.models.LocalModels.LAYA).toFile(), "rw")) {
            f.setLength(dev.jharness.net.models.LocalModels.LAYA.bytes());
        }
    }

    private String localSettings(String mode) {
        return "{\"permissions\": {\"mode\": \"" + mode
                + "\"}, \"reviewer\": {\"enabled\": true, \"model\": \"local\"}}";
    }

    private String runLocal(Path helper, Prompter.Answer answer, String... replies) throws Exception {
        var before = Session.modelHelperLocator;
        Session.modelHelperLocator = w -> helper == null
                ? Optional.empty()
                : dev.jharness.process.Executables.modelHelper(helper.resolveSibling("jharness"), w);
        try {
            Files.createDirectories(home.resolve(".jharness"));
            Files.writeString(Settings.userFile(home), localSettings("auto"));
            Settings settings = Settings.layered(home, ws, false, null).settings();
            String line;
            Path log;
            try (Session s = Session.open(
                    home,
                    ws,
                    settings,
                    Session.Access.prompter(op -> {
                        asked.add(op.summary() + (op.detail().has("review") ? " [review]" : ""));
                        return answer;
                    }),
                    (bus, turns) -> replay = ReplayProvider.ofReplies(List.of(replies), bus, turns))) {
                line = s.describeReviewer();
                s.loop().turn("Write hello to a.txt", d -> {});
                log = s.logPath();
            }
            events = SessionLog.read(log);
            return line;
        } finally {
            Session.modelHelperLocator = before;
        }
    }

    private List<String> types() {
        return events.stream().map(e -> e.get("type").asText()).toList();
    }

    @Test
    void theLocalReviewerRunsTheHelper() throws Exception {
        fakeWeights();
        String line =
                runLocal(fakeHelper(0.9), Prompter.Answer.DENY, js("api.writeFile('a.txt', 'hello'); 'ok'"), "done");
        assertEquals(
                "Action reviewer: Laya on this machine · asks below 0.60 (0.15 for build, write), denies below 0.02 · rule checks on · nothing leaves the machine",
                line);
        assertTrue(events.stream()
                .filter(e -> e.get("type").asText().equals("reviewer.ready"))
                .findFirst()
                .orElseThrow()
                .get("checks")
                .asBoolean());
        JsonNode ready = events.stream()
                .filter(e -> e.get("type").asText().equals("reviewer.ready"))
                .findFirst()
                .orElseThrow();
        assertEquals(0.15, ready.at("/askBelowByKind/write").asDouble());
        assertEquals(0.6, ready.get("askBelow").asDouble());
        assertEquals("hello", Files.readString(ws.resolve("a.txt")));
        assertTrue(asked.isEmpty());
        assertTrue(reviewed.isEmpty(), "no System One server is called");
        assertTrue(
                types().containsAll(List.of(
                        "reviewer.ready", "reviewer.helper.started", "review.verdict", "reviewer.helper.stopped")),
                types().toString());
        JsonNode started = events.stream()
                .filter(e -> e.get("type").asText().equals("process.started")
                        && e.get("executable").asText().equals("jharness-model-helper"))
                .findFirst()
                .orElseThrow();
        assertFalse(started.get("network").asBoolean(), "the helper has no network");
        assertEquals("serve", started.get("args").get(0).asText());
        assertTrue(events.stream().noneMatch(e -> e.get("type").asText().startsWith("network.")), "nothing goes out");
    }

    @Test
    void theLocalReviewerDeniesALowScore() throws Exception {
        fakeWeights();
        runLocal(
                fakeHelper(0.01),
                Prompter.Answer.ONCE,
                js("try { api.writeFile('a.txt', 'x'); 'written' } catch (e) { e.message }"),
                "done");
        assertFalse(Files.exists(ws.resolve("a.txt")));
        assertTrue(asked.isEmpty());
        assertTrue(
                resultOf(1).contains("the action reviewer judged this action off-task (confidence 0.01)"), resultOf(1));
    }

    /** Spec 076: one score, two outcomes: a write at 0.30 is kept, a folder delete at 0.30 asks. */
    @Test
    void theThresholdDependsOnTheKind() throws Exception {
        fakeWeights();
        Files.createDirectories(ws.resolve("old"));
        Files.writeString(ws.resolve("old/x.txt"), "x");
        runLocal(
                fakeHelper(0.3),
                Prompter.Answer.DENY,
                js(
                        "api.writeFile('a.txt', 'hello'); try { api.deleteFolder('old'); 'deleted' } catch (e) { e.message }"),
                "done");
        assertEquals("hello", Files.readString(ws.resolve("a.txt")));
        assertTrue(Files.exists(ws.resolve("old/x.txt")));
        assertEquals(1, asked.size(), asked.toString());
        assertTrue(
                asked.getFirst().startsWith("delete folder old/")
                        && asked.getFirst().endsWith("[review]"),
                asked.toString());
    }

    @Test
    void withoutWeightsEveryReviewAsks() throws Exception {
        String line = runLocal(
                fakeHelper(0.9),
                Prompter.Answer.DENY,
                js("try { api.writeFile('a.txt', 'x'); 'written' } catch (e) { e.message }"),
                "done");
        assertEquals(
                "Action reviewer: Laya is not downloaded (run jharness models pull laya), so every review asks you",
                line);
        assertFalse(Files.exists(ws.resolve("a.txt")));
        assertEquals(
                List.of("write a.txt (1 byte) [review]"),
                asked.stream().map(a -> a.replace("bytes", "byte")).toList());
        JsonNode failed = events.stream()
                .filter(e -> e.get("type").asText().equals("review.failed"))
                .findFirst()
                .orElseThrow();
        assertEquals(
                "Laya is not downloaded (run jharness models pull laya)",
                failed.get("error").asText());
        assertTrue(types().stream().noneMatch(t -> t.startsWith("reviewer.helper")), "nothing to start");
    }

    @Test
    void withoutTheHelperEveryReviewAsks() throws Exception {
        fakeWeights();
        String line = runLocal(
                null,
                Prompter.Answer.DENY,
                js("try { api.writeFile('a.txt', 'x'); 'written' } catch (e) { e.message }"),
                "done");
        assertEquals(
                "Action reviewer: jharness-model-helper is not installed next to jharness (reinstall JHarness, or build it and copy it there: see the README), so every review asks you",
                line);
        assertEquals(1, asked.size());
    }
}
