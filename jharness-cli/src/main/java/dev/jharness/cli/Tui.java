package dev.jharness.cli;

import dev.jharness.agent.Session;
import dev.jharness.agent.TurnResult;
import dev.jharness.config.ConfigException;
import dev.jharness.config.Environment;
import dev.jharness.config.UiSettings;
import dev.jharness.events.Event;
import java.io.IOException;
import java.io.PrintWriter;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.List;
import java.util.Map;
import org.jline.reader.EndOfFileException;
import org.jline.reader.LineReader;
import org.jline.reader.UserInterruptException;
import org.jline.terminal.Terminal;

/** The terminal UI (AC-03, AC-05): line editing and history, streamed replies, code steps, slash commands. */
final class Tui {

    /** Commands in alphabetical order, each with its forms; then the keys (spec 046). */
    static final String HELP = """
            Commands:
              /agents         list this session's subagents
              /agents NAME    show a subagent's last 20 events
              /answer [NAME]  answer a held question (main, or a background subagent's) and stay in the main chat
              /checks [on|off]  show the checks the settings run after edits and before done, with their last results; or turn them off or on for this session
              /clear          empty the conversation so the model starts fresh (files stay as they are)
              /close NAME|idle  close an idle subagent, or all idle ones, to free its memory (the one you talk to stays)
              /compact        summarize the conversation now to free context
              /context        show how full the model's context is
              /copy [N|code]  copy the last reply, code block N or the last code block to the clipboard
              /diff           show the last turn's file changes
              /events         show the event level and the session log file
              /events LEVEL   none (replies and questions), steps, details (also api calls, permissions, processes) or all
              /exit           quit (also /quit, /q, or Ctrl-D)
              /extensions [KIND [NAME]]  list custom agents, commands (/c-NAME), functions (fn.NAME), skills (/s-NAME), hooks, plugins, MCP servers and git tokens, one kind, or one whole
              /extensions reload  pick up extensions changed since start: plugins now; MCP servers, tools and instruction files when the turn ends
              /follow [NAME]  watch a subagent's steps and diffs live; the main view shows only main's (Esc stops watching)
              /follow all     watch main and every subagent in one stream, each subagent's lines tagged; the prompt stays (Esc or /follow main ends it)
              /help           show this help (or type / and press Tab)
              /hook-from-rule [N|TEXT] [--project]  turn a rule into a hook: without one, list your instruction files' rules; the model drafts it, JHarness tests it and asks before saving it
              /lsp [on|off]   show the language servers, their state and last diagnostics; or turn them off or on for this session
              /mode [NAME]    show or switch the permission mode: ask, accept-edits, plan or auto (Shift+Tab cycles)
              /model          list model profiles
              /model NAME     switch to another profile
              /mount [PATH]   list the read-only mounts, or mount a folder now (saved in the project; --user for every project, --session for now)
              /network        list the network rules, built-in denies and this session's allows
              /network allow|deny X [--project]   add a rule (host, *.suffix, IP or CIDR, optional :port)
              /network remove X [--project]       remove the rules naming X
              /network reload re-read both rules files
              /plugins [NAME] list the plugins, or one plugin's rows, actions, calls and question
              /plugins NAME ACTION   pick a plugin's action ("send" ones fill your input; nothing is sent)
              /plugins off|on NAME   turn a plugin off or on for this session
              /plugins reload  read both plugin folders again: start new plugins, restart changed ones, stop removed ones
              /processes      list the background processes the agent started (dev servers, watch modes)
              /processes stop ID|all   stop one of them, or all
              /reviewer       show the action reviewer, its state and how this session's reviews went (counts, times, failures)
              /rewind N       undo every turn after turn N (add --force to overwrite your own edits)
              /stop NAME|all  stop a running background subagent, or all of them
              /switch NAME    talk to a subagent: your messages and its questions go to it (/switch main goes back)
              /theme [NAME]   list the color themes, or switch to one and save it as ui.theme
              /thinking       show or hide the model's thinking
              /todos [AGENT]  show an agent's todo list (default: the one you talk to)
              /todos [AGENT] add TEXT|done N|remove N   change it; the agent is told
              /undo           undo the last turn's file changes and remove it from the conversation
              /unmount PATH   remove a read-only mount now and from the settings that hold it
              /usage          show this session's tokens and cost, for each agent
              /view           show this session in the browser: a watch link, and a control link with panels
            Keys:
              @PATH           attach a file or folder to the prompt (Tab completes the path)
              Shift+Enter, Alt+Enter, Ctrl-J  new line; Enter sends
              Esc             stop the running turn (messages sent while it runs wait for it to end); while following all, back to the main view
              Shift+Tab       cycle the permission mode: ask, accept-edits, plan
              Ctrl+G          dictate: start and stop recording; the text goes in at the cursor, Esc cancels (ui.dictationKey)
            """;

    /**
     * Spec 117 (F-08): {@code text} wrapped at word boundaries to fit {@code columns}, each long line's continuation
     * indented under its description; a line whose description starts past half the width wraps as a whole, its
     * continuations two spaces further in. The terminal no longer cuts words, though a single word wider than the window
     * still is. Zero or fewer columns (a dumb terminal) leave it as it is.
     */
    static String wrapHelp(String text, int columns) {
        if (columns <= 0) {
            return text;
        }
        int width = columns - 1;
        var row = java.util.regex.Pattern.compile("^( {2}\\S.*?\\s{2,})(\\S.*)$");
        List<String> out = new java.util.ArrayList<>();
        for (String line : text.split("\n", -1)) {
            if (line.length() <= width) {
                out.add(line);
                continue;
            }
            var m = row.matcher(line);
            String indent =
                    line.substring(0, line.length() - line.stripLeading().length());
            String head = m.matches() ? m.group(1) : indent;
            String body = m.matches() ? m.group(2) : line.stripLeading();
            if (head.length() > width / 2) {
                // A head wider than half the window wraps with its description, continuations four spaces in.
                head = indent;
                body = line.stripLeading();
            }
            String hang = " ".repeat(head.length() > indent.length() ? head.length() : indent.length() + 2);
            StringBuilder cur = new StringBuilder(head);
            boolean fresh = true;
            for (String word : body.split(" +")) {
                if (!fresh && cur.length() + 1 + word.length() > width) {
                    out.add(cur.toString().stripTrailing());
                    cur = new StringBuilder(hang);
                    fresh = true;
                }
                if (!fresh) {
                    cur.append(' ');
                }
                cur.append(word);
                fresh = false;
            }
            out.add(cur.toString().stripTrailing());
        }
        return String.join("\n", out);
    }

    /**
     * Spec 123 (release test F-07): prose wrapped at word boundaries to fit {@code columns}, as {@link #wrapHelp} does for
     * {@code /help}: the trust question, start-up errors, notices and step errors. A continuation keeps its line's indent.
     * A word wider than the window, such as a long path, stays whole: the terminal wraps it, and copying it still gives
     * one path. Zero or fewer columns (a dumb terminal) leave the text as it is.
     */
    static String wrapText(String text, int columns) {
        if (columns <= 0) {
            return text;
        }
        int width = columns - 1;
        List<String> out = new java.util.ArrayList<>();
        for (String line : text.split("\n", -1)) {
            if (line.length() <= width) {
                out.add(line);
                continue;
            }
            String indent =
                    line.substring(0, line.length() - line.stripLeading().length());
            StringBuilder cur = new StringBuilder(indent);
            boolean fresh = true;
            for (String word : line.strip().split(" +")) {
                if (!fresh && cur.length() + 1 + word.length() > width) {
                    out.add(cur.toString());
                    cur = new StringBuilder(indent);
                    fresh = true;
                }
                if (!fresh) {
                    cur.append(' ');
                }
                cur.append(word);
                fresh = false;
            }
            out.add(cur.toString());
        }
        return String.join("\n", out);
    }

    /** {@link #wrapText} for this terminal's width. */
    String wrap(String text) {
        return wrapText(text, terminal.getColumns());
    }

    /** {@link #HELP} for this terminal's width. */
    String help() {
        // Spec 147: the dictation key as ui.dictationKey set it; every allowed key's name is as long as Ctrl+G.
        return wrapHelp(HELP.replace("  Ctrl+G  ", "  " + dictationKeyName + "  "), terminal.getColumns());
    }

    /** Each command in {@link #HELP} and its first description line, for Tab completion (spec 024). */
    static final java.util.SequencedMap<String, String> COMMANDS = commands();

