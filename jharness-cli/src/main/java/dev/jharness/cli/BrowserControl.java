package dev.jharness.cli;

import dev.jharness.agent.Session;
import dev.jharness.agent.TurnResult;
import java.util.List;

/**
 * Spec 097 (D-130): what the control link may do. Messages go to the main agent, as on the prompt with no /switch;
 * each action is logged as {@code web.control} and noted in the terminal.
 */
final class BrowserControl implements dev.jharness.web.Control {
    private final Tui tui;
    private final Session session;
    /** Spec 099: subagents the browser is talking to now; each turn runs on its own thread. */
    private final java.util.Set<String> browserTalks = java.util.concurrent.ConcurrentHashMap.newKeySet();

    /** Spec 145: the control link's dictation. */
    private final BrowserDictation dictation;

    BrowserControl(Tui tui, Session session) {
        this.tui = tui;
        this.session = session;
        this.dictation = BrowserDictation.forSession(session);
    }

    @Override
    public String dictation(String op, String id, String reason) {
        return dictation.handle(op, id, reason);
    }

    @Override
    public String dictationChunk(String id, long seq, byte[] pcm) {
        return dictation.chunk(id, seq, pcm);
    }

    /** Spec 100: a pairing try from a browser, noted in the terminal and logged. */
    @Override
    public void paired(String host, boolean ok, boolean voided) {
        tui.screen.browserNote(
                ok
                        ? "a browser paired through " + host + "; it can control this session until you quit"
                        : voided
                                ? "a wrong pairing code from " + host
                                        + "; that was the fifth, so the code is void (/view makes a new one)"
                                : "a wrong pairing code from " + host);
        logged("pair", ok ? "paired" : voided ? "voided" : "refused");
    }

    private void logged(String action, String outcome) {
        session.publish(
                "web.control",
                dev.jharness.events.Json.object().put("action", action).put("outcome", outcome));
    }

    @Override
    public String state() {
        var o = dev.jharness.events.Json.object();
        synchronized (tui.turns) {
            o.put("busy", tui.busy).put("queued", tui.queued.size());
        }
        o.put("mode", session.permissionMode());
        o.put("status", status());
        // Spec 137: the header's branch, as the status line has it.
        var head = session.gitHead();
        o.put("branch", head == null ? null : head.name());
        var m = o.putArray("modes");
        Tui.BROWSER_MODES.forEach(m::add);
        panels(o);
        var qs = o.putArray("questions");
        for (TerminalPrompter.Waiting w : tui.prompter().waiting()) {
            questionJson(qs.addObject().put("id", w.id()).put("asking", w.asking()), w);
        }
        // Spec 099: background subagents' held questions, which the browser answers without the terminal.
        session.heldQuestions()
                .forEach((name, op) -> questionJson(
                        qs.addObject().put("agent", name).put("asking", false),
                        new TerminalPrompter.Waiting(0, op, false)));
        return dev.jharness.events.Json.write(o);
    }

    /** Spec 115: the status items the browser's header shows; the workspace is already there. */
    static final List<String> BROWSER_STATUS =
            List.of("model", "context", "agent", "mode", "agents", "cache", "cost", "turn");

    /** Spec 115: the TUI's status items for the header, or the model and mode when the status line is off. */
    private String status() {
        StatusLine sl = tui.screen.statusLine;
        if (sl != null) {
            return sl.plain(BROWSER_STATUS);
        }
        var p = session.loop().provider();
        String profile = session.profile();
        String model = profile == null || profile.equals(p.model()) ? p.model() : profile + " (" + p.model() + ")";
        return model + " · " + session.permissionMode();
    }

    private void questionJson(com.fasterxml.jackson.databind.node.ObjectNode q, TerminalPrompter.Waiting w) {
        var d = w.op().detail();
        q.put("api", w.op().api())
                .put("summary", w.op().summary())
                .put("kind", w.op().kind().name().toLowerCase(java.util.Locale.ROOT));
        String diff = d.path("diff").asText("");
        q.put("diff", diff.length() > 200_000 ? diff.substring(0, 200_000) + "\n…" : diff);
        q.put("review", d.path("review").path("reason").asText(""));
        String text = d.path("text").asText(d.path("plan").asText(""));
        q.put("text", text.length() > 200_000 ? text.substring(0, 200_000) + "\n…" : text);
        if (d.path("always").isTextual()) {
            q.put("always", d.path("always").asText());
        }
        var c = q.putArray("choices");
        w.choices().forEach(c::add);
    }

