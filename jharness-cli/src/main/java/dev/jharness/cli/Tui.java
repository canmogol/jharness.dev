package dev.jharness.cli;

import java.io.IOException;
import java.io.PrintWriter;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.List;
import java.util.Map;

import org.jline.keymap.KeyMap;
import org.jline.reader.Binding;
import org.jline.reader.EndOfFileException;
import org.jline.reader.LineReader;
import org.jline.reader.Reference;
import org.jline.reader.LineReaderBuilder;
import org.jline.reader.UserInterruptException;
import org.jline.terminal.Attributes;
import org.jline.terminal.Terminal;
import org.jline.utils.AttributedString;
import org.jline.utils.AttributedStyle;
import org.jline.utils.Status;

import dev.jharness.net.EgressProxy;
import dev.jharness.net.NetworkRules;
import dev.jharness.net.Rule;
import dev.jharness.net.RulesEditor;
import dev.jharness.net.RulesFile;
import dev.jharness.agent.Session;
import dev.jharness.agent.TurnResult;
import dev.jharness.config.Environment;
import dev.jharness.config.ConfigException;
import dev.jharness.config.ModelProfile;
import dev.jharness.config.UiSettings;
import dev.jharness.events.Event;

/** The terminal UI (AC-03, AC-05): line editing and history, streamed replies, code steps, slash commands. */
final class Tui {

    /** Commands in alphabetical order, each with its forms; then the keys (spec 046). */
    static final String HELP = """
            Commands:
              /agents         list this session's subagents
              /agents NAME    show a subagent's last 20 events
              /answer [NAME]  answer a held question (main, or a background subagent's) and stay in the main chat
              /clear          empty the conversation so the model starts fresh (files stay as they are)
              /compact        summarize the conversation now to free context
              /context        show how full the model's context is
              /copy [N|code]  copy the last reply, code block N or the last code block to the clipboard
              /diff           show the last turn's file changes
              /events         show the event level and the session log file
              /events LEVEL   show none, steps or all events
              /exit           quit (also /quit, /q, or Ctrl-D)
              /extensions [KIND [NAME]]  list custom agents, commands (/c-NAME), functions (fn.NAME), hooks and MCP servers, one kind, or one whole
              /follow [NAME]  watch a background subagent live, like the main loop (Esc stops watching)
              /help           show this help (or type / and press Tab)
              /mode [NAME]    show or switch the permission mode: ask, accept-edits, plan or auto (Shift+Tab cycles)
              /model          list model profiles
              /model NAME     switch to another profile
              /mount [PATH]   list the read-only mounts, or mount a folder now (saved in the project; --user for every project, --session for now)
              /network        list the network rules, built-in denies and this session's allows
              /network allow|deny X [--project]   add a rule (host, *.suffix, IP or CIDR, optional :port)
              /network remove X [--project]       remove the rules naming X
              /network reload re-read both rules files
              /processes      list the background processes the agent started (dev servers, watch modes)
              /processes stop ID|all   stop one of them, or all
              /rewind N       undo every turn after turn N (add --force to overwrite your own edits)
              /stop NAME|all  stop a running background subagent, or all of them
              /switch NAME    talk to a subagent: your messages and its questions go to it (/switch main goes back)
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
              Esc             stop the running turn (messages sent while it runs wait for it to end)
              Shift+Tab       cycle the permission mode: ask, accept-edits, plan
            """;

    /** Each command in {@link #HELP} and its first description line, for Tab completion (spec 024). */
    static final java.util.SequencedMap<String, String> COMMANDS = commands();

    /** Other names of built-in commands (spec 041); not listed in the help or completed. */
    static final Map<String, String> ALIASES = Map.of("/quit", "/exit", "/q", "/exit");

