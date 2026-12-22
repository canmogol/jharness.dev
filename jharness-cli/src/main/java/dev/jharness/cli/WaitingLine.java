package dev.jharness.cli;

import dev.jharness.events.Event;

/**
 * Spec 110: the animated line that says what the agent on the prompt is waiting for, such as
 * {@code ⠹ sonnet is thinking · 14s · Esc stops}. It shows while a model request has no visible reply yet, while code
 * runs and while a build tool runs; it hides as soon as text streams, while a question waits for the user (held, or asked
 * in the terminal: spec 123), and when the turn ends. This class only follows events and renders; {@link TuiScreen} draws it and drives the frames.
 */
final class WaitingLine {

    /** How often the TUI redraws a frame. */
    static final long FRAME_MS = 125;

    static final String[] FRAMES = {"⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"};
    static final String[] ASCII_FRAMES = {"|", "/", "-", "\\"};

    private final boolean showThinking;
    /** The agent whose events count: the one the prompt talks to. */
    private volatile String agent = "main";
    /** What is waited for, or null when nothing shows. */
    private String phase;

    private long since;
    private boolean inRun;
    private long runSince;
    /** How many questions the terminal asks the user now (spec 123). */
    private int asking;
    /** Spec 171: the retry being waited for (a {@code model.retry} body) and when its wait ends; null otherwise. */
    private com.fasterxml.jackson.databind.JsonNode retry;

    private long retryAt;
    /** Spec 171: the attempt of a retried request now waiting for its answer, and of how many; 0 for a first attempt. */
    private int again;

    private int attempts;
    private String againWho = "";
    /** Tests set the clock. */
    volatile java.util.function.LongSupplier clock = System::currentTimeMillis;

    /** @param showThinking whether thinking text streams on screen ({@code ui.thinking=show}); then it ends the wait */
    WaitingLine(boolean showThinking) {
        this.showThinking = showThinking;
    }

    /** After /switch (spec 067): follow another agent's turn; nothing shows until its next event. */
    synchronized void follow(String agentName) {
        if (!agentName.equals(agent)) {
            agent = agentName;
            phase = null;
            inRun = false;
        }
    }

    /** Applies one event; true when the line appeared, changed what it says, or went away. */
    synchronized boolean onEvent(Event e) {
        if (!e.agent().equals(agent)) {
            return false;
        }
        String before = phase;
        long now = clock.getAsLong();
        switch (e.type()) {
            case "turn.started", "turn.completed", "loop.result" -> {
                phase = null;
                inRun = false;
                retry = null;
                again = 0;
            }
            case "model.request" -> {
                // Spec 171: a retried request says which attempt it is; a new model's first request is thinking again.
                int n = e.body().path("attempt").asInt(1);
                again = n > 1 && retry != null ? n : 0;
                againWho = e.body().path("profile").asText("");
                retry = null;
                show(again > 0 ? "trying again " + n : "thinking", now);
            }
            case "model.retry" -> {
                retry = e.body();
                retryAt = now + e.body().path("waitMs").asLong();
                attempts = e.body().path("attempts").asInt();
                show("waiting to retry " + e.body().path("attempt").asInt(), now);
            }
            case "model.thinking_delta" -> {
                if (showThinking) {
                    phase = null;
                }
            }
            case "model.delta", "question.waiting" -> {
                phase = null;
                retry = null;
            }
            case "question.wait_ended" -> {
                // Spec 123 (F-02): a question let go to the terminal ("asked") is asked there next; asking(false)
                // brings
                // the line back once it was answered.
                if (inRun && !e.body().path("outcome").asText("").equals("asked")) {
                    show("running code", now);
                }
            }
            case "sandbox.run_started" -> {
                inRun = true;
                runSince = now;
                show("running code", now);
            }
            case "sandbox.run_completed" -> {
                inRun = false;
                phase = null;
            }
            case "process.started" -> {
                // Spec 175: only inside the agent's own code run. A plugin's git call goes through the session's git,
                // so
                // its process events carry main too; outside a run they aren't the agent's.
                if (inRun && !e.body().path("background").asBoolean(false)) {
                    show("running " + executable(e.body().path("executable").asText("a tool")), now);
                }
            }
            case "process.completed" -> {
                if (inRun && phase != null && phase.startsWith("running ") && !phase.equals("running code")) {
                    phase = "running code";
                    since = runSince;
                }
            }
            default -> {
                return false;
            }
        }
        return !java.util.Objects.equals(before, phase);
    }

