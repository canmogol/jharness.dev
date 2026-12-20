package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.agent.Session;
import dev.jharness.config.Settings;
import dev.jharness.llm.ReplayProvider;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.jline.terminal.Terminal;
import org.jline.terminal.impl.DumbTerminal;
import org.jline.terminal.impl.ExternalTerminal;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 176 (D-212): {@code /events}' four levels in the terminal, and {@code /follow all}. */
class TuiEventLevelsTest {

    @TempDir
    Path tmp;

    final ByteArrayOutputStream screen = new ByteArrayOutputStream();

    private Terminal terminal(String input) throws Exception {
        Terminal t = new DumbTerminal(
                "test",
                "dumb",
                new ByteArrayInputStream(input.getBytes(StandardCharsets.UTF_8)),
                screen,
                StandardCharsets.UTF_8);
        t.setSize(org.jline.terminal.Size.of(200, 50));
        return t;
    }

    private Terminal xterm(java.io.InputStream input) throws Exception {
        var raw = new org.jline.terminal.Attributes();
        raw.setInputFlag(org.jline.terminal.Attributes.InputFlag.ICRNL, false);
        return new ExternalTerminal(
                null,
                "test",
                "xterm-256color",
                input,
                screen,
                StandardCharsets.UTF_8,
                Terminal.SignalHandler.SIG_DFL,
                false,
                raw,
                org.jline.terminal.Size.of(200, 50));
    }

    private String screen() {
        return screen.toString(StandardCharsets.UTF_8);
    }

    private static String plain(String s) {
        return s.replaceAll("\u001b(\\[[0-9;?>]*[a-zA-Z]|[78=>])", "");
    }

    private Session replaySession(Path home, Path ws, String settingsJson, Tui tui, String... replies)
            throws Exception {
        return Session.open(
                home,
                ws,
                Settings.parse(settingsJson, "t"),
                Session.Access.prompter(tui.prompter()),
                (bus, turns) -> ReplayProvider.ofReplies(List.of(replies), bus, turns));
    }