    /** Spec 098: the model, agents, todos and background processes the panels show. */
    private void panels(com.fasterxml.jackson.databind.node.ObjectNode o) {
        o.put("model", session.profile());
        // Spec 179: whether plugins may load, so the plugins pane offers Reload plugins with none loaded.
        o.put("pluginsOn", session.pluginsOff() == null);
        var ms = o.putArray("models");
        session.models().all().keySet().forEach(ms::add);
        String t = tui.talking;
        o.put("talking", t);
        var tu = o.putArray("turns");
        session.loop().turnsNow().forEach(tu::add);
        var cm = o.putArray("commands");
        try {
            session.commands().commands().forEach((name, c) -> {
                var x = cm.addObject()
                        .put("name", name)
                        .put("description", c.description() == null ? "" : c.description());
                var as = x.putArray("args");
                if (c.args() != null) {
                    c.args().forEach(as::add);
                }
            });
        } catch (RuntimeException e) {
            // Commands that don't load are reported in the terminal (/extensions); the panel lists none.
        }
        var ca = o.putArray("customAgents");
        session.customAgents()
                .forEach((name, desc) -> ca.addObject().put("name", name).put("description", desc));
        var ag = o.putArray("agents");
        var td = o.putObject("todos");
        todoJson(td, "main");
        for (Session.Subagent a : session.subagents()) {
            ag.addObject()
                    .put("name", a.name())
                    .put("customAgent", a.customAgent())
                    .put("task", Tui.cut(a.task(), 300))
                    .put("status", a.status())
                    .put("steps", a.steps())
                    .put("durationMs", a.durationMs())
                    .put("model", a.model())
                    .put("modelId", a.modelId())
                    .put("open", a.open())
                    .put("talkedTo", a.name().equals(t) || browserTalks.contains(a.name()))
                    .put("current", a.current())
                    .put("reply", a.replyLine());
            todoJson(td, a.name());
        }
        var ps = o.putArray("processes");
        for (var p : session.backgroundProcesses()) {
            var b = p.process();
            var x = ps.addObject()
                    .put("id", p.id())
                    .put("tool", p.tool())
                    .put("op", p.op())
                    .put("agent", p.agent())
                    .put("summary", p.summary())
                    .put("status", p.status())
                    .put("output", b.tail(Tui.PANEL_OUTPUT));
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
                if (task.length() > Tui.BROWSER_MAX_MESSAGE) {
                    throw new IllegalArgumentException(
                            "The task is longer than " + Tui.BROWSER_MAX_MESSAGE + " characters.");
                }
                String name;
                try {
                    name = session.startAgent(agent, task);
                } catch (IllegalArgumentException e) {
                    throw e;
                } catch (Exception e) {
                    throw new IllegalStateException(String.valueOf(e.getMessage()));
                }
                tui.screen.browserNote("/a-" + agent + " " + Tui.cut(task, 80) + " (" + name + ")");
                yield "Started " + agent + " as " + name + ".";
            }
            case "agent.stop" -> {
                String name = field(args, "name");
                if (name.equals("all")) {
                    List<String> stopped = session.stopSubagents();
                    if (stopped.isEmpty()) {
                        throw new IllegalStateException("No subagent is running.");
                    }
                    tui.screen.browserNote("/stop all");
                    yield "Stopped " + String.join(", ", stopped) + ".";
                }
                if (!session.stopSubagent(name)) {
                    throw new IllegalStateException(name + " isn't running.");
                }
                tui.screen.browserNote("/stop " + name);
                yield "Stopped " + name + ".";
            }
            case "agent.close" -> {
                // Spec 148: the card's Close, the same as /close NAME.
                String name = field(args, "name");
                if (browserTalks.contains(name)) {
                    throw new IllegalStateException(name + " is answering the browser; close it once its turn ends.");
                }
                String closed;
                try {
                    closed = session.closeSubagent(name, "browser");
                } catch (IllegalArgumentException e) {
                    throw new IllegalStateException(e.getMessage() + ".");
                }
                tui.screen.browserNote("/close " + name);
                yield closed;
            }
            case "todo" -> {
                String agent = field(args, "agent");
                String what = field(args, "change");
                if (!Tui.TODO_ACTIONS.contains(what)) {
                    throw new IllegalArgumentException("\"change\" is add, done or remove");
                }
                String changed = session.changeTodos(agent, what, field(args, "value"));
                tui.screen.browserNote("/todos " + agent + " " + what + " "
                        + Tui.cut(args.path("value").asText(), 80));
                yield "Changed " + agent + "'s todo list: " + changed + ".";
            }
            case "plugin.action" -> {
                // Spec 128 AC-08: a "send" action's text comes back for the message box; nothing is sent.
                String name = field(args, "plugin");
                String id = field(args, "id");
                String text = session.pluginAction(name, id, "browser");
                tui.screen.browserNote("/plugins " + name + " " + id);
                yield text != null ? text : "Plugin " + name + " runs " + id + ".";
            }
            case "plugin.toggle" -> {
                String name = field(args, "plugin");
                if (!args.path("on").isBoolean()) {
                    throw new IllegalArgumentException("\"on\" must be true or false");
                }
                boolean on = args.path("on").asBoolean();
                session.pluginToggle(name, on, "browser");
                tui.screen.browserNote("/plugins " + (on ? "on " : "off ") + name);
                yield "Plugin " + name + " is " + (on ? "on" : "off") + ".";
            }
            case "plugins.reload" -> {
                // Spec 175: the pane's Reload, the same as /plugins reload; the terminal shows what it did.
                var done = session.reloadPlugins("browser");
                tui.screen.browserNote("/plugins reload" + (done.isEmpty() ? ": nothing changed" : ""));
                done.forEach(c -> tui.screen.browserNote("  " + c.done()));
                yield done.isEmpty()
                        ? "Plugins: nothing changed since they loaded."
                        : String.join(
                                        "; ",
                                        done.stream()
                                                .map(dev.jharness.agent.ExtensionChange::done)
                                                .toList()) + ".";
            }
            case "process.stop" -> {
                String id = field(args, "id");
                if (id.equals("all")) {
                    List<String> stopped = session.stopProcesses();
                    if (stopped.isEmpty()) {
                        throw new IllegalStateException("No background process is running.");
                    }
                    tui.screen.browserNote("/processes stop all");
                    yield "Stopped " + String.join(", ", stopped) + ".";
                }
                session.stopProcess(id);
                tui.screen.browserNote("/processes stop " + id);
                yield "Stopped " + id + ".";
            }
            case "model" -> {
                String name = field(args, "name");
                // Spec 171 (D-207): as /model: at once during a retry wait, queued during the rest of a turn, else now.
                String m = tui.modelDuringTurn(session, name);
                if (!m.startsWith("Model: ") && !m.startsWith("Switched to ") && !m.startsWith("/model ")) {
                    throw new IllegalArgumentException(m);
                }
                tui.screen.browserNote("/model " + name + " — " + m);
                yield m.startsWith("Model: ")
                        ? m + "."
                        : m.replace("Esc stops the turn now", "stop the turn to switch now");
            }
            case "agent.answer" -> {
                String name = field(args, "name");
                var op = session.heldQuestions().get(name);
                if (op == null) {
                    // Spec 120: a late answer is told who answered and how.
                    String no = session.subagentAnswerRefusal(name);
                    logged("agent.answer", "late");
                    throw new IllegalStateException(no != null ? no : name + " isn't waiting for an answer.");
                }
                String c = field(args, "choice");
                var a = choice(c);
                if (!new TerminalPrompter.Waiting(0, op, false)
                        .choices()
                        .contains(c.substring(0, 1).toLowerCase(java.util.Locale.ROOT))) {
                    throw new IllegalArgumentException("This question takes "
                            + String.join(", ", new TerminalPrompter.Waiting(0, op, false).choices()) + ".");
                }
                String no = session.answerSubagent(name, a);
                if (no != null) {
                    logged("agent.answer", "late");
                    throw new IllegalStateException(no);
                }
                tui.screen.browserNote("answered " + name + ": " + op.api() + ": "
                        + (a == dev.jharness.security.Prompter.Answer.ONCE
                                ? "yes"
                                : a == dev.jharness.security.Prompter.Answer.ALWAYS ? "always" : "no"));
                yield "Answered " + name + ".";
            }
            case "agent.talk" -> {
                String name = field(args, "name");
                String text = field(args, "text");
                if (text.length() > Tui.BROWSER_MAX_MESSAGE) {
                    throw new IllegalArgumentException(
                            "The message is longer than " + Tui.BROWSER_MAX_MESSAGE + " characters.");
                }
                if (name.equals(tui.talking)) {
                    throw new IllegalStateException(
                            "The terminal is talking to " + name + "; write there, or /switch main first.");
                }
                if (!session.subagentOpen(name)) {
                    throw new IllegalStateException(name + " is closed or unknown; start a new subagent instead.");
                }
                if (session.runningSubagents().contains(name) || !browserTalks.add(name)) {
                    throw new IllegalStateException(name + " is still running its turn.");
                }
                tui.screen.browserNote("to " + name + ": " + Tui.cut(text, 160));
                Thread.ofPlatform().daemon().name("browser-talk-" + name).start(() -> {
                    try {
                        TurnResult r = session.talk(name, text, d -> {});
                        if (!r.stopReason().equals("done")) {
                            tui.screen.browserNote(name + "'s turn ended: " + r.stopReason());
                        }
                    } catch (RuntimeException e) {
                        tui.screen.browserNote(name + ": " + e.getMessage());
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
                synchronized (tui.turns) {
                    if (tui.busy) {
                        throw new IllegalStateException(Tui.notDuringTurn("/rewind", "stop the turn now"));
                    }
                }
                List<String> running = session.runningSubagents();
                if (!running.isEmpty()) {
                    throw new IllegalStateException(
                            "/rewind waits for the background subagents to end: " + String.join(", ", running) + ".");
                }
                // Never forced from the browser, as with undo.
                String said2 = session.loop().rewind(n.asInt(), false).browserMessage();
                tui.screen.browserNote("/rewind " + n.asInt() + " — " + said2);
                yield said2;
            }
            case "command" -> {
                String name = field(args, "name");
                String cargs = args.path("args").asText("").strip();
                if (cargs.length() > Tui.BROWSER_MAX_MESSAGE) {
                    throw new IllegalArgumentException(
                            "The arguments are longer than " + Tui.BROWSER_MAX_MESSAGE + " characters.");
                }
                var runner = session.commands();
                if (runner.get(name) == null) {
                    throw new IllegalArgumentException("No command /c-" + name + ".");
                }
                dev.jharness.agent.CommandRunner.Expansion x = runner.run(name, cargs);
                tui.screen.browserNote("/c-" + name + (cargs.isEmpty() ? "" : " " + Tui.cut(cargs, 80)));
                if (x.print() != null) {
                    yield x.print();
                }
                if (x.prompt() == null || x.prompt().isBlank()) {
                    yield "/c-" + name + " did nothing.";
                }
                synchronized (tui.turns) {
                    if (tui.stopping) {
                        throw new IllegalStateException("The session is ending.");
                    }
                    if (tui.busy) {
                        tui.queued.add(x.prompt());
                        yield "Queued: /c-" + name + " goes to the main agent when this turn ends.";
                    }
                    tui.autoRun.set(0);
                    tui.autoCapped = false;
                    tui.startWorker(session, x.prompt());
                }
                yield "Sent /c-" + name + " to the main agent.";
            }
            case "diff" -> {
                // Read-only: the reply carries the diff, and nothing is noted in the terminal. A running turn holds the
                // loop, so this waits for no turn (spec 099).
                synchronized (tui.turns) {
                    if (tui.busy) {
                        throw new IllegalStateException("The last diff shows once the main agent's turn ends.");
                    }
                }
                String d = session.loop().lastTurnDiff();
                String note = session.loop().lastTurnNote(d);
                String cut = d.length() > 200_000 ? d.substring(0, 200_000) + "\n…" : d;
                yield cut + (cut.isEmpty() || cut.endsWith("\n") || note.isEmpty() ? "" : "\n") + note;
            }
            case "compact" -> {
                synchronized (tui.turns) {
                    if (tui.stopping) {
                        throw new IllegalStateException("The session is ending.");
                    }
                    if (tui.busy) {
                        throw new IllegalStateException(Tui.notDuringTurn("/compact", "stop the turn now"));
                    }
                    List<String> running = session.runningSubagents();
                    if (!running.isEmpty()) {
                        throw new IllegalStateException("/compact waits for the background subagents to end: "
                                + String.join(", ", running) + ".");
                    }
                    tui.screen.browserNote("/compact");
                    tui.startCompact(session);
                }
                yield "Compacting: the terminal and the timeline show the result; messages queue until it ends.";
            }
            case "clear", "undo" -> {
                synchronized (tui.turns) {
                    if (tui.busy) {
                        throw new IllegalStateException(Tui.notDuringTurn("/" + action, "stop the turn now"));
                    }
                }
                String said2;
                if (action.equals("clear")) {
                    int n = session.clear();
                    said2 = n == 0
                            ? "The conversation is already empty."
                            : "Cleared " + n + (n == 1 ? " message" : " messages")
                                    + " from the conversation; your files are unchanged.";
                } else {
                    // Never forced from the browser: an undo over files changed since is the terminal's to decide.
                    said2 = session.loop().undo(false).browserMessage();
                }
                tui.screen.browserNote("/" + action + " — " + said2);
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
        if (t.length() > Tui.BROWSER_MAX_MESSAGE) {
            throw new IllegalArgumentException(
                    "The message is longer than " + Tui.BROWSER_MAX_MESSAGE + " characters.");
        }
        if (t.startsWith("/")) {
            throw new IllegalArgumentException(
                    "Slash commands aren't messages: run your /c- commands from the Commands panel, the rest in the terminal.");
        }
        synchronized (tui.turns) {
            if (tui.stopping) {
                throw new IllegalStateException("The session is ending.");
            }
            if (tui.busy) {
                tui.queued.add(t);
                tui.screen.browserNote("queued: " + Tui.cut(t, 80));
                logged("send", "queued");
                return "Queued: it goes to the main agent when this turn ends.";
            }
            tui.autoRun.set(0);
            tui.autoCapped = false;
            tui.screen.browserNote(Tui.cut(t, 200));
            logged("send", "started");
            tui.startWorker(session, t);
        }
        return "Sent to the main agent.";
    }

    @Override
    public String stop() {
        TerminalPrompter p = tui.prompter();
        int queued;
        java.util.OptionalLong turn;
        synchronized (tui.turns) {
            if (!tui.busy) {
                throw new IllegalStateException("No turn is running.");
            }
            turn = tui.mayStop(session);
            if (turn.isEmpty()) {
                return Tui.STOPPED_ALREADY;
            }
            // The queue stays, as with Esc: its messages go next, once the turn has stopped.
            queued = tui.queued.size();
        }
        tui.screen.browserNote("stop the turn");
        logged("stop", "stopped");
        p.cancelHeld();
        session.loop().interrupt(turn.getAsLong());
        return "Stopping the turn"
                + (queued == 0
                        ? "."
                        : queued == 1
                                ? "; the queued message goes next."
                                : "; the " + queued + " queued messages go next.");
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
        try {
            tui.prompter().answer(id, a, "browser");
        } catch (IllegalStateException e) {
            // Spec 120: another answer came first; the page is told whose (409).
            logged("answer", "late");
            throw e;
        }
        logged("answer", a.name().toLowerCase(java.util.Locale.ROOT));
        return "Answered.";
    }

    @Override
    public String mode(String mode) {
        if (!Tui.BROWSER_MODES.contains(mode)) {
            throw new IllegalArgumentException("The mode is one of " + String.join(", ", Tui.BROWSER_MODES) + ".");
        }
        if (!session.mode(mode, "user")) {
            return "The mode is already " + mode + ".";
        }
        // Spec 099: the page asked first; the terminal says it plainly, as auto runs every change without asking.
        tui.screen.browserNote(
                mode.equals("auto")
                        ? "mode auto: every change now runs without asking (/mode ask turns it off)"
                        : "mode " + mode);
        logged("mode", mode);
        StatusLine sl = tui.screen.statusLine;
        if (sl != null) {
            sl.refreshNow();
        }
        return "The mode is " + mode + ".";
    }
}
