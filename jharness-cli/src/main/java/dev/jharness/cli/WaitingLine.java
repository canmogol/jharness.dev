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
    /** Tests set the clock. */
    java.util.function.LongSupplier clock = System::currentTimeMillis;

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
            }
            case "model.request" -> show("thinking", now);
            case "model.retry" -> show("waiting to retry", now);
            case "model.thinking_delta" -> {
                if (showThinking) {
                    phase = null;
                }
            }
            case "model.delta", "question.waiting" -> phase = null;
            case "question.wait_ended" -> {
                // Spec 123 (F-02): a question let go to the terminal ("asked") is asked there next; asking(false) brings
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
                // Spec 175: only inside the agent's own code run. A plugin's git call goes through the session's git, so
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
        String line = spin + " " + (who == null || who.isBlank() ? "the model" : who) + " is " + phase + sep
                + StatusState.elapsed(seconds) + sep + "Esc stops";
        int max = Math.max(1, width - 1);
        return line.length() <= max ? line : line.substring(0, Math.max(0, max - 1)) + (unicode ? "…" : ".");
    }
}
