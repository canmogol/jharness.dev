package dev.jharness.cli;

import dev.jharness.agent.Session;
import dev.jharness.config.ModelProfile;
import dev.jharness.config.UiSettings;
import java.io.IOException;
import java.util.List;
import java.util.Map;

/** Part of {@link Tui} (spec 105). */
final class CommandRouter {

    private final Tui tui;

    CommandRouter(Tui tui) {
        this.tui = tui;
    }

    static String modelName(Session s) {
        return s.profile() != null ? s.profile() : s.loop().provider().provider();
    }

    /** One {@code /model} row; spec 205: a Claude profile with the cache on shows its TTL ({@code prompt cache 1h}). */
    static String profileLine(String name, ModelProfile p, boolean current) {
        return (current ? "* " : "  ") + name + "  " + p.provider() + "  " + p.model()
                + (p.cacheTtl() != null ? "  prompt cache " + p.cacheTtl() : "")
                + (p.logBodies() ? "  bodies logged" : "");
    }

    /** Spec 205: the banner's note on the prompt cache, or empty when requests mark none. */
    static String cacheNote(String ttl) {
        return ttl != null ? " (prompt cache " + ttl + ")" : "";
    }

    /** @return false to quit */
    boolean command(Session session, String line) {
        String[] parts = line.split("\\s+", 2);
        parts[0] = Tui.ALIASES.getOrDefault(parts[0], parts[0]);
        String arg0 = parts.length > 1 ? parts[1].strip() : "";
        // Spec 141: a foreground subagent runs inside the main turn, so /follow of it doesn't wait for that turn.
        boolean followsForeground = parts[0].equals("/follow")
                && Talking.foregroundRunning(
                        session,
                        arg0.isEmpty()
                                ? (Talking.running(session).size() == 1
                                        ? Talking.running(session).getFirst()
                                        : "")
                                : Completion.subagentFor(session.subagents(), arg0, said -> {}));
        if (!followsForeground && tui.waitsForTurn(parts[0], arg0)) {
            tui.out.flush();
            return true;
        }
        switch (parts[0]) {
            case "/exit" -> {
                return false;
            }
            case "/help" -> {
                // Spec 195: titles in the heading color, each row's command or key in the code color.
                Styler st = tui.styler;
                tui.raw.print(CommandStyle.help(st, tui.help()));
                List<String> c = session.commands().describe();
                if (!c.isEmpty()) {
                    tui.raw.println(st.heading("Your commands:"));
                    c.forEach(l -> tui.raw.println(CommandStyle.helpLine(st, l)));
                }
                var agents = session.customAgents();
                if (!agents.isEmpty()) {
                    tui.raw.println(st.heading("Your agents (/a-NAME TASK starts one in the background):"));
                    agents.forEach((name, desc) -> tui.raw.println(
                            CommandStyle.helpLine(st, String.format("  %-15s %s", "/a-" + name, desc))));
                }
                var skills = session.skills() == null
                        ? java.util.Map.<String, dev.jharness.agent.SkillLibrary.Skill>of()
                        : session.skills().skills();
                if (!skills.isEmpty()) {
                    tui.raw.println(st.heading("Your skills (/s-NAME [ARGS] asks the agent to use one):"));
                    skills.values()
                            .forEach(k -> tui.raw.println(CommandStyle.helpLine(
                                    st, String.format("  %-15s %s", "/s-" + k.name(), k.description()))));
                }
            }
            case "/context" -> {
                var c = session.loop().context();
                Styler st = tui.styler;
                // Spec 195: a nearly full context's count in the warning color.
                tui.raw.println(CommandStyle.context(st, c));
                if (c.compactedThrough() > 0) {
                    tui.raw.println(st.dim("Turns up to " + c.compactedThrough() + " are kept as a summary."));
                }
                tui.raw.println(
                        CommandStyle.labeled(st, TerminalSafe.escape(instructionsInfo(session.instructions()))));
                tui.raw.println(CommandStyle.labeled(
                        st, TerminalSafe.escape(folderInstructionsInfo(session.folderInstructions(), "main"))));
                if (tui.talking != null) {
                    tui.raw.println(CommandStyle.labeled(
                            st,
                            TerminalSafe.escape(folderInstructionsInfo(session.folderInstructions(), tui.talking))));
                }
            }
            case "/clear" -> {
                int n = session.clear();
                tui.raw.println(
                        n == 0
                                ? tui.styler.dim("The conversation is already empty.")
                                : tui.styler.step(
                                        "Cleared " + n + (n == 1 ? " message" : " messages")
                                                + " from the conversation; the model starts fresh. Your files are"
                                                + " unchanged, the session log keeps everything (jharness log), and /undo and /rewind stop here."));
                if (tui.talking != null) {
                    tui.raw.println(tui.styler.dim(
                            "That was the main agent's conversation; " + tui.talking + " keeps its own."));
                }
            }
            case "/compact" -> {
                if (!tui.commands.busy(session, "/compact")) {
                    tui.compact(session);
                }
            }
            case "/diff" -> {
                String d = session.loop().lastTurnDiff();
                // Spec 195: colored as a turn's diffs are.
                String note = session.loop().lastTurnNote(d);
                tui.raw.print(d.isEmpty() ? "" : tui.styler.diff(d));
                if (!note.isEmpty()) {
                    tui.raw.println(tui.styler.dim(tui.wrap(note)));
                }
            }
            case "/undo" -> {
                if (!tui.commands.busy(session, "/undo")) {
                    try {
                        tui.raw.println(
                                CommandStyle.restore(tui.styler, session.loop().undo(line.contains("--force"))));
                    } catch (IllegalStateException e) {
                        tui.raw.println(tui.styler.error(TerminalSafe.escape(String.valueOf(e.getMessage()))));
                    }
                }
            }
            case "/rewind" -> {
                String[] a = line.split("\\s+");
                if (tui.commands.busy(session, "/rewind")) {
                    break;
                }
                if (a.length < 2 || !a[1].matches("[0-9]+")) {
                    tui.raw.println(tui.styler.warn("Usage: /rewind N [--force]. Turns: "
                            + session.loop().turns()));
                } else {
                    try {
                        tui.raw.println(CommandStyle.restore(
                                tui.styler, session.loop().rewind(Integer.parseInt(a[1]), line.contains("--force"))));
                    } catch (IllegalArgumentException | IllegalStateException e) {
                        tui.raw.println(tui.styler.error(TerminalSafe.escape(String.valueOf(e.getMessage()))));
                    }
                }
            }
            case "/mount" -> tui.commands.mount(session, parts.length > 1 ? parts[1].strip() : "");
            case "/unmount" -> {
                if (parts.length < 2 || parts[1].isBlank()) {
                    tui.out.println("Usage: /unmount PATH");
                } else {
                    try {
                        tui.out.println(TerminalSafe.escape(session.mounts().remove(parts[1].strip(), "user")));
                    } catch (IllegalArgumentException | IOException e) {
                        tui.raw.println(tui.styler.error(TerminalSafe.escape(String.valueOf(e.getMessage()))));
                    }
                }
            }
            case "/model" -> {
                if (parts.length == 1) {
                    if (session.models().all().isEmpty()) {
                        tui.raw.println(tui.styler.dim("No model profiles in settings.json."));
                    }
                    for (Map.Entry<String, ModelProfile> e :
                            session.models().all().entrySet()) {
                        boolean current = e.getKey().equals(session.profile());
                        tui.raw.println(CommandStyle.profile(
                                tui.styler, profileLine(e.getKey(), e.getValue(), current), current));
                    }
                } else {
                    // Spec 171: during a retry wait it switches at once; during another part of a turn it is queued.
                    String said = tui.modelDuringTurn(session, parts[1].strip());
                    boolean switched = said.startsWith("Model: ") || said.startsWith("Switched to ");
                    // Spec 195: switched in the step color, queued for the turn's end dim, refused in the error color.
                    tui.raw.println(
                            switched
                                    ? tui.styler.step(said)
                                    : said.startsWith("/model ") ? tui.styler.dim(said) : tui.styler.error(said));
                    if (switched) {
                        if (session.bodyLogPath() != null) {
                            // Spec 206: the new profile logs bodies.
                            tui.raw.println(tui.styler.dim(TerminalSafe.escape(Tui.bodiesLine(session.bodyLogPath()))));
                        }
                        tui.contextLine(session);
                    }
                }
            }
            case "/extensions" -> tui.commands.extensions(session, parts.length > 1 ? parts[1].strip() : "");
            case "/hook-from-rule" -> tui.commands.hookFromRule(session, parts.length > 1 ? parts[1].strip() : "");
            case "/mode" -> tui.commands.mode(session, parts.length > 1 ? parts[1].strip() : "");
            case "/agents", "/stop", "/follow", "/switch", "/answer", "/close" -> {
                // Spec 072: a custom agent's name stands for the subagent running as it, such as /follow jack.
                String who = tui.subagentFor(session, parts.length > 1 ? parts[1].strip() : "");
                if (who != null) {
                    switch (parts[0]) {
                        case "/agents" -> tui.commands.agents(session, who);
                        case "/stop" -> tui.commands.stop(session, who);
                        case "/close" -> tui.commands.close(session, who);
                        case "/follow" -> tui.talk.follow(session, who);
                        case "/switch" -> tui.talk.switchTo(session, who);
                        default -> tui.talk.answer(session, who);
                    }
                }
            }
            case "/network" -> tui.commands.network(session, parts.length > 1 ? parts[1].strip() : "");
            case "/plugins" -> tui.commands.plugins(session, parts.length > 1 ? parts[1].strip() : "");
            case "/todos" -> tui.commands.todos(session, parts.length > 1 ? parts[1].strip() : "");
            case "/processes" -> tui.commands.processes(session, parts.length > 1 ? parts[1].strip() : "");
            case "/copy" -> tui.commands.copy(parts.length > 1 ? parts[1].strip() : "");
            case "/thinking" -> {
                tui.showThinking = !tui.showThinking;
                tui.raw.println(CommandStyle.field(tui.styler, "Thinking:", tui.showThinking ? "shown" : "hidden", ""));
            }
            case "/events" -> {
                // Spec 176 (D-212): the browser's Events select offers the same four.
                if (parts.length == 1) {
                    tui.raw.println(CommandStyle.field(
                            tui.styler,
                            "Events:",
                            tui.events,
                            " (" + String.join(", ", UiSettings.EVENT_LEVELS) + "). Session log: "
                                    + session.logPath()));
                } else if (UiSettings.EVENT_LEVELS.contains(parts[1].strip())) {
                    tui.events(parts[1].strip());
                    tui.raw.println(CommandStyle.field(
                            tui.styler,
                            "Events:",
                            tui.events,
                            switch (tui.events) {
                                case "none" -> " (replies and questions: no code blocks the agent runs, no steps)";
                                case "details" -> " (steps, and each api call, permission decision and process)";
                                case "all" -> " (every event)";
                                default -> "";
                            }));
                } else {
                    tui.raw.println(
                            tui.styler.warn("Usage: /events [" + String.join("|", UiSettings.EVENT_LEVELS) + "]"));
                }
            }
            case "/theme" -> tui.commands.theme(session, parts.length > 1 ? parts[1].strip() : "");
            case "/view" -> view(session);
            case "/usage" -> tui.commands.usage(session);
            case "/reviewer" -> tui.commands.reviewer(session);
            case "/checks" -> tui.commands.checks(session, parts.length > 1 ? parts[1].strip() : "");
            case "/lsp" -> tui.commands.lsp(session, parts.length > 1 ? parts[1].strip() : "");
            default -> {
                if (parts[0].startsWith("/a-")) {
                    startAgent(session, parts[0].substring(3), parts.length > 1 ? parts[1].strip() : "");
                } else if (parts[0].startsWith("/s-")
                        && session.skills() != null
                        && session.skills().skills().containsKey(parts[0].substring(3))) {
                    // Spec 122: a prompt that tells the agent to use the skill, with what was typed after it.
                    String prompt =
                            session.skills().invoke(parts[0].substring(3), parts.length > 1 ? parts[1].strip() : "");
                    tui.raw.println(tui.styler.dim(parts[0] + " → " + Tui.cut(prompt.replace('\n', ' '), 100)));
                    tui.out.flush();
                    tui.send(session, prompt);
                } else if (!parts[0].startsWith("/c-")
                        || !custom(session, parts[0].substring(3), parts.length > 1 ? parts[1].strip() : "")) {
                    tui.out.println("Unknown command " + parts[0] + ". Type /help for the commands.");
                }
            }
        }
        tui.out.flush();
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
            tui.raw.println(tui.styler.error(String.valueOf(e.getMessage())));
            return true;
        }
        if (x.print() != null) {
            tui.out.println(x.print());
        } else if (x.prompt() != null && !x.prompt().isBlank()) {
            tui.raw.println(tui.styler.dim("/c-" + name + " → "
                    + (x.prompt().length() > 100
                            ? x.prompt().substring(0, 100).replace('\n', ' ') + "…"
                            : x.prompt().replace('\n', ' '))));
            tui.out.flush();
            tui.send(session, x.prompt());
        }
        return true;
    }

    /** Spec 072: a user-started subagent's reply, styled as a reply; it was never given to the main agent. */
    String userReply(String name) {
        Session s = Completion.current;
        String reply = s == null ? null : s.subagentReply(name);
        if (reply == null || reply.isBlank()) {
            return tui.styler.dim("(no reply)");
        }
        // Its own styler: the main reply may be inside a code block right now.
        Styler st = new Styler(tui.styler.color(), tui.styler.truecolor()).unnumbered();
        st.theme(tui.styler.theme());
        st.width(() -> tui.terminal.getColumns() > 1 ? tui.terminal.getColumns() : 80);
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
    final java.util.Set<String> userStarted = java.util.concurrent.ConcurrentHashMap.newKeySet();

    /** {@code /a-NAME TASK} (spec 072): starts a custom agent as a background subagent; its reply is shown here when it ends. */
    private void startAgent(Session session, String agent, String task) {
        if (task.isEmpty()) {
            tui.out.println("Usage: /a-" + agent + " TASK, such as /a-" + agent + " review the changes in src/");
            return;
        }
        try {
            String name = session.startAgent(agent, task);
            tui.out.println("/follow " + agent + " watches it, /switch " + agent + " talks to it, /stop " + agent
                    + " stops it (or use " + name + "); its reply shows here.");
        } catch (Exception e) {
            tui.raw.println(tui.styler.error(TerminalSafe.escape("▸ " + e.getMessage())));
        }
    }

    /** The browser view of this session (spec 048), started on the first {@code /view}. */
    dev.jharness.web.SessionViewer viewer;

    private void view(Session session) {
        var web = session.settings().web();
        if (viewer == null) {
            // Spec 100: a fixed port keeps a tailscale serve mapping valid across runs; host names let other devices
            // in.
            dev.jharness.web.SessionViewer.Remote remote = web.remote()
                    ? new dev.jharness.web.SessionViewer.Remote(web.hosts(), web.pathFor(folderName(session)))
                    : null;
            try {
                viewer = dev.jharness.web.SessionViewer.start(
                        LiveFeed.of(session), web.port(), tui.live ? new BrowserControl(tui, session) : null, remote);
            } catch (java.net.BindException e) {
                tui.raw.println(tui.styler.error("Can't start the viewer: port " + web.port()
                        + " (web.port) is in use, maybe by another jharness."
                        + " Give each project its own web.port in its .jharness/settings.json."));
                return;
            } catch (IOException | RuntimeException e) {
                tui.raw.println(tui.styler.error(
                        "Can't start the viewer: " + TerminalSafe.escape(String.valueOf(e.getMessage()))));
                return;
            }
        }
        // Spec 097: two links. The first only watches, so it can be shared; the second can also send messages, answer
        // questions, stop a turn and switch the mode.
        tui.out.println("Watch:   " + viewer.url());
        if (viewer.controlUrl() == null) {
            tui.out.println("Read-only, on this machine only; it stops when you quit.");
            return;
        }
        tui.out.println("Control: " + viewer.controlUrl());
        if (viewer.remote() == null) {
            tui.out.println(
                    "On this machine only; it stops when you quit. Anyone with the control link can approve what the agent does.");
            return;
        }
        // Spec 100: the same through Tailscale Serve, and a one-time code a phone scans to pair.
        var remote = viewer.remote();
        tui.out.println("Remote watch:   " + viewer.remoteUrl());
        tui.out.println("Remote control: " + viewer.remoteControlUrl());
        String code = viewer.newPairingCode();
        String pair = viewer.pairUrl(code);
        tui.out.println("Pair a phone or another computer (once, within 10 minutes; /view makes a new code): " + pair);
        tui.out.flush();
        // Its own colours, so it scans on a dark theme too; raw, as the escape codes are ours.
        tui.raw.print(dev.jharness.web.QrCode.of(pair).terminal(2, tui.styler.color()));
        tui.raw.flush();
        tui.out.println("Tailscale serves it once you run, on this machine:");
        tui.out.println("  tailscale serve --bg --set-path " + remote.path() + " http://127.0.0.1:" + viewer.port());
        if (web.port() == 0) {
            tui.out.println(
                    "The port changes each run: set web.port in .jharness/settings.json so that mapping keeps working.");
        }
        tui.out.println(
                "Only your tailnet reaches it, and it stops when you quit. Anyone with the control link or a paired browser can approve"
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
    volatile Thread webAnswerThread;

    /** Ends the terminal's read of the question asked on {@code t}, so it takes the browser's answer. */
    void wakeAsking(Thread t) {
        webAnswerThread = t;
        for (int i = 0; i < 200; i++) {
            if (tui.reader.isReading()) {
                try {
                    tui.reader.callWidget("jharness-web-answer");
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

    /** Spec 204: where automatic compaction starts and why, for {@code /context}. */
    static String compactsAt(dev.jharness.agent.AgentLoop.ContextUsage c) {
        return "priceTier".equals(c.reason())
                ? String.format("compacts at about %,d (below the %,d-token price tier)", c.threshold(), c.priceTier())
                : String.format(
                        "compacts at about %,d (%d%% of the window)", c.threshold(), Math.round(c.compactAt() * 100));
    }

    /** Spec 144: {@code /context}'s line on the instruction files, such as {@code Instructions: AGENTS.md, JHARNESS.md (missing: CLAUDE.md)}. */
    static String instructionsInfo(dev.jharness.agent.InstructionFiles.Loaded l) {
        StringBuilder b =
                new StringBuilder("Instructions: ").append(l.files().isEmpty() ? "none" : String.join(", ", l.names()));
        if (!l.missing().isEmpty()) {
            b.append(" (missing: ").append(String.join(", ", l.missing())).append(')');
        }
        if (!l.refused().isEmpty()) {
            b.append(" (not read: ")
                    .append(String.join(
                            ", ",
                            l.refused().stream()
                                    .map(dev.jharness.agent.InstructionFiles.Refused::path)
                                    .toList()))
                    .append(')');
        }
        return b.toString();
    }

    /**
     * Spec 165: {@code /context}'s line on one agent's folder instruction files, such as {@code Folder instructions (main):
     * web/AGENTS.md, api/AGENTS.md · 3,120 of 65,536 chars}, with the rule when none are loaded yet.
     */
    static String folderInstructionsInfo(dev.jharness.agent.FolderInstructions f, String agent) {
        if (!f.enabled()) {
            return "Folder instructions: off (\"folderInstructions\": false)";
        }
        var l = f.loaded(agent);
        if (l.isEmpty()) {
            return "Folder instructions (" + agent
                    + "): none yet; a subfolder's AGENTS.md and JHARNESS.md (the bare names in"
                    + " \"instructions\") load once when the agent first works in it";
        }
        return "Folder instructions (" + agent + "): "
                + String.join(
                        ", ",
                        l.stream()
                                .map(dev.jharness.agent.FolderInstructions.Loaded::path)
                                .toList())
                + String.format(
                        " · %,d of %,d chars", f.used(agent), dev.jharness.agent.FolderInstructions.TOTAL_CHARS);
    }
}
