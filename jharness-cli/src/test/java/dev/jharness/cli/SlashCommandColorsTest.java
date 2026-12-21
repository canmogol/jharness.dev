package dev.jharness.cli;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.agent.AgentLoop;
import dev.jharness.agent.Session;
import dev.jharness.config.Settings;
import dev.jharness.config.Theme;
import dev.jharness.config.Themes;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.sandbox.Checkpoints;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.jline.terminal.Terminal;
import org.jline.terminal.impl.ExternalTerminal;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 195: every listed slash command's output in the theme's colors on a live xterm, one test per command, and the
 * same words without any color with {@code NO_COLOR}. The theme is Dracula in 24-bit colors, whose roles all differ, so
 * each assertion names the role a piece of text is painted in.
 */
class SlashCommandColorsTest {

    static final Theme DRACULA = Themes.builtIn().get("dracula");
    static final Styler.Codes C = Styler.Codes.of(DRACULA, true);
    static final Map<String, String> TRUECOLOR = Map.of("COLORTERM", "truecolor");
    static final String SETTINGS = "{\"ui\": {\"theme\": \"dracula\"}}";
    /** A reply whose step writes {@code a.txt}. */
    static final String WRITE = "Writing it.\n```js\napi.writeFile('a.txt', 'new\\n')\n```";
    /** Any color or style escape (SGR) but a reset. */
    static final Pattern SGR = Pattern.compile("\u001b\\[([0-9;]*)m");

    /**
     * Wide enough that no line wraps, even with macOS's long temporary paths: a wrapped line is redrawn by spec 186's
     * {@link CommandWrap}, which keeps its colors but in the terminal's own form.
     */
    static final int COLUMNS = 600;

    /** Not typed: {@code /compact} as the browser's Compact button starts it. */
    static final String BROWSER_COMPACT = "(browser compact)";

    @TempDir
    Path tmp;

    final ByteArrayOutputStream screen = new ByteArrayOutputStream();

