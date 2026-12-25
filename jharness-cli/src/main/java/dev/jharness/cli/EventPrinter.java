package dev.jharness.cli;

import dev.jharness.events.Event;
import dev.jharness.events.EventLevel;
import java.util.List;

/** Part of {@link Tui} (spec 105). */
final class EventPrinter {

    /** Spec 186: the name of each agent's running foreground process, for its completed line. */
    private final java.util.Map<String, String> started = new java.util.HashMap<>();
    /** Spec 204: whether the session's one notice for a request past a price tier was printed. */
    private boolean tierNoticed;

    /**
     * Spec 186: a foreground run's name for its line: the program, and for git its command after the {@code -c} settings
     * JHarness adds ({@code git status}, {@code git config}).
     */
    static String processName(String executable, com.fasterxml.jackson.databind.JsonNode args) {
        String exe = executable.substring(Math.max(executable.lastIndexOf('/'), executable.lastIndexOf('\\')) + 1);
        if (!exe.equals("git")) {
            return executable;
        }
        for (int i = 0; i < args.size(); i++) {
            String a = args.get(i).asText();
            if (a.equals("-c") || a.equals("-C")) {
                i++;
            } else if (!a.startsWith("-")) {
                return "git " + a;
            }
        }
        return executable;
    }

    /** Spec 186: the error text of a step that was stopped (Esc), the engine's and the isolate's. */
    static final java.util.Set<String> STOPPED_WORDS =
            java.util.Set.of("Context execution was cancelled.", "interrupted");

    private final Tui tui;

    EventPrinter(Tui tui) {
        this.tui = tui;
    }

    static List<String> texts(com.fasterxml.jackson.databind.JsonNode a) {
        List<String> l = new java.util.ArrayList<>();
        if (a != null) {
            a.forEach(x -> l.add(x.asText()));
        }
        return l;
    }

    /** Spec 193 (review R3): the {@code secrets.short} line, names only. */
    static String shortSecrets(com.fasterxml.jackson.databind.JsonNode body) {
        return "secrets too short to hide in output (under "
                + body.path("minLength").asInt() + " characters): " + String.join(", ", texts(body.path("names")))
                + "; use longer ones";
    }

    /** Spec 123 (release test F-10): {@code 1 line}, {@code 2 lines}. */
    static String count(int n, String noun) {
        return n + " " + noun + (n == 1 ? "" : "s");
    }

    /** Spec 176 (D-212): whether the terminal at {@code choice} shows {@code e}: only by the level the host stamped on it. */
    static boolean shown(String choice, Event e) {
        return EventLevel.shows(choice, e.level());
    }

