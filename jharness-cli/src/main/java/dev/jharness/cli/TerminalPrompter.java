package dev.jharness.cli;

import dev.jharness.security.Operation;
import dev.jharness.security.Prompter;
import org.jline.reader.EndOfFileException;
import org.jline.reader.LineReader;
import org.jline.reader.UserInterruptException;

/** Asks for approval in the terminal (AC-04): {@code y} once, {@code a} always (for this project, unless the question says otherwise), {@code n} no. */
final class TerminalPrompter implements Prompter {

    private final LineReader reader;
    private final Styler styler;
    /** Escaping writer for text and the raw writer for styled output (spec 022). */
    private final java.io.PrintWriter out;

    private final java.io.PrintWriter raw;
    volatile EscWatcher watcher;
    /** The path whose diff the last question showed, so the TUI doesn't print it twice. */
    volatile String shownPath;
    /** True while no turn runs: no one is waiting for a question then, so it is answered UNATTENDED (spec 027). */
    volatile boolean idle = true;
    /** How many turns or answers keep the prompter from being idle; see {@link #enter()}. */
    private final java.util.concurrent.atomic.AtomicInteger users = new java.util.concurrent.atomic.AtomicInteger();
    /**
     * True while a main turn runs in the background (spec 055): its questions don't take the prompt. Each waits as a held
     * question until {@link #answerHeld()}, or until {@link #cancelHeld()} denies it.
     */
    volatile boolean hold;
    /** Told when a question starts and stops waiting: {@code waiting(op)}, then {@code ended("asked"|"stopped")}. */
    volatile Holds holds = new Holds() {};

    private final java.util.List<Ticket> held = new java.util.ArrayList<>();

    /** Listens to held questions (spec 055). */
    interface Holds {
        default void waiting(Operation op) {}

        default void ended(Operation op, String outcome) {}
    }

    private static final class Ticket {
        final Operation op;
        final long id;
        boolean go;
        boolean cancelled;
        boolean done;
        /** Spec 097: the browser's answer, which the question takes without the terminal; spec 120: claimed once. */
        Claim web;

        Ticket(Operation op, long id) {
            this.op = op;
            this.id = id;
        }
    }

    /** Spec 120 (D-154): an answer and who gave it ({@code terminal}, {@code browser}); a question takes one, the first. */
    record Claim(Answer answer, String by) {

        String word() {
            return answer == Answer.ONCE ? "yes" : answer == Answer.ALWAYS ? "always" : "no";
        }
    }

    /** Spec 120: the claims of questions that ended, newest last, so a late answer is told who answered; guarded by {@code held}. */
    private final java.util.LinkedHashMap<Long, Claim> answered = new java.util.LinkedHashMap<>() {
        @Override
        protected boolean removeEldestEntry(java.util.Map.Entry<Long, Claim> e) {
            return size() > 64;
        }
    };

    /** Spec 097: question numbers, so the browser names the one it answers. */
    private final java.util.concurrent.atomic.AtomicLong ids = new java.util.concurrent.atomic.AtomicLong();

    /** Spec 097: a question waiting for the user, held or asked in the terminal now. */
    record Waiting(long id, Operation op, boolean asking) {

        /** The answers this question takes: a command file, a plan and a plugin's call (spec 128) have no "always". */
        java.util.List<String> choices() {
            return op.yesNoOnly() ? java.util.List.of("y", "n") : java.util.List.of("y", "a", "n");
        }
    }

    /** The question asked in the terminal now, its thread, and the browser's answer to it. */
    private record Asking(long id, Operation op, Thread thread) {}

    /** Guarded by {@code held}, as is {@link #released}, so a question is always in exactly one of them or in held. */
    private volatile Asking asking;
    /** Spec 097: held questions let go that wait for {@link #askNow} to ask them; the browser can still answer them. */
    private final java.util.List<Ticket> released = new java.util.ArrayList<>();
    /** Spec 120: the claim on the question asked in the terminal now, by whichever side came first; guarded by {@code held}. */
    private volatile Claim claimed;
    /** Ends the terminal's read of the question asked now, so it takes the browser's answer; set by the TUI. */
    volatile java.util.function.Consumer<Thread> wake = Thread::interrupt;