    private Terminal xterm(java.io.InputStream input) throws java.io.IOException {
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
                org.jline.terminal.Size.of(COLUMNS, 50));
    }

    /**
     * Runs a live TUI: each input is typed once the TUI is idle again, then {@code /exit}; the model's replies come from
     * {@code replies}, in the window {@code window} (0 for the replay provider's own).
     */
    private String run(Map<String, String> env, String settings, int window, List<String> replies, String... input)
            throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        Files.writeString(ws.resolve("a.txt"), "old\n");
        Tui[] h = new Tui[1];
        Session[] open = new Session[1];
        List<Object> script = new ArrayList<>();
        for (String i : input) {
            if (i.equals(BROWSER_COMPACT)) {
                // As BrowserControl's compact action starts it (spec 098).
                boolean[] started = {false};
                script.add((java.util.function.BooleanSupplier) () -> {
                    if (!started[0] && open[0] != null) {
                        synchronized (h[0].turns) {
                            h[0].startCompact(open[0]);
                        }
                        started[0] = true;
                    }
                    return started[0];
                });
            } else {
                script.add(i + "\r");
            }
            script.add(Keys.settled(() -> h[0]));
        }
        script.add("/exit\r");
        Keys keys = new Keys(script.toArray());
        h[0] = new Tui(xterm(keys), null, env);
        try (Session session = Session.open(
                home, ws, Settings.parse(settings, "t"), Session.Access.prompter(h[0].prompter()), (bus, turns) -> {
                    ReplayProvider p = ReplayProvider.ofReplies(replies, bus, turns);
                    return window > 0 ? p.contextWindow(window) : p;
                })) {
            open[0] = session;
            h[0].run(session);
        }
        keys.check();
        return screen.toString(StandardCharsets.UTF_8);
    }

    private String run(String... input) throws Exception {
        return run(TRUECOLOR, SETTINGS, 0, List.of(), input);
    }

    /** {@code text} on the screen right after {@code code}, so painted in that role. */
    private static void painted(String sc, String code, String text) {
        assertTrue(sc.contains(code + text), "not painted " + code.replace("\u001b", "\\e") + ": " + text + "\n" + sc);
    }

    /** {@code text} on the screen with no color right before it. */
    private static void unpainted(String sc, String text) {
        int at = sc.indexOf(text);
        assertTrue(at >= 0, text + "\n" + sc);
        Matcher m = SGR.matcher(sc.substring(Math.max(0, at - 30), at));
        String last = null;
        while (m.find()) {
            last = m.group(1);
        }
        assertTrue(last == null || last.equals("0") || last.isEmpty(), "painted " + last + ": " + text);
    }

    @Test
    void help() throws Exception {
        Files.createDirectories(tmp.resolve("home/.jharness/commands"));
        Files.writeString(tmp.resolve("home/.jharness/commands/hi.md"), "Say hi to $ARGUMENTS");
        String sc = run("/help");
        painted(sc, C.heading(), "Commands:");
        painted(sc, C.heading(), "Keys:");
        painted(sc, C.code(), "/agents NAME");
        painted(sc, C.code(), "/network");
        painted(sc, C.code(), "Shift+Tab");
        painted(sc, C.heading(), "Your commands:");
        painted(sc, C.code(), "/c-hi");
        unpainted(sc, "  list this session's subagents");
    }

    @Test
    void context() throws Exception {
        String sc = run("/context");
        painted(sc, C.heading(), "Context:");
        painted(sc, C.heading(), "Instructions:");
        painted(sc, C.dim(), " · compacts at about 26,214");
        assertFalse(sc.contains(C.warn() + "about "), "not nearly full: " + sc);
    }

    /** A system prompt bigger than half a small window: the count in the warning color. */
    @Test
    void contextNearlyFull() throws Exception {
        String sc = run(TRUECOLOR, SETTINGS, 2_000, List.of(), "/context");
        painted(sc, C.warn(), "about ");
        assertTrue(sc.contains(" of 2,000 tokens ("), sc);
    }

    @Test
    void model() throws Exception {
        String sc = run(
                TRUECOLOR,
                "{\"ui\": {\"theme\": \"dracula\"}, \"models\": {"
                        + "\"local\": {\"provider\": \"openai-compatible\", \"baseUrl\": \"http://127.0.0.1:1/v1\", \"model\": \"q\"},"
                        + "\"other\": {\"provider\": \"openai-compatible\", \"baseUrl\": \"http://127.0.0.1:1/v1\", \"model\": \"r\","
                        + " \"logBodies\": true}}}",
                0,
                List.of(),
                "/model",
                "/model nosuch",
                "/model other",
                "/model");
        painted(sc, C.code(), "local");
        painted(sc, C.dim(), "  bodies logged");
        painted(sc, C.error(), "unknown model profile \"nosuch\"");
        painted(sc, C.step(), "Model: other");
        painted(sc, C.heading(), "* other");
    }

    @Test
    void events() throws Exception {
        String sc = run("/events", "/events details", "/events loud");
        painted(sc, C.heading(), "Events:");
        painted(sc, C.code(), "steps");
        painted(sc, C.dim(), " (none, steps, details, all). Session log: ");
        painted(sc, C.code(), "details");
        painted(sc, C.warn(), "Usage: /events [none|steps|details|all]");
    }

    @Test
    void diff() throws Exception {
        String sc = run(
                TRUECOLOR, SETTINGS, 0, List.of(WRITE, "Done."), "/diff", "/mode accept-edits", "fix a.txt", "/diff");
        painted(sc, C.dim(), "No file changes in the last turn.");
        String after = sc.substring(sc.indexOf("No file changes in the last turn."));
        painted(after, C.removed(), "-old");
        painted(after, C.added(), "+new");
        painted(after, C.step(), "@@");
    }

    @Test
    void todos() throws Exception {
        String sc = run("/todos", "/todos add Write the tests", "/todos", "/todos done 9", "/todos nobody");
        painted(sc, C.dim(), "No todo list yet.");
        painted(sc, C.step(), "Changed main's todo list: ");
        painted(sc, C.dim(), "  1.");
        painted(sc, C.warn(), "/todos: ");
    }

    @Test
    void mode() throws Exception {
        String sc = run("/mode", "/mode loud", "/mode ask");
        painted(sc, C.heading(), "Mode:");
        painted(sc, C.code(), "ask");
        painted(sc, C.dim(), " (ask, accept-edits, plan or auto; Shift+Tab cycles ask, accept-edits and plan)");
        painted(sc, C.warn(), "Usage: /mode [ask|accept-edits|plan|auto]");
        painted(sc, C.dim(), "The mode is already ask.");
    }

    @Test
    void thinking() throws Exception {
        String sc = run("/thinking", "/thinking");
        painted(sc, C.heading(), "Thinking:");
        painted(sc, C.code(), "shown");
        painted(sc, C.code(), "hidden");
    }

    @Test
    void clear() throws Exception {
        String sc = run(TRUECOLOR, SETTINGS, 0, List.of("Hi."), "/clear", "hello", "/clear");
        painted(sc, C.dim(), "The conversation is already empty.");
        painted(sc, C.step(), "Cleared 2 messages from the conversation");
    }

    @Test
    void compact() throws Exception {
        String sc = run(TRUECOLOR, SETTINGS, 0, List.of("Hi.", "They said hello."), "/compact", "hello", "/compact");
        painted(sc, C.dim(), "Nothing to compact yet.");
        painted(sc, C.dim(), "Compacting…");
        painted(sc, C.step(), "Compacted the conversation: ");
    }

    /** Review R-01: a compaction the browser starts prints the terminal's lines, in the same colors. */
    @Test
    void compactFromTheBrowser() throws Exception {
        String sc = run(TRUECOLOR, SETTINGS, 0, List.of("Hi.", "They said hello."), "hello", BROWSER_COMPACT);
        painted(sc, C.dim(), "Compacting…");
        painted(sc, C.step(), "Compacted the conversation: ");
    }

    @Test
    void undo() throws Exception {
        String sc = run(TRUECOLOR, SETTINGS, 0, List.of(WRITE, "Done."), "/undo", "/mode accept-edits", "fix", "/undo");
        painted(sc, C.dim(), "Nothing to undo.");
        painted(sc, C.step(), "Undid turn 1. Restored a.txt.");
    }

    @Test
    void rewind() throws Exception {
        String sc = run(
                TRUECOLOR,
                SETTINGS,
                0,
                List.of(WRITE, "Done.", "Hi."),
                "/rewind",
                "/mode accept-edits",
                "fix",
                "/rewind 7",
                "/rewind 0",
                "hello",
                "/clear",
                "/rewind 0");
        painted(sc, C.warn(), "Usage: /rewind N [--force]. Turns: ");
        painted(sc, C.dim(), "Nothing to undo.");
        painted(sc, C.step(), "Undid turn 1. Restored a.txt.");
        painted(sc, C.error(), "turns up to ");
    }

    /** A foreground subagent that finished: idle, not running. */
    private static final List<String> SUBAGENT =
            List.of("```js\nJSON.parse(api.spawnAgent('one')).reply\n```", "One done.", "Both done.");

    @Test
    void stop() throws Exception {
        String sc = run(TRUECOLOR, SETTINGS, 0, SUBAGENT, "/stop", "/stop all", "go", "/stop sub-1", "/stop nobody");
        painted(sc, C.warn(), "Usage: /stop NAME|all. Running: none");
        painted(sc, C.dim(), "No subagents are running.");
        painted(sc, C.warn(), "sub-1 isn't running. Running: none");
        painted(sc, C.warn(), "nobody isn't running. Running: none");
    }

    @Test
    void close() throws Exception {
        String sc =
                run(TRUECOLOR, SETTINGS, 0, SUBAGENT, "/close", "/close idle", "go", "/close sub-1", "/close sub-1");
        painted(sc, C.warn(), "Usage: /close NAME|idle. Idle: none");
        painted(sc, C.dim(), "No idle subagents to close.");
        painted(sc, C.step(), "Closed sub-1.");
        painted(sc, C.warn(), "sub-1 was already closed");
    }

    /** With {@code NO_COLOR} every command's output is there, word for word, with no color at all. */
    @Test
    void plainWithColorOff() throws Exception {
        String sc = run(
                Map.of("NO_COLOR", "1", "COLORTERM", "truecolor"),
                SETTINGS,
                0,
                List.of(WRITE, "Done.", "Hi.", "They said hello."),
                "/help",
                "/context",
                "/model",
                "/events",
                "/events loud",
                "/todos add Write the tests",
                "/todos",
                "/mode",
                "/thinking",
                "/stop",
                "/close idle",
                "/mode accept-edits",
                "fix",
                "/diff",
                "/rewind",
                "/undo",
                "hello",
                "/compact",
                "/clear");
        Matcher m = SGR.matcher(sc);
        while (m.find()) {
            assertTrue(m.group(1).isEmpty() || m.group(1).equals("0"), "a color with NO_COLOR: " + m.group());
        }
        for (String text : List.of(
                "Commands:\n",
                "  /agents         list this session's subagents",
                "Context: about ",
                "Instructions: none",
                "No model profiles in settings.json.",
                "Events: steps (none, steps, details, all). Session log:",
                "Usage: /events [none|steps|details|all]",
                "Changed main's todo list: ",
                "  1.  ☐ Write the tests",
                "Mode: ask (ask, accept-edits, plan or auto; Shift+Tab cycles ask, accept-edits and plan)",
                "Thinking: shown",
                "Usage: /stop NAME|all. Running: none",
                "No idle subagents to close.",
                "-old",
                "+new",
                "Usage: /rewind N [--force]. Turns: [1]",
                "Undid turn 1. Restored a.txt.",
                "Compacted the conversation: ",
                "Cleared ")) {
            assertTrue(sc.replace("\r", "").contains(text), text + "\n" + sc);
        }
    }

    /** With color off, each piece is the plain line the command printed before spec 195. */
    @Test
    void colorOffKeepsTheLines() throws Exception {
        Styler plain = new Styler(false, true);
        plain.theme(DRACULA);
        String help = Tui.wrapHelp(Tui.HELP, 80);
        assertEquals(help, CommandStyle.help(plain, help));
        var profile = Settings.parse(
                        "{\"models\": {\"p\": {\"provider\": \"openai-compatible\", \"baseUrl\":"
                                + " \"http://127.0.0.1:1/v1\", \"model\": \"m\", \"logBodies\": true}}}",
                        "t")
                .models()
                .all()
                .get("p");
        String row = CommandRouter.profileLine("p", profile, true);
        assertEquals(row, CommandStyle.profile(plain, row, true));
        assertEquals("Mode: ask (x)", CommandStyle.field(plain, "Mode:", "ask", " (x)"));
        assertEquals(
                "Instructions: a\u001b",
                CommandStyle.labeled(plain, "Instructions: a\u001b").replace("\\e", "\u001b"));
    }

    /** Nearly full from D-077's window threshold, compaction on or off, not from a price tier's lower one. */
    @Test
    void nearlyFullIsTheWindowThreshold() {
        Styler s = new Styler(true, true);
        s.theme(DRACULA);
        var below = new AgentLoop.ContextUsage(25_000, 32_768, 0, 0.8, true, false, 0, 0, false);
        var at = new AgentLoop.ContextUsage(26_214, 32_768, 0, 0.8, false, false, 0, 0, false);
        var tier = new AgentLoop.ContextUsage(25_000, 1_000_000, 0, 0.8, true, false, 0, 20_000, true);
        assertFalse(CommandStyle.nearlyFull(below));
        assertTrue(CommandStyle.nearlyFull(at));
        assertFalse(CommandStyle.nearlyFull(tier));
        assertTrue(CommandStyle.context(s, at).contains(C.warn() + "26,214 of 32,768 tokens (80%)"));
        assertFalse(CommandStyle.context(s, below).contains(C.warn()));
        assertEquals(
                "Context: 26,214 of 32,768 tokens (80%) · automatic compaction is off",
                CommandStyle.context(new Styler(false), at));
    }

    /** {@code /undo} and {@code /rewind}: in full in the step color; partly, or not at all, in the warning color. */
    @Test
    void restoreOutcomes() {
        Styler s = new Styler(true, true);
        s.theme(DRACULA);
        var done = new Checkpoints.Restore(true, List.of("a.txt"), List.of(), List.of(), List.of(), List.of(1));
        var git = new Checkpoints.Restore(true, List.of("a.txt"), List.of(), List.of(), List.of("commit"), List.of(1));
        var refused = new Checkpoints.Restore(false, List.of(), List.of("a.txt"), List.of(), List.of(), List.of(1));
        var none = new Checkpoints.Restore(true, List.of(), List.of(), List.of(), List.of(), List.of());
        assertTrue(CommandStyle.restore(s, done).startsWith(C.step()));
        assertTrue(CommandStyle.restore(s, git).startsWith(C.warn()));
        assertTrue(CommandStyle.restore(s, refused).startsWith(C.warn()));
        assertTrue(CommandStyle.restore(s, none).startsWith(C.dim()));
    }
}
