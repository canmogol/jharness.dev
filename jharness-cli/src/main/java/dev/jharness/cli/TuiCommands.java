package dev.jharness.cli;

import dev.jharness.agent.Session;
import dev.jharness.config.ConfigException;
import dev.jharness.net.EgressProxy;
import dev.jharness.net.NetworkRules;
import dev.jharness.net.Rule;
import dev.jharness.net.RulesEditor;
import dev.jharness.net.RulesFile;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.List;
import org.jline.reader.LineReader;

/** Part of {@link Tui} (spec 105). */
final class TuiCommands {

    private final Tui tui;

    TuiCommands(Tui tui) {
        this.tui = tui;
    }

    /**
     * {@code /hook-from-rule [N|TEXT] [--project]} (spec 167, D-203): without a rule, lists the rules in the instruction
     * files, numbered; with one, the model drafts a hook for it, JHarness tests it and asks before saving it.
     */
    void hookFromRule(Session session, String arg) {
        List<String> words = arg.isEmpty() ? List.of() : List.of(arg.split("\\s+"));
        boolean project = words.contains("--project");
        String rule = String.join(
                        " ", words.stream().filter(w -> !w.equals("--project")).toList())
                .strip();
        String file = null;
        if (rule.isEmpty()) {
            List<dev.jharness.agent.HookFromRule.Rule> rules = session.instructionRules();
            if (rules.isEmpty()) {
                List<String> names = session.instructions().names();
                tui.out.println(tui.wrap(
                        "No rules found in " + (names.isEmpty() ? "the instruction files" : String.join(", ", names))
                                + " or ~/.jharness/JHARNESS.md. Give one: /hook-from-rule never push to main"));
                return;
            }
            tui.out.println(
                    tui.wrap(
                            "Rules in your instruction files; /hook-from-rule N drafts a hook for rule N (--project saves it in this project):"));
            for (int i = 0; i < rules.size(); i++) {
                var r = rules.get(i);
                tui.out.println(tui.wrap(String.format("%3d. %s (%s)", i + 1, r.text(), r.file())));
            }
            if (rules.size() == dev.jharness.agent.HookFromRule.MAX_RULES) {
                tui.out.println("Only the first " + rules.size() + " are listed; /hook-from-rule TEXT takes any rule.");
            }
            return;
        }
        if (rule.matches("[0-9]{1,4}")) {
            List<dev.jharness.agent.HookFromRule.Rule> rules = session.instructionRules();
            int n = Integer.parseInt(rule);
            if (n < 1 || n > rules.size()) {
                tui.out.println(
                        rules.isEmpty()
                                ? "No rules found in the instruction files; give one as text: /hook-from-rule never push to main"
                                : "No rule " + n + "; /hook-from-rule lists " + rules.size() + ".");
                return;
            }
            rule = rules.get(n - 1).text();
            file = rules.get(n - 1).file();
        }
        String trouble = project ? session.projectHookProblem() : null;
        if (trouble != null) {
            tui.out.println(tui.wrap("Not for this project: " + trouble + "."));
            return;
        }
        tui.draftHook(session, rule, file, project);
    }

    /** {@code /network} (spec 011 AC-09): list, edit and reload the rules files. */
    void network(Session session, String arg) {
        EgressProxy p = session.proxy();
        if (p == null) {
            tui.out.println("This session has no egress proxy.");
            return;
        }
        List<String> a = arg.isEmpty() ? List.of() : List.of(arg.split("\\s+"));
        String sub = a.isEmpty() ? "list" : a.getFirst();
        boolean project = a.contains("--project");
        List<String> targets =
                a.stream().skip(1).filter(x -> !x.equals("--project")).toList();
        NetworkRules r = p.rules();
        switch (sub) {
            case "list" -> {
                listRules("General rules", r.general(), "");
                listRules(
                        "Project rules",
                        r.project(),
                        r.trusted()
                                ? ""
                                : RulesEditor.link(r.project().path()) != null
                                        ? " (is a link: only deny lines and a stricter default count)"
                                        : " (project not trusted: only deny lines count)");
                tui.out.println("Model endpoints, allowed automatically: "
                        + (r.automatic().isEmpty()
                                ? "none"
                                : String.join(
                                        ", ",
                                        r.automatic().stream()
                                                .map(x -> x.line().substring(6))
                                                .toList())));
                tui.out.println("Built-in denies (unless an allow names the address): "
                        + String.join(", ", NetworkRules.BUILT_IN_DENY));
                tui.out.println("Allowed for this session: "
                        + (p.sessionAllows().isEmpty() ? "none" : String.join(", ", p.sessionAllows())));
            }
            case "reload" -> {
                try {
                    p.reload();
                    tui.out.println("Network rules reloaded.");
                } catch (ConfigException e) {
                    tui.raw.println(tui.styler.error(e.getMessage()));
                }
            }
            case "allow", "deny", "remove" -> {
                if (targets.size() != 1) {
                    tui.out.println("Usage: /network " + sub + " HOST|*.SUFFIX|IP|CIDR[:PORT] [--project]");
                    return;
                }
                if (project && !r.trusted() && RulesEditor.link(r.project().path()) == null) {
                    tui.out.println(
                            "This project isn't trusted, so its rules file can't be edited with --project; edit the general file instead.");
                    return;
                }
                Path file = project ? r.project().path() : r.general().path();
                try {
                    if (project) {
                        RulesEditor.refuseLink(file);
                    }
                    if (sub.equals("remove")) {
                        int n = RulesEditor.remove(file, targets.getFirst());
                        tui.out.println(
                                n == 0
                                        ? "No rule names " + targets.getFirst() + " in " + file + "."
                                        : "Removed " + n + " line(s) from " + file + ".");
                    } else {
                        String line = RulesEditor.add(
                                file, sub.equals("allow") ? Rule.Action.ALLOW : Rule.Action.DENY, targets.getFirst());
                        tui.out.println("Added \"" + line + "\" to " + file + ".");
                    }
                    p.reload();
                } catch (IllegalArgumentException e) {
                    tui.raw.println(tui.styler.error(e.getMessage()));
                } catch (IOException e) {
                    tui.raw.println(tui.styler.error("cannot write " + file + ": " + e.getMessage()));
                } catch (ConfigException e) {
                    tui.raw.println(tui.styler.error(e.getMessage()));
                }
            }
            default -> tui.out.println("Usage: /network [list|allow X|deny X|remove X|reload] [--project]");
        }
    }