    private static java.util.SequencedMap<String, String> commands() {
        var m = new java.util.LinkedHashMap<String, String>();
        var p = java.util.regex.Pattern.compile("^ {2}(/[a-z]+)\\S*(?: \\S+)*?\\s{2,}(\\S.*)$");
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

    private final Terminal terminal;
    private final LineReader reader;
    /**
     * Everything printed goes through {@code out}, which escapes control characters (spec 022). Only
     * {@link Styler} output, which escapes its own input, and fixed key-mode sequences use {@code raw}.
     */
    private final PrintWriter out;
    private final PrintWriter raw;
    /** Under {@link #raw}: whole lines above the prompt while a turn runs in the background (spec 055). */
    private final AboveWriter above;
    /**
     * Whether the prompt stays live during main turns (spec 055): every terminal but a dumb one. A main turn then runs on
     * {@link #worker} while the prompt reads.
     */
    private final boolean live;
    private final Styler styler;
    private final StringBuilder pending = new StringBuilder();
    private TerminalPrompter prompter;
    private String events = UiSettings.defaults().events();
    private boolean showThinking;
    private boolean thinkingOpen;
    private boolean debug;
    /** Background subagents, by name: only their start and end lines are shown (spec 027). */
    private final java.util.Set<String> background = java.util.concurrent.ConcurrentHashMap.newKeySet();
    private Path logPath;
    /** The background subagent {@code /follow} shows, or null (spec 030). */
    private volatile String following;
    /** The subagent the prompt talks to after {@code /switch}, or null for the main agent (spec 032). */
    private volatile String talking;

    Tui(Terminal terminal, Path historyFile) throws IOException {
        this(terminal, historyFile, Environment.all());
    }

    // There is one TUI per process, and the completer that reads copyChoices is static (spec 068).
    @SuppressWarnings("StaticAssignmentInConstructor")
    Tui(Terminal terminal, Path historyFile, Map<String, String> env) throws IOException {
        this.terminal = terminal;
        if (historyFile != null) {
            Files.createDirectories(historyFile.getParent());
            if (!Files.exists(historyFile)) {
                Files.createFile(historyFile, PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------")));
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
        r.setCompleter(Tui::completeCommand);
        // Tab lists the choices; Tab again cycles through them, highlighted (spec 041 AC-03).
        r.setOpt(LineReader.Option.AUTO_LIST);
        r.setOpt(LineReader.Option.AUTO_MENU);
        r.unsetOpt(LineReader.Option.MENU_COMPLETE);
        // Spec 089: Tab offers only what starts with the typed text. JLine's typo matching listed every command for "/.".
        r.unsetOpt(LineReader.Option.COMPLETE_MATCHER_TYPO);
        // Spec 070: JLine's word characters without '/', so Alt+Backspace on "/mode ask" deletes "ask", then "mode", then "/",
        // and a path goes one folder at a time.
        r.setVariable(LineReader.WORDCHARS, WORDCHARS);
        r.beforeResize = this::keepRoomForStatus;
        this.reader = r;
        this.live = !terminal.getType().startsWith("dumb");
        this.above = new AboveWriter(terminal.writer(), reader);
        this.raw = new PrintWriter(above, false);
        this.out = new PrintWriter(new TerminalSafe.SafeWriter(raw), false);
        this.styler = Styler.forTerminal(terminal, env);
        this.styler.width(() -> terminal.getWidth() > 1 ? terminal.getWidth() : 80);
        copyChoices = () -> {
            List<String> c = new java.util.ArrayList<>(List.of("code"));
            styler.blocks().reversed().forEach(b -> c.add(String.valueOf(b.number())));
            return c;
        };
        if (live) {
            multiLine();
            escKey();
        modeKey();
        }
        slashTab();
    }

    /** Command names for a first word that starts with {@code /} (spec 024 AC-02); nothing otherwise. */
    static void completeCommand(LineReader r, org.jline.reader.ParsedLine line, List<org.jline.reader.Candidate> out) {
        if (line.word().startsWith("@")) {
            // A file or folder to attach (spec 040); a folder stays open so Tab can go on into it.
            Session s = current;
            if (s != null) {
                s.completeMention(line.word()).forEach(w -> out.add(new org.jline.reader.Candidate(w, w, null, null, null, null, !w.endsWith("/"))));
            }
            return;
        }
        if (line.wordIndex() > 0) {
            // A command's arguments (spec 041): its fixed choices, or names from the session.
            List<String> words = line.words();
            String cmd = ALIASES.getOrDefault(words.getFirst(), words.getFirst());
            Session ms = current;
            if (cmd.equals("/mount") && line.wordIndex() == 1 && ms != null) {
                // Spec 089: folders, left open so Tab goes on into the one chosen.
                for (String f : MountChoices.folders(line.word(), ms.workspace().root(), ms.home())) {
                    out.add(new org.jline.reader.Candidate(f, f, null, null, null, null, false));
                }
                return;
            }
            List<String> choices = argChoices(cmd, words.subList(1, line.wordIndex()), current);
            for (int i = 0; i < choices.size(); i++) {
                String c = choices.get(i);
                out.add(new org.jline.reader.Candidate(c, c, null, null, null, null, true, i));
            }
            return;
        }
        if (!line.word().startsWith("/")) {
            return;
        }
        COMMANDS.forEach((name, desc) -> out.add(new org.jline.reader.Candidate(name, name, null, desc, null, null, true)));
        Session s = current;
        if (s != null) {
            s.commands().commands().values().forEach(c -> out.add(
                    new org.jline.reader.Candidate("/c-" + c.name(), "/c-" + c.name(), null, c.description(), null, null, true)));
            // Spec 072: custom agents, which /a-NAME TASK starts in the background; no space is added, so the task follows.
            s.customAgents().forEach((name, desc) -> out.add(
                    new org.jline.reader.Candidate("/a-" + name, "/a-" + name, null, desc, null, null, true)));
        }
    }

    /**
     * The choices for the next argument of a command (spec 041 AC-03 to AC-05), in order.
     *
     * @param before the arguments already typed before the one being completed
     * @param s the running session, or null
     */
    static List<String> argChoices(String cmd, List<String> before, Session s) {
        int n = before.size();
        if (!cmd.startsWith("/")) {
            return List.of();
        }
        switch (cmd) {
            case "/events" -> {
                return n == 0 ? List.copyOf(UiSettings.EVENT_LEVELS) : List.of();
            }
            case "/model" -> {
                return n == 0 && s != null ? List.copyOf(s.models().all().keySet()) : List.of();
            }
            case "/agents", "/follow" -> {
                return n == 0 ? subagentNames(s) : List.of();
            }
            case "/answer" -> {
                if (n > 0 || s == null) {
                    return List.of();
                }
                // Spec 095: by the name Tab offers elsewhere.
                List<String> held = offered(s.subagents(), s.heldSubagents());
                return mainHeld.getAsBoolean() ? plus(List.of("main"), held) : held;
            }
            case "/stop" -> {
                return n == 0 ? plus(subagentNames(s), "all") : List.of();
            }
            case "/copy" -> {
                return n == 0 ? copyChoices.get() : List.of();
            }
            case "/mode" -> {
                return n == 0 ? MODES : List.of();
            }
            case "/processes" -> {
                // Spec 092: stop, then the ids.
                if (n == 0) {
                    return List.of("stop");
                }
                if (n == 1 && before.getFirst().equals("stop") && s != null) {
                    List<String> c = new java.util.ArrayList<>(s.backgroundProcesses().stream().filter(p -> p.process().alive()).map(p -> p.id()).toList());
                    c.add("all");
                    return c;
                }
                return List.of();
            }
            case "/todos" -> {
                // Spec 091: an agent, then an action.
                if (n == 0) {
                    List<String> c = new java.util.ArrayList<>(List.of("main"));
                    if (s != null) {
                        c.addAll(subagentChoices(s.subagents()));
                    }
                    c.addAll(TODO_ACTIONS);
                    return c;
                }
                return n == 1 && !TODO_ACTIONS.contains(before.getFirst()) ? TODO_ACTIONS : List.of();
            }
            case "/unmount" -> {
                return n == 0 && s != null && s.mounts() != null ? s.mounts().list().stream().map(m -> m.path().toString()).toList() : List.of();
            }
            case "/extensions" -> {
                // Spec 081: then the names of that kind.
                return n == 0 ? List.of("agents", "commands", "functions", "hooks", "mcp")
                        : n == 1 && s != null ? s.extensionNames(before.getFirst()) : List.of();
            }
            case "/switch" -> {
                return n == 0 ? java.util.stream.Stream.concat(java.util.stream.Stream.of("main"), subagentNames(s).stream()).toList() : List.of();
            }
            case "/rewind" -> {
                if (n == 0) {
                    return s == null ? List.of() : s.loop().turns().stream().map(String::valueOf).toList();
                }
                return n == 1 ? List.of("--force") : List.of();
            }
            case "/network" -> {
                if (n == 0) {
                    return List.of("allow", "deny", "remove", "reload");
                }
                String sub = before.getFirst();
                if (sub.equals("remove") && n == 1) {
                    return ruleTargets(s);
                }
                if (List.of("allow", "deny", "remove").contains(sub) && n == 2 && !before.contains("--project")) {
                    return List.of("--project");
                }
                return List.of();
            }
            default -> {
                if (COMMANDS.containsKey(cmd) || s == null || n > 0 || !cmd.startsWith("/c-")) {
                    return List.of();
                }
                var c = s.commands().get(cmd.substring(3));
                return c == null ? List.of() : c.args();
            }
        }
    }

    private static List<String> subagentNames(Session s) {
        return s == null ? List.of() : subagentChoices(s.subagents());
    }

    /**
     * Spec 094: one name per subagent, in order. A subagent that ran as a custom agent no other subagent ran as goes by that
     * agent's name; the others go by {@code sub-N}. Every {@code sub-N} is still accepted when typed.
     */
    static List<String> subagentChoices(List<Session.Subagent> all) {
        var counts = all.stream().collect(java.util.stream.Collectors.groupingBy(Session.Subagent::customAgent, java.util.stream.Collectors.counting()));
        return all.stream().map(a -> ownName(a.customAgent()) && counts.get(a.customAgent()) == 1 ? a.customAgent() : a.name()).toList();
    }

    /** Spec 095: the names Tab offers for these subagents ({@code sub-N}), in the given order. */
    static List<String> offered(List<Session.Subagent> all, List<String> names) {
        List<String> choices = subagentChoices(all);
        var byName = new java.util.HashMap<String, String>();
        for (int i = 0; i < all.size(); i++) {
            byName.put(all.get(i).name(), choices.get(i));
        }
        return names.stream().map(n -> byName.getOrDefault(n, n)).toList();
    }

    private static boolean ownName(String agent) {
        return !agent.equals("default") && !agent.equals("main") && !agent.equals("all") && !agent.matches("sub-\\d+");
    }

    /**
     * Spec 072: the subagent a name means. {@code sub-N}, {@code main}, {@code all} and the empty name stay as they are. A
     * custom agent's name means the subagent running as it, else the latest one that ran as it; with two or more running,
     * this says which they are and returns null.
     */
    private String subagentFor(Session session, String name) {
        return subagentFor(session.subagents(), name, out::println);
    }

    static String subagentFor(List<Session.Subagent> all, String name, java.util.function.Consumer<String> say) {
        if (name.isEmpty() || name.equals("main") || name.equals("all") || name.matches("sub-\\d+")) {
            return name;
        }
        List<Session.Subagent> as = all.stream().filter(x -> x.customAgent().equals(name)).toList();
        List<Session.Subagent> running = as.stream().filter(x -> x.status().equals("running") || x.status().equals("waiting")).toList();
        if (running.size() > 1) {
            say.accept(name + " is running as " + String.join(" and ", running.stream().map(Session.Subagent::name).toList())
                    + "; name one of them.");
            return null;
        }
        if (running.size() == 1) {
            return running.getFirst().name();
        }
        return as.isEmpty() ? name : as.getLast().name();
    }

    private static List<String> plus(List<String> a, String b) {
        var out = new java.util.ArrayList<String>(a);
        out.add(b);
        return List.copyOf(out);
    }

    private static List<String> plus(List<String> a, List<String> b) {
        var out = new java.util.ArrayList<String>(a);
        out.addAll(b);
        return List.copyOf(out);
    }

    /** Whether the running TUI holds a main-agent question (spec 055), for Tab completion. */
    private static volatile java.util.function.BooleanSupplier mainHeld = () -> false;
    /** {@code /copy}'s choices (spec 068): {@code code}, then the kept code blocks' numbers, newest first. */
    private static volatile java.util.function.Supplier<List<String>> copyChoices = List::of;

    /** The hosts, suffixes and ranges named in both rules files, for {@code /network remove}. */
    private static List<String> ruleTargets(Session s) {
        EgressProxy p = s == null ? null : s.proxy();
        if (p == null) {
            return List.of();
        }
        var out = new java.util.LinkedHashSet<String>();
        for (RulesFile f : List.of(p.rules().general(), p.rules().project())) {
            for (Rule r : f.rules()) {
                String[] w = r.line().split("\\s+", 2);
                if (w.length == 2) {
                    out.add(w[1]);
                }
            }
        }
        return List.copyOf(out);
    }

    /** The running session, for Tab completion of the user's own commands. */
    private static volatile Session current;

    /** Tab on a lone {@code /} prints the help above the prompt (spec 024 AC-01); otherwise it completes as usual. */
    private void slashTab() {
        var complete = reader.getWidgets().get(LineReader.COMPLETE_WORD);
        reader.getWidgets().put("jharness-tab", () -> {
            if (reader.getBuffer().toString().strip().equals("/")) {
                reader.printAbove(HELP.stripTrailing());
                return true;
            }
            return complete.apply();
        });
        reader.getKeyMaps().get(LineReader.MAIN).bind(new Reference("jharness-tab"), KeyMap.ctrl('I'));
    }

    /**
     * Alt+Enter and Ctrl-J insert a newline; Enter sends (spec 009 AC-01). Shift, Alt and Ctrl+Enter
     * also do, as {@code modifyOtherKeys} or CSI u sequences (spec 014 AC-02). Dumb terminals have no
     * raw keys, so they keep one line.
     */
    private void multiLine() {
        reader.getWidgets().put("jharness-newline", () -> {
            reader.getBuffer().write("\n");
            return true;
        });
        KeyMap<Binding> main = reader.getKeyMaps().get(LineReader.MAIN);
        main.bind(new Reference("jharness-newline"), KeyMap.alt('\r'));
        main.bind(new Reference("jharness-newline"), KeyMap.ctrl('J'));
        for (int mod = 2; mod <= 8; mod++) {
            main.bind(new Reference("jharness-newline"), "\u001b[27;" + mod + ";13~");
            main.bind(new Reference("jharness-newline"), "\u001b[13;" + mod + "u");
        }
        reader.setVariable(LineReader.SECONDARY_PROMPT_PATTERN, ". ");
    }

    /**
     * Esc on the prompt stops the running main turn and denies its held question (spec 055 AC-03, AC-04). A lone Esc
     * also starts Alt keys, so JLine waits briefly to tell them apart.
     */
    private void escKey() {
        reader.getWidgets().put("jharness-esc", () -> {
            Session s = current;
            if (busy && s != null) {
                // Not on this thread: it holds JLine's lock, and stopping the isolate waits for the turn, which may be
                // printing above the prompt under that lock.
                TerminalPrompter p = prompter();
                Thread.ofPlatform().daemon().name("esc").start(() -> {
                    p.cancelHeld();
                    s.loop().interrupt();
                });
            }
            return true;
        });
        reader.getKeyMaps().get(LineReader.MAIN).bind(new Reference("jharness-esc"), "\u001b");
        reader.setVariable(LineReader.AMBIGUOUS_BINDING, 150L);
    }

    /**
     * Shift+Tab (spec 069) cycles the permission mode: ask, accept-edits, plan, ask; from auto it goes to ask. What is typed
     * stays, and the prompt and status line show the new mode at once.
     */
    private void modeKey() {
        reader.getWidgets().put("jharness-mode", () -> {
            Session s = current;
            if (s == null) {
                return true;
            }
            String next = nextMode(s.permissionMode());
            // The events' own lines would go straight to the terminal, into the prompt being typed; this widget prints
            // one line above the prompt instead, after setting the new prompt, so JLine draws both in place.
            quietMode = true;
            try {
                s.mode(next, "user");
            } catch (IllegalStateException e) {
                reader.printAbove(styler.error(TerminalSafe.escape("▸ " + e.getMessage())));
                return true;
            } finally {
                quietMode = false;
            }
            if (reader instanceof org.jline.reader.impl.LineReaderImpl r) {
                r.setPrompt(promptText());
            }
            reader.printAbove(styler.dim(next.equals("plan") ? "▸ plan mode on" : "▸ mode " + next));
            StatusLine sl0 = statusLine;
            if (sl0 != null) {
                sl0.request();
            }
            return true;
        });
        reader.getKeyMaps().get(LineReader.MAIN).bind(new Reference("jharness-mode"), "\u001b[Z");
    }

    /** Spec 069: true while Shift+Tab switches the mode; it prints its own line. */
    private volatile boolean quietMode;

    /** Spec 067: reads an answer such as y or n, which stays out of the prompt's history. */
    private String answerLine(String prompt) {
        Object history = reader.getVariable(LineReader.DISABLE_HISTORY);
        reader.setVariable(LineReader.DISABLE_HISTORY, true);
        try {
            return reader.readLine(prompt);
        } finally {
            reader.setVariable(LineReader.DISABLE_HISTORY, history == null ? false : history);
        }
    }

    /** The trust question (AC-01, AC-02); end of input means no. */
    boolean askTrust(Path workspace) {
        return askTrust(workspace, List.of());
    }

    /** The trust question, listing the tools the project defines (spec 028, D-066). */
    boolean askTrust(Path workspace, List<dev.jharness.process.ToolDefinitions.ProjectTool> tools) {
        return askTrust(workspace, tools, List.of());
    }

    /** The trust question, listing the project's tools and its hooks (specs 028, 034). */
    boolean askTrust(Path workspace, List<dev.jharness.process.ToolDefinitions.ProjectTool> tools, List<String> hooks) {
        out.println("Do you trust " + workspace + "?");
        out.println("Trusting it lets its .jharness/settings.json loosen JHarness rules (permission mode, sandbox limits, mounts, models).");
        if (!tools.isEmpty()) {
            out.println("It also lets JHarness run the tools the project defines in .jharness/tools/:");
            tools.forEach(t -> out.println("  " + t.line()));
        }
        if (!hooks.isEmpty()) {
            out.println("It also runs the project's hooks on every api call (.jharness/hooks/): " + String.join(", ", hooks));
        }
        out.println("Untrusted projects can only make JHarness stricter.");
        out.flush();
        while (true) {
            String a;
            try {
                a = answerLine("[y] trust  [n] don't trust: ");
            } catch (UserInterruptException | EndOfFileException e) {
                return false;
            }
            switch (a.strip().toLowerCase(java.util.Locale.ROOT)) {
                case "y", "yes" -> {
                    return true;
                }
                case "n", "no" -> {
                    return false;
                }
                default -> {
                    out.println("Please answer y or n.");
                    out.flush();
                }
            }
        }
    }

    /**
     * A trusted project's tool files are new or changed since the user confirmed them (D-066).
     *
     * @return true to use the project's tools this session
     */
    boolean askProjectTools(List<dev.jharness.process.ToolDefinitions.ProjectTool> changed) {
        out.println("This project's tools are new or changed since you last confirmed them (.jharness/tools/):");
        changed.forEach(t -> out.println("  " + t.line()));
        out.flush();
        while (true) {
            String a;
            try {
                a = answerLine("Use the project's tools this session? [y] yes  [n] no, only mine: ");
            } catch (UserInterruptException | EndOfFileException e) {
                return false;
            }
            switch (a.strip().toLowerCase(java.util.Locale.ROOT)) {
                case "y", "yes" -> {
                    return true;
                }
                case "n", "no" -> {
                    return false;
                }
                default -> {
                    out.println("Please answer y or n.");
                    out.flush();
                }
            }
        }
    }

    TerminalPrompter prompter() {
        if (prompter == null) {
            prompter = new TerminalPrompter(reader, styler, out, raw);
            prompter.output = above;
        }
        return prompter;
    }

    /** {@code --debug} (spec 021 AC-01): start with every event and the thinking shown. */
    void debug() {
        debug = true;
    }

    void run(Session session) {
        events = debug ? "all" : session.settings().ui().events();
        showThinking = debug || session.settings().ui().thinking().equals("show");
        session.bus().subscribe(this::onEvent);
        current = session;
        logPath = session.logPath();
        // Spec 078: the status line starts before the screen is cleared, so its first draw reserves the last row on an
        // empty screen; JLine reserves it with a line feed on the last row, which would scroll the banner's top line away.
        startStatus(session);
        clearScreen();
        out.println("JHarness in " + session.workspace().root() + " · model " + modelName(session)
                + (session.agent() != null ? " · agent " + session.agent().name() : "")
                + (session.offline() ? " · offline" : "") + " · /help for commands");
        raw.println(styler.dim("Session log: " + session.logPath()));
        var r = session.resumed();
        if (r != null) {
            var st = r.state();
            String last = st.conversation().stream().filter(m -> m.role().equals("assistant")).reduce((x, y) -> y)
                    .map(m -> m.content().strip().replaceAll("\\s+", " ")).orElse("");
            out.println((r.fork() ? "Forked from " : "Resumed ") + st.session() + ": " + st.turn() + (st.turn() == 1 ? " turn, " : " turns, ")
                    + st.conversation().size() + " messages" + (st.firstPrompt() != null ? "; it began with \"" + cut(st.firstPrompt(), 80) + "\"" : "") + ".");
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
            out.println("Project tools: " + String.join("; ", project.stream().map(dev.jharness.process.ToolDefinitions.ProjectTool::line).toList()));
        }
        session.tools().errors().forEach((n, err) -> raw.println(styler.error("Tool " + n + " is unavailable: " + err)));
        session.toolUpdates().lines().forEach(l -> raw.println(styler.dim(TerminalSafe.escape(l))));
        contextLine(session);
        session.describeHooks().stream().filter(l -> l.contains("  broken: ")).forEach(l -> raw.println(styler.error("Hook " + l)));
        if (statusProblem != null) {
            raw.println(styler.error(statusProblem));
            statusProblem = null;
        }
        out.flush();
        startAtBottom();
        // Spec 055: the main agent's questions during a background turn wait. Spec 067: while the prompt talks to the main
        // agent, the question takes the prompt at once (what was typed comes back after); otherwise it waits as a notice.
        prompter().holds = new TerminalPrompter.Holds() {
            @Override
            public void waiting(dev.jharness.security.Operation op) {
                session.publish("question.waiting", dev.jharness.events.Json.object().put("api", op.api()).put("summary", op.summary()));
                if (talking == null) {
                    answerNow = true;
                    wakeForQuestion();
                }
            }

            @Override
            public void ended(dev.jharness.security.Operation op, String outcome) {
                session.publish("question.wait_ended", dev.jharness.events.Json.object().put("api", op.api()).put("outcome", outcome));
            }
        };
        mainHeld = prompter()::holding;
        // Spec 097: the browser answered the question the terminal asks now; its read ends and takes that answer.
        reader.getWidgets().put("jharness-web-answer", () -> {
            Thread t = webAnswerThread;
            if (t != null) {
                t.interrupt();
            }
            return true;
        });
        prompter().wake = this::wakeAsking;
        reader.getWidgets().put("jharness-ask", () -> {
            Thread t = promptThread;
            if (t != null) {
                t.interrupt();
            }
            return true;
        });
        // Spec 054: a finished background subagent wakes an empty main prompt, so the main agent takes a turn with its reply.
        reader.getWidgets().put("jharness-deliver", () -> {
            Thread t = promptThread;
            if (t != null && talking == null && reader.getBuffer().length() == 0 && autoRun < session.settings().agent().autoTurns()) {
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
            mainHeld = () -> false;
            stopStatus();
            if (viewer != null) {
                viewer.close();
                viewer = null;
            }
        }
        try {
            reader.getHistory().save();
        } catch (IOException e) {
            out.println("could not save history: " + e.getMessage());
        }
        out.flush();
    }

    /**
     * Spec 078: on a live terminal the screen is cleared before the banner, so "JHarness in …" and "Session log: …" are the
     * top lines and the input starts at the bottom of an empty screen. A terminal without the capability keeps its screen.
     */
    private void clearScreen() {
        if (!live) {
            return;
        }
        out.flush();
        if (terminal.puts(org.jline.utils.InfoCmp.Capability.clear_screen)) {
            terminal.flush();
            StatusLine sl = statusLine;
            if (sl != null) {
                sl.refreshNow();
            }
        }
    }

    /** The status line (spec 042); null on dumb terminals, when {@code ui.statusLine} is off, and in {@code -p}. */
    private StatusLine statusLine;
    private Status status;
    private volatile List<AttributedString> statusLines = List.of();

    /** A status script's load failure, printed with the other start-up lines. */
    private String statusProblem;

    private void startStatus(Session session) {
        List<String> items = session.settings().ui().statusLine();
        // Spec 068: with ui.statusLine off the status area still starts, for the row of waiting questions; its line is empty.
        if (terminal.getType().startsWith("dumb")) {
            return;
        }
        StatusScript script = null;
        try {
            script = items.isEmpty() ? null : StatusScript.load(session.home(), session.settings().sandbox());
        } catch (IOException | RuntimeException e) {
            String why = "~/.jharness/statusline.js " + e.getMessage();
            session.bus().publish(dev.jharness.events.Origin.main(0), "statusline.failed",
                    dev.jharness.events.Json.object().put("reason", "file").put("error", why));
            // Printed after the banner (spec 078), since the screen is cleared after the status line starts.
            statusProblem = TerminalSafe.escape("Status line script not used: " + why + "; showing the default line");
        }
        status = Status.getStatus(terminal);
        reader.getWidgets().put("jharness-status", () -> {
            status.update(statusLines);
            // Called from the status thread while the prompt reads, which flushes only after a key (spec 055).
            terminal.flush();
            return true;
        });
        // When the prompt isn't reading, a resize is ours to handle; while it reads, JLine resizes the status itself,
        // after TuiReader's hook.
        terminal.handle(Terminal.Signal.WINCH, sig -> {
            keepRoomForStatus();
            synchronized (this) {
                if (status != null) {
                    status.resize(terminal.getSize());
                }
            }
            StatusLine l = statusLine;
            if (l != null) {
                l.request();
            }
        });
        statusLine = new StatusLine(session, items, script, this::paintStatus, this::notice);
    }

    /**
     * Before a resize is handled (spec 058): when a window shrinks, terminals such as tmux keep the cursor on the screen,
     * which can put the prompt on the last row, where the status line then draws over it. A line feed from the cursor
     * scrolls the screen up only when the cursor is on the last row, and the cursor goes back up; so there is always a
     * row below the prompt for the status line. The scroll region is reset first, saving and restoring the cursor,
     * since an old region may no longer fit the screen.
     */
    private void keepRoomForStatus() {
        if (status == null) {
            return;
        }
        PrintWriter w = terminal.writer();
        w.print("\u001b7\u001b[r\u001b8\n\u001b[1A");
        w.flush();
    }

    /**
     * At the start (spec 058): moves the cursor to the row above the status line, so the prompt starts at the bottom and
     * output pushes the screen up from there. Needs the terminal to report the cursor position; without it nothing moves.
     */
    private void startAtBottom() {
        if (!live) {
            return;
        }
        // The status line's first draw sets the scroll region, which can move the cursor; it goes first.
        StatusLine sl = statusLine;
        if (sl != null) {
            sl.refreshNow();
        }
        StringBuilder typed = new StringBuilder();
        Attributes saved = terminal.enterRawMode();
        try {
            int row = cursorRow(typed);
            if (!typed.isEmpty()) {
                // Keys typed before the answer are read again by the first prompt, Enter included, as if typed then.
                ((TuiReader) reader).runMacro(typed.toString());
            }
            int rows = terminal.getHeight();
            if (row < 0 || rows <= 0) {
                return;
            }
            // The last row is the status line's (or free without one); the input takes the row above it, and the thin
            // line above the input (spec 067) the row above that.
            int target = rows - 3;
            int down = target - row;
            if (down > 0) {
                PrintWriter w = terminal.writer();
                // The banner ended its line, so the cursor is at the start of one.
                w.print("\n".repeat(down));
                w.flush();
            }
        } catch (RuntimeException | IOException e) {
            // A terminal that can't say where the cursor is keeps the prompt where it is.
        } finally {
            terminal.setAttributes(saved);
        }
    }

    private static final java.util.regex.Pattern CPR = java.util.regex.Pattern.compile("\u001b\\[(\\d+);(\\d+)R");
    private static final java.util.regex.Pattern CPR_PART = java.util.regex.Pattern.compile("\u001b(\\[[0-9;]*)?");

    /**
     * Asks the terminal for the cursor position (DSR 6, answered {@code ESC [ row ; col R}) and waits up to 200 ms, so a
     * terminal that doesn't answer never holds up the start.
     *
     * @param typed gets every other key read meanwhile
     * @return the 0-based row, or -1 without an answer
     */
    private int cursorRow(StringBuilder typed) throws IOException {
        PrintWriter w = terminal.writer();
        w.print("\u001b[6n");
        w.flush();
        var in = terminal.reader();
        long end = System.nanoTime() + 200_000_000L;
        StringBuilder seq = new StringBuilder();
        while (System.nanoTime() < end) {
            int c = in.read(Math.max(1, (end - System.nanoTime()) / 1_000_000));
            if (c == org.jline.utils.NonBlockingReader.EOF) {
                break;
            }
            if (c < 0) {
                continue;
            }
            if (seq.isEmpty() && c != 27) {
                typed.appendCodePoint(c);
                continue;
            }
            seq.appendCodePoint(c);
            var m = CPR.matcher(seq);
            if (m.matches()) {
                return Integer.parseInt(m.group(1)) - 1;
            }
            if (!CPR_PART.matcher(seq).matches()) {
                // Another key sequence, such as an arrow: it is the user's.
                typed.append(seq);
                seq.setLength(0);
            }
        }
        typed.append(seq);
        return -1;
    }


    /** Draws the status line: through a widget while the prompt reads (JLine's lock), else under this TUI's lock. */
    private void paintStatus(String text) {
        List<AttributedString> lines = new java.util.ArrayList<>(2);
        StatusLine sl = statusLine;
        String row = sl == null ? null : sl.state.waitingRow(terminal.getWidth());
        if (row != null) {
            // Spec 068: the waiting questions, in the warning color, above the status line.
            String r = TerminalSafe.escape(row);
            lines.add(styler.color() ? new AttributedString(r, AttributedStyle.DEFAULT.foreground(AttributedStyle.YELLOW).bold())
                    : new AttributedString(r));
        }
        if (!text.isEmpty()) {
            lines.add(styler.color() ? new AttributedString(text, AttributedStyle.DEFAULT.faint()) : new AttributedString(text));
        }
        statusLines = List.copyOf(lines);
        if (reader.isReading()) {
            try {
                reader.callWidget("jharness-status");
                return;
            } catch (IllegalStateException e) {
                // The prompt just ended; draw it the other way.
            }
        }
        synchronized (this) {
            if (status != null) {
                status.update(statusLines);
                terminal.flush();
            }
        }
    }

    /** Spec 097: a dim line above the prompt saying what the browser did, from its thread. */
    private void browserNote(String text) {
        String line = styler.dim(TerminalSafe.escape("▸ from the browser: " + text));
        if (reader.isReading()) {
            reader.printAbove(line);
        } else {
            synchronized (this) {
                raw.println(line);
                raw.flush();
            }
        }
    }

    /** A line above the prompt, from another thread. */
    private void notice(String text) {
        String line = styler.error(TerminalSafe.escape(text));
        if (reader.isReading()) {
            reader.printAbove(line);
        } else {
            synchronized (this) {
                raw.println(line);
                raw.flush();
            }
        }
    }

    private void stopStatus() {
        StatusLine l = statusLine;
        statusLine = null;
        if (l != null) {
            l.close();
        }
        synchronized (this) {
            if (status != null) {
                // Empty first, so the rows it used are cleared and the shell gets a clean screen (release test F-02).
                status.update(java.util.Collections.emptyList());
                status.close();
                status = null;
                terminal.flush();
            }
        }
    }

    /** Set when a finished subagent woke the prompt (spec 054), so the interrupt isn't Ctrl+C. */
    private volatile boolean delivering;

    private void loop(Session session) {
        boolean keepTyping = false;
        while (true) {
            if (keepTyping) {
                // The user had begun a message when the wake came: it brings the replies along, as spec 054 says.
                keepTyping = false;
            } else if (live) {
                maybeAutoTurn(session);
            } else if (talking == null && session.deliveryPending() && autoTurn(session)) {
                continue;
            }
            String line;
            StatusLine sl = statusLine;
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
                } else if (delivering && e.getPartialLine() != null && !e.getPartialLine().isEmpty()) {
                    // Keys typed after the wake was sent but before it arrived stay in the prompt.
                    restoreBuffer = e.getPartialLine();
                    keepTyping = true;
                } else if (!delivering && (e.getPartialLine() == null || e.getPartialLine().isEmpty())) {
                    // Ctrl-C clears the line, as in a shell; at an empty prompt it says how to quit (release test F-01).
                    reader.printAbove(styler.dim("▸ Ctrl-D or /exit quits"));
                }
                continue;
            } catch (EndOfFileException e) {
                break;
            } finally {
                // A finished subagent may have woken the prompt (spec 054); the wake is spent either way.
                promptThread = null;
                delivering = false;
                Thread.interrupted();
            }
            String t = line.strip();
            if (t.isEmpty()) {
                continue;
            }
            if (t.startsWith("/")) {
                if (!command(session, t)) {
                    break;
                }
                continue;
            }
            send(session, t);
        }
    }

    /**
     * A message for the agent the prompt talks to. On a live terminal a main-agent message runs on the worker, or waits
     * in the queue while a turn runs (spec 055 AC-02); otherwise the turn runs here.
     */
    private void send(Session session, String t) {
        if (talking != null) {
            ended(talkTurn(session, t));
            return;
        }
        if (!live) {
            autoRun = 0;
            autoCapped = false;
            ended(turn(session, t));
            return;
        }
        synchronized (turns) {
            if (stopping) {
                return;
            }
            if (busy) {
                queued.add(t);
                raw.println(styler.dim(TerminalSafe.escape("▸ queued: " + cut(t, 80) + " (it goes to the main agent when this turn ends; Esc stops the turn)")));
                out.flush();
                return;
            }
            autoRun = 0;
            autoCapped = false;
            startWorker(session, t);
        }
    }

    /** Guards {@link #busy}, {@link #queued}, {@link #stopping} and {@link #worker} (spec 055). */
    private final Object turns = new Object();
    /** Whether a main turn runs on the worker; the prompt reads meanwhile. */
    private volatile boolean busy;
    /** Messages sent during the running turn, in order; they go next, as one message. */
    private final List<String> queued = new java.util.ArrayList<>();
    /** Set when the session ends: no turn starts any more. */
    private boolean stopping;
    private Thread worker;

    /** Spec 081, for tests: how many code blocks /copy can take. */
    int codeBlocks() {
        return styler.blocks().size();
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
    private void startWorker(Session session, String first) {
        busy = true;
        above.above(true);
        prompter().hold = true;
        worker = Thread.ofPlatform().daemon().name("main-turn").start(() -> work(session, first));
    }

    /**
     * Spec 098: {@code /compact} from the browser runs on the worker like a turn, so messages queue behind it and Esc and
     * {@code /exit} work as they do for a turn; then the queued messages run.
     */
    private void startCompact(Session session) {
        busy = true;
        above.above(true);
        prompter().hold = true;
        worker = Thread.ofPlatform().daemon().name("main-turn").start(() -> {
            String next = null;
            try {
                out.println("Compacting…");
                out.flush();
                out.println(session.loop().compact());
                out.flush();
            } catch (RuntimeException e) {
                raw.println(styler.error(TerminalSafe.escape("[error: " + e + "]")));
            }
            synchronized (turns) {
                if (!stopping && !queued.isEmpty()) {
                    next = String.join("\n\n", queued);
                    queued.clear();
                } else {
                    finishWork();
                    return;
                }
            }
            work(session, next);
        });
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
                    ended(turn(session, text));
                } else {
                    autoTurn(session);
                }
                synchronized (turns) {
                    if (!stopping && !queued.isEmpty()) {
                        text = String.join("\n\n", queued);
                        queued.clear();
                        autoRun = 0;
                        autoCapped = false;
                        continue;
                    }
                    if (!stopping && wantsAutoTurn(session)) {
                        text = null;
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
        // The prompt kept reading, so the status line is redrawn here, without "working".
        StatusLine sl = statusLine;
        if (sl != null) {
            sl.refreshNow();
        }
        prompter().hold = false;
        try {
            // Spec 078: every thread's partial line, not only the worker's; one left behind would land on the input line.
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
        if (autoRun < max) {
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
    private void contextLine(Session session) {
        String n = session.contextNotice();
        if (n != null) {
            raw.println(n.startsWith("Context window:") ? styler.dim(TerminalSafe.escape(n)) : styler.error(TerminalSafe.escape("▸ " + n)));
        }
    }

    /** {@code /exit}, Ctrl-D or the end of input (spec 055 AC-05): the running turn stops, and the session ends after it. */
    private void stopTurns(Session session) {
        Thread w;
        synchronized (turns) {
            stopping = true;
            queued.clear();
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

    /** Commands that change the conversation or take the prompt, which wait while a main turn runs (spec 055 AC-05). */
    private boolean waitsForTurn(String cmd, String arg) {
        boolean waits = switch (cmd) {
            case "/clear", "/compact", "/diff", "/undo", "/rewind", "/follow" -> true;
            case "/model" -> !arg.isEmpty();
            case "/switch" -> !arg.isEmpty() && !arg.equals("main");
            default -> false;
        };
        if (waits && busy) {
            out.println(cmd + " waits until the main agent's turn ends (Esc stops it).");
            return true;
        }
        return false;
    }

    private void ended(TurnResult r) {
        if (r.reply() != null && !r.reply().isBlank()) {
            lastReply = r.reply();
        }
        out.println();
        if (!r.stopReason().equals("done")) {
            raw.println(styler.error("[" + r.stopReason() + (r.error() == null ? "" : ": " + r.error()) + "]"));
        }
        out.flush();
    }

    /** Automatic main turns in a row since the user's last message (spec 054, {@code agent.autoTurns}). */
    private int autoRun;
    /** Whether the user was told that the limit of automatic turns was reached. */
    private boolean autoCapped;
    /** The thread reading the main prompt, while it reads; a finished subagent wakes it (spec 054). */
    private volatile Thread promptThread;

    /**
     * Background subagents finished (spec 054): the main agent takes a turn with their replies, unless {@code agent.autoTurns}
     * such turns already ran in a row since the user's last message.
     *
     * @return true if a turn ran
     */
    private boolean autoTurn(Session session) {
        int max = session.settings().agent().autoTurns();
        if (autoRun >= max) {
            if (max > 0 && !autoCapped) {
                raw.println(styler.error("▸ the main agent went on by itself " + max + (max == 1 ? " time" : " times")
                        + " in a row (agent.autoTurns); the next replies wait for your message"));
                out.flush();
            }
            autoCapped = true;
            return false;
        }
        autoRun++;
        raw.println(styler.step("▸ the main agent goes on with the finished subagents' replies (Esc stops it)"));
        out.flush();
        TurnResult r = turn(session, null);
        if (r == null) {
            autoRun--;
            return false;
        }
        if (r.stopReason().equals("interrupted")) {
            // Esc on an automatic turn stops the chain until the user writes again.
            autoRun = max;
            autoCapped = true;
        }
        ended(r);
        return true;
    }

    /**
     * On a subagent's thread when a background subagent finished (spec 054): if the user sits at an empty main prompt,
     * wakes it so the main agent can take its turn. Otherwise the reply waits: for the end of the running turn, or for
     * the message being typed, which brings it along.
     */
    private void subagentFinished() {
        if (live) {
            Session s = current;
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
    private void showAgent(String name) {
        StatusLine sl = statusLine;
        if (sl != null) {
            sl.state.agent = name;
            sl.refreshNow();
        }
    }

    /** Spec 067: a main-agent question is waiting to take the prompt. */
    private volatile boolean answerNow;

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
        answer(session, "main");
        return true;
    }

    /** Text the user was typing when a question took the prompt (spec 067); the next prompt starts with it. */
    private volatile String restoreBuffer;

    /**
     * The prompt: {@code > }, or {@code sub-2> } while talking to a subagent; the status line shows the mode (spec 071). On a live
     * terminal a thin dim line across the screen sits above it (spec 067), one column short so it never wraps.
     */
    String promptText() {
        String t = talking;
        String p = t == null ? "> " : t + "> ";
        if (!live) {
            return p;
        }
        int width = Math.max(1, terminal.getWidth() - 1);
        return styler.dim("─".repeat(width)) + "\n" + p;
    }

    /** For tests (spec 084): runs just before the prompt starts reading, to hold a read back as a slow machine would. */
    volatile Runnable beforeRead;

    /** The {@code > } prompt, with modified keys reported only while it reads (spec 014 AC-01). */
    private String readPrompt() {
        promptThread = Thread.currentThread();
        boolean keys = live;
        out.flush();
        try {
            above.endLine();
        } catch (IOException e) {
            // The terminal is gone; readLine says so.
        }
        // The key mode goes straight to the terminal, never into a line above the prompt.
        PrintWriter direct = terminal.writer();
        if (keys) {
            direct.print(MODIFY_KEYS_ON);
            direct.flush();
        }
        TuiReader tr = reader instanceof TuiReader x ? x : null;
        try {
            if (tr != null && live) {
                tr.promptOnResize = this::promptText;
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
        styler.reset();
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

    /** {@code /network} (spec 011 AC-09): list, edit and reload the rules files. */
    private void network(Session session, String arg) {
        EgressProxy p = session.proxy();
        if (p == null) {
            out.println("This session has no egress proxy.");
            return;
        }
        List<String> a = arg.isEmpty() ? List.of() : List.of(arg.split("\\s+"));
        String sub = a.isEmpty() ? "list" : a.getFirst();
        boolean project = a.contains("--project");
        List<String> targets = a.stream().skip(1).filter(x -> !x.equals("--project")).toList();
        NetworkRules r = p.rules();
        switch (sub) {
            case "list" -> {
                listRules("General rules", r.general(), "");
                listRules("Project rules", r.project(), r.trusted() ? "" : " (project not trusted: only deny lines count)");
                out.println("Model endpoints, allowed automatically: "
                        + (r.automatic().isEmpty() ? "none" : String.join(", ", r.automatic().stream().map(x -> x.line().substring(6)).toList())));
                out.println("Built-in denies (unless an allow names the address): " + String.join(", ", NetworkRules.BUILT_IN_DENY));
                out.println("Allowed for this session: " + (p.sessionAllows().isEmpty() ? "none" : String.join(", ", p.sessionAllows())));
            }
            case "reload" -> {
                try {
                    p.reload();
                    out.println("Network rules reloaded.");
                } catch (ConfigException e) {
                    raw.println(styler.error(e.getMessage()));
                }
            }
            case "allow", "deny", "remove" -> {
                if (targets.size() != 1) {
                    out.println("Usage: /network " + sub + " HOST|*.SUFFIX|IP|CIDR[:PORT] [--project]");
                    return;
                }
                if (project && !r.trusted()) {
                    out.println("This project isn't trusted, so its rules file can't be edited with --project; edit the general file instead.");
                    return;
                }
                Path file = project ? r.project().path() : r.general().path();
                try {
                    if (sub.equals("remove")) {
                        int n = RulesEditor.remove(file, targets.getFirst());
                        out.println(n == 0 ? "No rule names " + targets.getFirst() + " in " + file + "." : "Removed " + n + " line(s) from " + file + ".");
                    } else {
                        String line = RulesEditor.add(file, sub.equals("allow") ? Rule.Action.ALLOW : Rule.Action.DENY, targets.getFirst());
                        out.println("Added \"" + line + "\" to " + file + ".");
                    }
                    p.reload();
                } catch (IllegalArgumentException e) {
                    raw.println(styler.error(e.getMessage()));
                } catch (IOException e) {
                    raw.println(styler.error("cannot write " + file + ": " + e.getMessage()));
                } catch (ConfigException e) {
                    raw.println(styler.error(e.getMessage()));
                }
            }
            default -> out.println("Usage: /network [list|allow X|deny X|remove X|reload] [--project]");
        }
    }

    private void listRules(String title, RulesFile f, String note) {
        out.println(title + ": " + f.path() + note);
        f.defaultAction().ifPresent(d -> out.println("  default " + d.word()));
        if (f.rules().isEmpty() && f.defaultAction().isEmpty()) {
            out.println("  (none)");
        }
        for (Rule x : f.rules()) {
            out.println("  " + x.line());
        }
    }

    /** Prints whole lines of the streamed reply, styled; the rest waits for its newline (AC-02). Package-private for tests. */
    synchronized void stream(String delta) {
        pending.append(delta);
        int nl;
        boolean printed = false;
        while ((nl = pending.indexOf("\n")) >= 0) {
            raw.println(styler.line(pending.substring(0, nl)));
            pending.delete(0, nl + 1);
            printed = true;
        }
        if (printed) {
            out.flush();
        }
    }

    /** Ends the thinking text with a blank line before whatever comes next. */
    private void closeThinking() {
        if (thinkingOpen) {
            thinkingOpen = false;
            out.println();
            out.println();
            out.flush();
        }
    }

    /** @return whether a partial line was printed */
    private boolean flushPending() {
        if (!pending.isEmpty()) {
            raw.print(styler.line(pending.toString()));
            pending.setLength(0);
            out.flush();
            return true;
        }
        return false;
    }

    private static String cut(String s, int max) {
        String one = s.strip().replaceAll("\\s+", " ");
        return one.length() <= max ? one : one.substring(0, max) + "…";
    }

    private static String modelName(Session s) {
        return s.profile() != null ? s.profile() : s.loop().provider().provider();
    }

    /** @return false to quit */
    boolean command(Session session, String line) {
        String[] parts = line.split("\\s+", 2);
        parts[0] = ALIASES.getOrDefault(parts[0], parts[0]);
        if (waitsForTurn(parts[0], parts.length > 1 ? parts[1].strip() : "")) {
            out.flush();
            return true;
        }
        switch (parts[0]) {
            case "/exit" -> {
                return false;
            }
            case "/help" -> {
                out.print(HELP);
                List<String> c = session.commands().describe();
                if (!c.isEmpty()) {
                    out.println("Your commands:");
                    c.forEach(out::println);
                }
                var agents = session.customAgents();
                if (!agents.isEmpty()) {
                    out.println("Your agents (/a-NAME TASK starts one in the background):");
                    agents.forEach((name, desc) -> out.printf("  %-15s %s%n", "/a-" + name, desc));
                }
            }
            case "/context" -> {
                var c = session.loop().context();
                out.println(String.format("Context: %s%,d of %,d tokens (%d%%)%s", c.estimated() ? "about " : "", c.tokens(), c.window(),
                        (int) Math.round(100.0 * c.tokens() / c.window()),
                        c.autoCompact() ? String.format(" · compacts at about %,d", c.threshold()) : " · automatic compaction is off"));
                if (c.compactedThrough() > 0) {
                    out.println("Turns up to " + c.compactedThrough() + " are kept as a summary.");
                }
            }
            case "/clear" -> {
                int n = session.clear();
                out.println(n == 0 ? "The conversation is already empty."
                        : "Cleared " + n + (n == 1 ? " message" : " messages") + " from the conversation; the model starts fresh. Your files are"
                                + " unchanged, the session log keeps everything (jharness log), and /undo and /rewind stop here.");
                if (talking != null) {
                    out.println("That was the main agent's conversation; " + talking + " keeps its own.");
                }
            }
            case "/compact" -> {
                if (!busy(session, "/compact")) {
                    out.println("Compacting…");
                    out.flush();
                    out.println(session.loop().compact());
                }
            }
            case "/diff" -> {
                String d = session.loop().lastTurnDiff();
                out.print(d.isEmpty() ? "No file changes in the last turn.\n" : d);
            }
            case "/undo" -> {
                if (!busy(session, "/undo")) {
                    out.println(session.loop().undo(line.contains("--force")).message());
                }
            }
            case "/rewind" -> {
                String[] a = line.split("\\s+");
                if (busy(session, "/rewind")) {
                    break;
                }
                if (a.length < 2 || !a[1].matches("[0-9]+")) {
                    out.println("Usage: /rewind N [--force]. Turns: " + session.loop().turns());
                } else {
                    try {
                        out.println(session.loop().rewind(Integer.parseInt(a[1]), line.contains("--force")).message());
                    } catch (IllegalArgumentException e) {
                        out.println(e.getMessage());
                    }
                }
            }
            case "/mount" -> mount(session, parts.length > 1 ? parts[1].strip() : "");
            case "/unmount" -> {
                if (parts.length < 2 || parts[1].isBlank()) {
                    out.println("Usage: /unmount PATH");
                } else {
                    try {
                        out.println(TerminalSafe.escape(session.mounts().remove(parts[1].strip(), "user")));
                    } catch (IllegalArgumentException | IOException e) {
                        raw.println(styler.error(TerminalSafe.escape(String.valueOf(e.getMessage()))));
                    }
                }
            }
            case "/model" -> {
                if (parts.length == 1) {
                    if (session.models().all().isEmpty()) {
                        out.println("No model profiles in settings.json.");
                    }
                    for (Map.Entry<String, ModelProfile> e : session.models().all().entrySet()) {
                        ModelProfile p = e.getValue();
                        out.println((e.getKey().equals(session.profile()) ? "* " : "  ") + e.getKey() + "  " + p.provider() + "  " + p.model());
                    }
                } else {
                    try {
                        session.switchModel(parts[1].strip());
                        out.println("Model: " + session.profile());
                        contextLine(session);
                    } catch (ConfigException e) {
                        out.println(e.getMessage());
                    }
                }
            }
            case "/extensions" -> extensions(session, parts.length > 1 ? parts[1].strip() : "");
            case "/mode" -> mode(session, parts.length > 1 ? parts[1].strip() : "");
            case "/agents", "/stop", "/follow", "/switch", "/answer" -> {
                // Spec 072: a custom agent's name stands for the subagent running as it, such as /follow jack.
                String who = subagentFor(session, parts.length > 1 ? parts[1].strip() : "");
                if (who != null) {
                    switch (parts[0]) {
                        case "/agents" -> agents(session, who);
                        case "/stop" -> stop(session, who);
                        case "/follow" -> follow(session, who);
                        case "/switch" -> switchTo(session, who);
                        default -> answer(session, who);
                    }
                }
            }
            case "/network" -> network(session, parts.length > 1 ? parts[1].strip() : "");
            case "/todos" -> todos(session, parts.length > 1 ? parts[1].strip() : "");
            case "/processes" -> processes(session, parts.length > 1 ? parts[1].strip() : "");
            case "/copy" -> copy(parts.length > 1 ? parts[1].strip() : "");
            case "/thinking" -> {
                showThinking = !showThinking;
                out.println("Thinking: " + (showThinking ? "shown" : "hidden"));
            }
            case "/events" -> {
                if (parts.length == 1) {
                    out.println("Events: " + events + " (none, steps or all). Session log: " + session.logPath());
                } else if (UiSettings.EVENT_LEVELS.contains(parts[1].strip())) {
                    events = parts[1].strip();
                    out.println("Events: " + events);
                } else {
                    out.println("Usage: /events [none|steps|all]");
                }
            }
            case "/view" -> view(session);
            case "/usage" -> usage(session);
            default -> {
                if (parts[0].startsWith("/a-")) {
                    startAgent(session, parts[0].substring(3), parts.length > 1 ? parts[1].strip() : "");
                } else if (!parts[0].startsWith("/c-") || !custom(session, parts[0].substring(3), parts.length > 1 ? parts[1].strip() : "")) {
                    out.println("Unknown command " + parts[0] + ". Type /help for the commands.");
                }
            }
        }
        out.flush();
        return true;
    }

    /**
     * A command from {@code ~/.jharness/commands/} or the project's (spec 035): its prompt runs as a turn
     * (to the switched-to subagent, if any), or its text is printed.
     *
     * @return false if there is no such command
     */
    private boolean custom(Session session, String name, String args) {
        var runner = session.commands();
        if (runner.get(name) == null) {
            return false;
        }
        dev.jharness.agent.CommandRunner.Expansion x;
        try {
            x = runner.run(name, args);
        } catch (RuntimeException e) {
            raw.println(styler.error(String.valueOf(e.getMessage())));
            return true;
        }
        if (x.print() != null) {
            out.println(x.print());
        } else if (x.prompt() != null && !x.prompt().isBlank()) {
            raw.println(styler.dim("/c-" + name + " → " + (x.prompt().length() > 100 ? x.prompt().substring(0, 100).replace('\n', ' ') + "…"
                    : x.prompt().replace('\n', ' '))));
            out.flush();
            send(session, x.prompt());
        }
        return true;
    }

    /** Spec 072: a user-started subagent's reply, styled as a reply; it was never given to the main agent. */
    private String userReply(String name) {
        Session s = current;
        String reply = s == null ? null : s.subagentReply(name);
        if (reply == null || reply.isBlank()) {
            return styler.dim("(no reply)");
        }
        // Its own styler: the main reply may be inside a code block right now.
        Styler st = new Styler(styler.color()).unnumbered();
        st.width(() -> terminal.getWidth() > 1 ? terminal.getWidth() : 80);
        StringBuilder b = new StringBuilder();
        for (String l : reply.strip().split("\n", -1)) {
            if (!b.isEmpty()) {
                b.append('\n');
            }
            b.append(st.line(l));
        }
        return b.toString();
    }

    /** Spec 072: the subagents the user started with {@code /a-NAME}, whose replies are shown when they finish. */
    private final java.util.Set<String> userStarted = java.util.concurrent.ConcurrentHashMap.newKeySet();

    /** {@code /a-NAME TASK} (spec 072): starts a custom agent as a background subagent; its reply is shown here when it ends. */
    private void startAgent(Session session, String agent, String task) {
        if (task.isEmpty()) {
            out.println("Usage: /a-" + agent + " TASK, such as /a-" + agent + " review the changes in src/");
            return;
        }
        try {
            String name = session.startAgent(agent, task);
            out.println("/follow " + agent + " watches it, /switch " + agent + " talks to it, /stop " + agent + " stops it (or use " + name
                    + "); its reply shows here.");
        } catch (Exception e) {
            raw.println(styler.error(TerminalSafe.escape("▸ " + e.getMessage())));
        }
    }

    /** The browser view of this session (spec 048), started on the first {@code /view}. */
    private dev.jharness.web.SessionViewer viewer;

    private void view(Session session) {
        var web = session.settings().web();
        if (viewer == null) {
            // Spec 100: a fixed port keeps a tailscale serve mapping valid across runs; host names let other devices in.
            dev.jharness.web.SessionViewer.Remote remote = web.remote()
                    ? new dev.jharness.web.SessionViewer.Remote(web.hosts(), web.pathFor(folderName(session))) : null;
            try {
                viewer = dev.jharness.web.SessionViewer.start(LiveFeed.of(session), web.port(), live ? new BrowserControl(session) : null, remote);
            } catch (java.net.BindException e) {
                raw.println(styler.error("Can't start the viewer: port " + web.port() + " (web.port) is in use, maybe by another jharness."
                        + " Give each project its own web.port in its .jharness/settings.json."));
                return;
            } catch (IOException | RuntimeException e) {
                raw.println(styler.error("Can't start the viewer: " + TerminalSafe.escape(String.valueOf(e.getMessage()))));
                return;
            }
        }
        // Spec 097: two links. The first only watches, so it can be shared; the second can also send messages, answer
        // questions, stop a turn and switch the mode.
        out.println("Watch:   " + viewer.url());
        if (viewer.controlUrl() == null) {
            out.println("Read-only, on this machine only; it stops when you quit.");
            return;
        }
        out.println("Control: " + viewer.controlUrl());
        if (viewer.remote() == null) {
            out.println("On this machine only; it stops when you quit. Anyone with the control link can approve what the agent does.");
            return;
        }
        // Spec 100: the same through Tailscale Serve, and a one-time code a phone scans to pair.
        var remote = viewer.remote();
        out.println("Remote watch:   " + viewer.remoteUrl());
        out.println("Remote control: " + viewer.remoteControlUrl());
        String code = viewer.newPairingCode();
        String pair = viewer.pairUrl(code);
        out.println("Pair a phone or another computer (once, within 10 minutes; /view makes a new code): " + pair);
        out.flush();
        // Its own colours, so it scans on a dark theme too; raw, as the escape codes are ours.
        raw.print(dev.jharness.web.QrCode.of(pair).terminal(2, styler.color()));
        raw.flush();
        out.println("Tailscale serves it once you run, on this machine:");
        out.println("  tailscale serve --bg --set-path " + remote.path() + " http://127.0.0.1:" + viewer.port());
        if (web.port() == 0) {
            out.println("The port changes each run: set web.port in .jharness/settings.json so that mapping keeps working.");
        }
        out.println("Only your tailnet reaches it, and it stops when you quit. Anyone with the control link or a paired browser can approve"
                + " what the agent does.");
    }

    /** The workspace folder's name, for the default web path (spec 100). */
    private static String folderName(Session session) {
        java.nio.file.Path f = session.workspace().root().getFileName();
        return f == null ? "jharness" : f.toString();
    }

    /** For tests (spec 097): the viewer {@code /view} started, or null. */
    dev.jharness.web.SessionViewer viewer() {
        return viewer;
    }

    /** Spec 097: the thread whose question read the browser ends. */
    private volatile Thread webAnswerThread;

    /** Ends the terminal's read of the question asked on {@code t}, so it takes the browser's answer. */
    private void wakeAsking(Thread t) {
        webAnswerThread = t;
        for (int i = 0; i < 200; i++) {
            if (reader.isReading()) {
                try {
                    reader.callWidget("jharness-web-answer");
                    return;
                } catch (IllegalStateException e) {
                    // The read just ended; try again.
                }
            }
            try {
                Thread.sleep(10);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            }
        }
        t.interrupt();
    }

    /** The modes the browser may choose (spec 097): not auto, which the terminal confirms first. */
    static final List<String> BROWSER_MODES = List.of("ask", "accept-edits", "plan", "auto");
    /** Spec 098: how much of a background process's output the panel shows. */
    static final int PANEL_OUTPUT = 4_000;
    /** The longest message the browser may send. */
    static final int BROWSER_MAX_MESSAGE = 100_000;

    /**
     * Spec 097 (D-130): what the control link may do. Messages go to the main agent, as on the prompt with no /switch;
     * each action is logged as {@code web.control} and noted in the terminal.
     */
    final class BrowserControl implements dev.jharness.web.Control {
        private final Session session;
        /** Spec 099: subagents the browser is talking to now; each turn runs on its own thread. */
        private final java.util.Set<String> browserTalks = java.util.concurrent.ConcurrentHashMap.newKeySet();

        BrowserControl(Session session) {
            this.session = session;
        }

        /** Spec 100: a pairing try from a browser, noted in the terminal and logged. */
        @Override
        public void paired(String host, boolean ok, boolean voided) {
            browserNote(ok ? "a browser paired through " + host + "; it can control this session until you quit"
                    : voided ? "a wrong pairing code from " + host + "; that was the fifth, so the code is void (/view makes a new one)"
                            : "a wrong pairing code from " + host);
            logged("pair", ok ? "paired" : voided ? "voided" : "refused");
        }

        private void logged(String action, String outcome) {
            session.publish("web.control", dev.jharness.events.Json.object().put("action", action).put("outcome", outcome));
        }

        @Override
        public String state() {
            var o = dev.jharness.events.Json.object();
            synchronized (turns) {
                o.put("busy", busy).put("queued", queued.size());
            }
            o.put("mode", session.permissionMode());
            var m = o.putArray("modes");
            BROWSER_MODES.forEach(m::add);
            panels(o);
            var qs = o.putArray("questions");
            for (TerminalPrompter.Waiting w : prompter().waiting()) {
                questionJson(qs.addObject().put("id", w.id()).put("asking", w.asking()), w);
            }
            // Spec 099: background subagents' held questions, which the browser answers without the terminal.
            session.heldQuestions().forEach((name, op) -> questionJson(qs.addObject().put("agent", name).put("asking", false),
                    new TerminalPrompter.Waiting(0, op, false)));
            return dev.jharness.events.Json.write(o);
        }

        private void questionJson(com.fasterxml.jackson.databind.node.ObjectNode q, TerminalPrompter.Waiting w) {
            var d = w.op().detail();
            q.put("api", w.op().api()).put("summary", w.op().summary()).put("kind", w.op().kind().name().toLowerCase(java.util.Locale.ROOT));
            String diff = d.path("diff").asText("");
            q.put("diff", diff.length() > 200_000 ? diff.substring(0, 200_000) + "\n…" : diff);
            q.put("review", d.path("review").path("reason").asText(""));
            String text = d.path("text").asText(d.path("plan").asText(""));
            q.put("text", text.length() > 200_000 ? text.substring(0, 200_000) + "\n…" : text);
            var c = q.putArray("choices");
            w.choices().forEach(c::add);
        }

        /** Spec 098: the model, agents, todos and background processes the panels show. */
        private void panels(com.fasterxml.jackson.databind.node.ObjectNode o) {
            o.put("model", session.profile());
            var ms = o.putArray("models");
            session.models().all().keySet().forEach(ms::add);
            String t = talking;
            o.put("talking", t);
            var tu = o.putArray("turns");
            session.loop().turnsNow().forEach(tu::add);
            var cm = o.putArray("commands");
            try {
                session.commands().commands().forEach((name, c) -> {
                    var x = cm.addObject().put("name", name).put("description", c.description() == null ? "" : c.description());
                    var as = x.putArray("args");
                    if (c.args() != null) {
                        c.args().forEach(as::add);
                    }
                });
            } catch (RuntimeException e) {
                // Commands that don't load are reported in the terminal (/extensions); the panel lists none.
            }
            var ca = o.putArray("customAgents");
            session.customAgents().forEach((name, desc) -> ca.addObject().put("name", name).put("description", desc));
            var ag = o.putArray("agents");
            var td = o.putObject("todos");
            todoJson(td, "main");
            for (Session.Subagent a : session.subagents()) {
                ag.addObject().put("name", a.name()).put("customAgent", a.customAgent()).put("task", cut(a.task(), 300))
                        .put("status", a.status()).put("steps", a.steps()).put("durationMs", a.durationMs()).put("model", a.model())
                        .put("open", a.open()).put("talkedTo", a.name().equals(t) || browserTalks.contains(a.name()));
                todoJson(td, a.name());
            }
            var ps = o.putArray("processes");
            for (var p : session.backgroundProcesses()) {
                var b = p.process();
                var x = ps.addObject().put("id", p.id()).put("tool", p.tool()).put("op", p.op()).put("agent", p.agent())
                        .put("summary", p.summary()).put("status", p.status()).put("output", b.tail(PANEL_OUTPUT));
                if (b.serves() != 0 && b.alive()) {
                    x.put("url", dev.jharness.process.BuildOperations.url(b.serves()));
                }
            }
        }

        private void todoJson(com.fasterxml.jackson.databind.node.ObjectNode td, String agent) {
            List<String[]> items = session.todos(agent);
            if (!items.isEmpty()) {
                var a = td.putArray(agent);
                items.forEach(i -> a.addObject().put("status", i[0]).put("text", i[1]));
            }
        }

        private String field(com.fasterxml.jackson.databind.JsonNode args, String key) {
            var v = args.path(key);
            if (!v.isTextual() || v.asText().isBlank()) {
                throw new IllegalArgumentException("\"" + key + "\" must be text");
            }
            return v.asText().strip();
        }

        /** Spec 098 (D-131): the panels' actions, each the same as its command in the terminal. */
        @Override
        public String act(String action, com.fasterxml.jackson.databind.JsonNode args) {
            String said = switch (action) {
                case "agent.start" -> {
                    String agent = field(args, "agent");
                    String task = field(args, "task");
                    if (task.length() > BROWSER_MAX_MESSAGE) {
                        throw new IllegalArgumentException("The task is longer than " + BROWSER_MAX_MESSAGE + " characters.");
                    }
                    String name;
                    try {
                        name = session.startAgent(agent, task);
                    } catch (IllegalArgumentException e) {
                        throw e;
                    } catch (Exception e) {
                        throw new IllegalStateException(String.valueOf(e.getMessage()));
                    }
                    browserNote("/a-" + agent + " " + cut(task, 80) + " (" + name + ")");
                    yield "Started " + agent + " as " + name + ".";
                }
                case "agent.stop" -> {
                    String name = field(args, "name");
                    if (name.equals("all")) {
                        List<String> stopped = session.stopSubagents();
                        if (stopped.isEmpty()) {
                            throw new IllegalStateException("No subagent is running.");
                        }
                        browserNote("/stop all");
                        yield "Stopped " + String.join(", ", stopped) + ".";
                    }
                    if (!session.stopSubagent(name)) {
                        throw new IllegalStateException(name + " isn't running.");
                    }
                    browserNote("/stop " + name);
                    yield "Stopped " + name + ".";
                }
                case "todo" -> {
                    String agent = field(args, "agent");
                    String what = field(args, "change");
                    if (!TODO_ACTIONS.contains(what)) {
                        throw new IllegalArgumentException("\"change\" is add, done or remove");
                    }
                    String changed = session.changeTodos(agent, what, field(args, "value"));
                    browserNote("/todos " + agent + " " + what + " " + cut(args.path("value").asText(), 80));
                    yield "Changed " + agent + "'s todo list: " + changed + ".";
                }
                case "process.stop" -> {
                    String id = field(args, "id");
                    if (id.equals("all")) {
                        List<String> stopped = session.stopProcesses();
                        if (stopped.isEmpty()) {
                            throw new IllegalStateException("No background process is running.");
                        }
                        browserNote("/processes stop all");
                        yield "Stopped " + String.join(", ", stopped) + ".";
                    }
                    session.stopProcess(id);
                    browserNote("/processes stop " + id);
                    yield "Stopped " + id + ".";
                }
                case "model" -> {
                    String name = field(args, "name");
                    synchronized (turns) {
                        if (busy) {
                            throw new IllegalStateException("The model changes once the main agent's turn ends.");
                        }
                    }
                    try {
                        session.switchModel(name);
                    } catch (dev.jharness.config.ConfigException e) {
                        throw new IllegalArgumentException(e.getMessage());
                    }
                    browserNote("/model " + name);
                    StatusLine sl = statusLine;
                    if (sl != null) {
                        sl.refreshNow();
                    }
                    yield "Model: " + session.profile() + ".";
                }
                case "agent.answer" -> {
                    String name = field(args, "name");
                    var op = session.heldQuestions().get(name);
                    if (op == null) {
                        throw new IllegalStateException(name + " isn't waiting for an answer.");
                    }
                    String c = field(args, "choice");
                    var a = choice(c);
                    if (!new TerminalPrompter.Waiting(0, op, false).choices().contains(c.substring(0, 1).toLowerCase(java.util.Locale.ROOT))) {
                        throw new IllegalArgumentException("This question takes " + String.join(", ", new TerminalPrompter.Waiting(0, op, false).choices()) + ".");
                    }
                    if (!session.answerSubagent(name, a)) {
                        throw new IllegalStateException(name + " isn't waiting for an answer.");
                    }
                    browserNote("answered " + name + ": " + op.api() + ": " + (a == dev.jharness.security.Prompter.Answer.ONCE ? "yes"
                            : a == dev.jharness.security.Prompter.Answer.ALWAYS ? "always" : "no"));
                    yield "Answered " + name + ".";
                }
                case "agent.talk" -> {
                    String name = field(args, "name");
                    String text = field(args, "text");
                    if (text.length() > BROWSER_MAX_MESSAGE) {
                        throw new IllegalArgumentException("The message is longer than " + BROWSER_MAX_MESSAGE + " characters.");
                    }
                    if (name.equals(talking)) {
                        throw new IllegalStateException("The terminal is talking to " + name + "; write there, or /switch main first.");
                    }
                    if (!session.subagentOpen(name)) {
                        throw new IllegalStateException(name + " is closed or unknown; start a new subagent instead.");
                    }
                    if (session.runningSubagents().contains(name) || !browserTalks.add(name)) {
                        throw new IllegalStateException(name + " is still running its turn.");
                    }
                    browserNote("to " + name + ": " + cut(text, 160));
                    Thread.ofPlatform().daemon().name("browser-talk-" + name).start(() -> {
                        try {
                            TurnResult r = session.talk(name, text, d -> {});
                            if (!r.stopReason().equals("done")) {
                                browserNote(name + "'s turn ended: " + r.stopReason());
                            }
                        } catch (RuntimeException e) {
                            browserNote(name + ": " + e.getMessage());
                        } finally {
                            browserTalks.remove(name);
                        }
                    });
                    yield "Sent to " + name + "; its reply shows in the timeline.";
                }
                case "rewind" -> {
                    var n = args.path("turn");
                    // As /rewind N: undoes every turn after turn N; 0 goes back to the start.
                    if (!n.isIntegralNumber() || !n.canConvertToInt() || n.asInt() < 0) {
                        throw new IllegalArgumentException("\"turn\" must be a turn number");
                    }
                    synchronized (turns) {
                        if (busy) {
                            throw new IllegalStateException("/rewind waits until the main agent's turn ends.");
                        }
                    }
                    List<String> running = session.runningSubagents();
                    if (!running.isEmpty()) {
                        throw new IllegalStateException("/rewind waits for the background subagents to end: " + String.join(", ", running) + ".");
                    }
                    // Never forced from the browser, as with undo.
                    String said2 = session.loop().rewind(n.asInt(), false).message();
                    browserNote("/rewind " + n.asInt() + " — " + said2);
                    yield said2;
                }
                case "command" -> {
                    String name = field(args, "name");
                    String cargs = args.path("args").asText("").strip();
                    if (cargs.length() > BROWSER_MAX_MESSAGE) {
                        throw new IllegalArgumentException("The arguments are longer than " + BROWSER_MAX_MESSAGE + " characters.");
                    }
                    var runner = session.commands();
                    if (runner.get(name) == null) {
                        throw new IllegalArgumentException("No command /c-" + name + ".");
                    }
                    dev.jharness.agent.CommandRunner.Expansion x = runner.run(name, cargs);
                    browserNote("/c-" + name + (cargs.isEmpty() ? "" : " " + cut(cargs, 80)));
                    if (x.print() != null) {
                        yield x.print();
                    }
                    if (x.prompt() == null || x.prompt().isBlank()) {
                        yield "/c-" + name + " did nothing.";
                    }
                    synchronized (turns) {
                        if (stopping) {
                            throw new IllegalStateException("The session is ending.");
                        }
                        if (busy) {
                            queued.add(x.prompt());
                            yield "Queued: /c-" + name + " goes to the main agent when this turn ends.";
                        }
                        autoRun = 0;
                        autoCapped = false;
                        startWorker(session, x.prompt());
                    }
                    yield "Sent /c-" + name + " to the main agent.";
                }
                case "diff" -> {
                    // Read-only: the reply carries the diff, and nothing is noted in the terminal. A running turn holds the
                    // loop, so this waits for no turn (spec 099).
                    synchronized (turns) {
                        if (busy) {
                            throw new IllegalStateException("The last diff shows once the main agent's turn ends.");
                        }
                    }
                    String d = session.loop().lastTurnDiff();
                    yield d.isEmpty() ? "No file changes in the last turn." : d.length() > 200_000 ? d.substring(0, 200_000) + "\n…" : d;
                }
                case "compact" -> {
                    synchronized (turns) {
                        if (stopping) {
                            throw new IllegalStateException("The session is ending.");
                        }
                        if (busy) {
                            throw new IllegalStateException("/compact waits until the main agent's turn ends.");
                        }
                        List<String> running = session.runningSubagents();
                        if (!running.isEmpty()) {
                            throw new IllegalStateException("/compact waits for the background subagents to end: " + String.join(", ", running) + ".");
                        }
                        browserNote("/compact");
                        startCompact(session);
                    }
                    yield "Compacting: the terminal and the timeline show the result; messages queue until it ends.";
                }
                case "clear", "undo" -> {
                    synchronized (turns) {
                        if (busy) {
                            throw new IllegalStateException("/" + action + " waits until the main agent's turn ends.");
                        }
                    }
                    String said2;
                    if (action.equals("clear")) {
                        int n = session.clear();
                        said2 = n == 0 ? "The conversation is already empty."
                                : "Cleared " + n + (n == 1 ? " message" : " messages") + " from the conversation; your files are unchanged.";
                    } else {
                        // Never forced from the browser: an undo over files changed since is the terminal's to decide.
                        said2 = session.loop().undo(false).message();
                    }
                    browserNote("/" + action + " — " + said2);
                    yield said2;
                }
                default -> throw new IllegalArgumentException("unknown action " + action);
            };
            logged(action, "done");
            return said;
        }

        @Override
        public String send(String text) {
            String t = text.strip();
            if (t.isEmpty()) {
                throw new IllegalArgumentException("Write a message first.");
            }
            if (t.length() > BROWSER_MAX_MESSAGE) {
                throw new IllegalArgumentException("The message is longer than " + BROWSER_MAX_MESSAGE + " characters.");
            }
            if (t.startsWith("/")) {
                throw new IllegalArgumentException("Slash commands aren't messages: run your /c- commands from the Commands panel, the rest in the terminal.");
            }
            synchronized (turns) {
                if (stopping) {
                    throw new IllegalStateException("The session is ending.");
                }
                if (busy) {
                    queued.add(t);
                    browserNote("queued: " + cut(t, 80));
                    logged("send", "queued");
                    return "Queued: it goes to the main agent when this turn ends.";
                }
                autoRun = 0;
                autoCapped = false;
                browserNote(cut(t, 200));
                logged("send", "started");
                startWorker(session, t);
            }
            return "Sent to the main agent.";
        }

        @Override
        public String stop() {
            TerminalPrompter p = prompter();
            synchronized (turns) {
                if (!busy) {
                    throw new IllegalStateException("No turn is running.");
                }
                queued.clear();
            }
            browserNote("stop the turn");
            logged("stop", "stopped");
            p.cancelHeld();
            session.loop().interrupt();
            return "Stopping the turn.";
        }

        private static dev.jharness.security.Prompter.Answer choice(String choice) {
            return switch (choice.strip().toLowerCase(java.util.Locale.ROOT)) {
                case "y", "yes" -> dev.jharness.security.Prompter.Answer.ONCE;
                case "a", "always" -> dev.jharness.security.Prompter.Answer.ALWAYS;
                case "n", "no" -> dev.jharness.security.Prompter.Answer.DENY;
                default -> throw new IllegalArgumentException("Answer y, a or n.");
            };
        }

        @Override
        public String answer(long id, String choice) {
            dev.jharness.security.Prompter.Answer a = choice(choice);
            prompter().answer(id, a);
            logged("answer", a.name().toLowerCase(java.util.Locale.ROOT));
            return "Answered.";
        }

        @Override
        public String mode(String mode) {
            if (!BROWSER_MODES.contains(mode)) {
                throw new IllegalArgumentException("The mode is one of " + String.join(", ", BROWSER_MODES) + ".");
            }
            if (!session.mode(mode, "user")) {
                return "The mode is already " + mode + ".";
            }
            // Spec 099: the page asked first; the terminal says it plainly, as auto runs every change without asking.
            browserNote(mode.equals("auto") ? "mode auto: every change now runs without asking (/mode ask turns it off)" : "mode " + mode);
            logged("mode", mode);
            StatusLine sl = statusLine;
            if (sl != null) {
                sl.refreshNow();
            }
            return "The mode is " + mode + ".";
        }
    }

    /** {@code /usage} (spec 049): this session's log added up, so a resumed session counts its earlier runs too. */
    private void usage(Session session) {
        Usage u;
        try {
            u = Usage.ofLog(session.logPath());
        } catch (IOException | RuntimeException e) {
            raw.println(styler.error("Can't read the session log: " + TerminalSafe.escape(String.valueOf(e.getMessage()))));
            return;
        }
        if (u.total.requests == 0) {
            out.println("No model requests yet.");
            return;
        }
        out.println("Usage this session:");
        Usage.table("AGENT", u.agents, u.total).forEach(out::println);
        Usage.notes(u.total).forEach(out::println);
    }

    /** Undo would race a running background subagent's writes (spec 027 AC-06). */
    private boolean busy(Session session, String what) {
        List<String> running = session.runningSubagents();
        if (running.isEmpty()) {
            return false;
        }
        out.println(what + " waits for the background subagents to end: " + String.join(", ", running)
                + " still running. Stop them with /stop all.");
        return true;
    }

    /** Spec 070: the characters that count as part of a word: JLine's default, without {@code /}. */
    static final String WORDCHARS = "*?_-.[]~=&;!#$%^(){}<>";

    /** The permission modes, for {@code /mode} (spec 069). */
    static final List<String> MODES = List.of("ask", "accept-edits", "plan", "auto");

    /** {@code /mode [NAME]} (spec 069): shows or switches the permission mode; {@code auto} is confirmed first. */
    private void mode(Session session, String name) {
        if (name.isEmpty()) {
            out.println("Mode: " + session.permissionMode() + " (ask, accept-edits, plan or auto; Shift+Tab cycles ask, accept-edits and plan)");
            return;
        }
        if (!MODES.contains(name)) {
            out.println("Usage: /mode [ask|accept-edits|plan|auto]");
            return;
        }
        if (name.equals("auto") && !session.permissionMode().equals("auto")) {
            out.flush();
            String a;
            try {
                reader.setVariable(LineReader.DISABLE_HISTORY, true);
                a = reader.readLine("Turn on auto mode? Every change then runs without asking you. [y] yes  [n] no: ");
            } catch (org.jline.reader.UserInterruptException | org.jline.reader.EndOfFileException e) {
                a = "n";
            } finally {
                reader.setVariable(LineReader.DISABLE_HISTORY, false);
            }
            if (!a.strip().equalsIgnoreCase("y") && !a.strip().equalsIgnoreCase("yes")) {
                out.println("The mode stays " + session.permissionMode() + ".");
                return;
            }
        }
        setMode(session, name);
    }

    /** Switches the mode and says so; a custom agent that sets the mode refuses (spec 069). */
    private boolean setMode(Session session, String name) {
        try {
            if (!session.mode(name, "user")) {
                out.println("The mode is already " + name + ".");
                return false;
            }
        } catch (IllegalStateException e) {
            out.println(e.getMessage());
            return false;
        }
        StatusLine sl = statusLine;
        if (sl != null) {
            sl.refreshNow();
        }
        return true;
    }

    /** Shift+Tab (spec 069): the next mode after {@code m}; {@code auto} goes back to {@code ask}. */
    static String nextMode(String m) {
        return switch (m) {
            case "ask" -> "accept-edits";
            case "accept-edits" -> "plan";
            default -> "ask";
        };
    }

    /** Spec 081: one kind of extension: its title, how it is used, its table's headers and what to do when there are none. */
    private record ExtensionKind(String name, String title, String use, List<String> headers, String none) {}

    private static final List<ExtensionKind> EXTENSION_KINDS = List.of(
            new ExtensionKind("agents", "Custom agents", "start one with jharness --agent NAME, or /a-NAME TASK",
                    List.of("Agent", "Description", "Model", "Where"),
                    "none: add .jharness/agents/NAME/ or ~/.jharness/agents/NAME/ with an agent.json, or ask the agent to write one"),
            new ExtensionKind("commands", "Commands", "type /c-NAME", List.of("Command", "Description", "Where"),
                    "none: add NAME.md (a prompt; $ARGUMENTS is what you type after it) or NAME.js (run(args)) to ~/.jharness/commands/,"
                            + " or ask the agent to write one"),
            new ExtensionKind("functions", "Functions", "the agent's code calls fn.NAME", List.of("Function", "Description", "File"),
                    "none: ask the agent to save code it will reuse, or add NAME.js to ~/.jharness/functions/"),
            new ExtensionKind("hooks", "Hooks", "run before and after each api call, and when a turn ends", List.of("Hook", "Runs on", "Where"),
                    "none: put NAME.js files with preTool, postTool or stop functions in ~/.jharness/hooks/"),
            new ExtensionKind("mcp", "MCP servers", "the agent calls their tools with api.mcp", List.of("Server", "Tools", "Kind"),
                    "none: add them to \"mcp\": {\"servers\": {...}} in ~/.jharness/settings.json"));

    /** {@code /processes [stop ID|all]} (spec 092): the background processes as a table, or stops them. */
    private void processes(Session session, String arg) {
        if (arg.startsWith("stop")) {
            String id = arg.substring(4).strip();
            if (id.isEmpty()) {
                out.println("Usage: /processes stop ID|all");
            } else if (id.equals("all")) {
                List<String> ids = session.stopProcesses();
                out.println(ids.isEmpty() ? "No background process is running." : "Stopped " + String.join(", ", ids) + ".");
            } else {
                try {
                    session.stopProcess(id);
                    out.println("Stopped " + id + ".");
                } catch (IllegalArgumentException e) {
                    out.println("/processes: " + e.getMessage());
                }
            }
            out.flush();
            return;
        }
        if (!arg.isEmpty()) {
            out.println("Usage: /processes [stop ID|all]");
            out.flush();
            return;
        }
        var list = session.backgroundProcesses();
        if (list.isEmpty()) {
            out.println("No background processes. The agent starts one with api.tool(NAME, {op, background: true}).");
        } else {
            int width = terminal.getWidth() > 1 ? terminal.getWidth() : 100;
            Table.render(List.of("Id", "Command", "Agent", "Status", "Time"), list.stream().map(p -> List.of(p.id(),
                    p.summary() + (p.process().serves() != 0 && p.process().alive() ? " · " + dev.jharness.process.BuildOperations.url(p.process().serves()) : ""), p.agent(),
                    p.status() + (p.status().equals("exited") ? " (" + p.process().exitCode() + ")" : ""),
                    duration(p.process().durationMs()))).toList(), width, styler.color()).forEach(raw::println);
        }
        out.flush();
    }

    private static String duration(long ms) {
        long s = ms / 1000;
        return s < 60 ? s + "s" : s < 3600 ? s / 60 + "m " + s % 60 + "s" : s / 3600 + "h " + s / 60 % 60 + "m";
    }

    static final List<String> TODO_ACTIONS = List.of("add", "done", "remove");

    /**
     * {@code /todos [AGENT] [add TEXT | done N | remove N]} (spec 091): shows an agent's todo list, by default the one the
     * user talks to; with an action, changes it and tells the agent.
     */
    private void todos(Session session, String arg) {
        String[] w = arg.isEmpty() ? new String[0] : arg.split("\\s+", 2);
        String who = talking == null ? "main" : talking;
        String rest = arg;
        if (w.length > 0 && !TODO_ACTIONS.contains(w[0])) {
            // Spec 095: a custom agent's name means its subagent, as for /follow.
            who = subagentFor(session, w[0]);
            if (who == null) {
                out.flush();
                return;
            }
            rest = w.length > 1 ? w[1] : "";
        }
        if (!rest.isEmpty()) {
            String[] a = rest.split("\\s+", 2);
            try {
                String what = session.changeTodos(who, a[0], a.length > 1 ? a[1] : null);
                out.println("Changed " + who + "'s todo list: " + what + ". " + (who.equals("main") ? "The agent" : who) + " is told.");
            } catch (IllegalArgumentException e) {
                out.println("/todos: " + e.getMessage() + ". Usage: /todos [AGENT] [add TEXT | done N | remove N]");
                out.flush();
                return;
            }
        }
        String who0 = who;
        if (rest.isEmpty() && !who.equals("main") && session.subagents().stream().noneMatch(s -> s.name().equals(who0))) {
            out.println("/todos: no agent " + who + " in this session. Usage: /todos [AGENT] [add TEXT | done N | remove N]");
            out.flush();
            return;
        }
        List<String[]> items = session.todos(who);
        if (items.isEmpty()) {
            out.println("No todo list" + (who.equals("main") ? "" : " for " + who) + " yet.");
        }
        int[] n = {1};
        todoLines(items).forEach(l -> raw.println(String.format("%3d.", n[0]++) + l));
        out.flush();
    }

    /**
     * {@code /extensions [KIND [NAME]]} (spec 069): each kind as a table (spec 081), the name in yellow, then what didn't load
     * in red; with a name, that one extension in full.
     */
    private void extensions(Session session, String arg) {
        String[] a = arg.isEmpty() ? new String[0] : arg.split("\\s+", 2);
        String kind = a.length > 0 ? a[0] : "";
        if (!kind.isEmpty() && EXTENSION_KINDS.stream().noneMatch(k -> k.name().equals(kind))) {
            out.println("Usage: /extensions [agents|commands|functions|hooks|mcp] [NAME]");
            return;
        }
        if (a.length > 1) {
            extension(session, kind, a[1].strip());
            return;
        }
        int width = terminal.getWidth() > 1 ? terminal.getWidth() : 100;
        for (ExtensionKind k : EXTENSION_KINDS) {
            if (!kind.isEmpty() && !kind.equals(k.name())) {
                continue;
            }
            Session.Extensions x = session.extensions(k.name());
            // Spec 088: a blank line, then the kind as a heading and how it is used, dim.
            out.println();
            raw.println(styler.heading(k.title()) + styler.dim(" · " + k.use()));
            if (x.rows().isEmpty() && x.errors().isEmpty()) {
                raw.println(styler.dim("  " + k.none()));
            }
            if (!x.rows().isEmpty()) {
                Table.render(k.headers(), x.rows(), width, styler.color()).forEach(raw::println);
            }
            x.errors().forEach(e -> raw.println(styler.error(TerminalSafe.escape("  " + e))));
        }
        out.flush();
    }

    /**
     * Spec 081: one extension in full: its name or signature in yellow, the whole description, the path, and each file as a
     * numbered code block that {@code /copy N} copies; an MCP server's tools as a table.
     */
    private void extension(Session session, String kind, String name) {
        Session.ExtensionDetail d = session.extension(kind, name);
        if (d == null) {
            String singular = switch (kind) {
                case "agents" -> "custom agent";
                case "commands" -> "command";
                case "functions" -> "function";
                case "hooks" -> "hook";
                default -> "MCP server";
            };
            List<String> names = session.extensionNames(kind);
            out.println("No " + singular + " " + TerminalSafe.escape(name) + "." + (names.isEmpty() ? ""
                    : " Known: " + TerminalSafe.escape(String.join(", ", names)) + "."));
            out.flush();
            return;
        }
        String title = TerminalSafe.escape(d.title());
        raw.println(styler.color() ? Table.YELLOW + title + Table.RESET : title);
        out.println(TerminalSafe.escape(d.description()));
        raw.println(styler.dim(TerminalSafe.escape(d.path())));
        styler.reset();
        for (Session.ExtensionFile f : d.files()) {
            String text = f.text().endsWith("\n") ? f.text().substring(0, f.text().length() - 1) : f.text();
            // A fence longer than any run of backticks in the file, so the file can't end the block early.
            int longest = 2;
            var m = java.util.regex.Pattern.compile("`+").matcher(text);
            while (m.find()) {
                longest = Math.max(longest, m.group().length());
            }
            String fence = "`".repeat(longest + 1);
            out.println();
            out.println(TerminalSafe.escape(f.name()) + ":");
            raw.println(styler.line(fence + f.lang()));
            for (String l : text.split("\n", -1)) {
                raw.println(styler.line(l));
            }
            raw.println(styler.line(fence));
        }
        if (!d.tools().isEmpty()) {
            int width = terminal.getWidth() > 1 ? terminal.getWidth() : 100;
            Table.render(List.of("Tool", "Description"), d.tools(), width, styler.color()).forEach(raw::println);
        }
        out.flush();
    }

    /** {@code /mount [PATH] [--user|--session]} (spec 082): the mounts as a table, or one added now. */
    private void mount(Session session, String arg) {
        var store = session.mounts();
        if (arg.isEmpty()) {
            var list = store.list();
            if (list.isEmpty()) {
                out.println("No read-only mounts. /mount PATH adds one; the agent reads its files by their absolute path.");
            } else {
                int width = terminal.getWidth() > 1 ? terminal.getWidth() : 100;
                Table.render(List.of("Mount", "Saved in"), list.stream().map(m -> List.of(m.path().toString(), switch (m.scope()) {
                    case PROJECT -> ".jharness/settings.json";
                    case USER -> "~/.jharness/settings.json";
                    case SESSION -> "this session only";
                })).toList(), width, styler.color()).forEach(raw::println);
            }
            out.flush();
            return;
        }
        var scope = store.defaultScope();
        // Spec 089: Tab completion writes a space in a folder's name as "\ ".
        String path = arg.replace("\\ ", " ");
        if (path.endsWith(" --user")) {
            scope = dev.jharness.agent.MountStore.Scope.USER;
            path = path.substring(0, path.length() - 7).strip();
        } else if (path.endsWith(" --session")) {
            scope = dev.jharness.agent.MountStore.Scope.SESSION;
            path = path.substring(0, path.length() - 10).strip();
        }
        try {
            out.println(TerminalSafe.escape(store.add(store.check(path), scope, "user")));
            if (scope == dev.jharness.agent.MountStore.Scope.SESSION && store.defaultScope() == scope && !arg.endsWith(" --session")) {
                out.println("This project isn't trusted, so the mount lasts this session; --user saves it for every project.");
            }
        } catch (IllegalArgumentException | IOException e) {
            raw.println(styler.error(TerminalSafe.escape(String.valueOf(e.getMessage()))));
        }
        out.flush();
    }

    private void agents(Session session, String name) {
        List<Session.Subagent> all = session.subagents();
        if (name.isEmpty()) {
            if (all.isEmpty()) {
                out.println("No subagents in this session.");
                return;
            }
            String fmt = "%-8s  %-11s  %5s  %-12s  %-12s  %-12s  %6s  %s%n";
            out.printf(fmt, "NAME", "STATUS", "STEPS", "MODE", "AGENT", "MODEL", "TIME", "TASK");
            for (Session.Subagent a : all) {
                String task = a.task().strip().replaceAll("\\s+", " ");
                out.printf(fmt, a.name(), a.status() + (a.background() ? "" : "*"), a.steps(), a.mode(), LogFormat.cut(a.customAgent(), 12),
                        LogFormat.cut(a.model(), 12), (a.durationMs() / 1000) + "s", LogFormat.cut(task, 60));
            }
            out.println("* ran in the foreground. /agents NAME shows one's events, /follow NAME watches one live, /stop NAME stops one.");
            return;
        }
        if (all.stream().noneMatch(a -> a.name().equals(name))) {
            out.println("No subagent " + name + " in this session." + (all.isEmpty() ? "" : " Subagents: "
                    + String.join(", ", all.stream().map(Session.Subagent::name).toList()) + "."));
            return;
        }
        List<com.fasterxml.jackson.databind.JsonNode> mine = new java.util.ArrayList<>();
        try {
            for (LogCommand.Line l : LogCommand.read(logPath)) {
                if (l.event() != null && l.event().path("agent").asText().equals(name)) {
                    mine.add(l.event());
                }
            }
        } catch (IOException ex) {
            raw.println(styler.error("cannot read " + logPath + ": " + ex.getMessage()));
            return;
        }
        // Spec 072: colored; each part is escaped by LogFormat, so the line goes out raw.
        LogFormat f = new LogFormat(java.time.ZoneId.systemDefault(), false).colored(styler.color());
        int from = Math.max(0, mine.size() - 20);
        out.println("Last " + (mine.size() - from) + " of " + mine.size() + " events of " + name + " (jharness log --agent " + name + " shows all):");
        for (var ev : mine.subList(from, mine.size())) {
            raw.println(f.line(ev));
        }
    }

    /**
     * {@code /follow [NAME]} (spec 030): shows a running background subagent's reply, steps and diffs as
     * they happen, until Esc or until it ends. The subagent keeps running either way.
     */
    private void follow(Session session, String arg) {
        List<String> running = session.runningSubagents();
        String name = arg.isEmpty() && running.size() == 1 ? running.getFirst() : arg;
        if (name.isEmpty()) {
            out.println(running.isEmpty() ? "No background subagent is running." : "Running: " + String.join(", ", running) + ". Use /follow NAME.");
            return;
        }
        if (!running.contains(name)) {
            boolean known = session.subagents().stream().anyMatch(a -> a.name().equals(name));
            out.println(known ? name + " isn't running; /agents " + name + " shows its events."
                    : "No subagent " + name + " in this session." + (running.isEmpty() ? "" : " Running: " + String.join(", ", running) + "."));
            return;
        }
        Session.Subagent a = session.subagents().stream().filter(x -> x.name().equals(name)).findFirst().orElseThrow();
        String task = a.task().strip().replaceAll("\\s+", " ");
        boolean keys = !terminal.getType().startsWith("dumb");
        out.println("Following " + name + " (" + (task.length() > 80 ? task.substring(0, 80) + "…" : task) + ", " + a.steps() + " steps so far)."
                + (keys ? " Esc stops following; " + name + " keeps running." : ""));
        out.flush();
        java.util.concurrent.CountDownLatch esc = new java.util.concurrent.CountDownLatch(1);
        Attributes saved = null;
        EscWatcher w = null;
        if (keys) {
            saved = terminal.getAttributes();
            Attributes r = new Attributes(saved);
            r.setLocalFlag(Attributes.LocalFlag.ICANON, false);
            r.setLocalFlag(Attributes.LocalFlag.ECHO, false);
            r.setControlChar(Attributes.ControlChar.VMIN, 0);
            r.setControlChar(Attributes.ControlChar.VTIME, 1);
            terminal.setAttributes(r);
            w = new EscWatcher(terminal.reader(), esc::countDown);
        }
        styler.reset();
        following = name;
        boolean stopped = false;
        try {
            while (session.runningSubagents().contains(name)) {
                if (esc.await(100, java.util.concurrent.TimeUnit.MILLISECONDS)) {
                    stopped = true;
                    break;
                }
            }
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
        } finally {
            synchronized (this) {
                following = null;
                flushPending();
                closeThinking();
            }
            if (w != null) {
                w.close();
                terminal.setAttributes(saved);
            }
        }
        out.println();
        out.println(stopped ? "Stopped following " + name + "; it keeps running (/follow " + name + " to watch again)."
                : name + " has ended; /agents " + name + " shows its events.");
    }

    /**
     * {@code /answer [NAME]} (spec 054): asks a background subagent's held question here, the oldest first, and leaves the
     * user in the main chat. The subagent asks on its own thread; this one waits for the answer.
     */
    private void answer(Session session, String name) {
        List<String> held = prompter().holding() ? plus(List.of("main"), session.heldSubagents()) : session.heldSubagents();
        if (held.isEmpty()) {
            out.println("No question is waiting for an answer.");
            return;
        }
        String n = name.isEmpty() ? held.getFirst() : name;
        if (!held.contains(n)) {
            out.println(n + " isn't waiting for an answer. Waiting: " + String.join(", ", held) + ".");
            return;
        }
        out.println(n.equals("main") ? "The main agent asks:" : n + " asks:");
        out.flush();
        // As while /switch watches a subagent: the terminal in raw mode, so the question's prompt and the status line
        // are drawn as in a turn.
        boolean keys = !terminal.getType().startsWith("dumb");
        Attributes saved = null;
        EscWatcher w = null;
        if (keys) {
            saved = terminal.getAttributes();
            Attributes r = new Attributes(saved);
            r.setLocalFlag(Attributes.LocalFlag.ICANON, false);
            r.setLocalFlag(Attributes.LocalFlag.ECHO, false);
            r.setControlChar(Attributes.ControlChar.VMIN, 0);
            r.setControlChar(Attributes.ControlChar.VTIME, 1);
            terminal.setAttributes(r);
            w = new EscWatcher(terminal.reader(), () -> {});
            prompter().watcher = w;
        }
        prompter().enter();
        try {
            if (n.equals("main")) {
                prompter().answerHeld();
            } else {
                session.answer(n);
            }
        } finally {
            prompter().leave();
            synchronized (this) {
                flushPending();
            }
            if (w != null) {
                prompter().watcher = null;
                w.close();
                terminal.setAttributes(saved);
            }
        }
        List<String> more = prompter().holding() ? plus(List.of("main"), session.heldSubagents()) : session.heldSubagents();
        // The main agent's own question never left the main chat (release test finding F-07): only what still waits.
        String waiting = more.isEmpty() ? "" : "Still waiting: " + String.join(", ", more) + " (/answer).";
        if (!n.equals("main")) {
            out.println(waiting.isEmpty() ? "Back to the main chat." : "Back to the main chat. " + waiting);
        } else if (!waiting.isEmpty()) {
            out.println(waiting);
        }
        out.flush();
    }

    /**
     * {@code /switch NAME} (spec 032): the prompt talks to that subagent. Its output shows like the main
     * loop's and its questions are asked, not denied. A running subagent is watched until its turn ends;
     * Esc stops that turn. {@code /switch main} goes back.
     */
    private void switchTo(Session session, String name) {
        if (name.isEmpty()) {
            out.println("Usage: /switch NAME or /switch main. " + (talking == null ? "Talking to the main agent." : "Talking to " + talking + "."));
            return;
        }
        if (name.equals("main")) {
            if (talking != null) {
                out.println("Back to the main agent; " + talking + " keeps its conversation (/switch " + talking + " to go on).");
            }
            talking = null;
            following = null;
            session.attend(null);
            showAgent("main");
            return;
        }
        if (!session.subagentOpen(name)) {
            boolean known = session.subagents().stream().anyMatch(a -> a.name().equals(name));
            out.println(known ? name + " is closed (its sandbox was freed); start a new subagent instead."
                    : "No subagent " + name + " in this session." + (session.subagents().isEmpty() ? ""
                            : " Subagents: " + String.join(", ", session.subagents().stream().map(Session.Subagent::name).toList()) + "."));
            return;
        }
        talking = name;
        following = name;
        showAgent(name);
        boolean running = session.runningSubagents().contains(name);
        if (running) {
            // A held question (spec 033) is asked as soon as attend() wakes it, so the prompter must be ready first;
            // watch() leaves it.
            prompter().enter();
        }
        session.attend(name);
        Session.Subagent a = session.subagents().stream().filter(x -> x.name().equals(name)).findFirst().orElseThrow();
        String task = a.task().strip().replaceAll("\\s+", " ");
        out.println("Talking to " + name + " (" + (task.length() > 80 ? task.substring(0, 80) + "…" : task) + "). Your messages go to it and its "
                + "questions come to you; /switch main goes back.");
        if (running) {
            out.println(name + " is running; you can type when its turn ends" + (terminal.getType().startsWith("dumb") ? "." : " (Esc stops it)."));
            out.flush();
            watch(session, name, () -> session.interruptSubagent(name));
        } else if (!a.status().equals("running")) {
            raw.println(styler.dim("Its last reply ended with: " + a.status()));
        }
        out.flush();
    }

    /** One message to the subagent the user switched to, with Esc and approvals as in a main turn. */
    private TurnResult talkTurn(Session session, String text) {
        String name = talking;
        boolean keys = !terminal.getType().startsWith("dumb");
        Attributes saved = null;
        EscWatcher w = null;
        if (keys) {
            saved = terminal.getAttributes();
            Attributes a = new Attributes(saved);
            a.setLocalFlag(Attributes.LocalFlag.ICANON, false);
            a.setLocalFlag(Attributes.LocalFlag.ECHO, false);
            a.setControlChar(Attributes.ControlChar.VMIN, 0);
            a.setControlChar(Attributes.ControlChar.VTIME, 1);
            terminal.setAttributes(a);
            w = new EscWatcher(terminal.reader(), () -> session.interruptSubagent(name));
            prompter().watcher = w;
        }
        styler.reset();
        prompter().enter();
        try {
            // Its reply streams through the followed-agent events, so the callback prints nothing.
            return session.talk(name, text, d -> {});
        } catch (IllegalArgumentException e) {
            return new TurnResult("", "error", 0, e.getMessage());
        } finally {
            prompter().leave();
            synchronized (this) {
                flushPending();
            }
            if (w != null) {
                prompter().watcher = null;
                w.close();
                terminal.setAttributes(saved);
            }
        }
    }

    /** Waits, in raw mode with Esc watched, until the subagent's current turn ends; questions are asked meanwhile. */
    private void watch(Session session, String name, Runnable onEsc) {
        boolean keys = !terminal.getType().startsWith("dumb");
        Attributes saved = null;
        EscWatcher w = null;
        if (keys) {
            saved = terminal.getAttributes();
            Attributes r = new Attributes(saved);
            r.setLocalFlag(Attributes.LocalFlag.ICANON, false);
            r.setLocalFlag(Attributes.LocalFlag.ECHO, false);
            r.setControlChar(Attributes.ControlChar.VMIN, 0);
            r.setControlChar(Attributes.ControlChar.VTIME, 1);
            terminal.setAttributes(r);
            w = new EscWatcher(terminal.reader(), onEsc);
            prompter().watcher = w;
        }
        try {
            while (session.runningSubagents().contains(name)) {
                Thread.sleep(100);
            }
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
        } finally {
            // switchTo() entered.
            prompter().leave();
            synchronized (this) {
                flushPending();
            }
            if (w != null) {
                prompter().watcher = null;
                w.close();
                terminal.setAttributes(saved);
            }
        }
    }

    /** The last reply's Markdown, for {@code /copy} (spec 068). */
    private volatile String lastReply;

    /** The most {@code /copy} sends; terminals cap OSC 52 too. */
    static final int COPY_MAX_BYTES = 1_000_000;

    /**
     * {@code /copy}, {@code /copy N}, {@code /copy code} (spec 068): puts the text on the clipboard with OSC 52, which the
     * terminal handles, so it reaches the user's own clipboard over SSH too.
     */
    private void copy(String arg) {
        String text;
        String what;
        List<Styler.Block> kept = styler.blocks();
        if (arg.isEmpty()) {
            text = lastReply;
            what = "the last reply";
            if (text == null) {
                out.println("No reply to copy yet.");
                return;
            }
        } else if (arg.equals("code")) {
            if (kept.isEmpty()) {
                out.println("No code block to copy yet.");
                return;
            }
            Styler.Block b = kept.getLast();
            text = b.text();
            what = "code " + b.number();
        } else if (arg.matches("\\d{1,9}")) {
            int n = Integer.parseInt(arg);
            Styler.Block b = kept.stream().filter(x -> x.number() == n).findFirst().orElse(null);
            if (b == null) {
                out.println(kept.isEmpty() || n > kept.getLast().number() ? "There is no code block " + n + "."
                        : "Code block " + n + " is gone: /copy keeps the last " + Styler.KEPT_BLOCKS + " blocks.");
                return;
            }
            text = b.text();
            what = "code " + n;
        } else {
            out.println("Usage: /copy [N|code]");
            return;
        }
        byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
        if (bytes.length > COPY_MAX_BYTES) {
            out.println(String.format("Too long to copy: %,d bytes; the most is %,d.", bytes.length, COPY_MAX_BYTES));
            return;
        }
        out.flush();
        PrintWriter w = terminal.writer();
        w.print("\u001b]52;c;" + java.util.Base64.getEncoder().encodeToString(bytes) + "\u0007");
        w.flush();
        long lines = text.isEmpty() ? 0 : text.chars().filter(c -> c == '\n').count() + (text.endsWith("\n") ? 0 : 1);
        raw.println(styler.dim("▸ copied " + what + " (" + lines + (lines == 1 ? " line)" : " lines)")));
        out.flush();
    }

    /** {@code /stop NAME} and {@code /stop all} (spec 027 AC-08). */
    private void stop(Session session, String name) {
        if (name.isEmpty()) {
            out.println("Usage: /stop NAME|all. Running: " + (session.runningSubagents().isEmpty() ? "none" : String.join(", ", session.runningSubagents())));
        } else if (name.equals("all")) {
            List<String> stopped = session.stopSubagents();
            out.println(stopped.isEmpty() ? "No subagents are running." : "Stopped " + String.join(", ", stopped) + ".");
        } else if (session.stopSubagent(name)) {
            out.println("Stopped " + name + ".");
        } else {
            out.println(name + " isn't running. Running: " + (session.runningSubagents().isEmpty() ? "none" : String.join(", ", session.runningSubagents())));
        }
    }

    /** Package-private for tests. Events come from any thread: background subagents run on their own (spec 027). */
    synchronized void onEvent(Event e) {
        StatusLine sl = statusLine;
        if (sl != null) {
            sl.onEvent(e);
        }
        // The subagent being followed is shown like the main loop: its reply streams, then its steps (spec 030).
        boolean followed = e.agent().equals(following);
        if (!followed && !e.agent().equals("main") && (background.contains(e.agent())
                || e.type().equals("subagent.started") && e.body().path("background").asBoolean(false))) {
            backgroundEvent(e);
            return;
        }
        if (followed && e.type().equals("model.delta")) {
            closeThinking();
            stream(e.body().get("text").asText());
            return;
        }
        if (e.type().equals("model.thinking_delta")) {
            if (showThinking) {
                if (!thinkingOpen) {
                    out.println();
                    thinkingOpen = true;
                }
                raw.print(styler.thinking(e.body().get("text").asText()));
                out.flush();
            }
            return;
        }
        closeThinking();
        if (e.type().equals("model.delta")) {
            return;
        }
        boolean flushed = flushPending();
        boolean steps = !events.equals("none");
        // A subagent's lines say whose they are (spec 026).
        String who = e.agent().equals("main") ? "" : "[" + e.agent() + "] ";
        switch (e.type()) {
            case "subagent.started" -> {
                if (steps) {
                    String task = e.body().get("task").asText().strip().replaceAll("\\s+", " ");
                    String agent = e.body().get("customAgent").asText();
                    out.println();
                    raw.println(styler.step("▸ " + who + "started" + (agent.equals("default") ? "" : " as " + agent) + ": "
                            + (task.length() > 100 ? task.substring(0, 100) + "…" : task)));
                }
            }
            case "subagent.continued" -> {
                if (steps) {
                    String msg = e.body().get("message").asText().strip().replaceAll("\\s+", " ");
                    out.println();
                    raw.println(styler.step(TerminalSafe.escape("▸ " + who + "continued: " + (msg.length() > 100 ? msg.substring(0, 100) + "…" : msg))));
                }
            }
            case "subagent.completed" -> {
                if (steps) {
                    if (flushed) {
                        out.println();
                    }
                    String stop = e.body().get("stopReason").asText();
                    String text = "▸ " + who + stop + " after " + e.body().get("steps").asInt() + " steps";
                    raw.println(stop.equals("done") ? styler.step(text) : styler.error(text));
                }
            }
            case "subagent.waiting", "subagent.wait_ended" -> {
                String text = waitingLine(e, who);
                if (text != null) {
                    raw.println(text);
                }
            }
            case "question.waiting" -> {
                // Spec 067: on the main chat the question shows at once; the notice is for when the prompt talks to a subagent.
                if (talking != null && status == null) {
                    raw.println(styler.error(TerminalSafe.escape("▸ the main agent is waiting for you: "
                            + e.body().get("summary").asText() + " (/answer main to answer; Esc stops the turn)")));
                }
            }
            case "question.wait_ended" -> {
                if (e.body().get("outcome").asText().equals("stopped")) {
                    raw.println(styler.error("▸ that question was denied"));
                }
            }
            case "loop.nudged" -> {
                // Spec 083: the reply's code didn't run; the model is asked once to send it in a js block.
                if (steps) {
                    out.println();
                    raw.println(styler.dim(TerminalSafe.escape("▸ " + who + "that code didn't run (" + e.body().path("reason").asText()
                            + "); asking for it in a js block")));
                }
            }
            case "loop.code" -> {
                if (steps) {
                    out.println();
                    raw.println(styler.step("▸ " + who + "step " + e.body().get("step").asInt() + ": running " + e.body().get("lines").asInt() + " lines"));
                }
            }
            case "folder.deleted" -> raw.println(styler.step(TerminalSafe.escape("▸ " + who + "deleted folder " + e.body().get("path").asText()
                    + "/ (" + e.body().get("files").asInt() + (e.body().get("files").asInt() == 1 ? " file)" : " files)"))));
            case "file.changed" -> {
                String path = e.body().get("path").asText();
                String diff = e.body().get("diff").asText();
                TerminalPrompter p = prompter;
                if (p != null && path.equals(p.shownPath)) {
                    p.shownPath = null;
                } else if (!diff.isEmpty()) {
                    out.println();
                    raw.print(styler.diff(diff));
                }
            }
            case "loop.result" -> {
                String status = e.body().get("status").asText();
                String limit = e.body().has("limit") ? " (" + e.body().get("limit").asText() + ")" : "";
                if (steps) {
                    String text = "▸ " + who + "step " + e.body().get("step").asInt() + ": " + status + limit;
                    raw.println(status.equals("ok") ? styler.step(text) : styler.error(text));
                }
                if (e.body().has("error")) {
                    int line = e.body().path("line").asInt(0);
                    raw.println(styler.error("  " + (line > 0 ? "line " + line + ": " : "") + e.body().get("error").asText()));
                }
            }
            case "process.started" -> {
                // Spec 092: a background process; foreground runs show as their step.
                if (steps && e.body().path("background").asBoolean(false)) {
                    out.println();
                    raw.println(styler.step(TerminalSafe.escape("▸ " + who + "started " + e.body().path("process").asText() + " in the background: "
                            + e.body().path("executable").asText() + " " + String.join(" ", e.body().path("args").valueStream().map(com.fasterxml.jackson.databind.JsonNode::asText).toList())
                            // Spec 093: where the user opens a server it serves.
                            + (e.body().has("serves") ? " · open " + dev.jharness.process.BuildOperations.url(e.body().path("serves").asInt()) : ""))));
                }
            }
            case "process.completed" -> {
                if (e.body().has("process")) {
                    String id = e.body().path("process").asText();
                    out.println();
                    String text = "▸ " + who + id + " (" + e.body().path("executable").asText() + ") "
                            + (e.body().path("stopped").asBoolean(false) ? "stopped" : "ended with exit code " + e.body().path("exitCode").asInt());
                    raw.println(e.body().path("stopped").asBoolean(false) || e.body().path("exitCode").asInt() == 0
                            ? styler.step(TerminalSafe.escape(text)) : styler.error(TerminalSafe.escape(text)));
                }
            }
            case "todo.updated" -> {
                List<String[]> items = new java.util.ArrayList<>();
                e.body().get("items").forEach(i -> items.add(new String[] {i.get("status").asText(), i.get("text").asText()}));
                long done = items.stream().filter(i -> i[0].equals("done")).count();
                out.println();
                raw.println(styler.step("▸ " + who + "todos (" + done + "/" + items.size() + " done)"));
                todoLines(items).forEach(l -> raw.println(l));
            }
            case "plan.proposed" -> {
                out.println();
                raw.println(styler.step("▸ Plan:"));
                styler.reset();
                for (String l : e.body().get("plan").asText().split("\n", -1)) {
                    raw.println(styler.line(l));
                }
            }
            case "permission.mode" -> {
                // Spec 069: plan mode on and off has its own line (plan.mode).
                String m = e.body().get("mode").asText();
                if (!quietMode && !m.equals("plan") && !e.body().get("before").asText().equals("plan")) {
                    raw.println(styler.dim("▸ mode " + m));
                }
            }
            case "plan.mode" -> {
                if (!quietMode) {
                    raw.println(styler.dim("▸ plan mode " + (e.body().get("plan").asBoolean() ? "on" : "off")
                            + (e.body().path("by").asText().equals("plan") ? ": the plan was approved" : "")));
                }
            }
            case "hook.ran" -> {
                String outcome = e.body().get("outcome").asText();
                String hook = e.body().get("hook").asText();
                String reason = e.body().path("reason").asText("");
                switch (outcome) {
                    case "block" -> raw.println(styler.error("▸ hook " + hook + " blocked a call: " + reason));
                    case "continue" -> raw.println(styler.step("▸ hook " + hook + " asks to go on: " + reason));
                    case "error" -> raw.println(styler.error("▸ hook " + hook + " failed in " + e.body().get("event").asText() + ": " + reason));
                    default -> {
                        // ok: only in the session log
                    }
                }
            }
            case "context.compacted" -> {
                if (e.body().get("by").asText().equals("auto")) {
                    raw.println(styler.dim(String.format("▸ %scontext compacted: about %,d → %,d tokens", who, e.body().get("tokensBefore").asInt(),
                            e.body().get("tokensAfter").asInt())));
                }
            }
            case "prompt.attached" -> {
                List<String> parts = new java.util.ArrayList<>();
                e.body().get("files").forEach(f -> parts.add(f.get("path").asText() + (f.get("folder").asBoolean() ? "/" : "")
                        + (f.get("truncated").asBoolean() ? " (cut)" : "")));
                if (!parts.isEmpty()) {
                    raw.println(styler.dim(TerminalSafe.escape(String.format("▸ attached %s (%,d characters)", String.join(", ", parts),
                            e.body().get("chars").asInt()))));
                }
                e.body().get("skipped").forEach(k -> raw.println(styler.error(TerminalSafe.escape("▸ not attached: @" + k.get("mention").asText()
                        + ": " + k.get("reason").asText()))));
            }
            case "context.compact_failed" -> raw.println(styler.error("▸ " + who + "compaction failed: " + e.body().get("error").asText()));
            case "review.verdict" -> {
                if (e.body().get("outcome").asText().equals("deny")) {
                    raw.println(styler.error(String.format("▸ reviewer refused %s (confidence %.2f)", e.body().get("api").asText(),
                            e.body().get("confidence").asDouble())));
                }
            }
            case "review.check" -> raw.println(styler.dim("▸ rule check " + e.body().get("check").asText() + " asks about "
                    + e.body().get("api").asText()));
            case "review.failed" -> raw.println(styler.error("▸ reviewer failed on " + e.body().get("api").asText() + ": "
                    + e.body().get("error").asText() + (e.body().get("outcome").asText().equals("deny") ? "; refused" : "; asking you")));
            case "model.retry" -> {
                if (steps) {
                    long s = (e.body().get("waitMs").asLong() + 999) / 1000;
                    raw.println(styler.dim("▸ " + e.body().get("reason").asText() + " from " + e.body().get("provider").asText()
                            + ", retrying in " + s + " s (attempt " + e.body().get("attempt").asInt() + " of "
                            + e.body().get("attempts").asInt() + ")"));
                }
            }
            default -> {
                // Other events go to the session log only, unless all events are shown.
            }
        }
        if (events.equals("all")) {
            raw.println(shownEventLine(e));
        }
        out.flush();
    }

    /**
     * One event as a line for {@code /events all}: its agent, type and body (spec 068). A response's thinking shows as its
     * length; streamed chunks never get here.
     */
    static String eventLine(Event e) {
        return eventLine(e, false);
    }

    /**
     * Spec 073: with {@code color}, the agent is cyan, the type plain or red for a failure ({@link LogFormat#failed}), and the
     * body dim; each part is escaped, so the line goes out raw. Without, the plain line, which the caller escapes.
     */
    static String eventLine(Event e, boolean color) {
        com.fasterxml.jackson.databind.JsonNode body = e.body();
        if (e.type().equals("model.completed") && body.has("thinking")) {
            var b = ((com.fasterxml.jackson.databind.node.ObjectNode) body).deepCopy();
            b.remove("thinking");
            b.remove("thinkingCut");
            body = b;
        }
        if (!color) {
            return "· [" + e.agent() + "] " + e.type() + " " + body;
        }
        String reset = "\u001b[0m";
        String type = TerminalSafe.escape(e.type());
        return "\u001b[2m·" + reset + " \u001b[36m[" + TerminalSafe.escape(e.agent()) + "]" + reset + " "
                + (LogFormat.failed(e.type(), e.body()) ? "\u001b[31m" + type + reset : type) + " \u001b[2m" + TerminalSafe.escape(body.toString()) + reset;
    }

    /** Spec 073: an event line for {@code /events all}, colored when the terminal has color. */
    private String shownEventLine(Event e) {
        return styler.color() ? eventLine(e, true) : styler.dim(eventLine(e));
    }

    /** Streamed chunks of a reply or of thinking (spec 068): never an event line. */
    static boolean streamed(Event e) {
        return e.type().equals("model.delta") || e.type().equals("model.thinking_delta");
    }

    /** A todo list as lines: done, in progress and pending marks (spec 036). */
    private List<String> todoLines(List<String[]> items) {
        List<String> out = new java.util.ArrayList<>();
        for (String[] i : items) {
            String mark = switch (i[0]) {
                case "done" -> "✓";
                case "in_progress" -> "▸";
                default -> "☐";
            };
            String line = "  " + mark + " " + i[1];
            // Styler escapes what it styles (spec 022); the plain line is escaped here.
            out.add(i[0].equals("done") ? styler.dim(line) : i[0].equals("in_progress") ? styler.step(line) : TerminalSafe.escape(line));
        }
        return out;
    }

    /** A held question (spec 033): the notice that it waits, and the line when no one answered in time. */
    private String waitingLine(Event e, String who) {
        if (e.type().equals("subagent.waiting")) {
            if (status != null) {
                // Spec 068: the row of waiting questions says it, as long as the question waits.
                return null;
            }
            return styler.error("▸ " + who + "is waiting for you: " + e.body().get("summary").asText() + " (/answer " + e.agent() + " to answer)");
        }
        String outcome = e.body().get("outcome").asText();
        return outcome.equals("timeout") ? styler.error("▸ " + who + "no one answered in time; that question was denied") : null;
    }

    /** A background subagent's start and end, above the prompt if the user is typing; its other events stay in the log. */
    private void backgroundEvent(Event e) {
        String who = "[" + e.agent() + "] ";
        String text = switch (e.type()) {
            case "subagent.started" -> {
                background.add(e.agent());
                if (e.body().path("by").asText().equals("user")) {
                    userStarted.add(e.agent());
                }
                String task = e.body().get("task").asText().strip().replaceAll("\\s+", " ");
                String agent = e.body().get("customAgent").asText();
                yield styler.step("▸ " + who + "started in the background" + (agent.equals("default") ? "" : " as " + agent) + ": "
                        + (task.length() > 100 ? task.substring(0, 100) + "…" : task));
            }
            case "subagent.completed" -> {
                String stop = e.body().get("stopReason").asText();
                String t = "▸ " + who + stop + " after " + e.body().get("steps").asInt() + " steps (/agents " + e.agent() + " shows its events)";
                String head = stop.equals("done") ? styler.step(t) : styler.error(t);
                yield userStarted.remove(e.agent()) ? head + "\n" + userReply(e.agent()) : head;
            }
            case "subagent.waiting", "subagent.wait_ended" -> waitingLine(e, who);
            case "subagent.continued" -> {
                String msg = e.body().get("message").asText().strip().replaceAll("\\s+", " ");
                yield styler.step(TerminalSafe.escape("▸ " + who + "continued in the background: " + (msg.length() > 100 ? msg.substring(0, 100) + "…" : msg)));
            }
            default -> events.equals("all") && !streamed(e) ? shownEventLine(e) : null;
        };
        if (text == null || events.equals("none") && !e.type().equals("subagent.completed") && !e.type().startsWith("subagent.wait")) {
            return;
        }
        // Spec 078: the main reply's partial line stays pending; flushed here, on the subagent's thread, it was cut off
        // and could land on the input line later.
        if (reader.isReading()) {
            reader.printAbove(text);
        } else {
            raw.println(text);
            out.flush();
        }
    }

    Terminal terminal() {
        return terminal;
    }
}
