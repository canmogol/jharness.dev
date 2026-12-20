package dev.jharness.cli;

import dev.jharness.agent.Session;
import dev.jharness.agent.TurnResult;
import java.util.List;
import org.jline.terminal.Attributes;

/** Part of {@link Tui} (spec 105). */
final class Talking {

    private final Tui tui;

    Talking(Tui tui) {
        this.tui = tui;
    }

    /**
     * {@code /follow [NAME]} (spec 030): shows a running subagent's reply, steps and diffs as they happen, until Esc or
     * until it ends. The subagent keeps running either way. Spec 141: a foreground one too, while the main agent's turn
     * waits for it; a question that waits for the user ends the watch, so the prompt can ask it.
     */
    void follow(Session session, String arg) {
        if (arg.equals(FollowAll.ALL)) {
            followAll();
            return;
        }
        if (arg.equals("main")) {
            if (!unfollowAll()) {
                tui.out.println("Showing the main view (/follow all shows every agent).");
            }
            return;
        }
        List<String> running = running(session);
        String name = arg.isEmpty() && running.size() == 1 ? running.getFirst() : arg;
        if (name.isEmpty()) {
            tui.out.println(
                    running.isEmpty()
                            ? "No subagent is running."
                            : "Running: " + String.join(", ", running) + ". Use /follow NAME.");
            return;
        }
        if (!running.contains(name)) {
            boolean known = session.subagents().stream().anyMatch(a -> a.name().equals(name));
            tui.out.println(
                    known
                            ? name + " isn't running; /agents " + name + " shows its events."
                            : "No subagent " + name + " in this session."
                                    + (running.isEmpty() ? "" : " Running: " + String.join(", ", running) + "."));
            return;
        }
        Session.Subagent a = session.subagents().stream()
                .filter(x -> x.name().equals(name))
                .findFirst()
                .orElseThrow();
        String task = a.task().strip().replaceAll("\\s+", " ");
        boolean keys = !tui.terminal.getType().startsWith("dumb");
        tui.out.println("Following " + name + " (" + (task.length() > 80 ? task.substring(0, 80) + "…" : task) + ", "
                + EventPrinter.count(a.steps(), "step") + " so far)."
                + (keys ? " Esc stops following; " + name + " keeps running." : ""));
        tui.out.flush();
        java.util.concurrent.CountDownLatch esc = new java.util.concurrent.CountDownLatch(1);
        Attributes saved = null;
        EscWatcher w = null;
        if (keys) {
            saved = tui.terminal.getAttributes();
            Attributes r = new Attributes(saved);
            r.setLocalFlag(Attributes.LocalFlag.ICANON, false);
            r.setLocalFlag(Attributes.LocalFlag.ECHO, false);
            r.setControlChar(Attributes.ControlChar.VMIN, 0);
            r.setControlChar(Attributes.ControlChar.VTIME, 1);
            tui.terminal.setAttributes(r);
            w = new EscWatcher(tui.terminal.reader(), esc::countDown, tui::typedAhead);
        }
        tui.newTurn();
        synchronized (tui) {
            // Spec 176: from /follow all to one subagent; the others' partial lines print first.
            tui.followAll.stop();
            tui.following = name;
        }
        boolean stopped = false;
        boolean asked = false;
        try {
            while (running(session).contains(name)) {
                if (esc.await(100, java.util.concurrent.TimeUnit.MILLISECONDS)) {
                    stopped = true;
                    break;
                }
                if (tui.questionWaiting()) {
                    asked = true;
                    break;
                }
            }
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
        } finally {
            synchronized (tui) {
                tui.following = null;
                tui.flushPending();
                tui.closeThinking();
            }
            if (w != null) {
                w.close();
                tui.terminal.setAttributes(saved);
            }
        }
        tui.out.println();
        tui.out.println(
                asked
                        ? "A question waits for you; stopped following " + name + " (/follow " + name
                                + " to watch again)."
                        : stopped
                                ? "Stopped following " + name + "; it keeps running (/follow " + name
                                        + " to watch again)."
                                : name + " has ended; /agents " + name + " shows its events.");
    }

