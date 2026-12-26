package dev.jharness.cli;

import dev.jharness.agent.Opening;
import dev.jharness.agent.Session;
import dev.jharness.agent.TurnResult;
import dev.jharness.config.ConfigException;
import dev.jharness.config.Environment;
import dev.jharness.config.Settings;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.process.ToolDefinitions;
import dev.jharness.security.Prompter;
import dev.jharness.security.TrustStore;
import java.io.IOException;
import java.io.PrintStream;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Callable;
import org.jline.terminal.Terminal;
import picocli.CommandLine;
import picocli.CommandLine.Command;
import picocli.CommandLine.Option;

/**
 * The {@code jharness} command (AC-01, AC-02). Exit codes: 0 done, 1 turn error, 2 settings, usage or I/O
 * error, 3 internal error with a crash report (spec 021).
 */
@Command(
        name = "jharness",
        mixinStandardHelpOptions = true,
        versionProvider = Main.VersionProvider.class,
        description = "A terminal coding agent whose model acts by writing JavaScript in a sandbox.",
        subcommands = {LogCommand.class, ModelsCommand.class, ToolsCommand.class, UsageCommand.class, ViewCommand.class
        })
public final class Main implements Callable<Integer> {

    static final String VERSION = dev.jharness.events.Version.CURRENT;

    /** {@code jharness --version}: the version from the pom (spec 062). */
    static final class VersionProvider implements picocli.CommandLine.IVersionProvider {
        @Override
        public String[] getVersion() {
            return new String[] {"jharness " + VERSION};
        }
    }

    @Option(names = "--cwd", paramLabel = "DIR", description = "Workspace folder (default: the current folder).")
    Path cwd;

    @Option(
            names = "--model",
            paramLabel = "NAME",
            description = "Model profile from settings.json (default: \"model\").")
    String model;

    @Option(
            names = "--agent",
            paramLabel = "NAME",
            description = "Run as the custom agent NAME from .jharness/agents or ~/.jharness/agents.")
    String agentName;

    /** The custom agent, resolved once the project's trust is known. */
    private dev.jharness.agent.AgentDefinition agentDef;

    @Option(
            names = "--offline",
            description =
                    "Offline mode: deny every connection no allow rule matches, run build tools offline, no git fetch, pull, push or clone.")
    boolean offline;

    @Option(
            names = "--log-model-bodies",
            description =
                    "Write each model request and its raw response, keys redacted, to <session>.bodies.jsonl beside the session log"
                            + " (mode 0600). For debugging; the file holds your prompts and files the agent read.")
    boolean logModelBodies;

    @Option(
            names = "--no-plugins",
            description = "Don't load plugins this session (~/.jharness/plugins and .jharness/plugins).")
    boolean noPlugins;

    @Option(
            names = {"-p", "--print"},
            paramLabel = "PROMPT",
            description =
                    "Run one prompt without the terminal UI and print the reply. Changes are denied, since no one can approve them.")
    String prompt;

    @Option(
            names = "--resume",
            arity = "0..1",
            fallbackValue = "last",
            paramLabel = "ID",
            description =
                    "Continue a saved session of this folder: its id, the start of one, or none for the last one. Works with -p.")
    String resume;

    @Option(
            names = "--fork",
            arity = "0..1",
            fallbackValue = "last",
            paramLabel = "ID",
            description =
                    "Start a new session from a copy of a saved one (as --resume), leaving the saved one as it was.")
    String fork;

    /** The saved session to start from, found before anything opens (spec 043). */
    private dev.jharness.agent.SessionState.Resume from;

    @Option(
            names = "--output",
            paramLabel = "FORMAT",
            description =
                    "With -p: text (the default: the reply), json (one result object at the end) or stream-json (every event as a JSON line, then the result).")
    String output;

    @Option(
            names = "--mode",
            paramLabel = "MODE",
            description =
                    "Permission mode for this session: ask, accept-edits, plan or auto (default: from settings). With -p, anything left to ask is denied.")
    String mode;

    static final List<String> OUTPUTS = List.of("text", "json", "stream-json");

    @Option(
            names = "--max-cost",
            paramLabel = "USD",
            description = "With -p: stop the run once its model requests, subagents' too, cost this many US dollars;"
                    + " the profile needs a price.")
    Double maxCost;