    /** Called only by {@link Tui#onEvent}, which holds the Tui's lock, as before the split. */
    void onEvent(Event e) {
        StatusLine sl = tui.screen.statusLine;
        if (sl != null) {
            sl.onEvent(e);
        }
        WaitingLine wl = tui.screen.waiting;
        if (wl != null) {
            // Spec 110: the frame thread draws the change within one frame.
            var _ = wl.onEvent(e);
        }
        PluginRows pr = tui.screen.plugins;
        if (pr != null && pr.onEvent(e) && sl != null) {
            sl.request();
        }
        if (e.agent().startsWith("plugin-")) {
            // Spec 128: a plugin's own steps stay out of the conversation (/plugins and the browser's pane show them);
            // only its questions, failures, turn-offs and limits are printed.
            pluginEvent(e);
            return;
        }
        if (e.type().equals("extensions.reloaded")) {
            // Spec 175: the part of /extensions reload that ran on its own thread, or after the turn.
            above(reloadedLines(e.body()));
            return;
        }
        if (e.agent().equals("dictation")) {
            // Spec 111: dictation says what it does in the status area and its own notices; its whisper-cli run isn't a
            // step.
            // Spec 176: at all, its events are lines too, as in the browser.
            aboveOrHere(tui.events.equals("all") && !streamed(e) ? shownEventLine(e) : null);
            return;
        }
        // The subagent being followed is shown like the main loop: its reply streams, then its steps (spec 030). Spec
        // 141: the
        // main view shows only main's own output, as the browser's "main" filter does; a subagent there gets a start
        // line and
        // what the user must act on. Spec 176: /follow all shows every agent so, each subagent's reply a tagged line at
        // a time.
        boolean all = FollowAll.ALL.equals(tui.following);
        boolean sub = !e.agent().equals("main");
        boolean followed = all || e.agent().equals(tui.following);
        if (sub
                && e.type().equals("subagent.started")
                && e.body().path("background").asBoolean(false)) {
            // Which background subagents run, and which the user started (their end and reply show on main): kept
            // whichever
            // view shows the start (spec 176: /follow all shows it on the followed path).
            tui.background.add(e.agent());
            if (e.body().path("by").asText().equals("user")) {
                tui.router.userStarted.add(e.agent());
            }
        }
        if (followed && sub && e.type().equals("subagent.completed")) {
            // Its reply showed here as it streamed.
            tui.background.remove(e.agent());
            tui.router.userStarted.remove(e.agent());
        }
        if (!followed && sub) {
            subagentOnMain(e);
            return;
        }
        boolean tagged = all && sub;
        // Main's reply streams from its turn; a followed subagent's from here.
        if (followed && sub && e.type().equals("model.delta")) {
            if (tagged) {
                tui.followAll.stream(e.agent(), e.body().get("text").asText());
                return;
            }
            tui.closeThinking();
            tui.stream(e.body().get("text").asText());
            return;
        }
        if (e.type().equals("model.thinking_delta")) {
            if (tagged) {
                // Spec 176: thinking streams for main only; /follow NAME shows a subagent's.
                return;
            }
            if (tui.showThinking) {
                if (!tui.thinkingOpen) {
                    tui.out.println();
                    tui.thinkingOpen = true;
                    tui.replying = Thread.currentThread();
                }
                tui.raw.print(tui.styler.thinking(e.body().get("text").asText()));
                tui.out.flush();
            }
            return;
        }
        // An event from another thread than the reply's (a command typed meanwhile, the browser) is no part of the
        // reply: it
        // prints on its own line, and the reply's unfinished line waits for its end.
        boolean beside = tui.besideReply();
        if (!beside) {
            tui.closeThinking();
        }
        if (e.type().equals("model.delta")) {
            return;
        }
        // Spec 176: a tagged subagent's partial line ends here; main's stays where it is.
        boolean flushed = tagged ? tui.followAll.flush(e.agent()) : !beside && tui.flushPending();
        if (tagged && e.type().equals("model.completed")) {
            tui.followAll.replyEnded(e.agent());
        }
        if (e.type().equals("process.started") && !e.body().path("background").asBoolean(false)) {
            // Spec 186: what the run's completed line names, as its own event doesn't say ("git status", "git config").
            started.put(
                    e.agent(),
                    processName(e.body().path("executable").asText(), e.body().path("args")));
        }
        String tier = tierNotice(e);
        if (tier != null && !tierNoticed) {
            // Spec 204 (D-233): once a session, at every event level.
            tierNoticed = true;
            tui.endOpenLine();
            tui.raw.println(tui.styler.dim(tier));
        }
        // Spec 176 (D-212): the host's level decides; the terminal doesn't classify events.
        if (!shown(tui.events, e)) {
            tui.out.flush();
            return;
        }
        if (beside) {
            tui.endOpenLine();
        } else if (!tui.events.equals("none")) {
            // Step lines start on a line of their own, as they did before spec 113.
            tui.lineOpen = false;
        }
        // A subagent's lines say whose they are (spec 026), by its custom agent's name when it has one (spec 152).
        String who = sub ? FollowAll.tag(e.agent()) + " " : "";
        switch (e.type()) {
            case "subagent.started" -> {
                String task = e.body().get("task").asText().strip().replaceAll("\\s+", " ");
                String agent = e.body().get("customAgent").asText();
                tui.out.println();
                tui.raw.println(tui.styler.step("▸ " + who + "started" + (agent.equals("default") ? "" : " as " + agent)
                        + ": " + (task.length() > 100 ? task.substring(0, 100) + "…" : task)));
            }
            case "subagent.continued" -> {
                String msg = e.body().get("message").asText().strip().replaceAll("\\s+", " ");
                tui.out.println();
                tui.raw.println(tui.styler.step(TerminalSafe.escape(
                        "▸ " + who + "continued: " + (msg.length() > 100 ? msg.substring(0, 100) + "…" : msg))));
            }
            case "subagent.completed" -> {
                if (flushed) {
                    tui.out.println();
                }
                String stop = e.body().get("stopReason").asText();
                String text = "▸ " + who + stop + " after "
                        + count(e.body().get("steps").asInt(), "step");
                tui.raw.println(stop.equals("done") ? tui.styler.step(text) : tui.styler.error(text));
            }
            case "subagent.closed" -> {
                // Spec 176: in a followed view; the main view keeps a close quiet (spec 148).
                String by = e.body().path("by").asText();
                String reason = e.body().path("reason").asText("");
                tui.raw.println(tui.styler.dim(TerminalSafe.escape("▸ " + who + "closed by "
                        + (by.equals("user") ? "you" : by.equals("agent") ? "the agent" : "JHarness")
                        + (reason.isEmpty() ? "" : " (" + cutLine(reason, 100) + ")"))));
            }
            case "api.call" -> {
                // Spec 176: details. Each api call, its summary and a status other than ok.
                String status = e.body().path("status").asText("ok");
                String text = "▸ " + who + "api " + e.body().path("api").asText()
                        + (e.body().hasNonNull("summary")
                                ? ": " + cutLine(e.body().path("summary").asText(), 200)
                                : "") + (status.equals("ok") ? "" : " (" + status + ")");
                tui.raw.println(
                        status.equals("ok")
                                ? tui.styler.dim(TerminalSafe.escape(text))
                                : tui.styler.error(TerminalSafe.escape(text)));
            }
            case "permission.decided" -> {
                boolean allowed = e.body().path("allowed").asBoolean();
                String reason = e.body().path("reason").asText("");
                String text = "▸ " + who + (allowed ? "allowed: " : "denied: ")
                        + cutLine(
                                e.body()
                                        .path("summary")
                                        .asText(e.body().path("api").asText()),
                                200) + (reason.isEmpty() ? "" : " (" + cutLine(reason, 100) + ")");
                tui.raw.println(
                        allowed
                                ? tui.styler.dim(TerminalSafe.escape(text))
                                : tui.styler.error(TerminalSafe.escape(text)));
            }
            case "subagent.waiting", "subagent.wait_ended" -> {
                String text = waitingLine(e, who);
                if (text != null) {
                    tui.raw.println(text);
                }
            }
            case "question.waiting" -> {
                // Spec 067: on the main chat the question shows at once; the notice is for when the prompt talks to a
                // subagent.
                if (tui.talking != null && tui.screen.status == null) {
                    tui.raw.println(tui.styler.error(TerminalSafe.escape("▸ the main agent is waiting for you: "
                            + e.body().get("summary").asText() + " (/answer main to answer; Esc stops the turn)")));
                }
            }
            case "question.wait_ended" -> {
                if (e.body().get("outcome").asText().equals("stopped")) {
                    tui.raw.println(tui.styler.error("▸ that question was denied"));
                }
            }
            case "loop.nudged" -> {
                // The reply's code didn't run; the model is asked up to twice in a row to send it in a js block.
                tui.out.println();
                tui.raw.println(tui.styler.dim(TerminalSafe.escape("▸ " + who + "that code didn't run ("
                        + e.body().path("reason").asText() + "); asking "
                        + (e.body().path("attempt").asInt(1) > 1 ? "again " : "") + "for it in a js block")));
            }
            case "loop.code" -> {
                tui.out.println();
                int lines = e.body().get("lines").asInt();
                // The reply streamed as text, not as code, so the line says that it ran.
                String missing = e.body().path("fence").asText().equals("missing")
                        ? " (the js line before " + (lines == 1 ? "it" : "them") + " was missing)"
                        : "";
                tui.raw.println(tui.styler.step("▸ " + who + "step "
                        + e.body().get("step").asInt() + ": running " + count(lines, "line") + missing));
            }
            case "instructions.loaded" -> {
                // Spec 165: a subfolder's instruction files went into the agent's conversation; at start the event has
                // no folder.
                if (e.body().has("folder")) {
                    String line = folderInstructionsLine(e.body());
                    if (line != null) {
                        tui.out.println();
                        tui.raw.println(tui.styler.dim(TerminalSafe.escape("▸ " + who + line)));
                    }
                    e.body()
                            .path("refused")
                            .forEach(r -> tui.raw.println(tui.styler.error(TerminalSafe.escape("▸ " + who
                                    + new dev.jharness.agent.InstructionFiles.Refused(
                                                    r.path("path").asText(),
                                                    r.path("reason").asText())
                                            .line()))));
                }
            }
            case "instructions.changed" -> {
                // Spec 144: a profile switch changed the instruction files; one line, and a warning for each refused
                // path.
                if (flushed) {
                    tui.out.println();
                }
                tui.raw.println(tui.styler.step(TerminalSafe.escape(dev.jharness.agent.Session.instructionsLine(
                        texts(e.body().get("before")), texts(e.body().get("listed"))))));
                e.body()
                        .path("refused")
                        .forEach(r -> tui.raw.println(
                                tui.styler.error(TerminalSafe.escape(new dev.jharness.agent.InstructionFiles.Refused(
                                                r.path("path").asText(),
                                                r.path("reason").asText())
                                        .line()))));
            }
            case "folder.deleted" ->
                tui.raw.println(tui.styler.step(TerminalSafe.escape(
                        "▸ " + who + "deleted folder " + e.body().get("path").asText() + "/ ("
                                + e.body().get("files").asInt()
                                + (e.body().get("files").asInt() == 1 ? " file)" : " files)"))));
            case "file.changed" -> {
                String path = e.body().get("path").asText();
                String diff = e.body().get("diff").asText();
                TerminalPrompter p = tui.prompter;
                if (p != null && path.equals(p.shownPath)) {
                    p.shownPath = null;
                } else if (!diff.isEmpty()) {
                    tui.out.println();
                    tui.raw.print(tui.styler.diff(diff));
                }
            }
            case "loop.result" -> {
                String status = e.body().get("status").asText();
                String limit =
                        e.body().has("limit") ? " (" + e.body().get("limit").asText() + ")" : "";
                String text = "▸ " + who + "step " + e.body().get("step").asInt() + ": " + status + limit;
                tui.raw.println(status.equals("ok") ? tui.styler.step(text) : tui.styler.error(text));
                // Spec 113: at none the step and its code don't show, so neither does its error; the agent reads it.
                // Spec 186 (release test round 3 F-05): a step Esc stopped says so in the turn's notice, so the
                // engine's own
                // words for the cancel ("Context execution was cancelled.") don't show; the session log keeps them.
                if (e.body().has("error")
                        && !(status.equals("cancelled")
                                && STOPPED_WORDS.contains(e.body().get("error").asText()))) {
                    int line = e.body().path("line").asInt(0);
                    // Spec 123 (F-07): wrapped at word boundaries for the window.
                    tui.raw.println(
                            tui.styler.error(tui.wrap(TerminalSafe.text("  " + (line > 0 ? "line " + line + ": " : "")
                                    + e.body().get("error").asText()))));
                }
            }
            case "lsp.diagnostics" -> {
                // Spec 166: what the language servers found after a step; the model reads the diagnostics themselves.
                tui.raw.println(tui.styler.dim(TerminalSafe.escape("▸ " + who + lspLine(e.body()))));
            }
            case "code.applied", "code.command" -> {
                // Spec 180: an api.code edit or a server command, as a step line.
                boolean failed = e.type().equals("code.command")
                        && !e.body().path("outcome").asText().equals("ok");
                String text = "▸ " + who + codeLine(e.type(), e.body());
                tui.raw.println(
                        failed
                                ? tui.styler.error(tui.wrap(TerminalSafe.text(text)))
                                : tui.styler.dim(TerminalSafe.escape(text)));
            }
            case "code.refused" ->
                tui.raw.println(
                        tui.styler.error(tui.wrap(TerminalSafe.text("▸ " + who + codeLine(e.type(), e.body())))));
            case "lsp.started" -> {
                tui.raw.println(tui.styler.dim(
                        TerminalSafe.escape("▸ lsp " + e.body().path("server").asText() + " started ("
                                + e.body().path("command").asText() + ") in "
                                + secs(e.body().path("durationMs").asLong()))));
            }
            case "lsp.stopped" -> {
                String reason = e.body().path("reason").asText();
                String text = "▸ lsp " + e.body().path("server").asText() + " stopped: "
                        + e.body().path("message").asText()
                        + (e.body().path("restarting").asBoolean(false)
                                ? "; restarting it"
                                : e.body().path("disabled").asBoolean(false)
                                        ? "; it is off for this session (/lsp shows the servers)"
                                        : "");
                if (reason.equals("crashed") || reason.equals("limit") || reason.equals("start_failed")) {
                    tui.raw.println(tui.styler.error(tui.wrap(TerminalSafe.text(text))));
                } else if (reason.equals("idle")) {
                    tui.raw.println(tui.styler.dim(TerminalSafe.escape(text)));
                }
            }
            case "process.started" -> {
                // Spec 092: a background process; foreground runs show as their step.
                if (e.body().path("background").asBoolean(false)) {
                    tui.out.println();
                    tui.raw.println(tui.styler.step(TerminalSafe.escape("▸ " + who + "started "
                            + e.body().path("process").asText() + " in the background: "
                            + e.body().path("executable").asText() + " "
                            + String.join(
                                    " ",
                                    e.body()
                                            .path("args")
                                            .valueStream()
                                            .map(com.fasterxml.jackson.databind.JsonNode::asText)
                                            .toList())
                            // Spec 093: where the user opens a server it serves.
                            + (e.body().has("serves")
                                    ? " · open "
                                            + dev.jharness.process.BuildOperations.url(
                                                    e.body().path("serves").asInt())
                                    : ""))));
                }
            }
            case "process.completed" -> {
                if (!e.body().has("process")) {
                    // Spec 176: details. A foreground run; its step shows what it returned.
                    // Exit 1 with no output is an answer (nothing found: git's config queries, rg), not a failure (spec
                    // 126).
                    int code = e.body().path("exitCode").asInt();
                    boolean timedOut = e.body().path("timedOut").asBoolean(false);
                    boolean answer = !timedOut
                            && code == 1
                            && e.body().path("output").asText("").isBlank();
                    boolean ok = !timedOut && code == 0 || answer;
                    String name = started.getOrDefault(
                            e.agent(), e.body().path("executable").asText());
                    started.remove(e.agent());
                    long ms = e.body().path("durationMs").asLong();
                    // Spec 186 (release test round 3 F-07): exit 1 with no output is a query's "none" (git's config
                    // check
                    // before each git call, rg), so it reads as an answer, not as a failed command.
                    String text = answer
                            ? "▸ " + who + name + ": nothing found in " + ms + " ms"
                            : "▸ " + who + name + " exited " + code + " in " + ms + " ms"
                                    + (timedOut ? " (timed out)" : "");
                    tui.raw.println(
                            ok
                                    ? tui.styler.dim(TerminalSafe.escape(text))
                                    : tui.styler.error(TerminalSafe.escape(text)));
                } else {
                    String id = e.body().path("process").asText();
                    tui.out.println();
                    String text =
                            "▸ " + who + id + " (" + e.body().path("executable").asText() + ") "
                                    + (e.body().path("stopped").asBoolean(false)
                                            ? "stopped"
                                            : "ended with exit code "
                                                    + e.body().path("exitCode").asInt());
                    tui.raw.println(
                            e.body().path("stopped").asBoolean(false)
                                            || e.body().path("exitCode").asInt() == 0
                                    ? tui.styler.step(TerminalSafe.escape(text))
                                    : tui.styler.error(TerminalSafe.escape(text)));
                }
            }
            case "todo.updated" -> {
                List<String[]> items = new java.util.ArrayList<>();
                e.body()
                        .get("items")
                        .forEach(i -> items.add(new String[] {
                            i.get("status").asText(), i.get("text").asText()
                        }));
                long done = items.stream().filter(i -> i[0].equals("done")).count();
                tui.out.println();
                tui.raw.println(tui.styler.step("▸ " + who + "todos (" + done + "/" + items.size() + " done)"));
                todoLines(items).forEach(l -> tui.raw.println(l));
            }
            case "plan.proposed" -> {
                tui.out.println();
                tui.raw.println(tui.styler.step("▸ Plan:"));
                tui.styler.reset();
                for (String l : e.body().get("plan").asText().split("\n", -1)) {
                    tui.raw.println(tui.styler.line(l));
                }
            }
            case "permission.mode" -> {
                // Spec 069: plan mode on and off has its own line (plan.mode).
                String m = e.body().get("mode").asText();
                if (!tui.quietMode
                        && !m.equals("plan")
                        && !e.body().get("before").asText().equals("plan")) {
                    tui.raw.println(tui.styler.dim("▸ mode " + m));
                }
            }
            case "plan.mode" -> {
                if (!tui.quietMode) {
                    tui.raw.println(tui.styler.dim(
                            "▸ plan mode " + (e.body().get("plan").asBoolean() ? "on" : "off")
                                    + (e.body().path("by").asText().equals("plan") ? ": the plan was approved" : "")));
                }
            }
            case "hook.ran" -> {
                String outcome = e.body().get("outcome").asText();
                String hook = e.body().get("hook").asText();
                String reason = e.body().path("reason").asText("");
                switch (outcome) {
                    case "block" -> tui.raw.println(tui.styler.error("▸ hook " + hook + " blocked a call: " + reason));
                    case "continue" -> tui.raw.println(tui.styler.step("▸ hook " + hook + " asks to go on: " + reason));
                    case "error" ->
                        tui.raw.println(tui.styler.error("▸ hook " + hook + " failed in "
                                + e.body().get("event").asText() + ": " + reason));
                    default -> {
                        // ok: only in the session log
                    }
                }
            }
            case "check.started" -> {
                // Spec 164: a check the settings run by themselves; its result follows. A beforeDone check follows the
                // streamed reply, so it starts on a line of its own, as a step does.
                if (e.body().path("when").asText().equals("beforeDone")) {
                    tui.out.println();
                }
                tui.raw.println(tui.styler.dim(TerminalSafe.escape(
                        "▸ " + who + "check " + e.body().path("check").asText() + ": running")));
            }
            case "check.finished" -> checkLine(e, who);
            case "checks.still_failing" -> {
                List<String> names = new java.util.ArrayList<>();
                e.body().path("checks").forEach(n -> names.add(n.asText()));
                int tries = e.body().path("tries").asInt();
                tui.raw.println(tui.styler.error(tui.wrap(TerminalSafe.text("▸ " + who + "checks still fail"
                        + (tries > 0 ? " after " + tries + (tries == 1 ? " try" : " tries") : "") + ": "
                        + String.join(", ", names)))));
            }
            case "context.compacted" -> {
                if (e.body().get("by").asText().equals("auto")) {
                    tui.raw.println(tui.styler.dim(String.format(
                            "▸ %scontext compacted: about %,d → %,d tokens",
                            who,
                            e.body().get("tokensBefore").asInt(),
                            e.body().get("tokensAfter").asInt())));
                }
            }
            case "prompt.attached" -> {
                List<String> parts = new java.util.ArrayList<>();
                e.body()
                        .get("files")
                        .forEach(f -> parts.add(f.get("path").asText()
                                + (f.get("folder").asBoolean() ? "/" : "")
                                + (f.get("truncated").asBoolean() ? " (cut)" : "")));
                if (!parts.isEmpty()) {
                    tui.raw.println(tui.styler.dim(TerminalSafe.escape(String.format(
                            "▸ attached %s (%,d characters)",
                            String.join(", ", parts), e.body().get("chars").asInt()))));
                }
                e.body()
                        .get("skipped")
                        .forEach(k -> tui.raw.println(tui.styler.error(TerminalSafe.escape(
                                "▸ not attached: @" + k.get("mention").asText() + ": "
                                        + k.get("reason").asText()))));
            }
            // Spec 193 (review R3): secrets too short to hide in output, by name only.
            case "secrets.short" ->
                tui.raw.println(tui.styler.error(tui.wrap(TerminalSafe.text("▸ " + shortSecrets(e.body())))));
            // Spec 163: a full disk or a failed write, where --resume and the session log would otherwise fail unseen.
            case "session.log_notice" ->
                tui.raw.println(tui.styler.error(tui.wrap(
                        TerminalSafe.text("▸ " + e.body().path("notice").asText()))));
            case "session.state_failed" ->
                tui.raw.println(tui.styler.error(tui.wrap(TerminalSafe.text("▸ cannot save the session for --resume: "
                        + e.body().path("error").asText()))));
            case "context.compact_failed" ->
                tui.raw.println(tui.styler.error("▸ " + who + "compaction failed: "
                        + e.body().get("error").asText()));
            case "review.verdict" -> {
                if (e.body().get("outcome").asText().equals("deny")) {
                    tui.raw.println(tui.styler.error(String.format(
                            "▸ reviewer refused %s (confidence %.2f)",
                            e.body().get("api").asText(),
                            e.body().get("confidence").asDouble())));
                }
            }
            case "review.check" ->
                tui.raw.println(
                        tui.styler.dim("▸ rule check " + e.body().get("check").asText() + " asks about "
                                + e.body().get("api").asText()));
            case "review.skipped" ->
                // Spec 132: says why the reviewer didn't look at this call.
                tui.raw.println(tui.styler.dim("▸ " + who + e.body().get("api").asText() + ": "
                        + e.body().get("reason").asText() + ", reviewer's model skipped"));
            case "git.credentials_needed" ->
                // Spec 134: a missing or refused token, with what the user does about it; names keys and secrets, never
                // a token.
                tui.raw.println(tui.styler.error(tui.wrap(
                        TerminalSafe.text("▸ " + who + e.body().path("notice").asText()))));
            case "review.failed" ->
                tui.raw.println(tui.styler.error(
                        "▸ reviewer failed on " + e.body().get("api").asText() + ": "
                                + e.body().get("error").asText()
                                + (e.body().get("outcome").asText().equals("deny") ? "; refused" : "; asking you")));
            case "model.retry" -> {
                // Spec 171 (D-207): the waiting line shows a retry in place; without it, one line per retry, the first
                // with the keys.
                if (!(wl != null && wl.follows(e.agent()))) {
                    tui.raw.println(tui.styler.dim(TerminalSafe.escape(retryLine(e.body()))));
                }
            }
            default -> {
                // Other events go to the session log only, unless all events are shown.
            }
        }
        if (tui.events.equals("all")) {
            tui.raw.println(shownEventLine(e));
        }
        tui.out.flush();
    }