    /**
     * Spec 176 (D-212): {@code /follow all} shows main and every subagent live in one stream, each subagent's lines tagged.
     * It doesn't take the prompt: the prompt keeps reading, during a turn too, and lines go above it. Esc or
     * {@code /follow main} goes back to the main view.
     */
    void followAll() {
        synchronized (tui) {
            if (tui.talking != null) {
                tui.out.println("You are talking to " + talkingLabel() + "; /switch main first, then /follow all.");
                tui.out.flush();
                return;
            }
            boolean already = FollowAll.ALL.equals(tui.following);
            tui.following = FollowAll.ALL;
            tui.out.println(
                    already
                            ? "Already following all agents."
                            : "Following all agents: main and each subagent, live; a subagent's lines start with its name, such as [sub-1]."
                                    + (tui.live
                                            ? " Esc or /follow main goes back to the main view."
                                            : " /follow main goes back to the main view."));
        }
        tui.out.flush();
    }

    /** Spec 176: ends {@code /follow all}, if it is on, and says so. @return whether it was on */
    boolean unfollowAll() {
        synchronized (tui) {
            if (!FollowAll.ALL.equals(tui.following)) {
                return false;
            }
            tui.following = null;
            tui.followAll.stop();
            tui.closeThinking();
        }
        tui.out.println("Stopped following all agents; back to the main view (/follow all to watch them again).");
        tui.out.flush();
        return true;
    }

    /** Spec 141: the subagents running now, in the background or in the main agent's step. */
    static List<String> running(Session session) {
        return session.subagents().stream()
                .filter(a -> a.status().equals("running") || a.status().equals("waiting"))
                .map(Session.Subagent::name)
                .toList();
    }

    /** Spec 141: whether {@code name} is a foreground subagent running now, which /follow may watch during the main turn. */
    static boolean foregroundRunning(Session session, String name) {
        return session.subagents().stream()
                .anyMatch(a -> !a.background()
                        && a.name().equals(name)
                        && (a.status().equals("running") || a.status().equals("waiting")));
    }

    /**
     * {@code /answer [NAME]} (spec 054): asks a background subagent's held question here, the oldest first, and leaves the
     * user in the main chat. The subagent asks on its own thread; this one waits for the answer.
     */
    void answer(Session session, String name) {
        List<String> held = tui.prompter().holding()
                ? Completion.plus(List.of("main"), session.heldSubagents())
                : session.heldSubagents();
        if (held.isEmpty()) {
            tui.out.println("No question is waiting for an answer.");
            return;
        }
        String n = name.isEmpty() ? held.getFirst() : name;
        if (!held.contains(n)) {
            tui.out.println(n + " isn't waiting for an answer. Waiting: " + String.join(", ", held) + ".");
            return;
        }
        tui.out.println(n.equals("main") ? "The main agent asks:" : n + " asks:");
        tui.out.flush();
        // As while /switch watches a subagent: the terminal in raw mode, so the question's prompt and the status line
        // are drawn as in a turn.
        boolean keys = !tui.terminal.getType().startsWith("dumb");
        Attributes saved = null;
        EscWatcher w = null;
        if (keys) {
            saved = tui.terminal.getAttributes();
            Attributes r = new Attributes(saved);
            r.setLocalFlag(Attributes.LocalFlag.ICANON, false);
            r.setLocalFlag(Attributes.LocalFlag.ECHO, false);
            r.setControlChar(Attributes.ControlChar.VMIN, 0);
            r.setControlChar(Attributes.ControlChar.VTIME, 1);
            tui.terminal.setAttributes(r);
            // Spec 181: Esc while the question comes up or right after its answer stops the main turn, as at the
            // prompt; it
            // was read here and dropped, so the turn went on. It counts while the watcher stops too, until the prompt
            // reads.
            w = new EscWatcher(tui.terminal.reader(), tui::escStopsMainTurn, tui::typedAhead, true);
            tui.prompter().watcher = w;
        }
        tui.prompter().enter();
        try {
            if (n.equals("main")) {
                tui.prompter().answerHeld();
            } else {
                session.answer(n);
            }
        } finally {
            tui.prompter().leave();
            synchronized (tui) {
                tui.flushPending();
            }
            if (w != null) {
                tui.prompter().watcher = null;
                w.close();
                tui.terminal.setAttributes(saved);
            }
        }
        // Spec 186 (release test round 3 F-03): in the main chat a question of the main agent's takes the prompt at
        // once
        // (spec 067), as the next question of a step does after this answer, so it never waits for /answer.
        boolean mainTakesPrompt = tui.talking == null;
        List<String> more = tui.prompter().holding() && !mainTakesPrompt
                ? Completion.plus(List.of("main"), session.heldSubagents())
                : session.heldSubagents();
        // The main agent's own question never left the main chat (release test finding F-07): only what still waits.
        String waiting = more.isEmpty() ? "" : "Still waiting: " + String.join(", ", more) + " (/answer).";
        if (!n.equals("main")) {
            tui.out.println(waiting.isEmpty() ? "Back to the main chat." : "Back to the main chat. " + waiting);
        } else if (!waiting.isEmpty()) {
            tui.out.println(waiting);
        }
        tui.out.flush();
    }