    private void listRules(String title, RulesFile f, String note) {
        tui.out.println(title + ": " + f.path() + note);
        f.defaultAction().ifPresent(d -> tui.out.println("  default " + d.word()));
        if (f.rules().isEmpty() && f.defaultAction().isEmpty()) {
            tui.out.println("  (none)");
        }
        for (Rule x : f.rules()) {
            tui.out.println("  " + x.line());
        }
    }
    /**
     * {@code /theme} (spec 121): lists the built-in themes and the user's, with any theme file that can't be read;
     * {@code /theme NAME} paints with that theme from now on, saves it as {@code ui.theme} in the user's settings and tells
     * the browser view ({@code ui.theme}).
     */
    void theme(Session session, String arg) {
        dev.jharness.config.Theme current = tui.styler.theme();
        if (arg.isEmpty()) {
            var listing = dev.jharness.config.Themes.list(session.home());
            tui.out.println("Theme: " + current.name() + ". /theme NAME switches and saves it. Your themes go in "
                    + dev.jharness.config.Themes.dir(session.home()) + "/NAME.json.");
            for (var t : listing.themes()) {
                String line = (t.name().equals(current.name()) ? "* " : "  ")
                        + String.format("%-22s %-8s %s", t.name(), t.builtIn() ? "built-in" : "yours", t.kind())
                        + lowContrast(t);
                tui.raw.println(t.name().equals(current.name()) ? tui.styler.heading(line) : TerminalSafe.escape(line));
            }
            listing.problems()
                    .forEach((f, why) ->
                            tui.raw.println(tui.styler.error(TerminalSafe.escape("Can't use " + f + ": " + why))));
            return;
        }
        var resolved = dev.jharness.config.Themes.resolve(session.home(), arg);
        if (resolved.problem() != null) {
            tui.raw.println(
                    tui.styler.error(TerminalSafe.escape("Can't use theme " + arg + ": " + resolved.problem())));
            return;
        }
        var t = resolved.theme();
        tui.styler.theme(t);
        tui.screen.redrawRows();
        // The browser view follows the terminal's theme through this event: the name, and the colors for a user's
        // theme.
        var ev = dev.jharness.events.Json.object().put("theme", t.name()).put("before", current.name());
        if (t.palette()) {
            ev.set("colors", t.colorsJson());
        }
        session.publish("ui.theme", ev);
        String saved;
        try {
            dev.jharness.config.Settings.setUserValue(
                    session.home(), "ui", "theme", com.fasterxml.jackson.databind.node.TextNode.valueOf(t.name()));
            saved = "saved in ~/.jharness/settings.json";
        } catch (ConfigException e) {
            saved = "for this session only: " + e.getMessage();
        }
        tui.out.println("Theme: " + t.name() + " (" + t.kind() + "), " + saved + "."
                + (t.palette()
                        ? " The terminal keeps its own background: use a " + (t.dark() ? "dark" : "light") + " one."
                        : ""));
        if (!lowContrast(t).isEmpty()) {
            tui.raw.println(tui.styler.error("Theme " + t.name() + lowContrast(t)));
        }
        if (!tui.styler.color()) {
            tui.out.println(
                    "Colors are off (NO_COLOR or a dumb terminal), so the TUI shows none; the browser view uses the theme.");
        }
    }

    private static String lowContrast(dev.jharness.config.Theme t) {
        double c = t.textContrast();
        return c < dev.jharness.config.Theme.AA
                ? String.format(" · text %.1f:1 on its background, under WCAG AA's 4.5:1", c)
                : "";
    }

    /** {@code /usage} (spec 049): this session's log added up, so a resumed session counts its earlier runs too. */
    void usage(Session session) {
        Usage u;
        try {
            u = Usage.ofLog(session.logPath());
        } catch (IOException | RuntimeException e) {
            tui.raw.println(tui.styler.error(
                    "Can't read the session log: " + TerminalSafe.escape(String.valueOf(e.getMessage()))));
            return;
        }
        if (u.total.requests == 0) {
            tui.out.println("No model requests yet.");
            return;
        }
        tui.out.println("Usage this session:");
        Usage.table("AGENT", u.agents, u.total).forEach(tui.out::println);
        Usage.notes(u.total).forEach(tui.out::println);
    }

    /**
     * {@code /reviewer} (spec 143): the reviewer, its state and this run's reviews, from the session log. It sends nothing,
     * so it runs during a turn too.
     */
    void reviewer(Session session) {
        if (session.describeReviewer() == null) {
            tui.out.println(
                    "The action reviewer is off. Turn it on in ~/.jharness/settings.json, such as \"reviewer\": {\"enabled\": true,"
                            + " \"model\": \"local\"} (user guide: MCP servers and the reviewer).");
            return;
        }
        List<com.fasterxml.jackson.databind.JsonNode> events = new java.util.ArrayList<>();
        try {
            for (LogCommand.Line l : LogCommand.read(session.logPath())) {
                if (l.event() != null) {
                    events.add(l.event());
                }
            }
        } catch (IOException | RuntimeException e) {
            tui.raw.println(tui.styler.error(
                    "Can't read the session log: " + TerminalSafe.escape(String.valueOf(e.getMessage()))));
            return;
        }
        ReviewerStatus.of(events).lines().forEach(l -> tui.out.println(TerminalSafe.escape(l)));
    }