    /**
     * Spec 204 (D-233): the line for a request priced past a price tier ({@code priceTier} above 0 on
     * {@code model.completed}), or null for any other event.
     */
    static String tierNotice(Event e) {
        if (!e.type().equals("model.completed") || e.body().path("priceTier").asInt(0) <= 0) {
            return null;
        }
        return String.format(
                "▸ this request passed the %,d-token price tier; it costs the tier's price",
                e.body().path("priceTierAbove").asLong());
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
        return eventLine(e, color ? Styler.Codes.DEFAULT : null);
    }

    /** Spec 121: the event line in a theme's colors ({@code codes}), or plain when {@code codes} is null. */
    static String eventLine(Event e, Styler.Codes codes) {
        com.fasterxml.jackson.databind.JsonNode body = e.body();
        if (e.type().equals("model.completed") && body.has("thinking")) {
            var b = ((com.fasterxml.jackson.databind.node.ObjectNode) body).deepCopy();
            b.remove("thinking");
            b.remove("thinkingCut");
            body = b;
        }
        return eventLine(e, body, codes);
    }

    private static String eventLine(Event e, com.fasterxml.jackson.databind.JsonNode body, Styler.Codes c) {
        if (c == null) {
            return "· [" + e.agent() + "] " + e.type() + " " + body;
        }
        String reset = "\u001b[0m";
        String type = TerminalSafe.escape(e.type());
        return c.dim() + "·" + reset + " " + c.step() + "[" + TerminalSafe.escape(e.agent()) + "]" + reset + " "
                + (LogFormat.failed(e.type(), e.body()) ? c.error() + type + reset : type) + " " + c.dim()
                + TerminalSafe.escape(body.toString()) + reset;
    }

