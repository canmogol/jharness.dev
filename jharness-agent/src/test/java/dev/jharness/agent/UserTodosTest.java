package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.Settings;
import dev.jharness.events.SessionLog;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.security.Prompter;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 091: the user changes an agent's todo list, and the agent is told. */
class UserTodosTest {

    @TempDir
    Path tmp;

    ReplayProvider replay;

    private Session open(String... replies) throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        return Session.open(
                home,
                ws,
                Settings.defaults(),
                Session.Access.prompter(op -> Prompter.Answer.ONCE),
                (bus, turns) -> replay = ReplayProvider.ofReplies(List.of(replies), bus, turns));
    }

    private static String js(String code) {
        return "```js\n" + code + "\n```";
    }

    /** When the agent sets its list, the user changes it from another thread while the agent's code still runs. */
    private static void onAgentTodos(Session s, String agent, Runnable change) {
        boolean[] once = {false};
        s.bus().subscribe(e -> {
            if (e.type().equals("todo.updated") && e.agent().equals(agent) && !once[0]) {
                once[0] = true;
                Thread.ofPlatform().start(change);
            }
        });
    }

    private static final String SET_AND_WAIT =
            "api.todos([{text: 'read the code', status: 'done'}, 'write the fix']);\n"
                    + "const t = Date.now(); while (Date.now() - t < 700) {}\n'set'";

    @Test
    void aChangeDuringATurnReachesTheMainAgentWithItsNextResult() throws Exception {
        Path log;
        try (Session s = open(js(SET_AND_WAIT), "ok")) {
            onAgentTodos(s, "main", () -> s.changeTodos("main", "add", "run the tests"));
            s.loop().turn("go", d -> {});
            assertEquals(
                    List.of("done read the code", "pending write the fix", "pending run the tests"),
                    s.todos("main").stream().map(i -> i[0] + " " + i[1]).toList());
            log = s.logPath();
        }
        String result = replay.requests().get(1).messages().getLast().content();
        assertTrue(
                result.startsWith("Result of your code:")
                        && result.contains("[The user changed your todo list: added \"run the tests\". "
                                + "Keep this change when you update the list. It is now:\n1. [done] read the code\n2. [pending] write the fix\n"
                                + "3. [pending] run the tests]"),
                result);
        List<JsonNode> updates = SessionLog.read(log).stream()
                .filter(e -> e.get("type").asText().equals("todo.updated"))
                .toList();
        assertEquals(
                List.of("agent", "user"),
                updates.stream().map(e -> e.get("by").asText()).toList());
    }

    @Test
    void aChangeBetweenTurnsComesWithTheNextPromptOnce() throws Exception {
        try (Session s = open(js("api.todos(['a', 'b', 'c'])"), "ok", "ok again", "and again")) {
            s.loop().turn("go", d -> {});
            assertEquals("marked 1 \"a\" done", s.changeTodos("main", "done", "1"));
            assertEquals("removed 2 \"b\"", s.changeTodos("main", "remove", "2"));
            s.loop().turn("next", d -> {});
            s.loop().turn("last", d -> {});
        }
        String next = replay.requests().get(2).messages().getLast().content();
        assertTrue(
                next.contains("marked 1 \"a\" done") && next.contains("removed 2 \"b\"") && next.endsWith("next"),
                next);
        assertTrue(next.contains("1. [done] a\n2. [pending] c]"), next);
        assertEquals("last", replay.requests().get(3).messages().getLast().content(), "each note is sent once");
    }

    @Test
    void aSubagentIsToldToo() throws Exception {
        try (Session s =
                open(js("JSON.parse(api.spawnAgent({task: 'fix it'})).reply"), js(SET_AND_WAIT), "fixed", "done")) {
            onAgentTodos(s, "sub-1", () -> s.changeTodos("sub-1", "done", "2"));
            s.loop().turn("go", d -> {});
            assertEquals("done", s.todos("sub-1").get(1)[0]);
        }
        String sub = replay.requests().get(2).messages().getLast().content();
        assertTrue(sub.contains("[The user changed your todo list: marked 2 \"write the fix\" done."), sub);
        assertFalse(
                replay.requests().get(3).messages().getLast().content().contains("todo list"),
                "the main agent isn't told");
    }

    @Test
    void badChangesSayWhy() throws Exception {
        try (Session s = open(js("api.todos(['a'])"), "ok")) {
            s.loop().turn("go", d -> {});
            assertEquals(
                    "no item 3; the list has 1 to 1",
                    assertThrows(IllegalArgumentException.class, () -> s.changeTodos("main", "done", "3"))
                            .getMessage());
            assertEquals(
                    "done needs the item's number, 1 to 1",
                    assertThrows(IllegalArgumentException.class, () -> s.changeTodos("main", "done", "x"))
                            .getMessage());
            assertEquals(
                    "add needs the todo's text",
                    assertThrows(IllegalArgumentException.class, () -> s.changeTodos("main", "add", " "))
                            .getMessage());
            assertEquals(
                    "the actions are add TEXT, done N and remove N",
                    assertThrows(IllegalArgumentException.class, () -> s.changeTodos("main", "edit", "1"))
                            .getMessage());
            assertEquals(
                    "no agent sub-9 in this session",
                    assertThrows(IllegalArgumentException.class, () -> s.changeTodos("sub-9", "add", "x"))
                            .getMessage());
            assertEquals(
                    "main has no todo list",
                    assertThrows(IllegalArgumentException.class, () -> {
                                s.changeTodos("main", "remove", "1");
                                s.changeTodos("main", "remove", "1");
                            })
                            .getMessage());
        }
    }
}
