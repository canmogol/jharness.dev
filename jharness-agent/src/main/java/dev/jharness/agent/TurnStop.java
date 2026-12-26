package dev.jharness.agent;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Event;
import dev.jharness.events.Json;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * Spec 171 (D-207): follows one agent's turn through its events, so a stopped or failed turn can say where it stood
 * ({@code Stopped while waiting to retry qwen (attempt 3 of 5).}) and what is left. Events come from any thread.
 */
public final class TurnStop {

    private final String agent;
    private final GitSteps git;
    /** start, model, reply, retry, code, process, question or subagent. */
    private String phase = "start";

    private String profile = "";
    private int attempt;
    private int attempts;
    private int step;
    private String executable = "";
    private String summary = "";
    private String subagent = "";
    private final Set<String> files = new HashSet<>();
    private JsonNode lastError;
    /** Spec 186: set when the turn is being stopped; where it stood stays as it was, whatever the stop ends after it. */
    private boolean stopping;

    /** @param git what git calls left; it hears each event first */
    TurnStop(String agent, GitSteps git) {
        this.agent = agent;
        this.git = git;
    }

    synchronized void onEvent(Event e) {
        JsonNode b = e.body();
        if (!e.agent().equals(agent)) {
            // A foreground subagent works inside this agent's step.
            if ((e.type().equals("subagent.started") || e.type().equals("subagent.continued"))
                    && !b.path("background").asBoolean(false)
                    && phase.equals("code")) {
                phase = "subagent";
                subagent = e.agent();
            } else if (phase.equals("subagent") && e.agent().equals(subagent)) {
                if (e.type().equals("subagent.completed") && !stopping) {
                    phase = "code";
                } else if (e.type().equals("file.changed")) {
                    // Its changes are this turn's for /undo and /diff.
                    files.add(b.path("path").asText());
                }
            }
            return;
        }
        if (e.type().equals("turn.started")) {
            stopping = false;
        } else if (stopping) {
            // Spec 186 (release test round 3 F-05): what the stop itself ends (a question denied, a process killed, the
            // step cancelled) doesn't move where the turn stood when Esc came.
            if (e.type().equals("file.changed")) {
                files.add(b.path("path").asText());
            } else if (e.type().equals("model.error")) {
                lastError = b;
            }
            return;
        }
        switch (e.type()) {
            case "turn.started" -> {
                phase = "start";
                step = 0;
                files.clear();
                lastError = null;
            }
            case "model.request" -> {
                phase = "model";
                profile = b.path("profile").asText(profile);
                attempt = b.path("attempt").asInt(1);
            }
            case "model.retry" -> {
                phase = "retry";
                profile = b.path("profile").asText(profile);
                attempt = b.path("attempt").asInt();
                attempts = b.path("attempts").asInt();
            }
            case "model.delta" -> phase = "reply";
            case "model.error" -> lastError = b;
            case "loop.code" -> {
                phase = "code";
                step = b.path("step").asInt(step);
            }
            case "process.started" -> {
                // While a subagent works this agent's code waits, so the process is the subagent's.
                if (!b.path("background").asBoolean(false) && !phase.equals("subagent")) {
                    phase = "process";
                    executable = executable(b.path("executable").asText("a tool"));
                }
            }
            case "process.completed" -> {
                if (phase.equals("process")) {
                    phase = "code";
                }
            }
            case "question.waiting", "permission.asked" -> {
                // Spec 186: a question asked on the terminal at once publishes only permission.asked.
                phase = "question";
                summary = question(b);
            }
            case "permission.decided" -> {
                if (phase.equals("question")) {
                    phase = "code";
                }
            }
            case "question.wait_ended" -> {
                // "asked": it is asked on the terminal next, so it still waits for the user.
                if (phase.equals("question") && !b.path("outcome").asText().equals("asked")) {
                    phase = "code";
                }
            }
            case "file.changed" -> files.add(b.path("path").asText());
            default -> {
                // Not a change of where the turn stands.
            }
        }
    }

    /** The question as the user saw it: {@code Allow writeFile: write a.txt (4 bytes)}. */
    private static String question(JsonNode b) {
        String api = b.path("api").asText("");
        String summary = b.path("summary").asText("");
        return api.isBlank() ? summary : "Allow " + api + (summary.isBlank() ? "" : ": " + summary);
    }

    /** Spec 186: the turn is being stopped (Esc); called before the stop reaches the model, the code or a question. */
    synchronized void stopping() {
        stopping = true;
    }

    private static String executable(String path) {
        int slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
        String name = slash >= 0 ? path.substring(slash + 1) : path;
        return name.isBlank() ? "a tool" : name;
    }