    static final String NO_CHECKS =
            "No checks are set. Add \"checks\" to ~/.jharness/settings.json, such as \"checks\": {\"beforeDone\":"
                    + " [{\"tool\": \"maven\", \"op\": \"test\"}]} (user guide: Checks).";

    /** {@code /checks [on|off]} (spec 164): the checks and their last results, or on and off for this session, during a turn too. */
    void checks(Session session, String arg) {
        switch (arg) {
            case "" -> {
                List<String> lines = session.describeChecks();
                if (lines == null) {
                    tui.out.println(NO_CHECKS);
                } else {
                    lines.forEach(l -> tui.out.println(TerminalSafe.escape(l)));
                }
            }
            case "on", "off" -> {
                boolean on = arg.equals("on");
                tui.out.println(
                        !session.checksOn(on)
                                ? NO_CHECKS
                                : on
                                        ? "Checks are on."
                                        : "Checks are off for this session; /checks on starts them again.");
            }
            default -> tui.out.println("Usage: /checks [on|off]");
        }
        tui.out.flush();
    }

    /** {@code /lsp [on|off]} (spec 166): the language servers, their state and last diagnostics, or on and off for this session. */
    void lsp(Session session, String arg) {
        switch (arg) {
            case "" -> session.describeLanguageServers().forEach(l -> tui.out.println(TerminalSafe.escape(l)));
            case "on", "off" -> {
                boolean on = arg.equals("on");
                session.languageServersOn(on);
                tui.out.println(
                        on
                                ? "Language servers are on; each starts when the agent edits a file it checks."
                                : "Language servers are off for this session; /lsp on turns them on again.");
            }
            default -> tui.out.println("Usage: /lsp [on|off]");
        }
        tui.out.flush();
    }

    /** Undo would race a running background subagent's writes (spec 027 AC-06). */
    boolean busy(Session session, String what) {
        List<String> running = session.runningSubagents();
        if (running.isEmpty()) {
            return false;
        }
        tui.raw.println(tui.styler.warn(what + " waits for the background subagents to end: "
                + String.join(", ", running) + " still running. Stop them with /stop all."));
        return true;
    }
    /** {@code /mode [NAME]} (spec 069): shows or switches the permission mode; {@code auto} is confirmed first. */
    void mode(Session session, String name) {
        if (name.isEmpty()) {
            tui.raw.println(CommandStyle.field(
                    tui.styler,
                    "Mode:",
                    session.permissionMode(),
                    " (ask, accept-edits, plan or auto; Shift+Tab cycles ask, accept-edits and plan)"));
            return;
        }
        if (!Tui.MODES.contains(name)) {
            tui.raw.println(tui.styler.warn("Usage: /mode [ask|accept-edits|plan|auto]"));
            return;
        }
        if (name.equals("auto") && !session.permissionMode().equals("auto")) {
            tui.out.flush();
            String a;
            try {
                tui.reader.setVariable(LineReader.DISABLE_HISTORY, true);
                a = tui.reader.readLine(
                        "Turn on auto mode? Every change then runs without asking you. [y] yes  [n] no: ");
            } catch (org.jline.reader.UserInterruptException | org.jline.reader.EndOfFileException e) {
                a = "n";
            } finally {
                tui.reader.setVariable(LineReader.DISABLE_HISTORY, false);
            }
            if (!a.strip().equalsIgnoreCase("y") && !a.strip().equalsIgnoreCase("yes")) {
                tui.raw.println(tui.styler.warn("The mode stays " + session.permissionMode() + "."));
                return;
            }
        }
        setMode(session, name);
    }

    /** Switches the mode and says so; a custom agent that sets the mode refuses (spec 069). */
    private boolean setMode(Session session, String name) {
        try {
            if (!session.mode(name, "user")) {
                tui.raw.println(tui.styler.dim("The mode is already " + name + "."));
                return false;
            }
        } catch (IllegalStateException e) {
            tui.raw.println(tui.styler.error(String.valueOf(e.getMessage())));
            return false;
        }
        StatusLine sl = tui.screen.statusLine;
        if (sl != null) {
            sl.refreshNow();
        }
        return true;
    }
    /** Spec 081: one kind of extension: its title, how it is used, its table's headers and what to do when there are none. */
    private record ExtensionKind(String name, String title, String use, List<String> headers, String none) {}