    /** Spec 073: an event line for {@code /events all}, colored when the terminal has color. */
    private String shownEventLine(Event e) {
        return tui.styler.color() ? eventLine(e, tui.styler.codes()) : tui.styler.dim(eventLine(e));
    }

    /** Streamed chunks of a reply or of thinking (spec 068): never an event line. */
    static boolean streamed(Event e) {
        return e.type().equals("model.delta") || e.type().equals("model.thinking_delta");
    }

    /** A todo list as lines: done, in progress and pending marks (spec 036). */
    List<String> todoLines(List<String[]> items) {
        List<String> out = new java.util.ArrayList<>();
        for (String[] i : items) {
            String mark = switch (i[0]) {
                case "done" -> "✓";
                case "in_progress" -> "▸";
                default -> "☐";
            };
            String line = "  " + mark + " " + i[1];
            // Styler escapes what it styles (spec 022); the plain line is escaped here.
            out.add(
                    i[0].equals("done")
                            ? tui.styler.dim(line)
                            : i[0].equals("in_progress") ? tui.styler.step(line) : TerminalSafe.escape(line));
        }
        return out;
    }

    /** A held question (spec 033): the notice that it waits, and the line when no one answered in time. */
    private String waitingLine(Event e, String who) {
        if (e.type().equals("subagent.waiting")) {
            if (tui.screen.status != null) {
                // Spec 068: the row of waiting questions says it, as long as the question waits.
                return null;
            }
            return tui.styler.error("▸ " + who + "is waiting for you: "
                    + e.body().get("summary").asText() + " (/answer " + e.agent() + " to answer)");
        }
        String outcome = e.body().get("outcome").asText();
        return outcome.equals("timeout")
                ? tui.styler.error("▸ " + who + "no one answered in time; that question was denied")
                : null;
    }