    TerminalPrompter(LineReader reader, Styler styler, java.io.PrintWriter out, java.io.PrintWriter raw) {
        this.reader = reader;
        this.styler = styler;
        this.out = out;
        this.raw = raw;
    }

    /** A turn or an answer starts: questions are asked, not answered UNATTENDED. */
    void enter() {
        users.incrementAndGet();
        idle = false;
    }

    /** It ended; when none is left, the prompter is idle again. */
    void leave() {
        if (users.updateAndGet(n -> Math.max(0, n - 1)) == 0) {
            idle = true;
        }
    }

    @Override
    public Answer ask(Operation op) {
        if (idle) {
            return Answer.UNATTENDED;
        }
        // A background subagent's question that the user chose to answer (/answer, /switch) is asked at once.
        if (!hold || dev.jharness.security.Unattended.active()) {
            return askNow(op, ids.incrementAndGet(), null);
        }
        Ticket t = new Ticket(op, ids.incrementAndGet());
        synchronized (held) {
            held.add(t);
        }
        boolean go = false;
        try {
            holds.waiting(op);
        } catch (RuntimeException e) {
            // A listener that failed must not leave the ticket behind.
            synchronized (held) {
                held.remove(t);
            }
            throw e;
        }
        synchronized (held) {
            try {
                while (!t.go && !t.cancelled && t.web == null) {
                    held.wait();
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                t.cancelled = true;
            }
            held.remove(t);
            go = t.go && !t.cancelled && t.web == null;
            if (go) {
                released.add(t);
            }
        }
        Claim web = t.cancelled ? null : t.web;
        try {
            if (web != null) {
                holds.ended(op, "answered");
                answeredInBrowser(op, web);
                dev.jharness.security.AnsweredBy.set(web.by());
                return web.answer();
            }
            holds.ended(op, go ? "asked" : "stopped");
            if (!go) {
                synchronized (held) {
                    answered.put(t.id, new Claim(Answer.DENY, "stop"));
                }
            }
            return go ? askNow(op, t.id, t) : Answer.DENY;
        } finally {
            synchronized (held) {
                t.done = true;
                held.notifyAll();
            }
        }
    }

    /** Spec 228: the program ends: the question asked now ends without an answer, which is no. */
    void endAsking() {
        synchronized (held) {
            Asking a = asking;
            if (a != null) {
                wake.accept(a.thread());
            }
        }
    }

    /** Whether a main-agent question is held (spec 055). */
    boolean holding() {
        synchronized (held) {
            return !held.isEmpty();
        }
    }

    /** Spec 084: whether a held question still waits to be asked: neither let go nor denied. */
    boolean waitingToAsk() {
        synchronized (held) {
            return held.stream().anyMatch(t -> !t.go && !t.cancelled);
        }
    }

    /**
     * {@code /answer main} (spec 055): lets the oldest held question ask now, on its own thread, and returns once it was
     * answered or denied.
     *
     * @return false if none is held
     */
    boolean answerHeld() {
        synchronized (held) {
            if (held.isEmpty()) {
                return false;
            }
            Ticket t = held.getFirst();
            t.go = true;
            held.notifyAll();
            try {
                while (!t.done) {
                    held.wait();
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            return true;
        }
    }

    /** Esc or the end of the session (spec 055): every held question is denied. */
    void cancelHeld() {
        synchronized (held) {
            held.forEach(t -> t.cancelled = true);
            held.notifyAll();
        }
    }

    /** Spec 123 (release test F-02): told {@code true} when the terminal starts asking a question, {@code false} when it ends. */
    volatile java.util.function.Consumer<Boolean> onAsking = a -> {};

    /** Spec 067: the output under the TUI, which holds other threads' text while a question is shown; null for none. */
    volatile AboveWriter output;

    /** Spec 097: the questions waiting for an answer, oldest first: the one asked in the terminal, then the held ones. */
    java.util.List<Waiting> waiting() {
        java.util.List<Waiting> w = new java.util.ArrayList<>();
        synchronized (held) {
            Asking a = asking;
            if (a != null) {
                w.add(new Waiting(a.id(), a.op(), true));
            }
            // Let go and about to be asked in the terminal (it may wait for another question to end first).
            released.stream().filter(t -> t.web == null).forEach(t -> w.add(new Waiting(t.id, t.op, true)));
            held.stream()
                    .filter(t -> !t.go && !t.cancelled && t.web == null)
                    .forEach(t -> w.add(new Waiting(t.id, t.op, false)));
        }
        return w;
    }

    /** Spec 097: the browser answers question {@code id}; see {@link #answer(long, Answer, String)}. */
    void answer(long id, Answer a) {
        answer(id, a, "browser");
    }

    /**
     * Spec 097: {@code by} answers question {@code id}. A held question takes the answer without the terminal; the one
     * asked in the terminal now has its read ended, and takes it. Spec 120 (D-154): the answer claims the question under
     * this lock; only the first claim, from any side, counts. It never waits for the terminal.
     *
     * @throws IllegalArgumentException for an answer the question doesn't take
     * @throws IllegalStateException when the question was answered already (the message says by whom and how), or ended
     */
    void answer(long id, Answer a, String by) {
        if (a != Answer.ONCE && a != Answer.ALWAYS && a != Answer.DENY) {
            throw new IllegalArgumentException("answer y, a or n");
        }
        Claim mine = new Claim(a, by);
        synchronized (held) {
            for (Ticket t : held) {
                if (t.id == id && !t.go && !t.cancelled) {
                    if (t.web != null) {
                        throw late(t.web);
                    }
                    check(new Waiting(id, t.op, false), a);
                    t.web = mine;
                    answered.put(id, mine);
                    held.notifyAll();
                    return;
                }
            }
            for (Ticket t : released) {
                if (t.id == id) {
                    if (t.web != null) {
                        throw late(t.web);
                    }
                    // askNow takes it instead of asking in the terminal.
                    check(new Waiting(id, t.op, true), a);
                    t.web = mine;
                    answered.put(id, mine);
                    return;
                }
            }
            Asking now = asking;
            if (now != null && now.id() == id) {
                if (claimed != null) {
                    throw late(claimed);
                }
                check(new Waiting(id, now.op(), true), a);
                // askNow holds this object's lock while it asks, so the claim is handed over through a field, then the
                // read ends.
                claimed = mine;
                answered.put(id, mine);
                wake.accept(now.thread());
                return;
            }
            Claim before = answered.get(id);
            if (before != null) {
                throw late(before);
            }
            throw new IllegalStateException("question " + id + " isn't waiting any more");
        }
    }

    /** Spec 120: a late answer, told who answered and how. */
    private static IllegalStateException late(Claim c) {
        return new IllegalStateException(
                c.by().equals("stop")
                        ? "That question was stopped."
                        : "Already answered in the " + c.by() + ": " + c.word() + ".");
    }

    private static void check(Waiting w, Answer a) {
        if (a == Answer.ALWAYS && !w.choices().contains("a")) {
            throw new IllegalArgumentException("this question takes y or n");
        }
    }

    private void answeredInBrowser(Operation op, Claim c) {
        out.println("Answered in the " + c.by() + ": " + op.api() + ": " + c.word());
        out.flush();
    }

    /** For tests (spec 154): runs as a question starts asking in the terminal, before it takes the keys. */
    volatile Runnable beforeAsk;

    /** One question at a time: a turn's own questions and the proxy's can come from different threads. */
    private synchronized Answer askNow(Operation op, long id, Ticket ticket) {
        // Spec 097: a let-go question moves from released to asking at once, unless the browser answered it meanwhile.
        synchronized (held) {
            if (ticket != null) {
                released.remove(ticket);
                if (ticket.web != null) {
                    answeredInBrowser(op, ticket.web);
                    dev.jharness.security.AnsweredBy.set(ticket.web.by());
                    return ticket.web.answer();
                }
            }
            claimed = null;
            asking = new Asking(id, op, Thread.currentThread());
        }
        Runnable before = beforeAsk;
        if (before != null) {
            before.run();
        }
        EscWatcher w = watcher;
        if (w != null) {
            w.pause();
        }
        onAsking.accept(true);
        AboveWriter o = output;
        if (o != null) {
            o.hold();
        }
        // Spec 067: y, a and n are answers, not messages, so they stay out of the prompt's history.
        Object history = reader.getVariable(LineReader.DISABLE_HISTORY);
        reader.setVariable(LineReader.DISABLE_HISTORY, true);
        Claim won = null;
        try {
            // Null when the read ended without a line: the browser's answer woke it, or Ctrl+C (no).
            Answer typed = question(op);
            synchronized (held) {
                // Spec 120: the terminal's answer claims the question too; a browser that claimed first wins.
                if (claimed == null) {
                    claimed = new Claim(typed == null ? Answer.DENY : typed, "terminal");
                    answered.put(id, claimed);
                }
                won = claimed;
            }
            if (!won.by().equals("terminal")) {
                answeredInBrowser(op, won);
            }
            dev.jharness.security.AnsweredBy.set(won.by());
            return won.answer();
        } finally {
            synchronized (held) {
                asking = null;
                if (claimed != null && !claimed.by().equals("terminal")) {
                    // The browser's answer ended the read with an interrupt; it is spent.
                    Thread.interrupted();
                }
                if (won == null && claimed == null) {
                    // The read failed: no one can answer it any more.
                    answered.put(id, new Claim(Answer.DENY, "stop"));
                }
                claimed = null;
            }
            reader.setVariable(LineReader.DISABLE_HISTORY, history == null ? false : history);
            if (o != null) {
                try {
                    o.release();
                } catch (java.io.IOException e) {
                    // The terminal is gone.
                }
            }
            if (w != null) {
                w.resume();
            }
            onAsking.accept(false);
        }
    }

    private Answer question(Operation op) {
        out.println();
        out.flush();
        String diff = op.detail().path("diff").asText("");
        if (!diff.isEmpty()) {
            raw.print(styler.diff(diff));
            raw.flush();
            shownPath = op.detail().path("path").asText(null);
        }
        if (op.api().equals("proposePlan")) {
            // Spec 036: the plan itself was shown from its event.
            while (true) {
                String line;
                try {
                    line = reader.readLine("Leave plan mode and carry out this plan? [y] yes  [n] no, keep planning: ");
                } catch (UserInterruptException | EndOfFileException e) {
                    // The browser's answer (spec 097), or Ctrl+C, which is no; askNow decides (spec 120).
                    return null;
                }
                switch (line.strip().toLowerCase(java.util.Locale.ROOT)) {
                    case "y", "yes" -> {
                        return Answer.ONCE;
                    }
                    case "n", "no" -> {
                        return Answer.DENY;
                    }
                    default -> {
                        out.println("Please answer y or n.");
                        out.flush();
                    }
                }
            }
        }
        String review = op.detail().path("review").path("reason").asText("");
        if (!review.isEmpty()) {
            // Spec 038: the reviewer turned an allow into this question; say why.
            // The style through raw, the reviewer model's words escaped (they could carry escape codes of their own).
            out.flush();
            raw.println(styler.dim("Reviewer: " + TerminalSafe.escape(review)));
            raw.flush();
        }
        boolean config = op.yesNoOnly();
        if (op.kind() == Operation.Kind.CONFIG) {
            // Spec 069: the whole command file, as it will be written; there is no "always".
            String text = op.detail().path("text").asText("");
            if (!text.isEmpty()) {
                raw.println(styler.dim("┄".repeat(20)));
                out.println(text.endsWith("\n") ? text.substring(0, text.length() - 1) : text);
                raw.println(styler.dim("┄".repeat(20)));
            }
        }
        out.println("Allow " + op.api() + ": " + op.summary() + "?");
        out.flush();
        String always = op.detail().path("always").asText("for this project");
        while (true) {
            String line;
            try {
                line = reader.readLine(config ? "[y] yes  [n] no: " : "[y] once  [a] always " + always + "  [n] no: ");
            } catch (UserInterruptException | EndOfFileException e) {
                // The browser's answer (spec 097), or Ctrl+C, which is no; askNow decides (spec 120).
                return null;
            }
            switch (line.strip().toLowerCase(java.util.Locale.ROOT)) {
                case "y", "yes" -> {
                    return Answer.ONCE;
                }
                case "a", "always" -> {
                    if (config) {
                        out.println("Please answer y or n.");
                        out.flush();
                        continue;
                    }
                    return Answer.ALWAYS;
                }
                case "n", "no" -> {
                    return Answer.DENY;
                }
                default -> {
                    out.println(config ? "Please answer y or n." : "Please answer y, a or n.");
                    out.flush();
                }
            }
        }
    }
}