    private static final List<ExtensionKind> EXTENSION_KINDS = List.of(
            new ExtensionKind(
                    "agents",
                    "Custom agents",
                    "start one with jharness --agent NAME, or /a-NAME TASK",
                    List.of("Agent", "Description", "Model", "Where"),
                    "none: add .jharness/agents/NAME/ or ~/.jharness/agents/NAME/ with an agent.json, or ask the agent to write one"),
            new ExtensionKind(
                    "commands",
                    "Commands",
                    "type /c-NAME",
                    List.of("Command", "Description", "Where"),
                    "none: add NAME.md (a prompt; $ARGUMENTS is what you type after it) or NAME.js (run(args)) to ~/.jharness/commands/,"
                            + " or ask the agent to write one"),
            new ExtensionKind(
                    "functions",
                    "Functions",
                    "the agent's code calls fn.NAME",
                    List.of("Function", "Description", "File"),
                    "none: ask the agent to save code it will reuse, or add NAME.js to ~/.jharness/functions/"),
            new ExtensionKind(
                    "skills",
                    "Skills",
                    "the agent reads one with api.skill when a task matches; /s-NAME asks it to",
                    List.of("Skill", "Description", "Where"),
                    "none: add .jharness/skills/NAME/ or ~/.jharness/skills/NAME/ with a SKILL.md, or ask the agent to write one"),
            new ExtensionKind(
                    "hooks",
                    "Hooks",
                    "run before and after each api call, and when a turn ends",
                    List.of("Hook", "Runs on", "Where"),
                    "none: put NAME.js files with preTool, postTool or stop functions in ~/.jharness/hooks/"),
            new ExtensionKind(
                    "plugins",
                    "Plugins",
                    "react to events and show rows under the input; /plugins lists them",
                    List.of("Plugin", "Description", "Where"),
                    "none: add .jharness/plugins/NAME/ or ~/.jharness/plugins/NAME/ with plugin.json and plugin.js"),
            new ExtensionKind(
                    "mcp",
                    "MCP servers",
                    "the agent calls their tools with api.mcp",
                    List.of("Server", "Tools", "Kind"),
                    "none: add them to \"mcp\": {\"servers\": {...}} in ~/.jharness/settings.json"),
            // Spec 134: keys and secret names, never tokens; read at start.
            new ExtensionKind(
                    "git",
                    "Git tokens",
                    "git.credentials, read at start; the most specific key for a remote wins",
                    List.of("Key", "Secret", "Sent to"),
                    "none: add \"git\": {\"credentials\": {\"github.com\": \"GITHUB_TOKEN\"}} (or github.com/OWNER, github.com/OWNER/REPO) to"
                            + " ~/.jharness/settings.json, put GITHUB_TOKEN in ~/.jharness/secrets (0600) or the environment, and restart"));

    /**
     * {@code /plugins [NAME [ACTION]] | off|on NAME} (spec 128): the plugins as a table; one plugin's line, rows, actions,
     * recent calls and held question; picks an action (a "send" one fills the input and sends nothing); or turns one off or on.
     */
    void plugins(Session session, String arg) {
        String[] a = arg.isEmpty() ? new String[0] : arg.split("\\s+");
        List<Session.Plugin> all = session.plugins();
        try {
            if (a.length == 1 && a[0].equals("reload")) {
                pluginsReload(session, "terminal");
                return;
            }
            if (a.length == 0) {
                List<dev.jharness.agent.ExtensionChange> notes = session.pluginNotes();
                if (all.isEmpty() && session.pluginsOff() != null) {
                    tui.out.println("No plugins: " + session.pluginsOff() + ".");
                } else if (all.isEmpty()
                        && notes.isEmpty()
                        && session.pluginErrors().isEmpty()) {
                    tui.out.println(
                            "No plugins. Add .jharness/plugins/NAME/ or ~/.jharness/plugins/NAME/ with plugin.json and plugin.js, then /plugins reload.");
                } else if (all.isEmpty()) {
                    tui.out.println("No plugins loaded.");
                }
                List<List<String>> rows = new java.util.ArrayList<>();
                for (Session.Plugin p : all) {
                    rows.add(List.of(
                            p.name(),
                            p.scope(),
                            p.status() + (p.waiting() != null ? ", asking" : ""),
                            p.tools().isEmpty() ? "none" : String.join(", ", p.tools()),
                            String.valueOf(p.runs()),
                            p.allowed() + "/" + p.asked() + "/" + p.refused()));
                }
                if (!rows.isEmpty()) {
                    int width = tui.terminal.getColumns() > 1 ? tui.terminal.getColumns() : 100;
                    Table.render(
                                    List.of("Plugin", "Where", "Status", "Tools", "Runs", "Calls ok/asked/refused"),
                                    rows,
                                    width,
                                    tui.styler.tableColor())
                            .forEach(tui.raw::println);
                }
                for (Session.Plugin p : all) {
                    if (p.waiting() != null) {
                        tui.raw.println(tui.styler.error(TerminalSafe.escape("  " + p.name() + " is waiting for you: "
                                + p.waiting() + " (/answer plugin-" + p.name() + ")")));
                    }
                    if (!p.actions().isEmpty()) {
                        tui.out.println("  " + p.name() + " actions: "
                                + String.join(
                                        ", ",
                                        p.actions().stream()
                                                .map(x -> x.path("id").asText())
                                                .toList()));
                    }
                    var calls = p.calls()
                            .subList(
                                    Math.max(0, p.calls().size() - 5), p.calls().size());
                    calls.forEach(c -> tui.out.println("  " + p.name() + " called "
                            + c.path("api").asText() + " " + c.path("summary").asText() + " → "
                            + c.path("status").asText()));
                }
                session.pluginErrors()
                        .forEach((f, e) -> tui.raw.println(tui.styler.error(TerminalSafe.escape("  " + f + ": " + e))));
                notes(notes);
            } else if (a[0].equals("off") || a[0].equals("on")) {
                if (a.length != 2) {
                    tui.out.println("Usage: /plugins off|on NAME");
                } else {
                    session.pluginToggle(a[1], a[0].equals("on"), "terminal");
                    tui.out.println("Plugin " + a[1] + " is " + a[0] + ".");
                }
            } else if (a.length == 2) {
                String text = session.pluginAction(a[0], a[1], "terminal");
                if (text != null) {
                    tui.fillInput(text);
                    tui.out.println("The action's text is in your input: edit it, send it with Enter, or clear it.");
                } else {
                    tui.out.println("Plugin " + a[0] + " runs " + a[1] + ".");
                }
            } else if (a.length == 1) {
                Session.Plugin p = all.stream()
                        .filter(x -> x.name().equals(a[0]))
                        .findFirst()
                        .orElse(null);
                String why = p == null ? session.pluginNotLoaded(a[0]) : null;
                if (why != null) {
                    // Spec 175 (AC-02): a folder on disk that isn't running says why, and what loads it.
                    tui.raw.println(tui.styler.error(TerminalSafe.escape(why)));
                } else if (p == null) {
                    tui.out.println("No plugin " + a[0] + "."
                            + (all.isEmpty()
                                    ? ""
                                    : " Known: "
                                            + String.join(
                                                    ", ",
                                                    all.stream()
                                                            .map(Session.Plugin::name)
                                                            .toList()) + "."));
                } else {
                    plugin(p);
                    notes(session.pluginNotes().stream()
                            .filter(c -> c.name().equals(p.name()))
                            .toList());
                }
            } else {
                tui.out.println("Usage: /plugins [NAME [ACTION]] | off|on NAME | reload");
            }
        } catch (IllegalArgumentException e) {
            tui.out.println(e.getMessage());
        }
        tui.out.flush();
    }