    /** Where a stopped turn stood, as a sentence. */
    synchronized String where(boolean partialKept) {
        String who = profile.isBlank() ? "the model" : profile;
        return switch (phase) {
            case "retry" -> "Stopped while waiting to retry " + who + " (attempt " + attempt + " of " + attempts + ").";
            case "model" ->
                attempt > 1
                        ? "Stopped while trying " + who + " again (attempt " + attempt
                                + (attempts > 0 ? " of " + attempts : "") + ")."
                        : "Stopped while waiting for " + who + " to answer.";
            case "reply" ->
                "Stopped while " + who + " was answering" + (partialKept ? "; the partial reply is kept." : ".");
            case "code" -> "Stopped step " + step + " while its code ran.";
            case "process" -> "Stopped step " + step + " while " + executable + " ran; " + executable + " was stopped.";
            case "question" ->
                "Stopped while a question waited for you" + (summary.isBlank() ? "" : " (" + cut(summary) + ")")
                        + "; it was denied.";
            case "subagent" -> "Stopped while " + subagent + " worked; it was stopped too.";
            default -> "Stopped before the model was asked.";
        };
    }

    private static String cut(String s) {
        String one = s.strip().replaceAll("\\s+", " ");
        return one.length() > 60 ? one.substring(0, 60) + "…" : one;
    }

    /** The file line: kept changes and {@code /undo}, or none after a step; empty otherwise. */
    static String filesLine(int changed, int steps) {
        if (changed > 0) {
            return changed == 1
                    ? "The file change from this turn is kept; /undo reverts it."
                    : "The " + changed + " file changes from this turn are kept; /undo reverts them.";
        }
        return steps > 0 ? "No files changed." : "";
    }

    /** What to do after a model failure, in the terminal; {@code -p} uses {@link #PRINT_HINT} (spec 171). */
    public static final String HINT = "Check the server, or switch with /model NAME.";

    public static final String PRINT_HINT = "Check the server, or run again with --model NAME.";

    /** The same when offline mode refused the model: the server isn't the problem. */
    static final String OFFLINE_HINT = "Switch with /model NAME, or start again without offline mode.";

    static final String OFFLINE_PRINT_HINT = "Run again with --model NAME, or without offline mode.";

    /** A notice for {@code -p}, where /model doesn't exist. */
    public static String forPrint(String notice) {
        return notice.replace(HINT, PRINT_HINT).replace(OFFLINE_HINT, OFFLINE_PRINT_HINT);
    }

    /** The message line of a turn whose message was taken back. */
    static final String KEPT = "Your message is kept to send again.";

    /**
     * A stopped or failed turn's notice and what is left, or null for other turns.
     *
     * @param unsent whether the user's message was taken back out of the conversation
     */
    synchronized Stop describe(TurnResult r, boolean unsent, boolean partialKept) {
        String notice;
        if (r.stopReason().equals("interrupted")) {
            notice = where(partialKept);
        } else if (r.stopReason().equals("error") && lastError != null) {
            notice = ModelTrouble.failed(lastError) + " "
                    + (lastError.path("reason").asText().equals(ModelTrouble.OFFLINE) ? OFFLINE_HINT : HINT);
        } else {
            return null;
        }
        List<GitSteps.Call> calls = git.ofTurn(agent);
        Set<String> changed = new HashSet<>(files);
        calls.forEach(c -> changed.addAll(c.restored()));
        boolean more = calls.stream().anyMatch(GitSteps.Call::files);
        return new Stop(
                notice,
                unsent ? KEPT : left(changed.size(), r.steps(), calls, more),
                unsent,
                changed.size(),
                more,
                phase);
    }

    /** "No files changed." is said only when nothing the turn ran may have changed one. */
    private String left(int changed, int steps, List<GitSteps.Call> calls, boolean more) {
        String line = changed == 0 && more ? "" : filesLine(changed, steps);
        String said = GitSteps.forUser(calls, agent, changed > 0);
        return line + (line.isEmpty() || said.isEmpty() ? "" : " ") + said;
    }

    /** What {@link #describe} found: the notice, the line after it (may be empty), and the fields for {@code turn.completed}. */
    record Stop(String notice, String after, boolean unsent, int filesChanged, boolean gitFiles, String stoppedAt) {

        ObjectNode fields() {
            ObjectNode o = Json.object()
                    .put("notice", after.isEmpty() ? notice : notice + " " + after)
                    .put("stoppedAt", stoppedAt)
                    .put("unsent", unsent)
                    .put("filesChanged", filesChanged);
            if (gitFiles) {
                // git may have changed files that the count doesn't hold.
                o.put("gitMayHaveChangedFiles", true);
            }
            return o;
        }
    }
}