    /**
     * Spec 141: a subagent's event on the main view, when it isn't followed. Only its start (or follow-up) line, the end of
     * one the user started (its reply is theirs), its questions and a missing git token show; its steps, diffs and the
     * rest stay in /follow, /agents NAME and the session log. Lines go above the prompt if the user is typing.
     */
    private void subagentOnMain(Event e) {
        String who = "[" + e.agent() + "] ";
        // Spec 176: the host's level (steps for a start or a follow-up).
        boolean steps = shown(tui.events, e);
        String text = switch (e.type()) {
            case "subagent.started" -> {
                boolean background = e.body().path("background").asBoolean(false);
                String task = cutLine(e.body().get("task").asText(), 100);
                String agent = e.body().path("customAgent").asText("default");
                // Spec 152: a named subagent goes by its name; the hint still says sub-N.
                String named = Talking.nameOf(agent);
                yield steps
                        ? tui.styler.step("▸ " + (named != null ? "[" + named + "] " : who) + "started"
                                + (background ? " in the background" : "")
                                + (agent.equals("default") || named != null ? "" : " as " + agent) + ": " + task
                                + " (/follow " + e.agent() + " to watch)")
                        : null;
            }
            case "subagent.continued" -> {
                boolean background = e.body().path("background").asBoolean(false);
                yield steps
                        ? tui.styler.step(
                                TerminalSafe.escape("▸ " + who + "continued" + (background ? " in the background" : "")
                                        + ": " + cutLine(e.body().get("message").asText(), 100) + " (/follow "
                                        + e.agent() + " to watch)"))
                        : null;
            }
            case "subagent.completed" -> {
                tui.background.remove(e.agent());
                if (!tui.router.userStarted.remove(e.agent())) {
                    yield null;
                }
                String stop = e.body().get("stopReason").asText();
                String named = Talking.nameOf(Completion.current, e.agent());
                String t = "▸ " + (named != null ? "[" + named + "] " : who) + stop + " after "
                        + count(e.body().get("steps").asInt(), "step") + " (/agents " + e.agent()
                        + " shows its events)";
                yield (stop.equals("done") ? tui.styler.step(t) : tui.styler.error(t)) + "\n"
                        + tui.router.userReply(e.agent());
            }
            case "subagent.waiting", "subagent.wait_ended" -> waitingLine(e, who);
            // Spec 148: a close is quiet on main; the user's own /close prints its feedback, the rest is in /agents and
            // the log.
            case "subagent.closed" -> null;
            case "git.credentials_needed" ->
                tui.styler.error(tui.wrap(
                        TerminalSafe.text("▸ " + who + e.body().path("notice").asText())));
            case "file.changed" -> {
                // Its question showed this diff already; the main view's next change of that path prints again.
                TerminalPrompter p = tui.prompter;
                if (p != null && e.body().path("path").asText().equals(p.shownPath)) {
                    p.shownPath = null;
                }
                yield tui.events.equals("all") ? shownEventLine(e) : null;
            }
            default -> tui.events.equals("all") && !streamed(e) ? shownEventLine(e) : null;
        };
        if (text == null) {
            return;
        }
        // Spec 078: the main reply's partial line stays pending; flushed here, on the subagent's thread, it was cut off
        // and could land on the input line later.
        if (tui.reader.isReading()) {
            tui.reader.printAbove(text);
        } else {
            tui.raw.println(text);
            tui.out.flush();
        }
    }