    /** Spec 175: what is on disk but not running, each on its own line, red as an error line is. */
    private void notes(List<dev.jharness.agent.ExtensionChange> notes) {
        notes.forEach(c -> tui.raw.println(tui.styler.error(TerminalSafe.escape("  " + c.pending()))));
    }

    /** {@code /plugins reload} (spec 175, AC-01): both folders read again; prints what changed and what runs now. */
    void pluginsReload(Session session, String by) {
        try {
            List<dev.jharness.agent.ExtensionChange> done = session.reloadPlugins(by);
            for (var c : done) {
                String l = TerminalSafe.escape("▸ " + c.done());
                tui.raw.println(Tui.reloadTrouble(c) ? tui.styler.error(l) : tui.styler.step(l));
            }
            int n = session.plugins().size();
            String tail = done.isEmpty()
                    ? "Plugins: nothing changed since they loaded; " + n + (n == 1 ? " runs." : " run.")
                    : n + (n == 1 ? " plugin runs" : " plugins run") + " now"
                            + (n == 0
                                    ? "."
                                    : ": "
                                            + String.join(
                                                    ", ",
                                                    session.plugins().stream()
                                                            .map(Session.Plugin::name)
                                                            .toList())
                                            + ".");
            tui.out.println(tail);
        } catch (IllegalStateException e) {
            tui.out.println(e.getMessage());
        }
        tui.out.flush();
    }

    /**
     * {@code /extensions reload} (spec 175, AC-03): plugins and the status line script now; MCP servers, tool definitions and
     * instruction files on their own thread, after the main turn when one runs, printed when done.
     */
    void extensionsReload(Session session) {
        Session.Reload r = session.reloadExtensions("terminal");
        for (var c : r.now()) {
            String l = TerminalSafe.escape("▸ " + c.done());
            tui.raw.println(Tui.reloadTrouble(c) ? tui.styler.error(l) : tui.styler.step(l));
        }
        var st = tui.screen.reloadStatusScript(session);
        if (st != null) {
            String l = TerminalSafe.escape("▸ " + st.done());
            tui.raw.println(Tui.reloadTrouble(st) ? tui.styler.error(l) : tui.styler.step(l));
        }
        if (r.now().isEmpty() && st == null) {
            tui.out.println("Plugins, hooks and the status line script: nothing changed since they loaded.");
        }
        tui.out.println(
                r.waits()
                        ? "MCP servers, tools and instruction files reload when this turn ends; a line says what changed."
                        : "MCP servers, tools and instruction files: reloading; a line says what changed.");
        tui.out.flush();
    }

    private void plugin(Session.Plugin p) {
        tui.raw.println(tui.styler.heading(TerminalSafe.escape(p.name()))
                + tui.styler.dim(
                        TerminalSafe.escape(" · " + p.status() + " · " + p.scope() + " · " + p.description())));
        if (!p.line().isEmpty()) {
            tui.out.println("  " + p.line());
        }
        p.rows().forEach(r -> tui.out.println("    " + r.path("text").asText()));
        if (p.error() != null) {
            tui.raw.println(tui.styler.error(TerminalSafe.escape("  last error: " + p.error())));
        }
        if (p.waiting() != null) {
            tui.raw.println(tui.styler.error(
                    TerminalSafe.escape("  waiting for you: " + p.waiting() + " (/answer plugin-" + p.name() + ")")));
        }
        for (var act : p.actions()) {
            tui.out.println("  /plugins " + p.name() + " " + act.path("id").asText() + "   "
                    + act.path("label").asText()
                    + (act.path("kind").asText().equals("send") ? " (fills your input)" : ""));
        }
        tui.out.println("  api: " + (p.tools().isEmpty() ? "none" : String.join(", ", p.tools())) + "; events: "
                + String.join(", ", p.events()));
        if (!p.calls().isEmpty()) {
            tui.out.println("  recent calls:");
            p.calls()
                    .forEach(c -> tui.out.println("    " + c.path("api").asText() + " "
                            + c.path("summary").asText() + " → "
                            + c.path("status").asText()));
        }
    }