    /**
     * Spec 123 (release test F-02): the terminal asks the user a question now ({@code true}), or that question was answered
     * ({@code false}). Meanwhile the user is the one waited for, so nothing shows; afterwards a code run still going shows
     * again, counting from the answer.
     */
    synchronized void asking(boolean now) {
        asking = Math.max(0, asking + (now ? 1 : -1));
        if (asking > 0) {
            phase = null;
        } else if (inRun) {
            phase = null;
            show("running code", clock.getAsLong());
        }
    }

    private void show(String what, long now) {
        if (!what.equals(phase)) {
            since = now;
        }
        phase = what;
    }

    private static String executable(String path) {
        int slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
        String name = slash >= 0 ? path.substring(slash + 1) : path;
        return name.isBlank() ? "a tool" : name;
    }

    /** Spec 171: whether this line follows {@code agentName}'s turn, so its retries show here and not as lines. */
    boolean follows(String agentName) {
        return agent.equals(agentName);
    }

    synchronized boolean active() {
        return phase != null && asking == 0;
    }

    /**
     * The line for one frame, at most {@code width - 1} characters, or null when nothing waits.
     *
     * @param who the model's short name, the profile ({@code sonnet})
     * @param frame the frame counter; the spinner cycles through it
     * @param unicode whether the terminal shows the braille spinner; else {@code | / - \}
     */
    synchronized String render(String who, long frame, boolean unicode, int width) {
        if (phase == null || asking > 0) {
            return null;
        }
        String[] frames = unicode ? FRAMES : ASCII_FRAMES;
        String spin = frames[(int) Math.floorMod(frame, (long) frames.length)];
        long seconds = Math.max(0, (clock.getAsLong() - since) / 1000);
        String sep = unicode ? " · " : " - ";
        int max = Math.max(1, width - 1);
        String name = who == null || who.isBlank() ? "the model" : who;
        if (retry != null) {
            return retryLine(spin, sep, max, unicode);
        }
        String line = again > 0
                ? spin + " trying " + (againWho.isBlank() ? name : againWho) + " again (attempt " + again
                        + (attempts > 0 ? " of " + attempts : "") + ")" + sep + StatusState.elapsed(seconds) + sep
                        + "Esc stops"
                : spin + " " + name + " is " + phase + sep + StatusState.elapsed(seconds) + sep + "Esc stops";
        return line.length() <= max ? line : line.substring(0, Math.max(0, max - 1)) + (unicode ? "…" : ".");
    }

    /**
     * Spec 171 (D-207): the retry wait in place of a line per retry, the longest form that fits: {@code ⠹ qwen at
     * localhost:1234 isn't answering properly (HTTP 502) · retry 3 of 5 in 2s · Esc stops · /model switches}; narrower, without
     * the {@code /model} hint, then with the name and the status only ({@code qwen at localhost:1234 (HTTP 502)}), with and
     * without the hint, then with the profile and the status. A window of about 50 columns gets {@code ⠹ flaky (HTTP 502) ·
     * retry 2/5 in 3s · Esc stops}, then the status without the profile, then only the count, so that the count and "Esc
     * stops" are the last to go.
     */
    private String retryLine(String spin, String sep, int max, boolean unicode) {
        long left = Math.max(0, (retryAt - clock.getAsLong() + 999) / 1000);
        int n = retry.path("attempt").asInt();
        int of = retry.path("attempts").asInt();
        String cause = dev.jharness.agent.ModelTrouble.cause(retry);
        String when = "retry " + n + " of " + of + " in " + left + "s";
        // Spec 186 (release test round 3 F-05): the narrower forms keep the server, "retry N of M" and the /model hint
        // as long as they fit, dropping what happened in words first; the status stays in every form but the last.
        String brief = dev.jharness.agent.ModelTrouble.shortCause(retry);
        String profile = retry.path("profile").asText("");
        String status = dev.jharness.agent.ModelTrouble.status(retry);
        String named = (profile.isBlank() ? "the model" : profile) + " (" + status + ")";
        String[] tries = {
            spin + " " + cause + sep + when + sep + "Esc stops" + sep + "/model switches",
            spin + " " + cause + sep + when + sep + "Esc stops",
            spin + " " + brief + sep + when + sep + "Esc stops" + sep + "/model switches",
            spin + " " + brief + sep + when + sep + "Esc stops",
            spin + " " + named + sep + when + sep + "Esc stops",
            spin + " " + named + sep + "retry " + n + "/" + of + " in " + left + "s" + sep + "Esc stops",
            spin + " " + status + sep + when + sep + "Esc stops",
            spin + " " + when + sep + "Esc stops",
        };
        for (String t : tries) {
            if (t.length() <= max) {
                return t;
            }
        }
        String t = tries[tries.length - 1];
        return t.substring(0, Math.max(0, max - 1)) + (unicode ? "…" : ".");
    }
}