    /** Spec 214: set once a {@code --max-cost} run reached its limit, or saw a request it couldn't price. */
    private volatile String costStopped;

    @Option(
            names = "--debug",
            description =
                    "Show every event and the model's thinking as they happen; with -p, write events to stderr. Errors print their stack trace.")
    boolean debug;

    @Option(
            names = "--replay",
            hidden = true,
            paramLabel = "FILE",
            description = "Tests only: replay recorded model replies.")
    Path replay;

    @Option(
            names = "--home",
            hidden = true,
            paramLabel = "DIR",
            description = "Tests only: use DIR instead of the home folder.")
    Path home;

    PrintStream out = System.out;
    PrintStream err = System.err;
    /** Spec 073: standard output without escaping, for lines whose every part is already escaped (colored log lines). */
    PrintStream rawOut = System.out;
    /** Spec 087: standard error without escaping, for a download's progress line, which redraws itself with a carriage return. */
    PrintStream rawErr = System.err;
    /** Spec 073: whether {@code jharness log} and {@code jharness view} color their lines: a terminal, and no {@code NO_COLOR}. */
    boolean color;
    /** Tests set a terminal on streams; null means the system terminal. */
    Terminal terminal;
    /** Tests only: runs once the session is open, before the first turn. */
    java.util.function.Consumer<Session> afterOpen;

    /**
     * Spec 123 (release test F-07): the terminal's width once the interactive TUI started, so its start-up errors wrap at
     * word boundaries; 0 (no wrapping) for {@code -p} and the subcommands, whose output may go to a file.
     */
    private volatile int errColumns;

    private volatile Session current;
    /** Whether signals end a session in order ({@link Ending}): in the program, not in tests that run it in their process. */
    private boolean signals;

    private volatile Ending ending;
    private Opening opening = new Opening();
    private volatile Path homeDir;
    /** The running command, for crashes on other threads. */
    private static volatile Main active;

    /** An internal error that already has its crash report. */
    static final class Crashed extends RuntimeException {
        final Path report;
        final Throwable crash;

        Crashed(Throwable crash, Path report) {
            super(crash);
            this.crash = crash;
            this.report = report;
        }
    }

    public static void main(String[] args) {
        if (args.length > 0 && args[0].equals(dev.jharness.process.ProxyBridge.FLAG)) {
            // Inside the Linux sandbox: forward the proxy port and run the build tool (D-049).
            System.exit(dev.jharness.process.ProxyBridge.run(java.util.Arrays.copyOfRange(args, 1, args.length)));
        }
        // Before anything starts a process (the bridge above runs with its own environment, in the sandbox).
        try {
            dev.jharness.config.ProcessBlock.hide();
        } catch (IllegalStateException e) {
            System.err.println("jharness: " + e.getMessage());
            System.exit(1);
        }
        Thread.setDefaultUncaughtExceptionHandler(Main::uncaughtAnywhere);
        Main m = new Main();
        m.signals = true;
        int code = run(m, args);
        Ending e = m.ending;
        System.exit(e != null && e.code() != 0 ? e.code() : code);
    }

    private static void uncaughtAnywhere(Thread t, Throwable e) {
        Main m = active;
        (m != null ? m : new Main()).uncaught(t, e);
    }

    /** An exception on a thread other than the command's (AC-07): a report and a line; the session goes on. */
    void uncaught(Thread t, Throwable e) {
        Path report = report(e, t, current);
        err.println("jharness: internal error in thread " + t.getName() + " (" + CrashReport.summary(e) + ")"
                + (report != null ? "; crash report: " + report : ""));
        if (debug) {
            e.printStackTrace(err);
        }
    }