    /** Spec 196: the subagent the prompt talks to, as the prompt names it: "tester (sub-1)", or "sub-1". */
    private String talkingLabel() {
        return tui.talkingName == null ? tui.talking : tui.talkingName + " (" + tui.talking + ")";
    }

    /**
     * {@code /switch NAME} (spec 032): the prompt talks to that subagent. Its output shows like the main
     * loop's and its questions are asked, not denied. A running subagent is watched until its turn ends;
     * Esc stops that turn. {@code /switch main} goes back.
     */
    void switchTo(Session session, String name) {
        if (name.isEmpty()) {
            tui.out.println("Usage: /switch NAME or /switch main. "
                    + (tui.talking == null ? "Talking to the main agent." : "Talking to " + talkingLabel() + "."));
            return;
        }
        if (name.equals("main")) {
            if (tui.talking != null) {
                tui.out.println("Back to the main agent; " + talkingLabel() + " keeps its conversation (/switch "
                        + tui.talking + " to go on).");
            }
            tui.talking = null;
            tui.talkingName = null;
            tui.following = null;
            session.attend(null);
            tui.showAgent("main");
            return;
        }
        if (!session.subagentOpen(name)) {
            boolean known = session.subagents().stream().anyMatch(a -> a.name().equals(name));
            tui.out.println(
                    known
                            ? name + " is closed (its sandbox was freed); start a new subagent instead."
                            : "No subagent " + name + " in this session."
                                    + (session.subagents().isEmpty()
                                            ? ""
                                            : " Subagents: "
                                                    + String.join(
                                                            ", ",
                                                            session.subagents().stream()
                                                                    .map(Session.Subagent::name)
                                                                    .toList())
                                                    + "."));
            return;
        }
        Session.Subagent a = session.subagents().stream()
                .filter(x -> x.name().equals(name))
                .findFirst()
                .orElseThrow();
        String named = nameOf(a.customAgent());
        tui.talkingName = named;
        tui.talking = name;
        synchronized (tui) {
            // Spec 176: from /follow all; the others' partial lines print first.
            tui.followAll.stop();
            tui.following = name;
        }
        tui.showAgent(name, named);
        boolean running = session.runningSubagents().contains(name);
        // Spec 152: a named one goes by its name; an unnamed one by its task, as before.
        String task = a.task().strip().replaceAll("\\s+", " ");
        String talkingTo = "Talking to "
                + (named != null
                        ? named + " (" + name + ")"
                        : name + " (" + (task.length() > 80 ? task.substring(0, 80) + "…" : task) + ")")
                + ". Your messages go to it and its questions come to you; /switch main goes back.";
        if (running) {
            // A held question (spec 033) is asked as soon as attend() wakes it, so the prompter must be ready first;
            // watch() leaves it. Spec 154: watch() also starts its Esc watcher before attend(), so the watcher is
            // paused
            // while the question reads instead of reading the answer's keys itself.
            tui.prompter().enter();
            watch(session, name, () -> session.interruptSubagent(name), () -> {
                session.attend(name);
                tui.out.println(talkingTo);
                tui.out.println(name + " is running; you can type when its turn ends"
                        + (tui.terminal.getType().startsWith("dumb") ? "." : " (Esc stops it)."));
                tui.out.flush();
            });
        } else {
            session.attend(name);
            tui.out.println(talkingTo);
            if (!a.status().equals("running")) {
                tui.raw.println(tui.styler.dim(
                        lastReplyLine(session.subagentReply(name), a.status(), tui.terminal.getColumns())));
            }
        }
        tui.out.flush();
    }

    /** Spec 152: how many characters of a subagent's name the prompt and the status line show. */
    static final int NAME_CAP = 20;

    /**
     * Spec 152: the name a subagent goes by in the terminal, its custom agent's, on one line without control or format
     * characters and at most {@link #NAME_CAP} long (with …); null for one with no name of its own, which goes by sub-N.
     */
    static String nameOf(String customAgent) {
        if (customAgent == null) {
            return null;
        }
        String n = customAgent.replaceAll("[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}\\s]+", "");
        if (n.isEmpty() || !Completion.ownName(n)) {
            return null;
        }
        if (n.length() <= NAME_CAP) {
            return n;
        }
        int end = Character.isHighSurrogate(n.charAt(NAME_CAP - 2)) ? NAME_CAP - 2 : NAME_CAP - 1;
        return n.substring(0, end) + "…";
    }