    /** Other names of built-in commands (spec 041); not listed in the help or completed. */
    static final Map<String, String> ALIASES = Map.of("/quit", "/exit", "/q", "/exit");

    static java.util.SequencedMap<String, String> commands() {
        var m = new java.util.LinkedHashMap<String, String>();
        var p = java.util.regex.Pattern.compile("^ {2}(/[a-z][a-z-]*)\\S*(?: \\S+)*?\\s{2,}(\\S.*)$");
        for (String line : HELP.lines().toList()) {
            var x = p.matcher(line);
            if (x.matches()) {
                m.putIfAbsent(x.group(1), x.group(2));
            }
        }
        return java.util.Collections.unmodifiableSequencedMap(m);
    }

    /** xterm {@code modifyOtherKeys} level 1, so Shift+Enter is reported (D-051); and the reset. */
    static final String MODIFY_KEYS_ON = "\u001b[>4;1m";

    static final String MODIFY_KEYS_OFF = "\u001b[>4m";

    final Terminal terminal;
    final LineReader reader;
    /** The lock JLine draws under ({@link TuiReader#outputLock()}); every write to the terminal takes it. */
    final java.util.concurrent.locks.Lock output;
    /** The terminal's writer under {@link #output}, for fixed sequences that don't go above the prompt. */
    final PrintWriter direct;
    /**
     * Everything printed goes through {@code out}, which escapes control characters (spec 022). Only
     * {@link Styler} output, which escapes its own input, and fixed key-mode sequences use {@code raw}.
     */
    final PrintWriter out;

    final PrintWriter raw;
    /** Spec 186: wraps a slash command's lines at word boundaries. */
    final CommandWrap commandWrap;
    /** Under {@link #raw}: whole lines above the prompt while a turn runs in the background (spec 055). */
    private final AboveWriter above;
    /**
     * Whether the prompt stays live during main turns (spec 055): every terminal but a dumb one. A main turn then runs on
     * {@link #worker} while the prompt reads.
     */
    final boolean live;

    final Styler styler;
    final EventPrinter printer = new EventPrinter(this);
    final KeyWidgets keys = new KeyWidgets(this);
    final CommandRouter router = new CommandRouter(this);
    final Talking talk = new Talking(this);
    final TuiCommands commands = new TuiCommands(this);
    final TuiScreen screen = new TuiScreen(this);
    final TrustQuestions trust = new TrustQuestions(this);
    /** Spec 111: Ctrl+G dictation; null on dumb terminals and without a status area. */
    volatile Dictation dictation;
    /** Spec 147: the dictation key's name ({@code ui.dictationKey}, else Ctrl+G), for /help and the hints. */
    volatile String dictationKeyName = DictationKey.DEFAULT;
    /** Spec 147: makes the session's dictation; tests give a fake recorder and canned text. */
    java.util.function.Function<Dictation.Host, Dictation> newDictation =
            h -> new Dictation(h, Recorder::forThisSystem);

    private final StringBuilder pending = new StringBuilder();
    TerminalPrompter prompter;
    String events = UiSettings.defaults().events();
    boolean showThinking;
    volatile boolean thinkingOpen;
    private volatile boolean debug;
    /** Background subagents, by name: only their start and end lines are shown (spec 027). */
    final java.util.Set<String> background = java.util.concurrent.ConcurrentHashMap.newKeySet();

    Path logPath;
    /** The background subagent {@code /follow} shows, {@link FollowAll#ALL} for every agent (spec 176), or null (spec 030). */
    volatile String following;
    /** Spec 176: each subagent's reply lines while {@code /follow all} shows every agent. */
    final FollowAll followAll = new FollowAll(this);
    /** The subagent the prompt talks to after {@code /switch}, or null for the main agent (spec 032). */
    volatile String talking;
    /** Spec 152: the name {@link #talking} goes by (its custom agent's, shortened), or null for a subagent with none. */
    volatile String talkingName;

    Tui(Terminal terminal, Path historyFile) throws IOException {
        this(terminal, historyFile, Environment.all());
    }

    /** Spec 129 (D-163): the prompt's history for a project, next to its {@code permissions.json}. */
    static Path historyFile(Path home, Path workspace) {
        return home.resolve(".jharness")
                .resolve("projects")
                .resolve(dev.jharness.events.SessionLog.projectFolder(workspace))
                .resolve("history");
    }