    /** AC-02: the four levels, the usage for others, and what each says. */
    @Test
    void eventsTakesTheFourLevels() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        Tui tui = new Tui(
                terminal(
                        "/events\n/events details\n/events loud\n/events all\n/events none\n/events steps\n/help\n/exit\n"),
                null);
        Path log;
        try (Session session = replaySession(tmp.resolve("home"), ws, "{}", tui, "hi")) {
            log = session.logPath();
            tui.run(session);
        }
        String sc = screen();
        // Spec 186: command output wraps at words, so a long log path starts a line of its own.
        assertTrue(
                sc.replaceAll("\\s+", " ").contains("Events: steps (none, steps, details, all). Session log: " + log),
                sc);
        assertTrue(sc.contains("Events: details (steps, and each api call, permission decision and process)"), sc);
        assertTrue(sc.contains("Usage: /events [none|steps|details|all]"), sc);
        assertTrue(sc.contains("Events: all (every event)"), sc);
        assertTrue(sc.contains("Events: none (replies and questions: no code blocks the agent runs, no steps)"), sc);
        assertTrue(
                sc.contains(
                        "/events LEVEL   none (replies and questions), steps, details (also api calls, permissions, processes) or all"),
                sc);
        assertTrue(sc.contains("/follow all     watch main and every subagent in one stream"), sc);
    }

    /** AC-02, AC-07: Tab offers the four levels, and /follow's main, each subagent, all. */
    @Test
    void tabOffersTheSameChoicesAsTheBrowser() throws Exception {
        Path home = tmp.resolve("home2");
        Path ws = Files.createDirectories(tmp.resolve("ws2"));
        try (Session s = Session.open(
                home,
                ws,
                Settings.parse("{}", "t"),
                Session.Access.prompter(op -> dev.jharness.security.Prompter.Answer.ONCE),
                (bus, turns) -> ReplayProvider.ofReplies(
                        List.of("```js\napi.spawnAgent({task: 'a'})\n```", "Sub done.", "Main done."), bus, turns))) {
            assertEquals(List.of("none", "steps", "details", "all"), Tui.argChoices("/events", List.of(), s));
            assertEquals(List.of("main", "all"), Tui.argChoices("/follow", List.of(), s), "no subagents yet");
            s.turn("go", d -> {});
            assertEquals(List.of("main", "sub-1", "all"), Tui.argChoices("/follow", List.of(), s));
            assertEquals(List.of(), Tui.argChoices("/follow", List.of("all"), s));
        }
    }

    /** AC-03: details adds the api call, permission and process lines; steps doesn't show them; all shows every event. */
    @Test
    void detailsShowsApiCallsAndPermissions() throws Exception {
        for (String level : List.of("steps", "details", "all")) {
            screen.reset();
            Path ws = Files.createDirectories(tmp.resolve("ws-" + level));
            Tui tui = new Tui(terminal("/events " + level + "\ngo\n/exit\n"), null);
            try (Session session = replaySession(
                    tmp.resolve("home-" + level),
                    ws,
                    "{\"permissions\": {\"mode\": \"accept-edits\"}}",
                    tui,
                    "```js\napi.writeFile('a.txt', 'x\\n')\n```",
                    "Wrote it.")) {
                tui.run(session);
            }
            String sc = screen();
            assertTrue(sc.contains("▸ step 1: ok"), level + ": " + sc);
            boolean details = !level.equals("steps");
            assertEquals(details, sc.contains("▸ api writeFile"), level + ": " + sc);
            assertEquals(details, sc.contains("▸ allowed: "), level + ": " + sc);
            assertEquals(level.equals("all"), sc.contains("· [main] model.request"), level + ": " + sc);
        }
    }

    /** AC-03: none shows the reply and the diff, no steps. */
    @Test
    void noneShowsRepliesOnly() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws-none"));
        Tui tui = new Tui(terminal("/events none\ngo\n/exit\n"), null);
        try (Session session = replaySession(
                tmp.resolve("home-none"),
                ws,
                "{\"permissions\": {\"mode\": \"accept-edits\"}}",
                tui,
                "Writing.\n```js\napi.writeFile('a.txt', 'x\\n')\n```",
                "Wrote it.")) {
            tui.run(session);
        }
        String sc = screen();
        assertTrue(sc.contains("Wrote it."), sc);
        assertTrue(sc.contains("+x"), "the diff shows: " + sc);
        assertFalse(sc.contains("▸ step 1"), sc);
        assertFalse(sc.contains("▸ api "), sc);
    }

    /**
     * AC-06: /follow all during the main turn shows main's lines untagged and the subagent's tagged, its reply a line at a
     * time; the prompt keeps reading (the command works during the turn); Esc goes back to the main view.
     */
    @Test
    void followAllShowsEveryAgentTagged() throws Exception {
        Path ws = Files.createDirectories(tmp.resolve("ws-all"));
        Tui[] ref = new Tui[1];
        Keys keys = new Keys(
                "go\r",
                (java.util.function.BooleanSupplier) () -> screen().contains("[sub-1] started"),
                "/follow all\r",
                (java.util.function.BooleanSupplier) () -> screen().contains("Following all agents"),
                (java.util.function.BooleanSupplier) () -> plain(screen()).contains("▸ [sub-1] done after"),
                (java.util.function.BooleanSupplier) () -> plain(screen()).contains("Started it."),
                Keys.settled(() -> ref[0]),
                "\u001b",
                (java.util.function.BooleanSupplier) () -> screen().contains("Stopped following all agents"),
                "/follow main\r",
                Keys.pause(300),
                "/exit\r");
        Tui tui = new Tui(xterm(keys), null, java.util.Map.of());
        ref[0] = tui;
        try (Session session = replaySession(
                tmp.resolve("home-all"),
                ws,
                "{\"agent\": {\"autoTurns\": 0}}",
                tui,
                // The replies come from one queue in the order they're asked for. Main's step waits until the subagent
                // has
                // finished (its 2 s step, then its reply), so main's reply comes last: after /follow all, which is
                // typed as
                // soon as the subagent starts. Before, main replied while the subagent's step still ran, sometimes
                // before
                // /follow all was typed, and the reply landed outside the followed view.
                "```js\napi.spawnAgent({task: 'count to two', background: true});\n"
                        + "const sub = () => JSON.parse(api.agents())[0];\n"
                        + "for (let i = 0; i < 400 && (sub().steps < 1 || sub().status === 'running'); i++) { const t = Date.now(); while (Date.now() - t < 50) {} }\n'ok'\n```",
                "```js\nconst t = Date.now(); while (Date.now() - t < 2000) {}\n'slept'\n```",
                "Sub says hi.\nAll done.",
                "Started it.")) {
            tui.run(session);
        }
        keys.check();
        String sc = plain(screen());
        int from = sc.indexOf("Following all agents: main and each subagent, live");
        assertTrue(from > 0, sc);
        assertTrue(sc.contains("Esc or /follow main goes back to the main view."), sc);
        String watched = sc.substring(from, sc.indexOf("Stopped following all agents"));
        assertTrue(watched.contains("▸ [sub-1] step 1: ok"), watched);
        assertTrue(watched.contains("[sub-1] Sub says hi."), "a subagent's reply, a tagged line at a time: " + watched);
        assertTrue(watched.contains("[sub-1] All done."), watched);
        assertTrue(watched.contains("Started it."), "main's reply too: " + watched);
        assertFalse(sc.contains("Started it.Started it."), "main's reply streams once, from its turn: " + watched);
        assertFalse(watched.contains("[main]"), "main's lines are untagged: " + watched);
        assertTrue(
                sc.contains("Stopped following all agents; back to the main view (/follow all to watch them again)."),
                sc);
        assertTrue(
                sc.contains("Showing the main view (/follow all shows every agent)."),
                "/follow main when already there: " + sc);
        assertFalse(
                sc.contains("can't run during the main agent's turn"), "/follow all doesn't wait for the turn: " + sc);
    }
}