    /** {@code /processes [stop ID|all]} (spec 092): the background processes as a table, or stops them. */
    void processes(Session session, String arg) {
        if (arg.startsWith("stop")) {
            String id = arg.substring(4).strip();
            if (id.isEmpty()) {
                tui.out.println("Usage: /processes stop ID|all");
            } else if (id.equals("all")) {
                List<String> ids = session.stopProcesses();
                tui.out.println(
                        ids.isEmpty()
                                ? "No background process is running."
                                : "Stopped " + String.join(", ", ids) + ".");
            } else {
                try {
                    session.stopProcess(id);
                    tui.out.println("Stopped " + id + ".");
                } catch (IllegalArgumentException e) {
                    tui.out.println("/processes: " + e.getMessage());
                }
            }
            tui.out.flush();
            return;
        }
        if (!arg.isEmpty()) {
            tui.out.println("Usage: /processes [stop ID|all]");
            tui.out.flush();
            return;
        }
        var list = session.backgroundProcesses();
        if (list.isEmpty()) {
            tui.out.println(
                    "No background processes. The agent starts one with api.tool(NAME, {op, background: true}).");
        } else {
            int width = tui.terminal.getColumns() > 1 ? tui.terminal.getColumns() : 100;
            Table.render(
                            List.of("Id", "Command", "Agent", "Status", "Time"),
                            list.stream()
                                    .map(p -> List.of(
                                            p.id(),
                                            p.summary()
                                                    + (p.process().serves() != 0
                                                                    && p.process()
                                                                            .alive()
                                                            ? " · "
                                                                    + dev.jharness.process.BuildOperations.url(
                                                                            p.process()
                                                                                    .serves())
                                                            : ""),
                                            p.agent(),
                                            p.status()
                                                    + (p.status().equals("exited")
                                                            ? " (" + p.process().exitCode() + ")"
                                                            : ""),
                                            duration(p.process().durationMs())))
                                    .toList(),
                            width,
                            tui.styler.tableColor())
                    .forEach(tui.raw::println);
        }
        tui.out.flush();
    }

    private static String duration(long ms) {
        long s = ms / 1000;
        return s < 60 ? s + "s" : s < 3600 ? s / 60 + "m " + s % 60 + "s" : s / 3600 + "h " + s / 60 % 60 + "m";
    }
    /**
     * {@code /todos [AGENT] [add TEXT | done N | remove N]} (spec 091): shows an agent's todo list, by default the one the
     * user talks to; with an action, changes it and tells the agent.
     */
    void todos(Session session, String arg) {
        String[] w = arg.isEmpty() ? new String[0] : arg.split("\\s+", 2);
        String who = tui.talking == null ? "main" : tui.talking;
        String rest = arg;
        if (w.length > 0 && !Tui.TODO_ACTIONS.contains(w[0])) {
            // Spec 095: a custom agent's name means its subagent, as for /follow.
            who = tui.subagentFor(session, w[0]);
            if (who == null) {
                tui.out.flush();
                return;
            }
            rest = w.length > 1 ? w[1] : "";
        }
        if (!rest.isEmpty()) {
            String[] a = rest.split("\\s+", 2);
            try {
                String what = session.changeTodos(who, a[0], a.length > 1 ? a[1] : null);
                tui.raw.println(tui.styler.step("Changed " + who + "'s todo list: " + what + ". "
                        + (who.equals("main") ? "The agent" : who) + " is told."));
            } catch (IllegalArgumentException e) {
                tui.raw.println(tui.styler.warn(
                        "/todos: " + e.getMessage() + ". Usage: /todos [AGENT] [add TEXT | done N | remove N]"));
                tui.out.flush();
                return;
            }
        }
        String who0 = who;
        if (rest.isEmpty()
                && !who.equals("main")
                && session.subagents().stream().noneMatch(s -> s.name().equals(who0))) {
            tui.raw.println(tui.styler.warn("/todos: no agent " + who
                    + " in this session. Usage: /todos [AGENT] [add TEXT | done N | remove N]"));
            tui.out.flush();
            return;
        }
        List<String[]> items = session.todos(who);
        if (items.isEmpty()) {
            tui.raw.println(tui.styler.dim("No todo list" + (who.equals("main") ? "" : " for " + who) + " yet."));
        }
        int[] n = {1};
        // Spec 195: the numbers dim; the items in the colors a turn's todo list has.
        tui.printer.todoLines(items).forEach(l -> tui.raw.println(tui.styler.dim(String.format("%3d.", n[0]++)) + l));
        tui.out.flush();
    }