    /** Spec 175: what {@code extensions.reloaded} says, one line per change, styled. */
    List<String> reloadedLines(com.fasterxml.jackson.databind.JsonNode body) {
        List<String> out = new java.util.ArrayList<>();
        if (body.hasNonNull("error")) {
            out.add(tui.styler.error(TerminalSafe.escape(
                    "▸ reload failed: " + cutLine(body.path("error").asText(""), 200))));
            return out;
        }
        for (var c : body.path("changes")) {
            var x = new dev.jharness.agent.ExtensionChange(
                    c.path("kind").asText(),
                    c.path("name").asText(),
                    c.path("scope").asText(),
                    c.path("what").asText(),
                    c.path("detail").asText(""));
            String line = TerminalSafe.escape("▸ " + cutLine(x.done(), 300));
            out.add(Tui.reloadTrouble(x) ? tui.styler.error(line) : tui.styler.step(line));
        }
        if (out.isEmpty()) {
            out.add(tui.styler.step("▸ MCP servers, tools and instruction files: nothing changed since they loaded"));
        }
        if (body.path("prompt").asBoolean(false)) {
            out.add(tui.styler.dim(
                    "▸ the system prompt was built again; the next request misses the prompt cache once"));
        }
        return out;
    }

    private void above(List<String> lines) {
        for (String text : lines) {
            if (tui.reader.isReading()) {
                tui.reader.printAbove(text);
            } else {
                tui.raw.println(text);
                tui.out.flush();
            }
        }
    }