    /** Creates each missing folder, outermost first, with mode 0700; folders that exist keep their mode (spec 129). */
    private static void createPrivateDirs(Path dir) throws IOException {
        java.util.ArrayDeque<Path> missing = new java.util.ArrayDeque<>();
        for (Path p = dir.toAbsolutePath(); p != null && !Files.isDirectory(p); p = p.getParent()) {
            missing.push(p);
        }
        for (Path p : missing) {
            Files.createDirectories(
                    p, PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------")));
            Files.setPosixFilePermissions(p, PosixFilePermissions.fromString("rwx------"));
        }
    }

    // There is one TUI per process, and the completer that reads copyChoices is static (spec 068).
    @SuppressWarnings("StaticAssignmentInConstructor")
    Tui(Terminal terminal, Path historyFile, Map<String, String> env) throws IOException {
        this.terminal = terminal;
        if (historyFile != null) {
            createPrivateDirs(historyFile.getParent());
            if (!Files.exists(historyFile)) {
                Files.createFile(
                        historyFile,
                        PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------")));
            }
            Files.setPosixFilePermissions(historyFile, PosixFilePermissions.fromString("rw-------"));
        }
        // As LineReaderBuilder builds it, with a hook before resizes (spec 058).
        Map<String, Object> vars = new java.util.HashMap<>();
        if (historyFile != null) {
            vars.put(LineReader.HISTORY_FILE, historyFile);
        }
        TuiReader r = new TuiReader(terminal, "jharness", vars);
        r.setHistory(new org.jline.reader.impl.history.DefaultHistory());
        r.setCompleter(Completion::completeCommand);
        // Tab lists the choices; Tab again cycles through them, highlighted (spec 041 AC-03).
        r.setOpt(LineReader.Option.AUTO_LIST);
        r.setOpt(LineReader.Option.AUTO_MENU);
        r.unsetOpt(LineReader.Option.MENU_COMPLETE);
        // Spec 089: Tab offers only what starts with the typed text. JLine's typo matching listed every command for
        // "/.".
        r.unsetOpt(LineReader.Option.COMPLETE_MATCHER_TYPO);
        // Spec 070: JLine's word characters without '/', so Alt+Backspace on "/mode ask" deletes "ask", then "mode",
        // then "/",
        // and a path goes one folder at a time.
        r.setVariable(LineReader.WORDCHARS, WORDCHARS);
        r.beforeResize = screen::keepRoomForStatus;
        this.reader = r;
        this.live = !terminal.getType().startsWith("dumb");
        this.output = r.outputLock();
        this.direct = new PrintWriter(new LockedWriter(terminal.writer(), output), false);
        this.above = new AboveWriter(new LockedWriter(terminal.writer(), output), reader);
        this.commandWrap = new CommandWrap(above, terminal::getColumns, terminal);
        this.raw = new PrintWriter(commandWrap, false);
        this.out = new PrintWriter(new TerminalSafe.SafeWriter(raw), false);
        this.styler = Styler.forTerminal(terminal, env);
        this.styler.width(() -> terminal.getColumns() > 1 ? terminal.getColumns() : 80);
        Completion.copyChoices = () -> {
            List<String> c = new java.util.ArrayList<>(List.of("code"));
            styler.blocks().reversed().forEach(b -> c.add(String.valueOf(b.number())));
            return c;
        };
        if (live) {
            keys.multiLine();
            keys.escKey();
            keys.dictationKey();
            keys.modeKey();
        }
        keys.slashTab();
    }

    /**
     * Spec 072: the subagent a name means. {@code sub-N}, {@code main}, {@code all} and the empty name stay as they are. A
     * custom agent's name means the subagent running as it, else the latest one that ran as it; with two or more running,
     * this says which they are and returns null.
     */
    String subagentFor(Session session, String name) {
        // Spec 195: no such subagent, or a name that means more than one, in the warning color.
        return Completion.subagentFor(session.subagents(), name, l -> raw.println(styler.warn(l)));
    }

    static String subagentFor(List<Session.Subagent> all, String name, java.util.function.Consumer<String> say) {
        return Completion.subagentFor(all, name, say);
    }

    static List<String> argChoices(String cmd, List<String> before, Session s) {
        return Completion.argChoices(cmd, before, s);
    }

    static List<String> subagentChoices(List<Session.Subagent> all) {
        return Completion.subagentChoices(all);
    }

    static List<String> offered(List<Session.Subagent> all, List<String> names) {
        return Completion.offered(all, names);
    }

    /** Spec 069: true while Shift+Tab switches the mode; it prints its own line. */
    volatile boolean quietMode;

    /** The trust question (AC-01, AC-02); end of input means no. */
    boolean askTrust(Path workspace) {
        return trust.askTrust(workspace);
    }

    boolean askTrust(
            Path workspace,
            List<dev.jharness.process.ToolDefinitions.ProjectTool> tools,
            List<String> hooks,
            List<String> skills) {
        return trust.askTrust(workspace, tools, hooks, skills);
    }

    boolean askTrust(
            Path workspace,
            List<dev.jharness.process.ToolDefinitions.ProjectTool> tools,
            List<String> hooks,
            List<String> skills,
            List<String> plugins) {
        return trust.askTrust(workspace, tools, hooks, skills, plugins);
    }

    boolean askProjectTools(List<dev.jharness.process.ToolDefinitions.ProjectTool> changed) {
        return trust.askProjectTools(changed);
    }

    TerminalPrompter prompter() {
        if (prompter == null) {
            prompter = new TerminalPrompter(reader, styler, out, raw);
            prompter.output = above;
        }
        return prompter;
    }

    /**
     * Sets the event level ({@code none}, {@code steps}, {@code details}, {@code all}; spec 176); {@code none} also hides the
     * code the agent runs (spec 113).
     */
    void events(String level) {
        events = level;
        styler.hideRunCode(level.equals("none"));
    }

    /** {@code --debug} (spec 021 AC-01): start with every event and the thinking shown. */
    void debug() {
        debug = true;
    }

    /** Spec 137: how often HEAD is read again for a branch changed outside JHarness. */
    static final java.time.Duration BRANCH_CHECK = java.time.Duration.ofSeconds(2);

    void run(Session session) {
        events(debug ? "all" : session.settings().ui().events());
        showThinking = debug || session.settings().ui().thinking().equals("show");
        // Spec 121: a missing or broken theme falls back to the default, with a notice under the banner.
        styler.theme(session.theme().theme());
        synchronized (this) {
            untilCleared = new java.util.ArrayList<>();
        }
        List<String> notices = session.showOn(this::onEvent);
        Completion.current = session;
        logPath = session.logPath();
        String keyWarning = null;
        if (live) {
            // Spec 147: the key from ui.dictationKey, checked against the key map; a bad one leaves Ctrl+G, with a
            // warning.
            // Before the status area starts: between its start and the screen's clearing, plugin rows may already draw.
            DictationKey.Choice key =
                    keys.useDictationKey(session.settings().ui().dictationKey());
            dictationKeyName = key.name();
            keyWarning = key.warning();
        }
        // Spec 078: the status line starts before the screen is cleared, so its first draw reserves the last row on an
        // empty screen; JLine reserves it with a line feed on the last row, which would scroll the banner's top line
        // away.
        screen.startStatus(session);
        // Spec 137: a git switch run outside JHarness shows within BRANCH_CHECK; the agent's own git calls at once.
        session.watchBranch(BRANCH_CHECK);
        if (live && screen.status != null) {
            // Spec 111: Ctrl+G dictates; it shows in the status area, so it needs one.
            Dictation d = newDictation.apply(Dictation.forTui(this, session));
            d.keyName = dictationKeyName;
            dictation = d;
        }
        screen.clearScreen();
        bannerLines(session);
        // Out before the wrapping starts, so a long path in them isn't moved to a row of its own.
        raw.flush();
        out.flush();
        String badKey = keyWarning;
        // Wrapped at words, as a command's output is: these lines name commands to copy.
        commandWrap.during(() -> {
            startLines(session, notices, badKey);
            return null;
        });
        showKept();
        out.flush();
        screen.startAtBottom();
        // Spec 055: the main agent's questions during a background turn wait. Spec 067: while the prompt talks to the
        // main
        // agent, the question takes the prompt at once (what was typed comes back after); otherwise it waits as a
        // notice.
        prompter().holds = new TerminalPrompter.Holds() {
            @Override
            public void waiting(dev.jharness.security.Operation op) {
                session.publish(
                        "question.waiting",
                        dev.jharness.events.Json.object().put("api", op.api()).put("summary", op.summary()));
                if (talking == null) {
                    answerNow = true;
                    wakeForQuestion();
                }
            }

            @Override
            public void ended(dev.jharness.security.Operation op, String outcome) {
                session.publish(
                        "question.wait_ended",
                        dev.jharness.events.Json.object().put("api", op.api()).put("outcome", outcome));
            }
        };
        Completion.mainHeld = prompter()::holding;
        // Spec 123 (F-02): the waiting line hides while the terminal asks the user a question.
        prompter().onAsking = asking -> {
            WaitingLine w = screen.waiting;
            if (w != null) {
                w.asking(asking);
            }
            PluginRows pr = screen.plugins;
            if (pr != null) {
                // Spec 128: the plugins' rows hide too, so a question is never crowded.
                pr.asking(asking);
            }
        };
        // Spec 097: the browser answered the question the terminal asks now; its read ends and takes that answer.
        reader.getWidgets().put("jharness-web-answer", () -> {
            Thread t = router.webAnswerThread;
            if (t != null) {
                t.interrupt();
            }
            return true;
        });
        prompter().wake = router::wakeAsking;
        reader.getWidgets().put("jharness-ask", () -> {
            Thread t = promptThread;
            if (t != null) {
                t.interrupt();
            }
            return true;
        });
        // Spec 054: a finished background subagent wakes an empty main prompt, so the main agent takes a turn with its
        // reply.
        reader.getWidgets().put("jharness-deliver", () -> {
            Thread t = promptThread;
            if (t != null
                    && talking == null
                    && reader.getBuffer().length() == 0
                    && autoRun.get() < session.settings().agent().autoTurns()) {
                delivering = true;
                t.interrupt();
            }
            return true;
        });
        session.onSubagentFinished(this::subagentFinished);
        try {
            loop(session);
        } finally {
            stopTurns(session);
            session.onSubagentFinished(null);
            Completion.mainHeld = () -> false;
            screen.stopStatus();
            if (router.viewer != null) {
                router.viewer.close();
                router.viewer = null;
            }
        }
        try {
            reader.getHistory().save();
        } catch (IOException e) {
            out.println("could not save history: " + e.getMessage());
        }
        out.flush();
    }

    private void bannerLines(Session session) {
        out.println("JHarness in " + session.workspace().root() + " · model " + CommandRouter.modelName(session)
                + CommandRouter.cacheNote(session.loop().provider().cacheTtl())
                + (session.agent() != null ? " · agent " + session.agent().name() : "")
                + (session.offline() ? " · offline" : "") + " · /help for commands");
        raw.println(styler.dim("Session log: " + session.logPath()));
        if (session.bodyLogPath() != null) {
            // Spec 206: one dim line, so the user knows the bodies are being kept.
            raw.println(styler.dim(TerminalSafe.escape(bodiesLine(session.bodyLogPath()))));
        }
    }

    /** What the start has to say under the banner; {@code notices} were published before this screen listened. */
    private void startLines(Session session, List<String> notices, String keyWarning) {
        var r = session.resumed();
        if (r != null) {
            var st = r.state();
            String last = st.conversation().stream()
                    .filter(m -> m.role().equals("assistant"))
                    .reduce((x, y) -> y)
                    .map(m -> m.content().strip().replaceAll("\\s+", " "))
                    .orElse("");
            out.println((r.fork() ? "Forked from " : "Resumed ") + st.session() + ": " + st.turn()
                    + (st.turn() == 1 ? " turn, " : " turns, ")
                    + st.conversation().size() + " messages"
                    + (st.firstPrompt() != null ? "; it began with \"" + cut(st.firstPrompt(), 80) + "\"" : "") + ".");
            if (!last.isEmpty()) {
                raw.println(styler.dim(TerminalSafe.escape("Last reply: " + cut(last, 300))));
            }
            out.println("Earlier turns can't be undone with /undo or /rewind here.");
        }
        String reviewer = session.describeReviewer();
        if (reviewer != null) {
            out.println(reviewer);
        }
        var project = session.tools().project();
        if (!project.isEmpty()) {
            out.println("Project tools: "
                    + String.join(
                            "; ",
                            project.stream()
                                    .map(dev.jharness.process.ToolDefinitions.ProjectTool::line)
                                    .toList()));
        }
        session.tools()
                .errors()
                .forEach((n, err) -> raw.println(styler.error("Tool " + n + " is unavailable: " + err)));
        session.toolUpdates().lines().forEach(l -> raw.println(styler.dim(TerminalSafe.escape(l))));
        // Spec 144: a listed instruction file that isn't read is a warning, never a stop.
        session.instructions().refused().forEach(x -> raw.println(styler.error(TerminalSafe.escape(x.line()))));
        contextLine(session);
        session.describeHooks().stream()
                .filter(l -> l.contains("  broken: "))
                .forEach(l -> raw.println(styler.error("Hook " + l)));
        // Spec 128: what plugins run, and the folders that aren't loaded.
        if (!session.plugins().isEmpty()) {
            out.println(TerminalSafe.escape("Plugins: "
                    + String.join(
                            ", ",
                            session.plugins().stream().map(Session.Plugin::name).toList()) + " (/plugins)"));
        }
        session.pluginErrors()
                .forEach((f, err) ->
                        raw.println(styler.error(TerminalSafe.escape("Plugin " + f + " isn't loaded: " + err))));
        var theme = session.theme();
        if (theme.problem() != null) {
            raw.println(styler.error(
                    TerminalSafe.escape("Theme " + session.settings().ui().theme()
                            + " is unavailable, so the default is used: " + theme.problem())));
        } else if (theme.theme().textContrast() < dev.jharness.config.Theme.AA) {
            raw.println(styler.error(String.format(
                    "Theme %s: text on its background is %.1f:1, under WCAG AA's 4.5:1.",
                    theme.theme().name(), theme.theme().textContrast())));
        }
        notices.forEach(n -> raw.println(styler.error(TerminalSafe.escape("▸ " + n))));
        if (keyWarning != null) {
            raw.println(styler.error(TerminalSafe.escape(keyWarning)));
        }
        if (screen.statusProblem != null) {
            raw.println(styler.error(screen.statusProblem));
            screen.statusProblem = null;
        }
    }

    /**
     * Spec 123 (release test F-04): whether {@code e} says the terminal is gone: JLine's "Terminal has been closed", or an
     * I/O error writing to it (EIO once the window closed). An interrupted read isn't one.
     */
    static boolean terminalGone(Throwable e) {
        if (e instanceof IllegalStateException) {
            return "Terminal has been closed".equals(e.getMessage());
        }
        return e instanceof java.io.IOError
                && e.getCause() instanceof IOException c
                && !(c instanceof java.io.InterruptedIOException);
    }

    /** Set when a finished subagent woke the prompt (spec 054), so the interrupt isn't Ctrl+C. */
    private volatile boolean delivering;

    private volatile boolean ending;

    /** Spec 228: a signal ends the program, from another thread: ends the prompt or question that reads now, and the loop. */
    void end() {
        ending = true;
        prompter().endAsking();
        synchronized (promptLock) {
            Thread t = promptThread;
            if (t != null) {
                t.interrupt();
            }
        }
    }

    private void loop(Session session) {
        boolean keepTyping = false;
        while (!ending) {
            if (keepTyping) {
                // The user had begun a message when the wake came: it brings the replies along, as spec 054 says.
                keepTyping = false;
            } else if (live) {
                maybeAutoTurn(session);
            } else if (talking == null && session.deliveryPending() && autoTurn(session)) {
                continue;
            }
            String line;
            StatusLine sl = screen.statusLine;
            if (sl != null) {
                sl.refreshNow();
            }
            if (answerNow && takeQuestion(session, null)) {
                continue;
            }
            try {
                line = readPrompt();
            } catch (UserInterruptException e) {
                if (answerNow) {
                    takeQuestion(session, e.getPartialLine());
                } else if (delivering
                        && e.getPartialLine() != null
                        && !e.getPartialLine().isEmpty()) {
                    // Keys typed after the wake was sent but before it arrived stay in the prompt.
                    restoreBuffer = e.getPartialLine();
                    keepTyping = true;
                } else if (!delivering
                        && (e.getPartialLine() == null || e.getPartialLine().isEmpty())) {
                    // Ctrl-C clears the line, as in a shell; at an empty prompt it says how to quit (release test
                    // F-01).
                    reader.printAbove(styler.dim("▸ Ctrl-D or /exit quits"));
                }
                continue;
            } catch (EndOfFileException e) {
                break;
            } catch (java.io.IOError | IllegalStateException e) {
                if (!terminalGone(e)) {
                    throw e;
                }
                // Spec 123 (release test F-04): the window was closed while the prompt read; a normal end, not a crash.
                break;
            } finally {
                // A finished subagent may have woken the prompt (spec 054); the wake is spent either way.
                synchronized (promptLock) {
                    promptThread = null;
                }
                delivering = false;
                Thread.interrupted();
            }
            // Spec 123 (F-06): a message for the queue left the screen; it shows again when it goes.
            boolean erased = reader instanceof TuiReader tr && tr.takeErased();
            String t = line.strip();
            if (t.isEmpty()) {
                continue;
            }
            if (live && !erased) {
                // Spec 112: a rule under the sent line, once something answers it.
                above.ruleBeforeNext(rule());
            }
            if (t.startsWith("/")) {
                // Spec 186 (release test round 3 F-04): its lines wrap at word boundaries for the window.
                boolean go = commandWrap.during(() -> router.command(session, t));
                // A command that printed nothing leaves no rule waiting for unrelated text.
                above.dropRule();
                if (!go) {
                    break;
                }
                continue;
            }
            send(session, t, erased);
        }
    }

    /**
     * A message for the agent the prompt talks to. On a live terminal a main-agent message runs on the worker, or waits
     * in the queue while a turn runs (spec 055 AC-02); otherwise the turn runs here.
     */
    void send(Session session, String t) {
        send(session, t, false);
    }

    /**
     * @param erased whether the prompt took the message off the screen when it was sent (spec 123): a queued message
     *     shows again when it goes, and one that goes at once (the turn ended meanwhile) shows now
     */
    private void send(Session session, String t, boolean erased) {
        if (talking != null) {
            ended(session, talk.talkTurn(session, t), t, false);
            return;
        }
        if (!live) {
            autoRun.set(0);
            autoCapped = false;
            ended(session, turn(session, t), t, true);
            return;
        }
        synchronized (turns) {
            if (stopping) {
                return;
            }
            if (busy) {
                queued.add(t);
                if (erased) {
                    typedQueued.add(t);
                }
                raw.println(styler.dim(TerminalSafe.escape("▸ queued: " + cut(t, 80)
                        + " (it goes to the main agent when this turn ends; Esc stops the turn)")));
                out.flush();
                return;
            }
            if (erased) {
                showSent(List.of(t));
            }
            autoRun.set(0);
            autoCapped = false;
            startWorker(session, t);
        }
    }

    /** What a second stop right after the first is told: the turn it meant is over. */
    static final String STOPPED_ALREADY =
            "The turn is stopped, and the queued message has just started; stop again to stop that.";

    /** For how long after a stop let a queued message start another stop is taken for the first one's double. */
    long stopAgainNanos = 1_000_000_000L;

    /** Under {@link #turns}: a stop was asked for in the running turn. */
    private boolean stopAsked;
    /** Under {@link #turns}: when the running turn started, if it is a queued message's that a stop let through. */
    private java.util.OptionalLong afterStop = java.util.OptionalLong.empty();

    /** Under {@link #turns}, when queued messages start: notes whether a stop let them through. */
    private void queuedStarts() {
        afterStop = stopAsked ? java.util.OptionalLong.of(System.nanoTime()) : java.util.OptionalLong.empty();
        stopAsked = false;
    }

    /**
     * The turn a stop may stop, for {@link dev.jharness.agent.AgentLoop#interrupt(long)}; empty for none: a queued
     * message's turn starts at once after a stop, so a double click or a second Esc would stop it too, unread. The turn is
     * named here, under the lock, so a stop that comes as its turn ends never stops the queued one that starts next.
     */
    java.util.OptionalLong mayStop(Session session) {
        synchronized (turns) {
            if (afterStop.isPresent() && System.nanoTime() - afterStop.getAsLong() < stopAgainNanos) {
                return java.util.OptionalLong.empty();
            }
            stopAsked = busy;
            return java.util.OptionalLong.of(session.loop().turnGen());
        }
    }

    /** Guards {@link #busy}, {@link #queued}, {@link #stopping} and {@link #worker} (spec 055). */
    final Object turns = new Object();
    /** Whether a main turn runs on the worker; the prompt reads meanwhile. */
    volatile boolean busy;
    /** Messages sent during the running turn, in order; they go next, as one message. */
    final List<String> queued = new java.util.ArrayList<>();
    /** Spec 123 (F-06): the queued messages typed at the prompt, which left the screen when sent; the same objects. */
    private final java.util.Set<String> typedQueued =
            java.util.Collections.newSetFromMap(new java.util.IdentityHashMap<>());

    /**
     * Spec 123 (F-06): queued messages typed at the prompt, as they go: each as it was typed, {@code > } and the text, with
     * the thin line under them before the reply (D-146), as a message sent at once shows.
     */
    private void showSent(List<String> messages) {
        if (messages.isEmpty()) {
            return;
        }
        for (String m : messages) {
            out.println("> " + m.replace("\n", "\n  "));
        }
        out.flush();
        if (live) {
            above.ruleBeforeNext(rule());
        }
    }

    /** Under {@link #turns}: the queued messages that are about to go and were typed at the prompt, in order. */
    private List<String> takeTyped() {
        List<String> typed = queued.stream().filter(typedQueued::contains).toList();
        typedQueued.clear();
        return typed;
    }
    /** Set when the session ends: no turn starts any more. */
    boolean stopping;

    private Thread worker;

    /** Spec 081, for tests: how many code blocks /copy can take. */
    int codeBlocks() {
        return styler.blocks().size();
    }

    /** Spec 175: a reload line that says something didn't load, shown red. */
    static boolean reloadTrouble(dev.jharness.agent.ExtensionChange c) {
        return List.of("broken", "untrusted", "unconfirmed", "start-only").contains(c.what());
    }

    /** Whether no main turn runs (spec 055); for tests. */
    boolean idle() {
        return !busy;
    }

    /** Whether the prompt is reading keys; for tests. */
    boolean reading() {
        return reader.isReading();
    }

    /** Under {@link #turns}: marks the TUI busy and starts the worker with a message, or with null for an automatic turn. */
    void startWorker(Session session, String first) {
        busy = true;
        above.above(true);
        prompter().hold = true;
        worker = Thread.ofPlatform().daemon().name("main-turn").start(() -> work(session, first));
    }

    /**
     * Spec 098: {@code /compact} from the browser runs on the worker like a turn, so messages queue behind it and Esc and
     * {@code /exit} work as they do for a turn; then the queued messages run.
     */
    void startCompact(Session session) {
        startJob(session, () -> compact(session));
    }

    /** {@code /compact} from the terminal or the browser (spec 195): the same lines, in the same colors. */
    void compact(Session session) {
        raw.println(styler.dim("Compacting…"));
        out.flush();
        raw.println(CommandStyle.compacted(styler, session.loop().compact()));
        out.flush();
    }

    /** Under {@link #turns}: runs {@code job} on the worker like a turn (spec 098, spec 167), then the queued messages. */
    private void startJob(Session session, Runnable job) {
        busy = true;
        above.above(true);
        prompter().hold = true;
        worker = Thread.ofPlatform().daemon().name("main-turn").start(() -> {
            String next = null;
            try {
                job.run();
            } catch (RuntimeException e) {
                raw.println(styler.error(TerminalSafe.escape("[error: " + e + "]")));
            }
            synchronized (turns) {
                if (!stopping && !queued.isEmpty()) {
                    next = String.join("\n\n", queued);
                    queuedStarts();
                    List<String> typed = takeTyped();
                    queued.clear();
                    showSent(typed);
                } else {
                    finishWork();
                    return;
                }
            }
            work(session, next);
        });
    }

    /**
     * Spec 167 (D-203): {@code /hook-from-rule}'s turn, test and question, on the worker as a turn runs, so the prompt
     * stays live and messages sent meanwhile wait for it; without a live terminal, here.
     */
    void draftHook(Session session, String rule, String file, boolean project) {
        if (!live) {
            hookDraft(session, rule, file, project);
            return;
        }
        synchronized (turns) {
            if (stopping) {
                return;
            }
            if (busy) {
                out.println(notDuringTurn("/hook-from-rule", "Esc stops the turn now"));
                out.flush();
                return;
            }
            autoRun.set(0);
            autoCapped = false;
            startJob(session, () -> hookDraft(session, rule, file, project));
        }
    }

    /** The model drafts the hook in a normal turn; the host tests it and shows how it went; a yes saves it. */
    private void hookDraft(Session session, String rule, String file, boolean project) {
        raw.println(styler.dim(TerminalSafe.escape("/hook-from-rule \u2192 " + cut(rule.replace('\n', ' '), 100)
                + (project ? " (for this project)" : ""))));
        out.flush();
        TurnResult r = turn(session, dev.jharness.agent.HookFromRule.prompt(rule, file));
        ended(session, r, null, true);
        if (!r.stopReason().equals("done")) {
            out.println("No hook: the turn didn't finish. Nothing was written.");
            out.flush();
            return;
        }
        dev.jharness.agent.HookFromRule.Draft d = session.draftHook(rule, file, r.reply(), project);
        showDraft(d);
        if (!d.ready()) {
            return;
        }
        prompter().enter();
        dev.jharness.security.Prompter.Answer a;
        try {
            a = prompter().ask(session.hookQuestion(d));
        } finally {
            prompter().leave();
        }
        out.println(wrap(session.saveHook(
                d,
                a == dev.jharness.security.Prompter.Answer.ONCE || a == dev.jharness.security.Prompter.Answer.ALWAYS)));
        out.flush();
    }

    /** Spec 167: what the test found and where the hook would go, or why there is none. */
    private void showDraft(dev.jharness.agent.HookFromRule.Draft d) {
        if (d.cannot() != null) {
            out.println(wrap("This rule can't become a hook: " + d.cannot()
                    + (d.cannot().endsWith(".") ? "" : ".") + " Nothing was written."));
            out.flush();
            return;
        }
        if (d.name() == null) {
            raw.println(styler.error(wrap(TerminalSafe.escape(
                    "No hook: " + d.problem() + ". Nothing was written; /hook-from-rule tries again."))));
            out.flush();
            return;
        }
        int n = d.results().size();
        out.println(wrap("Hook " + d.name() + ": " + (n == 0 ? "not tested" : d.passed() + " of " + n + " cases passed")
                + " in the hook sandbox."));
        for (dev.jharness.agent.HookFromRule.CaseResult c : d.results()) {
            String l = wrap(TerminalSafe.escape("  " + dev.jharness.agent.HookFromRule.line(c)));
            raw.println(c.passed() ? styler.step(l) : styler.error(l));
        }
        if (!d.ready()) {
            raw.println(styler.error(wrap(TerminalSafe.escape(
                    "Not saved: " + d.problem() + ". Nothing was written; /hook-from-rule tries again."))));
        } else {
            out.println(wrap("It would be saved to " + d.shown()
                    + (d.scope().equals("user") ? " (your hooks, for every project)" : " (this project's hooks)")
                    + "; it loads at the next start."));
        }
        out.flush();
    }

    /**
     * The worker (spec 055): runs a turn, then the queued messages as the next one, then automatic turns while replies are
     * pending (spec 054), until there is nothing to do.
     */
    private void work(Session session, String first) {
        String text = first;
        try {
            while (true) {
                if (text != null) {
                    TurnResult r = turn(session, text);
                    ended(session, r, text, true);
                    if (r.stopReason().equals("interrupted")) {
                        // Spec 181: Esc on the user's turn stops the automatic turns too, as on an automatic one (spec
                        // 054):
                        // a waiting subagent reply starts none until the user writes again.
                        autoRun.set(session.settings().agent().autoTurns());
                        autoCapped = true;
                    }
                } else {
                    autoTurn(session);
                }
                synchronized (turns) {
                    if (!stopping && !queued.isEmpty()) {
                        text = String.join("\n\n", queued);
                        queuedStarts();
                        List<String> typed = takeTyped();
                        queued.clear();
                        showSent(typed);
                        autoRun.set(0);
                        autoCapped = false;
                        continue;
                    }
                    if (!stopping && wantsAutoTurn(session)) {
                        text = null;
                        stopAsked = false;
                        afterStop = java.util.OptionalLong.empty();
                        continue;
                    }
                    finishWork();
                    return;
                }
            }
        } catch (RuntimeException e) {
            synchronized (turns) {
                finishWork();
            }
            raw.println(styler.error(TerminalSafe.escape("[error: " + e + "]")));
            out.flush();
        }
    }

    /** Under {@link #turns}: the worker is done. */
    private void finishWork() {
        busy = false;
        stopAsked = false;
        afterStop = java.util.OptionalLong.empty();
        // Spec 171: a /model queued after the last turn's end applies now.
        String m = pendingModel;
        Session s = Completion.current;
        if (m != null && s != null) {
            pendingModel = null;
            // Off the lock: a switch may ask the server for its context window.
            Thread.ofVirtual().name("model-switch").start(() -> {
                out.println(applyModel(s, m));
                out.flush();
            });
        }
        // The prompt kept reading, so the status line is redrawn here, without "working".
        StatusLine sl = screen.statusLine;
        if (sl != null) {
            sl.refreshNow();
        }
        prompter().hold = false;
        try {
            // Spec 078: every thread's partial line, not only the worker's; one left behind would land on the input
            // line.
            above.endLines();
        } catch (IOException e) {
            // The terminal is gone.
        }
        above.above(false);
        turns.notifyAll();
    }

    /** Under {@link #turns}: whether an automatic turn should run now; at the limit, says so once (spec 054 AC-03). */
    private boolean wantsAutoTurn(Session session) {
        if (talking != null || !session.deliveryPending()) {
            return false;
        }
        int max = session.settings().agent().autoTurns();
        if (autoRun.get() < max) {
            return true;
        }
        if (max > 0 && !autoCapped) {
            raw.println(styler.error("▸ the main agent went on by itself " + max + (max == 1 ? " time" : " times")
                    + " in a row (agent.autoTurns); the next replies wait for your message"));
            out.flush();
        }
        autoCapped = true;
        return false;
    }

    /** Starts an automatic turn on the worker if a reply is pending and nothing runs (spec 055). */
    private void maybeAutoTurn(Session session) {
        synchronized (turns) {
            if (!busy && !stopping && wantsAutoTurn(session)) {
                startWorker(session, null);
            }
        }
    }

    /** Spec 066: what the server said about the model's context; a guess or a smaller window shows as a warning. */
    void contextLine(Session session) {
        String n = session.contextNotice();
        if (n != null) {
            // Spec 186 (release test round 3 F-04): wrapped at word boundaries, as the other notices.
            raw.println(
                    n.startsWith("Context window:")
                            ? styler.dim(wrap(TerminalSafe.escape(n)))
                            : styler.error(wrap(TerminalSafe.escape("▸ " + n))));
        }
    }

    /** {@code /exit}, Ctrl-D or the end of input (spec 055 AC-05): the running turn stops, and the session ends after it. */
    private void stopTurns(Session session) {
        Thread w;
        synchronized (turns) {
            stopping = true;
            queued.clear();
            pendingModel = null;
            w = worker;
            if (busy) {
                raw.println(styler.dim("Stopping the main agent's turn."));
                out.flush();
            }
        }
        if (w == null) {
            return;
        }
        prompter().cancelHeld();
        session.loop().interrupt();
        try {
            w.join(30_000);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    /**
     * Esc in the main chat (spec 055): stops the running main turn and denies its held questions. Not on the caller's
     * thread: the key widget holds JLine's lock, and stopping the isolate waits for the turn, which may be printing above
     * the prompt under that lock. Spec 181: an answer's Esc watcher calls it too.
     */
    void escStopsMainTurn() {
        Session s = Completion.current;
        if (busy && s != null) {
            TerminalPrompter p = prompter();
            Thread.ofPlatform().daemon().name("esc").start(() -> {
                var turn = mayStop(s);
                if (turn.isEmpty()) {
                    raw.println(styler.dim(wrap(STOPPED_ALREADY)));
                    out.flush();
                    return;
                }
                p.cancelHeld();
                s.loop().interrupt(turn.getAsLong());
            });
        }
    }

    /** Commands that change the conversation or take the prompt, which wait while a main turn runs (spec 055 AC-05). */
    boolean waitsForTurn(String cmd, String arg) {
        boolean waits = switch (cmd) {
            case "/clear", "/compact", "/diff", "/undo", "/rewind" -> true;
            // Spec 176: /follow all and /follow main don't take the prompt.
            case "/follow" -> !arg.equals(FollowAll.ALL) && !arg.equals("main");
            case "/switch" -> !arg.isEmpty() && !arg.equals("main");
            default -> false;
        };
        if (waits && busy) {
            // Spec 195: a command that didn't run, in the warning color.
            raw.println(styler.warn(notDuringTurn(cmd, "Esc stops the turn now")));
            return true;
        }
        return false;
    }

    /** Spec 171 (D-207): a command that can't run during the main agent's turn, and what to do; {@code stop} names the way to stop it. */
    static String notDuringTurn(String cmd, String stop) {
        return cmd + " can't run during the main agent's turn; send it again when the turn ends, or " + stop + ".";
    }

    /** Spec 171: the profile a {@code /model NAME} during a turn asked for; it applies when the turn ends. Guarded by {@link #turns}. */
    String pendingModel;

    /**
     * Spec 171 (D-207): {@code /model NAME} (or the browser's model menu) while the main turn may run. If the main agent's
     * request waits to be retried, the switch is at once and the request goes to the new model; during another part of the
     * turn it is queued for the turn's end; with no turn it switches.
     *
     * @return what to tell the user
     */
    String modelDuringTurn(Session session, String name) {
        try {
            boolean during;
            // Decided under the lock, switched outside it: a switch may ask the server for its context window.
            synchronized (turns) {
                during = busy;
                if (busy && !session.loop().retrying()) {
                    String p = session.settings().models().resolve(name).name();
                    pendingModel = p;
                    return "/model " + p + " will apply when this turn ends; Esc stops the turn now.";
                }
                if (busy) {
                    pendingModel = null;
                }
            }
            if (during) {
                boolean now = session.switchModelNow(name);
                refreshStatus();
                return now
                        ? "Switched to " + session.profile() + "; trying again with it."
                        : "Model: " + session.profile() + "; it takes the next request.";
            }
            session.switchModel(name);
            refreshStatus();
            return "Model: " + session.profile();
        } catch (ConfigException e) {
            return e.getMessage();
        }
    }

    private void refreshStatus() {
        StatusLine sl = screen.statusLine;
        if (sl != null) {
            sl.refreshNow();
        }
    }

    /** Spec 171: switches to a queued profile; the line that says so, or why not. */
    private String applyModel(Session session, String name) {
        try {
            session.switchModel(name);
            refreshStatus();
            return "Now using " + session.profile() + ".";
        } catch (ConfigException e) {
            return e.getMessage();
        }
    }

    /** Spec 171: the line under a message the model never answered; it is in the history, so ↑ brings it back. */
    static final String KEPT = "Your message is kept: ↑ brings it back, Enter sends it again.";

    /**
     * The end of a turn. Spec 171 (D-207): a stopped or failed turn says where it stood or what failed, and what is left;
     * a main turn applies a queued {@code /model}. A message taken back out of the conversation goes into the history.
     *
     * @param text the message the turn was for, or null for an automatic turn
     * @param main whether it was a main-agent turn (not a talk with a subagent)
     */
    private void ended(Session session, TurnResult r, String text, boolean main) {
        if (r.reply() != null && !r.reply().isBlank()) {
            lastReply = r.reply();
        }
        String now = null;
        if (main && session != null) {
            String m;
            synchronized (turns) {
                m = pendingModel;
                pendingModel = null;
            }
            if (m != null) {
                now = applyModel(session, m);
            }
        }
        out.println();
        if (r.unsent() && text != null) {
            remember(text);
        }
        String after = r.unsent() ? KEPT : r.after();
        switch (r.stopReason()) {
            case "done" -> {
                if (now != null) {
                    out.println(now);
                }
            }
            case "interrupted" -> {
                String notice = r.notice() != null ? r.notice() : "Stopped.";
                raw.println(styler.step(wrap(TerminalSafe.text(notice + (now != null ? " " + now : "")))));
                if (after != null && !after.isEmpty()) {
                    raw.println(styler.dim(wrap(TerminalSafe.text(after))));
                }
            }
            default -> {
                if (r.notice() != null) {
                    raw.println(styler.error(wrap(TerminalSafe.text("✗ " + r.notice()))));
                    if (after != null && !after.isEmpty()) {
                        raw.println(styler.dim(wrap(TerminalSafe.text(after))));
                    }
                } else {
                    raw.println(styler.error("[" + r.stopReason() + (r.error() == null ? "" : ": " + r.error()) + "]"));
                }
                if (now != null) {
                    out.println(now);
                }
            }
        }
        out.flush();
    }

    /** Spec 171: puts a message in the prompt's history unless it is the last entry already (a queued or browser message). */
    private void remember(String text) {
        try {
            var h = reader.getHistory();
            if (h.isEmpty() || !text.equals(h.get(h.last()))) {
                h.add(text);
            }
        } catch (RuntimeException e) {
            // No history on this reader; the message is still in the session log.
        }
    }

    /** Automatic main turns in a row since the user's last message (spec 054, {@code agent.autoTurns}). */
    final java.util.concurrent.atomic.AtomicInteger autoRun = new java.util.concurrent.atomic.AtomicInteger();
    /** Whether the user was told that the limit of automatic turns was reached. */
    volatile boolean autoCapped;
    /** The thread reading the main prompt, while it reads; a finished subagent wakes it (spec 054). */
    private volatile Thread promptThread;

    /** So {@link #end} never interrupts the main thread after its prompt ended. */
    private final Object promptLock = new Object();

    /**
     * Background subagents finished (spec 054): the main agent takes a turn with their replies, unless {@code agent.autoTurns}
     * such turns already ran in a row since the user's last message.
     *
     * @return true if a turn ran
     */
    private boolean autoTurn(Session session) {
        int max = session.settings().agent().autoTurns();
        if (autoRun.get() >= max) {
            if (max > 0 && !autoCapped) {
                raw.println(styler.error("▸ the main agent went on by itself " + max + (max == 1 ? " time" : " times")
                        + " in a row (agent.autoTurns); the next replies wait for your message"));
                out.flush();
            }
            autoCapped = true;
            return false;
        }
        autoRun.incrementAndGet();
        raw.println(styler.step("▸ the main agent goes on with the finished subagents' replies (Esc stops it)"));
        out.flush();
        TurnResult r = turn(session, null);
        if (r == null) {
            autoRun.decrementAndGet();
            return false;
        }
        if (r.stopReason().equals("interrupted")) {
            // Esc on an automatic turn stops the chain until the user writes again.
            autoRun.set(max);
            autoCapped = true;
        }
        ended(session, r, null, true);
        return true;
    }

    /**
     * On a subagent's thread when a background subagent finished (spec 054): if the user sits at an empty main prompt,
     * wakes it so the main agent can take its turn. Otherwise the reply waits: for the end of the running turn, or for
     * the message being typed, which brings it along.
     */
    private void subagentFinished() {
        if (live) {
            Session s = Completion.current;
            if (s != null) {
                maybeAutoTurn(s);
            }
            return;
        }
        // The prompt may be about to start reading; give it a moment.
        for (int i = 0; i < 100 && promptThread != null && !reader.isReading(); i++) {
            try {
                Thread.sleep(20);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            }
        }
        if (promptThread == null || !reader.isReading()) {
            return;
        }
        try {
            reader.callWidget("jharness-deliver");
        } catch (IllegalStateException e) {
            // The prompt just ended; the loop delivers it next.
        }
    }

    /** For tests (spec 067): the lines in the prompt's history, oldest first. */
    List<String> historyLines() {
        List<String> l = new java.util.ArrayList<>();
        reader.getHistory().forEach(e -> l.add(e.line()));
        return l;
    }

    /** Spec 067: the status line's agent item follows /switch. */
    void showAgent(String name) {
        showAgent(name, null);
    }

    /** Spec 152: {@code label}, the subagent's name if it has one, stands for it in the status line. */
    void showAgent(String name, String label) {
        StatusLine sl = screen.statusLine;
        if (sl != null) {
            sl.state.agentLabel = label;
            sl.state.agent = name;
            sl.refreshNow();
        }
    }

    /** Spec 067: a main-agent question is waiting to take the prompt. */
    private volatile boolean answerNow;

    /** Spec 141: a question waits to take the prompt, so /follow lets it go. */
    boolean questionWaiting() {
        return answerNow;
    }

    /**
     * Spec 067: ends the prompt's read so the loop asks the main agent's question. Spec 084: it keeps trying until the
     * question took the prompt, was denied, or the user moved to a subagent's chat, so a prompt that starts reading late (a
     * slow or busy machine) is still woken. It runs on the asking turn's thread, which would wait for the answer anyway.
     */
    void wakeForQuestion() {
        boolean woke = false;
        while (answerNow && talking == null && prompter().waitingToAsk()) {
            if (reader.isReading() && promptThread != null) {
                if (!woke) {
                    try {
                        reader.callWidget("jharness-ask");
                        woke = true;
                    } catch (IllegalStateException e) {
                        // The prompt just ended; the loop asks next.
                    }
                }
            } else {
                // Between reads: the loop asks before the next read, or the next read is woken in turn.
                woke = false;
            }
            try {
                Thread.sleep(10);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            }
        }
    }

    /** Spec 067: asks the held main-agent question now, keeping what the user had typed for the next prompt. */
    private boolean takeQuestion(Session session, String typed) {
        answerNow = false;
        if (typed != null && !typed.isEmpty()) {
            restoreBuffer = typed;
        }
        if (!prompter().holding()) {
            return false;
        }
        talk.answer(session, "main");
        return true;
    }

    /** Text the user was typing when a question took the prompt (spec 067); the next prompt starts with it. */
    private volatile String restoreBuffer;

    /** Spec 154: keys an Esc watcher read and kept, oldest first; the next prompt starts with them as text. */
    private final StringBuilder typedAhead = new StringBuilder();

    /** Spec 154 (D-190): keys typed while an Esc watcher read the terminal; the next prompt holds them as text, unsent. */
    void typedAhead(String keys) {
        synchronized (typedAhead) {
            typedAhead.append(keys);
        }
    }

    /** Spec 154: the line above a prompt that starts with typed-ahead text. */
    static final String TYPED_AHEAD = "Typed while it ran; Enter sends it.";

    /**
     * Spec 154 (D-190): typed-ahead keys as text for the prompt, never a line that sends itself. Backspace removes the
     * character before it; Tab is a space; an Enter joins what comes before and after it with one space, and a last
     * Enter adds nothing, so all of what was typed stays on one line to edit, and nothing typed ahead starts a turn,
     * answers a question or runs a command.
     */
    static String typedAheadText(String keys) {
        StringBuilder b = new StringBuilder();
        boolean enter = false;
        for (int i = 0; i < keys.length(); i++) {
            char c = keys.charAt(i);
            if (c == '\r' || c == '\n') {
                enter = true;
            } else if (c == 0x7f || c == 0x08) {
                if (!b.isEmpty()) {
                    int cut = b.length() - 1;
                    if (cut > 0
                            && Character.isLowSurrogate(b.charAt(cut))
                            && Character.isHighSurrogate(b.charAt(cut - 1))) {
                        cut--;
                    }
                    b.setLength(cut);
                }
                enter = false;
            } else {
                if (enter && !b.isEmpty() && b.charAt(b.length() - 1) != ' ' && c != ' ') {
                    b.append(' ');
                }
                enter = false;
                b.append(c == '\t' ? ' ' : c);
            }
        }
        return b.toString();
    }

    private String takeTypedAhead() {
        synchronized (typedAhead) {
            String k = typedAhead.toString();
            typedAhead.setLength(0);
            return k;
        }
    }

    /** Spec 128: a plugin's "send" action puts its text in the next prompt, which the user edits and sends, or not. */
    void fillInput(String text) {
        restoreBuffer = text;
    }

    /**
     * The prompt: {@code > }, or {@code sub-2> } while talking to a subagent, {@code tester (sub-2)> } for a named one (spec
     * 152); the status line shows the mode (spec 071). On a live
     * terminal a thin dim line across the screen sits above it (spec 067), one column short so it never wraps; spec 112 puts
     * the same line under each sent message once something answers it.
     */
    String promptText() {
        String t = talking;
        String n = talkingName;
        String p = t == null ? "> " : (n == null ? t : n + " (" + t + ")") + "> ";
        if (!live) {
            return p;
        }
        return rule() + "\n" + p;
    }

    /** The thin dim line across the screen, one column short so it never wraps (specs 067, 112). */
    String rule() {
        return styler.dim("─".repeat(Math.max(1, terminal.getColumns() - 1)));
    }

    /** Runs {@code write}, which writes to the terminal directly, under {@link #output}. */
    void toTerminal(Runnable write) {
        output.lock();
        try {
            write.run();
        } finally {
            output.unlock();
        }
    }

    /** For tests (spec 084): runs just before the prompt starts reading, to hold a read back as a slow machine would. */
    volatile Runnable beforeRead;

    /** The {@code > } prompt, with modified keys reported only while it reads (spec 014 AC-01). */
    private String readPrompt() {
        promptThread = Thread.currentThread();
        boolean keys = live;
        // Spec 154 (D-190): keys typed while a watcher read the terminal come back as text to edit, never sent.
        String ahead = typedAheadText(takeTypedAhead());
        if (!ahead.isEmpty()) {
            String before = restoreBuffer;
            restoreBuffer = before == null ? ahead : before + ahead;
            raw.println(styler.dim(TYPED_AHEAD));
        }
        out.flush();
        try {
            above.endLine();
        } catch (IOException e) {
            // The terminal is gone; readLine says so.
        }
        // The key mode goes straight to the terminal, never into a line above the prompt.
        if (keys) {
            direct.print(MODIFY_KEYS_ON);
            direct.flush();
        }
        TuiReader tr = reader instanceof TuiReader x ? x : null;
        try {
            if (tr != null && live) {
                tr.promptOnResize = this::promptText;
                // Spec 123 (F-06): a message sent while a main turn runs waits in the queue; it leaves the screen now
                // and
                // shows again when it goes. Commands and the other agents' chats keep their line.
                tr.eraseSent = typed -> busy
                        && talking == null
                        && !typed.isBlank()
                        && !typed.strip().startsWith("/");
            }
            Runnable before = beforeRead;
            if (before != null) {
                before.run();
            }
            String typed = restoreBuffer;
            restoreBuffer = null;
            return reader.readLine(promptText(), null, typed);
        } finally {
            if (tr != null) {
                tr.promptOnResize = null;
                tr.eraseSent = null;
            }
            if (keys) {
                direct.print(MODIFY_KEYS_OFF);
                direct.flush();
            }
        }
    }

    /**
     * Runs a main turn. On a live terminal it runs on the worker while the prompt reads, and Esc on the prompt stops it
     * (spec 055); dumb terminals have no raw keys, so there is no Esc. A null text runs the turn with the finished
     * subagents' replies (spec 054), or returns null when there are none.
     */
    private TurnResult turn(Session session, String text) {
        newTurn();
        prompter().enter();
        try {
            return text == null ? session.deliveryTurn(this::stream) : session.turn(text, this::stream);
        } finally {
            prompter().leave();
            synchronized (this) {
                flushPending();
            }
        }
    }

    /** Prints whole lines of the streamed reply, styled; the rest waits for its newline (AC-02). Package-private for tests. */
    synchronized void stream(String delta) {
        replying = Thread.currentThread();
        pending.append(delta);
        int nl;
        boolean printed = false;
        while ((nl = pending.indexOf("\n")) >= 0) {
            String shown = styler.replyLine(pending.substring(0, nl));
            pending.delete(0, nl + 1);
            if (shown != null) {
                if (lineOpen) {
                    raw.println();
                    lineOpen = false;
                }
                raw.println(shown);
                printed = true;
            }
        }
        if (printed) {
            out.flush();
        }
    }

    /** The thread the reply or its thinking text last streamed on. */
    volatile Thread replying;

    /** Whether a reply is unfinished on another thread, so this one's text is a line beside it, not what follows it. */
    boolean besideReply() {
        Thread t = replying;
        return t != null
                && t != Thread.currentThread()
                && t.isAlive()
                && (!pending.isEmpty() || thinkingOpen || lineOpen);
    }

    /**
     * Ends the reply's or the thinking's open line before other text. Above a live prompt, another thread's text needs no
     * such end: the open line waits in the reply's own thread and isn't on the screen yet.
     */
    void endOpenLine() {
        boolean beside = besideReply();
        if (!lineOpen && !(beside && thinkingOpen) || beside && above.lines()) {
            return;
        }
        raw.println();
        lineOpen = false;
        if (beside) {
            thinkingOpen = false;
        }
    }

    /** Ends the thinking text with a blank line before whatever comes next. */
    void closeThinking() {
        if (thinkingOpen) {
            thinkingOpen = false;
            out.println();
            out.println();
            out.flush();
        }
    }

    /**
     * Whether {@link #flushPending} left the reply's last line open (it didn't end with a newline). The next reply ends it
     * first ({@link #stream}), so it never starts in that line's last column (spec 113: a reply ending with a closing code
     * fence, then the next reply with no step line between, at {@code /events none}). Step lines start on a line of their
     * own, so they clear it ({@code EventPrinter}); so does a new turn, which starts after the prompt.
     */
    volatile boolean lineOpen;

    /** A new turn starts on a line of its own. */
    synchronized void newTurn() {
        styler.reset();
        lineOpen = false;
    }

    /** @return whether a partial line was printed */
    synchronized boolean flushPending() {
        if (!pending.isEmpty()) {
            String shown = styler.replyLine(pending.toString());
            pending.setLength(0);
            if (shown == null) {
                return false;
            }
            raw.print(shown);
            out.flush();
            lineOpen = true;
            return true;
        }
        return false;
    }

    static String cut(String s, int max) {
        String one = s.strip().replaceAll("\\s+", " ");
        return one.length() <= max ? one : one.substring(0, max) + "…";
    }

    /** The modes the browser may choose (spec 097): not auto, which the terminal confirms first. */
    static final List<String> BROWSER_MODES = List.of("ask", "accept-edits", "plan", "auto");
    /** Spec 098: how much of a background process's output the panel shows. */
    static final int PANEL_OUTPUT = 4_000;
    /** The longest message the browser may send. */
    static final int BROWSER_MAX_MESSAGE = 100_000;

    /** Spec 070: the characters that count as part of a word: JLine's default, without {@code /}. */
    static final String WORDCHARS = "*?_-.[]~=&;!#$%^(){}<>";

    /** The permission modes, for {@code /mode} (spec 069). */
    static final List<String> MODES = List.of("ask", "accept-edits", "plan", "auto");

    /** Shift+Tab (spec 069): the next mode after {@code m}; {@code auto} goes back to {@code ask}. */
    static String nextMode(String m) {
        return switch (m) {
            case "ask" -> "accept-edits";
            case "accept-edits" -> "plan";
            default -> "ask";
        };
    }

    static final List<String> TODO_ACTIONS = List.of("add", "done", "remove");

    /** The last reply's Markdown, for {@code /copy} (spec 068). */
    volatile String lastReply;

    /** The most {@code /copy} sends; terminals cap OSC 52 too. */
    static final int COPY_MAX_BYTES = 1_000_000;

    /** Package-private for tests. Events come from any thread: background subagents run on their own (spec 027). */
    synchronized void onEvent(Event e) {
        if (untilCleared != null) {
            untilCleared.add(e);
            return;
        }
        printer.onEvent(e);
    }

    /**
     * Under this Tui's lock: the events that come while the screen starts, before it is cleared, which would wipe them. They
     * show under the banner; the status area and the plugins' rows, which exist by then, follow them too. Null once shown.
     */
    private List<Event> untilCleared;

    private synchronized void showKept() {
        List<Event> kept = untilCleared;
        untilCleared = null;
        if (kept != null) {
            kept.forEach(printer::onEvent);
        }
    }

    static String eventLine(Event e) {
        return EventPrinter.eventLine(e);
    }

    static String eventLine(Event e, boolean color) {
        return EventPrinter.eventLine(e, color);
    }

    static boolean streamed(Event e) {
        return EventPrinter.streamed(e);
    }

    /** The session viewer {@code /view} started, or null. Package-private for tests. */
    dev.jharness.web.SessionViewer viewer() {
        return router.viewer();
    }

    /** Spec 206: the start line naming the model body log. */
    static String bodiesLine(java.nio.file.Path p) {
        return "▸ model request and response bodies are logged to " + p;
    }
}
