package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.config.Settings;
import dev.jharness.events.Event;
import dev.jharness.events.SessionLog;
import dev.jharness.llm.ChatMessage;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.security.DefaultGate;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class AgentLoopTest {

    @TempDir
    Path tmp;

    Session session;
    ReplayProvider replay;
    final List<Event> events = new ArrayList<>();

    private Session open(String settingsJson, String... replies) throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        Files.createDirectories(ws.resolve("src"));
        Files.writeString(ws.resolve("src/App.java"), "class App {\n  int answer() { return 41; }\n}\n");
        Settings s = Settings.parse(settingsJson, "test");
        session = Session.open(tmp.resolve("home"), ws, s, Session.Access.gate(new DefaultGate()), (bus, turns) -> {
            replay = ReplayProvider.ofReplies(List.of(replies), bus, turns);
            return replay;
        });
        session.bus().subscribe(events::add);
        return session;
    }

    @AfterEach
    void tearDown() throws Exception {
        if (session != null) {
            session.close();
        }
    }

    private String lastUserMessage(int request) {
        List<ChatMessage> m = replay.requests().get(request).messages();
        return m.getLast().content();
    }

    @Test
    void runsTheBlockAndSendsTheResultBack() throws Exception {
        open("{}", "Let me read it.\n```js\napi.readFile('src/App.java')\n```", "The answer method returns 41.");
        TurnResult r = session.loop().turn("What does answer return?", d -> {});
        assertEquals("done", r.stopReason());
        assertEquals(1, r.steps());
        assertEquals("The answer method returns 41.", r.reply());
        String fed = lastUserMessage(1);
        assertTrue(fed.startsWith(AgentLoop.RESULT_PREFIX), fed);
        assertTrue(fed.contains("return 41"), fed);
        assertTrue(replay.requests().getFirst().system().contains("declare const api"));
        assertEquals(
                List.of("turn.started", "loop.code", "loop.result", "turn.completed"),
                events.stream()
                        .map(Event::type)
                        .filter(t -> t.startsWith("turn.") || t.startsWith("loop."))
                        .toList());
        assertTrue(events.stream().allMatch(e -> e.turn() == 1));
    }

    @Test
    void errorsGoBackWithLineNumbersAndTheNextStepIsFresh() throws Exception {
        open("{}", "```js\nglobalThis.left = 1;\nconst a = 1;\nnull.x;\n```", "```js\ntypeof left\n```", "ok");
        TurnResult r = session.loop().turn("go", d -> {});
        assertEquals(2, r.steps());
        String first = lastUserMessage(1);
        assertTrue(first.contains("Error at line 3"), first);
        assertTrue(lastUserMessage(2).contains("Result: undefined"), lastUserMessage(2));
        List<Event> results =
                events.stream().filter(e -> e.type().equals("loop.result")).toList();
        assertEquals("error", results.get(0).body().get("status").asText());
        assertEquals(3, results.get(0).body().get("line").asInt());
        assertFalse(
                results.get(0).body().get("error").asText().isBlank(),
                results.get(0).body().toString());
        assertFalse(results.get(1).body().has("error"), results.get(1).body().toString());
        assertFalse(results.get(1).body().has("line"));
    }

    @Test
    void limitsGoBackWithTheLimitName() throws Exception {
        open("{\"sandbox\":{\"main\":{\"sandbox.MaxCPUTime\":\"1s\"}}}", "```js\nwhile (true) {}\n```", "stopping");
        session.loop().turn("spin", d -> {});
        assertTrue(lastUserMessage(1).contains("sandbox.MaxCPUTime"), lastUserMessage(1));
        assertTrue(events.stream()
                .anyMatch(e -> e.type().equals("loop.result")
                        && e.body().get("status").asText().equals("limit")
                        && e.body().has("error")));
    }

    private List<Event> of(String type) {
        return events.stream().filter(e -> e.type().equals(type)).toList();
    }

    /** Spec 083, spec 221 AC-03, AC-04: code that didn't run gets two reminders, then the turn ends with no_action. */
    @Test
    void codeThatDidntRunGetsTwoReminders() throws Exception {
        String miss = "const r = api.readFile('src/App.java');\nr.length\n```\n```";
        open(
                "{}",
                miss,
                "```ts\napi.readFile('src/App.java').length\n```",
                "```js\napi.readFile('src/App.java').length\n```",
                "It has 47 characters.",
                miss,
                miss,
                "api.readFile('src/App.java') again",
                "spare");
        TurnResult r = session.loop().turn("How long is App.java?", d -> {});
        assertEquals("done", r.stopReason());
        assertNull(r.error());
        assertEquals(1, r.steps(), "a reminder isn't a step");
        assertEquals("It has 47 characters.", r.reply());
        assertTrue(
                lastUserMessage(1).startsWith(AgentLoop.UNRUN_PREFIX + "code outside a code block)"),
                lastUserMessage(1));
        assertTrue(
                lastUserMessage(2).startsWith(AgentLoop.UNRUN_PREFIX + "a code block marked ts, not js)"),
                lastUserMessage(2));
        assertEquals(
                List.of("code outside a code block 1", "a code block marked ts, not js 2"),
                of("loop.nudged").stream()
                        .map(e ->
                                e.body().get("reason").asText() + " " + e.body().path("attempt"))
                        .toList());
        assertFalse(of("loop.code").getFirst().body().has("fence"), "a js block of its own");

        TurnResult again = session.loop().turn("And now?", d -> {});
        assertEquals("no_action", again.stopReason());
        assertEquals("the last reply's code didn't run: code outside a code block", again.error());
        assertEquals(0, again.steps());
        assertEquals("api.readFile('src/App.java') again", again.reply());
        assertEquals(4, of("loop.nudged").size(), "two a turn");
        Event end = of("turn.completed").getLast();
        assertEquals("no_action", end.body().get("stopReason").asText());
        assertEquals(again.error(), end.body().get("error").asText());
        assertEquals(1, replay.remaining());
    }

    /** Spec 221, AC-03: the reminders count from the start after a block has run. */
    @Test
    void remindersCountAgainAfterARun() throws Exception {
        String miss = "```\napi.readFile('src/App.java')\n```";
        open("{}", miss, miss, "```js\n1\n```", miss, miss, "```js\n2\n```", miss, miss, miss, "spare");
        TurnResult r = session.loop().turn("go", d -> {});
        assertEquals("no_action", r.stopReason(), "after steps too, when the last reply's code never ran");
        assertEquals(2, r.steps());
        assertEquals(
                List.of(1, 2, 1, 2, 1, 2),
                of("loop.nudged").stream()
                        .map(e -> e.body().path("attempt").asInt())
                        .toList());
        assertEquals(1, replay.remaining());
    }

    /** Spec 221, AC-04: a reminded model that answers without code has finished. */
    @Test
    void anAnswerAfterAReminderIsDone() throws Exception {
        open("{}", "```\napi.readFile('src/App.java')\n```", "That was only an example.");
        TurnResult r = session.loop().turn("How do I read a file?", d -> {});
        assertEquals("done", r.stopReason());
        assertEquals(0, r.steps());
        assertEquals(1, of("loop.nudged").size());
    }

    /** An answer that shows the user's own client is an answer: no reminder, and done. */
    @Test
    void anAnswerAboutTheUsersOwnApiIsDone() throws Exception {
        open("{}", "Your client is called like this:\n```ts\nconst users = await api.get('/users');\n```", "spare");
        TurnResult r = session.loop().turn("How do I call our client?", d -> {});
        assertEquals("done", r.stopReason());
        assertTrue(of("loop.nudged").isEmpty());
        assertEquals(1, replay.remaining());
    }

    /** Spec 221, AC-01: code that lacks only its opening line runs, and its result goes to the model. */
    @Test
    void codeWithoutItsOpeningLineRuns() throws Exception {
        open(
                "{}",
                "I'll read it.\nconst t = api.readFile('src/App.java');\nt.split('\\n')[0]\n```",
                "const t = = api.readFile('src/App.java');\n```",
                "It starts with class App.");
        TurnResult r = session.loop().turn("How does it start?", d -> {});
        assertEquals("done", r.stopReason());
        assertEquals(2, r.steps());
        assertTrue(lastUserMessage(1).startsWith(AgentLoop.RESULT_PREFIX), lastUserMessage(1));
        assertTrue(lastUserMessage(1).contains("class App {"), lastUserMessage(1));
        assertTrue(lastUserMessage(2).contains("SyntaxError"), "code that doesn't parse fails as in any block");
        assertTrue(of("loop.nudged").isEmpty());
        for (Event e : of("loop.code")) {
            assertEquals("missing", e.body().path("fence").asText());
        }
        assertEquals(2, of("loop.code").getFirst().body().get("lines").asInt(), "without the prose");
    }

    @Test
    void proseAboutCodeEndsTheTurn() throws Exception {
        open("{}", "I read it with api.readFile and it returns 41.");
        TurnResult r = session.loop().turn("go", d -> {});
        assertEquals("done", r.stopReason());
        assertTrue(events.stream().noneMatch(e -> e.type().equals("loop.nudged")));
    }

    @Test
    void stopsAtMaxSteps() throws Exception {
        open("{\"agent\":{\"maxSteps\":2}}", "```js\n1\n```", "```js\n2\n```", "```js\n3\n```");
        TurnResult r = session.loop().turn("loop", d -> {});
        assertEquals("max_steps", r.stopReason());
        assertEquals(2, r.steps());
        assertEquals(0, replay.remaining());
    }

    @Test
    void modelErrorsEndTheTurn() throws Exception {
        open("{}", "```js\n1\n```");
        TurnResult r = session.loop().turn("go", d -> {});
        assertEquals("error", r.stopReason());
        assertTrue(r.error().contains("no more replies"));
        var done = events.stream()
                .filter(e -> e.type().equals("turn.completed"))
                .findFirst()
                .orElseThrow();
        assertEquals("error", done.body().get("stopReason").asText());
    }

    @Test
    void resultsAreCapped() throws Exception {
        open("{\"timeouts\":{\"outputChars\":100}}", "```js\n'x'.repeat(1000) + 'END'\n```", "ok");
        session.loop().turn("big", d -> {});
        String fed = lastUserMessage(1);
        assertTrue(fed.contains("characters cut"), fed);
        assertTrue(fed.endsWith("END"), fed);
        assertTrue(fed.length() < 200, String.valueOf(fed.length()));
    }

    @Test
    void laterBlocksDontRunAndTheModelIsTold() throws Exception {
        open(
                "{}",
                "```js\n'first'\n```\nand\n```js\n'second'\n```\n```javascript\n'third'\n```",
                "```js\n'second'\n```",
                "done");
        TurnResult r = session.loop().turn("go", d -> {});
        assertEquals("done", r.stopReason());
        assertEquals(2, r.steps());
        String fed = lastUserMessage(1);
        assertTrue(fed.contains("first"), fed);
        assertFalse(fed.contains("third"), fed);
        assertTrue(
                fed.endsWith("\n\nNote: your reply had 2 more js block(s) after the first; they did not run. "
                        + "Send the next one in your next reply."),
                fed);
        assertFalse(lastUserMessage(2).contains("Note:"), lastUserMessage(2));
        List<Event> code =
                events.stream().filter(e -> e.type().equals("loop.code")).toList();
        assertEquals(2, code.get(0).body().get("ignoredBlocks").asInt());
        assertFalse(code.get(1).body().has("ignoredBlocks"), code.get(1).body().toString());
    }

    @Test
    void theNoteIsNeverCut() throws Exception {
        open("{\"timeouts\":{\"outputChars\":100}}", "```js\n'x'.repeat(1000) + 'END'\n```\n```js\n'next'\n```", "ok");
        session.loop().turn("big", d -> {});
        String fed = lastUserMessage(1);
        assertTrue(fed.contains("characters cut"), fed);
        assertTrue(fed.contains("END\n\nNote: your reply had 1 more js block(s)"), fed);
        assertTrue(fed.endsWith("Send the next one in your next reply."), fed);
    }

    @Test
    void conversationAndTurnNumbersCarryAcrossTurns() throws Exception {
        open("{}", "first answer", "second answer");
        session.loop().turn("one", d -> {});
        List<String> deltas = new ArrayList<>();
        session.loop().turn("two", deltas::add);
        assertEquals(List.of("second answer"), deltas);
        assertEquals(4, session.loop().conversation().size());
        assertEquals(3, replay.requests().get(1).messages().size());
        assertTrue(events.stream()
                .filter(e -> e.type().equals("turn.started"))
                .map(Event::turn)
                .toList()
                .equals(List.of(1, 2)));
        var logged = SessionLog.read(session.logPath());
        assertEquals("session.started", logged.getFirst().get("type").asText());
    }

    @Test
    void codeInThinkingNeverRuns() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        List<com.fasterxml.jackson.databind.JsonNode> lines = List.of(dev.jharness.events.Json.object()
                .put("thinking", "Plan:\n```js\napi.writeFile('src/App.java', 'gone')\n```\n")
                .put("reply", "Nothing to change."));
        session = Session.open(
                tmp.resolve("home"),
                ws,
                Settings.parse("{}", "t"),
                Session.Access.gate(new DefaultGate()),
                (bus, turns) -> {
                    replay = new ReplayProvider(lines, bus, turns);
                    return replay;
                });
        session.bus().subscribe(events::add);
        TurnResult r = session.loop().turn("anything?", d -> {});
        assertEquals("done", r.stopReason());
        assertEquals(0, r.steps());
        assertTrue(events.stream().noneMatch(e -> e.type().equals("loop.code")));
        assertTrue(events.stream().anyMatch(e -> e.type().equals("model.thinking_delta")));
        Event done = events.stream()
                .filter(e -> e.type().equals("model.completed"))
                .findFirst()
                .orElseThrow();
        assertTrue(done.body().get("thinking").asText().contains("api.writeFile"));
        assertFalse(
                session.loop().conversation().stream().anyMatch(m -> m.content().contains("api.writeFile")),
                "thinking is not sent back to the model");
    }
}