    /** Spec 171: a retry as a line of its own; the first of a request also names the keys. */
    static String retryLine(com.fasterxml.jackson.databind.JsonNode body) {
        return "▸ " + dev.jharness.agent.ModelTrouble.retryLine(body)
                + (body.path("attempt").asInt() == 2 ? " · Esc stops, /model NAME switches" : "");
    }

    /** Spec 128: the lines a plugin's events print. */
    private void pluginEvent(Event e) {
        String name = e.body().path("plugin").asText(e.agent().substring("plugin-".length()));
        String text = switch (e.type()) {
            case "subagent.waiting", "subagent.wait_ended" -> waitingLine(e, "[" + e.agent() + "] ");
            case "plugins.failed" ->
                tui.styler.error(TerminalSafe.escape("▸ plugin " + name + " failed ("
                        + e.body().path("entry").asText() + "): "
                        + cutLine(e.body().path("error").asText(""), 200)));
            case "plugins.toggled" ->
                e.body().path("on").asBoolean() || !e.body().path("by").asText().equals("host")
                        ? null
                        : tui.styler.error(TerminalSafe.escape("▸ plugin " + name + " is off: "
                                + cutLine(e.body().path("reason").asText(""), 200)));
            case "plugins.limited" ->
                tui.styler.dim(TerminalSafe.escape("▸ plugin " + name + " reached plugins."
                        + e.body().path("limit").asText()));
            default -> null;
        };
        // Plugins run beside the prompt: their lines go above it, as a background subagent's do. Spec 176: at all, each
        // of
        // their events is a line too, as in the browser.
        aboveOrHere(text);
        aboveOrHere(tui.events.equals("all") && !streamed(e) ? shownEventLine(e) : null);
    }