    /** Spec 152: the name of subagent {@code sub} in {@code session} (see {@link #nameOf(String)}), or null. */
    static String nameOf(Session session, String sub) {
        if (session == null) {
            return null;
        }
        return session.subagents().stream()
                .filter(x -> x.name().equals(sub))
                .findFirst()
                .map(x -> nameOf(x.customAgent()))
                .orElse(null);
    }

    /**
     * Spec 152: the dim line after {@code /switch} to a finished subagent: the last line of its last reply with text, on
     * one line and cut to fit {@code columns}; with no reply text, the status its last turn ended with.
     */
    static String lastReplyLine(String reply, String status, int columns) {
        String last = "";
        if (reply != null) {
            String[] lines = reply.split("\\R");
            for (int i = lines.length - 1; i >= 0 && last.isEmpty(); i--) {
                String t = lines[i].strip();
                if (!t.startsWith("```")) {
                    last = t.replaceAll("[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}]", " ")
                            .replaceAll("\\s+", " ")
                            .strip();
                }
            }
        }
        if (last.isEmpty()) {
            return "Its last turn ended: " + status.replace('_', ' ') + ".";
        }
        String head = "Its last reply ended with: ";
        int room = Math.max(20, Math.min(200, (columns > 1 ? columns : 80) - 1) - head.length());
        if (last.length() > room) {
            // Its end is what it ended with; never half of a surrogate pair.
            int start = last.length() - (room - 1);
            last = "…" + last.substring(Character.isLowSurrogate(last.charAt(start)) ? start + 1 : start);
        }
        return head + last;
    }

    /** One message to the subagent the user switched to, with Esc and approvals as in a main turn. */
    TurnResult talkTurn(Session session, String text) {
        String name = tui.talking;
        boolean keys = !tui.terminal.getType().startsWith("dumb");
        Attributes saved = null;
        EscWatcher w = null;
        if (keys) {
            saved = tui.terminal.getAttributes();
            Attributes a = new Attributes(saved);
            a.setLocalFlag(Attributes.LocalFlag.ICANON, false);
            a.setLocalFlag(Attributes.LocalFlag.ECHO, false);
            a.setControlChar(Attributes.ControlChar.VMIN, 0);
            a.setControlChar(Attributes.ControlChar.VTIME, 1);
            tui.terminal.setAttributes(a);
            w = new EscWatcher(tui.terminal.reader(), () -> session.interruptSubagent(name), tui::typedAhead);
            tui.prompter().watcher = w;
        }
        tui.newTurn();
        tui.prompter().enter();
        try {
            // Its reply streams through the followed-agent events, so the callback prints nothing.
            return session.talk(name, text, d -> {});
        } catch (IllegalArgumentException e) {
            return new TurnResult("", "error", 0, e.getMessage());
        } finally {
            tui.prompter().leave();
            synchronized (tui) {
                tui.flushPending();
            }
            if (w != null) {
                tui.prompter().watcher = null;
                w.close();
                tui.terminal.setAttributes(saved);
            }
        }
    }

    /**
     * Waits, in raw mode with Esc watched, until the subagent's current turn ends; questions are asked meanwhile. {@code
     * started} runs once the watcher is ready, before the wait.
     */
    private void watch(Session session, String name, Runnable onEsc, Runnable started) {
        boolean keys = !tui.terminal.getType().startsWith("dumb");
        Attributes saved = null;
        EscWatcher w = null;
        if (keys) {
            saved = tui.terminal.getAttributes();
            Attributes r = new Attributes(saved);
            r.setLocalFlag(Attributes.LocalFlag.ICANON, false);
            r.setLocalFlag(Attributes.LocalFlag.ECHO, false);
            r.setControlChar(Attributes.ControlChar.VMIN, 0);
            r.setControlChar(Attributes.ControlChar.VTIME, 1);
            tui.terminal.setAttributes(r);
            w = new EscWatcher(tui.terminal.reader(), onEsc, tui::typedAhead);
            tui.prompter().watcher = w;
        }
        try {
            started.run();
            while (session.runningSubagents().contains(name)) {
                Thread.sleep(100);
            }
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
        } finally {
            // switchTo() entered.
            tui.prompter().leave();
            synchronized (tui) {
                tui.flushPending();
            }
            if (w != null) {
                tui.prompter().watcher = null;
                w.close();
                tui.terminal.setAttributes(saved);
            }
        }
    }
}