    /**
     * {@code /extensions [KIND [NAME]]} (spec 069): each kind as a table (spec 081), the name in yellow, then what didn't load
     * in red; with a name, that one extension in full.
     */
    void extensions(Session session, String arg) {
        String[] a = arg.isEmpty() ? new String[0] : arg.split("\\s+", 2);
        String kind = a.length > 0 ? a[0] : "";
        if (kind.equals("reload") && a.length == 1) {
            extensionsReload(session);
            return;
        }
        if (!kind.isEmpty() && EXTENSION_KINDS.stream().noneMatch(k -> k.name().equals(kind))) {
            tui.out.println(
                    "Usage: /extensions [agents|commands|functions|skills|hooks|plugins|mcp|git] [NAME] | reload");
            return;
        }
        if (a.length > 1) {
            extension(session, kind, a[1].strip());
            return;
        }
        int width = tui.terminal.getColumns() > 1 ? tui.terminal.getColumns() : 100;
        for (ExtensionKind k : EXTENSION_KINDS) {
            if (!kind.isEmpty() && !kind.equals(k.name())) {
                continue;
            }
            Session.Extensions x = session.extensions(k.name());
            // Spec 088: a blank line, then the kind as a heading and how it is used, dim.
            tui.out.println();
            tui.raw.println(tui.styler.heading(k.title()) + tui.styler.dim(" · " + k.use()));
            // Spec 175: what is on disk but not loaded yet, and what picks it up.
            List<dev.jharness.agent.ExtensionChange> notes =
                    Session.RELOADED_KINDS.contains(k.name()) ? session.extensionChanges(k.name()) : List.of();
            if (x.rows().isEmpty() && x.errors().isEmpty() && notes.isEmpty()) {
                tui.raw.println(tui.styler.dim("  " + k.none()));
            }
            if (!x.rows().isEmpty()) {
                Table.render(k.headers(), x.rows(), width, tui.styler.tableColor())
                        .forEach(tui.raw::println);
            }
            x.errors().forEach(e -> tui.raw.println(tui.styler.error(TerminalSafe.escape("  " + e))));
            notes(notes);
        }
        if (kind.isEmpty()) {
            // Spec 175: the start-only kinds without a table of their own.
            List<dev.jharness.agent.ExtensionChange> rest =
                    new java.util.ArrayList<>(session.extensionChanges("tools"));
            rest.addAll(session.extensionChanges("instructions"));
            var st = tui.screen.statusScriptChange(session);
            if (st != null) {
                rest.add(st);
            }
            if (!rest.isEmpty()) {
                tui.out.println();
                tui.raw.println(tui.styler.heading("Changed since start")
                        + tui.styler.dim(" · tools, instruction files and the status line script"));
                notes(rest);
            }
        }
        tui.out.flush();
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
                case "skills" -> "skill";
                case "hooks" -> "hook";
                case "plugins" -> "plugin";
                case "git" -> "git token";
                default -> "MCP server";
            };
            List<String> names = session.extensionNames(kind);
            tui.out.println("No " + singular + " " + TerminalSafe.escape(name) + "."
                    + (names.isEmpty() ? "" : " Known: " + TerminalSafe.escape(String.join(", ", names)) + "."));
            tui.out.flush();
            return;
        }
        String title = TerminalSafe.escape(d.title());
        tui.raw.println(tui.styler.code(title));
        tui.out.println(TerminalSafe.escape(d.description()));
        tui.raw.println(tui.styler.dim(TerminalSafe.escape(d.path())));
        tui.styler.reset();
        for (Session.ExtensionFile f : d.files()) {
            String text =
                    f.text().endsWith("\n") ? f.text().substring(0, f.text().length() - 1) : f.text();
            // A fence longer than any run of backticks in the file, so the file can't end the block early.
            int longest = 2;
            var m = java.util.regex.Pattern.compile("`+").matcher(text);
            while (m.find()) {
                longest = Math.max(longest, m.group().length());
            }
            String fence = "`".repeat(longest + 1);
            tui.out.println();
            tui.out.println(TerminalSafe.escape(f.name()) + ":");
            tui.raw.println(tui.styler.line(fence + f.lang()));
            for (String l : text.split("\n", -1)) {
                tui.raw.println(tui.styler.line(l));
            }
            tui.raw.println(tui.styler.line(fence));
        }
        if (!d.tools().isEmpty()) {
            int width = tui.terminal.getColumns() > 1 ? tui.terminal.getColumns() : 100;
            Table.render(List.of("Tool", "Description"), d.tools(), width, tui.styler.tableColor())
                    .forEach(tui.raw::println);
        }
        tui.out.flush();
    }

    /** {@code /mount [PATH] [--user|--session]} (spec 082): the mounts as a table, or one added now. */
    void mount(Session session, String arg) {
        var store = session.mounts();
        if (arg.isEmpty()) {
            var list = store.list();
            if (list.isEmpty()) {
                tui.out.println(
                        "No read-only mounts. /mount PATH adds one; the agent reads its files by their absolute path.");
            } else {
                int width = tui.terminal.getColumns() > 1 ? tui.terminal.getColumns() : 100;
                Table.render(
                                List.of("Mount", "Saved in"),
                                list.stream()
                                        .map(m -> List.of(
                                                m.path().toString(),
                                                switch (m.scope()) {
                                                    case PROJECT -> ".jharness/settings.json";
                                                    case USER -> "~/.jharness/settings.json";
                                                    case SESSION -> "this session only";
                                                }))
                                        .toList(),
                                width,
                                tui.styler.tableColor())
                        .forEach(tui.raw::println);
            }
            tui.out.flush();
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
            tui.out.println(TerminalSafe.escape(
                    store.add(store.check(path), scope, "user").said()));
            if (scope == dev.jharness.agent.MountStore.Scope.SESSION
                    && store.defaultScope() == scope
                    && !arg.endsWith(" --session")) {
                tui.out.println(
                        store.notSavedWhy() + ", so the mount lasts this session; --user saves it for every project.");
            }
        } catch (IllegalArgumentException e) {
            tui.raw.println(tui.styler.error(TerminalSafe.escape(String.valueOf(e.getMessage()))));
        }
        tui.out.flush();
    }

    void agents(Session session, String name) {
        List<Session.Subagent> all = session.subagents();
        if (name.isEmpty()) {
            if (all.isEmpty()) {
                tui.out.println("No subagents in this session.");
                return;
            }
            String fmt = "%-8s  %-11s  %-6s  %5s  %-12s  %-12s  %-12s  %6s  %s%n";
            tui.out.printf(fmt, "NAME", "STATUS", "OPEN", "STEPS", "MODE", "AGENT", "MODEL", "TIME", "TASK");
            for (Session.Subagent a : all) {
                String task = a.task().strip().replaceAll("\\s+", " ");
                tui.out.printf(
                        fmt,
                        a.name(),
                        a.status() + (a.background() ? "" : "*"),
                        openLabel(a),
                        a.steps(),
                        a.mode(),
                        LogFormat.cut(a.customAgent(), 12),
                        LogFormat.cut(a.model(), 12),
                        (a.durationMs() / 1000) + "s",
                        LogFormat.cut(task, 60));
            }
            tui.out.println(
                    "* ran in the foreground. /agents NAME shows one's events, /follow NAME watches one live, /stop NAME stops one,"
                            + " /close NAME closes an idle one.");
            return;
        }
        if (all.stream().noneMatch(a -> a.name().equals(name))) {
            tui.out.println("No subagent " + name + " in this session."
                    + (all.isEmpty()
                            ? ""
                            : " Subagents: "
                                    + String.join(
                                            ", ",
                                            all.stream()
                                                    .map(Session.Subagent::name)
                                                    .toList()) + "."));
            return;
        }
        List<com.fasterxml.jackson.databind.JsonNode> mine = new java.util.ArrayList<>();
        try {
            for (LogCommand.Line l : LogCommand.read(tui.logPath)) {
                if (l.event() != null && l.event().path("agent").asText().equals(name)) {
                    mine.add(l.event());
                }
            }
        } catch (IOException ex) {
            tui.raw.println(tui.styler.error("cannot read " + tui.logPath + ": " + ex.getMessage()));
            return;
        }
        // Spec 072: colored; each part is escaped by LogFormat, so the line goes out raw.
        LogFormat f = new LogFormat(java.time.ZoneId.systemDefault(), false).colored(tui.styler.color());
        int from = Math.max(0, mine.size() - 20);
        tui.out.println("Last " + (mine.size() - from) + " of " + mine.size() + " events of " + name
                + " (jharness log --agent " + name + " shows all):");
        for (var ev : mine.subList(from, mine.size())) {
            tui.raw.println(f.line(ev));
        }
    }
    /**
     * {@code /copy}, {@code /copy N}, {@code /copy code} (spec 068): puts the text on the clipboard with OSC 52, which the
     * terminal handles, so it reaches the user's own clipboard over SSH too.
     */
    void copy(String arg) {
        String text;
        String what;
        List<Styler.Block> kept = tui.styler.blocks();
        if (arg.isEmpty()) {
            text = tui.lastReply;
            what = "the last reply";
            if (text == null) {
                tui.out.println("No reply to copy yet.");
                return;
            }
        } else if (arg.equals("code")) {
            if (kept.isEmpty()) {
                tui.out.println("No code block to copy yet.");
                return;
            }
            Styler.Block b = kept.getLast();
            text = b.text();
            what = "code " + b.number();
        } else if (arg.matches("\\d{1,9}")) {
            int n = Integer.parseInt(arg);
            Styler.Block b =
                    kept.stream().filter(x -> x.number() == n).findFirst().orElse(null);
            if (b == null) {
                tui.out.println(
                        kept.isEmpty() || n > kept.getLast().number()
                                ? "There is no code block " + n + "."
                                : "Code block " + n + " is gone: /copy keeps the last " + Styler.KEPT_BLOCKS
                                        + " blocks.");
                return;
            }
            text = b.text();
            what = "code " + n;
        } else {
            tui.out.println("Usage: /copy [N|code]");
            return;
        }
        byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
        if (bytes.length > Tui.COPY_MAX_BYTES) {
            tui.out.println(
                    String.format("Too long to copy: %,d bytes; the most is %,d.", bytes.length, Tui.COPY_MAX_BYTES));
            return;
        }
        tui.out.flush();
        tui.direct.print("\u001b]52;c;" + java.util.Base64.getEncoder().encodeToString(bytes) + "\u0007");
        tui.direct.flush();
        long lines = text.isEmpty() ? 0 : text.chars().filter(c -> c == '\n').count() + (text.endsWith("\n") ? 0 : 1);
        tui.raw.println(tui.styler.dim("▸ copied " + what + " (" + lines + (lines == 1 ? " line)" : " lines)")));
        tui.out.flush();
    }

    /** Spec 148: {@code idle} for a finished subagent that is still open, {@code closed} once closed, empty while it runs. */
    static String openLabel(Session.Subagent a) {
        if (a.status().equals("running") || a.status().equals("waiting")) {
            return "";
        }
        return a.open() ? "idle" : "closed";
    }

    /** Spec 148: {@code /close NAME} and {@code /close idle}: closes idle subagents, freeing their sandboxes. */
    void close(Session session, String name) {
        List<String> idle = session.subagents().stream()
                .filter(a -> openLabel(a).equals("idle"))
                .map(Session.Subagent::name)
                .toList();
        if (name.isEmpty()) {
            tui.raw.println(tui.styler.warn(
                    "Usage: /close NAME|idle. Idle: " + (idle.isEmpty() ? "none" : String.join(", ", idle))));
        } else if (name.equals("idle")) {
            List<String> closed = session.closeIdleSubagents("/close idle");
            tui.raw.println(
                    closed.isEmpty()
                            ? tui.styler.dim("No idle subagents to close.")
                            : tui.styler.step("Closed " + String.join(", ", closed) + "."));
        } else {
            try {
                String said = TerminalSafe.escape(session.closeSubagent(name, "/close"));
                tui.raw.println(said.startsWith("Closed ") ? tui.styler.step(said) : tui.styler.warn(said));
            } catch (IllegalArgumentException e) {
                tui.raw.println(tui.styler.error(TerminalSafe.escape(String.valueOf(e.getMessage())) + "."));
            }
        }
    }

    /** {@code /stop NAME} and {@code /stop all} (spec 027 AC-08). */
    void stop(Session session, String name) {
        if (name.isEmpty()) {
            tui.raw.println(tui.styler.warn("Usage: /stop NAME|all. Running: "
                    + (session.runningSubagents().isEmpty() ? "none" : String.join(", ", session.runningSubagents()))));
        } else if (name.equals("all")) {
            List<String> stopped = session.stopSubagents();
            tui.raw.println(
                    stopped.isEmpty()
                            ? tui.styler.dim("No subagents are running.")
                            : tui.styler.step("Stopped " + String.join(", ", stopped) + "."));
        } else if (session.stopSubagent(name)) {
            tui.raw.println(tui.styler.step("Stopped " + name + "."));
        } else {
            tui.raw.println(tui.styler.warn(name + " isn't running. Running: "
                    + (session.runningSubagents().isEmpty() ? "none" : String.join(", ", session.runningSubagents()))));
        }
    }
}