    /** A line from beside the prompt: above it while it reads, else here; nothing for null. */
    private void aboveOrHere(String text) {
        if (text == null) {
            return;
        }
        if (tui.reader.isReading()) {
            tui.reader.printAbove(text);
        } else {
            tui.raw.println(text);
            tui.out.flush();
        }
    }

    private static String cutLine(String s, int n) {
        String one = s.strip().replaceAll("\\s+", " ");
        return one.length() > n ? one.substring(0, n) + "…" : one;
    }

    /** Spec 164: a check's outcome, with the first failing line or why it couldn't run. */
    private void checkLine(Event e, String who) {
        String label = e.body().path("check").asText();
        String outcome = e.body().path("outcome").asText();
        String time =
                dev.jharness.agent.Session.seconds(e.body().path("durationMs").asLong());
        String summary = e.body().path("summary").asText("");
        switch (outcome) {
            case "passed" ->
                tui.raw.println(tui.styler.step(
                        TerminalSafe.escape("▸ " + who + "check " + label + ": passed (" + time + ")")));
            case "failed" -> {
                tui.raw.println(tui.styler.error(TerminalSafe.escape("▸ " + who + "check " + label + ": failed ("
                        + (e.body().path("timedOut").asBoolean(false)
                                ? "timed out"
                                : "exit " + e.body().path("exitCode").asInt())
                        + ", " + time + ")")));
                if (!summary.isEmpty()) {
                    tui.raw.println(tui.styler.error(tui.wrap(TerminalSafe.text("  " + summary))));
                }
            }
            default ->
                tui.raw.println(tui.styler.error(
                        tui.wrap(TerminalSafe.text("▸ " + who + "check " + label + ": could not run: " + summary))));
        }
    }

    /**
     * Spec 180: an {@code api.code} event's line, the same in the browser view: {@code code rename (go): 2 files, 3 edits —
     * rename foo to bar}, {@code code command fake.fix (go): ok, 1 edit (0.4 s)}, {@code code refused go's edit: why}.
     */
    static String codeLine(String type, com.fasterxml.jackson.databind.JsonNode b) {
        String server = b.path("server").asText();
        return switch (type) {
            case "code.applied" ->
                "code " + b.path("op").asText() + " (" + server + "): "
                        + count(b.path("files").asInt(), "file") + ", "
                        + count(b.path("edits").asInt(), "edit") + " \u2014 "
                        + b.path("title").asText()
                        + (b.path("unchanged").asInt() == 0
                                ? ""
                                : "; the old name is still in "
                                        + count(b.path("unchanged").asInt(), "other file"));
            case "code.command" ->
                "code command " + b.path("command").asText() + " (" + server + "): "
                        + (b.path("outcome").asText().equals("ok")
                                ? "ok, " + count(b.path("applyEdits").asInt(), "edit")
                                : "failed"
                                        + (b.hasNonNull("error")
                                                ? ": " + b.get("error").asText()
                                                : ""))
                        + " (" + secs(b.path("durationMs").asLong()) + ")";
            default ->
                "code refused " + (server.isEmpty() ? "a server" : server) + "'s "
                        + (b.path("via").asText().equals("applyEdit") ? "applyEdit" : "edit") + ": "
                        + b.path("reason").asText();
        };
    }

    /** Spec 166: one server's diagnostics after a step, as the step line shows it: {@code lsp go: 1 error, 0 warnings in 1 file (0.4 s)}. */
    static String lspLine(com.fasterxml.jackson.databind.JsonNode b) {
        String head = "lsp " + b.path("server").asText() + ": ";
        String time = " (" + secs(b.path("waitedMs").asLong()) + ")";
        return switch (b.path("outcome").asText()) {
            case "starting" -> head + "still starting; diagnostics come with a later step";
            case "stopped" -> head + "stopped while checking";
            default -> {
                int errors = b.path("errors").asInt();
                int warnings = b.path("warnings").asInt();
                String files = count(b.path("files").asInt(), "file");
                yield head
                        + (errors + warnings == 0
                                ? "no errors or warnings in " + files
                                : count(errors, "error") + ", " + count(warnings, "warning") + " in " + files)
                        + (b.path("late").asBoolean(false) ? " (earlier edits)" : "")
                        + time;
            }
        };
    }

    private static String secs(long ms) {
        return String.format(java.util.Locale.ROOT, "%.1f s", ms / 1000.0);
    }

    /** Spec 165: {@code instructions for web/: web/AGENTS.md (1,204 chars)}, or null when the event loaded no file. */
    static String folderInstructionsLine(com.fasterxml.jackson.databind.JsonNode body) {
        java.util.List<String> parts = new java.util.ArrayList<>();
        body.path("sizes")
                .forEach(x -> parts.add(x.path("path").asText()
                        + String.format(
                                " (%,d chars%s)",
                                x.path("chars").asInt(), x.path("cut").asBoolean(false) ? ", cut" : "")));
        return parts.isEmpty()
                ? null
                : "instructions for " + body.path("folder").asText() + ": " + String.join(", ", parts);
    }
}