    /** Writes the report, then logs {@code session.crashed} if a session is open (AC-08, AC-09); null if it can't be written. */
    private Path report(Throwable e, Thread t, Session s) {
        Path h = homeDir != null ? homeDir : Path.of(System.getProperty("user.home"));
        CrashReport.Context c = s == null
                ? CrashReport.Context.NONE
                : new CrashReport.Context(s.bus().session(), s.logPath());
        Path report = null;
        try {
            report = CrashReport.write(h, e, t, c, java.time.Instant.now());
        } catch (IOException | RuntimeException x) {
            err.println("jharness: could not write a crash report: " + x.getMessage());
        }
        if (s != null) {
            try {
                s.bus()
                        .publish(
                                dev.jharness.events.Origin.main(0),
                                "session.crashed",
                                dev.jharness.events.Json.object()
                                        .put("exception", e.getClass().getName())
                                        .put("report", report == null ? "" : report.toString()));
            } catch (RuntimeException x) {
                // The session log may be what failed.
            }
        }
        return report;
    }

    /** Runs a session's work; an unexpected exception or error becomes a crash report (AC-07). */
    private <T> T guarded(Session s, java.util.concurrent.Callable<T> body) throws ConfigException, IOException {
        try {
            return body.call();
        } catch (ConfigException | IOException | java.io.UncheckedIOException | Crashed e) {
            throw e;
        } catch (RuntimeException | Error e) {
            throw new Crashed(e, report(e, Thread.currentThread(), s));
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    static int run(Main m, String... args) {
        return run(m, Environment.all(), null, args);
    }

    /**
     * @param env for {@code NO_COLOR}
     * @param ansi forces help colors on or off (tests); null for picocli's auto mode, colors only on a terminal
     */
    static int run(Main m, Map<String, String> env, CommandLine.Help.Ansi ansi, String... args) {
        java.io.PrintStream rawOut = m.out;
        java.io.PrintStream rawErr = m.err;
        m.rawOut = rawOut;
        m.rawErr = rawErr;
        m.color = helpAnsi(env, ansi).enabled();
        // Model text, file text and exception messages reach the terminal escaped (spec 022).
        m.out = TerminalSafe.stream(m.out);
        m.err = TerminalSafe.stream(m.err);
        CommandLine cl = new CommandLine(m);
        // "jharness -p tools" is a prompt, not the tools command (spec 028).
        cl.setAllowSubcommandsAsOptionParameters(true);
        // picocli's own help, version and usage-error output goes to the raw streams so its colors work (spec 044).
        // That text is fixed in this code: option names, descriptions and the version, never an agent's name or
        // description, a setting or a file. If help ever shows outside text, escape it with TerminalSafe.escape
        // before it is added. Usage errors echo the arguments typed, so their message is escaped below.
        cl.setOut(new java.io.PrintWriter(
                new java.io.OutputStreamWriter(rawOut, java.nio.charset.Charset.defaultCharset()), true));
        cl.setErr(new java.io.PrintWriter(
                new java.io.OutputStreamWriter(rawErr, java.nio.charset.Charset.defaultCharset()), true));
        cl.setColorScheme(CommandLine.Help.defaultColorScheme(helpAnsi(env, ansi)));
        HelpLayout.apply(cl);
        cl.setParameterExceptionHandler((ex, a) -> {
            CommandLine c = ex.getCommandLine();
            java.io.PrintWriter w = c.getErr();
            w.println(c.getColorScheme().errorText(TerminalSafe.escape(String.valueOf(ex.getMessage()))));
            if (!CommandLine.UnmatchedArgumentException.printSuggestions(ex, w)) {
                c.usage(w, c.getColorScheme());
            }
            w.flush();
            return c.getCommandSpec().exitCodeOnInvalidInput();
        });
        return cl.execute(args);
    }

    /** Help colors: off with {@code NO_COLOR}, as in the TUI; otherwise picocli's auto mode (spec 044). */
    static CommandLine.Help.Ansi helpAnsi(Map<String, String> env, CommandLine.Help.Ansi forced) {
        if (forced != null) {
            return forced;
        }
        String noColor = env.get("NO_COLOR");
        return noColor != null && !noColor.isEmpty() ? CommandLine.Help.Ansi.OFF : CommandLine.Help.Ansi.AUTO;
    }

    @Override
    public Integer call() {
        Path h = dev.jharness.events.RealPath.shorter(home != null ? home : Path.of(System.getProperty("user.home")));
        homeDir = h;
        active = this;
        Path ws = dev.jharness.events.RealPath.shorter(
                (cwd != null ? cwd : Path.of("")).toAbsolutePath().normalize());
        String unnamed = unnamedFolder(h, ws);
        if (unnamed != null) {
            err.println("jharness: " + TerminalSafe.escape(unnamed));
            return 2;
        }
        if (!java.nio.file.Files.isDirectory(ws)) {
            err.println("jharness: " + ws + " is not a folder");
            return 2;
        }
        if (output != null && !OUTPUTS.contains(output)) {
            err.println("jharness: --output must be text, json or stream-json, not " + TerminalSafe.escape(output));
            return 2;
        }
        if (output != null && prompt == null) {
            err.println("jharness: --output works with -p");
            return 2;
        }
        if (maxCost != null && prompt == null) {
            err.println("jharness: --max-cost works with -p");
            return 2;
        }
        if (maxCost != null && !(maxCost > 0 && Double.isFinite(maxCost))) {
            err.println("jharness: --max-cost must be a positive number of US dollars");
            return 2;
        }
        if (mode != null && !List.of("ask", "accept-edits", "plan", "auto").contains(mode)) {
            err.println("jharness: --mode must be ask, accept-edits, plan or auto, not " + TerminalSafe.escape(mode));
            return 2;
        }
        try {
            if (resume != null && fork != null) {
                err.println("jharness: use --resume or --fork, not both");
                return 2;
            }
            if (resume != null || fork != null) {
                from = new dev.jharness.agent.SessionState.Resume(
                        dev.jharness.agent.SessionState.find(h, ws, resume != null ? resume : fork), fork != null);
            }
            TrustStore trust = TrustStore.load(h);
            if (prompt != null) {
                // Headless runs never ask: a folder not marked trusted is untrusted (D-043).
                boolean trusted = trust.trusted(ws).orElse(false);
                return headless(h, ws, layered(h, ws, trusted), trusted);
            }
            return interactive(h, ws, trust);
        } catch (ConfigException e) {
            err.println(Tui.wrapText("jharness: " + e.getMessage(), errColumns));
            startFailed(e.getMessage());
            return 2;
        } catch (Opening.Ended e) {
            // A signal, which says the exit code.
            return 1;
        } catch (IOException | java.io.UncheckedIOException e) {
            err.println(Tui.wrapText("jharness: " + e.getMessage(), errColumns));
            startFailed(e.getMessage());
            if (debug) {
                e.printStackTrace(err);
            }
            return 2;
        } catch (Crashed c) {
            return crashed(c.crash, c.report);
        } catch (RuntimeException | Error e) {
            return crashed(e, report(e, Thread.currentThread(), null));
        } finally {
            Ending e = ending;
            if (e != null) {
                e.finished();
            }
            current = null;
        }
    }

    /** Why a home (the user's own too) or a workspace can't be used by the path given, or null when all can. */
    static String unnamedFolder(Path home, Path workspace) {
        for (Path p : java.util.Arrays.asList(home, workspace, Path.of(System.getProperty("user.home")))) {
            try {
                if (p != null) {
                    dev.jharness.events.RealPath.ofExisting(p.toAbsolutePath());
                }
            } catch (dev.jharness.events.RealPath.Reserved e) {
                return e.getMessage();
            } catch (IOException e) {
                // Said where it is opened.
            }
        }
        return null;
    }

    private int crashed(Throwable e, Path report) {
        err.println("jharness: internal error (" + CrashReport.summary(e) + ")"
                + (report != null ? "; crash report: " + report : ""));
        if (debug) {
            e.printStackTrace(err);
        } else {
            err.println("jharness: --debug prints the stack trace.");
        }
        return 3;
    }

    /** User, project and session layers; {@code --model} and {@code --offline} are the session layer (D-043). */
    private Settings.Layered layered(Path h, Path ws, boolean trusted) throws ConfigException {
        var session = dev.jharness.events.Json.object();
        // Its deny list doesn't depend on the session layer, which the agent's own model goes into.
        agentDef = agentName == null
                ? null
                : dev.jharness.agent.AgentDefinition.resolve(
                        h,
                        ws,
                        trusted,
                        agentName,
                        new dev.jharness.security.DenyList(Settings.layered(h, ws, trusted, null)
                                .settings()
                                .files()
                                .deny()));
        if (model != null) {
            session.put("model", model);
        } else if (agentDef != null && agentDef.model() != null) {
            // An agent's profile is used unless --model names another (D-032).
            session.put("model", agentDef.model());
        }
        if (offline) {
            session.put("offline", true);
        }
        if (mode != null) {
            // The session layer, like --model: it wins over the user's and the project's settings (spec 047).
            session.putObject("permissions").put("mode", mode);
        }
        Settings.Layered l = Settings.layered(h, ws, trusted, session);
        if (logModelBodies) {
            // Spec 206 (D-235): every profile's requests and responses, and the reviewer's, go to the body log this
            // run.
            l = new Settings.Layered(
                    l.settings().withModels(l.settings().models().logAllBodies()), l.ignored(), l.reason());
        }
        return l;
    }

    /** A recording for {@code --replay}; a missing or malformed one is a usage error (release test finding F-04). */
    private static ReplayProvider replay(
            Path file, dev.jharness.events.EventBus bus, java.util.function.Supplier<dev.jharness.events.Origin> turns)
            throws IOException {
        try {
            return ReplayProvider.load(file, bus, turns);
        } catch (java.nio.file.NoSuchFileException e) {
            throw new IOException("--replay " + file + ": no such file", e);
        } catch (IllegalArgumentException e) {
            throw new IOException(
                    "--replay " + file + ": not a recording: each line is a JSON object with \"reply\" or \"error\"",
                    e);
        }
    }

    /** The session's profile's price, or null when it has none or no profile is selected. */
    private static dev.jharness.config.ModelPrice defaultPrice(Settings settings) {
        try {
            return settings.models().resolve(null).price();
        } catch (ConfigException e) {
            return null;
        }
    }

    private void endOn(Map<String, Integer> names, Runnable nudge) {
        opening = new Opening();
        if (signals) {
            Ending e = new Ending(() -> current, opening, nudge);
            ending = e;
            e.on(names);
        }
    }

    private Session open(Path h, Path ws, Settings.Layered layered, Session.Access wanted)
            throws ConfigException, IOException {
        Session.Access access = wanted.opening(opening);
        Session s;
        if (replay != null) {
            Path file = replay.toAbsolutePath();
            // Spec 214: replies are priced like the default profile when it has a price, so --max-cost can be tested.
            dev.jharness.config.ModelPrice price = defaultPrice(layered.settings());
            s = Session.open(h, ws, layered.settings(), access, (bus, turns) -> {
                ReplayProvider r = replay(file, bus, turns);
                return price == null ? r : r.price(price);
            });
        } else {
            s = Session.open(h, ws, layered.settings(), null, access);
        }
        current = s;
        if (!layered.ignored().isEmpty()) {
            var keys = dev.jharness.events.Json.array();
            layered.ignored().forEach(keys::add);
            var body = dev.jharness.events.Json.object();
            body.set("keys", keys);
            body.put("reason", layered.reason());
            s.bus().publish(dev.jharness.events.Origin.main(0), "settings.ignored", body);
        }
        return s;
    }

    /** Records that a trusted project's tools were left out this session (D-066). */
    private static void projectIgnored(Session s, List<String> tools, String reason) {
        var body = dev.jharness.events.Json.object().put("reason", reason);
        var t = body.putArray("tools");
        tools.forEach(t::add);
        s.bus().publish(dev.jharness.events.Origin.main(0), "tools.project_ignored", body);
    }

    private int headless(Path h, Path ws, Settings.Layered settings, boolean trusted)
            throws ConfigException, IOException {
        // The JSON lines from the bus and the result share one lock, which must not change under them (spec 102).
        final PrintStream out = this.out;
        if (maxCost != null && defaultPrice(settings.settings()) == null) {
            // Spec 214 (D-252): a limit needs every request priced, so a profile without a price can't take one.
            throw new ConfigException("--max-cost needs a \"price\" in the model profile, to count what the run costs");
        }
        // Headless runs can't ask: new or changed project tools are left out until confirmed in the UI (D-066).
        List<String> changed = trusted
                ? ToolDefinitions.changed(
                        ToolDefinitions.projectHashes(h, ws), TrustStore.load(h).confirmedTools(ws))
                : List.of();
        if (!changed.isEmpty()) {
            err.println("jharness: the project's tools " + String.join(", ", changed)
                    + " are new or changed since you confirmed them;"
                    + " they are left out (start jharness in this folder to review them)");
        }
        // Ctrl+C too: a headless run has no key handling of its own.
        endOn(Map.of("HUP", 1, "TERM", 15, "INT", 2), () -> {});
        try (Session s = open(
                h,
                ws,
                settings,
                Session.Access.prompter(Prompter.none())
                        .trusted(trusted)
                        .agent(agentDef)
                        .projectTools(changed.isEmpty())
                        .resume(from))) {
            s.toolUpdates().lines().forEach(l -> err.println("jharness: " + l));
            s.takeStartNotices().forEach(n -> err.println("jharness: " + TerminalSafe.escape(n)));
            s.instructions().refused().forEach(r -> err.println("jharness: " + r.line()));
            if (s.contextNotice() != null && !s.contextNotice().startsWith("Context window:")) {
                err.println("jharness: " + s.contextNotice());
            }
            if (!changed.isEmpty()) {
                projectIgnored(s, changed, "headless runs can't ask about changed project tools");
            }
            boolean text = output == null || output.equals("text");
            HeadlessResult result = new HeadlessResult(s.bus().session());
            s.bus().subscribe(result::onEvent);
            if (text) {
                s.bus().subscribe(e -> {
                    if (e.type().equals("loop.result")) {
                        out.println();
                    } else if (e.type().equals("model.retry") && e.agent().equals("main") && !debug) {
                        // Spec 171 (D-207): each retry on stderr, in words.
                        err.println("jharness: "
                                + TerminalSafe.escape(dev.jharness.agent.ModelTrouble.retryLine(e.body())));
                    }
                });
            } else if (output.equals("stream-json")) {
                // Every event, live chunks too, one JSON line each; the result object comes last (spec 047).
                // The events from opening the session are already in its log: they go first, from this run's
                // session.started on, then the live ones, each once.
                java.util.Set<String> seen = java.util.concurrent.ConcurrentHashMap.newKeySet();
                synchronized (out) {
                    s.bus().subscribe(e -> {
                        synchronized (out) {
                            if (seen.add(e.id())) {
                                out.println(TerminalSafe.escapeJson(e.toJsonLine()));
                            }
                        }
                    });
                    List<com.fasterxml.jackson.databind.JsonNode> logged =
                            dev.jharness.events.SessionLog.read(s.logPath());
                    int from = 0;
                    for (int i = 0; i < logged.size(); i++) {
                        if (logged.get(i).path("type").asText().equals("session.started")) {
                            from = i;
                        }
                    }
                    for (var line : logged.subList(from, logged.size())) {
                        if (seen.add(line.path("id").asText())) {
                            // Spec 176: a logged line without a level gets one, as in the browser's feed.
                            out.println(TerminalSafe.escapeJson(dev.jharness.events.Json.write(
                                    line instanceof com.fasterxml.jackson.databind.node.ObjectNode o
                                            ? dev.jharness.events.EventLevel.stamp(o)
                                            : line)));
                        }
                    }
                }
            }
            if (debug) {
                s.bus().subscribe(e -> {
                    if (!dev.jharness.events.SessionLog.LIVE_ONLY.contains(e.type())) {
                        err.println(TerminalSafe.escapeJson(e.toJsonLine()));
                    }
                });
            }
            if (maxCost != null) {
                watchCost(s, maxCost);
            }
            String[] printed = {null};
            TurnResult r = guarded(s, () -> {
                if (afterOpen != null) {
                    afterOpen.accept(s);
                }
                String t = prompt;
                // A slash command from ~/.jharness/commands/ works in -p too (spec 035), as /c-NAME (spec 069).
                // Spec 122: /s-NAME [ARGS] asks the agent to use a skill.
                if (t.startsWith("/s-") && s.skills() != null) {
                    String[] p = t.strip().split("\\s+", 2);
                    if (s.skills().skills().containsKey(p[0].substring(3))) {
                        t = s.skills().invoke(p[0].substring(3), p.length > 1 ? p[1] : "");
                    }
                }
                if (t.startsWith("/c-")) {
                    String[] p = t.strip().split("\\s+", 2);
                    var runner = s.commands();
                    if (runner.get(p[0].substring(3)) != null) {
                        dev.jharness.agent.CommandRunner.Expansion x;
                        try {
                            x = runner.run(p[0].substring(3), p.length > 1 ? p[1] : "");
                        } catch (RuntimeException e) {
                            return new TurnResult("", "error", 0, String.valueOf(e.getMessage()));
                        }
                        if (x.print() != null) {
                            printed[0] = x.print();
                            if (text) {
                                out.println(x.print());
                            }
                            return new TurnResult("", "done", 0, null);
                        }
                        t = x.prompt() == null ? "" : x.prompt();
                    }
                }
                java.util.function.Consumer<String> onDelta = d -> {
                    if (text) {
                        out.print(d);
                        out.flush();
                    }
                };
                return deliver(s, s.turn(t, onDelta), onDelta);
            });
            if (costStopped != null) {
                r = new TurnResult(r.reply(), "max_cost", r.steps(), costStopped);
            }
            int code = ending != null && ending.code() != 0 ? ending.code() : exitCode(r);
            if (text) {
                out.println();
                if (r.stopReason().equals("error")) {
                    err.println("jharness: "
                            + (r.notice() != null ? dev.jharness.agent.TurnStop.forPrint(r.notice()) : r.error()));
                } else if (!r.stopReason().equals("done")) {
                    err.println(
                            "jharness: stopped: " + r.stopReason() + (r.error() != null ? " (" + r.error() + ")" : ""));
                    if (r.stopReason().equals("interrupted")
                            && r.after() != null
                            && !r.after().isEmpty()) {
                        err.println("jharness: " + TerminalSafe.escape(r.after()));
                    }
                }
            } else {
                synchronized (out) {
                    out.println(TerminalSafe.escapeJson(dev.jharness.events.Json.write(
                            result.result(r, printed[0] != null ? printed[0] : r.reply(), code))));
                }
                if (r.stopReason().equals("error")) {
                    err.println("jharness: "
                            + (r.notice() != null ? dev.jharness.agent.TurnStop.forPrint(r.notice()) : r.error()));
                }
            }
            return code;
        }
    }

    /**
     * After the prompt's turn (spec 054): while background subagents run, each reply that comes back starts another turn,
     * up to {@code agent.autoTurns}; the run ends when none is left. The result is the last turn's, with every turn's steps.
     */
    private TurnResult deliver(Session s, TurnResult r, java.util.function.Consumer<String> onDelta) {
        int steps = r.steps();
        int max = s.settings().agent().autoTurns();
        for (int n = 0; n < max && r.stopReason().equals("done") && costStopped == null; n++) {
            try {
                if (!s.awaitFinished()) {
                    break;
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                break;
            }
            TurnResult next = s.deliveryTurn(onDelta);
            if (next == null) {
                break;
            }
            steps += next.steps();
            r = new TurnResult(next.reply(), next.stopReason(), steps, next.error());
        }
        List<String> left = s.runningSubagents();
        if (!left.isEmpty()) {
            err.println("jharness: stopping " + String.join(", ", left) + ", still running when the run ended"
                    + (r.stopReason().equals("done") ? " (agent.autoTurns: " + max + ")" : ""));
        }
        return r;
    }

    /**
     * Spec 214 (D-252): adds up every agent's {@code costUsd}; once it reaches {@code limit}, or a request comes back
     * without a price, records {@code cost.limit_reached}, and no agent sends another request: the main turn and each
     * subagent's end before their next one. Requests already sent still finish and count.
     */
    private void watchCost(Session s, double limit) {
        double[] spent = {0};
        s.gateRequests(() -> costStopped != null);
        s.bus().subscribe(e -> {
            if (!e.type().equals("model.completed")) {
                return;
            }
            boolean priced = e.body().has("costUsd");
            double total;
            synchronized (spent) {
                spent[0] += e.body().path("costUsd").asDouble(0);
                total = spent[0];
                if (costStopped != null || (priced && total < limit)) {
                    return;
                }
                costStopped = priced
                        ? String.format(java.util.Locale.ROOT, "spent $%.4f of --max-cost $%.4f", total, limit)
                        : "a request from " + e.agent() + " had no price, so --max-cost can't count it";
            }
            s.bus()
                    .publish(
                            dev.jharness.events.Origin.main(0),
                            "cost.limit_reached",
                            dev.jharness.events.Json.object()
                                    .put("limitUsd", limit)
                                    .put("costUsd", Math.round(total * 1e6) / 1e6)
                                    .put("reason", priced ? "limit" : "unpriced")
                                    .put("from", e.agent()));
        });
    }

    /** 0 when the turn finished; 1 when it failed or stopped early, such as at {@code agent.maxSteps} (spec 047). */
    static int exitCode(TurnResult r) {
        return r.stopReason().equals("done") ? 0 : 1;
    }

    /** With {@code --output json} or {@code stream-json}, a failure before the session opens still gives a result object. */
    private void startFailed(String message) {
        if (prompt != null && output != null && !output.equals("text")) {
            var o = dev.jharness.events.Json.object()
                    .put("type", "result")
                    .putNull("session")
                    .put("stopReason", "error")
                    .put("error", String.valueOf(message))
                    .put("exitCode", 2);
            out.println(TerminalSafe.escapeJson(dev.jharness.events.Json.write(o)));
        }
    }

    private int interactive(Path h, Path ws, TrustStore trust) throws ConfigException, IOException {
        // Spec 103, AC-10: output goes through a buffer, so a terminal that stops reading never stalls the agent.
        Terminal t = terminal != null ? terminal : BufferedTerminal.system();
        try {
            errColumns = t.getType().startsWith("dumb") ? 0 : t.getColumns();
            Tui tui = new Tui(t, Tui.historyFile(h, ws));
            var saved = trust.trusted(ws);
            Map<String, String> hashes = ToolDefinitions.projectHashes(h, ws);
            boolean trusted = saved.orElseGet(() -> tui.askTrust(
                    ws,
                    ToolDefinitions.describeProject(h, ws),
                    dev.jharness.agent.Session.projectHooks(h, ws),
                    dev.jharness.agent.Session.projectSkills(h, ws),
                    dev.jharness.agent.Session.projectPlugins(h, ws)));
            boolean projectTools = true;
            if (saved.isEmpty()) {
                trust.record(ws, trusted, hashes);
            } else if (trusted) {
                Map<String, String> confirmed = trust.confirmedTools(ws);
                List<String> changed = ToolDefinitions.changed(hashes, confirmed);
                if (!changed.isEmpty()) {
                    projectTools = tui.askProjectTools(ToolDefinitions.describeProject(h, ws).stream()
                            .filter(p -> changed.contains(p.name()))
                            .toList());
                    if (projectTools) {
                        trust.confirmTools(ws, hashes);
                    }
                } else if (!hashes.equals(confirmed)) {
                    trust.confirmTools(ws, hashes);
                }
            }
            Settings.Layered settings = layered(h, ws, trusted);
            // Not before the questions above: with no session yet there is nothing to end, and no answer to make up.
            endOn(Map.of("HUP", 1, "TERM", 15), tui::end);
            try (Session s = open(
                    h,
                    ws,
                    settings,
                    Session.Access.prompter(tui.prompter())
                            .trusted(trusted)
                            .agent(agentDef)
                            .projectTools(projectTools)
                            .interactive(true)
                            .resume(from)
                            .plugins(!noPlugins))) {
                if (!projectTools) {
                    projectIgnored(
                            s,
                            ToolDefinitions.changed(hashes, trust.confirmedTools(ws)),
                            "the user didn't confirm the changed project tools");
                }
                if (saved.isEmpty()) {
                    s.bus()
                            .publish(
                                    dev.jharness.events.Origin.main(0),
                                    "project.trusted",
                                    dev.jharness.events.Json.object().put("trusted", trusted));
                }
                if (debug) {
                    tui.debug();
                }
                guarded(s, () -> {
                    if (afterOpen != null) {
                        afterOpen.accept(s);
                    }
                    tui.run(s);
                    return null;
                });
            }
            return 0;
        } finally {
            if (terminal == null) {
                t.close();
            }
        }
    }
}
