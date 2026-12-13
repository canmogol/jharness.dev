package dev.jharness.agent;

import java.util.HashSet;
import java.util.Set;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import dev.jharness.events.Event;
import dev.jharness.events.Json;

/**
 * Spec 171 (D-207): follows one agent's turn through its events, so a stopped or failed turn can say where it stood
 * ({@code Stopped while waiting to retry qwen (attempt 3 of 5).}) and what is left. Events come from any thread.
 */
public final class TurnStop {

    private final String agent;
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

    TurnStop(String agent) {
        this.agent = agent;
    }

    synchronized void onEvent(Event e) {
        JsonNode b = e.body();
        if (!e.agent().equals(agent)) {
            // A foreground subagent works inside this agent's step.
            if (e.type().equals("subagent.started") && !b.path("background").asBoolean(false) && phase.equals("code")) {
                phase = "subagent";
                subagent = e.agent();
            } else if (e.type().equals("subagent.completed") && phase.equals("subagent") && e.agent().equals(subagent)) {
                phase = "code";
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
                if (!b.path("background").asBoolean(false)) {
                    phase = "process";
                    executable = executable(b.path("executable").asText("a tool"));
                }
            }
            case "process.completed" -> {
                if (phase.equals("process")) {
                    phase = "code";
                }
            }
            case "question.waiting" -> {
                phase = "question";
                summary = b.path("summary").asText("");
            }
            case "question.wait_ended" -> {
                if (phase.equals("question")) {
                    phase = "code";
                }
            }
            case "file.changed" -> files.add(b.path("path").asText());
            default -> {
                // Not a change of where the turn stands.
            }
        }
    }

    private static String executable(String path) {
        int slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
        String name = slash >= 0 ? path.substring(slash + 1) : path;
        return name.isBlank() ? "a tool" : name;
    }

    synchronized String stoppedAt() {
        return phase;
    }

    synchronized int filesChanged() {
        return files.size();
    }

    /** Where a stopped turn stood, as a sentence. */
    synchronized String where(boolean partialKept) {
        String who = profile.isBlank() ? "the model" : profile;
        return switch (phase) {
            case "retry" -> "Stopped while waiting to retry " + who + " (attempt " + attempt + " of " + attempts + ").";
            case "model" -> attempt > 1 ? "Stopped while trying " + who + " again (attempt " + attempt + (attempts > 0 ? " of " + attempts : "") + ")."
                    : "Stopped while waiting for " + who + " to answer.";
            case "reply" -> "Stopped while " + who + " was answering" + (partialKept ? "; the partial reply is kept." : ".");
            case "code" -> "Stopped step " + step + " while its code ran.";
            case "process" -> "Stopped step " + step + " while " + executable + " ran; " + executable + " was stopped.";
            case "question" -> "Stopped while a question waited for you" + (summary.isBlank() ? "" : " (" + cut(summary) + ")") + "; it was denied.";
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
            return changed == 1 ? "The file change from this turn is kept; /undo reverts it." : "The " + changed + " file changes from this turn are kept; /undo reverts them.";
        }
        return steps > 0 ? "No files changed." : "";
    }

    /** What to do after a model failure, in the terminal; {@code -p} uses {@link #PRINT_HINT} (spec 171). */
    public static final String HINT = "Check the server, or switch with /model NAME.";
    public static final String PRINT_HINT = "Check the server, or run again with --model NAME.";

    /** A notice for {@code -p}, where /model doesn't exist. */
    public static String forPrint(String notice) {
        return notice.replace(HINT, PRINT_HINT);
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
            notice = ModelTrouble.failed(lastError) + " " + HINT;
        } else {
            return null;
        }
        return new Stop(notice, unsent ? KEPT : filesLine(files.size(), r.steps()), unsent, files.size(), phase);
    }

    /** What {@link #describe} found: the notice, the line after it (may be empty), and the fields for {@code turn.completed}. */
    record Stop(String notice, String after, boolean unsent, int filesChanged, String stoppedAt) {

        ObjectNode fields() {
            return Json.object().put("notice", after.isEmpty() ? notice : notice + " " + after).put("stoppedAt", stoppedAt)
                    .put("unsent", unsent).put("filesChanged", filesChanged);
        }
    }
}
